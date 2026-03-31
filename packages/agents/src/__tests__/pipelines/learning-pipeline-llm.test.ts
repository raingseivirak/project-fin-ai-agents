/**
 * Learning Pipeline — Real LLM Integration Test
 *
 * Tests the full learning chain with real OpenAI:
 *   pattern-learner (finai/research_analysis) — extracts lessons from trade evaluations
 *   → lesson-synthesizer (finai/evaluation) — distills lessons into principles
 *   → session-review (finai/strategic_reasoning) — grades the trading day
 *
 * System instructions and tool schemas are extracted from the ACTUAL
 * production agent code — not hardcoded copies.
 *
 * Run with: TEST_LLM_MODE=live pnpm --filter @finai/agents exec vitest run src/__tests__/pipelines/learning-pipeline-llm.test.ts
 */

import { describe, it, expect } from 'vitest';
import { patternLearnerAgent } from '../../adk/agents/learning/pattern-learner.js';
import { lessonSynthesizerAgent } from '../../adk/agents/learning/lesson-synthesizer.js';
import { sessionReviewAgent } from '../../adk/agents/learning/session-review.js';
import { buildSystemPrompt, callAgentLlm, parseToolCalls, getTaskType } from '../helpers/llm-test-helpers.js';

const IS_LIVE = process.env['TEST_LLM_MODE'] === 'live';

