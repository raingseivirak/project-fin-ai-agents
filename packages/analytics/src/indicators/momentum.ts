// ─────────────────────────────────────────────────────────────────────────────
// Momentum Indicators — RSI, MACD, Stochastic
//
// Pure functions: input arrays → output arrays/objects. No side effects.
// ─────────────────────────────────────────────────────────────────────────────

import { ema } from './trend.js';

/**
 * Relative Strength Index (Wilder's smoothing)
 * Returns array of same length as input; first `period` values default to 50.
 */
export function rsi(closes: number[], period = 14): number[] {
  if (period <= 0) throw new Error('RSI period must be > 0');
  if (closes.length <= period) {
    return new Array(closes.length).fill(50);
  }

  const result: number[] = new Array(period).fill(50);
  let avgGain = 0;
  let avgLoss = 0;

  // Seed with first `period` changes
  for (let i = 1; i <= period; i++) {
    const diff = closes[i]! - closes[i - 1]!;
    if (diff >= 0) avgGain += diff;
    else avgLoss -= diff;
  }
  avgGain /= period;
  avgLoss /= period;

  // Wilder's smoothing for remaining values
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i]! - closes[i - 1]!;
    avgGain = (avgGain * (period - 1) + (diff >= 0 ? diff : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (diff < 0 ? -diff : 0)) / period;
    const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
    result.push(100 - 100 / (1 + rs));
  }

  return result;
}

/**
 * MACD (Moving Average Convergence Divergence)
 */
export interface MACDResult {
  macdLine: number[];
  signalLine: number[];
  histogram: number[];
}

export function macd(
  closes: number[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9,
): MACDResult {
  const emaFast = ema(closes, fastPeriod);
  const emaSlow = ema(closes, slowPeriod);
  const macdLine = emaFast.map((v, i) => v - emaSlow[i]!);

  // Signal line: EMA of the MACD line (starting after slowPeriod converges)
  const signalInput = macdLine.slice(slowPeriod - 1);
  const signalRaw = ema(signalInput, signalPeriod);
  const signalLine = new Array(slowPeriod - 1).fill(0).concat(signalRaw);

  const histogram = macdLine.map((v, i) => v - signalLine[i]!);

  return { macdLine, signalLine, histogram };
}

/**
 * Stochastic Oscillator (%K and %D)
 * Returns %K (fast) and %D (slow = SMA of %K).
 */
export interface StochasticResult {
  k: number[];
  d: number[];
}

export function stochastic(
  highs: number[],
  lows: number[],
  closes: number[],
  kPeriod = 14,
  dPeriod = 3,
): StochasticResult {
  const k: number[] = [];
  const d: number[] = [];

  for (let i = 0; i < closes.length; i++) {
    if (i < kPeriod - 1) {
      k.push(50); // Default
      d.push(50);
      continue;
    }

    const sliceHighs = highs.slice(i - kPeriod + 1, i + 1);
    const sliceLows = lows.slice(i - kPeriod + 1, i + 1);
    const hh = Math.max(...sliceHighs);
    const ll = Math.min(...sliceLows);

    const kVal = hh === ll ? 50 : ((closes[i]! - ll) / (hh - ll)) * 100;
    k.push(kVal);

    // %D = SMA of last dPeriod %K values
    if (k.length >= dPeriod) {
      const kSlice = k.slice(-dPeriod);
      d.push(kSlice.reduce((a, b) => a + b, 0) / dPeriod);
    } else {
      d.push(kVal);
    }
  }

  return { k, d };
}
