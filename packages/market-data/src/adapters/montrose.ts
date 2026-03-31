// ─────────────────────────────────────────────────────────────────────────────
// MontroseMarketDataAdapter — Carnegie / Montrose.io market data via HTTP
//
// Auth: Cookie-based (montrose-at, montrose-csrf, __session)
//   OR: JWT Bearer token from MONTROSE_JWT env var (broker adapter compat)
//
// Uses native fetch() (Node 20+). No wrapper library needed.
// ─────────────────────────────────────────────────────────────────────────────

import type { OHLCV, Quote, NewsItem } from '@finai/shared-types';
import type { IMarketDataAdapter, Timeframe, MarketDataSubscription, DiscoveryScreenResult, CompanyEvent, CompanyEventType, CompanyOverview, FinancialFact, RecentTrade } from '../adapter.js';
import { MontroseSessionManager } from './montrose-session.js';

const BASE = 'https://app.montrose.io';

// ── Timeframe → Montrose resolution mapping ─────────────────────────────────

const TIMEFRAME_MAP: Record<string, string> = {
  '1m':  '1',
  '5m':  '5',
  '15m': '15',
  '30m': '30',
  '1h':  '60',
  '4h':  '60',   // no 4h resolution — use 1h as closest
  '1d':  '1D',
  '1w':  '1W',
};

// ── Rate-limit / retry helper ───────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ── Response types ──────────────────────────────────────────────────────────

interface MontroseInstrument {
  id:                  number;
  name:                string;
  displayName:         string;
  ticker:              string;
  currency:            string;
  instrumentType:      string;
  isin:                string;
  mic:                 string;
  marketplaceCountry:  string;
  collateralFactor:    number;
  features:            string[];
}

interface MontroseQuoteResponse {
  orderbookId:                number;
  timestamp:                  string;
  sourceFeed:                 string;
  delayType:                  string;
  lastPrice:                  number;
  intradayPerformance:        number;
  intradayPerformancePercent: number;
  high:                       number;
  low:                        number;
  bid:                        number;
  ask:                        number;
  volume:                     number;
  volumeWeightedAveragePrice: number;
  previousClose:              number;
  turnover:                   number;
  currency:                   string;
  lastTradeTime:              string;
  mic:                        string;
}

interface MontrosePriceHistory {
  s:             string;
  t:             number[];
  o:             number[];
  h:             number[];
  l:             number[];
  c:             number[];
  v:             number[];
  nextTime?:     number;
  previousClose?: number;
}


interface MontroseAboutValues {
  values: Record<string, {
    value: {
      value: string | number | boolean;
      type:  string;
    };
  }>;
}

// ── Adapter ─────────────────────────────────────────────────────────────────

export class MontroseMarketDataAdapter implements IMarketDataAdapter {
  readonly name = 'montrose';

  /** orderbookId (number) → ticker string */
  private idToTickerCache = new Map<number, string>();
  /** ticker/symbol (upper) → orderbookId */
  private tickerToIdCache = new Map<string, number>();

  private readonly sessionMgr: MontroseSessionManager;
  private readonly jwt: string | undefined;

  constructor(opts?: {
    atCookie?:      string;
    csrfCookie?:    string;
    sessionCookie?: string;
    jwt?:           string;
  }) {
    this.jwt = opts?.jwt ?? process.env['MONTROSE_JWT'];

    if (!this.jwt) {
      this.sessionMgr = MontroseSessionManager.getInstance();
    } else {
      // JWT path — create a no-op session manager (won't be used for headers)
      this.sessionMgr = MontroseSessionManager.getInstance();
    }
  }

