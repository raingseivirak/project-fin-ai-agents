// ─────────────────────────────────────────────────────────────────────────────
// NordnetDataRefreshService — tiered refresh + DB persistence
//
// Refresh tiers:
//   Tier 1 — Full Bootstrap:   daily (overnight, or when cache is stale)
//   Tier 2 — Fundamentals:     every 4 hours (key ratios, company info, returns)
//   Tier 3 — Price Snapshots:  every 15 min during market hours
//
// The service requires:
//   1. A NordnetMarketDataAdapter instance (for in-memory cache access + API calls)
//   2. A DB client (dependency injection via InstrumentFundamentalsDb interface)
//
// Usage:
//   const svc = NordnetDataRefreshService.create(adapter, db);
//   svc.start();
//   // ...later...
//   svc.destroy();
// ─────────────────────────────────────────────────────────────────────────────

import type { NordnetMarketDataAdapter, NordnetInstrumentMeta, PriceSnapshot } from '../adapters/nordnet.js';

// Minimal DB interface — caller provides the actual Prisma client
export interface InstrumentFundamentalsDb {
  instrumentFundamentals: {
    upsert(args: {
      where:  { symbol: string };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }): Promise<unknown>;
    count(): Promise<number>;
  };
}

export interface NordnetRefreshConfig {
  fullBootstrapIntervalMs?:   number;
  fundamentalsIntervalMs?:    number;
  priceSnapshotIntervalMs?:   number;
  marketOpenHourUtc?:         number;
  marketCloseHourUtc?:        number;
  batchSize?:                 number;
}

const DEFAULT_CONFIG: Required<NordnetRefreshConfig> = {
  fullBootstrapIntervalMs:    24 * 60 * 60 * 1000,   // 24h
  fundamentalsIntervalMs:     4 * 60 * 60 * 1000,    // 4h
  priceSnapshotIntervalMs:    15 * 60 * 1000,         // 15 min
  marketOpenHourUtc:          7,                       // 07:00 UTC ~ 08:00 CET
  marketCloseHourUtc:         16,                      // 16:00 UTC ~ 17:00 CET
  batchSize:                  200,
};

export class NordnetDataRefreshService {
  private static instance: NordnetDataRefreshService | null = null;

  private adapter:  NordnetMarketDataAdapter;
  private db:       InstrumentFundamentalsDb;
  private config:   Required<NordnetRefreshConfig>;

  private fullBootstrapTimer:   ReturnType<typeof setInterval> | null = null;
  private fundamentalsTimer:    ReturnType<typeof setInterval> | null = null;
  private priceTimer:           ReturnType<typeof setInterval> | null = null;
  private running = false;

  private lastFullBootstrap    = 0;
  private lastFundamentals     = 0;
  private lastPriceRefresh     = 0;

  private constructor(
    adapter: NordnetMarketDataAdapter,
    db:      InstrumentFundamentalsDb,
    config?: NordnetRefreshConfig,
  ) {
    this.adapter = adapter;
    this.db      = db;
    this.config  = { ...DEFAULT_CONFIG, ...config };
  }

  static create(
    adapter: NordnetMarketDataAdapter,
    db:      InstrumentFundamentalsDb,
    config?: NordnetRefreshConfig,
  ): NordnetDataRefreshService {
    if (NordnetDataRefreshService.instance) {
      NordnetDataRefreshService.instance.destroy();
    }
    NordnetDataRefreshService.instance = new NordnetDataRefreshService(adapter, db, config);
    return NordnetDataRefreshService.instance;
  }

