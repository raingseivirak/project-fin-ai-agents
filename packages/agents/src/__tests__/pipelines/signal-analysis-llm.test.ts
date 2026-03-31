/**
 * Signal Analysis Pipeline — Real LLM Integration Test
 *
 * Tests the LLM's ability to interpret technical indicators and generate
 * trading signals, then feeds those signals through the math-only
 * multi-timeframe and signal-aggregator agents.
 *
 * System instructions and tool schemas are extracted from the ACTUAL
 * production agent code — not hardcoded copies.
 *
 * Run with: TEST_LLM_MODE=live pnpm --filter @finai/agents exec vitest run src/__tests__/pipelines/signal-analysis-llm.test.ts
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { mockEventBus, mockDb } from '../helpers/setup.js';
import { technicalAnalystAgent } from '../../adk/agents/signal/technical-analyst.js';
import { MultiTimeframeAdkAgent } from '../../adk/agents/signal/multi-timeframe.js';
import { SignalAggregatorAdkAgent } from '../../adk/agents/signal/signal-aggregator.js';
import { buildSystemPrompt, callAgentLlm, parseToolCalls, getTaskType } from '../helpers/llm-test-helpers.js';

const IS_LIVE = process.env['TEST_LLM_MODE'] === 'live';

function makeBullishIndicators() {
  return {
    symbol: 'AAPL', price: 185.50, rsi14: '42.3', macdHistogram: '0.3200',
    bollingerBands: { lower: '178.50', mid: '183.00', upper: '187.50' },
    vwap: '183.20', last5Closes: ['183.10', '184.20', '184.80', '185.10', '185.50'],
    recentHigh: '186.00', recentLow: '180.50', barCount: 100,
  };
}

function makeBearishIndicators() {
  return {
    symbol: 'TSLA', price: 242.00, rsi14: '72.8', macdHistogram: '-0.5100',
    bollingerBands: { lower: '235.00', mid: '245.00', upper: '255.00' },
    vwap: '248.50', last5Closes: ['250.20', '248.80', '246.50', '244.00', '242.00'],
    recentHigh: '255.00', recentLow: '241.50', barCount: 100,
  };
}

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  for await (const e of runner.runEphemeral({
    userId: 'test-user',
    newMessage: { role: 'user', parts: [{ text: 'check' }] },
  })) events.push(e);
  return events;
}

function extractText(events: Event[]): string {
  return events.map(e => e.content?.parts?.map(p => p.text).join('') ?? '').join(' ');
}

describe.skipIf(!IS_LIVE)('Signal Analysis Pipeline — Real LLM', () => {
  const systemPrompt = buildSystemPrompt(technicalAnalystAgent, ['emit_trading_signal']);
  const taskType = getTaskType(technicalAnalystAgent);

  beforeEach(() => {
    mockDb.signalRecord.findMany.mockResolvedValue([]);
  });

  it('LLM interprets bullish indicators and generates LONG signal with valid parameters', async () => {
    const indicators = makeBullishIndicators();
    const userMsg = `Here are the technical indicators for AAPL:\n${JSON.stringify(indicators, null, 2)}\n\nAnalyze these indicators and emit a trading signal.`;

    const response = await callAgentLlm(systemPrompt, userMsg, taskType, 800);
    const toolCalls = parseToolCalls(response);

    expect(toolCalls.length).toBeGreaterThanOrEqual(1);
    const signal = toolCalls.find(tc => tc.name === 'emit_trading_signal');
    expect(signal).toBeDefined();

    const args = signal!.arguments;
    expect(args.symbol).toBe('AAPL');
    expect(['LONG', 'NEUTRAL']).toContain(args.direction);

    if (args.direction === 'NEUTRAL') return;

    expect(args.confidence).toBeGreaterThanOrEqual(0.5);
    expect(args.confidence).toBeLessThanOrEqual(1.0);

    expect(args.stopPrice).toBeLessThan(args.entryPrice);
    expect(args.targetPrice).toBeGreaterThan(args.entryPrice);

    expect(args.entryPrice).toBeGreaterThan(180);
    expect(args.entryPrice).toBeLessThan(190);

    expect(args.rationale.length).toBeGreaterThan(10);
  }, 60_000);

  it('LLM interprets bearish indicators and generates SHORT or NEUTRAL signal', async () => {
    const indicators = makeBearishIndicators();
    const userMsg = `Here are the technical indicators for TSLA:\n${JSON.stringify(indicators, null, 2)}\n\nAnalyze these indicators and emit a trading signal.`;

    const response = await callAgentLlm(systemPrompt, userMsg, taskType, 800);
    const toolCalls = parseToolCalls(response);

    expect(toolCalls.length).toBeGreaterThanOrEqual(1);
    const signal = toolCalls.find(tc => tc.name === 'emit_trading_signal');
    expect(signal).toBeDefined();

    const args = signal!.arguments;
    expect(args.symbol).toBe('TSLA');
    expect(['SHORT', 'NEUTRAL']).toContain(args.direction);

    if (args.direction === 'SHORT') {
      expect(args.stopPrice).toBeGreaterThan(args.entryPrice);
      expect(args.targetPrice).toBeLessThan(args.entryPrice);
    }
  }, 60_000);

  it('full pipeline: LLM signal → multi-timeframe → signal-aggregator confirmation', async () => {
    const indicators = makeBullishIndicators();
    const userMsg = `Here are the technical indicators for AAPL:\n${JSON.stringify(indicators, null, 2)}\n\nAnalyze and emit a trading signal.`;

    const response = await callAgentLlm(systemPrompt, userMsg, taskType, 800);
    const toolCalls = parseToolCalls(response);
    const signalCall = toolCalls.find(tc => tc.name === 'emit_trading_signal');

    if (!signalCall || signalCall.arguments.direction === 'NEUTRAL') {
      console.log('[INFO] LLM chose NEUTRAL — pipeline test skipped (valid LLM behavior)');
      return;
    }

    const args = signalCall.arguments;

    const llmSignal = {
      id: 'sig-llm-pipeline-1',
      symbol: args.symbol,
      direction: args.direction,
      confidence: args.confidence,
      timeframe: '15m',
      entryPrice: args.entryPrice,
      stopPrice: args.stopPrice,
      targetPrice: args.targetPrice,
      rationale: args.rationale,
      technicalDetails: '',
      indicators: {},
      goalId: 'goal-1',
      generatedAt: new Date(Date.now() - 3 * 60_000),
      expiresAt: new Date(Date.now() + 17 * 60_000),
      actedOn: false,
    };

    mockDb.signalRecord.findMany.mockResolvedValue([llmSignal]);
    const mtfAgent = new MultiTimeframeAdkAgent();
    const mtfRunner = new InMemoryRunner({ agent: mtfAgent, appName: 'finai-test' });
    const mtfText = extractText(await collectEvents(mtfRunner));
    expect(mtfText).toBeDefined();

    const secondSignal = {
      ...llmSignal,
      id: 'sig-llm-pipeline-2',
      confidence: args.confidence * 0.95,
      generatedAt: new Date(Date.now() - 2 * 60_000),
    };
    mockDb.signalRecord.findMany.mockResolvedValue([llmSignal, secondSignal]);

    const aggAgent = new SignalAggregatorAdkAgent();
    const aggRunner = new InMemoryRunner({ agent: aggAgent, appName: 'finai-test' });
    const aggText = extractText(await collectEvents(aggRunner));

    expect(aggText).toContain('CONFIRMED');

    const confirmEmit = mockEventBus.instance.emit.mock.calls.find(
      (c: any[]) => c[0] === 'SIGNAL_CONFIRMED',
    );
    expect(confirmEmit).toBeDefined();

    const confirmed = confirmEmit![1];
    expect(confirmed.direction).toBe(args.direction);
  }, 90_000);
});
