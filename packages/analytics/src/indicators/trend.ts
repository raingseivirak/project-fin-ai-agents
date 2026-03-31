// ─────────────────────────────────────────────────────────────────────────────
// Trend Indicators — SMA, EMA, VWAP
//
// Pure functions: input arrays → output arrays/numbers. No side effects.
// ─────────────────────────────────────────────────────────────────────────────

import type { OHLCVInput } from '../index.js';

/**
 * Simple Moving Average
 * Returns array of same length as input; first `period - 1` values are NaN.
 */
export function sma(values: number[], period: number): number[] {
  if (period <= 0) throw new Error('SMA period must be > 0');
  const result: number[] = [];
  let sum = 0;

  for (let i = 0; i < values.length; i++) {
    sum += values[i]!;
    if (i >= period) {
      sum -= values[i - period]!;
    }
    if (i < period - 1) {
      result.push(NaN);
    } else {
      result.push(sum / period);
    }
  }

  return result;
}

/**
 * Exponential Moving Average
 * Returns array of same length as input.
 * First value is seeded with the input's first value.
 */
export function ema(values: number[], period: number): number[] {
  if (period <= 0) throw new Error('EMA period must be > 0');
  if (values.length === 0) return [];

  const k = 2 / (period + 1);
  const result: number[] = [values[0]!];

  for (let i = 1; i < values.length; i++) {
    result.push(values[i]! * k + result[i - 1]! * (1 - k));
  }

  return result;
}

/**
 * Volume-Weighted Average Price
 * Computes VWAP over the entire bar array (typically one intraday session).
 */
export function vwap(bars: OHLCVInput[]): number {
  let cumulativeTPV = 0;
  let cumulativeVol = 0;

  for (const b of bars) {
    const tp = (b.high + b.low + b.close) / 3;
    cumulativeTPV += tp * b.volume;
    cumulativeVol += b.volume;
  }

  return cumulativeVol > 0 ? cumulativeTPV / cumulativeVol : 0;
}

/**
 * Running VWAP — returns an array of VWAP values, one per bar,
 * accumulating from the first bar.
 */
export function vwapSeries(bars: OHLCVInput[]): number[] {
  const result: number[] = [];
  let cumulativeTPV = 0;
  let cumulativeVol = 0;

  for (const b of bars) {
    const tp = (b.high + b.low + b.close) / 3;
    cumulativeTPV += tp * b.volume;
    cumulativeVol += b.volume;
    result.push(cumulativeVol > 0 ? cumulativeTPV / cumulativeVol : 0);
  }

  return result;
}