describe.skipIf(!IS_LIVE)('Learning Pipeline — Real LLM', () => {
  it('pattern learner extracts lessons from trade evaluations', async () => {
    const systemPrompt = buildSystemPrompt(patternLearnerAgent, ['save_learned_lesson']);
    const taskType = getTaskType(patternLearnerAgent);

    const evaluationData = JSON.stringify({
      winningTrades: [
        { symbol: 'AAPL', pnlPct: 3.2, researchQuality: 0.9, signalQuality: 0.85, executionQuality: 0.8 },
        { symbol: 'MSFT', pnlPct: 2.1, researchQuality: 0.85, signalQuality: 0.9, executionQuality: 0.75 },
      ],
      losingTrades: [
        { symbol: 'TSLA', pnlPct: -4.5, researchQuality: 0.4, signalQuality: 0.6, executionQuality: 0.3 },
        { symbol: 'RIVN', pnlPct: -2.8, researchQuality: 0.5, signalQuality: 0.45, executionQuality: 0.4 },
      ],
      existingLessonCount: 2,
      existingLessons: [
        'Always verify volume on breakout entries',
        'Avoid trading during earnings week without clear edge',
      ],
    }, null, 2);

    const response = await callAgentLlm(
      systemPrompt,
      `Here are the recent trade evaluations:\n${evaluationData}\n\nExtract lessons from these patterns by calling save_learned_lesson for each lesson.`,
      taskType,
      2000,
    );

    const calls = parseToolCalls(response);
    const lessonCalls = calls.filter(c => c.name === 'save_learned_lesson');
    expect(lessonCalls.length).toBeGreaterThanOrEqual(1);

    const validCategories = ['entry', 'exit', 'risk', 'timing', 'psychology'];
    const validCount = lessonCalls.filter(c => validCategories.includes(c.arguments.category)).length;
    expect(validCount).toBeGreaterThanOrEqual(1);

    for (const call of lessonCalls) {
      expect(call.arguments.lesson.length).toBeGreaterThan(15);
      expect(call.arguments.confidence).toBeGreaterThanOrEqual(0);
      expect(call.arguments.confidence).toBeLessThanOrEqual(1);
    }
  }, 60_000);

  it('lesson synthesizer creates principles from weekly lessons', async () => {
    const systemPrompt = buildSystemPrompt(lessonSynthesizerAgent, ['emit_synthesized_principles']);
    const taskType = getTaskType(lessonSynthesizerAgent);

    const weeklyLessons = JSON.stringify({
      totalLessons: 6,
      categories: {
        risk: [
          { id: 'les-r1', lesson: 'Always honor stop losses — the TSLA trade proved that not exiting at stop cost 2x the intended loss', confidence: 0.95 },
          { id: 'les-r2', lesson: 'Reduce position size when VIX is above 25 — losses are amplified in high-vol environments', confidence: 0.85 },
        ],
        timing: [
          { id: 'les-t1', lesson: 'Avoid entries in the last 30 minutes of session — slippage increases and fills are worse', confidence: 0.8 },
          { id: 'les-t2', lesson: 'Morning gap-ups that fail to hold by 10:30am tend to reverse — wait for confirmation', confidence: 0.7 },
        ],
        entry: [
          { id: 'les-e1', lesson: 'Confirm breakouts with above-average volume — low-volume breakouts failed 70% of the time', confidence: 0.9 },
          { id: 'les-e2', lesson: 'Winning entries correlated with high research quality scores (>0.8)', confidence: 0.75 },
        ],
      },
    }, null, 2);

    const response = await callAgentLlm(
      systemPrompt,
      `Here are this week's lessons:\n${weeklyLessons}\n\nSynthesize into trading principles.`,
      taskType,
    );

    const calls = parseToolCalls(response);
    const synthCall = calls.find(c => c.name === 'emit_synthesized_principles');
    expect(synthCall).toBeDefined();

    const args = synthCall!.arguments;
    expect(args.principles).toBeInstanceOf(Array);
    expect(args.principles.length).toBeGreaterThanOrEqual(2);
    expect(args.principles.length).toBeLessThanOrEqual(10);

    for (const p of args.principles) {
      expect(p.length).toBeGreaterThan(15);
    }

    expect(args.lessonIdsUsed).toBeInstanceOf(Array);
    expect(args.lessonIdsUsed.length).toBeGreaterThanOrEqual(2);

    const validIds = new Set(['les-r1', 'les-r2', 'les-t1', 'les-t2', 'les-e1', 'les-e2']);
    for (const id of args.lessonIdsUsed) {
      expect(validIds).toContain(id);
    }
  }, 60_000);

  it('session review grades the trading day with specific analysis', async () => {
    const systemPrompt = buildSystemPrompt(sessionReviewAgent, ['store_session_review']);
    const taskType = getTaskType(sessionReviewAgent);

    const sessionStats = JSON.stringify({
      date: new Date().toISOString().slice(0, 10),
      tradesOpened: [
        { id: 'tr-1', symbol: 'AAPL', side: 'LONG', quantity: 50, avgEntryPrice: 185.50, thesis: 'Breakout above 185 with volume' },
        { id: 'tr-2', symbol: 'VOLV-B', side: 'LONG', quantity: 200, avgEntryPrice: 258.00, thesis: 'EV truck order momentum' },
      ],
      tradesClosed: [
        { id: 'tr-1', symbol: 'AAPL', side: 'LONG', pnl: '462.50', pnlPct: '2.50', thesis: 'Breakout above 185 with volume' },
      ],
      summary: {
        tradesOpenedCount: 2,
        tradesClosedCount: 1,
        winnersCount: 1,
        losersCount: 0,
        winRate: '100.0',
        totalPnl: '462.50',
        largestWinner: { symbol: 'AAPL', pnl: '462.50' },
        largestLoser: null,
        openPositionsCount: 1,
      },
      gameplan: {
        marketBias: 'NEUTRAL',
        riskTolerance: 'NORMAL',
        maxNewPositions: 3,
        sectorFocus: ['Technology', 'Industrials'],
        avoidSectors: ['Energy'],
        notes: 'Mixed signals. Focus on quality setups with tight stops.',
      },
      agentErrors: [],
    }, null, 2);

    const response = await callAgentLlm(
      systemPrompt,
      `Here are today's session stats:\n${sessionStats}\n\nReview and grade the session.`,
      taskType,
    );

    const calls = parseToolCalls(response);
    const reviewCall = calls.find(c => c.name === 'store_session_review');
    expect(reviewCall).toBeDefined();

    const args = reviewCall!.arguments;
    expect(['A', 'B', 'C', 'D', 'F']).toContain(args.overallGrade);
    expect(['A', 'B']).toContain(args.overallGrade);

    expect(args.whatWentRight).toBeInstanceOf(Array);
    expect(args.whatWentRight.length).toBeGreaterThanOrEqual(1);

    expect(args.recommendations).toBeInstanceOf(Array);
    expect(args.recommendations.length).toBeGreaterThanOrEqual(1);

    expect(args.summary.length).toBeGreaterThan(50);
  }, 60_000);
});
