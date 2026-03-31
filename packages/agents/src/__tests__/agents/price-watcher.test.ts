/**
 * Price watcher agent integration tests.
 *
 * Tests the PriceWatcherAdkAgent via InMemoryRunner with mocked DB and broker.
 * Validates stop-hit detection (with gap-through), trailing stop hits,
 * target hits, and HWM tracking.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { PriceWatcherAdkAgent } from '../../adk/agents/monitoring/price-watcher.js';
import { mockDb, mockBrokerAdapter, mockEventBus } from '../helpers/setup.js';
import { OPEN_TRADE_AAPL } from '../fixtures/trading.js';

// ── Helpers ─────────────────────────────────────────────────────────────────

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  const gen = runner.runEphemeral({
    userId:     'test-user',
    newMessage: { role: 'user', parts: [{ text: 'watch prices' }] },
  });
  for await (const event of gen) events.push(event);
  return events;
}

function extractText(events: Event[]): string {
  return events.map(e => e.content?.parts?.map(p => p.text).join('') ?? '').join(' ');
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('PriceWatcherAdkAgent', () => {
  let agent: PriceWatcherAdkAgent;
  let runner: InMemoryRunner;

  beforeEach(() => {
    // Fresh agent instance to reset module-level positions Map
    agent = new PriceWatcherAdkAgent();
    runner = new InMemoryRunner({ agent, appName: 'finai-test' });

    mockDb.trade.findMany.mockResolvedValue([]);
    mockBrokerAdapter.getQuote.mockImplementation((symbol: string) =>
      Promise.resolve({ symbol, bid: 155, ask: 155.5, last: 155, volume: 1_000_000, timestamp: new Date() }),
    );
  });

  it('reports no positions when no open trades', async () => {
    const events = await collectEvents(runner);
    const text = extractText(events);
    expect(text).toContain('No positions to watch');
  });

  it('reports all normal when price is above stop', async () => {
    mockDb.trade.findMany.mockResolvedValue([OPEN_TRADE_AAPL]);
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'AAPL', bid: 155, ask: 155.5, last: 155, volume: 1_000_000, timestamp: new Date(),
    });

    const events = await collectEvents(runner);
    const text = extractText(events);

    expect(text).toContain('all normal');
    expect(mockEventBus.instance.emit).not.toHaveBeenCalled();
  });

  it('emits STOP_HIT when price drops below stopPrice with gap-through', async () => {
    mockDb.trade.findMany.mockResolvedValue([OPEN_TRADE_AAPL]);
    // Price at 143, stop at 145 -> gap-through of 2
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'AAPL', bid: 142.5, ask: 143.5, last: 143, volume: 2_000_000, timestamp: new Date(),
    });

    const events = await collectEvents(runner);
    const text = extractText(events);

    expect(text).toContain('STOP HIT');
    expect(text).toContain('GAP-THROUGH');

    const emitCalls = mockEventBus.instance.emit.mock.calls;
    const stopHitCall = emitCalls.find((c: any[]) => c[0] === 'STOP_HIT');
    expect(stopHitCall).toBeDefined();
    expect(stopHitCall![1]).toEqual(expect.objectContaining({
      symbol:       'AAPL',
      currentPrice: 143,
      stopPrice:    145,
      gapBelow:     2,
    }));
  });

  it('emits TARGET_HIT when price reaches target', async () => {
    mockDb.trade.findMany.mockResolvedValue([OPEN_TRADE_AAPL]);
    // Price at 166, target at 165
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'AAPL', bid: 165.5, ask: 166.5, last: 166, volume: 1_500_000, timestamp: new Date(),
    });

    const events = await collectEvents(runner);
    const text = extractText(events);

    expect(text).toContain('TARGET HIT');

    const emitCalls = mockEventBus.instance.emit.mock.calls;
    const targetCall = emitCalls.find((c: any[]) => c[0] === 'TARGET_HIT');
    expect(targetCall).toBeDefined();
    expect(targetCall![1]).toEqual(expect.objectContaining({
      symbol:       'AAPL',
      currentPrice: 166,
      targetPrice:  165,
    }));
  });

  it('emits TRAILING_STOP_HIT when price drops below HWM-based trailing stop', async () => {
    // Use GOOGL to avoid module-level positions Map collision with AAPL from other tests
    const tradeWithTrailing = {
      ...OPEN_TRADE_AAPL,
      id:     'trade-googl-trailing',
      symbol: 'GOOGL',
      avgEntryPrice: 150.00,
      trailingStopPct: 3, // 3% trailing stop
      stopPrice: null,
      targetPrice: null,
    };
    mockDb.trade.findMany.mockResolvedValue([tradeWithTrailing]);

    // First run: price rises to 160 -> HWM = 160, trailing stop = 160 * 0.97 = 155.2
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'GOOGL', bid: 159.5, ask: 160.5, last: 160, volume: 1_000_000, timestamp: new Date(),
    });
    await collectEvents(runner);

    // Second run: price drops to 154 -> below trailing stop of 155.2
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'GOOGL', bid: 153.5, ask: 154.5, last: 154, volume: 2_000_000, timestamp: new Date(),
    });
    const events2 = await collectEvents(runner);
    const text2 = extractText(events2);

    expect(text2).toContain('TRAILING STOP HIT');

    const emitCalls = mockEventBus.instance.emit.mock.calls;
    const trailingCall = emitCalls.find((c: any[]) => c[0] === 'TRAILING_STOP_HIT');
    expect(trailingCall).toBeDefined();
  });

  it('removes position from watch after stop hit', async () => {
    mockDb.trade.findMany.mockResolvedValue([OPEN_TRADE_AAPL]);
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'AAPL', bid: 142.5, ask: 143.5, last: 143, volume: 2_000_000, timestamp: new Date(),
    });

    // First run triggers stop hit and removes position
    await collectEvents(runner);

    // Second run with same trade but no open trades in DB -> should report no positions
    mockDb.trade.findMany.mockResolvedValue([]);
    const events2 = await collectEvents(runner);
    const text2 = extractText(events2);

    expect(text2).toContain('No positions to watch');
  });
});
