// ─────────────────────────────────────────────────────────────────────────────
// TradingCalendar — answers "is the exchange open right now?" and
// "what's the next open/close time?" for any supported exchange.
//
// All comparisons use real UTC timestamps. toZonedTime is only used
// to determine the correct calendar date in the exchange's timezone.
// ─────────────────────────────────────────────────────────────────────────────

import { toZonedTime, fromZonedTime } from 'date-fns-tz';
import { format, isWeekend } from 'date-fns';
import type { ExchangeCode } from '@finai/shared-types';
import { EXCHANGES, type ExchangeDef } from './exchange-definitions.js';

export type SessionType = 'pre_market' | 'regular' | 'after_hours' | 'closed';

export interface SessionStatus {
  exchange:     ExchangeCode;
  sessionType:  SessionType;
  isOpen:       boolean;
  /** Next open time in UTC (null if exchange is open) */
  nextOpenAt:   Date | null;
  /** Next close time in UTC (null if exchange is closed) */
  nextCloseAt:  Date | null;
  localTime:    string;
  timezone:     string;
}

export class TradingCalendar {
  private def: ExchangeDef;

  constructor(exchange: ExchangeCode) {
    const def = EXCHANGES[exchange];
    if (!def) throw new Error(`Unknown exchange: ${exchange}`);
    this.def = def;
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /** Is the regular session open right now? */
  isRegularOpen(now: Date = new Date()): boolean {
    return this.getSessionStatus(now).sessionType === 'regular';
  }

  /** Is any trading possible (including pre/after-hours)? */
  isAnySessionOpen(now: Date = new Date()): boolean {
    return this.getSessionStatus(now).isOpen;
  }

  /** Full session status for a given UTC timestamp */
  getSessionStatus(now: Date = new Date()): SessionStatus {
    const nowMs = now.getTime();
    const dateStr = this.exchangeDateStr(now);
    const localTimeStr = this.exchangeTimeStr(now);

    if (this.isHolidayOrWeekend(now)) {
      return this.closedStatus(now, dateStr, localTimeStr);
    }

    const [regularOpenMs, regularCloseMs] = this.toUtcMs(dateStr, this.def.regularOpen, this.def.regularClose);

    const [preOpenMs, preCloseMs] = this.def.preMarketOpen
      ? this.toUtcMs(dateStr, this.def.preMarketOpen!, this.def.preMarketClose!)
      : [null, null];

    const [ahOpenMs, ahCloseMs] = this.def.afterHoursOpen
      ? this.toUtcMs(dateStr, this.def.afterHoursOpen!, this.def.afterHoursClose!)
      : [null, null];

    if (regularOpenMs !== null && regularCloseMs !== null && nowMs >= regularOpenMs && nowMs < regularCloseMs) {
      return {
        exchange:    this.def.code,
        sessionType: 'regular',
        isOpen:      true,
        nextOpenAt:  null,
        nextCloseAt: new Date(regularCloseMs),
        localTime:   localTimeStr,
        timezone:    this.def.timezone,
      };
    }

    if (preOpenMs !== null && preCloseMs !== null && nowMs >= preOpenMs && nowMs < preCloseMs) {
      return {
        exchange:    this.def.code,
        sessionType: 'pre_market',
        isOpen:      true,
        nextOpenAt:  null,
        nextCloseAt: new Date(preCloseMs),
        localTime:   localTimeStr,
        timezone:    this.def.timezone,
      };
    }

    if (ahOpenMs !== null && ahCloseMs !== null && nowMs >= ahOpenMs && nowMs < ahCloseMs) {
      return {
        exchange:    this.def.code,
        sessionType: 'after_hours',
        isOpen:      true,
        nextOpenAt:  null,
        nextCloseAt: new Date(ahCloseMs),
        localTime:   localTimeStr,
        timezone:    this.def.timezone,
      };
    }

    return this.closedStatus(now, dateStr, localTimeStr);
  }

  /** Minutes until regular close (negative if already closed) */
  minutesToRegularClose(now: Date = new Date()): number {
    const dateStr = this.exchangeDateStr(now);
    const [, closeMs] = this.toUtcMs(dateStr, this.def.regularOpen, this.def.regularClose);
    return closeMs !== null ? Math.floor((closeMs - now.getTime()) / 60_000) : -1;
  }

  /** Minutes until regular open (negative if already open / past close) */
  minutesToRegularOpen(now: Date = new Date()): number {
    const dateStr = this.exchangeDateStr(now);
    const [openMs] = this.toUtcMs(dateStr, this.def.regularOpen, this.def.regularClose);
    return openMs !== null ? Math.floor((openMs - now.getTime()) / 60_000) : -1;
  }

  /** Is today a holiday or weekend? */
  isTradingDay(date: Date = new Date()): boolean {
    return !this.isHolidayOrWeekend(date);
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  /**
   * Get today's date string (YYYY-MM-DD) in the exchange's timezone.
   * This ensures we use the correct calendar date for the exchange.
   */
  private exchangeDateStr(now: Date): string {
    const local = toZonedTime(now, this.def.timezone);
    return format(local, 'yyyy-MM-dd');
  }

  /** Get current time string (HH:mm:ss) in the exchange's timezone */
  private exchangeTimeStr(now: Date): string {
    const local = toZonedTime(now, this.def.timezone);
    return format(local, 'HH:mm:ss');
  }

  private isHolidayOrWeekend(now: Date): boolean {
    const local = toZonedTime(now, this.def.timezone);
    if (isWeekend(local)) return true;
    const dateStr = format(local, 'yyyy-MM-dd');
    return this.def.holidays.includes(dateStr);
  }

  /**
   * Convert exchange-local time strings (HH:MM) on a given date to UTC milliseconds.
   * Uses fromZonedTime which correctly handles DST transitions.
   */
  private toUtcMs(dateStr: string, openTime: string, closeTime: string): [number, number] {
    const openUtc  = fromZonedTime(new Date(`${dateStr}T${openTime}:00`), this.def.timezone);
    const closeUtc = fromZonedTime(new Date(`${dateStr}T${closeTime}:00`), this.def.timezone);
    return [openUtc.getTime(), closeUtc.getTime()];
  }

  private closedStatus(now: Date, dateStr: string, localTimeStr: string): SessionStatus {
    // Find next regular open — scan forward up to 7 days
    let nextOpenAt: Date | null = null;
    for (let d = 0; d <= 7; d++) {
      const candidateDate = new Date(now);
      candidateDate.setDate(candidateDate.getDate() + (d === 0 ? 0 : d));
      const candDateStr = d === 0 ? dateStr : this.exchangeDateStr(candidateDate);

      if (d > 0 && this.isHolidayOrWeekend(candidateDate)) continue;

      const [openMs] = this.toUtcMs(candDateStr, this.def.regularOpen, this.def.regularClose);
      if (openMs > now.getTime()) {
        nextOpenAt = new Date(openMs);
        break;
      }
    }

    return {
      exchange:    this.def.code,
      sessionType: 'closed',
      isOpen:      false,
      nextOpenAt,
      nextCloseAt: null,
      localTime:   localTimeStr,
      timezone:    this.def.timezone,
    };
  }
}
