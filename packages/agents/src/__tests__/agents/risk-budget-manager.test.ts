/**
 * Risk budget manager agent integration tests.
 *
 * Tests the RiskBudgetManagerAdkAgent via InMemoryRunner with mocked DB.
 * Validates budget calculation, exceeds-5% alert, and per-goal allocation.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { RiskBudgetManagerAdkAgent } from '../../adk/agents/planning/risk-budget-manager.js';
import { mockDb, mockEventBus } from '../helpers/setup.js';
import { HEALTHY_PORTFOLIO, DEFAULT_GOAL, SECOND_GOAL, OPEN_TRADE_AAPL } from '../fixtures/trading.js';

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  for await (const e of runner.runEphemeral({
    userId: 'test-user',
    newMessage: { role: 'user', parts: [{ text: 'check budget' }] },
  })) events.push(e);
  return events;
}

function extractText(events: Event[]): string {
  return events.map(e => e.content?.parts?.map(p => p.text).join('') ?? '').join(' ');
}

function parseOutput(events: Event[]): any {
  const text = extractText(events);
  try { return JSON.parse(text.trim()); } catch { return text; }
}

describe('RiskBudgetManagerAdkAgent', () => {
  let agent: RiskBudgetManagerAdkAgent;
  let runner: InMemoryRunner;

  beforeEach(() => {
    agent = new RiskBudgetManagerAdkAgent();
    runner = new InMemoryRunner({ agent, appName: 'finai-test' });

    mockDb.portfolioSnapshot.findFirst.mockResolvedValue(HEALTHY_PORTFOLIO);
    mockDb.tradingGoal.findMany.mockResolvedValue([]);
    mockDb.trade.findMany.mockResolvedValue([]);
    mockDb.alertRecord.create.mockResolvedValue({});
  });

  it('reports no snapshot when none exists', async () => {
    mockDb.portfolioSnapshot.findFirst.mockResolvedValue(null);
    const text = extractText(await collectEvents(runner));
    expect(text).toContain('No portfolio snapshot available');
  });

  it('reports no active goals when none exist', async () => {
    const text = extractText(await collectEvents(runner));
    expect(text).toContain('No active goals to assess');
  });

  it('computes risk within budget for a single goal with open trade', async () => {
    mockDb.tradingGoal.findMany.mockResolvedValue([DEFAULT_GOAL]);
    // AAPL: entry 150, stop 145 -> risk per share = 5, qty = 10 -> risk = 50
    mockDb.trade.findMany.mockResolvedValue([OPEN_TRADE_AAPL]);

    const output = parseOutput(await collectEvents(runner));

    // Portfolio = 100,000, max risk = 5% = 5,000, total risk = 50
    expect(Number(output.totalRiskExposure)).toBe(50);
    expect(Number(output.riskPct)).toBeCloseTo(0.05, 1);
    expect(Number(output.maxAllowed)).toBe(5_000);
    expect(Number(output.remainingBudget)).toBe(4_950);
    expect(output.goalCount).toBe(1);

    // Under budget — no alert
    expect(mockEventBus.instance.emit).not.toHaveBeenCalled();
    expect(mockDb.alertRecord.create).not.toHaveBeenCalled();
  });

  it('emits DRAWDOWN_ALERT when risk exceeds 5% of portfolio', async () => {
    mockDb.tradingGoal.findMany.mockResolvedValue([DEFAULT_GOAL]);
    // Create trades that exceed 5% risk: 100 shares with $60 risk each = $6,000
    const bigRiskTrade = {
      ...OPEN_TRADE_AAPL,
      id: 'trade-big-risk',
      symbol: 'BIGRISK',
      avgEntryPrice: 100,
      stopPrice: 40,    // $60 risk per share
      quantity: 100,     // 100 * 60 = $6,000 risk > $5,000 limit
    };
    mockDb.trade.findMany.mockResolvedValue([bigRiskTrade]);

    const output = parseOutput(await collectEvents(runner));

    expect(Number(output.totalRiskExposure)).toBe(6_000);
    expect(Number(output.riskPct)).toBeCloseTo(6.0, 0);

    const emitCalls = mockEventBus.instance.emit.mock.calls;
    const alertCall = emitCalls.find((c: any[]) => c[0] === 'DRAWDOWN_ALERT');
    expect(alertCall).toBeDefined();
    expect(alertCall![1]).toEqual(expect.objectContaining({
      totalRiskExposure: 6_000,
      maxAllowed: 5_000,
    }));

    expect(mockDb.alertRecord.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          severity: 'WARNING',
          title: 'Risk Budget Exceeded',
          source: 'risk-budget-manager',
        }),
      }),
    );
  });

  it('distributes remaining budget equally across multiple goals', async () => {
    mockDb.tradingGoal.findMany.mockResolvedValue([DEFAULT_GOAL, SECOND_GOAL]);
    // Goal 1: AAPL risk = 50, Goal 2: no trades -> 0
    mockDb.trade.findMany
      .mockResolvedValueOnce([OPEN_TRADE_AAPL])
      .mockResolvedValueOnce([]);

    const output = parseOutput(await collectEvents(runner));

    expect(output.goalCount).toBe(2);
    // Remaining = 5000 - 50 = 4950, per goal = 4950/2 = 2475
    expect(Number(output.perGoalBudget)).toBeCloseTo(2_475, 0);
  });
});
