/**
 * Risk pipeline integration test.
 *
 * Tests the sequential chain: position-sizer -> portfolio-risk -> correlation-guard.
 *
 * Flow:
 *   1. Seed confirmed signal + healthy portfolio
 *   2. Run PositionSizer -> capture RISK_APPROVED
 *   3. Run PortfolioRisk -> verify drawdown check passes
 *   4. Seed pending entry + 2 correlated open trades
 *   5. Run CorrelationGuard -> verify RISK_REJECTED for over-concentration
 *
 * Also tests the variant where high drawdown triggers BDP which blocks
 * subsequent position sizing.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { PositionSizerAdkAgent } from '../../adk/agents/risk/position-sizer.js';
import { PortfolioRiskAdkAgent } from '../../adk/agents/risk/portfolio-risk.js';
import { CorrelationGuardAdkAgent } from '../../adk/agents/risk/correlation-guard.js';
import { BadDayProtocolService } from '../../services/bad-day-protocol-service.js';
import { mockDb, mockEventBus } from '../helpers/setup.js';
import {
  LONG_SIGNAL_AAPL,
  HEALTHY_PORTFOLIO,
  DEFAULT_GOAL,
  OPEN_TRADE_MSFT,
  OPEN_TRADE_NVDA,
} from '../fixtures/trading.js';

// ── Helpers ─────────────────────────────────────────────────────────────────

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  const gen = runner.runEphemeral({
    userId:     'test-user',
    newMessage: { role: 'user', parts: [{ text: 'run risk' }] },
  });
  for await (const event of gen) events.push(event);
  return events;
}

function extractText(events: Event[]): string {
  return events.map(e => e.content?.parts?.map(p => p.text).join('') ?? '').join(' ');
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('Risk Pipeline: PositionSizer -> PortfolioRisk -> CorrelationGuard', () => {
  beforeEach(async () => {
    const bdp = BadDayProtocolService.getInstance();
    if (bdp.isActive) await bdp.lift('test reset');

    mockDb.signalRecord.findMany.mockResolvedValue([]);
    mockDb.portfolioSnapshot.findFirst.mockResolvedValue(HEALTHY_PORTFOLIO);
    mockDb.tradingGoal.findUnique.mockResolvedValue(DEFAULT_GOAL);
    mockDb.tradingGoal.findMany.mockResolvedValue([DEFAULT_GOAL]);
    mockDb.trade.count.mockResolvedValue(0);
    mockDb.trade.findMany.mockResolvedValue([]);
    mockDb.pendingAction.findMany.mockResolvedValue([]);
    mockDb.alertRecord.create.mockResolvedValue({});
  });

  it('complete healthy flow: size -> risk check -> correlation check', async () => {
    // Step 1: Position Sizer — confirmed LONG AAPL signal
    mockDb.signalRecord.findMany.mockResolvedValue([LONG_SIGNAL_AAPL]);

    const psAgent = new PositionSizerAdkAgent();
    const psRunner = new InMemoryRunner({ agent: psAgent, appName: 'finai-test' });
    const psEvents = await collectEvents(psRunner);
    const psText = extractText(psEvents);

    expect(psText).toContain('APPROVED');

    // Capture RISK_APPROVED event
    const approvalCall = mockEventBus.instance.emit.mock.calls
      .find((c: any[]) => c[0] === 'RISK_APPROVED');
    expect(approvalCall).toBeDefined();
    const approval = approvalCall![1];
    expect(approval.quantity).toBeGreaterThan(0);
    expect(approval.signal.symbol).toBe('AAPL');

    // Step 2: Portfolio Risk — healthy portfolio, should pass
    mockEventBus.instance.emit.mockClear();

    const prAgent = new PortfolioRiskAdkAgent();
    const prRunner = new InMemoryRunner({ agent: prAgent, appName: 'finai-test' });
    await collectEvents(prRunner);

    // No DRAWDOWN events (portfolio is healthy)
    const drawdownCalls = mockEventBus.instance.emit.mock.calls
      .filter((c: any[]) => c[0] === 'DRAWDOWN_LIMIT_HIT' || c[0] === 'DRAWDOWN_ALERT');
    expect(drawdownCalls).toHaveLength(0);
    expect(BadDayProtocolService.getInstance().isActive).toBe(false);

    // Step 3: Correlation Guard — AAPL entry with MSFT + NVDA open (all TECH)
    mockEventBus.instance.emit.mockClear();
    mockDb.trade.findMany.mockResolvedValue([OPEN_TRADE_MSFT, OPEN_TRADE_NVDA]);
    mockDb.pendingAction.findMany.mockResolvedValue([{
      id: 'pa-aapl-from-sizer',
      actionType: 'NEW_ENTRY',
      status: 'AUTO_APPROVED',
      symbol: 'AAPL',
      goalId: 'goal-1',
      payload: { symbol: 'AAPL', side: 'BUY', quantity: approval.quantity },
      createdAt: new Date(),
    }]);

    const cgAgent = new CorrelationGuardAdkAgent();
    const cgRunner = new InMemoryRunner({ agent: cgAgent, appName: 'finai-test' });
    const cgEvents = await collectEvents(cgRunner);
    const cgText = extractText(cgEvents);

    expect(cgText).toContain('REJECTED');
    expect(cgText).toContain('correlated');

    const rejectedCall = mockEventBus.instance.emit.mock.calls
      .find((c: any[]) => c[0] === 'RISK_REJECTED');
    expect(rejectedCall).toBeDefined();
    expect(rejectedCall![1].correlatedSymbols).toEqual(
      expect.arrayContaining(['MSFT', 'NVDA']),
    );
  });

  it('BDP cascade: high drawdown blocks position sizing on next cycle', async () => {
    // Step 1: Portfolio Risk detects critical drawdown -> triggers BDP
    mockDb.portfolioSnapshot.findFirst.mockResolvedValue({
      ...HEALTHY_PORTFOLIO,
      dailyPnlPct: -5.0, // -5.0% daily loss, well above 2.0% limit
    });

    const prAgent = new PortfolioRiskAdkAgent();
    const prRunner = new InMemoryRunner({ agent: prAgent, appName: 'finai-test' });
    await collectEvents(prRunner);

    expect(BadDayProtocolService.getInstance().isActive).toBe(true);

    // Step 2: Position Sizer should refuse to size
    mockDb.signalRecord.findMany.mockResolvedValue([LONG_SIGNAL_AAPL]);

    const psAgent = new PositionSizerAdkAgent();
    const psRunner = new InMemoryRunner({ agent: psAgent, appName: 'finai-test' });
    const psEvents = await collectEvents(psRunner);
    const psText = extractText(psEvents);

    expect(psText).toContain('BadDayProtocol active');
    expect(psText).toContain('no new entries allowed');

    await BadDayProtocolService.getInstance().lift('cleanup');
  });
});
