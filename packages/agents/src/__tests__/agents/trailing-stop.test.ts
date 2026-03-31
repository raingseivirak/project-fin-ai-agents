/**
 * Trailing stop agent integration tests.
 *
 * Tests the TrailingStopAdkAgent via InMemoryRunner with mocked DB and broker.
 * Validates HWM ratcheting, stop level updates persisted to DB,
 * and TRAILING_STOP_HIT emission when price drops below trailing stop.
 *
 * Uses unique symbols per test to avoid module-level `tracked` Map collisions.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { TrailingStopAdkAgent } from '../../adk/agents/monitoring/trailing-stop.js';
import { mockDb, mockBrokerAdapter, mockEventBus } from '../helpers/setup.js';
import { GOAL_WITH_TRAILING_STOP } from '../fixtures/trading.js';

// ── Helpers ─────────────────────────────────────────────────────────────────

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  const gen = runner.runEphemeral({
    userId:     'test-user',
    newMessage: { role: 'user', parts: [{ text: 'check stops' }] },
  });
  for await (const event of gen) events.push(event);
  return events;
}

function extractText(events: Event[]): string {
  return events.map(e => e.content?.parts?.map(p => p.text).join('') ?? '').join(' ');
}

function makeTrade(id: string, symbol: string, entryPrice: number, goalId = 'goal-trailing') {
  return {
    id,
    symbol,
    goalId,
    status: 'OPEN' as const,
    side: 'BUY' as const,
    quantity: 10,
    avgEntryPrice: entryPrice,
    stopPrice: null,
    targetPrice: null,
    trailingStopPct: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('TrailingStopAdkAgent', () => {
  let agent: TrailingStopAdkAgent;
  let runner: InMemoryRunner;

  beforeEach(() => {
    agent = new TrailingStopAdkAgent();
    runner = new InMemoryRunner({ agent, appName: 'finai-test' });

    mockDb.trade.findMany.mockResolvedValue([]);
    mockDb.tradingGoal.findUnique.mockResolvedValue(GOAL_WITH_TRAILING_STOP);
    mockDb.trade.update.mockResolvedValue({});
  });

  it('reports no trailing stops when no open trades', async () => {
    const events = await collectEvents(runner);
    const text = extractText(events);
    expect(text).toContain('No trailing stops to monitor');
  });

  it('skips trades without trailingStopPct in goal riskParams', async () => {
    mockDb.trade.findMany.mockResolvedValue([makeTrade('trade-skip-1', 'SKIP1', 100)]);
    mockDb.tradingGoal.findUnique.mockResolvedValue({
      ...GOAL_WITH_TRAILING_STOP,
      riskParams: { maxPositionSizePct: 10 }, // no trailingStopPct
    });

    const events = await collectEvents(runner);
    const text = extractText(events);
    expect(text).toContain('No trailing stops to monitor');
  });

  it('updates stop price when HWM rises', async () => {
    const trade = makeTrade('trade-hwm-1', 'HWM1', 100);
    mockDb.trade.findMany.mockResolvedValue([trade]);

    // Price at 110 -> HWM = 110, new stop = 110 * (1 - 3/100) = 106.7
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'HWM1', bid: 109.5, ask: 110.5, last: 110, volume: 1_000_000, timestamp: new Date(),
    });

    await collectEvents(runner);

    // DB should be updated with new higher stop
    expect(mockDb.trade.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'trade-hwm-1' },
        data: expect.objectContaining({
          stopPrice: expect.any(Number),
        }),
      }),
    );

    const updateCall = mockDb.trade.update.mock.calls[0] as any[];
    const newStop = updateCall[0].data.stopPrice;
    // 110 * 0.97 = 106.7
    expect(newStop).toBeCloseTo(106.7, 1);
  });

  it('emits TRAILING_STOP_HIT when price drops below trailing stop', async () => {
    const trade = makeTrade('trade-ts-hit-1', 'TSHIT1', 100);
    mockDb.trade.findMany.mockResolvedValue([trade]);

    // First run: price at 110 -> HWM = 110, stop = 106.7
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'TSHIT1', bid: 109.5, ask: 110.5, last: 110, volume: 1_000_000, timestamp: new Date(),
    });
    await collectEvents(runner);

    // Second run: price drops to 105 -> below 106.7
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'TSHIT1', bid: 104.5, ask: 105.5, last: 105, volume: 2_000_000, timestamp: new Date(),
    });
    const events2 = await collectEvents(runner);
    const text2 = extractText(events2);

    expect(text2).toContain('TRAILING STOP HIT');

    const emitCalls = mockEventBus.instance.emit.mock.calls;
    const hitCall = emitCalls.find((c: any[]) => c[0] === 'TRAILING_STOP_HIT');
    expect(hitCall).toBeDefined();
    expect(hitCall![1]).toEqual(expect.objectContaining({
      symbol: 'TSHIT1',
      currentPrice: 105,
    }));
  });

  it('stop only ratchets up, never down', async () => {
    const trade = makeTrade('trade-ratchet-1', 'RATCH1', 100);
    mockDb.trade.findMany.mockResolvedValue([trade]);

    // Run 1: price at 110 -> stop = 106.7
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'RATCH1', bid: 109.5, ask: 110.5, last: 110, volume: 1_000_000, timestamp: new Date(),
    });
    await collectEvents(runner);

    const firstUpdateCall = mockDb.trade.update.mock.calls[0] as any[];
    const firstStop = firstUpdateCall[0].data.stopPrice;

    // Run 2: price drops to 108 (above stop) -> stop should NOT change
    mockDb.trade.update.mockClear();
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'RATCH1', bid: 107.5, ask: 108.5, last: 108, volume: 1_000_000, timestamp: new Date(),
    });
    await collectEvents(runner);

    // trade.update should NOT have been called (stop didn't ratchet up)
    expect(mockDb.trade.update).not.toHaveBeenCalled();

    // Run 3: price rises to 115 -> new stop = 115 * 0.97 = 111.55 (higher than 106.7)
    mockBrokerAdapter.getQuote.mockResolvedValue({
      symbol: 'RATCH1', bid: 114.5, ask: 115.5, last: 115, volume: 1_000_000, timestamp: new Date(),
    });
    await collectEvents(runner);

    expect(mockDb.trade.update).toHaveBeenCalled();
    const thirdUpdateCall = mockDb.trade.update.mock.calls[0] as any[];
    const thirdStop = thirdUpdateCall[0].data.stopPrice;
    expect(thirdStop).toBeGreaterThan(firstStop);
    expect(thirdStop).toBeCloseTo(111.55, 1);
  });
});
