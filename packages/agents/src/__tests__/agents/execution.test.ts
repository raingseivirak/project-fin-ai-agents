/**
 * Execution agent integration tests.
 *
 * Tests the ExecutionAdkAgent via InMemoryRunner with mocked broker and DB.
 * Validates:
 *   - Pending action execution (auto-approved entries)
 *   - BDP and symbol-lock gating for entries
 *   - Invalid payload handling
 *   - Stop-loss execution: MARKET orders (Gap#9), cancel-before-sell (Gap#10)
 *   - Slippage tracking from cached STOP_HIT events
 *   - Exit plan storage (Gap#12)
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { ExecutionAdkAgent } from '../../adk/agents/execution/execution-agent.js';
import { BadDayProtocolService } from '../../services/bad-day-protocol-service.js';
import { SymbolLockManager } from '../../services/symbol-lock-manager.js';
import { OrderStateManager } from '../../services/order-state-manager.js';
import { mockDb, mockBrokerAdapter, mockEventBus } from '../helpers/setup.js';
import {
  PENDING_ENTRY_ACTION,
  PENDING_ACTION_INVALID,
  STOP_HIT_ALERT,
  AAPL_POSITION,
} from '../fixtures/trading.js';

// ── Helpers ─────────────────────────────────────────────────────────────────

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  const gen = runner.runEphemeral({
    userId:     'test-user',
    newMessage: { role: 'user', parts: [{ text: 'execute' }] },
  });
  for await (const event of gen) {
    events.push(event);
  }
  return events;
}

function extractText(events: Event[]): string {
  return events
    .map(e => e.content?.parts?.map(p => p.text).join('') ?? '')
    .join(' ');
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('ExecutionAdkAgent', () => {
  let agent: ExecutionAdkAgent;
  let runner: InMemoryRunner;

  beforeEach(async () => {
    // Ensure singletons are in clean state
    const bdp = BadDayProtocolService.getInstance();
    if (bdp.isActive) await bdp.lift('test reset');

    const slm = SymbolLockManager.getInstance();
    for (const s of ['AAPL', 'MSFT', 'TSLA']) {
      const h = slm.lockHolder(s);
      if (h) slm.release(s, h);
    }

    const osm = OrderStateManager.getInstance();
    for (const s of ['AAPL', 'MSFT', 'TSLA']) {
      osm.cancelAll(s);
    }

    // Default DB: no pending actions, no alerts
    mockDb.pendingAction.findMany.mockResolvedValue([]);
    mockDb.alertRecord.findMany.mockResolvedValue([]);
    mockDb.pendingAction.update.mockImplementation(async (args: any) =>
      Promise.resolve({ ...args.data, id: args.where?.id }),
    );
    mockDb.trade.findFirst.mockResolvedValue(null);

    // Default broker: no positions
    mockBrokerAdapter.getPositions.mockResolvedValue([]);
    mockBrokerAdapter.placeOrder.mockResolvedValue({
      orderId: 'test-order-1', symbol: 'AAPL', side: 'BUY',
      type: 'MARKET', quantity: 10, status: 'FILLED',
      fillPrice: 150, filledQty: 10,
    });
    mockBrokerAdapter.cancelOrder.mockResolvedValue(true);
    mockBrokerAdapter.cancelAllOrders.mockResolvedValue(undefined);

    agent = new ExecutionAdkAgent();
    runner = new InMemoryRunner({ agent, appName: 'finai-test' });
  });

  // ── Pending Action Execution ──────────────────────────────────────────

  describe('pending action execution', () => {
    it('executes an auto-approved entry action', async () => {
      mockDb.pendingAction.findMany.mockResolvedValue([PENDING_ENTRY_ACTION]);

      const events = await collectEvents(runner);
      const text = extractText(events);

      expect(text).toContain('Executed BUY');
      expect(text).toContain('AAPL');
      expect(mockBrokerAdapter.placeOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          symbol: 'AAPL',
          side:   'BUY',
          type:   'MARKET',
          quantity: 10,
        }),
      );

      // Action should be marked as EXECUTED
      expect(mockDb.pendingAction.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'pa-entry-1' },
          data: expect.objectContaining({ status: 'EXECUTED' }),
        }),
      );
    });

    it('blocks NEW_ENTRY when BadDayProtocol is active', async () => {
      const bdp = BadDayProtocolService.getInstance();
      await bdp.trigger(1.5, 'Test');

      mockDb.pendingAction.findMany.mockResolvedValue([PENDING_ENTRY_ACTION]);

      const events = await collectEvents(runner);
      const text = extractText(events);

      expect(text).toContain('BadDayProtocol active');
      expect(mockBrokerAdapter.placeOrder).not.toHaveBeenCalled();

      await bdp.lift('cleanup');
    });

    it('skips entry when symbol is locked by another goal', async () => {
      const slm = SymbolLockManager.getInstance();
      slm.tryLock('AAPL', 'goal-other');

      mockDb.pendingAction.findMany.mockResolvedValue([PENDING_ENTRY_ACTION]);

      const events = await collectEvents(runner);
      const text = extractText(events);

      expect(text).toContain('symbol locked');
      expect(mockBrokerAdapter.placeOrder).not.toHaveBeenCalled();

      slm.release('AAPL', 'goal-other');
    });

    it('cancels action with invalid payload (missing symbol)', async () => {
      mockDb.pendingAction.findMany.mockResolvedValue([PENDING_ACTION_INVALID]);

      const events = await collectEvents(runner);

      expect(mockDb.pendingAction.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'pa-invalid' },
          data: expect.objectContaining({ status: 'CANCELLED' }),
        }),
      );
      expect(mockBrokerAdapter.placeOrder).not.toHaveBeenCalled();
    });
  });

  // ── Stop-Loss Execution (Gap#9 + Gap#10) ──────────────────────────────

  describe('stop-loss execution', () => {
    it('triggers MARKET sell on stop hit when position exists', async () => {
      mockDb.alertRecord.findMany.mockResolvedValue([STOP_HIT_ALERT]);
      mockBrokerAdapter.getPositions.mockResolvedValue([AAPL_POSITION]);
      mockBrokerAdapter.placeOrder.mockResolvedValue({
        orderId: 'sell-order-1', symbol: 'AAPL', side: 'SELL',
        type: 'MARKET', quantity: 10, status: 'FILLED',
        fillPrice: 142, filledQty: 10,
      });

      const events = await collectEvents(runner);
      const text = extractText(events);

      expect(text).toContain('Emergency stop sell');
      expect(mockBrokerAdapter.placeOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          symbol: 'AAPL',
          side:   'SELL',
          type:   'MARKET',
          quantity: 10,
        }),
      );
    });

    it('cancels pending orders before stop sell (Gap#10)', async () => {
      // Register pending BUY orders in OSM
      const osm = OrderStateManager.getInstance();
      osm.register({
        orderId: 'pending-buy-1', symbol: 'AAPL', side: 'BUY',
        type: 'LIMIT', quantity: 5, status: 'PENDING',
        fillPrice: undefined, filledQty: 0,
      });
      osm.register({
        orderId: 'pending-buy-2', symbol: 'AAPL', side: 'BUY',
        type: 'LIMIT', quantity: 3, status: 'PENDING',
        fillPrice: undefined, filledQty: 0,
      });

      mockDb.alertRecord.findMany.mockResolvedValue([STOP_HIT_ALERT]);
      mockBrokerAdapter.getPositions.mockResolvedValue([AAPL_POSITION]);
      mockBrokerAdapter.placeOrder.mockResolvedValue({
        orderId: 'sell-order-2', symbol: 'AAPL', side: 'SELL',
        type: 'MARKET', quantity: 10, status: 'FILLED',
        fillPrice: 142, filledQty: 10,
      });

      const events = await collectEvents(runner);
      const text = extractText(events);

      expect(text).toContain('Cancelled 2 pending order(s)');
      expect(mockBrokerAdapter.cancelOrder).toHaveBeenCalledWith('pending-buy-1');
      expect(mockBrokerAdapter.cancelOrder).toHaveBeenCalledWith('pending-buy-2');
      // Safety net: cancelAllOrders also called
      expect(mockBrokerAdapter.cancelAllOrders).toHaveBeenCalledWith('AAPL');
      // Then the MARKET sell
      expect(mockBrokerAdapter.placeOrder).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'MARKET', side: 'SELL' }),
      );
    });

    it('does not place sell when no position exists', async () => {
      mockDb.alertRecord.findMany.mockResolvedValue([STOP_HIT_ALERT]);
      mockBrokerAdapter.getPositions.mockResolvedValue([]); // no position

      const events = await collectEvents(runner);

      // placeOrder should NOT have been called for a sell
      const sellCalls = mockBrokerAdapter.placeOrder.mock.calls.filter(
        (c: any[]) => c[0]?.side === 'SELL',
      );
      expect(sellCalls).toHaveLength(0);
    });
  });

  // ── Slippage Recording ────────────────────────────────────────────────

  describe('slippage tracking', () => {
    it('records slippage from cached STOP_HIT metadata', async () => {
      // Simulate STOP_HIT event arriving via EventBus (the agent subscribes in constructor)
      // Since EventBus is mocked, we need to manually invoke the on-callback
      // The agent registered `bus.on('STOP_HIT', callback)` in its constructor.
      // We can check the mock's on() calls to find the callback and invoke it.
      const onCalls = mockEventBus.instance.on.mock.calls;
      const stopHitCallback = onCalls.find((c: any[]) => c[0] === 'STOP_HIT');

      if (stopHitCallback) {
        // Invoke the callback to populate the cache
        stopHitCallback[1]({
          payload: {
            symbol:       'AAPL',
            stopPrice:    145.00,
            currentPrice: 143.00,
            gapBelow:     2.00,
            tradeId:      'trade-1',
            goalId:       'goal-1',
          },
        });
      }

      mockDb.alertRecord.findMany.mockResolvedValue([STOP_HIT_ALERT]);
      mockBrokerAdapter.getPositions.mockResolvedValue([AAPL_POSITION]);
      mockBrokerAdapter.placeOrder.mockResolvedValue({
        orderId: 'sell-order-3', symbol: 'AAPL', side: 'SELL',
        type: 'MARKET', quantity: 10, status: 'FILLED',
        fillPrice: 142, filledQty: 10,
      });

      const events = await collectEvents(runner);
      const text = extractText(events);

      // Should include slippage info in output
      expect(text).toContain('stop:');
      expect(text).toContain('slippage:');

      // ORDER_FILLED event should include stopExitMeta
      const emitCalls = mockEventBus.instance.emit.mock.calls;
      const filledCall = emitCalls.find((c: any[]) => c[0] === 'ORDER_FILLED');
      expect(filledCall).toBeDefined();
      if (filledCall) {
        const payload = filledCall[1];
        expect(payload.stopExitMeta).toBeDefined();
        expect(payload.stopExitMeta.stopPrice).toBe(145.00);
        expect(payload.stopExitMeta.fillPrice).toBe(142);
        expect(payload.stopExitMeta.slippage).toBe(3);
      }
    });
  });

  // ── Exit Plan Storage (Gap#12) ────────────────────────────────────────

  describe('exit plan storage', () => {
    it('stores exit plan on trade after NEW_ENTRY fills', async () => {
      const actionWithExitPlan = {
        ...PENDING_ENTRY_ACTION,
        payload: {
          ...PENDING_ENTRY_ACTION.payload,
          exitPlan: {
            t1Fraction: 0.33,
            t2Fraction: 0.33,
            runnerFraction: 0.34,
            trailingStopPct: 2.0,
          },
        },
      };
      mockDb.pendingAction.findMany.mockResolvedValue([actionWithExitPlan]);

      // Simulate: placeOrder returns with fillPrice
      mockBrokerAdapter.placeOrder.mockResolvedValue({
        orderId: 'entry-order', symbol: 'AAPL', side: 'BUY',
        type: 'MARKET', quantity: 10, status: 'FILLED',
        fillPrice: 150, filledQty: 10,
      });

      // Simulate: open trade exists for this symbol/goal
      mockDb.trade.findFirst.mockResolvedValue({
        id: 'trade-for-exit-plan', symbol: 'AAPL', status: 'OPEN', goalId: 'goal-1',
      });
      mockDb.trade.update.mockResolvedValue({});

      const events = await collectEvents(runner);
      const text = extractText(events);

      expect(text).toContain('Executed BUY');

      // trade.update should have been called with the exit plan
      expect(mockDb.trade.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'trade-for-exit-plan' },
          data: expect.objectContaining({
            exitPlan: expect.objectContaining({ trailingStopPct: 2.0 }),
          }),
        }),
      );
    });
  });

  // ── No-op case ────────────────────────────────────────────────────────

  describe('idle state', () => {
    it('reports no pending actions when nothing to execute', async () => {
      const events = await collectEvents(runner);
      const text = extractText(events);

      expect(text).toContain('No pending actions to execute');
    });
  });
});
