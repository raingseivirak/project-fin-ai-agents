/**
 * Double-entry prevention scenario test.
 *
 * Verifies that two rapid SIGNAL_CONFIRMED events for the same symbol
 * do NOT produce two entries. The SymbolLockManager should block the
 * second entry attempt in the execution agent.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { PositionSizerAdkAgent } from '../../adk/agents/risk/position-sizer.js';
import { ExecutionAdkAgent } from '../../adk/agents/execution/execution-agent.js';
import { SymbolLockManager } from '../../services/symbol-lock-manager.js';
import { BadDayProtocolService } from '../../services/bad-day-protocol-service.js';
import { mockDb, mockBrokerAdapter, mockEventBus } from '../helpers/setup.js';
import { LONG_SIGNAL_AAPL, HEALTHY_PORTFOLIO, DEFAULT_GOAL } from '../fixtures/trading.js';

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  for await (const e of runner.runEphemeral({
    userId: 'test-user',
    newMessage: { role: 'user', parts: [{ text: 'run' }] },
  })) events.push(e);
  return events;
}

function extractText(events: Event[]): string {
  return events.map(e => e.content?.parts?.map(p => p.text).join('') ?? '').join(' ');
}

describe('Double-Entry Prevention', () => {
  beforeEach(async () => {
    const bdp = BadDayProtocolService.getInstance();
    if (bdp.isActive) await bdp.lift('test reset');

    const slm = SymbolLockManager.getInstance();
    slm.release('AAPL', slm.lockHolder('AAPL') ?? '');

    mockDb.portfolioSnapshot.findFirst.mockResolvedValue(HEALTHY_PORTFOLIO);
    mockDb.tradingGoal.findUnique.mockResolvedValue(DEFAULT_GOAL);
    mockDb.trade.findFirst.mockResolvedValue(null);
    mockDb.trade.update.mockResolvedValue({});
    mockDb.pendingAction.update.mockResolvedValue({});
    mockDb.alertRecord.findMany.mockResolvedValue([]);
  });

  it('blocks second entry for same symbol via SymbolLock', async () => {
    // Step 1: First pending action for AAPL executes normally
    const firstAction = {
      id: 'pa-double-1',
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
    };

    // Step 2: Second pending action for same AAPL from a different goal
    const secondAction = {
      ...firstAction,
      id: 'pa-double-2',
      goalId: 'goal-2',
    };

    mockDb.pendingAction.findMany.mockResolvedValue([firstAction, secondAction]);

    const agent = new ExecutionAdkAgent();
    const runner = new InMemoryRunner({ agent, appName: 'finai-test' });
    const events = await collectEvents(runner);
    const text = extractText(events);

    // First entry should execute
    expect(text).toContain('AAPL: Executed BUY x10');
    // Second entry should be blocked by symbol lock
    expect(text).toContain('symbol locked');

    // Only one placeOrder call
    expect(mockBrokerAdapter.placeOrder).toHaveBeenCalledTimes(1);

    // SymbolLock is held by the first goal
    const slm = SymbolLockManager.getInstance();
    expect(slm.isLocked('AAPL')).toBe(true);
    expect(slm.lockHolder('AAPL')).toBe('goal-1');

    slm.release('AAPL', 'goal-1');
  });

  it('allows entries for different symbols in same cycle', async () => {
    const aaplAction = {
      id: 'pa-multi-1',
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
    };

    const msftAction = {
      ...aaplAction,
      id: 'pa-multi-2',
      symbol: 'MSFT',
      payload: { symbol: 'MSFT', side: 'BUY', orderType: 'MARKET', quantity: 5 },
    };

    mockDb.pendingAction.findMany.mockResolvedValue([aaplAction, msftAction]);

    const agent = new ExecutionAdkAgent();
    const runner = new InMemoryRunner({ agent, appName: 'finai-test' });
    const events = await collectEvents(runner);
    const text = extractText(events);

    // Both should execute (different symbols)
    expect(text).toContain('AAPL: Executed BUY x10');
    expect(text).toContain('MSFT: Executed BUY x5');
    expect(mockBrokerAdapter.placeOrder).toHaveBeenCalledTimes(2);

    SymbolLockManager.getInstance().release('AAPL', 'goal-1');
    SymbolLockManager.getInstance().release('MSFT', 'goal-1');
  });
});
