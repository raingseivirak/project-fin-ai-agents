/**
 * Portfolio risk agent integration tests.
 *
 * Tests the PortfolioRiskAdkAgent via InMemoryRunner with mocked DB.
 * Validates drawdown detection, BDP triggering, warning alerts,
 * and max positions check.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { PortfolioRiskAdkAgent } from '../../adk/agents/risk/portfolio-risk.js';
import { BadDayProtocolService } from '../../services/bad-day-protocol-service.js';
import { mockDb, mockEventBus } from '../helpers/setup.js';
import { DEFAULT_GOAL, HEALTHY_PORTFOLIO } from '../fixtures/trading.js';

// ── Helpers ─────────────────────────────────────────────────────────────────

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  const gen = runner.runEphemeral({
    userId:     'test-user',
    newMessage: { role: 'user', parts: [{ text: 'check risk' }] },
  });
  for await (const event of gen) events.push(event);
  return events;
}

function extractText(events: Event[]): string {
  return events.map(e => e.content?.parts?.map(p => p.text).join('') ?? '').join(' ');
}

function parseOutput(events: Event[]): any {
  const text = extractText(events);
  try { return JSON.parse(text.trim()); } catch { return text; }
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('PortfolioRiskAdkAgent', () => {
  let agent: PortfolioRiskAdkAgent;
  let runner: InMemoryRunner;

  beforeEach(async () => {
    agent = new PortfolioRiskAdkAgent();
    runner = new InMemoryRunner({ agent, appName: 'finai-test' });

    const bdp = BadDayProtocolService.getInstance();
    if (bdp.isActive) await bdp.lift('test reset');

    mockDb.portfolioSnapshot.findFirst.mockResolvedValue(HEALTHY_PORTFOLIO);
    mockDb.tradingGoal.findMany.mockResolvedValue([DEFAULT_GOAL]);
    mockDb.trade.count.mockResolvedValue(0);
    mockDb.alertRecord.create.mockResolvedValue({});
  });

  it('reports no snapshot when none exists', async () => {
    mockDb.portfolioSnapshot.findFirst.mockResolvedValue(null);

    const events = await collectEvents(runner);
    const text = extractText(events);
    expect(text).toContain('No portfolio snapshot');
  });

  it('reports healthy state when no drawdown', async () => {
    // dailyPnlPct = 0.5 (positive) -> dailyLossPct = 0
    const output = parseOutput(await collectEvents(runner));

    expect(output.badDayActive).toBe(false);
    expect(output.alerts).toHaveLength(0);
  });

  it('triggers BDP and emits DRAWDOWN_LIMIT_HIT when drawdown exceeds limit', async () => {
    // dailyPnlPct = -3.0 means -3.0% daily loss, exceeds maxDailyDrawdownPct (2.0%)
    mockDb.portfolioSnapshot.findFirst.mockResolvedValue({
      ...HEALTHY_PORTFOLIO,
      dailyPnlPct: -3.0,
    });

    const output = parseOutput(await collectEvents(runner));

    expect(output.badDayActive).toBe(true);
    expect(output.alerts).toEqual(
      expect.arrayContaining([expect.stringContaining('Drawdown limit hit')]),
    );

    // BDP should have been triggered
    expect(BadDayProtocolService.getInstance().isActive).toBe(true);

    // DRAWDOWN_LIMIT_HIT event emitted
    const emitCalls = mockEventBus.instance.emit.mock.calls;
    const limitCall = emitCalls.find((c: any[]) => c[0] === 'DRAWDOWN_LIMIT_HIT');
    expect(limitCall).toBeDefined();

    // CRITICAL alert record created
    expect(mockDb.alertRecord.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          severity: 'CRITICAL',
          source: 'portfolio-risk',
        }),
      }),
    );

    await BadDayProtocolService.getInstance().lift('cleanup');
  });

  it('emits DRAWDOWN_ALERT at warning threshold without triggering BDP', async () => {
    // Warning threshold = maxDailyDrawdown * 0.5 = 1.0
    // dailyPnlPct = -1.5 means -1.5% loss (>= 1.0% warning but < 2.0% limit)
    mockDb.portfolioSnapshot.findFirst.mockResolvedValue({
      ...HEALTHY_PORTFOLIO,
      dailyPnlPct: -1.5,
    });

    const output = parseOutput(await collectEvents(runner));

    expect(output.badDayActive).toBe(false);
    expect(output.alerts).toEqual(
      expect.arrayContaining([expect.stringContaining('Drawdown at')]),
    );

    // DRAWDOWN_ALERT event emitted (not DRAWDOWN_LIMIT_HIT)
    const emitCalls = mockEventBus.instance.emit.mock.calls;
    const alertCall = emitCalls.find((c: any[]) => c[0] === 'DRAWDOWN_ALERT');
    expect(alertCall).toBeDefined();
    const limitCall = emitCalls.find((c: any[]) => c[0] === 'DRAWDOWN_LIMIT_HIT');
    expect(limitCall).toBeUndefined();

    // WARNING alert created
    expect(mockDb.alertRecord.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ severity: 'WARNING' }),
      }),
    );
  });

  it('does not double-trigger BDP when already active', async () => {
    const bdp = BadDayProtocolService.getInstance();
    await bdp.trigger(5.0, 'Previously triggered');

    mockDb.portfolioSnapshot.findFirst.mockResolvedValue({
      ...HEALTHY_PORTFOLIO,
      dailyPnlPct: -5.0, // -5.0% daily loss, well above the 2.0% limit
    });

    const output = parseOutput(await collectEvents(runner));

    expect(output.badDayActive).toBe(true);
    // No new DRAWDOWN_LIMIT_HIT event (already active)
    const emitCalls = mockEventBus.instance.emit.mock.calls;
    const limitCall = emitCalls.find((c: any[]) => c[0] === 'DRAWDOWN_LIMIT_HIT');
    expect(limitCall).toBeUndefined();

    await bdp.lift('cleanup');
  });

  it('warns when open positions exceed max', async () => {
    mockDb.trade.count.mockResolvedValue(8);
    mockDb.tradingGoal.findMany.mockResolvedValue([{
      ...DEFAULT_GOAL,
      riskParams: { ...DEFAULT_GOAL.riskParams, maxOpenPositions: 5 },
    }]);

    const output = parseOutput(await collectEvents(runner));

    expect(output.openPositions).toBe(8);
    expect(output.alerts).toEqual(
      expect.arrayContaining([expect.stringContaining('exceeds max')]),
    );
  });
});
