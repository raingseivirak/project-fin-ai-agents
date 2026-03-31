// ─────────────────────────────────────────────────────────────────────────────
// MockMarketDataAdapter — deterministic in-memory market data for dev/testing
//
// Generates realistic OHLCV bars via a seeded random walk.
// Real-time quotes update every second with small random ticks.
// ─────────────────────────────────────────────────────────────────────────────

import type { OHLCV, Quote, OrderBook, NewsItem } from '@finai/shared-types';
import type { IMarketDataAdapter, Timeframe, MarketDataSubscription } from '../adapter.js';

// Deterministic seed prices for common symbols
const BASE_PRICES: Record<string, number> = {
  'AAPL':  185.00, 'MSFT':  415.00, 'TSLA':  220.00, 'NVDA':  880.00,
  'META':  530.00, 'AMZN':  190.00, 'GOOGL': 175.00, 'NFLX':  650.00,
  'SPY':   510.00, 'QQQ':   440.00, 'IWM':   205.00, 'VIX':    16.50,
  'VOLV-B': 25.00, 'ERIC-B': 8.50,  'SAVE':  12.00,  'EVO':  115.00,
};

function seed(symbol: string): number {
  let h = 0;
  for (const c of symbol) h = (Math.imul(31, h) + c.charCodeAt(0)) | 0;
  return Math.abs(h);
}

function pseudoRandom(s: number): number {
  s = ((s >> 16) ^ s) * 0x45d9f3b;
  s = ((s >> 16) ^ s) * 0x45d9f3b;
  s = (s >> 16) ^ s;
  return (s >>> 0) / 0xffffffff;
}

function basePrice(symbol: string): number {
  return BASE_PRICES[symbol.toUpperCase()] ?? (50 + seed(symbol) % 200);
}

/** Timeframe in milliseconds */
const TIMEFRAME_MS: Record<Timeframe, number> = {
  '1m':  60_000,       '5m':  300_000,      '15m': 900_000,
  '30m': 1_800_000,    '1h':  3_600_000,    '4h':  14_400_000,
  '1d':  86_400_000,   '1w':  604_800_000,
};

export class MockMarketDataAdapter implements IMarketDataAdapter {
  readonly name = 'mock';

  private liveSubscribers = new Map<string, Set<(q: Quote) => void>>();
  private liveTimers      = new Map<string, NodeJS.Timeout>();

  // ── Historical bars ────────────────────────────────────────────────────────

  async getBars(
    symbol:    string,
    timeframe: Timeframe,
    from:      Date,
    to:        Date   = new Date(),
    limit:     number = 500
  ): Promise<OHLCV[]> {
    const tfMs = TIMEFRAME_MS[timeframe];
    const bars: OHLCV[] = [];
    let   price = basePrice(symbol);
    let   t     = from.getTime();
    const end   = to.getTime();
    let   i     = 0;

    while (t < end && i < limit) {
      const r1 = pseudoRandom(seed(symbol) + i * 7 + 1);
      const r2 = pseudoRandom(seed(symbol) + i * 7 + 2);
      const r3 = pseudoRandom(seed(symbol) + i * 7 + 3);

      const pct   = (r1 - 0.5) * 0.02;       // ±1% per bar
      const open  = price;
      const close = parseFloat((price * (1 + pct)).toFixed(4));
      const high  = parseFloat((Math.max(open, close) * (1 + r2 * 0.005)).toFixed(4));
      const low   = parseFloat((Math.min(open, close) * (1 - r3 * 0.005)).toFixed(4));
      const vol   = Math.floor(100_000 + r1 * 2_000_000);

      bars.push({ symbol, timestamp: new Date(t), open, high, low, close, volume: vol });
      price = close;
      t    += tfMs;
      i++;
    }
    return bars;
  }

  // ── Quotes ─────────────────────────────────────────────────────────────────

  async getQuote(symbol: string): Promise<Quote> {
    return this._buildQuote(symbol);
  }

  async getQuotes(symbols: string[]): Promise<Map<string, Quote>> {
    const map = new Map<string, Quote>();
    for (const s of symbols) map.set(s, this._buildQuote(s));
    return map;
  }

  async getOrderBook(symbol: string, depth = 5): Promise<OrderBook> {
    const mid    = basePrice(symbol);
    const spread = mid * 0.0002;
    const bids   = Array.from({ length: depth }, (_, i) => ({
      price:    parseFloat((mid - spread * (i + 1)).toFixed(4)),
      quantity: Math.floor(100 + i * 50),
    }));
    const asks   = Array.from({ length: depth }, (_, i) => ({
      price:    parseFloat((mid + spread * (i + 1)).toFixed(4)),
      quantity: Math.floor(100 + i * 50),
    }));
    return { symbol, bids, asks, timestamp: new Date() };
  }

  // ── Real-time ──────────────────────────────────────────────────────────────

  async subscribeQuote(
    symbol:  string,
    onQuote: (q: Quote) => void
  ): Promise<MarketDataSubscription> {
    if (!this.liveSubscribers.has(symbol)) {
      this.liveSubscribers.set(symbol, new Set());
    }
    this.liveSubscribers.get(symbol)!.add(onQuote);

    // Start ticker if not running
    if (!this.liveTimers.has(symbol)) {
      const timer = setInterval(() => {
        const quote = this._buildQuote(symbol);
        this.liveSubscribers.get(symbol)?.forEach(cb => cb(quote));
      }, 1_000);
      this.liveTimers.set(symbol, timer);
    }

    return {
      unsubscribe: () => {
        this.liveSubscribers.get(symbol)?.delete(onQuote);
        if (!this.liveSubscribers.get(symbol)?.size) {
          clearInterval(this.liveTimers.get(symbol));
          this.liveTimers.delete(symbol);
          this.liveSubscribers.delete(symbol);
        }
      }
    };
  }

  async getNews(symbol: string, limit = 5): Promise<NewsItem[]> {
    const headlines = [
      `${symbol} reports better-than-expected quarterly results`,
      `Analysts upgrade ${symbol} price target`,
      `${symbol} announces strategic partnership`,
      `Market selloff drags ${symbol} lower`,
      `${symbol} management comments on macro uncertainty`,
    ];
    return headlines.slice(0, limit).map((title, i): NewsItem => ({
      id:          `mock-${symbol}-${i}`,
      headline:    title,
      summary:     title,
      source:      'MockFeed',
      symbols:     [symbol],
      sentiment:   i % 2 === 0 ? 'POSITIVE' : 'NEGATIVE',
      score:       i % 2 === 0 ? 0.5 : -0.3,
      url:         `https://example.com/news/${symbol.toLowerCase()}-${i}`,
      publishedAt: new Date(Date.now() - i * 3_600_000),
    }));
  }

  async healthCheck(): Promise<boolean> {
    return true;
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  private _buildQuote(symbol: string): Quote {
    const base  = basePrice(symbol);
    const noise = (pseudoRandom(seed(symbol) + Date.now() % 10_000) - 0.5) * 0.004;
    const last  = parseFloat((base * (1 + noise)).toFixed(4));
    const spread = last * 0.0001;
    return {
      symbol,
      bid:       parseFloat((last - spread).toFixed(4)),
      ask:       parseFloat((last + spread).toFixed(4)),
      last,
      volume:    Math.floor(1_000_000 + pseudoRandom(seed(symbol) + 1) * 5_000_000),
      timestamp: new Date(),
    };
  }
}
