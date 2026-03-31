// ─────────────────────────────────────────────────────────────────────────────
// Volatility Indicators — Bollinger Bands, ATR
//
// Pure functions: input arrays → output arrays/objects. No side effects.
// ─────────────────────────────────────────────────────────────────────────────

import type { OHLCVInput } from '../index.js';

/**
 * Bollinger Bands
 * Returns upper, middle (SMA), and lower bands.
 * First `period - 1` values are 0.
 */
export interface BollingerBandsResult {
  upper: number[];
  middle: number[];
  lower: number[];
}

export function bollingerBands(
  closes: number[],
  period = 20,
  stdDevMultiplier = 2,
): BollingerBandsResult {
  const upper: number[] = [];
  const middle: number[] = [];
  const lower: number[] = [];

  for (let i = 0; i < closes.length; i++) {
    if (i < period - 1) {
      upper.push(0);
      middle.push(0);
      lower.push(0);
      continue;
    }

    const slice = closes.slice(i - period + 1, i + 1);
    const mean = slice.reduce((a, b) => a + b, 0) / period;
    const variance = slice.reduce((s, v) => s + (v - mean) ** 2, 0) / period;
    const std = Math.sqrt(variance);

    middle.push(mean);
    upper.push(mean + stdDevMultiplier * std);
    lower.push(mean - stdDevMultiplier * std);
  }

  return { upper, middle, lower };
}

/**
 * Average True Range
 * Returns array of ATR values. First `period` values use simple averaging.
 */
export function atr(bars: OHLCVInput[], period = 14): number[] {
  if (bars.length === 0) return [];

  const trueRanges: number[] = [bars[0]!.high - bars[0]!.low];

  for (let i = 1; i < bars.length; i++) {
    const high = bars[i]!.high;
    const low = bars[i]!.low;
    const prevClose = bars[i - 1]!.close;

    const tr = Math.max(
      high - low,
      Math.abs(high - prevClose),
      Math.abs(low - prevClose),
    );
    trueRanges.push(tr);
  }

  // Wilder's smoothing for ATR
  const result: number[] = [];

  // First ATR value = simple average of first `period` true ranges
  if (trueRanges.length < period) {
    const avg = trueRanges.reduce((a, b) => a + b, 0) / trueRanges.length;
    return trueRanges.map(() => avg);
  }

  let atrVal = trueRanges.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = 0; i < period; i++) {
    result.push(atrVal);
  }

  for (let i = period; i < trueRanges.length; i++) {
    atrVal = (atrVal * (period - 1) + trueRanges[i]!) / period;
    result.push(atrVal);
  }

  return result;
}
