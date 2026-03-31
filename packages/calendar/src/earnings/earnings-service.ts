// ─────────────────────────────────────────────────────────────────────────────
// EarningsService — earnings date awareness with in-memory cache
//
// The calendar package doesn't depend on market-data or database directly.
// Instead, this service maintains an in-memory cache that can be populated
// by agents or external code via `loadEarnings()`.
// ─────────────────────────────────────────────────────────────────────────────

export interface EarningsEvent {
  symbol: string;
  earningsDate: Date;
  /** BMO = before market open, AMC = after market close, TNS = time not specified */
  timing: 'BMO' | 'AMC' | 'TNS';
  /** Expected EPS if available */
  estimatedEPS?: number;
  /** Fiscal quarter, e.g. "Q1 2026" */
  fiscalQuarter?: string;
}

export class EarningsService {
  private static instance: EarningsService | null = null;
  private cache = new Map<string, EarningsEvent[]>();
  private lastUpdated: Date | null = null;

  private constructor() {}

  static getInstance(): EarningsService {
    if (!EarningsService.instance) {
      EarningsService.instance = new EarningsService();
    }
    return EarningsService.instance;
  }

  // ── Population API (called by agents / external code) ───────────────────

  /**
   * Load earnings events into the cache.
   * Typically called by the earnings-tracker agent after fetching from
   * market data provider or database.
   */
  loadEarnings(events: EarningsEvent[]): void {
    this.cache.clear();
    for (const event of events) {
      const key = event.symbol.toUpperCase();
      const existing = this.cache.get(key) ?? [];
      existing.push(event);
      this.cache.set(key, existing);
    }
    this.lastUpdated = new Date();
  }

  /**
   * Add or update a single earnings event.
   */
  upsertEarnings(event: EarningsEvent): void {
    const key = event.symbol.toUpperCase();
    const existing = this.cache.get(key) ?? [];
    // Remove any existing event for the same date
    const filtered = existing.filter(
      (e) => e.earningsDate.toISOString().slice(0, 10) !== event.earningsDate.toISOString().slice(0, 10),
    );
    filtered.push(event);
    this.cache.set(key, filtered);
    this.lastUpdated = new Date();
  }

  // ── Query API ───────────────────────────────────────────────────────────

  /**
   * Get upcoming earnings for a list of symbols within N days.
   */
  getUpcomingEarnings(symbols: string[], withinDays: number): EarningsEvent[] {
    const now = new Date();
    const cutoff = new Date(now.getTime() + withinDays * 24 * 60 * 60_000);
    const results: EarningsEvent[] = [];

    for (const symbol of symbols) {
      const events = this.cache.get(symbol.toUpperCase()) ?? [];
      for (const event of events) {
        if (event.earningsDate >= now && event.earningsDate <= cutoff) {
          results.push(event);
        }
      }
    }

    // Sort by date ascending
    results.sort((a, b) => a.earningsDate.getTime() - b.earningsDate.getTime());
    return results;
  }

  /**
   * Check if a symbol has earnings within the current calendar week
   * (Monday to Friday of the current week).
   */
  isEarningsWeek(symbol: string): boolean {
    const now = new Date();
    const dayOfWeek = now.getDay(); // 0=Sun, 1=Mon, ...
    const monday = new Date(now);
    monday.setDate(now.getDate() - ((dayOfWeek + 6) % 7));
    monday.setHours(0, 0, 0, 0);
    const friday = new Date(monday);
    friday.setDate(monday.getDate() + 4);
    friday.setHours(23, 59, 59, 999);

    const events = this.cache.get(symbol.toUpperCase()) ?? [];
    return events.some(
      (e) => e.earningsDate >= monday && e.earningsDate <= friday,
    );
  }

  /**
   * Days until the next earnings report for a symbol.
   * Returns null if no future earnings date is cached.
   */
  daysTillEarnings(symbol: string): number | null {
    const now = new Date();
    const events = this.cache.get(symbol.toUpperCase()) ?? [];
    const future = events
      .filter((e) => e.earningsDate >= now)
      .sort((a, b) => a.earningsDate.getTime() - b.earningsDate.getTime());

    if (future.length === 0) return null;

    const diff = future[0]!.earningsDate.getTime() - now.getTime();
    return Math.ceil(diff / (24 * 60 * 60_000));
  }

  /**
   * Get all cached earnings for a symbol (past and future).
   */
  getEarningsForSymbol(symbol: string): EarningsEvent[] {
    return this.cache.get(symbol.toUpperCase()) ?? [];
  }

  /**
   * Check if the cache has been populated.
   */
  isLoaded(): boolean {
    return this.lastUpdated !== null;
  }

  /**
   * Get the last time the cache was updated.
   */
  getLastUpdated(): Date | null {
    return this.lastUpdated;
  }

  /**
   * Clear the cache.
   */
  clear(): void {
    this.cache.clear();
    this.lastUpdated = null;
  }
}
