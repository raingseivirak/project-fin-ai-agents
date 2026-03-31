// ─────────────────────────────────────────────────────────────────────────────
// MacroEventsService — macro economic event awareness with in-memory cache
//
// Tracks FOMC, CPI, NFP, ECB, Riksbank, and other macro events.
// Pre-populates with known recurring schedules and allows external loading.
// ─────────────────────────────────────────────────────────────────────────────

export interface MacroEvent {
  name: string;
  date: Date;
  country: string;      // US, EU, SE
  importance: 'HIGH' | 'MEDIUM' | 'LOW';
  category: 'CENTRAL_BANK' | 'ECONOMIC_DATA' | 'EMPLOYMENT' | 'INFLATION';
}

/**
 * Generate the Nth weekday of a given month/year.
 * weekday: 0=Sun, 1=Mon, ... 5=Fri
 */
function nthWeekdayOfMonth(year: number, month: number, weekday: number, nth: number): Date {
  const first = new Date(year, month, 1);
  let dayOfWeek = first.getDay();
  let diff = weekday - dayOfWeek;
  if (diff < 0) diff += 7;
  const day = 1 + diff + (nth - 1) * 7;
  return new Date(year, month, day);
}

/**
 * Generate pre-populated macro events for a given year.
 */
function generateRecurringEvents(year: number): MacroEvent[] {
  const events: MacroEvent[] = [];

  // ── FOMC Meetings (8 per year, roughly every 6 weeks) ──
  // 2026 approximate FOMC dates (last day of 2-day meetings)
  const fomcMonths = [0, 2, 4, 5, 7, 8, 10, 11]; // Jan, Mar, May, Jun, Aug, Sep, Nov, Dec
  const fomcWeeks  = [4, 3, 1, 2, 4, 3, 1, 2];   // which week of the month (Wed)
  for (let i = 0; i < fomcMonths.length; i++) {
    const wed = nthWeekdayOfMonth(year, fomcMonths[i]!, 3, fomcWeeks[i]!); // Wednesday
    events.push({
      name: 'FOMC Rate Decision',
      date: wed,
      country: 'US',
      importance: 'HIGH',
      category: 'CENTRAL_BANK',
    });
  }

  // ── US CPI Release (monthly, typically 10th-15th) ──
  for (let month = 0; month < 12; month++) {
    // CPI is usually released on the 2nd Tuesday or Wednesday of the month
    const releaseDate = nthWeekdayOfMonth(year, month, 2, 2); // 2nd Tuesday
    events.push({
      name: 'US CPI Release',
      date: releaseDate,
      country: 'US',
      importance: 'HIGH',
      category: 'INFLATION',
    });
  }

  // ── US NFP / Jobs Report (monthly, first Friday) ──
  for (let month = 0; month < 12; month++) {
    const firstFriday = nthWeekdayOfMonth(year, month, 5, 1);
    events.push({
      name: 'US Non-Farm Payrolls',
      date: firstFriday,
      country: 'US',
      importance: 'HIGH',
      category: 'EMPLOYMENT',
    });
  }

  // ── ECB Meetings (roughly 8 per year) ──
  const ecbMonths = [0, 2, 3, 5, 6, 8, 9, 11]; // Jan, Mar, Apr, Jun, Jul, Sep, Oct, Dec
  for (const month of ecbMonths) {
    const thursday = nthWeekdayOfMonth(year, month, 4, 2); // 2nd Thursday
    events.push({
      name: 'ECB Rate Decision',
      date: thursday,
      country: 'EU',
      importance: 'HIGH',
      category: 'CENTRAL_BANK',
    });
  }

  // ── Riksbank Meetings (5 per year) ──
  const riksbankMonths = [0, 2, 5, 8, 10]; // Jan, Mar, Jun, Sep, Nov
  for (const month of riksbankMonths) {
    const wednesday = nthWeekdayOfMonth(year, month, 3, 3); // 3rd Wednesday
    events.push({
      name: 'Riksbank Rate Decision',
      date: wednesday,
      country: 'SE',
      importance: 'HIGH',
      category: 'CENTRAL_BANK',
    });
  }

  // ── US PPI (monthly, day after CPI typically) ──
  for (let month = 0; month < 12; month++) {
    const ppiDate = nthWeekdayOfMonth(year, month, 3, 2); // 2nd Wednesday
    events.push({
      name: 'US PPI Release',
      date: ppiDate,
      country: 'US',
      importance: 'MEDIUM',
      category: 'INFLATION',
    });
  }

  // ── US Retail Sales (monthly, mid-month) ──
  for (let month = 0; month < 12; month++) {
    const retailDate = nthWeekdayOfMonth(year, month, 4, 3); // 3rd Thursday
    events.push({
      name: 'US Retail Sales',
      date: retailDate,
      country: 'US',
      importance: 'MEDIUM',
      category: 'ECONOMIC_DATA',
    });
  }

  return events;
}

