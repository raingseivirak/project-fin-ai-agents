// ─────────────────────────────────────────────────────────────────────────────
// AvanzaMarketDataAdapter — direct HTTP calls to Avanza's internal API
//
// Auth: AVANZA_USERNAME + AVANZA_PASSWORD + AVANZA_TOTP_SECRET (full login)
//   OR: AVANZA_AUTHENTICATION_SESSION (existing session cookie)
//
// Uses native fetch() (Node 20+). No wrapper library needed.
// ─────────────────────────────────────────────────────────────────────────────

import type { OHLCV, Quote, OrderBook, OrderBookLevel, NewsItem } from '@finai/shared-types';
import type { IMarketDataAdapter, Timeframe, MarketDataSubscription } from '../adapter.js';
import { createHmac } from 'node:crypto';

const BASE = 'https://www.avanza.se';

// ── TOTP generation (RFC 6238) ──────────────────────────────────────────────

function base32Decode(encoded: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const stripped = encoded.replace(/[\s=]/g, '').toUpperCase();
  let bits = '';
  for (const char of stripped) {
    const val = alphabet.indexOf(char);
    if (val === -1) throw new Error(`Invalid base32 character: ${char}`);
    bits += val.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

function generateTOTP(secret: string, timeStep = 30, digits = 6): string {
  const key = base32Decode(secret);
  const epoch = Math.floor(Date.now() / 1000);
  const counter = Math.floor(epoch / timeStep);

  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));

  const hmac = createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);

  const otp = binary % 10 ** digits;
  return otp.toString().padStart(digits, '0');
}

// ── Timeframe mapping ───────────────────────────────────────────────────────

interface AvanzaChartParams {
  timePeriod: string;
  resolution: string;
}

const TIMEFRAME_MAP: Record<Timeframe, AvanzaChartParams> = {
  '1m':  { timePeriod: 'today',        resolution: 'MINUTE' },
  '5m':  { timePeriod: 'one_week',     resolution: 'FIVE_MINUTES' },
  '15m': { timePeriod: 'one_month',    resolution: 'TEN_MINUTES' },
  '30m': { timePeriod: 'three_months', resolution: 'THIRTY_MINUTES' },
  '1h':  { timePeriod: 'three_months', resolution: 'HOUR' },
  '4h':  { timePeriod: 'one_year',     resolution: 'HOUR' },
  '1d':  { timePeriod: 'five_years',   resolution: 'DAY' },
  '1w':  { timePeriod: 'five_years',   resolution: 'WEEK' },
};

/**
 * Pick the smallest Avanza timePeriod that covers [from, to].
 */
function pickTimePeriod(from: Date, to: Date): string {
  const days = (to.getTime() - from.getTime()) / 86_400_000;
  if (days <= 1)    return 'today';
  if (days <= 7)    return 'one_week';
  if (days <= 31)   return 'one_month';
  if (days <= 93)   return 'three_months';
  if (days <= 180)  return 'this_year';
  if (days <= 365)  return 'one_year';
  if (days <= 1095) return 'three_years';
  return 'five_years';
}

// ── Rate-limit helper ───────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ── Avanza analysis / forum / inspiration types ─────────────────────────────

export interface AvanzaAnalysis {
  instrumentId: string;
  symbol: string;
  recommendations: Array<{
    provider: string;
    recommendation: string;
    targetPrice?: number;
    date?: string;
  }>;
  consensus?: string;
  raw: unknown;
}

export interface AvanzaForumPost {
  id: string;
  author: string;
  body: string;
  likes: number;
  timestamp: Date;
}

export interface AvanzaInspirationList {
  id: string;
  name: string;
  instruments: Array<{
    orderbookId: string;
    name: string;
    lastPrice?: number;
    changePercent?: number;
  }>;
}

export interface AvanzaOrderBook {
  symbol: string;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  lastPrice?: number;
  totalVolumeTraded?: number;
  timestamp: Date;
}

// ── Session state ───────────────────────────────────────────────────────────

interface AvanzaSession {
  authenticationSession: string;
  pushSubscriptionId?: string;
  securityToken?: string;
  customerId?: string;
  expiresAt: number;  // epoch ms
}

// ── Adapter ─────────────────────────────────────────────────────────────────

export class AvanzaMarketDataAdapter implements IMarketDataAdapter {
  readonly name = 'avanza';

  private session: AvanzaSession | null = null;
  private authPromise: Promise<void> | null = null;

  /** symbol-string -> Avanza instrumentId (also orderbookId for stocks) */
  private instrumentCache = new Map<string, string>();

