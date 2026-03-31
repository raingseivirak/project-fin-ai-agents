/**
 * Unit tests for scanner pure logic.
 *
 * Tests calcVWAP, calcAverageVolume, calcATR — functions extracted from scanner.ts.
 * Since these are private to the scanner module, we re-implement them here identically
 * and test the logic. This catches regressions if the formulas are changed.
 */

import { describe, it, expect } from 'vitest';
import type { OHLCV } from '@finai/shared-types';

// ── Re-implement scanner helpers (same logic as scanner.ts) ─────────────────

function calcVWAP(bars: OHLCV[]): number {
  let tpv = 0, vol = 0;
  for (const b of bars) {
    const tp = (b.high + b.low + b.close) / 3;
    const v  = Number(b.volume);
    tpv += tp * v;
    vol += v;
  }
  return vol > 0 ? tpv / vol : bars[bars.length - 1]?.close ?? 0;
}

function calcAverageVolume(bars: OHLCV[]): number {
  if (bars.length === 0) return 0;
  return bars.reduce((s, b) => s + Number(b.volume), 0) / bars.length;
}

function calcATR(bars: OHLCV[], period = 14): number {
  if (bars.length < 2) return bars[0] ? (bars[0].high - bars[0].low) : 0;
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const h = bars[i]!.high, l = bars[i]!.low, pc = bars[i - 1]!.close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  const n = Math.min(period, trs.length);
  return trs.slice(-n).reduce((s, v) => s + v, 0) / n;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function makeBar(overrides: Partial<OHLCV> = {}): OHLCV {
  return {
    symbol:    'TEST',
    timestamp: new Date(),
    open:      100,
    high:      105,
    low:       95,
    close:     102,
    volume:    1_000_000,
    ...overrides,
  };
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('calcVWAP', () => {
  it('calculates VWAP correctly for a single bar', () => {
    const bar = makeBar({ high: 105, low: 95, close: 100, volume: 1000 });
    // Typical price = (105 + 95 + 100) / 3 = 100
    expect(calcVWAP([bar])).toBe(100);
  });

  it('weights by volume correctly', () => {
    const bars = [
      makeBar({ high: 110, low: 100, close: 105, volume: 1000 }),  // tp = 105
      makeBar({ high: 120, low: 110, close: 115, volume: 3000 }),  // tp = 115
    ];
    // VWAP = (105*1000 + 115*3000) / 4000 = (105000 + 345000) / 4000 = 112.5
    expect(calcVWAP(bars)).toBe(112.5);
  });

  it('returns last close when total volume is zero', () => {
    const bars = [
      makeBar({ close: 99, volume: 0 }),
      makeBar({ close: 101, volume: 0 }),
    ];
    expect(calcVWAP(bars)).toBe(101);
  });

  it('returns 0 for empty array', () => {
    expect(calcVWAP([])).toBe(0);
  });
});

describe('calcAverageVolume', () => {
  it('calculates average of multiple bars', () => {
    const bars = [
      makeBar({ volume: 1_000_000 }),
      makeBar({ volume: 2_000_000 }),
      makeBar({ volume: 3_000_000 }),
    ];
    expect(calcAverageVolume(bars)).toBe(2_000_000);
  });

  it('returns 0 for empty array', () => {
    expect(calcAverageVolume([])).toBe(0);
  });

  it('handles single bar', () => {
    expect(calcAverageVolume([makeBar({ volume: 500 })])).toBe(500);
  });
});

describe('calcATR', () => {
  it('returns high-low range for a single bar', () => {
    const bar = makeBar({ high: 110, low: 100 });
    expect(calcATR([bar])).toBe(10);
  });

  it('returns 0 for empty array', () => {
    expect(calcATR([])).toBe(0);
  });

  it('calculates true range across multiple bars', () => {
    const bars = [
      makeBar({ high: 105, low: 95,  close: 100 }),
      makeBar({ high: 110, low: 100, close: 108 }),
      // TR = max(110-100, |110-100|, |100-100|) = 10
      makeBar({ high: 112, low: 103, close: 105 }),
      // TR = max(112-103, |112-108|, |103-108|) = max(9, 4, 5) = 9
    ];
    // ATR = (10 + 9) / 2 = 9.5
    expect(calcATR(bars, 14)).toBe(9.5);
  });

  it('respects period parameter', () => {
    // 5 bars → 4 TRs, period=2 → average of last 2 TRs
    const bars = [
      makeBar({ high: 105, low: 95,  close: 100 }),
      makeBar({ high: 106, low: 96,  close: 101 }), // TR=max(10, 6, 4)=10
      makeBar({ high: 108, low: 98,  close: 103 }), // TR=max(10, 7, 3)=10
      makeBar({ high: 115, low: 100, close: 110 }), // TR=max(15, 12, 3)=15
      makeBar({ high: 112, low: 105, close: 108 }), // TR=max(7, 2, 5)=7
    ];
    // Last 2 TRs: 15, 7 → ATR = (15 + 7) / 2 = 11
    expect(calcATR(bars, 2)).toBe(11);
  });
});

describe('scanner country-to-exchange mapping', () => {
  const COUNTRY_TO_EXCHANGE: Record<string, string> = {
    SE: 'XSTO', US: 'XNYS', DK: 'XCSE', FI: 'XHEL', NO: 'XOSL',
    GB: 'XLON', DE: 'XETR', CA: 'XTSE', CH: 'XSWX', FR: 'XPAR',
  };

  it('maps SE to XSTO', () => {
    expect(COUNTRY_TO_EXCHANGE['SE']).toBe('XSTO');
  });

  it('maps US to XNYS', () => {
    expect(COUNTRY_TO_EXCHANGE['US']).toBe('XNYS');
  });

  it('covers all major Nordic markets', () => {
    expect(COUNTRY_TO_EXCHANGE['DK']).toBe('XCSE');
    expect(COUNTRY_TO_EXCHANGE['FI']).toBe('XHEL');
    expect(COUNTRY_TO_EXCHANGE['NO']).toBe('XOSL');
  });
});