  static getInstance(): NordnetDataRefreshService | null {
    return NordnetDataRefreshService.instance;
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────────

  start(): void {
    if (this.running) return;
    this.running = true;
    console.log('[nordnet-refresh] Starting tiered refresh service');

    // Tier 2: fundamentals — run immediately + schedule
    void this.refreshFundamentals();
    this.fundamentalsTimer = setInterval(
      () => void this.refreshFundamentals(),
      this.config.fundamentalsIntervalMs,
    );
    if (this.fundamentalsTimer.unref) this.fundamentalsTimer.unref();

    // Tier 3: price snapshots — run immediately + schedule
    void this.refreshPrices();
    this.priceTimer = setInterval(
      () => void this.refreshPrices(),
      this.config.priceSnapshotIntervalMs,
    );
    if (this.priceTimer.unref) this.priceTimer.unref();

    // Tier 1: full bootstrap check — daily
    this.fullBootstrapTimer = setInterval(
      () => void this.checkFullBootstrap(),
      this.config.fullBootstrapIntervalMs,
    );
    if (this.fullBootstrapTimer.unref) this.fullBootstrapTimer.unref();
  }

  destroy(): void {
    this.running = false;
    if (this.fullBootstrapTimer) { clearInterval(this.fullBootstrapTimer); this.fullBootstrapTimer = null; }
    if (this.fundamentalsTimer)  { clearInterval(this.fundamentalsTimer);  this.fundamentalsTimer = null; }
    if (this.priceTimer)         { clearInterval(this.priceTimer);         this.priceTimer = null; }
    console.log('[nordnet-refresh] Service destroyed');
  }

  // ── Tier 1: Full Bootstrap ──────────────────────────────────────────────────

  private async checkFullBootstrap(): Promise<void> {
    const elapsed = Date.now() - this.lastFullBootstrap;
    if (elapsed < this.config.fullBootstrapIntervalMs) return;

    console.log('[nordnet-refresh] Tier 1: Running full bootstrap...');
    try {
      const result = await this.adapter.forceBootstrap();
      this.lastFullBootstrap = Date.now();
      console.log(`[nordnet-refresh] Tier 1: Bootstrap complete — ${result.total} instruments${result.error ? ` (error: ${result.error})` : ''}`);

      // After full bootstrap, persist all data
      await this.persistAllToDb();
    } catch (e) {
      console.warn('[nordnet-refresh] Tier 1: Bootstrap failed:', (e as Error).message);
    }
  }

  // ── Tier 2: Fundamentals Refresh ────────────────────────────────────────────

  async refreshFundamentals(): Promise<{ persisted: number; errors: number }> {
    if (!this.running && this.lastFundamentals > 0) return { persisted: 0, errors: 0 };

    console.log('[nordnet-refresh] Tier 2: Refreshing fundamentals...');
    try {
      const metadata = this.adapter.getInstrumentMetadata();
      const result = await this.persistMetadataToDb(metadata);
      this.lastFundamentals = Date.now();
      console.log(`[nordnet-refresh] Tier 2: Persisted ${result.persisted} instruments (${result.errors} errors)`);
      return result;
    } catch (e) {
      console.warn('[nordnet-refresh] Tier 2: Fundamentals refresh failed:', (e as Error).message);
      return { persisted: 0, errors: 1 };
    }
  }

  // ── Tier 3: Price Snapshot Refresh ──────────────────────────────────────────

  async refreshPrices(): Promise<{ updated: number }> {
    if (!this.isMarketHours() && this.lastPriceRefresh > 0) {
      return { updated: 0 };
    }

    console.log('[nordnet-refresh] Tier 3: Refreshing price snapshots...');
    try {
      const metadata = this.adapter.getInstrumentMetadata();
      const pricesMap = (this.adapter as unknown as { latestPrices: Map<number, PriceSnapshot> }).latestPrices;
      let updated = 0;

      const entries = Array.from(metadata.entries());
      for (let i = 0; i < entries.length; i += this.config.batchSize) {
        const batch = entries.slice(i, i + this.config.batchSize);
        const ops = batch.map(([ticker, meta]) => {
          const price = pricesMap.get(meta.instrId);
          if (!price) return null;
          return this.db.instrumentFundamentals.upsert({
            where: { symbol: ticker.toUpperCase() },
            create: {
              symbol:         ticker.toUpperCase(),
              provider:       'nordnet',
              nordnetInstrId: meta.instrId,
              ...this.buildPriceData(price),
              priceUpdatedAt: new Date(),
            },
            update: {
              ...this.buildPriceData(price),
              priceUpdatedAt: new Date(),
            },
          });
        }).filter(Boolean);

        const results = await Promise.allSettled(ops as Promise<unknown>[]);
        updated += results.filter(r => r.status === 'fulfilled').length;
      }

      this.lastPriceRefresh = Date.now();
      console.log(`[nordnet-refresh] Tier 3: Updated ${updated} price snapshots`);
      return { updated };
    } catch (e) {
      console.warn('[nordnet-refresh] Tier 3: Price refresh failed:', (e as Error).message);
      return { updated: 0 };
    }
  }

  // ── Force Refresh (manual trigger from dashboard) ───────────────────────────

  async forceRefresh(): Promise<{ total: number; errors: number }> {
    console.log('[nordnet-refresh] Force refresh triggered');
    const result = await this.adapter.forceBootstrap();
    if (result.error) {
      console.warn('[nordnet-refresh] Force bootstrap error:', result.error);
    }
    this.lastFullBootstrap = Date.now();

    const persistResult = await this.persistAllToDb();
    return { total: result.total, errors: persistResult.errors };
  }

  // ── Status ──────────────────────────────────────────────────────────────────

  getStatus(): {
    running:              boolean;
    lastFullBootstrap:    string | null;
    lastFundamentals:     string | null;
    lastPriceRefresh:     string | null;
    instrumentsCached:    number;
    isMarketHours:        boolean;
  } {
    return {
      running:           this.running,
      lastFullBootstrap: this.lastFullBootstrap ? new Date(this.lastFullBootstrap).toISOString() : null,
      lastFundamentals:  this.lastFundamentals  ? new Date(this.lastFundamentals).toISOString()  : null,
      lastPriceRefresh:  this.lastPriceRefresh  ? new Date(this.lastPriceRefresh).toISOString()  : null,
      instrumentsCached: this.adapter.getInstrumentMetadata().size,
      isMarketHours:     this.isMarketHours(),
    };
  }

  // ── Persistence helpers ─────────────────────────────────────────────────────

  private async persistAllToDb(): Promise<{ persisted: number; errors: number }> {
    const metadata = this.adapter.getInstrumentMetadata();
    return this.persistMetadataToDb(metadata);
  }

  private async persistMetadataToDb(
    metadata: Map<string, NordnetInstrumentMeta>,
  ): Promise<{ persisted: number; errors: number }> {
    let persisted = 0;
    let errors    = 0;

    const pricesMap = (this.adapter as unknown as { latestPrices: Map<number, PriceSnapshot> }).latestPrices;
    const entries = Array.from(metadata.entries());

    for (let i = 0; i < entries.length; i += this.config.batchSize) {
      const batch = entries.slice(i, i + this.config.batchSize);
      const ops = batch.map(([ticker, meta]) => {
        const price = pricesMap.get(meta.instrId);
        const data  = this.buildFullRecord(ticker, meta, price);
        return this.db.instrumentFundamentals.upsert({
          where:  { symbol: ticker.toUpperCase() },
          create: data,
          update: data,
        });
      });

      const results = await Promise.allSettled(ops);
      for (const r of results) {
        if (r.status === 'fulfilled') persisted++;
        else errors++;
      }
    }

    return { persisted, errors };
  }

  private buildFullRecord(
    ticker: string,
    meta:   NordnetInstrumentMeta,
    price:  PriceSnapshot | undefined,
  ): Record<string, unknown> {
    const f = meta.fundamentals ?? {};
    const returns = f.returns as Record<string, number> | undefined;
    const now = new Date();

    return {
      symbol:              ticker.toUpperCase(),
      provider:            'nordnet',
      name:                meta.name,
      longName:            meta.longName ?? null,
      isin:                meta.isin ?? null,
      currency:            meta.currency ?? null,
      exchange:            meta.exchange,
      sector:              meta.sector || null,
      instrumentType:      meta.instrumentType ?? null,
      instrumentGroupType: meta.instrumentGroupType ?? null,
      isTradable:          meta.isTradable ?? null,
      isShortable:         meta.isShortable ?? null,
      issuerName:          meta.issuerName ?? null,
      pawnPercentage:      meta.pawnPercentage ?? null,
      iconUrl:             meta.iconUrl ?? null,

      pe:                  (f.pe as number) ?? null,
      ps:                  (f.ps as number) ?? null,
      eps:                 (f.eps as number) ?? null,
      pb:                  (f.pb as number) ?? null,
      dividendYield:       (f.dividendYield as number) ?? null,
      dividendPerShare:    (f.dividendPerShare as number) ?? null,

      marketCap:           (f.marketCapValue as number) ?? null,
      dividendDate:        meta.dividendDate ? new Date(meta.dividendDate) : null,
      dividendAmount:      meta.dividendAmount ?? null,
      dividendCurrency:    meta.dividendCurrency ?? null,
      excludingDate:       meta.excludingDate ? new Date(meta.excludingDate) : null,
      reportDate:          meta.reportDate ? new Date(meta.reportDate) : null,
      reportType:          meta.reportType ?? null,
      reportDescription:   meta.reportDescription ?? null,

      numberOfOwners:      meta.numberOfOwners ?? null,

      return1d:            returns?.['1d'] ?? null,
      return1w:            returns?.['1w'] ?? null,
      return1m:            returns?.['1m'] ?? null,
      return3m:            returns?.['3m'] ?? null,
      returnYtd:           returns?.['ytd'] ?? null,
      return1y:            returns?.['1y'] ?? null,
      return3y:            returns?.['3y'] ?? null,
      return5y:            returns?.['5y'] ?? null,
      return10y:           returns?.['10y'] ?? null,

      nordnetInstrId:      meta.instrId,
      nnxInstrumentId:     meta.nnxInstrumentId ?? null,
      displaySlug:         meta.displaySlug ?? null,
      exchangeCountry:     meta.exchangeCountry ?? null,
      exchangeLists:       meta.exchangeLists ?? [],

      ...( price ? this.buildPriceData(price) : {}),
      priceUpdatedAt:      price ? new Date(price.updatedAt) : null,
      fundamentalsUpdatedAt: now,
    };
  }

  private buildPriceData(price: PriceSnapshot): Record<string, unknown> {
    return {
      priceLast:      price.last  || null,
      priceOpen:      price.open  || null,
      priceClose:     price.close || null,
      priceHigh:      price.high  || null,
      priceLow:       price.low   || null,
      priceBid:       price.bid   || null,
      priceAsk:       price.ask   || null,
      volume:         price.volume || null,
      turnover:       price.turnover || null,
      tradingStatus:  price.tradingStatus ?? null,
    };
  }

  private isMarketHours(): boolean {
    const now = new Date();
    const hour = now.getUTCHours();
    const day  = now.getUTCDay();
    if (day === 0 || day === 6) return false;
    return hour >= this.config.marketOpenHourUtc && hour < this.config.marketCloseHourUtc;
  }
}
