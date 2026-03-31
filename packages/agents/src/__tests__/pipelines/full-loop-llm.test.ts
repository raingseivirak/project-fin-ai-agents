/**
 * Full-Loop Multi-Turn LLM Integration Tests
 *
 * Runs the ACTUAL production agents through InMemoryRunner with a real LLM.
 * No special prompts or instruction modifications — the agent's own instruction
 * and tools are used exactly as they run in production.
 *
 * The only thing mocked is the DB (via setup.ts) so tools return controlled data.
 * The LLM decides which tools to call, interprets tool responses, and loops.
 *
 * Run with: TEST_LLM_MODE=live pnpm --filter @finai/agents exec vitest run src/__tests__/pipelines/full-loop-llm.test.ts
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';

// Register FinAILlm so production agents using finai/* models route to real OpenAI
import '../../adk/finai-llm.js';

import { mockDb, mockEventBus, mockMarketData } from '../helpers/setup.js';

import { tradeEvaluatorAgent } from '../../adk/agents/learning/trade-evaluator.js';
import { morningBriefingAgent } from '../../adk/agents/planning/morning-briefing.js';
import { patternLearnerAgent } from '../../adk/agents/learning/pattern-learner.js';
import { thesisValidatorAgent } from '../../adk/agents/monitoring/thesis-validator.js';
import { goalProposerAgent } from '../../adk/agents/planning/goal-proposer.js';
import { overnightIntelligenceAgent } from '../../adk/agents/planning/overnight-intelligence.js';
import { sessionReviewAgent } from '../../adk/agents/learning/session-review.js';
import { fundamentalAnalystAgent } from '../../adk/agents/research/fundamental-analyst.js';
import { newsAnalystAgent } from '../../adk/agents/research/news-analyst.js';
import { lessonSynthesizerAgent } from '../../adk/agents/learning/lesson-synthesizer.js';
import { earningsTrackerAgent } from '../../adk/agents/research/earnings-tracker.js';
import { macroAnalystAgent } from '../../adk/agents/market-context/macro-analyst.js';
import { sectorRotationAgent } from '../../adk/agents/market-context/sector-rotation.js';
import { technicalAnalystAgent } from '../../adk/agents/signal/technical-analyst.js';

const IS_LIVE = process.env['TEST_LLM_MODE'] === 'live';

async function runAgent(agent: any, message = 'Execute your task.', maxEvents = 50): Promise<Event[]> {
  const runner = new InMemoryRunner({ agent, appName: 'finai-test' });
  const events: Event[] = [];
  for await (const event of runner.runEphemeral({
    userId: 'test-user',
    newMessage: { role: 'user', parts: [{ text: message }] },
  })) {
    events.push(event);
    if (events.length >= maxEvents) break;
  }
  return events;
}

function extractFunctionCalls(events: Event[]): Array<{ name: string; args: any }> {
  return events
    .flatMap(e => e.content?.parts ?? [])
    .filter(p => p.functionCall)
    .map(p => ({ name: p.functionCall!.name, args: p.functionCall!.args }));
}

function extractFunctionResponses(events: Event[]): Array<{ name: string; response: any }> {
  return events
    .flatMap(e => e.content?.parts ?? [])
    .filter(p => p.functionResponse)
    .map(p => ({ name: p.functionResponse!.name, response: p.functionResponse!.response }));
}

describe.skipIf(!IS_LIVE)('Full-Loop Multi-Turn — Real LLM via InMemoryRunner', { retry: 7, timeout: 120_000 }, () => {
  beforeEach(() => {
    // Callbacks log to DB — make sure those don't fail
    mockDb.agentLog.create.mockResolvedValue({ id: 'log-1' });
    mockDb.eventLog.create.mockResolvedValue({ id: 'evt-1' });
    mockDb.llmCallLog.create.mockResolvedValue({ id: 'llm-1' });
  });

  // ── Trade Evaluator: load_unevaluated_trades → save_trade_evaluation ────

  it('trade evaluator: loads trades then evaluates them', async () => {
    mockDb.trade.findMany.mockResolvedValue([
      {
        id: 'tr-win',
        symbol: 'AAPL',
        status: 'CLOSED',
        thesis: 'Breakout above 200-day MA with volume confirmation',
        avgEntryPrice: 178.50,
        avgExitPrice: 192.30,
        realisedPnl: 1380,
        realisedPct: 7.73,
        maxDrawdownPct: 1.2,
        stopPrice: 174.00,
        targetPrice: 195.00,
        goalId: 'goal-1',
        closedAt: new Date(),
      },
      {
        id: 'tr-loss',
        symbol: 'TSLA',
        status: 'CLOSED',
        thesis: 'Mean reversion after 15% drop',
        avgEntryPrice: 245.00,
        avgExitPrice: 228.50,
        realisedPnl: -825,
        realisedPct: -6.73,
        maxDrawdownPct: 8.5,
        stopPrice: 238.00,
        targetPrice: 265.00,
        goalId: 'goal-2',
        closedAt: new Date(),
      },
    ]);
    mockDb.tradeEvaluation.findMany.mockResolvedValue([]);
    mockDb.tradeEvaluation.create.mockResolvedValue({ id: 'eval-1' });

    const events = await runAgent(tradeEvaluatorAgent);
    const calls = extractFunctionCalls(events);
    const responses = extractFunctionResponses(events);

    // LLM should have called load tool first
    const loadCall = calls.find(c => c.name === 'load_unevaluated_trades');
    expect(loadCall).toBeDefined();

    // LLM should have called save tool at least once
    const saveCalls = calls.filter(c => c.name === 'save_trade_evaluation');
    expect(saveCalls.length).toBeGreaterThanOrEqual(1);

    // Verify the load tool was called BEFORE any save tool
    const loadIdx = calls.findIndex(c => c.name === 'load_unevaluated_trades');
    const firstSaveIdx = calls.findIndex(c => c.name === 'save_trade_evaluation');
    expect(loadIdx).toBeLessThan(firstSaveIdx);

    // Verify the load tool actually returned data
    const loadResponse = responses.find(r => r.name === 'load_unevaluated_trades');
    expect(loadResponse).toBeDefined();

    // Verify save calls have valid scores
    for (const sc of saveCalls) {
      expect(sc.args.researchQuality).toBeGreaterThanOrEqual(0);
      expect(sc.args.researchQuality).toBeLessThanOrEqual(10);
      expect(sc.args.lessons).toBeInstanceOf(Array);
      expect(sc.args.lessons.length).toBeGreaterThanOrEqual(1);
    }

    // Verify EventBus emitted TRADE_EVALUATED
    const evalEmits = mockEventBus.instance.emit.mock.calls.filter(
      (c: any[]) => c[0] === 'TRADE_EVALUATED',
    );
    expect(evalEmits.length).toBeGreaterThanOrEqual(1);
  }, 120_000);

  // ── Morning Briefing: load_morning_context → create_daily_gameplan ──────

  it('morning briefing: loads context then creates gameplan', async () => {
    mockDb.trade.findMany.mockResolvedValue([]);
    mockDb.learnedLesson.findMany.mockResolvedValue([]);
    mockDb.tradingGoal.findMany.mockResolvedValue([]);
    mockDb.watchlistEntry.findMany.mockResolvedValue([
      { symbol: 'AAPL', exchange: 'XNYS', thesis: 'Services growth', priority: 'HIGH', active: true },
      { symbol: 'ERIC-B', exchange: 'XSTO', thesis: '5G rollout', priority: 'MEDIUM', active: true },
      { symbol: 'VOLV-B', exchange: 'XSTO', thesis: 'EV truck orders', priority: 'MEDIUM', active: true },
    ]);
    mockDb.portfolioSnapshot.findFirst.mockResolvedValue({
      totalValue: 100000,
      cashBalance: 65000,
      investedValue: 35000,
      dailyPnl: 0,
      dailyPnlPct: 0,
      drawdownPct: 0,
      positionsJson: [],
      timestamp: new Date(),
    });
    mockDb.dailyGameplan.upsert.mockImplementation((args: any) =>
      Promise.resolve({ id: 'gp-1', ...args.create }),
    );

    // Morning briefing also calls get_market_overview and get_market_movers
    mockMarketData.instance.getDiscoveryScreen.mockResolvedValue([
      { symbol: 'AAPL', name: 'Apple', countryCode: 'US', performance1d: 0.012, currency: 'USD' },
      { symbol: 'TSLA', name: 'Tesla', countryCode: 'US', performance1d: -0.025, currency: 'USD' },
    ]);

    const events = await runAgent(morningBriefingAgent);
    const calls = extractFunctionCalls(events);

    // LLM should have called load_morning_context first
    const loadCall = calls.find(c => c.name === 'load_morning_context');
    expect(loadCall).toBeDefined();

    // LLM should have called create_daily_gameplan
    const gameplanCall = calls.find(c => c.name === 'create_daily_gameplan');
    expect(gameplanCall).toBeDefined();

    // load must come before gameplan
    const loadIdx = calls.findIndex(c => c.name === 'load_morning_context');
    const gpIdx = calls.findIndex(c => c.name === 'create_daily_gameplan');
    expect(loadIdx).toBeLessThan(gpIdx);

    // Verify gameplan has valid enum values
    const gpArgs = gameplanCall!.args;
    expect(['BULLISH', 'BEARISH', 'NEUTRAL', 'MIXED']).toContain(gpArgs.marketBias);
    expect(['HIGH', 'NORMAL', 'LOW', 'MINIMAL']).toContain(gpArgs.riskTolerance);
    expect(gpArgs.maxNewPositions).toBeGreaterThanOrEqual(0);
    expect(gpArgs.maxNewPositions).toBeLessThanOrEqual(5);
    expect(gpArgs.sectorFocus).toBeInstanceOf(Array);

    // Verify GAMEPLAN_CREATED was emitted
    const gpEmits = mockEventBus.instance.emit.mock.calls.filter(
      (c: any[]) => c[0] === 'GAMEPLAN_CREATED',
    );
    expect(gpEmits.length).toBe(1);
  }, 120_000);

  // ── Pattern Learner: load_recent_evaluations → save_learned_lesson ─────

  it('pattern learner: loads evaluations then saves lessons', async () => {
    mockDb.tradeEvaluation.findMany.mockResolvedValue([
      {
        id: 'ev-1',
        researchQuality: 9, signalQuality: 8, executionQuality: 8,
        evaluatedAt: new Date(),
        trade: { symbol: 'AAPL', realisedPct: 7.5 },
      },
      {
        id: 'ev-2',
        researchQuality: 8, signalQuality: 9, executionQuality: 7,
        evaluatedAt: new Date(),
        trade: { symbol: 'MSFT', realisedPct: 3.2 },
      },
      {
        id: 'ev-3',
        researchQuality: 3, signalQuality: 4, executionQuality: 2,
        evaluatedAt: new Date(),
        trade: { symbol: 'TSLA', realisedPct: -6.7 },
      },
    ]);
    mockDb.learnedLesson.findMany.mockResolvedValue([]);
    mockDb.learnedLesson.create.mockResolvedValue({ id: 'les-1' });

    const events = await runAgent(patternLearnerAgent);
    const calls = extractFunctionCalls(events);

    // LLM should have called load_recent_evaluations first
    const loadCall = calls.find(c => c.name === 'load_recent_evaluations');
    expect(loadCall).toBeDefined();

    // LLM should have called save_learned_lesson at least once
    const lessonCalls = calls.filter(c => c.name === 'save_learned_lesson');
    expect(lessonCalls.length).toBeGreaterThanOrEqual(1);

    // load must come before lessons
    const loadIdx = calls.findIndex(c => c.name === 'load_recent_evaluations');
    const firstLessonIdx = calls.findIndex(c => c.name === 'save_learned_lesson');
    expect(loadIdx).toBeLessThan(firstLessonIdx);

    // Verify lessons have valid categories
    const validCategories = ['entry', 'exit', 'risk', 'timing', 'psychology'];
    for (const lc of lessonCalls) {
      expect(lc.args.lesson.length).toBeGreaterThan(10);
      expect(lc.args.confidence).toBeGreaterThanOrEqual(0);
      expect(lc.args.confidence).toBeLessThanOrEqual(1);
    }
    const validCount = lessonCalls.filter(c => validCategories.includes(c.args.category)).length;
    expect(validCount).toBeGreaterThanOrEqual(1);
  }, 120_000);

  // ── Thesis Validator: load_trades_and_recent_news → invalidate_thesis ──

  it('thesis validator: loads trades+news then invalidates contradicted thesis', async () => {
    mockDb.trade.findMany.mockResolvedValue([
      {
        id: 'tr-aapl',
        symbol: 'AAPL',
        status: 'OPEN',
        thesis: 'Strong iPhone 16 demand driving revenue growth. Record pre-orders indicate sustained momentum.',
        goalId: 'goal-tech-1',
      },
    ]);
    mockDb.alertRecord.findMany.mockResolvedValue([
      {
        id: 'alert-1',
        symbol: 'AAPL',
        source: 'news-analyst',
        title: 'AAPL Alert',
        message: 'Apple issues emergency recall of all iPhone 16 units due to battery defect. Production halted indefinitely. Revenue guidance cut by 15%.',
        severity: 'WARNING',
        createdAt: new Date(),
      },
    ]);
    mockDb.pendingAction.create.mockResolvedValue({ id: 'pa-1' });

    const events = await runAgent(thesisValidatorAgent);
    const calls = extractFunctionCalls(events);

    // LLM should have called load first
    const loadCall = calls.find(c => c.name === 'load_trades_and_recent_news');
    expect(loadCall).toBeDefined();

    // LLM should have invalidated the thesis
    const invalidateCall = calls.find(c => c.name === 'invalidate_thesis');
    expect(invalidateCall).toBeDefined();

    // load must come before invalidate
    const loadIdx = calls.findIndex(c => c.name === 'load_trades_and_recent_news');
    const invIdx = calls.findIndex(c => c.name === 'invalidate_thesis');
    expect(loadIdx).toBeLessThan(invIdx);

    // Verify the right trade was invalidated
    expect(invalidateCall!.args.tradeId).toBe('tr-aapl');
    expect(invalidateCall!.args.symbol).toBe('AAPL');
    expect(invalidateCall!.args.invalidationReason.length).toBeGreaterThan(20);

    // Verify THESIS_INVALIDATED was emitted
    const thesisEmits = mockEventBus.instance.emit.mock.calls.filter(
      (c: any[]) => c[0] === 'THESIS_INVALIDATED',
    );
    expect(thesisEmits.length).toBe(1);
  }, 120_000);

  // ── Goal Proposer: load_goal_context → create_trading_goal ─────────────

  it('goal proposer: loads context then proposes goals', async () => {
    const today = new Date().toISOString().slice(0, 10);
    mockDb.dailyGameplan.findFirst.mockResolvedValue({
      id: 'gp-1',
      date: today,
      marketBias: 'NEUTRAL',
      riskTolerance: 'NORMAL',
      sectorFocus: ['Technology', 'Telecom'],
      avoidSectors: ['Energy'],
      notes: 'Mixed signals. Focus on quality setups with tight stops.',
    });
    mockDb.trade.findMany.mockResolvedValue([]);
    mockDb.learnedLesson.findMany.mockResolvedValue([
      { lesson: 'Confirm breakouts with volume', usedCount: 5 },
    ]);
    mockDb.tradingGoal.findMany.mockResolvedValue([]);
    mockDb.tradingGoal.create.mockResolvedValue({ id: 'goal-new-1' });
    mockDb.pendingAction.create.mockResolvedValue({ id: 'pa-goal-1' });

    const events = await runAgent(goalProposerAgent);
    const calls = extractFunctionCalls(events);

    // LLM should have called load_goal_context first
    const loadCall = calls.find(c => c.name === 'load_goal_context');
    expect(loadCall).toBeDefined();

    // LLM should have called create_trading_goal at least once
    const goalCalls = calls.filter(c => c.name === 'create_trading_goal');
    expect(goalCalls.length).toBeGreaterThanOrEqual(1);
    expect(goalCalls.length).toBeLessThanOrEqual(3);

    // load must come before goals
    const loadIdx = calls.findIndex(c => c.name === 'load_goal_context');
    const firstGoalIdx = calls.findIndex(c => c.name === 'create_trading_goal');
    expect(loadIdx).toBeLessThan(firstGoalIdx);

    // Verify goal has required fields
    for (const gc of goalCalls) {
      expect(gc.args.description.length).toBeGreaterThan(3);
      expect(gc.args.thesis.length).toBeGreaterThan(10);
      expect(gc.args.targetSymbols).toBeInstanceOf(Array);
      expect(gc.args.targetSymbols.length).toBeGreaterThanOrEqual(1);
      expect(['intraday', 'swing', 'position']).toContain(gc.args.horizon);
    }

    // Verify GOAL_PROPOSED was emitted
    const goalEmits = mockEventBus.instance.emit.mock.calls.filter(
      (c: any[]) => c[0] === 'GOAL_PROPOSED',
    );
    expect(goalEmits.length).toBeGreaterThanOrEqual(1);
  }, 120_000);

  // ── Overnight Intelligence: gather_overnight_data → save_overnight_briefing ─

  it('overnight intelligence: gathers data then saves briefing', async () => {
    mockDb.eventLog.findMany.mockResolvedValue([]);
    mockDb.alertRecord.findMany.mockResolvedValue([]);
    mockDb.tradingGoal.findMany.mockResolvedValue([
      { id: 'goal-1', description: 'Watch AAPL', targetSymbols: ['AAPL'] },
    ]);
    mockDb.watchlistEntry.findMany.mockResolvedValue([
      { symbol: 'AAPL', active: true },
    ]);
    mockDb.priceBar.findMany.mockResolvedValue([
      { symbol: 'VIX', close: 18, timestamp: new Date() },
      { symbol: 'VIX', close: 17, timestamp: new Date(Date.now() - 86400_000) },
    ]);
    mockMarketData.instance.getNews.mockResolvedValue([]);
    mockMarketData.instance.getDiscoveryScreen.mockResolvedValue([]);

    const events = await runAgent(overnightIntelligenceAgent);
    const calls = extractFunctionCalls(events);

    const gatherCall = calls.find(c => c.name === 'gather_overnight_data');
    expect(gatherCall).toBeDefined();

    const saveCall = calls.find(c => c.name === 'save_overnight_briefing');
    expect(saveCall).toBeDefined();

    const gatherIdx = calls.findIndex(c => c.name === 'gather_overnight_data');
    const saveIdx = calls.findIndex(c => c.name === 'save_overnight_briefing');
    expect(gatherIdx).toBeLessThan(saveIdx);

    const args = saveCall!.args;
    expect(['RISK_ON', 'RISK_OFF', 'NEUTRAL', 'MIXED', 'UNCERTAIN']).toContain(args.marketMood);
    expect(args.keyHeadlines).toBeInstanceOf(Array);
    expect(args.summary.length).toBeGreaterThan(20);

    const briefingEmits = mockEventBus.instance.emit.mock.calls.filter(
      (c: any[]) => c[0] === 'OVERNIGHT_BRIEFING_COMPLETE',
    );
    expect(briefingEmits.length).toBe(1);
  }, 120_000);

  // ── Session Review: gather_session_stats → store_session_review ─────────

  it('session review: gathers stats then stores review with grade', async () => {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    mockDb.trade.findMany.mockImplementation((args: any) => {
      if (args?.where?.closedAt && args?.where?.status === 'CLOSED') {
        return Promise.resolve([
          { id: 'tr-1', symbol: 'AAPL', side: 'BUY', quantity: 50, realisedPnl: 300, realisedPct: 2.5, thesis: 'Breakout', closedAt: new Date() },
        ]);
      }
      if (args?.where?.openedAt) {
        return Promise.resolve([
          { id: 'tr-1', symbol: 'AAPL', side: 'BUY', quantity: 50, avgEntryPrice: 180, thesis: 'Breakout' },
        ]);
      }
      if (args?.where?.status === 'OPEN') {
        return Promise.resolve([]);
      }
      return Promise.resolve([]);
    });

    const today = todayStart.toISOString().slice(0, 10);
    mockDb.dailyGameplan.findUnique.mockResolvedValue({
      date: today, marketBias: 'BULLISH', riskTolerance: 'NORMAL',
      maxNewPositions: 2, sectorFocus: ['Tech'], avoidSectors: [], notes: '',
    });
    mockDb.agentLog.findMany.mockResolvedValue([]);

    const events = await runAgent(sessionReviewAgent);
    const calls = extractFunctionCalls(events);

    const gatherCall = calls.find(c => c.name === 'gather_session_stats');
    expect(gatherCall).toBeDefined();

    const storeCall = calls.find(c => c.name === 'store_session_review');
    expect(storeCall).toBeDefined();

    const gatherIdx = calls.findIndex(c => c.name === 'gather_session_stats');
    const storeIdx = calls.findIndex(c => c.name === 'store_session_review');
    expect(gatherIdx).toBeLessThan(storeIdx);

    const args = storeCall!.args;
    expect(['A', 'B', 'C', 'D', 'F']).toContain(args.overallGrade);
    expect(args.whatWentRight).toBeInstanceOf(Array);
    expect(args.whatWentWrong).toBeInstanceOf(Array);
    expect(args.recommendations).toBeInstanceOf(Array);
    expect(args.summary.length).toBeGreaterThan(20);

    const reviewEmits = mockEventBus.instance.emit.mock.calls.filter(
      (c: any[]) => c[0] === 'SESSION_REVIEW_COMPLETE',
    );
    expect(reviewEmits.length).toBe(1);
  }, 120_000);

  // ── Fundamental Analyst: load_analysis_targets → get_company_data → save ─

  it('fundamental analyst: loads targets, fetches data, saves analysis', async () => {
    mockDb.tradingGoal.findMany.mockResolvedValue([
      { id: 'goal-1', targetSymbols: ['AAPL'], thesis: 'Strong services revenue growth driving margins' },
    ]);
    mockDb.watchlistEntry.findMany.mockResolvedValue([
      { symbol: 'MSFT', thesis: 'Cloud dominance with Azure', exchange: 'XNYS', active: true },
    ]);
    mockMarketData.instance.getCompanyOverview.mockImplementation((symbol: string) =>
      Promise.resolve({
        companyName: symbol === 'AAPL' ? 'Apple Inc' : 'Microsoft Corp',
        description: `${symbol} is a technology company`,
        consensus: 'OVERWEIGHT',
        targetPrice: symbol === 'AAPL' ? 210 : 450,
        targetCurrency: 'USD',
        pe: symbol === 'AAPL' ? 28.5 : 32.1,
        divYield: 0.006,
        marketCap: symbol === 'AAPL' ? 3200000 : 2900000,
      }),
    );
    mockMarketData.instance.getFinancialFacts.mockResolvedValue([
      { factName: 'SALES', unit: 'MUSD', periods: [
        { date: '2025-01-01', value: 95000, isEstimate: false },
        { date: '2026-01-01', value: 102000, isEstimate: true },
      ]},
      { factName: 'EPS_BASIC', unit: 'USD', periods: [
        { date: '2025-01-01', value: 6.42, isEstimate: false },
        { date: '2026-01-01', value: 7.10, isEstimate: true },
      ]},
    ]);
    mockDb.alertRecord.create.mockResolvedValue({ id: 'alert-fa-1' });

    const events = await runAgent(fundamentalAnalystAgent);
    const calls = extractFunctionCalls(events);

    const loadCall = calls.find(c => c.name === 'load_analysis_targets');
    expect(loadCall).toBeDefined();

    const companyCalls = calls.filter(c => c.name === 'get_company_data');
    expect(companyCalls.length).toBeGreaterThanOrEqual(1);

    const saveCalls = calls.filter(c => c.name === 'save_fundamental_analysis');
    expect(saveCalls.length).toBeGreaterThanOrEqual(1);

    // load → get_company_data → save ordering
    const loadIdx = calls.findIndex(c => c.name === 'load_analysis_targets');
    const firstCompanyIdx = calls.findIndex(c => c.name === 'get_company_data');
    const firstSaveIdx = calls.findIndex(c => c.name === 'save_fundamental_analysis');
    expect(loadIdx).toBeLessThan(firstCompanyIdx);
    expect(firstCompanyIdx).toBeLessThan(firstSaveIdx);

    for (const sc of saveCalls) {
      expect(['BULLISH', 'BEARISH', 'NEUTRAL']).toContain(sc.args.verdict);
      expect(sc.args.analysis.length).toBeGreaterThan(10);
    }
  }, 120_000);

  // ── News Analyst: fetch_live_news → classify_and_emit_news ─────────────

  it('news analyst: fetches news then classifies headlines', async () => {
    mockDb.watchlistEntry.findMany.mockResolvedValue([
      { symbol: 'AAPL', exchange: 'XNYS', active: true },
    ]);
    mockDb.trade.findMany.mockResolvedValue([
      { symbol: 'TSLA', status: 'OPEN' },
    ]);
    mockDb.symbolRegistry.findMany.mockResolvedValue([]);
    mockDb.alertRecord.findMany.mockResolvedValue([]);
    mockDb.alertRecord.create.mockResolvedValue({ id: 'alert-n-1' });

    mockMarketData.instance.getNews.mockImplementation((symbol: string) => {
      if (symbol === 'AAPL') {
        return Promise.resolve([
          { id: 'news-1', headline: 'Apple announces record iPhone sales in China', symbols: ['AAPL'], source: 'reuters', sentiment: 'positive', score: 0.8, publishedAt: new Date(), summary: 'Record sales' },
        ]);
      }
      if (symbol === 'TSLA') {
        return Promise.resolve([
          { id: 'news-2', headline: 'Tesla faces major recall of 500,000 vehicles due to steering defect', symbols: ['TSLA'], source: 'bloomberg', sentiment: 'negative', score: -0.9, publishedAt: new Date(), summary: 'Safety recall' },
        ]);
      }
      return Promise.resolve([]);
    });

    const events = await runAgent(newsAnalystAgent);
    const calls = extractFunctionCalls(events);

    const fetchCall = calls.find(c => c.name === 'fetch_live_news');
    expect(fetchCall).toBeDefined();

    const classifyCalls = calls.filter(c => c.name === 'classify_and_emit_news');
    expect(classifyCalls.length).toBeGreaterThanOrEqual(1);

    const fetchIdx = calls.findIndex(c => c.name === 'fetch_live_news');
    const firstClassifyIdx = calls.findIndex(c => c.name === 'classify_and_emit_news');
    expect(fetchIdx).toBeLessThan(firstClassifyIdx);

    for (const cc of classifyCalls) {
      expect(['BULLISH', 'BEARISH', 'NEUTRAL']).toContain(cc.args.sentiment);
      expect(['HIGH', 'NORMAL', 'LOW']).toContain(cc.args.urgency);
      expect(cc.args.headline.length).toBeGreaterThan(5);
    }
  }, 120_000);

  // ── Lesson Synthesizer: load_weekly_lessons → emit_synthesized_principles ─

  it('lesson synthesizer: loads lessons then emits principles', async () => {
    mockDb.learnedLesson.findMany.mockResolvedValue([
      { id: 'les-1', category: 'entry', lesson: 'Wait for volume confirmation before entering breakout trades', confidence: 0.85, createdAt: new Date() },
      { id: 'les-2', category: 'risk', lesson: 'Never risk more than 2% of portfolio on a single trade', confidence: 0.95, createdAt: new Date() },
      { id: 'les-3', category: 'exit', lesson: 'Trail stops after 3% profit to lock in gains', confidence: 0.78, createdAt: new Date() },
      { id: 'les-4', category: 'psychology', lesson: 'Avoid revenge trading after a losing streak', confidence: 0.90, createdAt: new Date() },
      { id: 'les-5', category: 'timing', lesson: 'Best entries in first 30 minutes tend to be fakeouts', confidence: 0.72, createdAt: new Date() },
    ]);
    mockDb.learnedLesson.findUnique.mockImplementation((args: any) =>
      Promise.resolve({ id: args.where.id, usedCount: 1 }),
    );
    mockDb.learnedLesson.update.mockResolvedValue({});

    const events = await runAgent(lessonSynthesizerAgent);
    const calls = extractFunctionCalls(events);

    const loadCall = calls.find(c => c.name === 'load_weekly_lessons');
    expect(loadCall).toBeDefined();

    const emitCall = calls.find(c => c.name === 'emit_synthesized_principles');
    expect(emitCall).toBeDefined();

    const loadIdx = calls.findIndex(c => c.name === 'load_weekly_lessons');
    const emitIdx = calls.findIndex(c => c.name === 'emit_synthesized_principles');
    expect(loadIdx).toBeLessThan(emitIdx);

    const args = emitCall!.args;
    expect(args.principles).toBeInstanceOf(Array);
    expect(args.principles.length).toBeGreaterThanOrEqual(1);
    expect(args.principles.length).toBeLessThanOrEqual(10);
    expect(args.lessonIdsUsed).toBeInstanceOf(Array);
    expect(args.lessonIdsUsed.length).toBeGreaterThanOrEqual(1);

    const lessonEmits = mockEventBus.instance.emit.mock.calls.filter(
      (c: any[]) => c[0] === 'LESSON_LEARNED',
    );
    expect(lessonEmits.length).toBe(1);
  }, 120_000);

  // ── Earnings Tracker: load_earnings_calendar → flag_upcoming_earnings ───

  it('earnings tracker: loads calendar then flags approaching earnings', async () => {
    mockDb.trade.findMany.mockResolvedValue([
      { id: 'tr-aapl', symbol: 'AAPL', status: 'OPEN', quantity: 100, goalId: 'goal-1' },
    ]);
    mockDb.watchlistEntry.findMany.mockResolvedValue([
      { symbol: 'MSFT', active: true },
    ]);

    const earningsDate = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
    mockMarketData.instance.getCompanyEvents.mockResolvedValue([
      { orderbookId: 12345, title: 'Quarterly Report', date: earningsDate, projected: false },
    ]);
    mockDb.symbolRegistry.findFirst.mockResolvedValue({ symbol: 'AAPL', orderbookId: 12345 });
    mockDb.pendingAction.create.mockResolvedValue({ id: 'pa-earn-1' });

    const events = await runAgent(earningsTrackerAgent);
    const calls = extractFunctionCalls(events);

    const loadCall = calls.find(c => c.name === 'load_earnings_calendar');
    expect(loadCall).toBeDefined();

    const flagCall = calls.find(c => c.name === 'flag_upcoming_earnings');
    expect(flagCall).toBeDefined();

    const loadIdx = calls.findIndex(c => c.name === 'load_earnings_calendar');
    const flagIdx = calls.findIndex(c => c.name === 'flag_upcoming_earnings');
    expect(loadIdx).toBeLessThan(flagIdx);

    expect(flagCall!.args.symbol).toBe('AAPL');
    expect(flagCall!.args.daysUntil).toBeLessThanOrEqual(3);

    const earningEmits = mockEventBus.instance.emit.mock.calls.filter(
      (c: any[]) => c[0] === 'EARNINGS_APPROACHING',
    );
    expect(earningEmits.length).toBe(1);
  }, 120_000);

  // ── Macro Analyst: get_market_overview → get_market_movers → emit_macro_assessment ─

  it('macro analyst: analyzes market data then emits assessment', async () => {
    mockMarketData.instance.getDiscoveryScreen.mockResolvedValue([
      { symbol: 'AAPL', name: 'Apple', countryCode: 'US', performance1d: 0.018, currency: 'USD', marketCap: 3200000 },
      { symbol: 'MSFT', name: 'Microsoft', countryCode: 'US', performance1d: 0.012, currency: 'USD', marketCap: 2900000 },
      { symbol: 'TSLA', name: 'Tesla', countryCode: 'US', performance1d: -0.035, currency: 'USD', marketCap: 800000 },
      { symbol: 'NVDA', name: 'Nvidia', countryCode: 'US', performance1d: 0.025, currency: 'USD', marketCap: 2500000 },
      { symbol: 'XOM', name: 'Exxon', countryCode: 'US', performance1d: -0.008, currency: 'USD', marketCap: 450000 },
    ]);

    const events = await runAgent(macroAnalystAgent, 'Markets are open: US (XNYS). Execute your task.');
    const calls = extractFunctionCalls(events);

    const overviewCalls = calls.filter(c => c.name === 'get_market_overview');
    const moverCalls = calls.filter(c => c.name === 'get_market_movers');
    expect(overviewCalls.length + moverCalls.length).toBeGreaterThanOrEqual(1);

    const emitCall = calls.find(c => c.name === 'emit_macro_assessment');
    expect(emitCall).toBeDefined();

    const args = emitCall!.args;
    expect(['risk-on', 'risk-off', 'neutral']).toContain(args.sentiment);
    expect(args.environment.length).toBeGreaterThan(2);
    expect(args.keyRisks.length).toBeGreaterThan(2);

    const macroEmits = mockEventBus.instance.emit.mock.calls.filter(
      (c: any[]) => c[0] === 'MARKET_PHASE_CHANGED',
    );
    expect(macroEmits.length).toBe(1);
  }, 120_000);

  // ── Sector Rotation: get_market_movers → emit_sector_analysis ──────────

  it('sector rotation: analyzes movers then emits sector analysis', async () => {
    mockMarketData.instance.getDiscoveryScreen.mockResolvedValue([
      { symbol: 'AAPL', name: 'Apple', countryCode: 'US', performance1d: 0.022, currency: 'USD', sector: 'Technology' },
      { symbol: 'MSFT', name: 'Microsoft', countryCode: 'US', performance1d: 0.015, currency: 'USD', sector: 'Technology' },
      { symbol: 'XOM', name: 'Exxon', countryCode: 'US', performance1d: -0.018, currency: 'USD', sector: 'Energy' },
      { symbol: 'CVX', name: 'Chevron', countryCode: 'US', performance1d: -0.012, currency: 'USD', sector: 'Energy' },
      { symbol: 'JNJ', name: 'J&J', countryCode: 'US', performance1d: 0.003, currency: 'USD', sector: 'Healthcare' },
    ]);

    const events = await runAgent(sectorRotationAgent, 'Markets are open: US (XNYS). Execute your task.');
    const calls = extractFunctionCalls(events);

    const moverCalls = calls.filter(c => c.name === 'get_market_movers');
    expect(moverCalls.length).toBeGreaterThanOrEqual(1);

    const emitCall = calls.find(c => c.name === 'emit_sector_analysis');
    expect(emitCall).toBeDefined();

    const moverIdx = calls.findIndex(c => c.name === 'get_market_movers');
    const emitIdx = calls.findIndex(c => c.name === 'emit_sector_analysis');
    expect(moverIdx).toBeLessThan(emitIdx);

    expect(emitCall!.args.sectors).toBeInstanceOf(Array);
    expect(emitCall!.args.sectors.length).toBeGreaterThanOrEqual(1);
    for (const s of emitCall!.args.sectors) {
      expect(['strong', 'weak', 'neutral']).toContain(s.trend);
      expect(s.sector.length).toBeGreaterThan(1);
    }
  }, 120_000);

  // ── Technical Analyst: compute_technical_indicators → emit_trading_signal ─

  it('technical analyst: computes indicators then emits signal', async () => {
    const closes = Array.from({ length: 100 }, (_, i) => 150 + Math.sin(i / 5) * 10 + i * 0.1);
    const bars = closes.map((close, i) => ({
      open: close - 0.5,
      high: close + 1.5,
      low: close - 1.5,
      close,
      volume: 1_000_000 + Math.random() * 500_000,
      timestamp: new Date(Date.now() - (100 - i) * 15 * 60_000),
    }));

    mockMarketData.instance.getBars.mockResolvedValue(bars);

    const events = await runAgent(technicalAnalystAgent, 'Analyze AAPL for trading signals.');
    const calls = extractFunctionCalls(events);

    const indicatorCalls = calls.filter(c => c.name === 'compute_technical_indicators');
    expect(indicatorCalls.length).toBeGreaterThanOrEqual(1);

    const signalCall = calls.find(c => c.name === 'emit_trading_signal');
    expect(signalCall).toBeDefined();

    const indIdx = calls.findIndex(c => c.name === 'compute_technical_indicators');
    const sigIdx = calls.findIndex(c => c.name === 'emit_trading_signal');
    expect(indIdx).toBeLessThan(sigIdx);

    const args = signalCall!.args;
    expect(['LONG', 'SHORT', 'NEUTRAL']).toContain(args.direction);
    expect(args.symbol).toBe('AAPL');
    expect(args.confidence).toBeGreaterThanOrEqual(0);
    expect(args.confidence).toBeLessThanOrEqual(1);
  }, 120_000);
});
