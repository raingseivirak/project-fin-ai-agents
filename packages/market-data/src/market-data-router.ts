// ─────────────────────────────────────────────────────────────────────────────
// MarketDataRouter — singleton that selects the active adapter based on env
//
// MARKET_DATA_PROVIDER = mock | stooq | polygon | avanza | montrose | nordnet
// Falls back to mock if provider unavailable or not configured.
// ─────────────────────────────────────────────────────────────────────────────

import type { IMarketDataAdapter, Timeframe, MarketDataSubscription, DiscoveryScreenResult, CompanyEvent, CompanyEventType } from './adapter.js';
import type { OHLCV, Quote, OrderBook, NewsItem } from '@finai/shared-types';
import { MockMarketDataAdapter }    from './adapters/mock.js';
import { StooqMarketDataAdapter }   from './adapters/stooq.js';
import { PolygonMarketDataAdapter } from './adapters/polygon.js';
import { AvanzaMarketDataAdapter }  from './adapters/avanza.js';
import { MontroseMarketDataAdapter } from './adapters/montrose.js';
import { NordnetMarketDataAdapter }  from './adapters/nordnet.js';

type Provider = 'mock' | 'stooq' | 'polygon' | 'avanza' | 'montrose' | 'nordnet';

function buildAdapter(provider: Provider): IMarketDataAdapter {
  switch (provider) {
    case 'stooq':   return new StooqMarketDataAdapter();
    case 'polygon':
      try { return new PolygonMarketDataAdapter(); }
      catch { console.warn('[market-data] Polygon init failed — falling back to mock'); return new MockMarketDataAdapter(); }
    case 'avanza':
      try { return new AvanzaMarketDataAdapter(); }
      catch { console.warn('[market-data] Avanza init failed — falling back to mock'); return new MockMarketDataAdapter(); }
    case 'montrose':
      try { return new MontroseMarketDataAdapter(); }
      catch { console.warn('[market-data] Montrose init failed — falling back to mock'); return new MockMarketDataAdapter(); }
    case 'nordnet':
      try { return new NordnetMarketDataAdapter(); }
      catch { console.warn('[market-data] Nordnet init failed — falling back to mock'); return new MockMarketDataAdapter(); }
    default: return new MockMarketDataAdapter();
  }
}

export class MarketDataRouter implements IMarketDataAdapter {
  private static instance: MarketDataRouter | null = null;

  readonly name: string;
  private adapter: IMarketDataAdapter;

  private constructor() {
    const provider = (process.env['MARKET_DATA_PROVIDER'] ?? 'mock') as Provider;
    this.adapter = buildAdapter(provider);
    this.name    = `router(${this.adapter.name})`;
    console.log(`[market-data] Using adapter: ${this.adapter.name}`);
  }

  static getInstance(): MarketDataRouter {
    if (!MarketDataRouter.instance) MarketDataRouter.instance = new MarketDataRouter();
    return MarketDataRouter.instance;
  }

  async getBars(symbol: string, tf: Timeframe, from: Date, to?: Date, limit?: number): Promise<OHLCV[]> {
    const start = Date.now();
    const bars = await this.adapter.getBars(symbol, tf, from, to, limit);
    console.log(`[market-data] getBars  ${symbol} ${tf} → ${bars.length} bars (${Date.now() - start}ms)`);
    return bars;
  }

  async getQuote(symbol: string): Promise<Quote> {
    const start = Date.now();
    const quote = await this.adapter.getQuote(symbol);
    console.log(`[market-data] getQuote ${symbol} → ${quote.last ?? quote.bid} (${Date.now() - start}ms)`);
    return quote;
  }

  async getQuotes(symbols: string[]): Promise<Map<string, Quote>> {
    const start = Date.now();
    const quotes = await this.adapter.getQuotes(symbols);
    console.log(`[market-data] getQuotes [${symbols.join(', ')}] → ${quotes.size} results (${Date.now() - start}ms)`);
    return quotes;
  }

  getOrderBook(symbol: string, depth?: number): Promise<OrderBook> {
    if (this.adapter.getOrderBook) return this.adapter.getOrderBook(symbol, depth);
    return Promise.reject(new Error(`${this.adapter.name} does not support order book`));
  }

  subscribeQuote(symbol: string, onQuote: (q: Quote) => void): Promise<MarketDataSubscription> {
    console.log(`[market-data] subscribeQuote ${symbol}`);
    return this.adapter.subscribeQuote(symbol, onQuote);
  }

