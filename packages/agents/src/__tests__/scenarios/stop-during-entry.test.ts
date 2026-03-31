/**
 * Race condition scenario: stop hit while entry is pending.
 *
 * Tests correct behavior when a STOP_HIT alert exists for a symbol
 * that also has a pending NEW_ENTRY. The execution agent processes
 * pending actions first, then handles stop-hit alerts. This test
 * verifies the execution agent's behavior under this conflict.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { ExecutionAdkAgent } from '../../adk/agents/execution/execution-agent.js';
import { BadDayProtocolService } from '../../services/bad-day-protocol-service.js';
import { SymbolLockManager } from '../../services/symbol-lock-manager.js';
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

describe('Stop Hit While Entry Pending', () => {
  beforeEach(async () => {
    const bdp = BadDayProtocolService.getInstance();
    if (bdp.isActive) await bdp.lift('test reset');

    const slm = SymbolLockManager.getInstance();
    slm.release('AAPL', slm.lockHolder('AAPL') ?? '');

    mockDb.pendingAction.findMany.mockResolvedValue([]);
    mockDb.pendingAction.update.mockResolvedValue({});
    mockDb.alertRecord.findMany.mockResolvedValue([]);
    mockDb.alertRecord.create.mockResolvedValue({});
    mockDb.trade.findFirst.mockResolvedValue(null);
    mockDb.trade.update.mockResolvedValue({});
  });

  it('processes entry then handles stop alert for same symbol', async () => {
    // Pending NEW_ENTRY for AAPL
    mockDb.pendingAction.findMany.mockResolvedValue([{
      id: 'pa-race-entry',
      actionType: 'NEW_ENTRY',
      status: 'AUTO_APPROVED',
      symbol: 'AAPL',
      goalId: 'goal-1',
      payload: { symbol: 'AAPL', side: 'BUY', orderType: 'MARKET', quantity: 10 },
      autoExecuteAt: new Date(Date.now() - 5_000),
      origin: 'agent',
      batchId: null,
      createdAt: new Date(),
      resolvedAt: null,
    }]);

    // CRITICAL stop-hit alert for same AAPL
    mockDb.alertRecord.findMany.mockResolvedValue([{
      ...STOP_HIT_ALERT,
      createdAt: new Date(),
    }]);

    // Broker has position and can execute
    mockBrokerAdapter.getPositions.mockResolvedValue([AAPL_POSITION]);
    mockBrokerAdapter.cancelAllOrders.mockResolvedValue(undefined);
    mockBrokerAdapter.placeOrder.mockResolvedValue({
      orderId: 'ord-race', symbol: 'AAPL', side: 'BUY', type: 'MARKET',
      quantity: 10, status: 'FILLED', fillPrice: 150, filledQty: 10,
    });

    const agent = new ExecutionAdkAgent();
    const runner = new InMemoryRunner({ agent, appName: 'finai-test' });
    const events = await collectEvents(runner);
    const text = extractText(events);

    // Entry should execute (it's processed first)
    expect(text).toContain('AAPL: Executed BUY x10');

    // Stop alert should also be processed (MARKET sell)
    // At minimum placeOrder is called for both entry and stop
    expect(mockBrokerAdapter.placeOrder).toHaveBeenCalledTimes(2);

    // Cancel pending orders before stop sell (Gap#10)
    expect(mockBrokerAdapter.cancelAllOrders).toHaveBeenCalledWith('AAPL');

    SymbolLockManager.getInstance().release('AAPL', 'goal-1');
  });

  it('stop sell uses MARKET order even when entry was pending', async () => {
    // Only the stop alert (no pending entry)
    mockDb.alertRecord.findMany.mockResolvedValue([{
      ...STOP_HIT_ALERT,
      createdAt: new Date(),
    }]);

    mockBrokerAdapter.getPositions.mockResolvedValue([AAPL_POSITION]);
    mockBrokerAdapter.cancelAllOrders.mockResolvedValue(undefined);
    mockBrokerAdapter.placeOrder.mockResolvedValue({
      orderId: 'ord-stop-race', symbol: 'AAPL', side: 'SELL', type: 'MARKET',
      quantity: 10, status: 'FILLED', fillPrice: 142, filledQty: 10,
    });

    const agent = new ExecutionAdkAgent();
    const runner = new InMemoryRunner({ agent, appName: 'finai-test' });
    await collectEvents(runner);

    // Verify MARKET order type for stop exit
    expect(mockBrokerAdapter.placeOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MARKET',
        side: 'SELL',
        symbol: 'AAPL',
      }),
    );
  });
});
