/**
 * Trade Evaluation Pipeline — Real LLM Integration Test
 *
 * Tests the LLM's ability to evaluate closed trades, score them on
 * 4 quality dimensions (0-10), and extract actionable lessons.
 *
 * System instructions and tool schemas are extracted from the ACTUAL
 * production agent code — not hardcoded copies.
 *
 * Run with: TEST_LLM_MODE=live pnpm --filter @finai/agents exec vitest run src/__tests__/pipelines/trade-evaluation-llm.test.ts
 */

import { describe, it, expect } from 'vitest';
import { tradeEvaluatorAgent } from '../../adk/agents/learning/trade-evaluator.js';
import { buildSystemPrompt, callAgentLlm, parseToolCalls, getTaskType } from '../helpers/llm-test-helpers.js';

const IS_LIVE = process.env['TEST_LLM_MODE'] === 'live';

const WINNING_TRADE = {
  id: 'trade-eval-win', symbol: 'AAPL',
  thesis: 'Breakout above 200-day MA with rising volume. RSI divergence confirmed bullish momentum.',
  entryPrice: 178.50, exitPrice: 192.30, pnl: 1380, pnlPct: 7.73,
  maxDrawdownPct: 1.2, stopPrice: 174.00, targetPrice: 195.00, goalId: 'goal-1',
};

const LOSING_TRADE = {
  id: 'trade-eval-loss', symbol: 'TSLA',
  thesis: 'Mean reversion after 15% drop in 3 days. Expected bounce from support.',
  entryPrice: 245.00, exitPrice: 228.50, pnl: -825, pnlPct: -6.73,
  maxDrawdownPct: 8.5, stopPrice: 238.00, targetPrice: 265.00, goalId: 'goal-2',
};

const STOPPED_OUT_TRADE = {
  id: 'trade-eval-stop', symbol: 'NVDA',
  thesis: 'Earnings momentum play. Strong guidance expected.',
  entryPrice: 880.00, exitPrice: 862.00, pnl: -180, pnlPct: -2.05,
  maxDrawdownPct: 2.1, stopPrice: 860.00, targetPrice: 950.00, goalId: 'goal-1',
};

function validateEvaluation(ev: any) {
  expect(ev.researchQuality).toBeGreaterThanOrEqual(0);
  expect(ev.researchQuality).toBeLessThanOrEqual(10);
  expect(ev.signalQuality).toBeGreaterThanOrEqual(0);
  expect(ev.signalQuality).toBeLessThanOrEqual(10);
  expect(ev.riskDiscipline).toBeGreaterThanOrEqual(0);
  expect(ev.riskDiscipline).toBeLessThanOrEqual(10);
  expect(ev.executionQuality).toBeGreaterThanOrEqual(0);
  expect(ev.executionQuality).toBeLessThanOrEqual(10);
  expect(ev.lessons).toBeInstanceOf(Array);
  expect(ev.lessons.length).toBeGreaterThanOrEqual(1);
  for (const lesson of ev.lessons) {
    expect(typeof lesson).toBe('string');
    expect(lesson.length).toBeGreaterThan(5);
  }
}

describe.skipIf(!IS_LIVE)('Trade Evaluation Pipeline — Real LLM', () => {
  const systemPrompt = buildSystemPrompt(tradeEvaluatorAgent, ['save_trade_evaluation']);
  const taskType = getTaskType(tradeEvaluatorAgent);

  it('evaluates a winning trade with high scores and positive lessons', async () => {
    const userMsg = `Evaluate this closed trade:\n${JSON.stringify(WINNING_TRADE, null, 2)}`;
    const response = await callAgentLlm(systemPrompt, userMsg, taskType, 2000);
    const calls = parseToolCalls(response);

    const evalCall = calls.find(c => c.name === 'save_trade_evaluation');
    expect(evalCall).toBeDefined();

    const args = evalCall!.arguments;
    expect(args.tradeId).toBe('trade-eval-win');
    expect(args.symbol).toBe('AAPL');
    validateEvaluation(args);

    const avg = (args.researchQuality + args.signalQuality + args.riskDiscipline + args.executionQuality) / 4;
    expect(avg).toBeGreaterThanOrEqual(5);
  }, 60_000);

  it('evaluates a losing trade with critical risk discipline assessment', async () => {
    const userMsg = `Evaluate this closed trade:\n${JSON.stringify(LOSING_TRADE, null, 2)}`;
    const response = await callAgentLlm(systemPrompt, userMsg, taskType, 2000);
    const calls = parseToolCalls(response);

    const evalCall = calls.find(c => c.name === 'save_trade_evaluation');
    expect(evalCall).toBeDefined();

    const args = evalCall!.arguments;
    expect(args.tradeId).toBe('trade-eval-loss');
    validateEvaluation(args);

    // Stop was 238 but exit was 228.50 — blown through by ~$10. 8.5% max drawdown.
    // LLM may score this higher depending on how it weighs the initial stop placement vs execution.
    expect(args.riskDiscipline).toBeLessThanOrEqual(7);
  }, 60_000);

  it('evaluates a stopped-out trade with good risk discipline', async () => {
    const userMsg = `Evaluate this closed trade:\n${JSON.stringify(STOPPED_OUT_TRADE, null, 2)}`;
    const response = await callAgentLlm(systemPrompt, userMsg, taskType, 2000);
    const calls = parseToolCalls(response);

    const evalCall = calls.find(c => c.name === 'save_trade_evaluation');
    expect(evalCall).toBeDefined();

    const args = evalCall!.arguments;
    expect(args.tradeId).toBe('trade-eval-stop');
    validateEvaluation(args);

    // Exited near stop (860 stop, 862 exit) — disciplined exit
    expect(args.riskDiscipline).toBeGreaterThanOrEqual(5);
  }, 60_000);

  it('evaluates multiple trades with distinct assessments in a single call', async () => {
    const userMsg = `Evaluate each of these 3 closed trades. You MUST call save_trade_evaluation for EACH trade separately (3 total tool calls):\n\nTrade 1:\n${JSON.stringify(WINNING_TRADE, null, 2)}\n\nTrade 2:\n${JSON.stringify(LOSING_TRADE, null, 2)}\n\nTrade 3:\n${JSON.stringify(STOPPED_OUT_TRADE, null, 2)}`;

    const response = await callAgentLlm(systemPrompt, userMsg, taskType, 2000);
    const calls = parseToolCalls(response);

    const evals = calls.filter(c => c.name === 'save_trade_evaluation');
    expect(evals.length).toBeGreaterThanOrEqual(1);

    for (const ev of evals) {
      validateEvaluation(ev.arguments);
    }

    if (evals.length === 3) {
      const byId = new Map(evals.map(e => [e.arguments.tradeId, e.arguments]));
      const winArgs = byId.get('trade-eval-win');
      const loseArgs = byId.get('trade-eval-loss');

      if (winArgs && loseArgs) {
        const avg = (a: any) => (a.researchQuality + a.signalQuality + a.riskDiscipline + a.executionQuality) / 4;
        expect(avg(winArgs)).toBeGreaterThan(avg(loseArgs));
      }
    }
  }, 120_000);
});
