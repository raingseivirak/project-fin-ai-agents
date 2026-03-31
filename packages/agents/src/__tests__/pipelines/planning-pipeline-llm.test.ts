/**
 * Planning Pipeline — Real LLM Integration Test
 *
 * Tests the full planning chain with real OpenAI:
 *   overnight-intelligence (finai/strategic_reasoning)
 *   → morning-briefing (finai/strategic_reasoning)
 *   → goal-proposer (finai/strategic_reasoning)
 *
 * System instructions and tool schemas are extracted from the ACTUAL
 * production agent code — not hardcoded copies.
 *
 * Run with: TEST_LLM_MODE=live pnpm --filter @finai/agents exec vitest run src/__tests__/pipelines/planning-pipeline-llm.test.ts
 */

import { describe, it, expect } from 'vitest';
import { overnightIntelligenceAgent } from '../../adk/agents/planning/overnight-intelligence.js';
import { morningBriefingAgent } from '../../adk/agents/planning/morning-briefing.js';
import { goalProposerAgent } from '../../adk/agents/planning/goal-proposer.js';
import { buildSystemPrompt, callAgentLlm, parseToolCalls, getTaskType } from '../helpers/llm-test-helpers.js';

const IS_LIVE = process.env['TEST_LLM_MODE'] === 'live';

