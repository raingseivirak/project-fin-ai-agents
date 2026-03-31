/**
 * Market quote fixtures for tests.
 */

import type { Quote } from '@finai/shared-types';

export const QUOTES: Record<string, Quote> = {
  AAPL: {
    symbol: 'AAPL', bid: 178.50, ask: 178.75, last: 178.62,
    volume: 52_000_000, timestamp: new Date('2026-03-27T14:30:00Z'),
  },
  MSFT: {
    symbol: 'MSFT', bid: 415.20, ask: 415.50, last: 415.35,
    volume: 18_000_000, timestamp: new Date('2026-03-27T14:30:00Z'),
  },
  XOM: {
    symbol: 'XOM', bid: 112.80, ask: 113.10, last: 112.95,
    volume: 11_000_000, timestamp: new Date('2026-03-27T14:30:00Z'),
  },
  'ERIC-B': {
    symbol: 'ERIC-B', bid: 82.50, ask: 82.80, last: 82.65,
    volume: 3_200_000, timestamp: new Date('2026-03-27T09:30:00Z'),
  },
  'VOLV-B': {
    symbol: 'VOLV-B', bid: 265.00, ask: 265.40, last: 265.20,
    volume: 2_800_000, timestamp: new Date('2026-03-27T09:30:00Z'),
  },
  'ESSITY-A': {
    symbol: 'ESSITY-A', bid: 290.50, ask: 291.00, last: 290.75,
    volume: 1_500_000, timestamp: new Date('2026-03-27T09:30:00Z'),
  },
};

/** US-only quotes */
export const US_QUOTES = Object.fromEntries(
  Object.entries(QUOTES).filter(([k]) => ['AAPL', 'MSFT', 'XOM'].includes(k)),
);

/** SE-only quotes */
export const SE_QUOTES = Object.fromEntries(
  Object.entries(QUOTES).filter(([k]) => ['ERIC-B', 'VOLV-B', 'ESSITY-A'].includes(k)),
);
