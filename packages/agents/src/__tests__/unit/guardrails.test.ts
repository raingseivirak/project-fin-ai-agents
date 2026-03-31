/**
 * Unit tests for orchestrator guardrails.
 *
 * These test checkEntryGuardrails and checkExitGuardrails directly,
 * exercising every guard: BDP, symbol lock, market phase, max positions,
 * daily drawdown, and position size cap.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { checkEntryGuardrails, checkExitGuardrails } from '../../orchestrator/guardrails.js';
import type { TradeIntent, GuardrailContext } from '../../orchestrator/guardrails.js';
import { BadDayProtocolService } from '../../services/bad-day-protocol-service.js';
import { SymbolLockManager } from '../../services/symbol-lock-manager.js';
import { mockDb } from '../helpers/setup.js';
import {
  HEALTHY_PORTFOLIO,
  DRAWDOWN_PORTFOLIO,
  DEFAULT_GOAL,
} from '../fixtures/trading.js';

// ── Helpers ─────────────────────────────────────────────────────────────────

const baseIntent: TradeIntent = {
  symbol: 'AAPL',
  goalId: 'goal-1',
  side:   'BUY',
};

const openCtx: GuardrailContext = {
  exchange: 'XNYS',
  phase:    'MARKET_OPEN',
};

function setupPassingState() {
  // BDP inactive
  const bdp = BadDayProtocolService.getInstance();
  if (bdp.isActive) bdp.lift('test reset');

  // Release any symbol locks
  const slm = SymbolLockManager.getInstance();
  const holder = slm.lockHolder('AAPL');
  if (holder) slm.release('AAPL', holder);

  // DB defaults: 0 open trades, healthy portfolio, default goal
  mockDb.trade.count.mockResolvedValue(0);
  mockDb.tradingGoal.findUnique.mockResolvedValue(DEFAULT_GOAL);
  mockDb.portfolioSnapshot.findFirst.mockResolvedValue(HEALTHY_PORTFOLIO);
}

// ── checkEntryGuardrails ────────────────────────────────────────────────────

describe('checkEntryGuardrails', () => {
  beforeEach(() => {
    setupPassingState();
  });

  it('allows entry when all checks pass', async () => {
    const result = await checkEntryGuardrails(baseIntent, openCtx);
    expect(result.allowed).toBe(true);
  });

  it('blocks entry when BadDayProtocol is active', async () => {
    const bdp = BadDayProtocolService.getInstance();
    await bdp.trigger(1.5, 'Test drawdown');

    const result = await checkEntryGuardrails(baseIntent, openCtx);

    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('BadDayProtocol');

    await bdp.lift('cleanup');
  });

  it('blocks entry when symbol is locked by another goal', async () => {
    const slm = SymbolLockManager.getInstance();
    slm.tryLock('AAPL', 'goal-other');

    const result = await checkEntryGuardrails(baseIntent, openCtx);

    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('locked by another goal');

    slm.release('AAPL', 'goal-other');
  });

  it('blocks entry when market phase is CLOSED', async () => {
    const ctx: GuardrailContext = { exchange: 'XNYS', phase: 'CLOSED' };
    const result = await checkEntryGuardrails(baseIntent, ctx);

    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('CLOSED');
  });

  it('blocks entry when market phase is PRE_MARKET_PREP', async () => {
    const ctx: GuardrailContext = { exchange: 'XNYS', phase: 'PRE_MARKET_PREP' };
    const result = await checkEntryGuardrails(baseIntent, ctx);

    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('PRE_MARKET_PREP');
  });

  it('allows entry when phase is undefined (no phase info)', async () => {
    const ctx: GuardrailContext = { exchange: 'XNYS' };
    const result = await checkEntryGuardrails(baseIntent, ctx);

    expect(result.allowed).toBe(true);
  });

  it('blocks entry when max open positions reached', async () => {
    mockDb.trade.count.mockResolvedValue(5);

    const result = await checkEntryGuardrails(baseIntent, openCtx);

    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('Max open positions');
    expect(result.reason).toContain('5/5');
  });

  it('uses goal-specific maxOpenPositions when available', async () => {
    mockDb.trade.count.mockResolvedValue(3);
    mockDb.tradingGoal.findUnique.mockResolvedValue({
      ...DEFAULT_GOAL,
      riskParams: { ...DEFAULT_GOAL.riskParams, maxOpenPositions: 3 },
    });

    const result = await checkEntryGuardrails(baseIntent, openCtx);

    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('3/3');
  });

  it('blocks entry when daily drawdown is near the limit', async () => {
    // dailyPnlPct = -1.9 with maxDailyDrawdownPct = 2 → loss (1.9) >= 2 * 0.9 (1.8)
    mockDb.portfolioSnapshot.findFirst.mockResolvedValue(DRAWDOWN_PORTFOLIO);

    const result = await checkEntryGuardrails(baseIntent, openCtx);

    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('drawdown');
  });

  it('allows entry when drawdown is within safe range', async () => {
    mockDb.portfolioSnapshot.findFirst.mockResolvedValue({
      ...HEALTHY_PORTFOLIO,
      dailyPnlPct: -0.5, // well below 2 * 0.9 = 1.8 threshold
    });

    const result = await checkEntryGuardrails(baseIntent, openCtx);

    expect(result.allowed).toBe(true);
  });

  it('blocks entry when position size exceeds cap', async () => {
    // Portfolio = 100K, max = 10%, so max position = 10K
    // 200 shares * $60 = $12K = 12% → exceeds 10% * 1.05 = 10.5%
    const intent: TradeIntent = {
      ...baseIntent,
      quantity:   200,
      entryPrice: 60,
    };

    const result = await checkEntryGuardrails(intent, openCtx);

    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('Position size');
    expect(result.reason).toContain('exceeds max');
  });

  it('allows position size within tolerance', async () => {
    // Portfolio = 100K, max = 10% → 10K. 10 * $100 = $1K = 1%
    const intent: TradeIntent = {
      ...baseIntent,
      quantity:   10,
      entryPrice: 100,
    };

    const result = await checkEntryGuardrails(intent, openCtx);

    expect(result.allowed).toBe(true);
  });

  it('skips symbol lock check when no goalId', async () => {
    const slm = SymbolLockManager.getInstance();
    slm.tryLock('AAPL', 'other-goal');

    const intent: TradeIntent = { symbol: 'AAPL', side: 'BUY' };
    const result = await checkEntryGuardrails(intent, openCtx);

    // Without goalId, symbol lock is not checked
    expect(result.allowed).toBe(true);

    slm.release('AAPL', 'other-goal');
  });
});

// ── checkExitGuardrails ─────────────────────────────────────────────────────

describe('checkExitGuardrails', () => {
  beforeEach(() => {
    setupPassingState();
  });

  it('always allows exit when no goalId', async () => {
    const intent: TradeIntent = { symbol: 'AAPL', side: 'SELL' };
    const result = await checkExitGuardrails(intent);

    expect(result.allowed).toBe(true);
  });

  it('allows exit when open trade exists', async () => {
    mockDb.trade.findFirst.mockResolvedValue({
      id: 'trade-1', symbol: 'AAPL', status: 'OPEN', goalId: 'goal-1',
    });

    const intent: TradeIntent = { symbol: 'AAPL', goalId: 'goal-1', side: 'SELL' };
    const result = await checkExitGuardrails(intent);

    expect(result.allowed).toBe(true);
  });

  it('blocks exit when no open trade found', async () => {
    mockDb.trade.findFirst.mockResolvedValue(null);

    const intent: TradeIntent = { symbol: 'AAPL', goalId: 'goal-1', side: 'SELL' };
    const result = await checkExitGuardrails(intent);

    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('No open trade found');
    expect(result.reason).toContain('AAPL');
  });
});
