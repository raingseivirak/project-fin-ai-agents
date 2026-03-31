/**
 * Watchlist entry fixtures for tests.
 */

export interface WatchlistFixture {
  id: string;
  symbol: string;
  exchange: string;
  addedAt: Date;
  setupType: string;
  entryPrice: number | null;
  stopPrice: number | null;
  targetPrice: number | null;
  confidence: number;
  reason: string;
  sector: string | null;
}

const now = new Date('2026-03-27T14:00:00Z');

export const WATCHLIST_US: WatchlistFixture[] = [
  {
    id: 'w-aapl', symbol: 'AAPL', exchange: 'XNYS', addedAt: now,
    setupType: 'MOMENTUM', entryPrice: 178.0, stopPrice: 172.0, targetPrice: 190.0,
    confidence: 0.75, reason: 'Strong earnings momentum', sector: 'Technology',
  },
  {
    id: 'w-xom', symbol: 'XOM', exchange: 'XNYS', addedAt: now,
    setupType: 'BREAKOUT', entryPrice: 112.0, stopPrice: 108.0, targetPrice: 120.0,
    confidence: 0.7, reason: 'Breakout above 50-day MA', sector: 'Energy',
  },
  {
    id: 'w-msft', symbol: 'MSFT', exchange: 'XNAS', addedAt: now,
    setupType: 'PULLBACK', entryPrice: 415.0, stopPrice: 405.0, targetPrice: 435.0,
    confidence: 0.65, reason: 'Pullback to support zone', sector: 'Technology',
  },
];

export const WATCHLIST_SE: WatchlistFixture[] = [
  {
    id: 'w-eric', symbol: 'ERIC-B', exchange: 'XSTO', addedAt: now,
    setupType: 'MOMENTUM', entryPrice: 82.0, stopPrice: 79.0, targetPrice: 88.0,
    confidence: 0.6, reason: '5G capex cycle rebound', sector: 'Telecom',
  },
  {
    id: 'w-volv', symbol: 'VOLV-B', exchange: 'XSTO', addedAt: now,
    setupType: 'BREAKOUT', entryPrice: 265.0, stopPrice: 255.0, targetPrice: 280.0,
    confidence: 0.7, reason: 'Industrial demand recovery', sector: 'Industrials',
  },
];

export const WATCHLIST_ALL = [...WATCHLIST_US, ...WATCHLIST_SE];
