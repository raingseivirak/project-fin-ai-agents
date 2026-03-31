/**
 * Mock MarketDataRouter for agent tests.
 *
 * Returns deterministic data from fixtures. Override individual methods
 * per test with vi.fn().mockResolvedValue().
 */

import { vi } from 'vitest';
import type { Quote, OHLCV, NewsItem, OrderBook } from '@finai/shared-types';

const defaultQuote = (symbol: string): Quote => ({
  symbol,
  bid:       100.0,
  ask:       100.5,
  last:      100.25,
  volume:    1_000_000,
  timestamp: new Date('2026-03-27T14:30:00Z'),
});

export function createMockMarketData() {
  const instance = {
    name: 'mock-test',

    getQuote: vi.fn().mockImplementation((symbol: string) =>
      Promise.resolve(defaultQuote(symbol)),
    ),

    getQuotes: vi.fn().mockImplementation((symbols: string[]) => {
      const map = new Map<string, Quote>();
      for (const s of symbols) map.set(s, defaultQuote(s));
      return Promise.resolve(map);
    }),

    getBars: vi.fn().mockResolvedValue([] as OHLCV[]),

    getNews: vi.fn().mockResolvedValue([] as NewsItem[]),

    getOrderBook: vi.fn().mockImplementation((symbol: string) =>
      Promise.resolve({ symbol, bids: [], asks: [], timestamp: new Date() } as OrderBook),
    ),

    getDiscoveryScreen: vi.fn().mockResolvedValue([]),

    getCompanyEvents: vi.fn().mockResolvedValue([]),

    getCompanyOverview: vi.fn().mockImplementation((symbol: string) =>
      Promise.resolve({ symbol, companyName: symbol }),
    ),

    getFinancialFacts: vi.fn().mockResolvedValue([]),

    getRecentTrades: vi.fn().mockResolvedValue([]),

    healthCheck: vi.fn().mockResolvedValue(true),

    subscribeQuote: vi.fn().mockResolvedValue({ unsubscribe: vi.fn() }),

    seedOrderbookCache: vi.fn(),
    setAdapter: vi.fn(),
  };

  return {
    getInstance: vi.fn().mockReturnValue(instance),
    instance,
  };
}

export type MockMarketData = ReturnType<typeof createMockMarketData>;
