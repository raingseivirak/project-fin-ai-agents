/**
 * Unit tests for core trading safety services.
 *
 * OrderStateManager, SymbolLockManager, and BadDayProtocolService are
 * singletons that guard against double-orders, cross-goal conflicts,
 * and excessive drawdowns. These tests exercise them in isolation.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { OrderStateManager } from '../../services/order-state-manager.js';
import { SymbolLockManager } from '../../services/symbol-lock-manager.js';
import { BadDayProtocolService } from '../../services/bad-day-protocol-service.js';

// ── OrderStateManager ───────────────────────────────────────────────────────

describe('OrderStateManager', () => {
  let osm: OrderStateManager;

  beforeEach(() => {
    // Access the singleton and clear its internal state by cancelling everything
    osm = OrderStateManager.getInstance();
    // Clear any leftover state from previous tests
    for (const symbol of ['AAPL', 'MSFT', 'TSLA', 'GOOGL']) {
      osm.cancelAll(symbol);
    }
  });

  it('tracks a PENDING order by symbol', () => {
    osm.register({
      orderId: 'ord-1', symbol: 'AAPL', side: 'BUY',
      type: 'MARKET', quantity: 10, status: 'PENDING',
      fillPrice: undefined, filledQty: 0,
    });

    expect(osm.hasPending('AAPL')).toBe(true);
    expect(osm.getPendingOrderIds('AAPL')).toContain('ord-1');
  });

  it('does not track FILLED orders as pending', () => {
    osm.register({
      orderId: 'ord-2', symbol: 'MSFT', side: 'BUY',
      type: 'MARKET', quantity: 5, status: 'FILLED',
      fillPrice: 350, filledQty: 5,
    });

    expect(osm.hasPending('MSFT')).toBe(false);
    expect(osm.getPendingOrderIds('MSFT')).toHaveLength(0);
  });

  it('markFilled removes the order from pending set', () => {
    osm.register({
      orderId: 'ord-3', symbol: 'AAPL', side: 'BUY',
      type: 'LIMIT', quantity: 10, status: 'PENDING',
      fillPrice: undefined, filledQty: 0,
    });
    expect(osm.hasPending('AAPL')).toBe(true);

    osm.markFilled('ord-3', 150.50);

    expect(osm.hasPending('AAPL')).toBe(false);
    const order = osm.getOrder('ord-3');
    expect(order?.status).toBe('FILLED');
    expect(order?.fillPrice).toBe(150.50);
  });

  it('cancelAll returns pending IDs and marks them CANCELLED', () => {
    osm.register({
      orderId: 'ord-4', symbol: 'TSLA', side: 'BUY',
      type: 'LIMIT', quantity: 5, status: 'PENDING',
      fillPrice: undefined, filledQty: 0,
    });
    osm.register({
      orderId: 'ord-5', symbol: 'TSLA', side: 'BUY',
      type: 'LIMIT', quantity: 3, status: 'PENDING',
      fillPrice: undefined, filledQty: 0,
    });

    const cancelled = osm.cancelAll('TSLA');

    expect(cancelled).toHaveLength(2);
    expect(cancelled).toContain('ord-4');
    expect(cancelled).toContain('ord-5');
    expect(osm.hasPending('TSLA')).toBe(false);
    expect(osm.getOrder('ord-4')?.status).toBe('CANCELLED');
    expect(osm.getOrder('ord-5')?.status).toBe('CANCELLED');
  });

  it('hasPending returns false after all orders are filled', () => {
    osm.register({
      orderId: 'ord-6', symbol: 'GOOGL', side: 'BUY',
      type: 'MARKET', quantity: 2, status: 'PENDING',
      fillPrice: undefined, filledQty: 0,
    });

    osm.markFilled('ord-6', 175.00);
    expect(osm.hasPending('GOOGL')).toBe(false);
  });
});

// ── SymbolLockManager ───────────────────────────────────────────────────────

describe('SymbolLockManager', () => {
  let slm: SymbolLockManager;

  beforeEach(() => {
    slm = SymbolLockManager.getInstance();
    // Release any leftover locks
    for (const symbol of ['AAPL', 'MSFT', 'TSLA']) {
      const holder = slm.lockHolder(symbol);
      if (holder) slm.release(symbol, holder);
    }
  });

  it('tryLock succeeds for the first goal on a symbol', () => {
    expect(slm.tryLock('AAPL', 'goal-1')).toBe(true);
    expect(slm.isLocked('AAPL')).toBe(true);
    expect(slm.lockHolder('AAPL')).toBe('goal-1');
  });

  it('tryLock fails when a different goal already holds the lock', () => {
    slm.tryLock('MSFT', 'goal-1');

    expect(slm.tryLock('MSFT', 'goal-2')).toBe(false);
    expect(slm.lockHolder('MSFT')).toBe('goal-1');
  });

  it('tryLock succeeds when the same goal re-locks', () => {
    slm.tryLock('AAPL', 'goal-1');

    expect(slm.tryLock('AAPL', 'goal-1')).toBe(true);
  });

  it('release frees the lock for other goals', () => {
    slm.tryLock('TSLA', 'goal-1');
    slm.release('TSLA', 'goal-1');

    expect(slm.isLocked('TSLA')).toBe(false);
    expect(slm.tryLock('TSLA', 'goal-2')).toBe(true);
  });

  it('release is a no-op if called by a non-holder', () => {
    slm.tryLock('AAPL', 'goal-1');
    slm.release('AAPL', 'goal-2'); // wrong goal

    expect(slm.isLocked('AAPL')).toBe(true);
    expect(slm.lockHolder('AAPL')).toBe('goal-1');
  });

  it('handles case-insensitive symbols', () => {
    slm.tryLock('aapl', 'goal-1');

    expect(slm.isLocked('AAPL')).toBe(true);
    expect(slm.tryLock('Aapl', 'goal-2')).toBe(false);
  });
});

// ── BadDayProtocolService ───────────────────────────────────────────────────

describe('BadDayProtocolService', () => {
  let bdp: BadDayProtocolService;

  beforeEach(async () => {
    bdp = BadDayProtocolService.getInstance();
    // Ensure we start inactive
    if (bdp.isActive) {
      await bdp.lift('test reset');
    }
  });

  it('starts inactive', () => {
    expect(bdp.isActive).toBe(false);
  });

  it('trigger sets isActive to true', async () => {
    await bdp.trigger(1.5, 'Test drawdown');

    expect(bdp.isActive).toBe(true);
    const state = bdp.getState();
    expect(state.active).toBe(true);
    expect(state.drawdownPct).toBe(1.5);
    expect(state.triggerReason).toBe('Test drawdown');
    expect(state.triggeredAt).toBeInstanceOf(Date);
  });

  it('trigger is idempotent — second call does not overwrite', async () => {
    await bdp.trigger(1.0, 'First trigger');
    await bdp.trigger(2.0, 'Second trigger');

    const state = bdp.getState();
    expect(state.drawdownPct).toBe(1.0);
    expect(state.triggerReason).toBe('First trigger');
  });

  it('lift sets isActive to false', async () => {
    await bdp.trigger(1.0, 'Test');
    await bdp.lift('Market recovered');

    expect(bdp.isActive).toBe(false);
  });

  it('lift is idempotent — second call is a no-op', async () => {
    await bdp.trigger(1.0, 'Test');
    await bdp.lift('First lift');
    await bdp.lift('Second lift');

    expect(bdp.isActive).toBe(false);
  });

  it('getState returns correct snapshot', async () => {
    const state = bdp.getState();
    expect(state).toHaveProperty('active');
    expect(state).toHaveProperty('triggeredAt');
    expect(state).toHaveProperty('triggerReason');
    expect(state).toHaveProperty('drawdownPct');
  });
});
