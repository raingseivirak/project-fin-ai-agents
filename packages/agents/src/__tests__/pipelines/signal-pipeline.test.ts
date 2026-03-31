/**
 * Signal pipeline integration test.
 *
 * Tests the data contract between multi-timeframe and signal-aggregator:
 *   1. Seed signalRecord with signals (simulating technical-analyst output)
 *   2. Run MultiTimeframeAdkAgent -> verify confidence adjustment + SIGNAL_GENERATED
 *   3. Seed signalRecord with MTF-adjusted signals
 *   4. Run SignalAggregatorAdkAgent -> verify consensus + SIGNAL_CONFIRMED + DB write
 *
 * Technical analyst is LLM-based and tested separately; we simulate its
 * output via DB seeds.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { MultiTimeframeAdkAgent } from '../../adk/agents/signal/multi-timeframe.js';
import { SignalAggregatorAdkAgent } from '../../adk/agents/signal/signal-aggregator.js';
import { mockDb, mockMarketData, mockEventBus } from '../helpers/setup.js';
import {
  PIPELINE_SIGNAL_AAPL_1,
  PIPELINE_SIGNAL_AAPL_2,
  PIPELINE_SIGNAL_CONFLICTING,
} from '../fixtures/trading.js';
import type { OHLCV } from '@finai/shared-types';

// ── Helpers ─────────────────────────────────────────────────────────────────

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  const gen = runner.runEphemeral({
    userId:     'test-user',
    newMessage: { role: 'user', parts: [{ text: 'run pipeline' }] },
  });
  for await (const event of gen) events.push(event);
  return events;
}

function extractText(events: Event[]): string {
  return events.map(e => e.content?.parts?.map(p => p.text).join('') ?? '').join(' ');
}

function makeUptrend(symbol: string, count: number, startPrice = 100): OHLCV[] {
  return Array.from({ length: count }, (_, i) => ({
    symbol,
    timestamp: new Date(Date.now() - (count - i) * 3600_000),
    open:   startPrice + i * 0.5,
    high:   startPrice + i * 0.5 + 1,
    low:    startPrice + i * 0.5 - 0.5,
    close:  startPrice + i * 0.5 + 0.3,
    volume: 500_000,
  }));
}

function makeDowntrend(symbol: string, count: number, startPrice = 200): OHLCV[] {
  return Array.from({ length: count }, (_, i) => ({
    symbol,
    timestamp: new Date(Date.now() - (count - i) * 3600_000),
    open:   startPrice - i * 0.5,
    high:   startPrice - i * 0.5 + 0.5,
    low:    startPrice - i * 0.5 - 1,
    close:  startPrice - i * 0.5 - 0.3,
    volume: 500_000,
  }));
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('Signal Pipeline: MultiTimeframe -> SignalAggregator', () => {
  beforeEach(() => {
    mockDb.signalRecord.findMany.mockResolvedValue([]);
    mockDb.signalRecord.create.mockImplementation(async (args: any) =>
      Promise.resolve({ id: 'created-signal', ...args.data }),
    );
  });

  // ── MultiTimeframe Agent ──────────────────────────────────────────────

  describe('MultiTimeframeAdkAgent', () => {
    let mtfAgent: MultiTimeframeAdkAgent;
    let mtfRunner: InMemoryRunner;

    beforeEach(() => {
      mtfAgent = new MultiTimeframeAdkAgent();
      mtfRunner = new InMemoryRunner({ agent: mtfAgent, appName: 'finai-test' });
    });

    it('reports no signals when DB is empty', async () => {
      const events = await collectEvents(mtfRunner);
      const text = extractText(events);
      expect(text).toContain('No recent signals to confirm');
    });

    it('boosts confidence when higher timeframes align with LONG direction', async () => {
      mockDb.signalRecord.findMany.mockResolvedValue([PIPELINE_SIGNAL_AAPL_1]);

      // Both 1h and 4h show uptrend -> confidence boosted by 1.2x
      mockMarketData.instance.getBars.mockImplementation(
        (symbol: string, tf: string) => {
          if (tf === '1h') return Promise.resolve(makeUptrend(symbol, 30));
          if (tf === '4h') return Promise.resolve(makeUptrend(symbol, 20));
          return Promise.resolve([]);
        },
      );

      await collectEvents(mtfRunner);

      const emitCalls = mockEventBus.instance.emit.mock.calls;
      const signalCall = emitCalls.find((c: any[]) => c[0] === 'SIGNAL_GENERATED');
      expect(signalCall).toBeDefined();

      const updatedSignal = signalCall![1];
      // Original confidence 0.70 * 1.2 = 0.84 (capped at 1.0)
      expect(updatedSignal.confidence).toBeGreaterThan(0.7);
      expect(updatedSignal.rationale).toContain('MTF confirmed');
    });

    it('reduces confidence when higher timeframes conflict', async () => {
      mockDb.signalRecord.findMany.mockResolvedValue([PIPELINE_SIGNAL_AAPL_1]);

      // 1h downtrend, 4h downtrend -> conflicts with LONG signal
      mockMarketData.instance.getBars.mockImplementation(
        (symbol: string, tf: string) => {
          if (tf === '1h') return Promise.resolve(makeDowntrend(symbol, 30));
          if (tf === '4h') return Promise.resolve(makeDowntrend(symbol, 20));
          return Promise.resolve([]);
        },
      );

      await collectEvents(mtfRunner);

      const emitCalls = mockEventBus.instance.emit.mock.calls;
      const signalCall = emitCalls.find((c: any[]) => c[0] === 'SIGNAL_GENERATED');
      expect(signalCall).toBeDefined();

      const updatedSignal = signalCall![1];
      // Full conflict -> confidence set to 0.3
      expect(updatedSignal.confidence).toBeLessThanOrEqual(0.3);
      expect(updatedSignal.rationale).toContain('MTF conflict');
    });
  });

  // ── SignalAggregator Agent ────────────────────────────────────────────

  describe('SignalAggregatorAdkAgent', () => {
    let aggAgent: SignalAggregatorAdkAgent;
    let aggRunner: InMemoryRunner;

    beforeEach(() => {
      aggAgent = new SignalAggregatorAdkAgent();
      aggRunner = new InMemoryRunner({ agent: aggAgent, appName: 'finai-test' });
    });

    it('confirms when 2+ agreeing signals with sufficient confidence', async () => {
      // Two LONG AAPL signals with confidence > 0.60
      mockDb.signalRecord.findMany.mockResolvedValue([
        PIPELINE_SIGNAL_AAPL_1,
        PIPELINE_SIGNAL_AAPL_2,
      ]);

      const events = await collectEvents(aggRunner);
      const text = extractText(events);

      expect(text).toContain('CONFIRMED');
      expect(text).toContain('LONG');

      // SIGNAL_CONFIRMED event with composite signal
      const emitCalls = mockEventBus.instance.emit.mock.calls;
      const confirmedCall = emitCalls.find((c: any[]) => c[0] === 'SIGNAL_CONFIRMED');
      expect(confirmedCall).toBeDefined();

      const composite = confirmedCall![1];
      expect(composite.symbol).toBe('AAPL');
      expect(composite.direction).toBe('LONG');
      // Avg confidence of 0.70 and 0.72 = 0.71
      expect(composite.confidence).toBeCloseTo(0.71, 1);
      // Median of entry prices 150 and 151 = 150.5
      expect(composite.entryPrice).toBeCloseTo(150.5, 0);

      // Composite signal written to DB
      expect(mockDb.signalRecord.create).toHaveBeenCalled();
    });

    it('rejects when signals have conflicting directions', async () => {
      // 1 LONG + 1 SHORT -> no consensus at MIN_SIGNAL_COUNT (2)
      mockDb.signalRecord.findMany.mockResolvedValue([
        PIPELINE_SIGNAL_AAPL_1,
        PIPELINE_SIGNAL_CONFLICTING,
      ]);

      const events = await collectEvents(aggRunner);
      const text = extractText(events);

      expect(text).toContain('Conflicting');

      const emitCalls = mockEventBus.instance.emit.mock.calls;
      const rejectedCall = emitCalls.find((c: any[]) => c[0] === 'SIGNAL_REJECTED');
      expect(rejectedCall).toBeDefined();
      expect(rejectedCall![1].reason).toContain('Conflicting');
    });

    it('rejects when confidence is below minimum threshold', async () => {
      const lowConfSignals = [
        { ...PIPELINE_SIGNAL_AAPL_1, confidence: 0.45 },
        { ...PIPELINE_SIGNAL_AAPL_2, confidence: 0.50 },
      ];
      mockDb.signalRecord.findMany.mockResolvedValue(lowConfSignals);

      const events = await collectEvents(aggRunner);
      const text = extractText(events);

      // Avg confidence = 0.475 < 0.60 threshold
      expect(text).toContain('confidence');

      const emitCalls = mockEventBus.instance.emit.mock.calls;
      const rejectedCall = emitCalls.find((c: any[]) => c[0] === 'SIGNAL_REJECTED');
      expect(rejectedCall).toBeDefined();
      expect(rejectedCall![1].reason).toContain('Low confidence');
    });

    it('requires MIN_SIGNAL_COUNT (2) non-neutral signals', async () => {
      // Only 1 signal -> not enough
      mockDb.signalRecord.findMany.mockResolvedValue([PIPELINE_SIGNAL_AAPL_1]);

      const events = await collectEvents(aggRunner);
      const text = extractText(events);

      expect(text).toContain('1 signal(s), need 2');
      expect(mockEventBus.instance.emit).not.toHaveBeenCalled();
    });
  });

  // ── End-to-End Pipeline ───────────────────────────────────────────────

  describe('end-to-end: MTF -> Aggregator', () => {
    it('MTF-confirmed signals are aggregated into a composite', async () => {
      // Step 1: Run MTF with uptrend bars
      const mtfAgent = new MultiTimeframeAdkAgent();
      const mtfRunner = new InMemoryRunner({ agent: mtfAgent, appName: 'finai-test' });

      mockDb.signalRecord.findMany.mockResolvedValue([
        PIPELINE_SIGNAL_AAPL_1,
        PIPELINE_SIGNAL_AAPL_2,
      ]);
      mockMarketData.instance.getBars.mockImplementation(
        (symbol: string) => Promise.resolve(makeUptrend(symbol, 30)),
      );

      await collectEvents(mtfRunner);

      // Capture the MTF-emitted signals
      const mtfEmits = mockEventBus.instance.emit.mock.calls
        .filter((c: any[]) => c[0] === 'SIGNAL_GENERATED')
        .map((c: any[]) => c[1]);
      expect(mtfEmits).toHaveLength(2);

      // Step 2: Feed MTF output as DB seeds for aggregator
      mockDb.signalRecord.findMany.mockResolvedValue(mtfEmits);
      mockEventBus.instance.emit.mockClear();

      const aggAgent = new SignalAggregatorAdkAgent();
      const aggRunner = new InMemoryRunner({ agent: aggAgent, appName: 'finai-test' });

      const events = await collectEvents(aggRunner);
      const text = extractText(events);

      expect(text).toContain('CONFIRMED');

      const confirmedCall = mockEventBus.instance.emit.mock.calls
        .find((c: any[]) => c[0] === 'SIGNAL_CONFIRMED');
      expect(confirmedCall).toBeDefined();

      const composite = confirmedCall![1];
      expect(composite.symbol).toBe('AAPL');
      expect(composite.direction).toBe('LONG');
      // MTF-boosted confidence should be > original 0.70
      expect(composite.confidence).toBeGreaterThan(0.7);
    });
  });
});
