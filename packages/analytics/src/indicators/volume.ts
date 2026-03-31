// ─────────────────────────────────────────────────────────────────────────────
// Volume Indicators — OBV, Volume Profile
//
// Pure functions: input arrays → output arrays/objects. No side effects.
// ─────────────────────────────────────────────────────────────────────────────

import type { OHLCVInput } from '../index.js';

/**
 * On-Balance Volume (OBV)
 * Cumulative sum of volume: + volume on up closes, - volume on down closes.
 */
export function obv(closes: number[], volumes: number[]): number[] {
  if (closes.length === 0) return [];

  const result: number[] = [volumes[0] ?? 0];

  for (let i = 1; i < closes.length; i++) {
    const vol = volumes[i] ?? 0;
    const prev = result[i - 1]!;

    if (closes[i]! > closes[i - 1]!) {
      result.push(prev + vol);
    } else if (closes[i]! < closes[i - 1]!) {
      result.push(prev - vol);
    } else {
      result.push(prev);
    }
  }

  return result;
}

/**
 * Volume Profile — price level buckets with accumulated volume.
 * Divides the price range into `buckets` levels and accumulates volume
 * at each level based on where the bar's typical price falls.
 */
export interface VolumeProfileLevel {
  priceLevel: number;
  volume: number;
}

export function volumeProfile(
  bars: OHLCVInput[],
  buckets = 20,
): VolumeProfileLevel[] {
  if (bars.length === 0) return [];

  const allHighs = bars.map((b) => b.high);
  const allLows = bars.map((b) => b.low);
  const maxPrice = Math.max(...allHighs);
  const minPrice = Math.min(...allLows);

  if (maxPrice === minPrice) {
    return [{ priceLevel: maxPrice, volume: bars.reduce((s, b) => s + b.volume, 0) }];
  }

  const bucketSize = (maxPrice - minPrice) / buckets;
  const profile = new Array<number>(buckets).fill(0);

  for (const bar of bars) {
    const tp = (bar.high + bar.low + bar.close) / 3;
    const idx = Math.min(
      Math.floor((tp - minPrice) / bucketSize),
      buckets - 1,
    );
    profile[idx]! += bar.volume;
  }

  return profile.map((vol, i) => ({
    priceLevel: parseFloat((minPrice + (i + 0.5) * bucketSize).toFixed(4)),
    volume: vol,
  }));
}

/**
 * Point of Control (POC) — the price level with the highest volume.
 */
export function pointOfControl(bars: OHLCVInput[], buckets = 20): number {
  const profile = volumeProfile(bars, buckets);
  if (profile.length === 0) return 0;

  let maxVol = 0;
  let poc = 0;
  for (const level of profile) {
    if (level.volume > maxVol) {
      maxVol = level.volume;
      poc = level.priceLevel;
    }
  }
  return poc;
}
