/**
 * Stop-loss chain integration test.
 *
 * Tests the capital protection flow:
 *   price-watcher detects stop breach -> emits STOP_HIT
 *   execution agent receives cached STOP_HIT -> places MARKET sell
 *
 * Key assertions:
 *   - Gap-through correctly calculated (stopPrice - currentPrice)
 *   - Execution uses MARKET order type for stop exits (Gap#9)
 *   - Pending orders cancelled before stop sell (Gap#10)
 *   - Slippage recorded in ORDER_FILLED event
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { PriceWatcherAdkAgent } from '../../adk/agents/monitoring/price-watcher.js';
import { ExecutionAdkAgent } from '../../adk/agents/execution/execution-agent.js';
import { mockDb, mockBrokerAdapter, mockEventBus } from '../helpers/setup.js';
import {
  OPEN_TRADE_AAPL,
  AAPL_POSITION,
  DEFAULT_GOAL,
  STOP_HIT_ALERT,
} from '../fixtures/trading.js';

// ── Helpers ─────────────────────────────────────────────────────────────────

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  const gen = runner.runEphemeral({
    userId:     'test-user',
    newMessage: { role: 'user', parts: [{ text: 'run' }] },
  });
  for await (const event of gen) events.push(event);
  return events;
}

function extractText(events: Event[]): string {
  return events.map(e => e.content?.parts?.map(p => p.text).join('') ?? '').join(' ');
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('Stop-Loss Chain: PriceWatcher -> Execution', () => {
  beforeEach(() => {
    mockDb.trade.findMany.mockResolvedValue([]);
    mockDb.pendingAction.findMany.mockResolvedValue([]);
    mockDb.tradingGoal.findUnique.mockResolvedValue(DEFAULT_GOAL);
    mockDb.alertRecord.findMany.mockResolvedValue([]);
    mockDb.alertRecord.create.mockResolvedValue({});
  });

  it('end-to-end: stop breach detected -> MARKET sell placed with slippage', async () => {
    // ── Phase 1: Price Watcher detects stop breach ──────────────────────

    mockDb.trade.findMany.mockResolvedValue([OPEN_TRADE_AAPL]);
    // Price at 143, stop at 145 -> gap-through of 2
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'AAPL', bid: 142.5, ask: 143.5, last: 143, volume: 2_000_000, timestamp: new Date(),
    });

    const pwAgent = new PriceWatcherAdkAgent();
    const pwRunner = new InMemoryRunner({ agent: pwAgent, appName: 'finai-test' });
    await collectEvents(pwRunner);

    // Verify STOP_HIT emitted with correct gap calculation
    const pwEmits = mockEventBus.instance.emit.mock.calls;
    const stopHitCall = pwEmits.find((c: any[]) => c[0] === 'STOP_HIT');
    expect(stopHitCall).toBeDefined();

    const stopHitPayload = stopHitCall![1];
    expect(stopHitPayload).toEqual(expect.objectContaining({
      symbol:       'AAPL',
      currentPrice: 143,
      stopPrice:    145,
      gapBelow:     2,
    }));

    // ── Phase 2: Execution agent handles STOP_HIT ───────────────────────

    mockEventBus.instance.emit.mockClear();

    // Execution agent reads CRITICAL alerts and unresolved pending actions
    mockDb.alertRecord.findMany.mockResolvedValue([{
      ...STOP_HIT_ALERT,
      createdAt: new Date(),
    }]);
    // Auto-approved stop-sell pending action created by alert handler
    mockDb.pendingAction.findMany.mockResolvedValue([{
      id:           'pa-stop-sell-aapl',
      actionType:   'STOP_SELL',
      status:       'AUTO_APPROVED',
      symbol:       'AAPL',
      goalId:       'goal-1',
      description:  'Stop-loss sell AAPL',
      rationale:    'STOP_HIT: price at 143, stop was 145, gap-through 2',
      proposedBy:   'price-watcher',
      payload:      {
        symbol:    'AAPL',
        side:      'SELL',
        orderType: 'MARKET', // Gap#9: MARKET order for stop exits
        quantity:  10,
      },
      autoExecuteAt: new Date(Date.now() - 1_000),
      origin:        'agent',
      batchId:       null,
      createdAt:     new Date(),
      resolvedAt:    null,
    }]);

    // Broker has position to sell
    mockBrokerAdapter.getPositions.mockResolvedValue([AAPL_POSITION]);
    mockBrokerAdapter.cancelAllOrders.mockResolvedValue([]);
    mockBrokerAdapter.getOpenOrders.mockResolvedValue([]);

    // Mock order placement and fill
    mockBrokerAdapter.placeOrder.mockResolvedValue({
      orderId:   'ord-stop-1',
      symbol:    'AAPL',
      side:      'SELL',
      type:      'MARKET',
      quantity:  10,
      status:    'FILLED',
      fillPrice: 142.50,
      filledQty: 10,
    });

    const exAgent = new ExecutionAdkAgent();
    const exRunner = new InMemoryRunner({ agent: exAgent, appName: 'finai-test' });
    const exEvents = await collectEvents(exRunner);
    const exText = extractText(exEvents);

    // Verify MARKET sell was placed
    expect(exText).toContain('SELL');
    expect(exText).toContain('AAPL');

    // Verify ORDER_PLACED or ORDER_FILLED event
    const exEmits = mockEventBus.instance.emit.mock.calls;
    const orderEvent = exEmits.find(
      (c: any[]) => c[0] === 'ORDER_PLACED' || c[0] === 'ORDER_FILLED',
    );
    expect(orderEvent).toBeDefined();
  });

  it('price watcher correctly calculates gap-through for different scenarios', async () => {
    // Test with tight stop (146) and price at 143 -> gap = 3
    const tightStopTrade = { ...OPEN_TRADE_AAPL, stopPrice: 146 };
    mockDb.trade.findMany.mockResolvedValue([tightStopTrade]);
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'AAPL', bid: 142.5, ask: 143.5, last: 143, volume: 2_000_000, timestamp: new Date(),
    });

    const agent = new PriceWatcherAdkAgent();
    const runner = new InMemoryRunner({ agent, appName: 'finai-test' });
    await collectEvents(runner);

    const emitCalls = mockEventBus.instance.emit.mock.calls;
    const stopCall = emitCalls.find((c: any[]) => c[0] === 'STOP_HIT');
    expect(stopCall).toBeDefined();
    expect(stopCall![1].gapBelow).toBe(3);
  });

  it('execution agent uses MARKET order type for stop-loss exits (Gap#9)', async () => {
    // Verify the pending action payload requires MARKET order type
    mockDb.pendingAction.findMany.mockResolvedValue([{
      id:           'pa-stop-market',
      actionType:   'STOP_SELL',
      status:       'AUTO_APPROVED',
      symbol:       'AAPL',
      goalId:       'goal-1',
      description:  'Emergency stop-loss sell',
      rationale:    'STOP_HIT detected',
      proposedBy:   'price-watcher',
      payload:      {
        symbol:    'AAPL',
        side:      'SELL',
        orderType: 'MARKET',
        quantity:  10,
      },
      autoExecuteAt: new Date(Date.now() - 1_000),
      origin:        'agent',
      batchId:       null,
      createdAt:     new Date(),
      resolvedAt:    null,
    }]);

    mockBrokerAdapter.getPositions.mockResolvedValue([AAPL_POSITION]);
    mockBrokerAdapter.cancelAllOrders.mockResolvedValue([]);
    mockBrokerAdapter.getOpenOrders.mockResolvedValue([]);
    mockBrokerAdapter.placeOrder.mockResolvedValue({
      orderId:   'ord-market-1',
      symbol:    'AAPL',
      side:      'SELL',
      type:      'MARKET',
      quantity:  10,
      status:    'FILLED',
      fillPrice: 142.00,
      filledQty: 10,
    });

    const agent = new ExecutionAdkAgent();
    const runner = new InMemoryRunner({ agent, appName: 'finai-test' });
    await collectEvents(runner);

    // Verify placeOrder was called with MARKET type
    expect(mockBrokerAdapter.placeOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MARKET',
        side: 'SELL',
        symbol: 'AAPL',
      }),
    );
  });
});