describe.skipIf(!IS_LIVE)('Planning Pipeline — Real LLM', () => {
  it('overnight intelligence produces valid briefing from market data', async () => {
    const systemPrompt = buildSystemPrompt(overnightIntelligenceAgent, ['save_overnight_briefing']);
    const taskType = getTaskType(overnightIntelligenceAgent);

    const overnightData = JSON.stringify({
      timestamp: new Date().toISOString(),
      activeExchanges: 'XSTO,XNYS',
      overnightMoves: [
        { symbol: 'SPY', change: -2.50, changePct: -0.55 },
        { symbol: 'QQQ', change: -4.10, changePct: -0.92 },
        { symbol: 'OMXS30', change: -15.0, changePct: -0.62 },
        { symbol: 'VIX', change: 2.5, changePct: 14.3 },
      ],
      watchlistNews: [
        { symbol: 'AAPL', headline: 'Apple reports record services revenue, beats estimates' },
        { symbol: 'ERIC-B', headline: 'Ericsson wins 5G contract with major European carrier' },
      ],
      recentEvents: [],
      recentAlerts: [],
      activeGoals: [
        { id: 'goal-1', description: 'US tech momentum', symbols: ['AAPL', 'MSFT'] },
      ],
    }, null, 2);

    const response = await callAgentLlm(
      systemPrompt,
      `Here is the overnight market data:\n${overnightData}\n\nAnalyze and save your briefing.`,
      taskType,
    );

    const calls = parseToolCalls(response);
    const briefingCall = calls.find(c => c.name === 'save_overnight_briefing');
    expect(briefingCall).toBeDefined();

    const args = briefingCall!.arguments;
    expect(['RISK_ON', 'RISK_OFF', 'NEUTRAL', 'MIXED', 'UNCERTAIN']).toContain(args.marketMood);

    // With indices down and VIX spiking, mood should lean cautious
    expect(['RISK_OFF', 'MIXED', 'UNCERTAIN']).toContain(args.marketMood);

    expect(args.keyHeadlines).toBeInstanceOf(Array);
    expect(args.keyHeadlines.length).toBeGreaterThanOrEqual(1);
    expect(args.keyHeadlines[0].length).toBeGreaterThan(5);

    expect(args.indexMoves).toBeInstanceOf(Array);
    expect(args.riskFlags).toBeInstanceOf(Array);

    expect(args.summary.length).toBeGreaterThan(50);
  }, 60_000);

  it('morning briefing creates gameplan aligned with bearish overnight context', async () => {
    const systemPrompt = buildSystemPrompt(morningBriefingAgent, ['create_daily_gameplan']);
    const taskType = getTaskType(morningBriefingAgent);

    const morningContext = JSON.stringify({
      date: new Date().toISOString().slice(0, 10),
      market: 'XSTO,XNYS',
      currency: 'SEK',
      overnightBriefing: {
        marketMood: 'RISK_OFF',
        summary: 'US indices fell overnight. VIX spiked 14%. European futures down. Risk-off tone.',
      },
      watchlist: [
        { symbol: 'AAPL', exchange: 'XNYS', thesis: 'Services growth', priority: 'HIGH', sector: 'Technology' },
        { symbol: 'ERIC-B', exchange: 'XSTO', thesis: '5G rollout momentum', priority: 'MEDIUM', sector: 'Telecom' },
        { symbol: 'VOLV-B', exchange: 'XSTO', thesis: 'EV truck orders', priority: 'MEDIUM', sector: 'Industrials' },
        { symbol: 'XOM', exchange: 'XNYS', thesis: 'Oil price recovery', priority: 'LOW', sector: 'Energy' },
      ],
      activeGoals: [],
      recentTrades: [
        { symbol: 'MSFT', pnl: -120 },
        { symbol: 'AZN', pnl: 350 },
      ],
      lessons: [
        { category: 'risk', lesson: 'Reduce position sizes during high VIX periods' },
        { category: 'timing', lesson: 'Wait for first 30 minutes before entering on gap-down days' },
      ],
      portfolio: { totalValue: 100000, cashBalance: 65000, positions: [] },
    }, null, 2);

    const response = await callAgentLlm(
      systemPrompt,
      `Here is the morning context:\n${morningContext}\n\nCreate today's gameplan.`,
      taskType,
    );

    const calls = parseToolCalls(response);
    const gameplanCall = calls.find(c => c.name === 'create_daily_gameplan');
    expect(gameplanCall).toBeDefined();

    const args = gameplanCall!.arguments;
    expect(['BULLISH', 'BEARISH', 'NEUTRAL', 'MIXED']).toContain(args.marketBias);

    // With RISK_OFF overnight, risk tolerance should NOT be HIGH
    expect(['NORMAL', 'LOW', 'MINIMAL']).toContain(args.riskTolerance);

    expect(args.maxNewPositions).toBeGreaterThanOrEqual(0);
    expect(args.maxNewPositions).toBeLessThanOrEqual(5);

    expect(args.sectorFocus).toBeInstanceOf(Array);
    expect(args.notes.length).toBeGreaterThan(10);
  }, 60_000);

  it('goal proposer creates goals aligned with gameplan context', async () => {
    const systemPrompt = buildSystemPrompt(goalProposerAgent, ['create_trading_goal']);
    const taskType = getTaskType(goalProposerAgent);

    const goalContext = JSON.stringify({
      gameplan: {
        marketBias: 'NEUTRAL',
        riskTolerance: 'NORMAL',
        sectorFocus: ['Technology', 'Telecom'],
        notes: 'Mixed signals. Focus on quality setups with tight stops. Wait for confirmation.',
      },
      recentPnl: 230,
      openPositions: 1,
      activeGoalCount: 0,
      maxReached: false,
      lessons: [
        'Confirm breakouts with volume before entering',
        'Keep position size under 8% during uncertain markets',
      ],
    }, null, 2);

    const response = await callAgentLlm(
      systemPrompt,
      `Here is the goal context:\n${goalContext}\n\nPropose trading goals by calling create_trading_goal.`,
      taskType,
      2000,
    );

    const calls = parseToolCalls(response);
    const goalCalls = calls.filter(c => c.name === 'create_trading_goal');
    expect(goalCalls.length).toBeGreaterThanOrEqual(1);
    expect(goalCalls.length).toBeLessThanOrEqual(2);

    for (const gc of goalCalls) {
      const args = gc.arguments;

      expect(args.description.length).toBeGreaterThan(5);
      expect(args.thesis.length).toBeGreaterThan(20);
      expect(args.targetSymbols).toBeInstanceOf(Array);
      expect(args.targetSymbols.length).toBeGreaterThanOrEqual(1);

      expect(['intraday', 'swing', 'position']).toContain(args.horizon);

      if (args.stopLossPct !== undefined) {
        expect(args.stopLossPct).toBeGreaterThanOrEqual(0.5);
        expect(args.stopLossPct).toBeLessThanOrEqual(5);
      }
      if (args.maxPositionSizePct !== undefined) {
        expect(args.maxPositionSizePct).toBeGreaterThanOrEqual(2);
        expect(args.maxPositionSizePct).toBeLessThanOrEqual(15);
      }
    }
  }, 60_000);
});
