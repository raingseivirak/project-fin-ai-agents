// ─────────────────────────────────────────────────────────────────────────────
// NordnetNewsRefreshService — periodic news ingestion + DB persistence
//
// Fetches news articles from Nordnet's public news API every 15 minutes,
// deduplicates by externalId, and persists to the nordnet_news_articles table.
// Full article bodies are lazy-loaded on first read to minimize API calls.
//
// Usage:
//   const svc = NordnetNewsRefreshService.create(db);
//   svc.start();
//   // ...later...
//   svc.destroy();
// ─────────────────────────────────────────────────────────────────────────────

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const NEWS_API_BASE = 'https://api.prod.nntech.io/news/v1/news';

const DEFAULT_AGENCIES = 'GLOBAL_NEWSWIRE,FINWIRE_MAIN,FINWIRE_FUNDS,INDERES';

const COMMON_HEADERS: Record<string, string> = {
  Accept:       '*/*',
  Origin:       'https://www.nordnet.se',
  Referer:      'https://www.nordnet.se/',
  'User-Agent': BROWSER_UA,
  'x-locale':   'sv-SE',
};

// ── Minimal DB interface ────────────────────────────────────────────────────

export interface NewsArticleDb {
  nordnetNewsArticle: {
    upsert(args: {
      where:  { externalId: string };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }): Promise<unknown>;
    findUnique(args: {
      where: { id?: string; externalId?: string };
    }): Promise<Record<string, unknown> | null>;
    findMany(args: Record<string, unknown>): Promise<Record<string, unknown>[]>;
    count(args?: Record<string, unknown>): Promise<number>;
    update(args: {
      where: { id?: string; externalId?: string };
      data:  Record<string, unknown>;
    }): Promise<unknown>;
  };
  watchlistEntry?: {
    findMany(args: Record<string, unknown>): Promise<Array<{ symbol: string }>>;
  };
  instrumentFundamentals?: {
    findMany(args: Record<string, unknown>): Promise<Array<Record<string, unknown>>>;
  };
}

// ── API response types ──────────────────────────────────────────────────────

interface NordnetNewsInstrument {
  countryCode?:        string;
  displaySlug?:        string;
  iconUrl?:            string;
  instrumentClass?:    string;
  instrumentId?:       string;
  legacyInstrumentId?: number;
  name?:               string;
  orderBookId?:        string;
  symbol?:             string;
  development?:        number;
}

interface NordnetNewsPreview {
  id:                  string;
  headline:            string;
  intro?:              string;
  agency?:             { id: string; name: string; logoLink?: string };
  instrumentIds?:      string[];
  instruments?:        NordnetNewsInstrument[];
  language?:           string;
  newsType?:           string;
  newsTypeName?:       string;
  originalArticleLink?: string;
  published:           number;
  tags?:               string[];
  views?:              number;
}

interface NordnetNewsDetail {
  id:                    string;
  headline:              string;
  articleMarkdownText?:  string;
  agency?:               { id: string; name: string; logoLink?: string };
  instruments?:          NordnetNewsInstrument[];
  language?:             string;
  newsType?:             string;
  published:             number;
  tags?:                 string[];
  views?:                number;
}

export interface NordnetNewsRefreshConfig {
  refreshIntervalMs?: number;
  fetchLimit?:        number;
}

const DEFAULT_CONFIG: Required<NordnetNewsRefreshConfig> = {
  refreshIntervalMs: 15 * 60 * 1000,  // 15 min
  fetchLimit:        50,
};

export class NordnetNewsRefreshService {
  private static instance: NordnetNewsRefreshService | null = null;

  private db:     NewsArticleDb;
  private config: Required<NordnetNewsRefreshConfig>;

  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private lastRefresh = 0;