  private readonly username:   string | undefined;
  private readonly password:   string | undefined;
  private readonly totpSecret: string | undefined;
  private readonly presetSession: string | undefined;

  constructor(opts?: {
    username?: string;
    password?: string;
    totpSecret?: string;
    authenticationSession?: string;
  }) {
    this.username   = opts?.username   ?? process.env['AVANZA_USERNAME'];
    this.password   = opts?.password   ?? process.env['AVANZA_PASSWORD'];
    this.totpSecret = opts?.totpSecret ?? process.env['AVANZA_TOTP_SECRET'];
    this.presetSession = opts?.authenticationSession ?? process.env['AVANZA_AUTHENTICATION_SESSION'];

    if (!this.presetSession && !(this.username && this.password && this.totpSecret)) {
      throw new Error(
        '[avanza-market-data] Either AVANZA_AUTHENTICATION_SESSION or ' +
        'AVANZA_USERNAME + AVANZA_PASSWORD + AVANZA_TOTP_SECRET must be set'
      );
    }
  }

  // ── Auth ──────────────────────────────────────────────────────────────────

  /**
   * Ensure we have a valid session. Lazy-initializes on first call.
   * Concurrent callers share the same auth promise.
   */
  private async ensureAuth(): Promise<void> {
    if (this.session && Date.now() < this.session.expiresAt) return;

    if (!this.authPromise) {
      this.authPromise = this._authenticate().finally(() => {
        this.authPromise = null;
      });
    }
    return this.authPromise;
  }

