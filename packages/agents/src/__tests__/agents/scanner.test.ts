/**
 * Scanner agent integration tests.
 *
 * Tests the ScannerAdkAgent via InMemoryRunner with mocked market data and DB.
 * These tests validate real-world scenarios that previously caused bugs:
 * - Market-awareness: only scan open exchanges
 * - Deduplication: no duplicate watchlist entries
 * - Fallback: graceful handling when discovery screen is unavailable
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { InMemoryRunner, createEvent } from '@google/adk';
import type { Event } from '@google/adk';
import { ScannerAdkAgent } from '../../adk/agents/market-context/scanner.js';
import { mockDb, mockMarketData, mockEventBus } from '../helpers/setup.js';
import { DISCOVERY_SCREEN_US, DISCOVERY_SCREEN_SE } from '../fixtures/discovery-screen.js';
import type { OHLCV } from '@finai/shared-types';

// ── Helpers ─────────────────────────────────────────────────────────────────

function makeIntraday(symbol: string, count: number, basePrice = 100): OHLCV[] {
  const bars: OHLCV[] = [];
  for (let i = 0; i < count; i++) {
    const noise = (Math.random() - 0.5) * 2;
    bars.push({
      symbol,
      timestamp: new Date(Date.now() - (count - i) * 5 * 60_000),
      open:   basePrice + noise,
      high:   basePrice + noise + 2,
      low:    basePrice + noise - 2,
      close:  basePrice + noise + 1,
      volume: 100_000 + Math.floor(Math.random() * 50_000),
    });
  }
  return bars;
}

function makeDaily(symbol: string, count: number, basePrice = 100): OHLCV[] {
  const bars: OHLCV[] = [];
  for (let i = 0; i < count; i++) {
    const drift = (i - count / 2) * 0.5;
    bars.push({
      symbol,
      timestamp: new Date(Date.now() - (count - i) * 24 * 60 * 60_000),
      open:   basePrice + drift,
      high:   basePrice + drift + 3,
      low:    basePrice + drift - 3,
      close:  basePrice + drift + 1,
      volume: 500_000 + Math.floor(Math.random() * 200_000),
    });
  }
  return bars;
}

async function collectEvents(runner: InMemoryRunner, _agent: ScannerAdkAgent): Promise<Event[]> {
  const events: Event[] = [];
  const gen = runner.runEphemeral({
    userId:     'test-user',
    newMessage: { role: 'user', parts: [{ text: 'run scanner' }] },
    stateDelta: {
      marketPhase: 'MARKET_OPEN',
      exchangePhases: { XNYS: 'MARKET_OPEN', XSTO: 'CLOSED' },
      cycleTimestamp: new Date().toISOString(),
    },
  });
  for await (const event of gen) {
    events.push(event);
  }
  return events;
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('ScannerAdkAgent', () => {
  let scanner: ScannerAdkAgent;
  let runner: InMemoryRunner;

  beforeEach(() => {
    // Create a fresh scanner with reset lastScanAt
    scanner = new ScannerAdkAgent();
    runner = new InMemoryRunner({
      agent: scanner,
      appName: 'finai-test',
    });

    // Default: no gameplan, empty watchlist, no existing symbols
    mockDb.dailyGameplan.findUnique.mockResolvedValue(null);
    mockDb.watchlistEntry.findMany.mockResolvedValue([]);
    mockDb.watchlistEntry.findFirst.mockResolvedValue(null);
    mockDb.watchlistEntry.count.mockResolvedValue(0);
    mockDb.symbolRegistry.findMany.mockResolvedValue([]);

    // Default bars: return enough data for technical analysis
    mockMarketData.instance.getBars.mockImplementation(
      (symbol: string, tf: string) => {
        if (tf === '5m') return Promise.resolve(makeIntraday(symbol, 20));
        return Promise.resolve(makeDaily(symbol, 15));
      },
    );

    // Default news: no news
    mockMarketData.instance.getNews.mockResolvedValue([]);
  });

  describe('market awareness', () => {
    it('only scans US when ACTIVE_EXCHANGES=XNYS and XNYS is open', async () => {
      // Simulate: Wednesday 15:00 UTC (NYSE regular hours)
      const nysOpen = new Date('2026-03-25T15:00:00Z');
      vi.setSystemTime(nysOpen);
      process.env['ACTIVE_EXCHANGES'] = 'XNYS';

      mockMarketData.instance.getDiscoveryScreen.mockResolvedValue(DISCOVERY_SCREEN_US);

      const events = await collectEvents(runner, scanner);
      const text = events.map(e => e.content?.parts?.map(p => p.text).join('')).join(' ');

      // Should have scanned something (not skipped)
      expect(text).not.toContain('all configured markets are closed');
      expect(text).toContain('instruments screened');

      // Discovery screen should have been called with US
      expect(mockMarketData.instance.getDiscoveryScreen).toHaveBeenCalledWith(
        expect.objectContaining({ countryCode: 'US' }),
      );

      vi.useRealTimers();
    });

    it('skips scan when all configured markets are closed', async () => {
      // Saturday — all markets closed
      const saturday = new Date('2026-03-28T15:00:00Z');
      vi.setSystemTime(saturday);
      process.env['ACTIVE_EXCHANGES'] = 'XSTO,XNYS';

      const events = await collectEvents(runner, scanner);
      const text = events.map(e => e.content?.parts?.map(p => p.text).join('')).join(' ');

      expect(text).toContain('all configured markets are closed');
      // Discovery screen should NOT have been called
      expect(mockMarketData.instance.getDiscoveryScreen).not.toHaveBeenCalled();

      vi.useRealTimers();
    });

    it('scans both US and SE when both are open', async () => {
      // Wednesday 14:00 UTC — both NYSE (10:00 ET) and XSTO (15:00 CET) are open
      const bothOpen = new Date('2026-03-25T14:00:00Z');
      vi.setSystemTime(bothOpen);
      process.env['ACTIVE_EXCHANGES'] = 'XSTO,XNYS';

      mockMarketData.instance.getDiscoveryScreen.mockImplementation(async (opts) => {
        if (opts?.countryCode === 'US') return DISCOVERY_SCREEN_US;
        if (opts?.countryCode === 'SE') return DISCOVERY_SCREEN_SE;
        return [];
      });

      const events = await collectEvents(runner, scanner);
      const text = events.map(e => e.content?.parts?.map(p => p.text).join('')).join(' ');

      expect(text).toContain('instruments screened');
      // Both countries should have been queried
      expect(mockMarketData.instance.getDiscoveryScreen).toHaveBeenCalledWith(
        expect.objectContaining({ countryCode: 'US' }),
      );
      expect(mockMarketData.instance.getDiscoveryScreen).toHaveBeenCalledWith(
        expect.objectContaining({ countryCode: 'SE' }),
      );

      vi.useRealTimers();
    });
  });

  describe('scan interval throttling', () => {
    it('skips scan if called again within 5 minutes', async () => {
      const now = new Date('2026-03-25T15:00:00Z');
      vi.setSystemTime(now);
      process.env['ACTIVE_EXCHANGES'] = 'XNYS';
      mockMarketData.instance.getDiscoveryScreen.mockResolvedValue(DISCOVERY_SCREEN_US);

      // First scan should run
      const events1 = await collectEvents(runner, scanner);
      const text1 = events1.map(e => e.content?.parts?.map(p => p.text).join('')).join(' ');
      expect(text1).toContain('instruments screened');

      // Second scan immediately after should be skipped
      const events2 = await collectEvents(runner, scanner);
      const text2 = events2.map(e => e.content?.parts?.map(p => p.text).join('')).join(' ');
      expect(text2).toContain('skipped');

      vi.useRealTimers();
    });
  });

  describe('discovery screen fallback', () => {
    it('falls back to watchlist scan when discovery screen returns empty', async () => {
      const now = new Date('2026-03-25T15:00:00Z');
      vi.setSystemTime(now);
      process.env['ACTIVE_EXCHANGES'] = 'XNYS';

      mockMarketData.instance.getDiscoveryScreen.mockResolvedValue([]);
      mockDb.watchlistEntry.findMany.mockResolvedValue([
        { symbol: 'AAPL', active: true },
        { symbol: 'MSFT', active: true },
      ]);

      const events = await collectEvents(runner, scanner);
      const text = events.map(e => e.content?.parts?.map(p => p.text).join('')).join(' ');

      expect(text).toContain('falling back to watchlist scan');

      vi.useRealTimers();
    });
  });

  describe('watchlist upsert', () => {
    it('creates new watchlist entries for qualifying candidates', async () => {
      const now = new Date('2026-03-25T15:00:00Z');
      vi.setSystemTime(now);
      process.env['ACTIVE_EXCHANGES'] = 'XNYS';

      mockMarketData.instance.getDiscoveryScreen.mockResolvedValue(DISCOVERY_SCREEN_US);

      await collectEvents(runner, scanner);

      // Should have tried to upsert symbol_registry entries
      expect(mockDb.symbolRegistry.upsert).toHaveBeenCalled();

      vi.useRealTimers();
    });

    it('does not create duplicate watchlist entries', async () => {
      const now = new Date('2026-03-25T15:00:00Z');
      vi.setSystemTime(now);
      process.env['ACTIVE_EXCHANGES'] = 'XNYS';

      mockMarketData.instance.getDiscoveryScreen.mockResolvedValue(DISCOVERY_SCREEN_US);

      // Simulate existing watchlist entry for AAPL
      mockDb.watchlistEntry.findFirst.mockImplementation(async (args: any) => {
        if (args?.where?.symbol === 'AAPL') {
          return { id: 'existing-aapl', symbol: 'AAPL', active: true };
        }
        return null;
      });

      await collectEvents(runner, scanner);

      // AAPL should be updated, not created
      const updateCalls = mockDb.watchlistEntry.update.mock.calls;
      const aaplUpdate = updateCalls.find(
        (call: any[]) => call[0]?.where?.id === 'existing-aapl',
      );
      expect(aaplUpdate).toBeDefined();

      vi.useRealTimers();
    });
  });
});