  private constructor(
    db:      NewsArticleDb,
    config?: NordnetNewsRefreshConfig,
  ) {
    this.db     = db;
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  static create(
    db:      NewsArticleDb,
    config?: NordnetNewsRefreshConfig,
  ): NordnetNewsRefreshService {
    if (NordnetNewsRefreshService.instance) {
      NordnetNewsRefreshService.instance.destroy();
    }
    NordnetNewsRefreshService.instance = new NordnetNewsRefreshService(db, config);
    return NordnetNewsRefreshService.instance;
  }

  static getInstance(): NordnetNewsRefreshService | null {
    return NordnetNewsRefreshService.instance;
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────────

  start(): void {
    if (this.running) return;
    this.running = true;
    console.log('[nordnet-news] Starting news refresh service');

    void this.refreshAll();
    this.refreshTimer = setInterval(
      () => void this.refreshAll(),
      this.config.refreshIntervalMs,
    );
    if (this.refreshTimer.unref) this.refreshTimer.unref();
  }

  destroy(): void {
    this.running = false;
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    console.log('[nordnet-news] Service destroyed');
  }

  // ── Refresh ─────────────────────────────────────────────────────────────────

  private async refreshAll(): Promise<void> {
    await this.refreshNews();
    await this.refreshInstrumentNews();
  }

  async refreshNews(): Promise<{ inserted: number; updated: number; errors: number }> {
    console.log('[nordnet-news] Fetching latest news...');
    let inserted = 0;
    let updated  = 0;
    let errors   = 0;

    try {
      const previews = await this.fetchNewsPreviews();
      console.log(`[nordnet-news] Fetched ${previews.length} news previews`);

      for (const preview of previews) {
        try {
          const symbols = (preview.instruments ?? [])
            .map(i => i.symbol)
            .filter((s): s is string => !!s);

          const existing = await this.db.nordnetNewsArticle.findUnique({
            where: { externalId: preview.id },
          });

          const data: Record<string, unknown> = {
            externalId:    preview.id,
            headline:      preview.headline,
            intro:         preview.intro ?? null,
            agencyId:      preview.agency?.id ?? null,
            agencyName:    preview.agency?.name ?? null,
            agencyLogoUrl: preview.agency?.logoLink ?? null,
            newsType:      preview.newsType ?? null,
            language:      preview.language ?? null,
            tags:          preview.tags ?? [],
            symbols,
            instrumentData: preview.instruments ?? null,
            originalLink:  preview.originalArticleLink ?? null,
            publishedAt:   new Date(preview.published),
            views:         preview.views ?? 0,
          };

          await this.db.nordnetNewsArticle.upsert({
            where:  { externalId: preview.id },
            create: data,
            update: {
              views: preview.views ?? 0,
              tags:  preview.tags ?? [],
            },
          });

          if (existing) updated++;
          else inserted++;
        } catch (e) {
          errors++;
          console.warn(`[nordnet-news] Failed to upsert article ${preview.id}:`, (e as Error).message);
        }
      }

      this.lastRefresh = Date.now();
      console.log(`[nordnet-news] Refresh complete — ${inserted} new, ${updated} updated, ${errors} errors`);
    } catch (e) {
      console.warn('[nordnet-news] Refresh failed:', (e as Error).message);
      errors++;
    }

    return { inserted, updated, errors };
  }

  /**
   * Fetch per-instrument news for watchlist symbols using the screening API.
   * This ensures agents have instrument-specific news that may not appear
   * in the general main feed.
   */
  private lastInstrumentNewsRefresh = 0;

  private async refreshInstrumentNews(): Promise<void> {
    if (!this.db.watchlistEntry || !this.db.instrumentFundamentals) return;

    // During market hours: every cycle (15 min). Off-hours/weekends: every 2 hours.
    // Breaking news (wars, crises, earnings surprises) can happen any time.
    const hour = new Date().getUTCHours();
    const day  = new Date().getUTCDay();
    const isMarketHours = day > 0 && day < 6 && hour >= 6 && hour < 18;
    const OFF_HOURS_INTERVAL_MS = 2 * 60 * 60 * 1000; // 2 hours

    if (!isMarketHours && this.lastInstrumentNewsRefresh > 0) {
      const elapsed = Date.now() - this.lastInstrumentNewsRefresh;
      if (elapsed < OFF_HOURS_INTERVAL_MS) {
        console.log(`[nordnet:news] Skipping instrument news — off-hours, next in ${Math.round((OFF_HOURS_INTERVAL_MS - elapsed) / 60000)}min`);
        return;
      }
    }

    try {
      const watchlist = await this.db.watchlistEntry.findMany({
        where: { active: true },
      });
      if (watchlist.length === 0) {
        console.log('[nordnet:news] Skipping instrument news — no active watchlist entries');
        return;
      }
      console.log(`[nordnet:news] Instrument news cycle starting — ${watchlist.length} watchlist symbols, market=${isMarketHours ? 'OPEN' : 'CLOSED'}`);

      const symbols = watchlist.map(w => w.symbol.toUpperCase());

      const instruments = await this.db.instrumentFundamentals.findMany({
        where: { symbol: { in: symbols } },
        select: { symbol: true, displaySlug: true, nordnetInstrId: true },
      } as Record<string, unknown>);

      const slugMap = new Map<string, string>();
      for (const inst of instruments) {
        const slug = inst.displaySlug as string | null;
        if (slug) slugMap.set(inst.symbol as string, slug);
      }

      let totalInserted = 0;
      const MAX_PER_CYCLE = 10;
      const DELAY_MS = 500;

      const { fetchScreeningData } = await import('./nordnet-screening-cache.js');

      const slugEntries = Array.from(slugMap.entries()).slice(0, MAX_PER_CYCLE);
      for (const [symbol, slug] of slugEntries) {
        try {
          const data = await fetchScreeningData(slug);
          if (!data) continue;
          const np = data.newsPreviews as Record<string, unknown> | undefined;
          const rawNews = (np?.news as Array<Record<string, unknown>>) ?? [];

          for (const n of rawNews.slice(0, 10)) {
            const externalId = n.id as string;
            if (!externalId) continue;

            const existing = await this.db.nordnetNewsArticle.findUnique({
              where: { externalId },
            });
            if (existing) continue;

            const agency = n.agency as Record<string, unknown> | undefined;
            const instruments = (n.instruments as Array<Record<string, unknown>>) ?? [];
            const newsSymbols = instruments.map(i => i.symbol as string).filter(Boolean);

            await this.db.nordnetNewsArticle.upsert({
              where:  { externalId },
              create: {
                externalId,
                headline:      (n.headline as string) ?? '',
                intro:         (n.intro as string) ?? null,
                agencyId:      (agency?.id as string) ?? null,
                agencyName:    (agency?.name as string) ?? null,
                agencyLogoUrl: (agency?.logoLink as string) ?? null,
                newsType:      (n.newsType as string) ?? null,
                language:      (n.language as string) ?? null,
                tags:          (n.tags as string[]) ?? [],
                symbols:       newsSymbols.length > 0 ? newsSymbols : [symbol],
                instrumentData: instruments.length > 0 ? instruments : null,
                originalLink:  (n.originalArticleLink as string) ?? null,
                publishedAt:   n.published ? new Date(n.published as number) : new Date(),
                views:         (n.views as number) ?? 0,
              },
              update: {
                views: (n.views as number) ?? 0,
              },
            });
            totalInserted++;
          }

          if (DELAY_MS > 0) await new Promise(r => setTimeout(r, DELAY_MS));
        } catch (e) {
          console.warn(`[nordnet-news] instrument news fetch failed for ${symbol}:`, (e as Error).message);
        }
      }

      this.lastInstrumentNewsRefresh = Date.now();

      if (totalInserted > 0) {
        console.log(`[nordnet-news] Instrument-specific news: ${totalInserted} new articles from ${slugEntries.length} symbols`);
      }
    } catch (e) {
      console.warn('[nordnet-news] refreshInstrumentNews failed:', (e as Error).message);
    }
  }

  async forceRefresh(): Promise<{ total: number; errors: number }> {
    console.log('[nordnet-news] Force refresh triggered');
    const result = await this.refreshNews();
    return {
      total:  result.inserted + result.updated,
      errors: result.errors,
    };
  }

  // ── Lazy body fetch ─────────────────────────────────────────────────────────

  async fetchArticleBody(externalId: string): Promise<string | null> {
    try {
      console.log(`[nordnet:news] FETCH      article body ${externalId}`);
      const t0 = Date.now();
      const res = await fetch(
        `${NEWS_API_BASE}/${externalId}?includeInstruments=true&noViewCount=false`,
        { headers: COMMON_HEADERS },
      );
      const elapsed = Date.now() - t0;
      if (!res.ok) {
        console.warn(`[nordnet:news] HTTP ${res.status} article body ${externalId} (${elapsed}ms)`);
        return null;
      }

      const detail = (await res.json()) as NordnetNewsDetail;
      const body = detail.articleMarkdownText ?? null;

      if (body) {
        await this.db.nordnetNewsArticle.update({
          where: { externalId },
          data:  {
            body,
            bodyFetchedAt: new Date(),
            views: detail.views ?? undefined,
          },
        });
      }

      return body;
    } catch (e) {
      console.warn(`[nordnet-news] fetchArticleBody failed for ${externalId}:`, (e as Error).message);
      return null;
    }
  }

  // ── Status ──────────────────────────────────────────────────────────────────

  async getStatus(): Promise<{
    running:      boolean;
    lastRefresh:  string | null;
    articleCount: number;
  }> {
    const count = await this.db.nordnetNewsArticle.count();
    return {
      running:      this.running,
      lastRefresh:  this.lastRefresh ? new Date(this.lastRefresh).toISOString() : null,
      articleCount: count,
    };
  }

  // ── Private helpers ─────────────────────────────────────────────────────────

  private async fetchNewsPreviews(): Promise<NordnetNewsPreview[]> {
    const params = new URLSearchParams({
      includeInstruments: 'true',
      offset:             '0',
      limit:              String(this.config.fetchLimit),
      agencies:           DEFAULT_AGENCIES,
    });

    console.log(`[nordnet:news] FETCH      preview/main (limit=${this.config.fetchLimit})`);
    const t0 = Date.now();
    const res = await fetch(
      `${NEWS_API_BASE}/preview/main?${params}`,
      { headers: COMMON_HEADERS },
    );
    const elapsed = Date.now() - t0;

    if (!res.ok) {
      console.warn(`[nordnet:news] HTTP ${res.status} from preview/main (${elapsed}ms)`);
      throw new Error(`HTTP ${res.status} from news preview API`);
    }

    const data = (await res.json()) as { news: NordnetNewsPreview[] };
    const news = data.news ?? [];
    console.log(`[nordnet:news] OK         preview/main — ${news.length} articles (${elapsed}ms)`);
    return news;
  }
}
