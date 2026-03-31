// ─────────────────────────────────────────────────────────────────────────────
// SharevillePulseService — aggregated social discussion metrics
//
// Fetches Shareville thread data for watched instruments (watchlist + open
// positions) every 30 minutes during market hours. Computes per-instrument
// daily pulse metrics (thread count, engagement, velocity) and persists
// notable posts (high follower count, high engagement).
//
// Usage:
//   const svc = SharevillePulseService.create(adapter, db);
//   svc.start();
// ─────────────────────────────────────────────────────────────────────────────

import type { NordnetMarketDataAdapter } from '../adapters/nordnet.js';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SHAREVILLE_API = 'https://api.prod.nntech.io/shareville/v3/contents';

const COMMON_HEADERS: Record<string, string> = {
  Accept:       '*/*',
  Origin:       'https://www.nordnet.se',
  Referer:      'https://www.nordnet.se/',
  'User-Agent': BROWSER_UA,
  'x-locale':   'sv-SE',
};

const NOTABLE_MIN_FOLLOWERS = 50;
const NOTABLE_MIN_LIKES     = 5;
const NOTABLE_MIN_REPLIES   = 5;
const MAX_INSTRUMENTS       = 20;
const DELAY_BETWEEN_CALLS   = 500;

// ── DB interface ────────────────────────────────────────────────────────────

export interface SharevillePulseDb {
  sharevillePulse: {
    upsert(args: {
      where:  Record<string, unknown>;
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }): Promise<unknown>;
    findMany(args: Record<string, unknown>): Promise<Record<string, unknown>[]>;
    count(args?: Record<string, unknown>): Promise<number>;
  };
  sharevillePost: {
    upsert(args: {
      where:  Record<string, unknown>;
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }): Promise<unknown>;
    findMany(args: Record<string, unknown>): Promise<Record<string, unknown>[]>;
    count(args?: Record<string, unknown>): Promise<number>;
  };
  watchlistEntry: {
    findMany(args: Record<string, unknown>): Promise<Record<string, unknown>[]>;
  };
  trade: {
    findMany(args: Record<string, unknown>): Promise<Record<string, unknown>[]>;
  };
  instrumentFundamentals: {
    findMany(args: Record<string, unknown>): Promise<Record<string, unknown>[]>;
  };
}

// ── Shareville API types ────────────────────────────────────────────────────

interface SVProfile {
  id:            string;
  username:      string;
  followerCount: number;
  country?:      string;
}

interface SVReaction {
  type:  string;
  count: number;
}

interface SVRoot {
  id:         string;
  message:    string;
  createdAt:  number;
  profile:    SVProfile;
  reactions:  SVReaction[];
  childCount: number;
  status:     string;
}

interface SVThread {
  root:            SVRoot;
  totalChildCount: number;
  context: {
    instrument: {
      id:                  string;
      name:                string;
      legacyInstrumentId:  number;
      iconUrl?:            string;
    };
  };
}

interface SVResponse {
  threads: SVThread[];
}

export interface SharevillePulseConfig {
  refreshIntervalMs?: number;
}

const DEFAULT_CONFIG: Required<SharevillePulseConfig> = {
  refreshIntervalMs: 30 * 60 * 1000, // 30 min
};

// ── Service ─────────────────────────────────────────────────────────────────

export class SharevillePulseService {
  private static instance: SharevillePulseService | null = null;

  private adapter: NordnetMarketDataAdapter;
  private db:      SharevillePulseDb;
  private config:  Required<SharevillePulseConfig>;

  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private running     = false;
  private lastRefresh = 0;
  private lastCycleSymbols: string[] = [];
  private lastCyclePulses:  number   = 0;
  private lastCyclePosts:   number   = 0;

  private constructor(
    adapter: NordnetMarketDataAdapter,
    db:      SharevillePulseDb,
    config?: SharevillePulseConfig,
  ) {
    this.adapter = adapter;
    this.db      = db;
    this.config  = { ...DEFAULT_CONFIG, ...config };
  }

  static create(
    adapter: NordnetMarketDataAdapter,
    db:      SharevillePulseDb,
    config?: SharevillePulseConfig,
  ): SharevillePulseService {
    if (SharevillePulseService.instance) {
      SharevillePulseService.instance.destroy();
    }
    SharevillePulseService.instance = new SharevillePulseService(adapter, db, config);
    return SharevillePulseService.instance;
  }

