/**
 * Broker failure during stop-loss scenario test.
 *
 * Verifies that the execution agent handles broker failures gracefully
 * during emergency stop-loss sells. The agent should catch the error,
 * report it in output, and continue processing other actions.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { ExecutionAdkAgent } from '../../adk/agents/execution/execution-agent.js';
import { BadDayProtocolService } from '../../services/bad-day-protocol-service.js';
import { mockDb, mockBrokerAdapter } from '../helpers/setup.js';
import { STOP_HIT_ALERT, AAPL_POSITION } from '../fixtures/trading.js';

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  for await (const e of runner.runEphemeral({
    userId: 'test-user',
    newMessage: { role: 'user', parts: [{ text: 'execute' }] },
  })) events.push(e);
  return events;
}

function extractText(events: Event[]): string {
  return events.map(e => e.content?.parts?.map(p => p.text).join('') ?? '').join(' ');
}

describe('Broker Failure During Stop-Loss', () => {
  beforeEach(async () => {
    const bdp = BadDayProtocolService.getInstance();
    if (bdp.isActive) await bdp.lift('test reset');

    mockDb.pendingAction.findMany.mockResolvedValue([]);
    mockDb.pendingAction.update.mockResolvedValue({});
    mockDb.alertRecord.findMany.mockResolvedValue([]);
    mockDb.alertRecord.create.mockResolvedValue({});
  });

  it('catches broker error during stop sell and reports failure', async () => {
    // Seed a stop-hit alert requiring emergency sell
    mockDb.alertRecord.findMany.mockResolvedValue([{
      ...STOP_HIT_ALERT,
      createdAt: new Date(),
    }]);

    // Broker has the position
    mockBrokerAdapter.getPositions.mockResolvedValue([AAPL_POSITION]);
    mockBrokerAdapter.cancelAllOrders.mockResolvedValue(undefined);

    // Broker throws on placeOrder
    mockBrokerAdapter.placeOrder.mockRejectedValue(
      new Error('Connection refused: broker offline'),
    );

    const agent = new ExecutionAdkAgent();
    const runner = new InMemoryRunner({ agent, appName: 'finai-test' });
    const events = await collectEvents(runner);
    const text = extractText(events);

    // Agent should report the failure, not crash
    expect(text).toContain('AAPL');
    expect(text).toContain('FAILED');
    expect(text).toContain('Connection refused');
  });

  it('continues processing other actions after broker failure', async () => {
    // Stop-hit alert for AAPL (will fail)
    mockDb.alertRecord.findMany.mockResolvedValue([{
      ...STOP_HIT_ALERT,
      createdAt: new Date(),
    }]);

    // A normal pending action for MSFT (should succeed)
    mockDb.pendingAction.findMany.mockResolvedValue([{
      id: 'pa-msft-ok',
      actionType: 'NEW_ENTRY',
      status: 'AUTO_APPROVED',
      symbol: 'MSFT',
      goalId: 'goal-1',
      payload: { symbol: 'MSFT', side: 'BUY', orderType: 'MARKET', quantity: 5 },
      autoExecuteAt: new Date(Date.now() - 5_000),
      origin: 'agent',
      batchId: null,
      createdAt: new Date(),
      resolvedAt: null,
    }]);

    mockBrokerAdapter.getPositions.mockResolvedValue([AAPL_POSITION]);
    mockBrokerAdapter.cancelAllOrders.mockResolvedValue(undefined);

    // First call to placeOrder succeeds (MSFT entry), second fails (AAPL stop)
    mockBrokerAdapter.placeOrder
      .mockResolvedValueOnce({
        orderId: 'ord-msft', symbol: 'MSFT', side: 'BUY', type: 'MARKET',
        quantity: 5, status: 'FILLED', fillPrice: 350, filledQty: 5,
      })
      .mockRejectedValueOnce(new Error('Broker timeout'));

    const agent = new ExecutionAdkAgent();
    const runner = new InMemoryRunner({ agent, appName: 'finai-test' });
    const events = await collectEvents(runner);
    const text = extractText(events);

    // MSFT entry succeeded
    expect(text).toContain('MSFT: Executed BUY x5');
    // AAPL stop failed but was handled
    expect(text).toContain('AAPL');
    expect(text).toContain('FAILED');

    // Release any symbol locks
    const { SymbolLockManager } = await import('../../services/symbol-lock-manager.js');
    SymbolLockManager.getInstance().release('MSFT', 'goal-1');
  });
});
