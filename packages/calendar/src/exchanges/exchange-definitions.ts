// ─────────────────────────────────────────────────────────────────────────────
// Exchange definitions — trading hours, timezone, holidays
// ─────────────────────────────────────────────────────────────────────────────

import type { ExchangeCode } from '@finai/shared-types';

export interface ExchangeDef {
  code:          ExchangeCode;
  name:          string;
  timezone:      string;   // IANA tz
  /** Regular session open/close in local exchange time (HH:MM) */
  regularOpen:   string;
  regularClose:  string;
  /** Pre-market window in local time */
  preMarketOpen?:  string;
  preMarketClose?: string;
  /** After-hours window in local time */
  afterHoursOpen?:  string;
  afterHoursClose?: string;
  /** ISO dates of closures for current year (YYYY-MM-DD) */
  holidays: string[];
}

// Public holidays — update annually.
// US holidays 2026 (approx NYSE schedule)
const US_HOLIDAYS_2026 = [
  '2026-01-01', // New Year's Day
  '2026-01-19', // MLK Jr Day
  '2026-02-16', // Presidents' Day
  '2026-04-03', // Good Friday
  '2026-05-25', // Memorial Day
  '2026-06-19', // Juneteenth
  '2026-07-03', // Independence Day (observed)
  '2026-09-07', // Labor Day
  '2026-11-26', // Thanksgiving
  '2026-11-27', // Day after Thanksgiving (early close, simplified as full close)
  '2026-12-25', // Christmas
];

// Swedish/Nasdaq Stockholm holidays 2026
const XSTO_HOLIDAYS_2026 = [
  '2026-01-01', // New Year's Day
  '2026-01-06', // Epiphany
  '2026-04-03', // Good Friday
  '2026-04-06', // Easter Monday
  '2026-05-01', // Labour Day
  '2026-05-14', // Ascension Day
  '2026-06-19', // Midsommarafton (early close, simplified)
  '2026-06-20', // Midsommardag
  '2026-12-24', // Christmas Eve
  '2026-12-25', // Christmas Day
  '2026-12-26', // Boxing Day
  '2026-12-31', // New Year's Eve
];

export const EXCHANGES: Record<ExchangeCode, ExchangeDef> = {
  XNYS: {
    code:             'XNYS',
    name:             'New York Stock Exchange',
    timezone:         'America/New_York',
    regularOpen:      '09:30',
    regularClose:     '16:00',
    preMarketOpen:    '04:00',
    preMarketClose:   '09:30',
    afterHoursOpen:   '16:00',
    afterHoursClose:  '20:00',
    holidays:         US_HOLIDAYS_2026,
  },

  XNAS: {
    code:             'XNAS',
    name:             'Nasdaq US',
    timezone:         'America/New_York',
    regularOpen:      '09:30',
    regularClose:     '16:00',
    preMarketOpen:    '04:00',
    preMarketClose:   '09:30',
    afterHoursOpen:   '16:00',
    afterHoursClose:  '20:00',
    holidays:         US_HOLIDAYS_2026,
  },

  XSTO: {
    code:             'XSTO',
    name:             'Nasdaq Stockholm',
    timezone:         'Europe/Stockholm',
    regularOpen:      '09:00',
    regularClose:     '17:30',
    preMarketOpen:    '08:00',
    preMarketClose:   '09:00',
    holidays:         XSTO_HOLIDAYS_2026,
  },

  XNGM: {
    code:             'XNGM',
    name:             'Nordic Growth Market',
    timezone:         'Europe/Stockholm',
    regularOpen:      '09:00',
    regularClose:     '17:30',
    holidays:         XSTO_HOLIDAYS_2026,
  },

  XOSE: {
    code:             'XOSE',
    name:             'Oslo Børs',
    timezone:         'Europe/Oslo',
    regularOpen:      '09:00',
    regularClose:     '16:30',
    holidays:         [],  // add NOK holidays if needed
  },

  XCSE: {
    code:             'XCSE',
    name:             'Nasdaq Copenhagen',
    timezone:         'Europe/Copenhagen',
    regularOpen:      '09:00',
    regularClose:     '17:00',
    holidays:         [],
  },
};
