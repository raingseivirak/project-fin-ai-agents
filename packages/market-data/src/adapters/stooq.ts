// ─────────────────────────────────────────────────────────────────────────────
// StooqMarketDataAdapter — free historical data from stooq.com
//
// Supports: EOD bars (1d, 1w), delayed intraday (15m+)
// No API key required. Real-time quotes NOT supported.
// Rate limit: ~5 req/s; back off on 429.
// ─────────────────────────────────────────────────────────────────────────────

import type { OHLCV, Quote } from '@finai/shared-types';
import type { IMarketDataAdapter, Timeframe, MarketDataSubscription } from '../adapter.js';

const BASE_URL = 'https://stooq.com/q/d/l/';

const STOOQ_TIMEFRAMES: Partial<Record<Timeframe, string>> = {
  '5m':  '5',  '15m': '15', '30m': '30',
  '1h':  '60', '4h':  '240', '1d': 'd',
};

function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

function parseCsv(csv: string, symbol: string): OHLCV[] {
  const lines  = csv.trim().split('\n');
  if (lines.length < 2) return [];

  const headerLine = lines[0];
  if (!headerLine) return [];
  const header = headerLine.toLowerCase().split(',');
  const iDate  = header.indexOf('date');
  const iTime  = header.indexOf('time');
  const iOpen  = header.indexOf('open');
  const iHigh  = header.indexOf('high');
  const iLow   = header.indexOf('low');
  const iClose = header.indexOf('close');
  const iVol   = header.indexOf('volume');
  if (iDate < 0 || iOpen < 0) return [];

  const bars: OHLCV[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const cols = line.split(',');
    if (cols.length < 5) continue;
    const dateStr = cols[iDate] ?? '';
    const timeStr = (iTime >= 0 && iTime < cols.length ? cols[iTime] : undefined) ?? '000000';
    if (!dateStr) continue;
    const tsStr   = `${dateStr.slice(0,4)}-${dateStr.slice(4,6)}-${dateStr.slice(6,8)}T${timeStr.slice(0,2)}:${timeStr.slice(2,4)}:${timeStr.slice(4,6)}Z`;

    bars.push({
      symbol,
      timestamp: new Date(tsStr),
      open:      parseFloat(cols[iOpen] ?? '0'),
      high:      iHigh >= 0 ? parseFloat(cols[iHigh] ?? '0') : 0,
      low:       iLow  >= 0 ? parseFloat(cols[iLow]  ?? '0') : 0,
      close:     parseFloat(cols[iClose] ?? '0'),
      volume:    iVol >= 0 ? parseInt(cols[iVol] ?? '0', 10) : 0,
    });
  }
  return bars;
}

export class StooqMarketDataAdapter implements IMarketDataAdapter {
  readonly name = 'stooq';

  async getBars(
    symbol:    string,
    timeframe: Timeframe,
    from:      Date,
    to:        Date   = new Date(),
    limit      = 1000
  ): Promise<OHLCV[]> {
    const tf = STOOQ_TIMEFRAMES[timeframe];
    if (!tf) throw new Error(`Stooq: unsupported timeframe ${timeframe}`);

    const params = new URLSearchParams({
      s:  symbol.toLowerCase(),
      i:  tf,
      d1: formatDate(from),
      d2: formatDate(to),
    });

    const url  = `${BASE_URL}?${params}`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`Stooq ${resp.status}: ${url}`);
    const csv  = await resp.text();
    if (csv.includes('No data') || csv.includes('Exceeded')) {
      return [];
    }

    const bars = parseCsv(csv, symbol);
    return bars.slice(-limit);
  }

  async getQuote(symbol: string): Promise<Quote> {
    // Stooq doesn't offer real-time; return last bar close as a delayed quote
    const now  = new Date();
    const from = new Date(now.getTime() - 86_400_000 * 5); // last 5 days
    const bars = await this.getBars(symbol, '1d', from, now, 1);
    if (!bars.length) throw new Error(`Stooq: no data for ${symbol}`);
    const lastBar = bars[bars.length - 1];
    if (!lastBar) throw new Error(`Stooq: empty bar for ${symbol}`);
    const last = lastBar.close;
    return {
      symbol,
      bid:       last,
      ask:       last,
      last,
      volume:    lastBar.volume,
      timestamp: lastBar.timestamp,
    };
  }

  async getQuotes(symbols: string[]): Promise<Map<string, Quote>> {
    const map = new Map<string, Quote>();
    // Sequential to respect rate limit
    for (const s of symbols) {
      try {
        map.set(s, await this.getQuote(s));
      } catch {}
    }
    return map;
  }

  // Stooq has no streaming — return a polling simulation
  async subscribeQuote(
    symbol:  string,
    onQuote: (q: Quote) => void
  ): Promise<MarketDataSubscription> {
    const timer = setInterval(async () => {
      try {
        const q = await this.getQuote(symbol);
        onQuote(q);
      } catch {}
    }, 60_000); // poll every 60s (delayed data)

    return { unsubscribe: () => clearInterval(timer) };
  }

  async healthCheck(): Promise<boolean> {
    try {
      const from = new Date(Date.now() - 7 * 86_400_000);
      const bars = await this.getBars('spy', '1d', from, new Date(), 1);
      return bars.length > 0;
    } catch {
      return false;
    }
  }
}
