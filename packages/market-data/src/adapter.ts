// ─────────────────────────────────────────────────────────────────────────────
// IMarketDataAdapter — pluggable market data interface
//
// Implementations: Mock | Stooq | Polygon | TwelveData | Avanza
// ─────────────────────────────────────────────────────────────────────────────

import type { OHLCV, Quote, OrderBook, NewsItem } from '@finai/shared-types';

export type Timeframe = '1m' | '5m' | '15m' | '30m' | '1h' | '4h' | '1d' | '1w';

export interface MarketDataSubscription {
  unsubscribe(): void;
}

export interface IMarketDataAdapter {
  readonly name: string;

  /** Fetch historical OHLCV bars */
  getBars(
    symbol:    string,
    timeframe: Timeframe,
    from:      Date,
    to?:       Date,
    limit?:    number
  ): Promise<OHLCV[]>;

  /** Get latest quote (bid/ask/last) */
  getQuote(symbol: string): Promise<Quote>;

  /** Get multiple quotes in one call */
  getQuotes(symbols: string[]): Promise<Map<string, Quote>>;

  /** Get order book depth (optional — not all adapters support this) */
  getOrderBook?(symbol: string, depth?: number): Promise<OrderBook>;

  /** Subscribe to real-time quotes */
  subscribeQuote(
    symbol:   string,
    onQuote:  (quote: Quote) => void
  ): Promise<MarketDataSubscription>;

  /** Subscribe to real-time bars (closes each candle period) */
  subscribeBar?(
    symbol:    string,
    timeframe: Timeframe,
    onBar:     (bar: OHLCV) => void
  ): Promise<MarketDataSubscription>;

  /** Fetch recent news for a symbol */
  getNews?(symbol: string, limit?: number): Promise<NewsItem[]>;

  /** Verify connection / API key */
  healthCheck(): Promise<boolean>;

  /**
   * Screen the market universe — returns ranked instruments with performance metrics.
   * Only available on adapters that support discovery (Montrose, Avanza).
   */
  getDiscoveryScreen?(opts?: {
    factName?: string;            // sort metric: MKT_VAL | PERFORMANCE_YTD (NOT PERFORMANCE_1D as primary)
    countryCode?: string;         // SE | US | DK | FI | NO | GB ...
    additionalFactNames?: string[];
  }): Promise<DiscoveryScreenResult[]>;

  /**
   * Fetch upcoming/past company events (earnings, quarterly reports).
   * Takes symbols — adapter resolves to orderbookIds internally.
   */
  getCompanyEvents?(symbols: string[], opts?: {
    fromDate?:   string;   // YYYY-MM-DD, default today
    toDate?:     string;   // YYYY-MM-DD, default +6 months
    eventTypes?: CompanyEventType[];
    count?:      number;
    direction?:  'Ascending' | 'Descending';
  }): Promise<CompanyEvent[]>;

  /**
   * Get analyst consensus, target price, description and key ratios.
   * Only available on adapters that support it (Montrose).
   */
  getCompanyOverview?(symbol: string): Promise<CompanyOverview>;

  /**
   * Get historical financial facts (revenue, margins, EPS, EBITDA, etc.)
   * with actuals and analyst estimates.
   */
  getFinancialFacts?(symbol: string, opts?: {
    factNames?:      string[];   // SALES | OPER_MGN | EPS_BASIC | DPS | EBITDA_OPER | ENTRPR_VAL_EBIT_OPER
    resolution?:     'YEAR' | 'QUARTER';
    totalValues?:    number;     // number of historical periods
    totalEstimates?: number;     // number of forward estimate periods
  }): Promise<FinancialFact[]>;

  /**
   * Get recent individual trades (tape) for a symbol.
   */
  getRecentTrades?(symbol: string): Promise<RecentTrade[]>;
}

export interface CompanyOverview {
  symbol:           string;
  companyName:      string;
  description?:     string;
  consensus?:       string;   // OVERWEIGHT | UNDERWEIGHT | NEUTRAL | etc.
  targetPrice?:     number;
  targetCurrency?:  string;
  pe?:              number;
  divYield?:        number;   // fraction e.g. 0.025 = 2.5%
  marketCap?:       number;   // in millions
}

export interface FinancialFact {
  factName:   string;   // SALES | OPER_MGN | EPS_BASIC | ...
  unit:       string;   // CURRENCY | PERCENT | AMOUNT
  currency?:  string;
  periods:    Array<{
    date:       string;   // YYYY-MM-DD (period end)
    value:      number;
    isEstimate: boolean;
  }>;
}

export interface RecentTrade {
  timestamp:  Date;
  price:      number;
  volume:     number;
  buyer?:     string;
  seller?:    string;
}

export type CompanyEventType =
  | 'Quarterly'      // confirmed working
  | 'QuarterlyLink'  // confirmed working
  | string;          // other types may exist — pass as string

export interface CompanyEvent {
  orderbookId:  number;
  eventId:      string;
  typeOfEvent:  CompanyEventType | string;
  title:        string;
  date:         string;        // YYYY-MM-DD
  timestamp?:   Date;
  projected:    boolean;       // true = estimated date, not confirmed
  url?:         string;        // PDF / press release link
  webcastUrl?:  string;
  fiscalPeriod?: string;       // "1" | "2" | "3" | "4"
  fiscalYear?:  number;
}

/** Normalised result from a market-wide discovery screen */
export interface DiscoveryScreenResult {
  orderbookId:     number;
  symbol:          string;   // ticker
  name:            string;   // company name
  countryCode:     string;
  currency?:       string;   // SEK, USD, EUR, etc.
  performance1d?:  number;   // fraction e.g. 0.032 = +3.2%
  performanceYtd?: number;   // fraction
  performance1y?:  number;   // fraction
  marketCap?:      number;   // in local currency (millions)
  volume?:         number;
  features?:       string[]; // BUYABLE, SELLABLE, FACTSET_ENABLED, AI_NEWS_SUMMARY
}