  // ── HTTP helpers ──────────────────────────────────────────────────────────

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Accept':              'application/json',
      'Content-Type':        'application/json',
      'x-montrose-language': 'en',
      'x-montrose-platform': 'web',
    };

    if (this.jwt) {
      headers['Authorization'] = `Bearer ${this.jwt}`;
    } else {
      headers['Cookie'] = this.sessionMgr.buildCookieHeader();
      const csrf = this.sessionMgr.getCsrfToken();
      if (csrf) headers['x-montrose-csrf'] = csrf;
    }

    return headers;
  }

  private async apiFetch<T>(path: string, init?: RequestInit, retries = 2): Promise<T> {
    if (this.sessionMgr.isExpired()) {
      throw new Error(
        '[montrose] Session expired — update MONTROSE_AT_COOKIE + MONTROSE_AUTH_COOKIE in .env and restart.',
      );
    }

    const url = `${BASE}${path}`;
    const res = await fetch(url, {
      ...init,
      headers: { ...this.buildHeaders(), ...(init?.headers as Record<string, string> ?? {}) },
    });

    // Rate limited — backoff and retry
    if (res.status === 429 && retries > 0) {
      const retryAfter = parseInt(res.headers.get('retry-after') ?? '3', 10);
      await sleep(retryAfter * 1000);
      return this.apiFetch<T>(path, init, retries - 1);
    }

    // Auth expired — try auto-refresh via session manager
    if (res.status === 401 && retries > 0) {
      console.warn('[montrose] Got 401 — attempting session refresh...');
      const refreshed = await this.sessionMgr.forceRefresh();
      if (refreshed) {
        return this.apiFetch<T>(path, init, 0);
      }
      throw new Error(
        '[montrose] Session expired and auto-refresh failed. ' +
        'Re-login in browser and update MONTROSE_AT_COOKIE + MONTROSE_AUTH_COOKIE in .env.',
      );
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`[montrose] HTTP ${res.status} ${res.statusText} — ${path}\n${body}`);
    }

    return res.json() as Promise<T>;
  }

  // ── Symbol → orderbookId resolution ───────────────────────────────────────

  /**
   * Resolve a symbol/ticker to a Montrose orderbookId.
   *
   * Resolution order:
   *  1. Cache hit (populated by getDiscoveryScreen or previous calls)
   *  2. Direct numeric string (e.g. "5361" passed directly as the symbol)
   *  3. Cache miss → warm the SE discovery screen and retry once
   *
   * Montrose has no search/lookup API — the discovery screen is the only
   * way to map tickers to orderbookIds.
   */
  private cacheWarmPromise: Promise<void> | null = null;

  /**
   * Pre-seed the orderbookId cache from external data (e.g. symbol_registry DB).
   * Call this after construction to avoid discovery screen warm-up delays.
   */
  seedCache(entries: Array<{ symbol: string; orderbookId: number }>): void {
    for (const { symbol, orderbookId } of entries) {
      const key = symbol.toUpperCase().trim();
      this.tickerToIdCache.set(key, orderbookId);
      this.idToTickerCache.set(orderbookId, key);
    }
  }

  private async resolveOrderbookId(symbol: string): Promise<number> {
    const key = symbol.toUpperCase().trim();

    // 1. Cache hit
    const cached = this.tickerToIdCache.get(key);
    if (cached !== undefined) return cached;

    // 2. Caller passed a raw numeric orderbookId
    const asNumber = parseInt(key, 10);
    if (!isNaN(asNumber) && String(asNumber) === key) {
      this.tickerToIdCache.set(key, asNumber);
      return asNumber;
    }

    // 3. Cache miss — warm via discovery screen (deduplicated across concurrent calls)
    if (!this.cacheWarmPromise) {
      this.cacheWarmPromise = this.warmCacheFromDiscovery().finally(() => {
        this.cacheWarmPromise = null;
      });
    }
    await this.cacheWarmPromise;

    const afterWarm = this.tickerToIdCache.get(key);
    if (afterWarm !== undefined) return afterWarm;

    throw new Error(
      `[montrose] Cannot resolve orderbookId for "${symbol}". ` +
      `Symbol not found in discovery screen — use seedCache() or pass numeric orderbookId.`
    );
  }

  /** Fetch all-market discovery screen to warm the ticker→orderbookId cache. */
  private async warmCacheFromDiscovery(): Promise<void> {
    try {
      // Single call without countryCode returns all 18 markets (~4500 instruments)
      await this.getDiscoveryScreen({
        factName: 'MKT_VAL',
        additionalFactNames: ['PERFORMANCE_1D', 'PERFORMANCE_YTD', 'VOLUME'],
      });
    } catch (err) {
      console.warn('[montrose] warmCache(all) failed:', (err as Error).message);
      // Fallback: try individual country screens
      const countries = ['SE', 'US'];
      await Promise.allSettled(
        countries.map(cc =>
          this.getDiscoveryScreen({ factName: 'MKT_VAL', countryCode: cc })
            .catch(e => console.warn(`[montrose] warmCache(${cc}) failed:`, (e as Error).message))
        )
      );
    }
    console.log(`[montrose] Cache warmed — ${this.tickerToIdCache.size} symbols known`);
  }

  /**
   * Get the human-readable ticker for an orderbookId.
   * Falls back to the numeric ID as string.
   */
  private getTickerForId(orderbookId: number, fallbackSymbol?: string): string {
    return this.idToTickerCache.get(orderbookId) ?? fallbackSymbol ?? String(orderbookId);
  }

  // ── IMarketDataAdapter: getBars ───────────────────────────────────────────

  async getBars(
    symbol:    string,
    timeframe: Timeframe,
    from:      Date,
    to:        Date   = new Date(),
    limit:     number = 5000,
  ): Promise<OHLCV[]> {
    const orderbookId = await this.resolveOrderbookId(symbol);
    const resolution  = TIMEFRAME_MAP[timeframe] ?? 'D';
    const fromUnix    = Math.floor(from.getTime() / 1000);
    const ticker      = this.getTickerForId(orderbookId, symbol);

    const data = await this.apiFetch<Record<string, MontrosePriceHistory>>(
      '/api/pricehistory/v2/history',
      {
        method: 'POST',
        body: JSON.stringify({
          orderbookIds: [orderbookId],
          from:         fromUnix,
          resolution,
          studies:      [],
          comparisons:  [],
          marks:        [{ type: 'transactions' }],
        }),
      }
    );

    const history = data[String(orderbookId)];
    if (!history || history.s !== 'ok' || !history.t) return [];

    const toTs  = to.getTime();
    const bars: OHLCV[] = [];

    for (let i = 0; i < history.t.length; i++) {
      const ts = history.t[i]! * 1000; // convert seconds → ms
      if (ts > toTs) continue;

      bars.push({
        symbol: ticker,
        timestamp: new Date(ts),
        open:      history.o[i] ?? 0,
        high:      history.h[i] ?? 0,
        low:       history.l[i] ?? 0,
        close:     history.c[i] ?? 0,
        volume:    Math.floor(history.v[i] ?? 0),
      });

      if (bars.length >= limit) break;
    }

    return bars;
  }

  // ── IMarketDataAdapter: getQuote ──────────────────────────────────────────

  async getQuote(symbol: string): Promise<Quote> {
    const orderbookId = await this.resolveOrderbookId(symbol);
    const ticker      = this.getTickerForId(orderbookId, symbol);

    const quotes = await this.apiFetch<MontroseQuoteResponse[]>(
      '/api/marketdata/quotes',
      {
        method: 'POST',
        body: JSON.stringify({
          orderbookIds: [orderbookId],
          delayType:    'REALTIME',
        }),
      }
    );

    const q = quotes.find(r => r.orderbookId === orderbookId);
    if (!q) {
      throw new Error(`[montrose] No quote returned for orderbookId ${orderbookId}`);
    }

    return {
      symbol:    ticker,
      bid:       q.bid ?? q.lastPrice ?? 0,
      ask:       q.ask ?? q.lastPrice ?? 0,
      last:      q.lastPrice ?? 0,
      volume:    q.volume ?? 0,
      timestamp: q.lastTradeTime ? new Date(q.lastTradeTime) : new Date(q.timestamp),
    };
  }

  // ── IMarketDataAdapter: getQuotes (batch) ─────────────────────────────────

  async getQuotes(symbols: string[]): Promise<Map<string, Quote>> {
    const map = new Map<string, Quote>();
    if (symbols.length === 0) return map;

    // Resolve all orderbookIds
    const resolved: Array<{ symbol: string; orderbookId: number }> = [];
    for (const s of symbols) {
      try {
        const id = await this.resolveOrderbookId(s);
        resolved.push({ symbol: s, orderbookId: id });
      } catch {
        // Skip unresolvable symbols
        console.warn(`[montrose] getQuotes: skipping unresolvable symbol "${s}"`);
      }
    }

    if (resolved.length === 0) return map;

    // Batch fetch — Montrose supports multiple orderbookIds in one call
    const orderbookIds = resolved.map(r => r.orderbookId);

    const quotes = await this.apiFetch<MontroseQuoteResponse[]>(
      '/api/marketdata/quotes',
      {
        method: 'POST',
        body: JSON.stringify({
          orderbookIds,
          delayType: 'REALTIME',
        }),
      }
    );

    // Map results back to symbols
    for (const q of quotes) {
      const entry = resolved.find(r => r.orderbookId === q.orderbookId);
      const ticker = this.getTickerForId(q.orderbookId, entry?.symbol);

      map.set(entry?.symbol ?? ticker, {
        symbol:    ticker,
        bid:       q.bid ?? q.lastPrice ?? 0,
        ask:       q.ask ?? q.lastPrice ?? 0,
        last:      q.lastPrice ?? 0,
        volume:    q.volume ?? 0,
        timestamp: q.lastTradeTime ? new Date(q.lastTradeTime) : new Date(q.timestamp),
      });
    }

    return map;
  }

  // ── IMarketDataAdapter: getNews ─────────────────────────────────────────────
  //
  // POST /api/news/orderbooks
  // Body: { orderbookIds, count, montroseNewsTypes, preferredLanguage }
  // NewsTypes: NewsFlash, NewsArticle, PressRelease, Report, ExternalAnalysis

  async getNews(symbol: string, limit = 10): Promise<NewsItem[]> {
    try {
      const orderbookId = await this.resolveOrderbookId(symbol);
      const ticker      = this.getTickerForId(orderbookId, symbol);

      const body = {
        orderbookIds:       [orderbookId],
        count:              limit,
        montroseNewsTypes:  ['NewsFlash', 'NewsArticle', 'PressRelease', 'Report', 'ExternalAnalysis'],
        preferredLanguage:  'en',
      };

      const data = await this.apiFetch<{
        availableMontroseTypes?: Record<string, number>;
        news?: Array<{
          id:                number;
          montroseNewsType:  string;
          published:         string;
          headline:          string;
          timeToRead?:       number;
          source?:           string;
          orderbookIds?:     number[];
        }>;
        pagination?: { cursor?: string; hasMoreData?: boolean };
      }>('/api/news/orderbooks', {
        method: 'POST',
        body:   JSON.stringify(body),
      });

      if (!data.news?.length) return [];

      return data.news.map((item): NewsItem => ({
        id:          String(item.id),
        headline:    item.headline,
        summary:     item.headline,  // Montrose doesn't return body in list — headline only
        source:      item.source ?? 'Montrose',
        symbols:     (item.orderbookIds ?? [orderbookId]).map(id => this.getTickerForId(id, String(id))),
        sentiment:   'NEUTRAL',
        score:       0,
        url:         `https://app.montrose.io/news/${item.id}`,
        publishedAt: new Date(item.published),
      }));
    } catch (err) {
      console.warn(`[montrose] getNews(${symbol}) failed:`, (err as Error).message);
      return [];
    }
  }

  // ── IMarketDataAdapter: subscribeQuote (polling-based, 5s) ────────────────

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
          console.warn(`[montrose] subscribeQuote poll error for ${symbol}:`, err);
        }
        await sleep(5_000);
      }
    };

    // Start polling in background
    poll();

    return {
      unsubscribe: () => { active = false; },
    };
  }

  // ── IMarketDataAdapter: healthCheck ───────────────────────────────────────

  async healthCheck(): Promise<boolean> {
    try {
      // Try to get a quote for NVDA (orderbookId 1118)
      const quotes = await this.apiFetch<MontroseQuoteResponse[]>(
        '/api/marketdata/quotes',
        {
          method: 'POST',
          body: JSON.stringify({
            orderbookIds: [1118],
            delayType:    'REALTIME',
          }),
        }
      );
      return Array.isArray(quotes) && quotes.length > 0;
    } catch {
      return false;
    }
  }

  // ── Extra: Instrument details ─────────────────────────────────────────────

  async getInstrumentDetails(orderbookId: number): Promise<MontroseInstrument> {
    const data = await this.apiFetch<MontroseInstrument>(
      `/api/orderbooks/${orderbookId}`
    );

    // Cache the mapping
    const ticker = data.ticker.toUpperCase();
    this.tickerToIdCache.set(ticker, orderbookId);
    this.idToTickerCache.set(orderbookId, ticker);

    return data;
  }

  // ── Extra: Instrument about (description, ISIN, etc.) ─────────────────────

  async getInstrumentAbout(orderbookId: number): Promise<MontroseAboutValues> {
    return this.apiFetch<MontroseAboutValues>(
      `/api/orderbooks/${orderbookId}/about`
    );
  }

  // ── Extra: Company facts (fundamentals — Sales, EPS, DPS, EBITDA, etc.) ───
  //
  // POST /api/companyfacts/v2/facts
  // factNames: SALES, OPER_MGN, EPS_BASIC, DPS, EBITDA_OPER, ENTRPR_VAL_EBIT_OPER
  // resolution: YEAR | QUARTER

  async getCompanyFacts(
    orderbookId: number,
    opts?: {
      factNames?:           string[];
      resolution?:          'YEAR' | 'QUARTER';
      totalNumberOfValues?: number;
      totalNumberOfEstimates?: number;
    }
  ): Promise<Record<string, CompanyFactGroup>> {
    const body = {
      orderbookIds:           [orderbookId],
      factNames:              opts?.factNames ?? ['SALES', 'OPER_MGN', 'EPS_BASIC', 'DPS', 'EBITDA_OPER', 'ENTRPR_VAL_EBIT_OPER'],
      resolution:             opts?.resolution ?? 'YEAR',
      totalNumberOfValues:    opts?.totalNumberOfValues ?? 8,
      totalNumberOfEstimates: opts?.totalNumberOfEstimates ?? 2,
    };

    const data = await this.apiFetch<Record<string, Record<string, CompanyFactGroup>>>(
      '/api/companyfacts/v2/facts',
      { method: 'POST', body: JSON.stringify(body) }
    );

    return data[String(orderbookId)] ?? {};
  }


  // ── Extra: Currency rate ────────────────────────────────────────────────────
  //
  // GET /api/currencyrate/{from}/{to}
  // Returns: { quoteTime, baseCurrency, price: { amount, currencyCode } }

  async getCurrencyRate(from: string, to: string): Promise<{ rate: number; quoteTime: Date }> {
    const data = await this.apiFetch<{
      quoteTime:    string;
      baseCurrency: string;
      price:        { amount: number; currencyCode: string };
    }>(`/api/currencyrate/${from.toUpperCase()}/${to.toUpperCase()}`);

    return {
      rate:      data.price.amount,
      quoteTime: new Date(data.quoteTime),
    };
  }

  // ── Extra: Company events (earnings, quarterly reports) ──────────────────
  //
  // POST /api/companyfacts/v2/events
  // eventTypes confirmed working: Quarterly | QuarterlyLink

  async getCompanyEvents(symbols: string[], opts?: {
    fromDate?:   string;
    toDate?:     string;
    eventTypes?: CompanyEventType[];
    count?:      number;
    direction?:  'Ascending' | 'Descending';
  }): Promise<CompanyEvent[]> {
    const orderbookIds = (
      await Promise.all(symbols.map(s => this.resolveOrderbookId(s).catch(() => null)))
    ).filter((id): id is number => id !== null);

    if (orderbookIds.length === 0) return [];

    const today    = new Date().toISOString().slice(0, 10);
    const sixMonth = new Date(Date.now() + 180 * 86_400_000).toISOString().slice(0, 10);

    const body = {
      orderbookIds,
      fromDate:             opts?.fromDate ?? today,
      toDate:               opts?.toDate   ?? sixMonth,
      count:                opts?.count    ?? 20,
      eventTypes:           opts?.eventTypes ?? ['Quarterly', 'QuarterlyLink'],
      direction:            opts?.direction  ?? 'Ascending',
      includeAllOnSameDate: true,
    };

    const data = await this.apiFetch<{
      events?: Array<{
        eventId:       string;
        orderbookId:   number;
        typeOfEvent:   string;
        title:         string;
        date:          string;
        timeStamp?:    string;
        projected:     boolean;
        url?:          string;
        reportDetails?: {
          fiscalPeriod?: string;
          fiscalYear?:   number;
          webCastLive?:  string;
          webCastReplay?: string;
        };
      }>;
    }>('/api/companyfacts/v2/events', { method: 'POST', body: JSON.stringify(body) });

    return (data.events ?? []).map(e => ({
      orderbookId:  e.orderbookId,
      eventId:      e.eventId,
      typeOfEvent:  e.typeOfEvent as CompanyEventType,
      title:        e.title,
      date:         e.date,
      timestamp:    e.timeStamp ? new Date(e.timeStamp) : undefined,
      projected:    e.projected,
      url:          e.url,
      webcastUrl:   e.reportDetails?.webCastLive ?? e.reportDetails?.webCastReplay,
      fiscalPeriod: e.reportDetails?.fiscalPeriod,
      fiscalYear:   e.reportDetails?.fiscalYear,
    }));
  }

  // ── Extra: Company overview (consensus, target price, key ratios) ─────────
  //
  // GET /api/companyfacts/v2/{orderbookId}/summary/overview

  async getCompanyOverview(symbol: string): Promise<CompanyOverview> {
    const orderbookId = await this.resolveOrderbookId(symbol);
    const data = await this.apiFetch<{
      companyName?:     string;
      shortDescription?: string;
      consensus?:       string;
      targetPrice?:     { price: number; currency: string };
      keyValues?:       Record<string, { value: number; unit: string }>;
    }>(`/api/companyfacts/v2/${orderbookId}/summary/overview`);

    return {
      symbol,
      companyName:     data.companyName ?? symbol,
      description:     data.shortDescription,
      consensus:       data.consensus,
      targetPrice:     data.targetPrice?.price,
      targetCurrency:  data.targetPrice?.currency,
      pe:              data.keyValues?.['PE']?.value,
      divYield:        data.keyValues?.['DIV_YLD']
        ? data.keyValues['DIV_YLD']!.value / 100
        : undefined,
      marketCap:       data.keyValues?.['MKT_VAL']?.value,
    };
  }

  // ── Extra: Financial facts (revenue, margins, EPS, EBITDA) ───────────────
  //
  // POST /api/companyfacts/v2/facts
  // factNames: SALES | OPER_MGN | EPS_BASIC | DPS | EBITDA_OPER | ENTRPR_VAL_EBIT_OPER

  async getFinancialFacts(symbol: string, opts?: {
    factNames?:      string[];
    resolution?:     'YEAR' | 'QUARTER';
    totalValues?:    number;
    totalEstimates?: number;
  }): Promise<FinancialFact[]> {
    const orderbookId = await this.resolveOrderbookId(symbol);

    const body = {
      orderbookIds:         [orderbookId],
      factNames:            opts?.factNames ?? ['SALES', 'OPER_MGN', 'EPS_BASIC', 'EBITDA_OPER'],
      resolution:           opts?.resolution ?? 'YEAR',
      totalNumberOfValues:  opts?.totalValues    ?? 6,
      totalNumberOfEstimates: opts?.totalEstimates ?? 2,
    };

    const data = await this.apiFetch<Record<string, Record<string, {
      values?: Array<{
        updatedMDate?: { date: string };
        value?: { value: number; unit: string; currency?: string };
        estimate?: boolean;
      }>;
      current?: { current?: { value: number; unit: string; currency?: string }; updateDateOnly?: string };
    }>>>('/api/companyfacts/v2/facts', { method: 'POST', body: JSON.stringify(body) });

    const factsForSymbol = data[String(orderbookId)] ?? {};
    const results: FinancialFact[] = [];

    for (const [factName, factData] of Object.entries(factsForSymbol)) {
      const periods: FinancialFact['periods'] = [];
      let unit = 'AMOUNT';
      let currency: string | undefined;

      // Historical values array
      for (const v of factData.values ?? []) {
        const val = v.value;
        if (!val || typeof val.value !== 'number') continue;
        unit = val.unit ?? unit;
        currency = val.currency ?? currency;
        periods.push({
          date:       v.updatedMDate?.date ?? '',
          value:      val.value,
          isEstimate: v.estimate ?? false,
        });
      }

      // Current value (most recent period)
      if (factData.current?.current && factData.current.updateDateOnly) {
        const cv = factData.current.current;
        unit = cv.unit ?? unit;
        currency = cv.currency ?? currency;
        if (!periods.find(p => p.date === factData.current!.updateDateOnly)) {
          periods.push({ date: factData.current.updateDateOnly, value: cv.value, isEstimate: false });
        }
      }

      if (periods.length > 0) {
        results.push({ factName, unit, currency, periods: periods.sort((a, b) => a.date.localeCompare(b.date)) });
      }
    }

    return results;
  }

  // ── Extra: Recent trades (tape) ───────────────────────────────────────────
  //
  // POST /api/marketdata/trades

  async getRecentTrades(symbol: string): Promise<RecentTrade[]> {
    const orderbookId = await this.resolveOrderbookId(symbol);
    const data = await this.apiFetch<Array<{
      orderbookId: number;
      trades?: Array<{
        tradeId?:   string;
        timestamp?: string;
        price?:     number;
        volume?:    number;
        buyer?:     string;
        seller?:    string;
      }>;
      timestamp?: string;
      price?:     number;
      volume?:    number;
      buyer?:     string;
      seller?:    string;
    }>>('/api/marketdata/trades', {
      method: 'POST',
      body:   JSON.stringify({ orderbookIds: [orderbookId], delayType: 'REALTIME' }),
    });

    const entry = data.find(d => d.orderbookId === orderbookId);
    if (!entry) return [];

    const trades = entry.trades ?? [entry];
    return trades
      .filter(t => t.price && t.volume)
      .map(t => ({
        timestamp: t.timestamp ? new Date(t.timestamp) : new Date(),
        price:     t.price!,
        volume:    t.volume!,
        buyer:     t.buyer || undefined,
        seller:    t.seller || undefined,
      }));
  }

  // ── IMarketDataAdapter: getOrderBook (via orderdepths) ────────────────────
  //
  // POST /api/marketdata/orderdepths

  async getOrderBook(symbol: string, depth: number = 1): Promise<import('@finai/shared-types').OrderBook> {
    const orderbookId = await this.resolveOrderbookId(symbol);
    const depthType   = depth >= 5 ? 'LEVEL_2' : 'LEVEL_1';

    const data = await this.apiFetch<Array<{
      orderbookId: number;
      askLevels?:  Array<{ level: number; price?: number; volume?: number }>;
      bidLevels?:  Array<{ level: number; price?: number; volume?: number }>;
    }>>('/api/marketdata/orderdepths', {
      method: 'POST',
      body:   JSON.stringify({ orderbookIds: [orderbookId], delayType: 'REALTIME', orderDepthType: depthType }),
    });

    const entry = data.find(d => d.orderbookId === orderbookId);
    const ticker = this.getTickerForId(orderbookId, symbol);

    return {
      symbol:    ticker,
      timestamp: new Date(),
      bids:      (entry?.bidLevels ?? []).filter(l => l.price && l.volume).map(l => ({ price: l.price!, quantity: l.volume! })),
      asks:      (entry?.askLevels ?? []).filter(l => l.price && l.volume).map(l => ({ price: l.price!, quantity: l.volume! })),
    };
  }

  // ── Extra: Discovery screen (stock screener) ──────────────────────────────
  //
  // GET /api/screens/discoveryscreen/list?factName={sort}&countryCode={cc}&additionalFactNames={metric}
  //
  // factName options: MKT_VAL, PERFORMANCE_1D, PERFORMANCE_1Y, PERFORMANCE_YTD, etc.
  // countryCode: SE, US, DK, FI, NO, CA, GB, CH, DE, FR, NL, ...
  // additionalFactNames: comma-separated extra metrics to include

  async getDiscoveryScreen(opts?: {
    factName?:            string;
    countryCode?:         string;
    additionalFactNames?: string[];
  }): Promise<DiscoveryScreenResult[]> {
    const params = new URLSearchParams();
    params.set('factName', opts?.factName ?? 'PERFORMANCE_1D');
    // Omit countryCode to get all markets in one call
    if (opts?.countryCode) {
      params.set('countryCode', opts.countryCode);
    }
    // Each additional fact name must be a separate URL param
    const extra = opts?.additionalFactNames ?? ['MKT_VAL', 'PERFORMANCE_YTD'];
    for (const fact of extra) {
      params.append('additionalFactNames', fact);
    }

    const raw = await this.apiFetch<DiscoveryScreenResponse>(
      `/api/screens/discoveryscreen/list?${params.toString()}`
    );

    // Build a lookup: value name → index in the values[] array
    const vnLookup = new Map<string, number>();
    for (let i = 0; i < (raw.valueNames ?? []).length; i++) {
      vnLookup.set((raw.valueNames[i] ?? '').toUpperCase(), i);
    }
    const primaryIsPerfDay = (raw.primaryValueName ?? '').toUpperCase().includes('PERFORMANCE_1D');
    const primaryIsMktVal  = (raw.primaryValueName ?? '').toUpperCase().includes('MKT_VAL');

    return raw.results.map(r => {
      const ticker  = r.ticker.toUpperCase();
      const extras  = r.values ?? [];

      // Resolve performance1d: could be primaryValue or in the extras array
      let perf1d: number | undefined;
      if (primaryIsPerfDay) {
        perf1d = r.primaryValue?.value;
      } else {
        const perfIdx = vnLookup.get('PERFORMANCE_1D');
        perf1d = perfIdx !== undefined ? extras[perfIdx]?.value : undefined;
      }
      // Montrose returns PERFORMANCE_1D as a percentage (3.2 = 3.2%), normalise to fraction
      if (perf1d !== undefined) perf1d = perf1d / 100;

      // Resolve marketCap: could be primaryValue or in the extras array
      let mktCap: number | undefined;
      if (primaryIsMktVal) {
        mktCap = r.primaryValue?.value;
      } else {
        const mktIdx = [...vnLookup.entries()].find(([k]) => k.includes('MKT'))?.[1];
        mktCap = mktIdx !== undefined ? extras[mktIdx]?.value : undefined;
      }

      const volIdx = [...vnLookup.entries()].find(([k]) => k.includes('VOLUME'))?.[1];
      const vol    = volIdx !== undefined ? extras[volIdx]?.value : undefined;

      // YTD performance
      const ytdIdx = vnLookup.get('PERFORMANCE_YTD');
      let perfYtd  = ytdIdx !== undefined ? extras[ytdIdx]?.value : undefined;
      if (perfYtd !== undefined) perfYtd = perfYtd / 100;

      // 1Y performance (often in secondaryValue)
      let perf1y: number | undefined;
      if ((raw.secondaryValueName ?? '').toUpperCase().includes('PERFORMANCE_1Y')) {
        perf1y = r.secondaryValue?.value;
      } else {
        const yrIdx = vnLookup.get('PERFORMANCE_1Y');
        perf1y = yrIdx !== undefined ? extras[yrIdx]?.value : undefined;
      }
      if (perf1y !== undefined) perf1y = perf1y / 100;

      // Currency from primaryValue
      const currency = r.primaryValue?.currency ?? undefined;

      // Seed the symbol resolution cache so getBars/getQuote/getNews all work
      const trimmedTicker = ticker.trim();
      this.tickerToIdCache.set(trimmedTicker, r.orderbookId);
      if (trimmedTicker !== ticker) this.tickerToIdCache.set(ticker, r.orderbookId);
      this.idToTickerCache.set(r.orderbookId, trimmedTicker);

      return {
        orderbookId:     r.orderbookId,
        symbol:          trimmedTicker,
        name:            r.name,
        countryCode:     r.countryCode,
        currency,
        performance1d:   perf1d,
        performanceYtd:  perfYtd,
        performance1y:   perf1y,
        marketCap:       mktCap,
        volume:          vol,
        features:        r.features,
      };
    });
  }

  // ── Extra: Get SignalR access token (for real-time WebSocket) ─────────────
  //
  // POST /api/hub/negotiate?negotiateVersion=1
  // Returns: { url, accessToken, version }
  // The accessToken can be used for SignalR WebSocket connections

  async getSignalRToken(): Promise<{ url: string; accessToken: string }> {
    const data = await this.apiFetch<{
      url:         string;
      accessToken: string;
      version:     number;
    }>('/api/hub/negotiate?negotiateVersion=1', {
      method:  'POST',
      headers: {
        'content-length':      '0',
        'x-requested-with':    'XMLHttpRequest',
        'x-signalr-user-agent': 'Microsoft SignalR/9.0',
      },
    });

    return { url: data.url, accessToken: data.accessToken };
  }
}

