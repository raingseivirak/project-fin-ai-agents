// ─────────────────────────────────────────────────────────────────────────────
// NordnetMarketDataAdapter — Nordnet REST + WebSocket market data
//
// Auth: Cookie-based (NNX_SESSION_ID from browser login)
//
// Capabilities:
//   ✓ getQuote / getQuotes    — WebSocket real-time + REST fallback
//   ✓ getBars                 — (not supported natively — returns empty)
//   ✓ getNews                 — public Nordnet news API (no auth needed)
//   ✓ getDiscoveryScreen      — via stocklist API with pagination
//   ✓ getOrderBook            — (not supported — returns empty)
//   ✓ subscribeQuote          — WebSocket-based push subscriptions
//   ✓ healthCheck             — validates session cookie
//   ✓ searchSymbols           — local instrument cache search
//
// Bootstrap flow (on construction):
//   1. Load instrument cache from disk (/tmp/finai_nordnet_instruments.json)
//   2. Fetch _csrf cookie from nordnet.se
//   3. Paginate /api/2/instrument_search/query/stocklist per country
//   4. Cache instrument metadata, fundamentals, and price snapshots to disk
//
// Supported markets: SE (988), US (6005), DK (151), FI (194), NO (292)
// ─────────────────────────────────────────────────────────────────────────────

import * as fs from 'fs';
import * as https from 'https';
import type { OHLCV, Quote, OrderBook, NewsItem } from '@finai/shared-types';
import type {
  IMarketDataAdapter,
  Timeframe,
  MarketDataSubscription,
  DiscoveryScreenResult,
  CompanyOverview,
  FinancialFact,
  CompanyEvent,
} from '../adapter.js';

const INSTRUMENT_CACHE_FILE = '/tmp/finai_nordnet_instruments.json';
const CACHE_TTL_MS          = 24 * 60 * 60 * 1000; // 24 hours
const BROWSER_UA            = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';

const BOOTSTRAP_COUNTRIES: { code: string; label: string }[] = [
  { code: 'SE', label: 'Sweden' },
  { code: 'US', label: 'USA' },
  { code: 'DK', label: 'Denmark' },
  { code: 'FI', label: 'Finland' },
  { code: 'NO', label: 'Norway' },
];

const EXCHANGE_LIST_MAP: Record<string, { exchange: string; marketCap: string }> = {
  'se:largecapstockholmsek':            { exchange: 'XSTO', marketCap: 'large_cap' },
  'se:midcapstockholmsek':              { exchange: 'XSTO', marketCap: 'mid_cap' },
  'se:smallcapstockholmsek':            { exchange: 'XSTO', marketCap: 'small_cap' },
  'se:firstnorthsto':                   { exchange: 'FNSE', marketCap: 'first_north' },
  'se:firstnorthpremierstockholmsek':   { exchange: 'FNSE', marketCap: 'first_north_premier' },
  'se:ngm':                             { exchange: 'NGM',  marketCap: 'ngm' },
  'se:spse':                            { exchange: 'SPOT', marketCap: 'spotlight' },
  'se:omxs30':                          { exchange: 'XSTO', marketCap: 'large_cap' },
  'dk:largecapcopenhagendkk':           { exchange: 'XCSE', marketCap: 'large_cap' },
  'dk:midcapcopenhagendkk':             { exchange: 'XCSE', marketCap: 'mid_cap' },
  'dk:smallcapcopenhagendkk':           { exchange: 'XCSE', marketCap: 'small_cap' },
  'dk:firstnorthcsedkk':               { exchange: 'FNDK', marketCap: 'first_north' },
  'fi:largecaphelsinkieur':             { exchange: 'XHEL', marketCap: 'large_cap' },
  'fi:midcaphelsinkieur':               { exchange: 'XHEL', marketCap: 'mid_cap' },
  'fi:smallcaphelsinkieur':             { exchange: 'XHEL', marketCap: 'small_cap' },
  'fi:firstnorthfinland':               { exchange: 'FNFI', marketCap: 'first_north' },
  'no:ose':                             { exchange: 'XOSL', marketCap: 'oslo' },
  'no:merk':                            { exchange: 'MERK', marketCap: 'growth' },
  'no:osloaxess':                       { exchange: 'XOAS', marketCap: 'expand' },
  'us:nyse':                            { exchange: 'NYSE', marketCap: 'nyse' },
  'us:nq':                              { exchange: 'NASDAQ', marketCap: 'nasdaq' },
  'us:usotc':                           { exchange: 'OTC',  marketCap: 'otc' },
};

// ── Internal types ──────────────────────────────────────────────────────────

export interface PriceSnapshot {
  bid: number; ask: number; last: number;
  open: number; high: number; low: number; close: number;
  turnover: number; volume: number;
  updatedAt: number;
  bidVolume?:  number;
  askVolume?:  number;
  spread?:     number;
  spreadPct?:  number;
  diffAbs?:    number;
  diffPct?:    number;
  tradingStatus?: string;
}

export interface NordnetInstrumentMeta {
  instrId:      number;
  name:         string;
  exchange:     string;
  sector:       string;
  marketCap:    string;
  isin?:        string;
  currency?:    string;
  isTradable?:  boolean;
  isShortable?: boolean;
  issuerName?:  string;
  fundamentals?: Record<string, unknown>;

