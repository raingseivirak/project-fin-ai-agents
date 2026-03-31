/**
 * Unit tests for market-hours utility.
 *
 * Tests the core market-awareness logic that was the source of bugs:
 * - Agents scanning SE stocks when Stockholm was closed
 * - Agents ignoring US stocks when NYSE was open
 *
 * Uses real TradingCalendar (no mocking) — these test actual exchange definitions.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isExchangeOpen, getOpenExchanges } from '../../shared/market-hours.js';

describe('isExchangeOpen', () => {
  // NYSE regular hours: 09:30–16:00 ET (America/New_York)
  // XSTO regular hours: 09:00–17:30 CET (Europe/Stockholm)

  it('returns true for NYSE during regular US trading hours', () => {
    // Wednesday March 25, 2026 at 10:00 AM ET = 14:00 UTC
    const usMarketOpen = new Date('2026-03-25T14:00:00Z');
    expect(isExchangeOpen('XNYS', usMarketOpen)).toBe(true);
  });

  it('returns true for XNAS during regular US trading hours', () => {
    const usMarketOpen = new Date('2026-03-25T15:00:00Z');
    expect(isExchangeOpen('XNAS', usMarketOpen)).toBe(true);
  });

  it('returns true for NYSE during after-hours (16:00-20:00 ET)', () => {
    // Wednesday March 25, 2026 at 5:00 PM ET = 21:00 UTC (within after-hours)
    const afterHours = new Date('2026-03-25T21:00:00Z');
    expect(isExchangeOpen('XNYS', afterHours)).toBe(true);
  });

  it('returns false for NYSE after after-hours close', () => {
    // Wednesday March 25, 2026 at 9:00 PM ET = 01:00 UTC next day
    const afterAllSessions = new Date('2026-03-26T01:00:00Z');
    expect(isExchangeOpen('XNYS', afterAllSessions)).toBe(false);
  });

  it('returns true for NYSE during pre-market', () => {
    // Pre-market: 04:00–09:30 ET. Use 08:00 ET = 12:00 UTC
    const preMarket = new Date('2026-03-25T12:00:00Z');
    expect(isExchangeOpen('XNYS', preMarket)).toBe(true);
  });

  it('returns true for XSTO during Stockholm regular hours', () => {
    // Wednesday March 25, 2026 at 10:00 CET = 09:00 UTC
    const stoOpen = new Date('2026-03-25T09:00:00Z');
    expect(isExchangeOpen('XSTO', stoOpen)).toBe(true);
  });

  it('returns false for XSTO after Stockholm close', () => {
    // 17:30 CET = 16:30 UTC (March, CET = UTC+1)
    const stoClosed = new Date('2026-03-25T17:00:00Z');
    expect(isExchangeOpen('XSTO', stoClosed)).toBe(false);
  });

  it('returns false for XSTO on weekends', () => {
    // Saturday March 28, 2026
    const saturday = new Date('2026-03-28T10:00:00Z');
    expect(isExchangeOpen('XSTO', saturday)).toBe(false);
  });

  // The key real-world scenario: US open but SE closed
  it('correctly identifies US open while SE is closed (afternoon UTC)', () => {
    // 18:00 UTC = 19:00 CET (after STO close) but 14:00 ET (during NYSE regular)
    const afternoonUtc = new Date('2026-03-25T18:00:00Z');
    expect(isExchangeOpen('XNYS', afternoonUtc)).toBe(true);
    expect(isExchangeOpen('XSTO', afternoonUtc)).toBe(false);
  });

  // Inverse: SE open but US not yet open (early morning UTC)
  it('correctly identifies SE open while US is still pre-market (morning UTC)', () => {
    // 09:30 UTC = 10:30 CET (STO regular) but 05:30 ET (US pre-market)
    const morningUtc = new Date('2026-03-25T09:30:00Z');
    expect(isExchangeOpen('XSTO', morningUtc)).toBe(true);
    // US is in pre-market so isExchangeOpen returns true (pre_market counts)
    expect(isExchangeOpen('XNYS', morningUtc)).toBe(true);
  });

  // Country code aliases
  it('maps country code "US" to XNYS', () => {
    const usOpen = new Date('2026-03-25T15:00:00Z');
    expect(isExchangeOpen('US', usOpen)).toBe(true);
  });

  it('maps country code "SE" to XSTO', () => {
    const seOpen = new Date('2026-03-25T10:00:00Z');
    expect(isExchangeOpen('SE', seOpen)).toBe(true);
  });

  // Unknown exchange — should return true (safe default)
  it('returns true for unknown exchange codes', () => {
    expect(isExchangeOpen('UNKNOWN_EXCHANGE')).toBe(true);
  });

  // Case insensitive
  it('handles lowercase exchange codes', () => {
    const usOpen = new Date('2026-03-25T15:00:00Z');
    expect(isExchangeOpen('xnys', usOpen)).toBe(true);
  });
});

describe('getOpenExchanges', () => {
  const originalEnv = process.env['ACTIVE_EXCHANGES'];

  beforeEach(() => {
    process.env['ACTIVE_EXCHANGES'] = 'XSTO,XNYS';
  });

  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env['ACTIVE_EXCHANGES'] = originalEnv;
    } else {
      delete process.env['ACTIVE_EXCHANGES'];
    }
  });

  it('returns only open exchanges from ACTIVE_EXCHANGES', () => {
    // 18:00 UTC: XNYS open (14:00 ET), XSTO closed (19:00 CET)
    const afternoonUtc = new Date('2026-03-25T18:00:00Z');
    const open = getOpenExchanges(afternoonUtc);
    expect(open).toContain('XNYS');
    expect(open).not.toContain('XSTO');
  });

  it('returns both when both are open', () => {
    // 14:00 UTC: XNYS open (10:00 ET), XSTO open (15:00 CET)
    const bothOpen = new Date('2026-03-25T14:00:00Z');
    const open = getOpenExchanges(bothOpen);
    expect(open).toContain('XNYS');
    expect(open).toContain('XSTO');
  });

  it('returns empty array when all markets are closed', () => {
    // Saturday 10:00 UTC
    const weekend = new Date('2026-03-28T10:00:00Z');
    const open = getOpenExchanges(weekend);
    expect(open).toHaveLength(0);
  });

  it('defaults to XSTO when ACTIVE_EXCHANGES is not set', () => {
    delete process.env['ACTIVE_EXCHANGES'];
    // During Stockholm hours
    const stoOpen = new Date('2026-03-25T10:00:00Z');
    const open = getOpenExchanges(stoOpen);
    expect(open).toContain('XSTO');
  });
});