// ── Discovery screen response types ─────────────────────────────────────────

interface MontroseScreenResult {
  orderbookId:    number;
  instrumentId:   string;
  instrumentType: string;
  name:           string;
  ticker:         string;
  countryCode:    string;
  logoUrl?:       string;
  primaryValue?:  { value: number; valueString: string; unit: string; currency?: string };
  secondaryValue?:{ value: number; valueString: string; unit: string; currency?: string };
  values?:        Array<{ value: number; valueString: string; unit: string; currency?: string }>;
  features?:      string[];
}

interface DiscoveryScreenResponse {
  countryCodes:       string[];
  instrumentType:     string;
  primaryValueName:   string;
  secondaryValueName: string;
  valueNames:         string[];
  results:            MontroseScreenResult[];
}

// ── Response types for company facts/events ─────────────────────────────────

interface CompanyFactValue {
  value:       number;
  valueString: string;
  unit:        string;
  currency?:   string;
}

interface CompanyFactHistoryEntry {
  year:        number;
  current:     CompanyFactValue;
  isEstimated: boolean;
}

interface CompanyFactGroup {
  current?: {
    updatedMDate?:   { date: string };
    updateDateOnly?: string;
    updatedDate?:    string;
    current:         CompanyFactValue;
  };
  history?: CompanyFactHistoryEntry[];
}


