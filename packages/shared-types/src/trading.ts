// ─────────────────────────────────────────────────────────────────────────────
// Trading domain types
// ─────────────────────────────────────────────────────────────────────────────

// ── Currency / FX ─────────────────────────────────────────────────────────────

export type Currency = 'USD' | 'SEK' | 'EUR' | 'GBP' | 'NOK' | 'DKK';

export interface FXRate {
  base:      Currency;
  quote:     Currency;
  rate:      number;
  fetchedAt: Date;
}

// ── Exchange / Symbol ─────────────────────────────────────────────────────────

/** Exchange MIC codes we support */
export type ExchangeCode =
  | 'XNYS'   // NYSE
  | 'XNAS'   // Nasdaq US
  | 'XSTO'   // Nasdaq Stockholm
  | 'XNGM'   // NGM (Nordic SME)
  | 'XOSE'   // Oslo Børs
  | 'XCSE';  // Copenhagen

export interface SymbolInfo {
  symbol:      string;          // e.g. "ERIC-B" or "AAPL"
  name:        string;
  exchange:    ExchangeCode;
  currency:    Currency;
  sector?:     string;
  industry?:   string;
  aliases:     string[];        // alternative tickers / ISIN / orderbookId
  orderbookId?: number;         // Montrose / Avanza integer ID
  isin?:       string;
}

// ── Orders ────────────────────────────────────────────────────────────────────

export type OrderSide   = 'BUY' | 'SELL';
export type OrderType   = 'MARKET' | 'LIMIT' | 'STOP' | 'STOP_LIMIT';
export type OrderStatus = 'PENDING' | 'PARTIAL' | 'FILLED' | 'CANCELLED' | 'REJECTED';

export interface OrderRequest {
  symbol:      string;
  side:        OrderSide;
  type:        OrderType;
  quantity:    number;
  limitPrice?: number;
  stopPrice?:  number;
  currency?:   Currency;
  /** Client-side reference ID for deduplication */
  clientRef?:  string;
  /** Which goal / context this order belongs to */
  goalId?:     string;
}

export interface OrderResult {
  orderId:     string;
  symbol:      string;
  side:        OrderSide;
  type:        OrderType;
  quantity:    number;
  filledQty?:  number;
  fillPrice?:  number;
  status:      OrderStatus;
  currency?:   Currency;
  filledAt?:   Date;
  error?:      string;
  clientRef?:  string;
  goalId?:     string;
}

// ── Positions ─────────────────────────────────────────────────────────────────

export interface Position {
  symbol:        string;
  exchange?:     ExchangeCode;
  quantity:      number;
  avgEntryPrice: number;
  currentPrice:  number;
  marketValue:   number;
  unrealisedPnl: number;
  unrealisedPct: number;
  currency:      Currency;
  openedAt?:     Date;
  goalId?:       string;
}

// ── Trades ────────────────────────────────────────────────────────────────────

export type TradeStatus = 'OPEN' | 'CLOSED' | 'PARTIAL';

export interface Trade {
  id:               string;
  symbol:           string;
  goalId?:          string;
  status:           TradeStatus;
  side:             OrderSide;
  quantity:         number;
  avgEntryPrice:    number;
  avgExitPrice?:    number;
  realisedPnl?:     number;
  realisedPct?:     number;
  currency:         Currency;
  /** Staged entry tranches */
  entryTranches:    TradeTranche[];
  /** Staged exit tranches */
  exitTranches:     TradeTranche[];
  /** Combined multi-tranche P&L */
  compositePnl?:    number;
  stopPrice?:       number;
  targetPrice?:     number;
  trailingStopPct?: number;
  /** Original thesis for thesis-validator to check against */
  thesis?:          string;
  /** Planned exit conditions (for transparency) */
  exitPlan?:        ExitPlan;
  openedAt?:        Date;
  closedAt?:        Date;
  maxDrawdownPct?:  number;
  evaluation?:      TradeEvaluation;
}

export interface TradeTranche {
  orderId:   string;
  quantity:  number;
  price:     number;
  filledAt:  Date;
  pct:       number;   // percentage of total position this tranche represents
}

export interface ExitPlan {
  stopPrice:      number;
  targetPrice?:   number;
  trailingStopPct?: number;
  /** "scale out 50% at target, hold rest for runner" */
  exitStrategy:   string;
  /** If true, reduce before earnings event */
  reduceBeforeEarnings: boolean;
  /** If true, close before overnight */
  exitBeforeClose: boolean;
}

export interface TradeEvaluation {
  id:               string;
  tradeId:          string;
  researchQuality:  number;   // 0–10
  signalQuality:    number;
  riskDiscipline:   number;
  executionQuality: number;
  overallScore:     number;
  lessons:          string[];
  evaluatedAt:      Date;
}

// ── Portfolio ─────────────────────────────────────────────────────────────────

export interface PortfolioSnapshot {
  timestamp:    Date;
  totalValue:   number;
  cashBalance:  number;
  investedValue:number;
  dailyPnl:     number;
  dailyPnlPct:  number;
  totalPnl:     number;
  currency:     Currency;
  positions:    Position[];
  drawdownPct:  number;
  peakValue:    number;
}

// ── Signals ───────────────────────────────────────────────────────────────────

export type SignalDirection = 'LONG' | 'SHORT' | 'NEUTRAL';
export type SignalTimeframe = '1m' | '5m' | '15m' | '1h' | '4h' | '1d' | '1w';

export interface Signal {
  id:               string;
  symbol:           string;
  direction:        SignalDirection;
  confidence:       number;         // 0–1
  timeframe:        SignalTimeframe;
  entryPrice?:      number;
  stopPrice?:       number;
  targetPrice?:     number;
  rationale:        string;
  technicalDetails: string;
  indicators:       Record<string, number | string>;
  goalId?:          string;
  generatedAt:      Date;
  expiresAt?:       Date;
}

// ── Market Data ───────────────────────────────────────────────────────────────

export interface OHLCV {
  symbol:    string;
  timestamp: Date;
  open:      number;
  high:      number;
  low:       number;
  close:     number;
  volume:    number;
}

export interface Quote {
  symbol:    string;
  bid:       number;
  ask:       number;
  last:      number;
  volume:    number;
  timestamp: Date;
}

export interface OrderBookLevel {
  price:    number;
  quantity: number;
}

export interface OrderBook {
  symbol:    string;
  bids:      OrderBookLevel[];
  asks:      OrderBookLevel[];
  timestamp: Date;
}

// ── News / Social ─────────────────────────────────────────────────────────────

export interface NewsItem {
  id:        string;
  headline:  string;
  summary:   string;
  source:    string;
  symbols:   string[];
  sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  score:     number;   // -1 to +1
  url?:      string;
  publishedAt: Date;
}

export interface SocialSentiment {
  symbol:        string;
  source:        'shareville' | 'avanza' | 'telegram' | 'fi_shorts';
  longPct?:      number;
  shortPct?:     number;
  shortFloatPct?: number;
  velocity:      number;   // change rate
  topInvestors?: string[];
  fetchedAt:     Date;
}

// ── Alert ─────────────────────────────────────────────────────────────────────

export type AlertSeverity = 'INFO' | 'WARNING' | 'CRITICAL';

export interface Alert {
  id:        string;
  severity:  AlertSeverity;
  title:     string;
  message:   string;
  symbol?:   string;
  goalId?:   string;
  source:    string;
  createdAt: Date;
  readAt?:   Date;
}