  subscribeBar(symbol: string, tf: Timeframe, onBar: (bar: OHLCV) => void): Promise<MarketDataSubscription> {
    if (this.adapter.subscribeBar) {
      console.log(`[market-data] subscribeBar ${symbol} ${tf}`);
      return this.adapter.subscribeBar(symbol, tf, onBar);
    }
    return Promise.reject(new Error(`${this.adapter.name} does not support bar subscriptions`));
  }

  async getNews(symbol: string, limit?: number): Promise<NewsItem[]> {
    if (!this.adapter.getNews) return [];
    const start = Date.now();
    const items = await this.adapter.getNews(symbol, limit);
    console.log(`[market-data] getNews  ${symbol} → ${items.length} items (${Date.now() - start}ms)`);
    return items;
  }

  async healthCheck(): Promise<boolean> {
    const ok = await this.adapter.healthCheck();
    console.log(`[market-data] healthCheck → ${ok ? 'OK' : 'FAILED'}`);
    return ok;
  }

  async getDiscoveryScreen(opts?: {
    factName?: string;
    countryCode?: string;
    additionalFactNames?: string[];
  }): Promise<DiscoveryScreenResult[]> {
    if (!this.adapter.getDiscoveryScreen) {
      console.warn(`[market-data] ${this.adapter.name} does not support discovery screen`);
      return [];
    }
    const start = Date.now();
    const results = await this.adapter.getDiscoveryScreen(opts);
    console.log(`[market-data] getDiscoveryScreen ${opts?.countryCode ?? 'SE'} → ${results.length} instruments (${Date.now() - start}ms)`);
    return results;
  }

  async getCompanyEvents(symbols: string[], opts?: {
    fromDate?:   string;
    toDate?:     string;
    eventTypes?: CompanyEventType[];
    count?:      number;
    direction?:  'Ascending' | 'Descending';
  }): Promise<CompanyEvent[]> {
    if (!this.adapter.getCompanyEvents) {
      console.warn(`[market-data] ${this.adapter.name} does not support company events`);
      return [];
    }
    const start = Date.now();
    const events = await this.adapter.getCompanyEvents(symbols, opts);
    console.log(`[market-data] getCompanyEvents [${symbols.join(',')}] → ${events.length} events (${Date.now() - start}ms)`);
    return events;
  }

  async getCompanyOverview(symbol: string): Promise<import('./adapter.js').CompanyOverview> {
    if (!this.adapter.getCompanyOverview) {
      console.warn(`[market-data] ${this.adapter.name} does not support company overview`);
      return { symbol, companyName: symbol };
    }
    const start = Date.now();
    const overview = await this.adapter.getCompanyOverview(symbol);
    console.log(`[market-data] getCompanyOverview ${symbol} → consensus:${overview.consensus} (${Date.now() - start}ms)`);
    return overview;
  }

  async getFinancialFacts(symbol: string, opts?: {
    factNames?: string[];
    resolution?: 'YEAR' | 'QUARTER';
    totalValues?: number;
    totalEstimates?: number;
  }): Promise<import('./adapter.js').FinancialFact[]> {
    if (!this.adapter.getFinancialFacts) {
      console.warn(`[market-data] ${this.adapter.name} does not support financial facts`);
      return [];
    }
    const start = Date.now();
    const facts = await this.adapter.getFinancialFacts(symbol, opts);
    console.log(`[market-data] getFinancialFacts ${symbol} → ${facts.length} facts (${Date.now() - start}ms)`);
    return facts;
  }

  async getRecentTrades(symbol: string): Promise<import('./adapter.js').RecentTrade[]> {
    if (!this.adapter.getRecentTrades) {
      console.warn(`[market-data] ${this.adapter.name} does not support recent trades`);
      return [];
    }
    const start = Date.now();
    const trades = await this.adapter.getRecentTrades(symbol);
    console.log(`[market-data] getRecentTrades ${symbol} → ${trades.length} trades (${Date.now() - start}ms)`);
    return trades;
  }

  /** Swap adapter at runtime (e.g. during tests) */
  setAdapter(adapter: IMarketDataAdapter): void {
    this.adapter = adapter;
  }

  /**
   * Pre-seed the orderbookId / instrument ID cache on the underlying adapter.
   * Works with Montrose (orderbookId) and Nordnet (instrId). On cold start,
   * the runner calls this with data from the symbol_registry DB.
   */
  seedOrderbookCache(entries: Array<{ symbol: string; orderbookId: number }>): void {
    if ('seedCache' in this.adapter && typeof (this.adapter as any).seedCache === 'function') {
      (this.adapter as any).seedCache(entries);
    }
  }
}