  private async _authenticate(): Promise<void> {
    // If we only have a preset session cookie, use it directly
    if (this.presetSession && !(this.username && this.password && this.totpSecret)) {
      this.session = {
        authenticationSession: this.presetSession,
        expiresAt: Date.now() + 23 * 60 * 60_000, // assume ~23h validity
      };
      return;
    }

    // Full credential login
    const step1Resp = await fetch(`${BASE}/_api/authentication/sessions/usercredentials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        maxInactiveMinutes: 1440,
        username: this.username,
        password: this.password,
      }),
    });

    if (!step1Resp.ok) {
      const txt = await step1Resp.text().catch(() => '');
      throw new Error(`[avanza] Auth step 1 failed: HTTP ${step1Resp.status} — ${txt}`);
    }

    const step1Data: any = await step1Resp.json();

    // If TOTP is required (it usually is)
    if (step1Data.twoFactorLogin) {
      const totpCode = generateTOTP(this.totpSecret!);

      const step2Resp = await fetch(`${BASE}/_api/authentication/sessions/totp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: 'TOTP',
          totpCode,
        }),
      });

      if (!step2Resp.ok) {
        const txt = await step2Resp.text().catch(() => '');
        throw new Error(`[avanza] Auth TOTP step failed: HTTP ${step2Resp.status} — ${txt}`);
      }

      const step2Data: any = await step2Resp.json();
      const securityToken = step2Resp.headers.get('x-securitytoken') ?? undefined;

      this.session = {
        authenticationSession: step2Data.authenticationSession,
        pushSubscriptionId:    step2Data.pushSubscriptionId,
        securityToken,
        customerId:            step2Data.customerId,
        expiresAt:             Date.now() + 23 * 60 * 60_000,
      };
    } else {
      // No TOTP needed (rare)
      const securityToken = step1Resp.headers.get('x-securitytoken') ?? undefined;

      this.session = {
        authenticationSession: step1Data.authenticationSession,
        pushSubscriptionId:    step1Data.pushSubscriptionId,
        securityToken,
        customerId:            step1Data.customerId,
        expiresAt:             Date.now() + 23 * 60 * 60_000,
      };
    }
  }

  // ── HTTP helper with retry on 401 / 429 ───────────────────────────────────

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Accept':       'application/json',
      'Content-Type': 'application/json',
    };
    if (this.session) {
      headers['Cookie'] = `authentication_session=${this.session.authenticationSession}`;
      if (this.session.securityToken) {
        headers['X-SecurityToken'] = this.session.securityToken;
      }
    }
    return headers;
  }

  private async apiFetch<T>(path: string, init?: RequestInit, retries = 2): Promise<T> {
    await this.ensureAuth();

    const url = `${BASE}${path}`;
    const res = await fetch(url, {
      ...init,
      headers: { ...this.buildHeaders(), ...(init?.headers as Record<string, string> ?? {}) },
    });

    // Rate limited — backoff and retry
    if (res.status === 429 && retries > 0) {
      const retryAfter = parseInt(res.headers.get('retry-after') ?? '2', 10);
      await sleep(retryAfter * 1000);
      return this.apiFetch<T>(path, init, retries - 1);
    }

    // Session expired — re-auth and retry
    if (res.status === 401 && retries > 0) {
      this.session = null;
      await this.ensureAuth();
      return this.apiFetch<T>(path, init, retries - 1);
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`[avanza] HTTP ${res.status} ${res.statusText} — ${path}\n${body}`);
    }

    return res.json() as Promise<T>;
  }

  // ── Symbol -> Instrument ID resolution ────────────────────────────────────

  private async resolveInstrumentId(symbol: string): Promise<string> {
    const key = symbol.toUpperCase().trim();
    const cached = this.instrumentCache.get(key);
    if (cached) return cached;

    const searchResult = await this.apiFetch<{
      totalNumberOfHits: number;
      searchHits: Array<{
        instrumentType: string;
        numberOfHits: number;
        topHits: Array<{
          id: string;
          name: string;
          tickerSymbol: string;
          flagCode?: string;
        }>;
      }>;
    }>('/_api/search/filtered-search', {
      method: 'POST',
      body: JSON.stringify({
        query: symbol,
        searchFilter: { types: ['STOCK'] },
        pagination: { from: 0, size: 10 },
      }),
    });

    // Find the best match from search results
    for (const group of searchResult.searchHits) {
      for (const hit of group.topHits) {
        // Check for exact ticker match (case-insensitive, normalize dashes/spaces)
        const hitTicker = (hit.tickerSymbol ?? '').toUpperCase().trim();
        const normalizedSymbol = key.replace(/\s+/g, ' ');
        const normalizedHit = hitTicker.replace(/\s+/g, ' ');
        if (normalizedHit === normalizedSymbol || normalizedHit.replace(/ /g, '-') === normalizedSymbol.replace(/ /g, '-')) {
          this.instrumentCache.set(key, hit.id);
          return hit.id;
        }
      }
    }

    // If no exact match, take the first stock result
    for (const group of searchResult.searchHits) {
      if (group.topHits.length > 0) {
        const hit = group.topHits[0]!;
        this.instrumentCache.set(key, hit.id);
        return hit.id;
      }
    }

    throw new Error(`[avanza] Cannot resolve instrument ID for "${symbol}"`);
  }

  // ── IMarketDataAdapter: getBars ───────────────────────────────────────────

  async getBars(
    symbol:    string,
    timeframe: Timeframe,
    from:      Date,
    to:        Date   = new Date(),
    limit:     number = 5000,
  ): Promise<OHLCV[]> {
    const instrumentId = await this.resolveInstrumentId(symbol);
    const mapping = TIMEFRAME_MAP[timeframe];
    const timePeriod = pickTimePeriod(from, to);

    const data = await this.apiFetch<{
      ohlc: Array<{
        timestamp: number;
        open:      number;
        high:      number;
        low:       number;
        close:     number;
        totalVolumeTraded: number;
      }>;
      metadata?: { resolution?: { chartResolution: string } };
      from?: string;
      to?: string;
    }>(
      `/_api/price-chart/stock/${instrumentId}?timePeriod=${timePeriod}&resolution=${mapping.resolution}`
    );

    if (!data.ohlc || !Array.isArray(data.ohlc)) return [];

    const fromTs = from.getTime();
    const toTs   = to.getTime();

    const bars: OHLCV[] = [];
    for (const candle of data.ohlc) {
      if (candle.timestamp < fromTs || candle.timestamp > toTs) continue;
      bars.push({
        symbol,
        timestamp: new Date(candle.timestamp),
        open:      candle.open,
        high:      candle.high,
        low:       candle.low,
        close:     candle.close,
        volume:    Math.floor(candle.totalVolumeTraded ?? 0),
      });
      if (bars.length >= limit) break;
    }

    return bars;
  }

  // ── IMarketDataAdapter: getQuote ──────────────────────────────────────────

  async getQuote(symbol: string): Promise<Quote> {
    const instrumentId = await this.resolveInstrumentId(symbol);
    const data = await this.apiFetch<{
      lastPrice?:          number;
      buyPrice?:           number;
      sellPrice?:          number;
      highestPrice?:       number;
      lowestPrice?:        number;
      totalVolumeTraded?:  number;
      change?:             number;
      changePercent?:      number;
      updated?:            string;
      lastPriceUpdated?:   string;
      quote?: {
        last?:   number;
        bid?:    number;
        ask?:    number;
        volume?: number;
        updated?: string;
      };
    }>(`/_api/market-guide/stock/${instrumentId}`);

    const last = data.lastPrice ?? data.quote?.last ?? 0;
    return {
      symbol,
      bid:       data.buyPrice  ?? data.quote?.bid ?? last,
      ask:       data.sellPrice ?? data.quote?.ask ?? last,
      last,
      volume:    data.totalVolumeTraded ?? data.quote?.volume ?? 0,
      timestamp: data.lastPriceUpdated
        ? new Date(data.lastPriceUpdated)
        : data.updated
          ? new Date(data.updated)
          : new Date(),
    };
  }

  // ── IMarketDataAdapter: getQuotes ─────────────────────────────────────────

  async getQuotes(symbols: string[]): Promise<Map<string, Quote>> {
    const map = new Map<string, Quote>();
    // Avanza has no batch quote endpoint, so we fetch in parallel with concurrency limit
    const batchSize = 5;
    for (let i = 0; i < symbols.length; i += batchSize) {
      const batch = symbols.slice(i, i + batchSize);
      const results = await Promise.allSettled(batch.map(s => this.getQuote(s)));
      for (let j = 0; j < batch.length; j++) {
        const result = results[j]!;
        if (result.status === 'fulfilled') {
          map.set(batch[j]!, result.value);
        }
      }
    }
    return map;
  }

  // ── IMarketDataAdapter: getOrderBook ──────────────────────────────────────

  async getOrderBook(symbol: string, depth = 5): Promise<OrderBook> {
    const instrumentId = await this.resolveInstrumentId(symbol);

    const data = await this.apiFetch<{
      orderDepthLevels?: Array<Record<string, any>>;
      levels?: Array<Record<string, any>>;
    }>(`/_api/trading-critical/rest/orderbook/${instrumentId}`);

    const bids: OrderBookLevel[] = [];
    const asks: OrderBookLevel[] = [];

    const levels = data.orderDepthLevels ?? data.levels ?? [];
    for (let i = 0; i < Math.min(levels.length, depth); i++) {
      const level = levels[i]!;
      const buy  = level.buySide ?? level.buy;
      const sell = level.sellSide ?? level.sell;
      if (buy && buy.price > 0) {
        bids.push({ price: buy.price, quantity: buy.volume });
      }
      if (sell && sell.price > 0) {
        asks.push({ price: sell.price, quantity: sell.volume });
      }
    }

    return { symbol, bids, asks, timestamp: new Date() };
  }

  // ── IMarketDataAdapter: subscribeQuote (polling-based) ────────────────────

  async subscribeQuote(
    symbol:  string,
    onQuote: (q: Quote) => void,
  ): Promise<MarketDataSubscription> {
    let active = true;

    const poll = async () => {
      while (active) {
        try {
          const quote = await this.getQuote(symbol);
          if (active) onQuote(quote);
        } catch (err) {
          // Swallow errors in subscription loop, will retry
          console.warn(`[avanza] subscribeQuote poll error for ${symbol}:`, err);
        }
        await sleep(5_000); // 5s polling interval
      }
    };

    // Start polling in background
    poll();

    return {
      unsubscribe: () => { active = false; },
    };
  }

  // ── IMarketDataAdapter: getNews ───────────────────────────────────────────

  async getNews(symbol: string, limit = 10): Promise<NewsItem[]> {
    const instrumentId = await this.resolveInstrumentId(symbol);

    const data = await this.apiFetch<Array<{
      newsId?: string;
      id?: string;
      title?: string;
      headline?: string;
      body?: string;
      ingress?: string;
      source?: string;
      newsSource?: string;
      urlSlug?: string;
      timestamp?: string;
      created?: string;
      published?: string;
    }>>(`/_api/market-guide/news/${instrumentId}`);

    const items = Array.isArray(data) ? data : [];

    return items.slice(0, limit).map((item, idx): NewsItem => ({
      id:          item.newsId ?? item.id ?? `avanza-${instrumentId}-${idx}`,
      headline:    item.title ?? item.headline ?? '',
      summary:     item.ingress ?? item.body?.slice(0, 200) ?? item.title ?? '',
      source:      item.source ?? item.newsSource ?? 'Avanza',
      symbols:     [symbol],
      sentiment:   'NEUTRAL',  // Avanza doesn't provide sentiment
      score:       0,
      url:         item.urlSlug
        ? `https://www.avanza.se/placera/pressmeddelanden/${item.urlSlug}`
        : undefined,
      publishedAt: new Date(item.timestamp ?? item.created ?? item.published ?? Date.now()),
    }));
  }

  // ── IMarketDataAdapter: healthCheck ───────────────────────────────────────

  async healthCheck(): Promise<boolean> {
    try {
      // Try to search for a well-known Swedish stock
      const result = await this.apiFetch<{ totalNumberOfHits: number }>('/_api/search/filtered-search', {
        method: 'POST',
        body: JSON.stringify({
          query: 'Ericsson',
          searchFilter: { types: ['STOCK'] },
          pagination: { from: 0, size: 1 },
        }),
      });
      return (result.totalNumberOfHits ?? 0) > 0;
    } catch {
      return false;
    }
  }

  // ── Extra: Analyst analysis ───────────────────────────────────────────────

  async getAnalysis(symbol: string): Promise<AvanzaAnalysis> {
    const instrumentId = await this.resolveInstrumentId(symbol);
    const data = await this.apiFetch<any>(`/_api/market-guide/stock/${instrumentId}/analysis`);

    const recommendations: AvanzaAnalysis['recommendations'] = [];
    if (Array.isArray(data.analyses)) {
      for (const a of data.analyses) {
        recommendations.push({
          provider:       a.analystFirm ?? a.provider ?? 'Unknown',
          recommendation: a.recommendation ?? a.buyOrSell ?? '',
          targetPrice:    a.targetPrice,
          date:           a.date ?? a.published,
        });
      }
    }

    return {
      instrumentId,
      symbol,
      recommendations,
      consensus: data.consensus ?? data.recommendation ?? undefined,
      raw: data,
    };
  }

  // ── Extra: Forum / community posts ────────────────────────────────────────

  async getForumPosts(symbol: string): Promise<AvanzaForumPost[]> {
    const instrumentId = await this.resolveInstrumentId(symbol);
    const data = await this.apiFetch<any>(`/_api/market-guide/forum/${instrumentId}`);

    const posts: AvanzaForumPost[] = [];
    const items = Array.isArray(data) ? data : data.posts ?? data.threads ?? [];

    for (const item of items) {
      posts.push({
        id:        String(item.id ?? item.postId ?? ''),
        author:    item.author ?? item.username ?? item.customerName ?? 'Anonym',
        body:      item.body ?? item.text ?? item.content ?? '',
        likes:     item.likes ?? item.likeCount ?? item.numberOfLikes ?? 0,
        timestamp: new Date(item.timestamp ?? item.created ?? Date.now()),
      });
    }

    return posts;
  }

  // ── Extra: Inspiration lists (most traded, etc.) ──────────────────────────

  async getInspirationLists(): Promise<AvanzaInspirationList[]> {
    const data = await this.apiFetch<any[]>('/_mobile/marketing/inspirationlist/');

    if (!Array.isArray(data)) return [];

    const lists: AvanzaInspirationList[] = [];
    for (const list of data) {
      lists.push({
        id:   String(list.id ?? ''),
        name: list.name ?? list.title ?? '',
        instruments: Array.isArray(list.orderbooks)
          ? list.orderbooks.map((ob: any) => ({
              orderbookId:    String(ob.orderbookId ?? ob.id ?? ''),
              name:           ob.name ?? '',
              lastPrice:      ob.lastPrice,
              changePercent:  ob.changePercent,
            }))
          : [],
      });
    }

    return lists;
  }

  // ── Extra: Detailed order book ────────────────────────────────────────────

  async getDetailedOrderBook(symbol: string): Promise<AvanzaOrderBook> {
    const instrumentId = await this.resolveInstrumentId(symbol);

    const data = await this.apiFetch<{
      orderDepthLevels?: Array<Record<string, any>>;
      levels?: Array<Record<string, any>>;
      lastPrice?: number;
      totalVolumeTraded?: number;
    }>(`/_api/trading-critical/rest/marketdata/${instrumentId}`);

    const bids: OrderBookLevel[] = [];
    const asks: OrderBookLevel[] = [];

    const levels = data.orderDepthLevels ?? data.levels ?? [];
    for (const level of levels) {
      const buy  = level.buySide ?? level.buy;
      const sell = level.sellSide ?? level.sell;
      if (buy && buy.price > 0) {
        bids.push({ price: buy.price, quantity: buy.volume });
      }
      if (sell && sell.price > 0) {
        asks.push({ price: sell.price, quantity: sell.volume });
      }
    }

    return {
      symbol,
      bids,
      asks,
      lastPrice:         data.lastPrice,
      totalVolumeTraded: data.totalVolumeTraded,
      timestamp:         new Date(),
    };
  }
}
