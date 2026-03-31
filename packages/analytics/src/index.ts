// ─────────────────────────────────────────────────────────────────────────────
// @finai/analytics — pure-function technical analysis and risk metrics
// ─────────────────────────────────────────────────────────────────────────────

// ── OHLCV input type (no external dependencies) ────────────────────────────

export interface OHLCVInput {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  timestamp?: Date;
}

// ── Trend Indicators ───────────────────────────────────────────────────────

export { sma, ema, vwap, vwapSeries } from './indicators/trend.js';

// ── Momentum Indicators ────────────────────────────────────────────────────

export { rsi, macd, stochastic } from './indicators/momentum.js';
export type { MACDResult, StochasticResult } from './indicators/momentum.js';

// ── Volatility Indicators ──────────────────────────────────────────────────

export { bollingerBands, atr } from './indicators/volatility.js';
export type { BollingerBandsResult } from './indicators/volatility.js';

// ── Volume Indicators ──────────────────────────────────────────────────────

export { obv, volumeProfile, pointOfControl } from './indicators/volume.js';
export type { VolumeProfileLevel } from './indicators/volume.js';

// ── Short Interest Indicators ────────────────────────────────────────────

export {
  calculateSqueezeScore,
  calculateDaysToCover,
  isSqueezeCandidate,
} from './indicators/short-interest.js';

// ── Order Book Indicators ───────────────────────────────────────────────

export {
  calculateBidAskImbalance,
  calculateSpread,
  detectLargeOrders,
} from './indicators/order-book.js';
export type {
  BookLevel,
  SpreadResult,
  LargeOrderDetection,
} from './indicators/order-book.js';

// ── Risk Metrics ───────────────────────────────────────────────────────────

export {
  maxDrawdown,
  drawdownAnalysis,
  sharpeRatio,
  sortinoRatio,
  profitFactor,
} from './risk/metrics.js';
export type { DrawdownInfo } from './risk/metrics.js';

// ── P&L Calculations ────────────────────────────────────────────────────────

export { calculateCompositePnl } from './risk/pnl.js';
export type { TrancheEntry, TranchePnL } from './risk/pnl.js';

// ── Position Sizing ────────────────────────────────────────────────────────

export {
  kellyCriterion,
  halfKelly,
  fixedFractional,
  maxSharesByPositionLimit,
} from './risk/position-sizing.js';
export type { FixedFractionalResult } from './risk/position-sizing.js';