export class MacroEventsService {
  private static instance: MacroEventsService | null = null;
  private events: MacroEvent[] = [];
  private lastUpdated: Date | null = null;
  private initializedYears = new Set<number>();

  private constructor() {}

  static getInstance(): MacroEventsService {
    if (!MacroEventsService.instance) {
      MacroEventsService.instance = new MacroEventsService();
    }
    return MacroEventsService.instance;
  }

  // ── Initialization ──────────────────────────────────────────────────────

  /**
   * Ensure recurring events for a given year are populated.
   */
  private ensureYear(year: number): void {
    if (this.initializedYears.has(year)) return;
    const recurring = generateRecurringEvents(year);
    this.events.push(...recurring);
    this.initializedYears.add(year);
    // Sort all events by date
    this.events.sort((a, b) => a.date.getTime() - b.date.getTime());
  }

  // ── Population API ──────────────────────────────────────────────────────

  /**
   * Load external macro events into the cache (merges with existing).
   */
  loadEvents(events: MacroEvent[]): void {
    for (const event of events) {
      // Deduplicate by name + date
      const dateKey = event.date.toISOString().slice(0, 10);
      const exists = this.events.some(
        (e) => e.name === event.name && e.date.toISOString().slice(0, 10) === dateKey,
      );
      if (!exists) {
        this.events.push(event);
      }
    }
    this.events.sort((a, b) => a.date.getTime() - b.date.getTime());
    this.lastUpdated = new Date();
  }

  // ── Query API ───────────────────────────────────────────────────────────

  /**
   * Get upcoming macro events within N days from now.
   */
  getUpcomingMacroEvents(withinDays: number): MacroEvent[] {
    const now = new Date();
    const cutoff = new Date(now.getTime() + withinDays * 24 * 60 * 60_000);

    // Ensure the current year and next year are populated
    this.ensureYear(now.getFullYear());
    this.ensureYear(cutoff.getFullYear());

    return this.events.filter(
      (e) => e.date >= now && e.date <= cutoff,
    );
  }

  /**
   * Check if the current week contains a high-impact event (FOMC, CPI, NFP).
   */
  isHighImpactWeek(): boolean {
    const now = new Date();
    const dayOfWeek = now.getDay();
    const monday = new Date(now);
    monday.setDate(now.getDate() - ((dayOfWeek + 6) % 7));
    monday.setHours(0, 0, 0, 0);
    const friday = new Date(monday);
    friday.setDate(monday.getDate() + 4);
    friday.setHours(23, 59, 59, 999);

    this.ensureYear(now.getFullYear());

    const highImpactNames = [
      'FOMC Rate Decision',
      'US CPI Release',
      'US Non-Farm Payrolls',
      'ECB Rate Decision',
      'Riksbank Rate Decision',
    ];

    return this.events.some(
      (e) =>
        e.date >= monday &&
        e.date <= friday &&
        e.importance === 'HIGH' &&
        highImpactNames.includes(e.name),
    );
  }

  /**
   * Get events for a specific date range.
   */
  getEventsInRange(from: Date, to: Date): MacroEvent[] {
    this.ensureYear(from.getFullYear());
    this.ensureYear(to.getFullYear());

    return this.events.filter(
      (e) => e.date >= from && e.date <= to,
    );
  }

  /**
   * Check if the cache has been populated with external events.
   */
  getLastUpdated(): Date | null {
    return this.lastUpdated;
  }

  /**
   * Clear all events (including pre-populated recurring ones).
   */
  clear(): void {
    this.events = [];
    this.initializedYears.clear();
    this.lastUpdated = null;
  }
}
