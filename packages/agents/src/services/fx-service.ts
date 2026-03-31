// ─────────────────────────────────────────────────────────────────────────────
// FXService — multi-currency conversion
//
// Fetches live rates from ECB or falls back to stored rates.
// Used by every agent that needs to normalise P&L to a base currency.
// ─────────────────────────────────────────────────────────────────────────────

import type { Currency, FXRate } from '@finai/shared-types';

const ECB_URL = 'https://api.frankfurter.app/latest';
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 min

export class FXService {
  private static instance: FXService | null = null;

  private rates:     Map<string, number> = new Map(); // "USD/SEK" → rate
  private fetchedAt: Date | null = null;
  private baseCurrency: Currency;

  private constructor(baseCurrency: Currency = 'USD') {
    this.baseCurrency = baseCurrency;
  }

  static getInstance(baseCurrency?: Currency): FXService {
    if (!FXService.instance) FXService.instance = new FXService(baseCurrency);
    return FXService.instance;
  }

  /** Convert amount from one currency to another */
  async convert(amount: number, from: Currency, to: Currency): Promise<number> {
    if (from === to) return amount;
    await this.ensureFresh();
    const rate = this.getRate(from, to);
    return amount * rate;
  }

  /** Get exchange rate from → to */
  async getExchangeRate(from: Currency, to: Currency): Promise<number> {
    if (from === to) return 1;
    await this.ensureFresh();
    return this.getRate(from, to);
  }

  /** All cached rates as FXRate objects */
  getAllRates(): FXRate[] {
    const fetchedAt = this.fetchedAt ?? new Date();
    return Array.from(this.rates.entries()).map(([key, rate]) => {
      const [base, quote] = key.split('/') as [Currency, Currency];
      return { base, quote, rate, fetchedAt };
    });
  }

  // ── Private ────────────────────────────────────────────────────────────────

  private async ensureFresh(): Promise<void> {
    if (this.fetchedAt && Date.now() - this.fetchedAt.getTime() < CACHE_TTL_MS) return;
    await this.fetchRates();
  }

  private async fetchRates(): Promise<void> {
    try {
      const res  = await fetch(`${ECB_URL}?from=${this.baseCurrency}&to=SEK,EUR,GBP,USD,NOK,DKK`);
      const data = await res.json() as { rates: Record<string, number>; base: string };

      this.rates.clear();
      for (const [quote, rate] of Object.entries(data.rates)) {
        this.rates.set(`${this.baseCurrency}/${quote}`, rate);
        this.rates.set(`${quote}/${this.baseCurrency}`, 1 / rate);
      }
      // Direct cross rates via base
      const currencies = Object.keys(data.rates) as Currency[];
      for (const a of currencies) {
        for (const b of currencies) {
          if (a === b) continue;
          const aToBase = this.rates.get(`${a}/${this.baseCurrency}`);
          const baseTob = this.rates.get(`${this.baseCurrency}/${b}`);
          if (aToBase && baseTob) {
            this.rates.set(`${a}/${b}`, aToBase * baseTob);
          }
        }
      }

      this.fetchedAt = new Date();
    } catch (err) {
      console.warn('[fx-service] Rate fetch failed, using stale or 1:1 fallback:', err);
      if (!this.fetchedAt) {
        // Seed hard-coded fallback so things don't break
        this.rates.set('USD/SEK', 10.5);
        this.rates.set('SEK/USD', 1 / 10.5);
        this.rates.set('EUR/SEK', 11.5);
        this.rates.set('SEK/EUR', 1 / 11.5);
        this.fetchedAt = new Date(0); // mark as stale but available
      }
    }
  }

  private getRate(from: Currency, to: Currency): number {
    const key  = `${from}/${to}`;
    const rate = this.rates.get(key);
    if (!rate) {
      console.warn(`[fx-service] No rate for ${key}, using 1.0`);
      return 1;
    }
    return rate;
  }
}
