// ─────────────────────────────────────────────────────────────────────────────
// PolygonMarketDataAdapter — Polygon.io REST + WebSocket
//
// Requires POLYGON_API_KEY in env.
// Supports: historical bars, real-time quotes (WS), news.
// Free tier: EOD + delayed 15m. Paid tier: real-time.
// ─────────────────────────────────────────────────────────────────────────────

import type { OHLCV, Quote, NewsItem } from '@finai/shared-types';
import type { IMarketDataAdapter, Timeframe, MarketDataSubscription } from '../adapter.js';

const BASE  = 'https://api.polygon.io';
const WS    = 'wss://socket.polygon.io/stocks';

const POLYGON_TF: Partial<Record<Timeframe, [number, string]>> = {
  '1m':  [1,  'minute'], '5m':  [5,  'minute'], '15m': [15, 'minute'],
  '30m': [30, 'minute'], '1h':  [1,  'hour'],   '4h':  [4,  'hour'],
  '1d':  [1,  'day'],    '1w':  [1,  'week'],
};

export class PolygonMarketDataAdapter implements IMarketDataAdapter {
  readonly name = 'polygon';
  private apiKey: string;
  private ws: WebSocket | null = null;
  private wsReady = false;
  private wsQueue: string[] = [];
  private wsSubs  = new Map<string, Set<(q: Quote) => void>>();

  constructor(apiKey?: string) {
    this.apiKey = apiKey ?? process.env['POLYGON_API_KEY'] ?? '';
    if (!this.apiKey) throw new Error('PolygonMarketDataAdapter: POLYGON_API_KEY not set');
  }

  // ── Historical ─────────────────────────────────────────────────────────────

  async getBars(
    symbol:    string,
    timeframe: Timeframe,
    from:      Date,
    to:        Date   = new Date(),
    limit      = 5000
  ): Promise<OHLCV[]> {
    const tf = POLYGON_TF[timeframe];
    if (!tf) throw new Error(`Polygon: unsupported timeframe ${timeframe}`);
    const [mult, span] = tf;

    const url = `${BASE}/v2/aggs/ticker/${symbol.toUpperCase()}/range/${mult}/${span}/${from.toISOString().slice(0,10)}/${to.toISOString().slice(0,10)}?adjusted=true&sort=asc&limit=${limit}&apiKey=${this.apiKey}`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`Polygon ${resp.status}`);
    const data: any = await resp.json();

    if (data.status === 'ERROR') throw new Error(`Polygon: ${data.error}`);
    if (!data.results) return [];

    return data.results.map((r: any): OHLCV => ({
      symbol,
      timestamp: new Date(r.t),
      open:      r.o,
      high:      r.h,
      low:       r.l,
      close:     r.c,
      volume:    Math.floor(r.v ?? 0),
    }));
  }

  // ── Quotes ─────────────────────────────────────────────────────────────────

  async getQuote(symbol: string): Promise<Quote> {
    const url  = `${BASE}/v2/last/nbbo/${symbol.toUpperCase()}?apiKey=${this.apiKey}`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`Polygon quote ${resp.status}`);
    const data: any = await resp.json();
    const r = data.results;
    return {
      symbol,
      bid:       r.P ?? 0,
      ask:       r.p ?? 0,
      last:      (r.P + r.p) / 2,
      volume:    0,
      timestamp: new Date(r.t / 1_000_000),
    };
  }

  async getQuotes(symbols: string[]): Promise<Map<string, Quote>> {
    const map = new Map<string, Quote>();
    await Promise.all(symbols.map(async s => {
      try { map.set(s, await this.getQuote(s)); } catch {}
    }));
    return map;
  }

  // ── Real-time WebSocket ────────────────────────────────────────────────────

  async subscribeQuote(
    symbol:  string,
    onQuote: (q: Quote) => void
  ): Promise<MarketDataSubscription> {
    if (!this.wsSubs.has(symbol)) this.wsSubs.set(symbol, new Set());
    this.wsSubs.get(symbol)!.add(onQuote);
    await this._ensureWs();
    this._wsSend(JSON.stringify({ action: 'subscribe', params: `Q.${symbol}` }));

    return {
      unsubscribe: () => {
        this.wsSubs.get(symbol)?.delete(onQuote);
        if (!this.wsSubs.get(symbol)?.size) {
          this._wsSend(JSON.stringify({ action: 'unsubscribe', params: `Q.${symbol}` }));
          this.wsSubs.delete(symbol);
        }
      }
    };
  }

  // ── News ───────────────────────────────────────────────────────────────────

  async getNews(symbol: string, limit = 10): Promise<NewsItem[]> {
    const url  = `${BASE}/v2/reference/news?ticker=${symbol}&limit=${limit}&apiKey=${this.apiKey}`;
    const resp = await fetch(url);
    if (!resp.ok) return [];
    const data: any = await resp.json();
    return (data.results ?? []).map((r: any): NewsItem => {
      const insightSentiment = r.insights?.find((i: any) => i.ticker === symbol)?.sentiment as string | undefined;
      const sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' =
        insightSentiment === 'positive' ? 'POSITIVE' :
        insightSentiment === 'negative' ? 'NEGATIVE' : 'NEUTRAL';
      return {
        id:          r.id,
        headline:    r.title,
        summary:     r.description ?? r.title,
        source:      r.publisher?.name ?? 'Polygon',
        symbols:     [symbol],
        sentiment,
        score:       sentiment === 'POSITIVE' ? 0.6 : sentiment === 'NEGATIVE' ? -0.6 : 0,
        url:         r.article_url,
        publishedAt: new Date(r.published_utc),
      };
    });
  }

  async healthCheck(): Promise<boolean> {
    try {
      const url  = `${BASE}/v1/marketstatus/now?apiKey=${this.apiKey}`;
      const resp = await fetch(url);
      return resp.ok;
    } catch {
      return false;
    }
  }

  // ── Internal WS helpers ────────────────────────────────────────────────────

  private async _ensureWs(): Promise<void> {
    if (this.ws && this.wsReady) return;
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(WS);
      this.ws  = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({ action: 'auth', params: this.apiKey }));
      };

      ws.onmessage = (ev) => {
        const msgs: any[] = JSON.parse(ev.data as string);
        for (const msg of msgs) {
          if (msg.ev === 'status' && msg.status === 'auth_success') {
            this.wsReady = true;
            this.wsQueue.forEach(m => ws.send(m));
            this.wsQueue = [];
            resolve();
          }
          if (msg.ev === 'Q') {
            const q: Quote = {
              symbol:    msg.sym,
              bid:       msg.bp ?? 0,
              ask:       msg.ap ?? 0,
              last:      msg.bp ? (msg.bp + msg.ap) / 2 : 0,
              volume:    0,
              timestamp: new Date(msg.t),
            };
            this.wsSubs.get(msg.sym)?.forEach(cb => cb(q));
          }
        }
      };

      ws.onerror = () => reject(new Error('Polygon WebSocket error'));
      ws.onclose = () => { this.wsReady = false; this.ws = null; };
    });
  }

  private _wsSend(msg: string): void {
    if (this.wsReady && this.ws) {
      this.ws.send(msg);
    } else {
      this.wsQueue.push(msg);
    }
  }
}