  static getInstance(): SharevillePulseService | null {
    return SharevillePulseService.instance;
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  start(): void {
    if (this.running) return;
    this.running = true;
    console.log('[shareville] Starting pulse service');

    void this.refresh();
    this.refreshTimer = setInterval(
      () => void this.refresh(),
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
    console.log('[shareville] Service destroyed');
  }

  // ── Refresh ───────────────────────────────────────────────────────────────

  private lastPulseRefresh = 0;

  async refresh(): Promise<{ symbols: number; pulses: number; posts: number; errors: number }> {
    // Market hours: every cycle (30 min). Off-hours/weekends: every 4 hours.
    const hour = new Date().getUTCHours();
    const day  = new Date().getUTCDay();
    const isMarketHours = day > 0 && day < 6 && hour >= 6 && hour < 18;
    const OFF_HOURS_INTERVAL_MS = 4 * 60 * 60 * 1000;

    if (!isMarketHours && this.lastPulseRefresh > 0) {
      const elapsed = Date.now() - this.lastPulseRefresh;
      if (elapsed < OFF_HOURS_INTERVAL_MS) {
        console.log(`[shareville] Skipping pulse refresh — off-hours, next in ${Math.round((OFF_HOURS_INTERVAL_MS - elapsed) / 60000)}min`);
        return { symbols: 0, pulses: 0, posts: 0, errors: 0 };
      }
    }

    let pulses = 0;
    let posts  = 0;
    let errors = 0;

    try {
      const symbols = await this.getWatchedSymbols();
      if (symbols.length === 0) {
        console.log('[shareville] No watched symbols — skipping');
        this.lastRefresh = Date.now();
        return { symbols: 0, pulses: 0, posts: 0, errors: 0 };
      }

      console.log(`[shareville] Refreshing pulse for ${symbols.length} symbols`);
      this.lastCycleSymbols = symbols.map(s => s.symbol);

      for (const { symbol, instrumentId } of symbols.slice(0, MAX_INSTRUMENTS)) {
        try {
          const result = await this.processInstrument(symbol, instrumentId);
          pulses += result.pulseUpserted ? 1 : 0;
          posts  += result.postsUpserted;
        } catch (e) {
          errors++;
          console.warn(`[shareville] Error processing ${symbol}:`, (e as Error).message);
        }
        await sleep(DELAY_BETWEEN_CALLS);
      }

      this.lastRefresh     = Date.now();
      this.lastCyclePulses = pulses;
      this.lastCyclePosts  = posts;
      console.log(`[shareville] Refresh complete — ${pulses} pulses, ${posts} notable posts, ${errors} errors`);
    } catch (e) {
      errors++;
      console.warn('[shareville] Refresh failed:', (e as Error).message);
    }

    this.lastPulseRefresh = Date.now();
    return { symbols: this.lastCycleSymbols.length, pulses, posts, errors };
  }

  async forceRefresh(): Promise<{ total: number; errors: number }> {
    console.log('[shareville] Force refresh triggered');
    const result = await this.refresh();
    return { total: result.pulses + result.posts, errors: result.errors };
  }

  // ── Status ────────────────────────────────────────────────────────────────

  async getStatus(): Promise<{
    running:      boolean;
    lastRefresh:  string | null;
    pulseCount:   number;
    postCount:    number;
    lastCycleSymbols: string[];
    lastCyclePulses:  number;
    lastCyclePosts:   number;
  }> {
    const [pulseCount, postCount] = await Promise.all([
      this.db.sharevillePulse.count(),
      this.db.sharevillePost.count(),
    ]);
    return {
      running:      this.running,
      lastRefresh:  this.lastRefresh ? new Date(this.lastRefresh).toISOString() : null,
      pulseCount,
      postCount,
      lastCycleSymbols: this.lastCycleSymbols,
      lastCyclePulses:  this.lastCyclePulses,
      lastCyclePosts:   this.lastCyclePosts,
    };
  }

  // ── Private: get watched instruments ──────────────────────────────────────

  private async getWatchedSymbols(): Promise<Array<{ symbol: string; instrumentId: number }>> {
    const [watchlist, trades] = await Promise.all([
      this.db.watchlistEntry.findMany({
        where: { active: true },
        select: { symbol: true },
      }),
      this.db.trade.findMany({
        where: { status: 'OPEN' },
        select: { symbol: true },
      }),
    ]);

    const symbolSet = new Set<string>();
    for (const w of watchlist) symbolSet.add((w as any).symbol as string);
    for (const t of trades) symbolSet.add((t as any).symbol as string);

    if (symbolSet.size === 0) return [];

    // Resolve instrument IDs from InstrumentFundamentals (has nordnetInstrId)
    const fundamentals = await this.db.instrumentFundamentals.findMany({
      where: {
        symbol: { in: [...symbolSet] },
        nordnetInstrId: { not: null },
      },
      select: { symbol: true, nordnetInstrId: true },
    });

    return (fundamentals as any[])
      .filter(f => f.nordnetInstrId != null)
      .map(f => ({ symbol: f.symbol as string, instrumentId: f.nordnetInstrId as number }));
  }

  // ── Private: process one instrument ───────────────────────────────────────

  private async processInstrument(
    symbol: string,
    instrumentId: number,
  ): Promise<{ pulseUpserted: boolean; postsUpserted: number }> {
    const threads = await this.fetchThreads(instrumentId);
    if (threads.length === 0) {
      return { pulseUpserted: false, postsUpserted: 0 };
    }

    const now    = new Date();
    const today  = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const cutoff = now.getTime() - 24 * 60 * 60 * 1000;

    // Filter threads from last 24h
    const recentThreads = threads.filter(t => t.root.createdAt > cutoff);
    const usernames     = new Set(recentThreads.map(t => t.root.profile.username));

    const threadCount      = recentThreads.length;
    const replyCount       = recentThreads.reduce((s, t) => s + t.totalChildCount, 0);
    const uniqueCommenters = usernames.size;

    let totalLikes = 0;
    let maxLikes   = 0;
    let highFollowerPosts = 0;

    for (const t of recentThreads) {
      const likes = t.root.reactions.find(r => r.type === 'LIKE')?.count ?? 0;
      totalLikes += likes;
      if (likes > maxLikes) maxLikes = likes;
      if (t.root.profile.followerCount >= NOTABLE_MIN_FOLLOWERS) highFollowerPosts++;
    }

    // Compute velocity ratio: today's threadCount vs 7-day average
    let velocityRatio: number | null = null;
    try {
      const sevenDaysAgo = new Date(today.getTime() - 7 * 24 * 60 * 60 * 1000);
      const pastPulses = await this.db.sharevillePulse.findMany({
        where: {
          symbol,
          date: { gte: sevenDaysAgo, lt: today },
        },
        select: { threadCount: true },
      });
      if (pastPulses.length > 0) {
        const avgCount = (pastPulses as any[]).reduce(
          (s: number, p: any) => s + (p.threadCount as number), 0,
        ) / pastPulses.length;
        velocityRatio = avgCount > 0 ? Math.round((threadCount / avgCount) * 100) / 100 : null;
      }
    } catch { /* skip velocity computation on first run */ }

    // Upsert pulse
    await this.db.sharevillePulse.upsert({
      where: { symbol_date: { symbol, date: today } },
      create: {
        symbol,
        instrumentId,
        date: today,
        threadCount,
        replyCount,
        uniqueCommenters,
        totalLikes,
        maxLikes,
        highFollowerPosts,
        velocityRatio,
      },
      update: {
        threadCount,
        replyCount,
        uniqueCommenters,
        totalLikes,
        maxLikes,
        highFollowerPosts,
        velocityRatio,
      },
    });

    // Upsert notable posts
    let postsUpserted = 0;
    for (const t of recentThreads) {
      const likes   = t.root.reactions.find(r => r.type === 'LIKE')?.count ?? 0;
      const replies = t.totalChildCount;
      const followers = t.root.profile.followerCount;

      const isNotable =
        followers >= NOTABLE_MIN_FOLLOWERS ||
        likes     >= NOTABLE_MIN_LIKES     ||
        replies   >= NOTABLE_MIN_REPLIES;

      if (!isNotable) continue;

      try {
        await this.db.sharevillePost.upsert({
          where: { externalId: t.root.id },
          create: {
            externalId:    t.root.id,
            symbol,
            instrumentId,
            username:      t.root.profile.username,
            followerCount: followers,
            message:       t.root.message,
            likes,
            replies,
            publishedAt:   new Date(t.root.createdAt),
          },
          update: {
            likes,
            replies,
            followerCount: followers,
          },
        });
        postsUpserted++;
      } catch (e) {
        console.warn(`[shareville] Failed to upsert post ${t.root.id}:`, (e as Error).message);
      }
    }

    return { pulseUpserted: true, postsUpserted };
  }

  // ── Private: fetch threads from Shareville API ────────────────────────────

  private async fetchThreads(instrumentId: number): Promise<SVThread[]> {
    try {
      const params = new URLSearchParams({
        instrumentId: String(instrumentId),
        limit:        '25',
        childLimit:   '1',
        language:     'sv',
      });

      console.log(`[shareville] FETCH      threads instrumentId=${instrumentId}`);
      const t0 = Date.now();
      const res = await fetch(`${SHAREVILLE_API}?${params}`, {
        headers: COMMON_HEADERS,
      });
      const elapsed = Date.now() - t0;

      if (!res.ok) {
        console.warn(`[shareville] HTTP ${res.status} instrumentId=${instrumentId} (${elapsed}ms)`);
        return [];
      }

      const data = (await res.json()) as SVResponse;
      const threads = data.threads ?? [];
      console.log(`[shareville] OK         instrumentId=${instrumentId} — ${threads.length} threads (${elapsed}ms)`);
      return threads;
    } catch (e) {
      console.warn(`[shareville] FAIL       instrumentId=${instrumentId}: ${(e as Error).message}`);
      return [];
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
