/**
 * Position sizer agent integration tests.
 *
 * Tests the PositionSizerAdkAgent via InMemoryRunner with mocked DB.
 * Validates fixed-fraction risk math, BDP blocking, cash/portfolio caps,
 * and signal validation (stop/entry price sanity checks).
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { PositionSizerAdkAgent } from '../../adk/agents/risk/position-sizer.js';
import { BadDayProtocolService } from '../../services/bad-day-protocol-service.js';
import { mockDb, mockEventBus } from '../helpers/setup.js';
import {
  LONG_SIGNAL_AAPL,
  SHORT_SIGNAL_TSLA,
  INVALID_LONG_STOP_ABOVE,
  INVALID_SHORT_STOP_BELOW,
  SIGNAL_MISSING_PRICES,
  HEALTHY_PORTFOLIO,
  LOW_CASH_PORTFOLIO,
  DEFAULT_GOAL,
  TIGHT_RISK_GOAL,
} from '../fixtures/trading.js';

// ── Helpers ─────────────────────────────────────────────────────────────────

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  const gen = runner.runEphemeral({
    userId:     'test-user',
    newMessage: { role: 'user', parts: [{ text: 'size positions' }] },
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

describe('PositionSizerAdkAgent', () => {
  let agent: PositionSizerAdkAgent;
  let runner: InMemoryRunner;

  beforeEach(async () => {
    agent = new PositionSizerAdkAgent();
    runner = new InMemoryRunner({ agent, appName: 'finai-test' });

    // Ensure BDP is inactive
    const bdp = BadDayProtocolService.getInstance();
    if (bdp.isActive) await bdp.lift('test reset');

    // Default: no signals, healthy portfolio, default goal
    mockDb.signalRecord.findMany.mockResolvedValue([]);
    mockDb.portfolioSnapshot.findFirst.mockResolvedValue(HEALTHY_PORTFOLIO);
    mockDb.tradingGoal.findUnique.mockResolvedValue(DEFAULT_GOAL);
  });

  // ── BDP Gate ────────────────────────────────────────────────────────────

  it('blocks all sizing when BadDayProtocol is active', async () => {
    const bdp = BadDayProtocolService.getInstance();
    await bdp.trigger(1.5, 'Test drawdown');

    mockDb.signalRecord.findMany.mockResolvedValue([LONG_SIGNAL_AAPL]);

    const events = await collectEvents(runner);
    const text = extractText(events);

    expect(text).toContain('BadDayProtocol active');
    expect(text).toContain('no new entries allowed');

    // signalRecord should NOT have been queried
    expect(mockDb.signalRecord.findMany).not.toHaveBeenCalled();

    await bdp.lift('cleanup');
  });

  // ── No Data ─────────────────────────────────────────────────────────────

  it('reports no confirmed signals when none exist', async () => {
    mockDb.signalRecord.findMany.mockResolvedValue([]);

    const events = await collectEvents(runner);
    const text = extractText(events);

    expect(text).toContain('No confirmed signals to size');
  });

  it('reports missing portfolio snapshot', async () => {
    mockDb.signalRecord.findMany.mockResolvedValue([LONG_SIGNAL_AAPL]);
    mockDb.portfolioSnapshot.findFirst.mockResolvedValue(null);

    const events = await collectEvents(runner);
    const text = extractText(events);

    expect(text).toContain('No portfolio snapshot available');
  });

  // ── Valid Signal Sizing ─────────────────────────────────────────────────

  it('computes correct position size for a valid LONG signal', async () => {
    mockDb.signalRecord.findMany.mockResolvedValue([LONG_SIGNAL_AAPL]);

    const events = await collectEvents(runner);
    const text = extractText(events);

    // AAPL: entry=150, stop=145, risk/share=5
    // Portfolio=100K, stopLossPct=2% → riskDollars = 100K * 0.02 = 2000
    // quantity = 2000 / 5 = 400
    // Cap by portfolio %: (100K * 0.10) / 150 = 66.67 → 66
    // Cap by cash: (50K * 0.95) / 150 = 316.67 → 316
    // Final = min(400, 66, 316) = 66
    expect(text).toContain('AAPL');
    expect(text).toContain('APPROVED');
    expect(text).toContain('x66');

    // RISK_APPROVED event should have been emitted
    const emitCalls = mockEventBus.instance.emit.mock.calls;
    const approvalCall = emitCalls.find((c: any[]) => c[0] === 'RISK_APPROVED');
    expect(approvalCall).toBeDefined();
    expect(approvalCall![1].quantity).toBe(66);
    expect(approvalCall![1].signal.symbol).toBe('AAPL');
  });

  // ── Signal Validation ───────────────────────────────────────────────────

  it('rejects LONG signal with stop above entry', async () => {
    mockDb.signalRecord.findMany.mockResolvedValue([INVALID_LONG_STOP_ABOVE]);

    const events = await collectEvents(runner);
    const text = extractText(events);

    expect(text).toContain('REJECTED');
    expect(text).toContain('stop above entry');
  });

  it('rejects SHORT signal with stop below entry', async () => {
    mockDb.signalRecord.findMany.mockResolvedValue([INVALID_SHORT_STOP_BELOW]);

    const events = await collectEvents(runner);
    const text = extractText(events);

    expect(text).toContain('REJECTED');
    expect(text).toContain('stop below entry');
  });

  it('rejects signal with missing entry/stop prices', async () => {
    mockDb.signalRecord.findMany.mockResolvedValue([SIGNAL_MISSING_PRICES]);

    const events = await collectEvents(runner);
    const text = extractText(events);

    expect(text).toContain('REJECTED');
    expect(text).toContain('missing entry/stop price');

    const emitCalls = mockEventBus.instance.emit.mock.calls;
    const rejectionCall = emitCalls.find((c: any[]) => c[0] === 'RISK_REJECTED');
    expect(rejectionCall).toBeDefined();
  });

  // ── Cash-limited Sizing ─────────────────────────────────────────────────

  it('caps quantity by available cash when cash is low', async () => {
    mockDb.signalRecord.findMany.mockResolvedValue([LONG_SIGNAL_AAPL]);
    mockDb.portfolioSnapshot.findFirst.mockResolvedValue(LOW_CASH_PORTFOLIO);

    const events = await collectEvents(runner);
    const text = extractText(events);

    // Cash = 500, entry = 150
    // cashCap = (500 * 0.95) / 150 = 3.16 → 3
    // riskCap = (100K * 0.02) / 5 = 400
    // portfolioCap = (100K * 0.10) / 150 = 66
    // Final = min(400, 66, 3) = 3
    expect(text).toContain('APPROVED');
    expect(text).toContain('x3');
  });

  // ── Portfolio-limited Sizing ────────────────────────────────────────────

  it('caps quantity by max position size percentage', async () => {
    mockDb.signalRecord.findMany.mockResolvedValue([LONG_SIGNAL_AAPL]);
    mockDb.tradingGoal.findUnique.mockResolvedValue(TIGHT_RISK_GOAL);

    const events = await collectEvents(runner);
    const text = extractText(events);

    // TIGHT_RISK_GOAL: maxPositionSizePct=5%, stopLossPct=1%
    // riskDollars = 100K * 0.01 = 1000
    // riskPerShare = 5 → riskCap = 200
    // portfolioCap = (100K * 0.05) / 150 = 33.33 → 33
    // cashCap = (50K * 0.95) / 150 = 316
    // Final = min(200, 33, 316) = 33
    expect(text).toContain('APPROVED');
    expect(text).toContain('x33');
  });

  // ── Zero Quantity ───────────────────────────────────────────────────────

  it('rejects when computed quantity floors to zero', async () => {
    // Entry price so high that quantity = 0 after floor
    const expensiveSignal = {
      ...LONG_SIGNAL_AAPL,
      id:         'sig-expensive',
      entryPrice: 99_000,
      stopPrice:  98_000,
    };
    mockDb.signalRecord.findMany.mockResolvedValue([expensiveSignal]);

    const events = await collectEvents(runner);
    const text = extractText(events);

    // riskDollars = 100K * 0.02 = 2000
    // riskPerShare = 1000 → riskCap = 2
    // portfolioCap = (100K * 0.10) / 99000 = 0.10 → floor(0) = 0
    expect(text).toContain('REJECTED');
    expect(text).toContain('quantity = 0');

    const emitCalls = mockEventBus.instance.emit.mock.calls;
    const rejectionCall = emitCalls.find((c: any[]) => c[0] === 'RISK_REJECTED');
    expect(rejectionCall).toBeDefined();
  });
});
