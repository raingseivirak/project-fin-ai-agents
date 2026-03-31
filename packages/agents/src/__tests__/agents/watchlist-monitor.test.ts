/**
 * Watchlist monitor agent integration tests.
 *
 * Tests the WatchlistMonitorAdkAgent via InMemoryRunner with mocked DB
 * and broker. Validates entry trigger detection within 0.5% tolerance,
 * dedup via module-level `triggered` Set, and trigger clearing.
 *
 * Uses unique symbols per test to avoid `triggered` Set collisions.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { WatchlistMonitorAdkAgent } from '../../adk/agents/monitoring/watchlist-monitor.js';
import { mockDb, mockBrokerAdapter, mockEventBus } from '../helpers/setup.js';

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  for await (const e of runner.runEphemeral({
    userId: 'test-user',
    newMessage: { role: 'user', parts: [{ text: 'check watchlist' }] },
  })) events.push(e);
  return events;
}

function extractText(events: Event[]): string {
  return events.map(e => e.content?.parts?.map(p => p.text).join('') ?? '').join(' ');
}

function makeWatchlistEntry(id: string, symbol: string, entryPrice: number) {
  return {
    id,
    symbol,
    entryPrice,
    stopPrice: entryPrice * 0.97,
    targetPrice: entryPrice * 1.1,
    thesis: `Breakout play on ${symbol}`,
    goalId: 'goal-1',
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

describe('WatchlistMonitorAdkAgent', () => {
  let agent: WatchlistMonitorAdkAgent;
  let runner: InMemoryRunner;

  beforeEach(() => {
    agent = new WatchlistMonitorAdkAgent();
    runner = new InMemoryRunner({ agent, appName: 'finai-test' });

    mockDb.watchlistEntry.findMany.mockResolvedValue([]);
  });

  it('reports no entries when watchlist is empty', async () => {
    const text = extractText(await collectEvents(runner));
    expect(text).toContain('No watchlist entries with entry prices');
  });

  it('reports none triggered when price is far from entry', async () => {
    const entry = makeWatchlistEntry('wl-far-1', 'FAR1', 100);
    mockDb.watchlistEntry.findMany.mockResolvedValue([entry]);
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'FAR1', bid: 94, ask: 95, last: 95, volume: 500_000, timestamp: new Date(),
    });

    const text = extractText(await collectEvents(runner));
    expect(text).toContain('none triggered');
  });

  it('emits ENTRY_TRIGGER_HIT when price is within 0.5% of entry', async () => {
    const entry = makeWatchlistEntry('wl-hit-1', 'HIT1', 100);
    mockDb.watchlistEntry.findMany.mockResolvedValue([entry]);
    // Price at 100.3 -> within 0.5% tolerance (100 ± 0.5 = 99.5-100.5)
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'HIT1', bid: 100, ask: 100.5, last: 100.3, volume: 1_000_000, timestamp: new Date(),
    });

    const text = extractText(await collectEvents(runner));
    expect(text).toContain('HIT1');
    expect(text).toContain('TRIGGER HIT');

    const emitCalls = mockEventBus.instance.emit.mock.calls;
    const triggerCall = emitCalls.find((c: any[]) => c[0] === 'ENTRY_TRIGGER_HIT');
    expect(triggerCall).toBeDefined();
    expect(triggerCall![1]).toEqual(expect.objectContaining({
      symbol: 'HIT1',
      entryPrice: 100,
      currentPrice: 100.3,
      goalId: 'goal-1',
    }));
  });

  it('deduplicates triggers — no repeat event on second run', async () => {
    const entry = makeWatchlistEntry('wl-dedup-1', 'DEDUP1', 200);
    mockDb.watchlistEntry.findMany.mockResolvedValue([entry]);
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'DEDUP1', bid: 199.5, ask: 200.5, last: 200, volume: 1_000_000, timestamp: new Date(),
    });

    // First run triggers
    await collectEvents(runner);
    expect(mockEventBus.instance.emit).toHaveBeenCalledTimes(1);

    // Second run — same price, already triggered -> no new event
    mockEventBus.instance.emit.mockClear();
    await collectEvents(runner);
    expect(mockEventBus.instance.emit).not.toHaveBeenCalled();
  });

  it('clears trigger when price moves >1% away, allowing re-trigger', async () => {
    const entry = makeWatchlistEntry('wl-clear-1', 'CLR1', 100);
    mockDb.watchlistEntry.findMany.mockResolvedValue([entry]);

    // Run 1: trigger at price 100
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'CLR1', bid: 99.5, ask: 100.5, last: 100, volume: 1_000_000, timestamp: new Date(),
    });
    await collectEvents(runner);

    // Run 2: price moves far away (>1%) -> clears trigger
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'CLR1', bid: 97, ask: 98, last: 97.5, volume: 1_000_000, timestamp: new Date(),
    });
    await collectEvents(runner);

    // Run 3: price returns to entry -> should trigger again
    mockEventBus.instance.emit.mockClear();
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'CLR1', bid: 99.8, ask: 100.2, last: 100, volume: 1_000_000, timestamp: new Date(),
    });
    await collectEvents(runner);

    const triggerCall = mockEventBus.instance.emit.mock.calls.find(
      (c: any[]) => c[0] === 'ENTRY_TRIGGER_HIT',
    );
    expect(triggerCall).toBeDefined();
  });

  it('handles quote failure gracefully', async () => {
    const entry = makeWatchlistEntry('wl-fail-1', 'FAIL1', 100);
    mockDb.watchlistEntry.findMany.mockResolvedValue([entry]);
    mockBrokerAdapter.getQuote.mockRejectedValue(new Error('Connection timeout'));

    const text = extractText(await collectEvents(runner));
    expect(text).toContain('quote failed');
  });
});