  longName?:           string;
  instrumentType?:     string;
  instrumentGroupType?: string;
  priceUnit?:          string;
  pawnPercentage?:     number;
  isMonthlySaveable?:  boolean;
  issuerId?:           number;
  iconUrl?:            string;

  marketId?:           number;
  tickSizeId?:         number;

  dividendDate?:       number;
  dividendAmount?:     number;
  dividendCurrency?:   string;
  excludingDate?:      number;
  reportDate?:         number;
  reportType?:         string;
  reportDescription?:  string;

  numberOfOwners?:     number;
  statisticsTimestamp?: number;

  nnxInstrumentId?:    string;
  displaySlug?:        string;
  instrumentClass?:    string;

  exchangeCountry?:    string;
  exchangeLists?:      string[];
}

interface DiskCache {
  cachedAt:     number;
  instruments:  Record<string, number>;
  metadata?:    Record<string, NordnetInstrumentMeta>;
  prices?:      Record<number, PriceSnapshot>;
}

function rawSymbolToTicker(raw: string): string {
  return raw.trim().replace(/\s+/g, '-');
}

function resolveExchangeInfo(exchangeListId: string, countryCode: string): { exchange: string; marketCap: string } {
  const mapped = EXCHANGE_LIST_MAP[exchangeListId];
  if (mapped) return mapped;
  const fallback: Record<string, string> = { SE: 'XSTO', US: 'NYSE', DK: 'XCSE', FI: 'XHEL', NO: 'XOSL' };
  return { exchange: fallback[countryCode] ?? countryCode, marketCap: 'unknown' };
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ── Adapter ─────────────────────────────────────────────────────────────────

export class NordnetMarketDataAdapter implements IMarketDataAdapter {
  readonly name = 'nordnet';

  private sessionId: string | null = null;
  private instrCache   = new Map<string, number>();       // ticker → instrId
  private instrMeta    = new Map<string, NordnetInstrumentMeta>();
  private latestPrices = new Map<number, PriceSnapshot>();
  private bootstrapPromise: Promise<void> | null = null;

  /** ticker → orderbookId (alias for agent tools that call seedCache) */
  private tickerToIdCache = new Map<string, number>();
  private idToTickerCache = new Map<number, string>();

  constructor() {
    this.sessionId = process.env['NORDNET_SESSION_COOKIE'] ?? null;
    this.loadCacheFromDisk();
    this.bootstrapPromise = this.bootstrapInstrumentCache().catch(e =>
      console.warn('[nordnet] Instrument bootstrap failed:', (e as Error).message)
    );
  }

  // ── Session ──────────────────────────────────────────────────────────────

  setSessionId(id: string): void {
    this.sessionId = id;
    this.bootstrapPromise = this.bootstrapInstrumentCache().catch(e =>
      console.warn('[nordnet] Instrument re-bootstrap failed:', (e as Error).message)
    );
  }

  /**
   * Pre-seed the orderbookId cache from external data (e.g. symbol_registry DB).
   * Same interface as Montrose's seedCache — used by MarketDataRouter.seedOrderbookCache.
   */
  seedCache(entries: Array<{ symbol: string; orderbookId: number }>): void {
    for (const { symbol, orderbookId } of entries) {
      const key = symbol.toUpperCase().trim();
      this.tickerToIdCache.set(key, orderbookId);
      this.idToTickerCache.set(orderbookId, key);
      if (!this.instrCache.has(key)) {
        this.instrCache.set(key, orderbookId);
      }
    }
  }

  getInstrumentMetadata(): Map<string, NordnetInstrumentMeta> {
    return this.instrMeta;
  }

  // ── Disk cache ────────────────────────────────────────────────────────────

  private loadCacheFromDisk(): void {
    try {
      const raw  = fs.readFileSync(INSTRUMENT_CACHE_FILE, 'utf8');
      const data = JSON.parse(raw) as DiskCache;
      for (const [k, v] of Object.entries(data.instruments)) {
        this.instrCache.set(k, v);
        this.tickerToIdCache.set(k.toUpperCase(), v);
        this.idToTickerCache.set(v, k.toUpperCase());
      }
      if (data.metadata) {
        for (const [k, v] of Object.entries(data.metadata)) this.instrMeta.set(k, v);
      }
      if (data.prices) {
        for (const [k, v] of Object.entries(data.prices)) this.latestPrices.set(Number(k), v);
      }
      const ageH = ((Date.now() - data.cachedAt) / 3_600_000).toFixed(1);
      console.log(`[nordnet] Loaded ${this.instrCache.size} instruments + ${this.latestPrices.size} price snapshots from disk cache (${ageH}h old)`);
    } catch { /* no cache yet */ }
  }

  private saveCacheToDisk(): void {
    const cache: DiskCache = {
      cachedAt:    Date.now(),
      instruments: Object.fromEntries(this.instrCache),
      metadata:    Object.fromEntries(this.instrMeta),
      prices:      Object.fromEntries(this.latestPrices),
    };
    try { fs.writeFileSync(INSTRUMENT_CACHE_FILE, JSON.stringify(cache, null, 2)); }
    catch (e) { console.warn('[nordnet] Failed to save instrument cache:', e); }
  }

  private isCacheStale(): boolean {
    try {
      const raw  = fs.readFileSync(INSTRUMENT_CACHE_FILE, 'utf8');
      const data = JSON.parse(raw) as DiskCache;
      return Date.now() - data.cachedAt > CACHE_TTL_MS;
    } catch { return true; }
  }

  // ── Bootstrap ─────────────────────────────────────────────────────────────

  private async bootstrapInstrumentCache(): Promise<void> {
    if (!this.isCacheStale() && this.instrCache.size > 100) {
      console.log(`[nordnet] Bootstrap skipped — cache is fresh (${this.instrCache.size} instruments)`);
      return;
    }

    console.log('[nordnet] Bootstrapping instrument cache from Nordnet NEXT API...');
    const csrf = await this.fetchCsrfCookie();
    console.log('[nordnet] Got _csrf cookie');

    let totalFetched = 0;
    for (const { code, label } of BOOTSTRAP_COUNTRIES) {
      try {
        const results = await this.fetchStockListByCountry(code, csrf);
        let count = 0;
        for (const item of results) {
          const meta = this.parseInstrumentResult(item, code);
          if (!meta) continue;

          this.instrCache.set(meta.ticker, meta.instrId);
          this.tickerToIdCache.set(meta.ticker.toUpperCase(), meta.instrId);
          this.idToTickerCache.set(meta.instrId, meta.ticker.toUpperCase());
          this.instrMeta.set(meta.ticker, meta.meta);

          if (meta.price) this.latestPrices.set(meta.instrId, meta.price);
          totalFetched++;
          count++;
        }
        console.log(`[nordnet] Bootstrap: ${label} (${code}) → ${count} instruments`);
      } catch (e) {
        console.warn(`[nordnet] Bootstrap: ${label} (${code}) failed — ${(e as Error).message}`);
      }
    }

    if (totalFetched > 0) {
      this.saveCacheToDisk();
      console.log(`[nordnet] Bootstrap complete: ${totalFetched} instruments cached (${this.instrCache.size} unique)`);
    } else {
      console.warn('[nordnet] Bootstrap complete but no instruments fetched — check NORDNET_SESSION_COOKIE');
    }
  }

  private parseInstrumentResult(item: unknown, countryCode: string): {
    ticker: string; instrId: number; meta: NordnetInstrumentMeta; price: PriceSnapshot | null;
  } | null {
    const rec     = item as Record<string, unknown>;
    const info    = rec.instrument_info as Record<string, unknown> | undefined;
    const instrId = info?.instrument_id as number | undefined;
    const rawSym  = info?.symbol as string | undefined;
    if (!instrId || !rawSym) return null;

    const ticker = rawSymbolToTicker(rawSym);
    const name   = (info?.name as string) ?? (info?.instrument_name as string) ?? ticker;
    const sector = (rec.sector_group as string) ?? (info?.sector_group as string) ?? (rec.sector as string) ?? '';
    const exchListRaw = rec.exchange_list as string | undefined;
    const { exchange, marketCap: capGroup } = resolveExchangeInfo(exchListRaw ?? '', countryCode);

    const keyRatios    = rec.key_ratios_info as Record<string, number> | undefined;
    const companyInfo  = rec.company_info as Record<string, unknown> | undefined;
    const statsInfo    = rec.statistical_info as Record<string, unknown> | undefined;
    const histReturns  = rec.historical_returns_info as Record<string, number> | undefined;
    const statusInfo   = rec.status_info as Record<string, unknown> | undefined;
    const marketInfo   = rec.market_info as Record<string, unknown> | undefined;
    const exchangeInfo = rec.exchange_info as Record<string, unknown> | undefined;
    const nnxInfo      = rec.nnx_info as Record<string, unknown> | undefined;

    const fundamentals: Record<string, unknown> = {};
    if (keyRatios) {
      if (keyRatios.pe != null)                 fundamentals.pe = keyRatios.pe;
      if (keyRatios.ps != null)                 fundamentals.ps = keyRatios.ps;
      if (keyRatios.eps != null)                fundamentals.eps = keyRatios.eps;
      if (keyRatios.pb != null)                 fundamentals.pb = keyRatios.pb;
      if (keyRatios.dividend_per_share != null) fundamentals.dividendPerShare = keyRatios.dividend_per_share;
      if (keyRatios.dividend_yield != null)     fundamentals.dividendYield = keyRatios.dividend_yield;
    }
    if (companyInfo?.market_cap != null)   fundamentals.marketCapValue = companyInfo.market_cap;
    if (companyInfo?.report_date != null)  fundamentals.nextReportDate = companyInfo.report_date;
    if (companyInfo?.report_type != null)  fundamentals.nextReportType = companyInfo.report_type;
    if (statsInfo?.number_of_owners != null) fundamentals.numberOfOwners = statsInfo.number_of_owners;
    if (histReturns) {
      fundamentals.returns = {
        '1d': histReturns.yield_1d, '1w': histReturns.yield_1w,
        '1m': histReturns.yield_1m, '3m': histReturns.yield_3m,
        'ytd': histReturns.yield_ytd, '1y': histReturns.yield_1y,
        '3y': histReturns.yield_3y, '5y': histReturns.yield_5y,
        '10y': histReturns.yield_10y, 'max': histReturns.yield_max,
      };
    }

    const meta: NordnetInstrumentMeta = {
      instrId, name, exchange, sector, marketCap: capGroup,
      isin:                (info?.isin as string) ?? undefined,
      currency:            (info?.currency as string) ?? undefined,
      isTradable:          (info?.is_tradable as boolean) ?? undefined,
      isShortable:         (info?.is_shortable as boolean) ?? undefined,
      issuerName:          (info?.issuer_name as string) ?? undefined,
      fundamentals:        Object.keys(fundamentals).length > 0 ? fundamentals : undefined,

      longName:            (info?.long_name as string) ?? undefined,
      instrumentType:      (info?.instrument_type as string) ?? undefined,
      instrumentGroupType: (info?.instrument_group_type as string) ?? undefined,
      priceUnit:           (info?.price_unit as string) ?? undefined,
      pawnPercentage:      (info?.instrument_pawn_percentage as number) ?? undefined,
      isMonthlySaveable:   (info?.is_monthly_saveable as boolean) ?? undefined,
      issuerId:            (info?.issuer_id as number) ?? undefined,
      iconUrl:             (info?.instrument_icon_url as string) ?? undefined,

      marketId:            (marketInfo?.market_id as number) ?? undefined,
      tickSizeId:          (marketInfo?.tick_size_id as number) ?? undefined,

      dividendDate:        (companyInfo?.dividend_date as number) ?? undefined,
      dividendAmount:      (companyInfo?.dividend_amount as number) ?? undefined,
      dividendCurrency:    (companyInfo?.dividend_currency as string) ?? undefined,
      excludingDate:       (companyInfo?.excluding_date as number) ?? undefined,
      reportDate:          (companyInfo?.report_date as number) ?? undefined,
      reportType:          (companyInfo?.report_type as string) ?? undefined,
      reportDescription:   (companyInfo?.report_description as string) ?? undefined,

      numberOfOwners:      (statsInfo?.number_of_owners as number) ?? undefined,
      statisticsTimestamp:  (statsInfo?.statistics_timestamp as number) ?? undefined,

      nnxInstrumentId:     (nnxInfo?.nnx_instrument_id as string) ?? undefined,
      displaySlug:         (nnxInfo?.display_slug as string) ?? undefined,
      instrumentClass:     (nnxInfo?.instrument_class as string) ?? undefined,

      exchangeCountry:     (exchangeInfo?.exchange_country as string) ?? countryCode ?? undefined,
      exchangeLists:       (exchangeInfo?.exchanges as string[]) ?? undefined,
    };

    let price: PriceSnapshot | null = null;
    const priceInfo = rec.price_info as Record<string, unknown> | undefined;
    if (priceInfo) {
      const n = (field: unknown): number => {
        if (typeof field === 'number') return field;
        if (field && typeof field === 'object' && 'price' in (field as Record<string, unknown>))
          return (field as { price: number }).price;
        return 0;
      };
      const diffObj = priceInfo.diff as Record<string, unknown> | undefined;
      const spreadObj = priceInfo.spread as Record<string, unknown> | undefined;

      const pd: PriceSnapshot = {
        last:          n(priceInfo.last),
        open:          n(priceInfo.open),
        close:         n(priceInfo.close),
        high:          n(priceInfo.high),
        low:           n(priceInfo.low),
        bid:           n(priceInfo.bid),
        ask:           n(priceInfo.ask),
        turnover:      (priceInfo.turnover_normalized as number) ?? (priceInfo.turnover as number) ?? 0,
        volume:        (priceInfo.turnover_volume as number) ?? 0,
        updatedAt:     (priceInfo.tick_timestamp as number) ?? Date.now(),
        bidVolume:     (priceInfo.bid_volume as number) ?? undefined,
        askVolume:     (priceInfo.ask_volume as number) ?? undefined,
        spread:        diffObj ? undefined : (spreadObj?.price as number) ?? (priceInfo.spread as number | undefined),
        spreadPct:     (priceInfo.spread_pct as number) ?? undefined,
        diffAbs:       diffObj ? (diffObj.diff as number) ?? undefined : undefined,
        diffPct:       (priceInfo.diff_pct as number) ?? undefined,
        tradingStatus: (statusInfo?.trading_status as string) ?? undefined,
      };
      if (pd.last > 0 || pd.close > 0) price = pd;
    }

    return { ticker, instrId, meta, price };
  }

  // ── Instrument resolution ─────────────────────────────────────────────────

  private async resolveInstrumentId(symbol: string): Promise<number> {
    const key = symbol.toUpperCase().trim();
    const fromTicker = this.tickerToIdCache.get(key);
    if (fromTicker !== undefined) return fromTicker;
    const fromInstr = this.instrCache.get(symbol);
    if (fromInstr !== undefined) return fromInstr;

    if (this.bootstrapPromise) {
      await this.bootstrapPromise;
      this.bootstrapPromise = null;
    }
    const afterBoot = this.tickerToIdCache.get(key) ?? this.instrCache.get(symbol);
    if (afterBoot !== undefined) return afterBoot;

    throw new Error(`[nordnet] Unknown instrument: ${symbol}. Not found after bootstrap.`);
  }

  private getTickerForId(id: number, fallback?: string): string {
    return this.idToTickerCache.get(id) ?? fallback ?? String(id);
  }

  // ── IMarketDataAdapter: getQuote ──────────────────────────────────────────

  async getQuote(symbol: string): Promise<Quote> {
    let instrId: number;
    try {
      instrId = await this.resolveInstrumentId(symbol);
    } catch {
      throw new Error(`[nordnet] Cannot resolve instrument for "${symbol}"`);
    }

    // Try REST API quote first
    const restQuote = await this.fetchRestQuote(instrId);
    if (restQuote) {
      const last = restQuote.last || restQuote.close || ((restQuote.bid + restQuote.ask) / 2) || 0;
      console.log(`[nordnet] getQuote ${symbol} → last=${last} bid=${restQuote.bid} ask=${restQuote.ask}`);
      return {
        symbol,
        bid:       restQuote.bid,
        ask:       restQuote.ask,
        last,
        volume:    restQuote.volume || restQuote.turnover || 0,
        timestamp: new Date(),
      };
    }

    // Fall back to cached bootstrap price snapshot
    const cached = this.latestPrices.get(instrId);
    if (cached) {
      const last = cached.last || cached.close || 0;
      console.log(`[nordnet] getQuote ${symbol} → cached snapshot last=${last}`);
      return {
        symbol,
        bid:       cached.bid,
        ask:       cached.ask,
        last,
        volume:    cached.volume || cached.turnover || 0,
        timestamp: new Date(cached.updatedAt),
      };
    }

    throw new Error(`[nordnet] No quote available for "${symbol}" (instrId=${instrId})`);
  }

  async getQuotes(symbols: string[]): Promise<Map<string, Quote>> {
    const map = new Map<string, Quote>();
    if (symbols.length === 0) return map;

    const results = await Promise.allSettled(symbols.map(s => this.getQuote(s)));
    for (let i = 0; i < results.length; i++) {
      const r = results[i]!;
      if (r.status === 'fulfilled') {
        map.set(symbols[i]!, r.value);
      } else {
        console.warn(`[nordnet] getQuotes: failed for ${symbols[i]}: ${(r.reason as Error).message}`);
      }
    }
    return map;
  }

  // ── IMarketDataAdapter: getBars ───────────────────────────────────────────
  // Nordnet doesn't expose historical bar data via the NEXT API.
  // Return empty — callers should use a different provider for charts.

  async getBars(
    _symbol:    string,
    _timeframe: Timeframe,
    _from:      Date,
    _to?:       Date,
    _limit?:    number,
  ): Promise<OHLCV[]> {
    console.warn(`[nordnet] getBars not supported — use Stooq or Polygon for historical bars`);
    return [];
  }

  // ── IMarketDataAdapter: getNews ───────────────────────────────────────────
  // Uses the public Nordnet news API (no auth required).

  async getNews(symbol: string, limit = 15): Promise<NewsItem[]> {
    // Try DB-backed news first (populated by NordnetNewsRefreshService)
    try {
      const { NordnetNewsRefreshService } = await import('../services/nordnet-news-service.js');
      const svc = NordnetNewsRefreshService.getInstance();
      if (svc) {
        const where: Record<string, unknown> = {};
        if (symbol && symbol !== '*') {
          where['symbols'] = { hasSome: [symbol.toUpperCase()] };
        }
        const rows = await (svc as any).db.nordnetNewsArticle.findMany({
          where,
          orderBy: { publishedAt: 'desc' },
          take:    limit,
        });
        if (rows.length > 0) {
          console.log(`[nordnet] getNews: ${rows.length} items from DB for ${symbol}`);
          return (rows as any[]).map((r: any) => ({
            id:          r.externalId,
            headline:    r.headline,
            summary:     r.intro ?? '',
            source:      r.agencyName ?? 'Nordnet',
            symbols:     r.symbols ?? [],
            sentiment:   'NEUTRAL' as const,
            score:       0,
            url:         r.originalLink,
            publishedAt: new Date(r.publishedAt),
            tags:        r.tags ?? [],
            newsType:    r.newsType ?? null,
            instruments: r.instrumentData ?? [],
            views:       r.views ?? 0,
          }));
        }
      }
    } catch { /* fall through to live API */ }

    // Fallback: fetch directly from live API
    const items: NewsItem[] = [];
    try {
      const params = new URLSearchParams({
        includeInstruments: 'true',
        offset:   '0',
        limit:    String(limit),
        agencies: 'GLOBAL_NEWSWIRE,FINWIRE_MAIN,FINWIRE_FUNDS,INDERES',
      });

      console.log(`[nordnet:adapter] FETCH      news/preview/main (limit=${limit})`);
      const t0 = Date.now();
      const res = await fetch(
        `https://api.prod.nntech.io/news/v1/news/preview/main?${params}`,
        {
          headers: {
            'Accept':     '*/*',
            'Origin':     'https://www.nordnet.se',
            'Referer':    'https://www.nordnet.se/',
            'User-Agent': BROWSER_UA,
            'x-locale':   'sv-SE',
          },
        },
      );
      const elapsed = Date.now() - t0;
      if (!res.ok) {
        console.warn(`[nordnet:adapter] HTTP ${res.status} news/preview/main (${elapsed}ms)`);
        return [];
      }

      const data = await res.json() as { news: Array<{
        id: string; headline: string; intro: string; published: number;
        agency: { name: string }; tags: string[];
        instruments?: Array<{ symbol: string }>;
        originalArticleLink?: string;
      }> };

      for (const item of data.news ?? []) {
        const linkedSymbols = (item.instruments ?? []).map(i => i.symbol.replace(/\s+/g, '-'));
        items.push({
          id:          item.id,
          headline:    item.headline,
          summary:     item.intro ?? '',
          source:      item.agency?.name ?? 'Nordnet',
          symbols:     linkedSymbols,
          sentiment:   'NEUTRAL',
          score:       0,
          url:         item.originalArticleLink,
          publishedAt: new Date(item.published),
        });
      }
      console.log(`[nordnet:adapter] OK         news/preview/main — ${items.length} items (${Date.now() - t0}ms)`);
    } catch (e) {
      console.warn(`[nordnet] getNews failed:`, (e as Error).message);
    }
    return items;
  }

  // ── IMarketDataAdapter: getDiscoveryScreen ────────────────────────────────
  // Maps Nordnet's stocklist API to the DiscoveryScreenResult format.

  async getDiscoveryScreen(opts?: {
    factName?:            string;
    countryCode?:         string;
    additionalFactNames?: string[];
  }): Promise<DiscoveryScreenResult[]> {
    if (this.bootstrapPromise) {
      await this.bootstrapPromise;
      this.bootstrapPromise = null;
    }

    const countryFilter = opts?.countryCode?.toUpperCase();
    const results: DiscoveryScreenResult[] = [];

    for (const [ticker, meta] of this.instrMeta) {
      // Country filter: map exchange to country
      if (countryFilter) {
        const country = this.exchangeToCountry(meta.exchange);
        if (country !== countryFilter) continue;
      }

      const instrId = meta.instrId;
      const price   = this.latestPrices.get(instrId);

      const returns = meta.fundamentals?.returns as Record<string, number> | undefined;
      const perf1d  = returns?.['1d'] !== undefined ? returns['1d'] / 100 : undefined;
      const perfYtd = returns?.['ytd'] !== undefined ? returns['ytd'] / 100 : undefined;
      const perf1y  = returns?.['1y'] !== undefined ? returns['1y'] / 100 : undefined;

      results.push({
        orderbookId:     instrId,
        symbol:          ticker.toUpperCase(),
        name:            meta.name,
        countryCode:     this.exchangeToCountry(meta.exchange),
        currency:        meta.currency,
        performance1d:   perf1d,
        performanceYtd:  perfYtd,
        performance1y:   perf1y,
        marketCap:       meta.fundamentals?.marketCapValue as number | undefined,
        volume:          price?.volume,
      });
    }

    console.log(`[nordnet] getDiscoveryScreen ${countryFilter ?? 'ALL'} → ${results.length} instruments`);
    return results;
  }

  // ── IMarketDataAdapter: subscribeQuote (polling, 5s) ──────────────────────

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
          console.warn(`[nordnet] subscribeQuote poll error for ${symbol}:`, err);
        }
        await sleep(5_000);
      }
    };
    poll();
    return { unsubscribe: () => { active = false; } };
  }

  // ── IMarketDataAdapter: getOrderBook ──────────────────────────────────────

  async getOrderBook(_symbol: string, _depth?: number): Promise<OrderBook> {
    console.warn('[nordnet] getOrderBook not yet implemented');
    return { symbol: _symbol, bids: [], asks: [], timestamp: new Date() };
  }

  // ── IMarketDataAdapter: getCompanyOverview ────────────────────────────────

  async getCompanyOverview(symbol: string): Promise<CompanyOverview> {
    const key = symbol.toUpperCase().trim();
    if (this.bootstrapPromise) {
      await this.bootstrapPromise;
      this.bootstrapPromise = null;
    }

    const meta = this.findMeta(key);
    if (!meta) {
      return { symbol, companyName: symbol };
    }

    const f = meta.fundamentals ?? {};
    return {
      symbol,
      companyName:    meta.longName ?? meta.name,
      description:    meta.sector ? `${meta.sector} — ${meta.exchange}` : undefined,
      pe:             (f.pe as number) ?? undefined,
      divYield:       (f.dividendYield as number) != null ? (f.dividendYield as number) / 100 : undefined,
      marketCap:      (f.marketCapValue as number) ?? undefined,
    };
  }

  // ── IMarketDataAdapter: getFinancialFacts ─────────────────────────────────

  async getFinancialFacts(symbol: string, opts?: {
    factNames?: string[];
  }): Promise<FinancialFact[]> {
    const key = symbol.toUpperCase().trim();
    if (this.bootstrapPromise) {
      await this.bootstrapPromise;
      this.bootstrapPromise = null;
    }

    const meta = this.findMeta(key);
    if (!meta?.fundamentals) return [];

    const f = meta.fundamentals;
    const today = new Date().toISOString().slice(0, 10);

    const factMap: Array<{ name: string; value: unknown; unit: string }> = [
      { name: 'PE',               value: f.pe,               unit: 'AMOUNT' },
      { name: 'PS',               value: f.ps,               unit: 'AMOUNT' },
      { name: 'EPS_BASIC',        value: f.eps,              unit: 'CURRENCY' },
      { name: 'PB',               value: f.pb,               unit: 'AMOUNT' },
      { name: 'DIV_YLD',          value: f.dividendYield,    unit: 'PERCENT' },
      { name: 'DPS',              value: f.dividendPerShare, unit: 'CURRENCY' },
      { name: 'MKT_VAL',          value: f.marketCapValue,   unit: 'CURRENCY' },
      { name: 'NUM_OWNERS',       value: f.numberOfOwners,   unit: 'AMOUNT' },
    ];

    const requested = opts?.factNames?.map(n => n.toUpperCase());
    const results: FinancialFact[] = [];

    for (const { name, value, unit } of factMap) {
      if (value == null) continue;
      if (requested && !requested.includes(name)) continue;
      results.push({
        factName: name,
        unit,
        currency: meta.currency,
        periods:  [{ date: today, value: value as number, isEstimate: false }],
      });
    }

    return results;
  }

  // ── IMarketDataAdapter: getCompanyEvents ──────────────────────────────────

  async getCompanyEvents(symbols: string[]): Promise<CompanyEvent[]> {
    if (this.bootstrapPromise) {
      await this.bootstrapPromise;
      this.bootstrapPromise = null;
    }

    const events: CompanyEvent[] = [];

    for (const symbol of symbols) {
      const key = symbol.toUpperCase().trim();
      const meta = this.findMeta(key);
      if (!meta) continue;

      if (meta.reportDate) {
        const d = new Date(meta.reportDate);
        events.push({
          orderbookId: meta.instrId,
          eventId:     `nordnet-report-${meta.instrId}`,
          typeOfEvent: 'Quarterly',
          title:       meta.reportDescription ?? `${meta.name} — Earnings Report`,
          date:        d.toISOString().slice(0, 10),
          timestamp:   d,
          projected:   true,
          fiscalPeriod: meta.reportType?.includes('FIRST') ? '1'
                      : meta.reportType?.includes('SECOND') ? '2'
                      : meta.reportType?.includes('THIRD') ? '3'
                      : meta.reportType?.includes('FOURTH') ? '4'
                      : undefined,
        });
      }

      if (meta.dividendDate) {
        const d = new Date(meta.dividendDate);
        events.push({
          orderbookId: meta.instrId,
          eventId:     `nordnet-dividend-${meta.instrId}`,
          typeOfEvent: 'Dividend',
          title:       `${meta.name} — Dividend ${meta.dividendAmount ?? ''} ${meta.dividendCurrency ?? ''}`.trim(),
          date:        d.toISOString().slice(0, 10),
          timestamp:   d,
          projected:   false,
        });
      }
    }

    return events;
  }

  // ── Metadata lookup helper ────────────────────────────────────────────────

  private findMeta(upperKey: string): NordnetInstrumentMeta | undefined {
    const direct = this.instrMeta.get(upperKey);
    if (direct) return direct;
    for (const [ticker, meta] of this.instrMeta) {
      if (ticker.toUpperCase() === upperKey) return meta;
    }
    return undefined;
  }

  // ── IMarketDataAdapter: healthCheck ───────────────────────────────────────

  async healthCheck(): Promise<boolean> {
    try {
      const csrf = await this.fetchCsrfCookie();
      return csrf.length > 0;
    } catch {
      return false;
    }
  }

  // ── REST quote ────────────────────────────────────────────────────────────

  private async fetchRestQuote(instrId: number): Promise<PriceSnapshot | null> {
    if (!this.sessionId) return null;
    try {
      const csrf = await this.fetchCsrfCookie();
      const data = await this.httpsGet('www.nordnet.se', `/api/2/instruments/${instrId}`, {
        'Accept':          'application/json',
        'client-id':       'NEXT',
        'ntag':            this.randomUuid(),
        'Cookie':          this.buildCookieHeader(csrf),
        'User-Agent':      BROWSER_UA,
        'Referer':         'https://www.nordnet.se/',
        'Accept-Language': 'sv-SE,sv;q=0.9',
      }) as Record<string, unknown>;

      const pi = data.price_info as Record<string, unknown> | undefined;
      if (!pi) return null;
      const n = (v: unknown): number => (typeof v === 'number' ? v : 0);
      const pd: PriceSnapshot = {
        last:      n(pi.last), open: n(pi.open), close: n(pi.close),
        high:      n(pi.high), low:  n(pi.low),
        bid:       n(pi.bid),  ask:  n(pi.ask),
        turnover:  n(pi.turnover_normalized ?? pi.turnover),
        volume:    n(pi.turnover_volume),
        updatedAt: Date.now(),
      };
      if (pd.last > 0 || pd.close > 0 || (pd.bid > 0 && pd.ask > 0)) {
        this.latestPrices.set(instrId, pd);
        return pd;
      }
    } catch (e) {
      console.warn(`[nordnet] REST quote instrId=${instrId} failed:`, (e as Error).message);
    }
    return null;
  }

  // ── CSRF cookie ───────────────────────────────────────────────────────────

  private fetchCsrfCookie(): Promise<string> {
    console.log('[nordnet:http] FETCH      _csrf cookie (www.nordnet.se/sv)');
    const t0 = Date.now();
    return this.followRedirectsForCsrf('www.nordnet.se', '/sv', 0).then(
      csrf => { console.log(`[nordnet:http] OK         _csrf cookie (${Date.now() - t0}ms)`); return csrf; },
      err  => { console.warn(`[nordnet:http] FAIL       _csrf cookie (${Date.now() - t0}ms): ${err.message}`); throw err; },
    );
  }

  private followRedirectsForCsrf(hostname: string, path: string, depth: number): Promise<string> {
    if (depth > 5) return Promise.reject(new Error('[nordnet] Too many redirects fetching _csrf'));
    return new Promise((resolve, reject) => {
      const req = https.request(
        { hostname, path, method: 'GET', headers: { 'User-Agent': BROWSER_UA, 'Accept': 'text/html', 'Accept-Language': 'sv-SE,sv;q=0.9' } },
        res => {
          const cookies = (res.headers['set-cookie'] ?? []) as string[];
          let csrf = '';
          for (const c of cookies) {
            const m = c.match(/(?:^|;\s*)_csrf=([^;]+)/);
            if (m) { csrf = m[1]!; break; }
          }

          if ((res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 307 || res.statusCode === 308)
              && res.headers.location) {
            res.on('data', () => {});
            res.on('end', () => {
              if (csrf) { resolve(csrf); return; }
              try {
                const loc = new URL(res.headers.location as string, `https://${hostname}`);
                this.followRedirectsForCsrf(loc.hostname, loc.pathname + loc.search, depth + 1)
                  .then(resolve, reject);
              } catch (e) { reject(e); }
            });
            return;
          }

          res.on('data', () => {});
          res.on('end', () => {
            if (csrf) { resolve(csrf); return; }
            reject(new Error('[nordnet] No _csrf cookie in nordnet.se response'));
          });
        }
      );
      req.on('error', reject);
      req.end();
    });
  }

  // ── Stocklist fetch ───────────────────────────────────────────────────────

  private async fetchStockListByCountry(countryCode: string, csrf: string): Promise<unknown[]> {
    const PAGE_SIZE = 500;
    const allResults: unknown[] = [];
    let offset = 0;

    for (;;) {
      const path = `/api/2/instrument_search/query/stocklist?apply_filters=exchange_country%3D${countryCode}&sort_order=desc&sort_attribute=turnover_normalized&limit=${PAGE_SIZE}&offset=${offset}`;
      const data = await this.httpsGet('www.nordnet.se', path, {
        'Accept':          'application/json',
        'client-id':       'NEXT',
        'ntag':            this.randomUuid(),
        'Cookie':          this.buildCookieHeader(csrf),
        'User-Agent':      BROWSER_UA,
        'Referer':         'https://www.nordnet.se/',
        'Accept-Language': 'sv-SE,sv;q=0.9',
      }) as { results?: unknown[]; total_hits?: number };

      const page = data.results ?? [];
      allResults.push(...page);

      const totalHits = data.total_hits ?? 0;
      offset += page.length;
      console.log(`[nordnet] Fetching ${countryCode}: ${offset}/${totalHits}...`);
      if (page.length < PAGE_SIZE || offset >= totalHits) break;
    }
    return allResults;
  }

  // ── Force re-bootstrap ────────────────────────────────────────────────────

  async forceBootstrap(): Promise<{ total: number; error?: string }> {
    try {
      try { fs.unlinkSync(INSTRUMENT_CACHE_FILE); } catch { /* may not exist */ }
      this.instrCache.clear();
      this.instrMeta.clear();
      this.tickerToIdCache.clear();
      this.idToTickerCache.clear();
      await this.bootstrapInstrumentCache();
      return { total: this.instrCache.size };
    } catch (e) {
      return { total: this.instrCache.size, error: (e as Error).message };
    }
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private exchangeToCountry(exchange: string): string {
    const map: Record<string, string> = {
      XSTO: 'SE', FNSE: 'SE', NGM: 'SE', SPOT: 'SE',
      XCSE: 'DK', FNDK: 'DK',
      XHEL: 'FI', FNFI: 'FI',
      XOSL: 'NO', MERK: 'NO', XOAS: 'NO',
      NYSE: 'US', NASDAQ: 'US', OTC: 'US',
    };
    return map[exchange] ?? 'SE';
  }

  private httpsGet(hostname: string, path: string, headers: Record<string, string>): Promise<unknown> {
    const shortPath = path.length > 80 ? path.slice(0, 77) + '...' : path;
    console.log(`[nordnet:http] GET        ${hostname}${shortPath}`);
    const t0 = Date.now();
    return new Promise((resolve, reject) => {
      const req = https.request({ hostname, path, method: 'GET', headers }, res => {
        let body = '';
        res.on('data', (c: Buffer) => { body += c.toString(); });
        res.on('end', () => {
          const elapsed = Date.now() - t0;
          if (res.statusCode && res.statusCode >= 400) {
            console.warn(`[nordnet:http] HTTP ${res.statusCode} ${hostname}${shortPath} (${elapsed}ms)`);
            reject(new Error(`[nordnet] HTTP ${res.statusCode} from ${path}: ${body.slice(0, 200)}`));
            return;
          }
          console.log(`[nordnet:http] OK ${res.statusCode}     ${hostname}${shortPath} (${elapsed}ms, ${body.length} bytes)`);
          try { resolve(JSON.parse(body)); }
          catch { reject(new Error(`[nordnet] Bad JSON from ${path}`)); }
        });
      });
      req.on('error', (e) => {
        console.warn(`[nordnet:http] ERROR      ${hostname}${shortPath}: ${e.message}`);
        reject(e);
      });
      req.end();
    });
  }

  private buildCookieHeader(csrf: string): string {
    const base = `lang=sv; _csrf=${csrf}; consent_cookie=analytics%2Cfunctional%2Cmarketing%2Cnecessary`;
    return this.sessionId ? `${base}; NNX_SESSION_ID=${this.sessionId}` : base;
  }

  private randomUuid(): string {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }
}
