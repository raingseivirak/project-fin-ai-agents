import { db }    from '@finai/database';
import { pubsub } from '../server.js';
import type { GraphQLResolveInfo } from 'graphql';
import { MacroEventsService } from '@finai/calendar';
import { DEFAULT_ROUTING_TABLE, LLMRouter } from '@finai/llm-router';
import { MontroseSessionManager } from '@finai/market-data/montrose-session';
import { NordnetDataRefreshService, NordnetNewsRefreshService, SharevillePulseService, fetchScreeningData, fetchSharevilleThreads } from '@finai/market-data';
import { Redis } from 'ioredis';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

function parseSharevilleThreads(threads: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return threads.map(t => {
    const root = (t.root ?? t) as Record<string, unknown>;
    const profile = root.profile as Record<string, unknown> | undefined;
    const reactions = (root.reactions as Array<Record<string, unknown>>) ?? [];
    const likeReaction = reactions.find(r => r.type === 'LIKE');
    return {
      id:          root.id,
      message:     (root.translation as Record<string, unknown>)?.message ?? root.message ?? '',
      username:    profile?.username ?? 'Unknown',
      avatarUrl:   profile?.avatarUri ?? null,
      likes:       (likeReaction?.count as number) ?? 0,
      replies:     (root.childCount as number) ?? 0,
      publishedAt: root.createdAt ? new Date(root.createdAt as number) : new Date(),
    };
  });
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

const REDIS_URL       = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
const CONTROL_CHANNEL = 'finai:control';
const STATUS_KEY      = 'finai:runner:status';

const redisCtrl = new Redis(REDIS_URL);
redisCtrl.on('error', () => {});

const DEFAULT_RUNNER_STATUS = {
  running: false, phase: 'CLOSED', startedAt: null, stoppedAt: null,
  cycleCount: 0, lastCycleAt: null, lastCycleDurationMs: null,
};

async function getRunnerStatus() {
  try {
    const raw = await redisCtrl.get(STATUS_KEY);
    return raw ? JSON.parse(raw) : DEFAULT_RUNNER_STATUS;
  } catch {
    return DEFAULT_RUNNER_STATUS;
  }
}

function buildMontroseSessionStatus() {
  try {
    const mgr = MontroseSessionManager.getInstance();
    const status = mgr.getStatus();
    const cookies = mgr.getCookies();
    return {
      connected:     !mgr.isExpired(),
      expired:       mgr.isExpired(),
      lastRefreshAt: status.lastRefreshAt?.toISOString() ?? null,
      refreshCount:  status.refreshCount,
      cookiePreview: cookies.atCookie ? `${cookies.atCookie.slice(0, 16)}...` : null,
    };
  } catch {
    return {
      connected: false, expired: true,
      lastRefreshAt: null, refreshCount: 0, cookiePreview: null,
    };
  }
}

function updateEnvFile(updates: Record<string, string>): void {
  const envPath = resolve(process.cwd(), '.env');
  let content = readFileSync(envPath, 'utf8');
  for (const [key, value] of Object.entries(updates)) {
    const regex = new RegExp(`^${key}=.*$`, 'm');
    if (regex.test(content)) {
      content = content.replace(regex, `${key}=${value}`);
    } else {
      content += `\n${key}=${value}`;
    }
  }
  writeFileSync(envPath, content, 'utf8');
}

async function sendControl(cmd: 'start' | 'stop' | 'restart') {
  try {
    await redisCtrl.publish(CONTROL_CHANNEL, cmd);
  } catch {
    // Redis optional
  }
  // Return optimistic status immediately; runner will update Redis async
  const current = await getRunnerStatus();
  if (cmd === 'stop')  return { ...current, running: false };
  if (cmd === 'start') return { ...current, running: true };
  return { ...current, running: true };
}

interface Ctx { db: typeof db; pubsub: typeof pubsub }

export const resolvers = {
  Query: {
    goals: async (_: unknown, { status }: { status?: string }, { db: prisma }: Ctx) => {
      return prisma.tradingGoal.findMany({
        where:   status ? { status: status as never } : undefined,
        orderBy: { createdAt: 'desc' },
        include: { trades: true },
      });
    },

    goal: async (_: unknown, { id }: { id: string }, { db: prisma }: Ctx) => {
      return prisma.tradingGoal.findUnique({ where: { id }, include: { trades: { include: { evaluation: true } } } });
    },

    trades: async (_: unknown, { status, limit = 50 }: { status?: string; limit?: number }, { db: prisma }: Ctx) => {
      return prisma.trade.findMany({
        where:   status ? { status: status as never } : undefined,
        orderBy: { createdAt: 'desc' },
        take:    limit,
        include: { evaluation: true },
      });
    },

    trade: async (_: unknown, { id }: { id: string }, { db: prisma }: Ctx) => {
      return prisma.trade.findUnique({ where: { id }, include: { evaluation: true } });
    },

    portfolio: async (_: unknown, __: unknown, { db: prisma }: Ctx) => {
      const snap = await prisma.portfolioSnapshot.findFirst({ orderBy: { timestamp: 'desc' } });
      if (!snap) {
        const cash = parseFloat(process.env['INITIAL_CASH'] ?? '100000');
        return {
          timestamp: new Date(), totalValue: cash, cashBalance: cash,
          investedValue: 0, dailyPnl: 0, dailyPnlPct: 0, totalPnl: 0,
          drawdownPct: 0, peakValue: cash,
          currency: process.env['SIM_CURRENCY'] ?? 'SEK',
          positions: [],
        };
      }
      return {
        ...snap,
        totalValue:    Number(snap.totalValue),
        cashBalance:   Number(snap.cashBalance),
        investedValue: Number(snap.investedValue),
        dailyPnl:      Number(snap.dailyPnl),
        dailyPnlPct:   Number(snap.dailyPnlPct),
        totalPnl:      Number(snap.totalPnl),
        drawdownPct:   Number(snap.drawdownPct),
        peakValue:     Number(snap.peakValue),
        positions:     Array.isArray(snap.positionsJson) ? snap.positionsJson : [],
      };
    },

    pendingActions: async (_: unknown, { status }: { status?: string }, { db: prisma }: Ctx) => {
      return prisma.pendingAction.findMany({
        where:   status ? { status: status as never } : { status: { in: ['PENDING_USER', 'AUTO_APPROVED'] as never[] } },
        orderBy: { createdAt: 'desc' },
      });
    },

    agents: async () => {
      // In-memory agent status — future: read from Redis
      return [];
    },

    agentLogs: async (_: unknown, { agentName, level, limit = 100 }: { agentName?: string; level?: string; limit?: number }, { db: prisma }: Ctx) => {
      return prisma.agentLog.findMany({
        where: {
          ...(agentName ? { agentName } : {}),
          ...(level ? { level } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take:    limit,
      });
    },

    alerts: async (_: unknown, { unreadOnly = false, limit = 200 }: { unreadOnly?: boolean; limit?: number }, { db: prisma }: Ctx) => {
      return prisma.alertRecord.findMany({
        where:   unreadOnly ? { readAt: null } : undefined,
        orderBy: { createdAt: 'desc' },
        take:    limit,
      });
    },

    todayGameplan: async (_: unknown, __: unknown, { db: prisma }: Ctx) => {
      const today = new Date().toISOString().slice(0, 10);
      return prisma.dailyGameplan.findUnique({ where: { date: today } });
    },

    eventLog: async (
      _: unknown,
      { limit = 100, agentName, eventType, symbol, after }: {
        limit?: number;
        agentName?: string;
        eventType?: string;
        symbol?: string;
        after?: string;
      },
      { db: prisma }: Ctx,
    ) => {
      const where: Record<string, unknown> = {};
      if (agentName) where['emitter'] = agentName;
      if (eventType) where['type'] = eventType;
      if (symbol) {
        where['payload'] = { path: ['symbol'], equals: symbol };
      }
      if (after) {
        where['createdAt'] = { gte: new Date(after) };
      }
      return prisma.eventLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
      });
    },

    brokerHealth: async () => {
      // Returns broker health status from the BrokerRouterService
      // The BrokerRouterService is a singleton in the agents process; the API process
      // reads cached health data via a shared mechanism (Redis or direct import).
      // When running in the same process (e.g. tests), import directly:
      try {
        const mod = await import('@finai/agents/services/broker-router-service' as string);
        const router = mod.BrokerRouterService.getInstance();
        const status = router.getHealthStatus() as Record<string, { healthy: boolean; lastCheck: Date; latencyMs: number }>;
        return Object.entries(status).map(([broker, info]) => ({
          broker,
          healthy: info.healthy,
          lastCheck: info.lastCheck,
          latencyMs: info.latencyMs,
        }));
      } catch {
        // If agents package is not available in this process, return empty
        return [];
      }
    },

    calendarEvents: async (
      _: unknown,
      { symbols, withinDays = 30 }: { symbols?: string[]; withinDays?: number },
      { db: prisma }: Ctx,
    ) => {
      const events: Array<{
        id: string;
        symbol: string | null;
        eventType: string;
        title: string;
        date: Date;
        details: Record<string, unknown> | null;
      }> = [];

      const now   = new Date();
      const until = new Date(now.getTime() + withinDays * 24 * 60 * 60 * 1000);

      // ── Earnings + Dividend events from InstrumentFundamentals DB ──────────
      // These are populated by the Nordnet refresh service regardless of which
      // market data adapter is active for trading.
      const symbolFilter = symbols && symbols.length > 0
        ? { symbol: { in: symbols.map(s => s.toUpperCase()) } }
        : {};

      const instrumentsWithReport = await prisma.instrumentFundamentals.findMany({
        where: {
          ...symbolFilter,
          reportDate: { gte: now, lte: until },
        },
        select: { symbol: true, name: true, iconUrl: true, reportDate: true, reportType: true, reportDescription: true },
      });

      for (const inst of instrumentsWithReport) {
        if (!inst.reportDate) continue;
        events.push({
          id: `earnings-${inst.symbol}-${inst.reportDate.toISOString().slice(0, 10)}`,
          symbol: inst.symbol,
          eventType: 'EARNINGS',
          title: inst.reportDescription
            ?? `${inst.name ?? inst.symbol} ${inst.reportType ?? 'Earnings Report'}`,
          date: inst.reportDate,
          details: {
            reportType: inst.reportType ?? null,
            companyName: inst.name ?? null,
            iconUrl: inst.iconUrl ?? null,
          },
        });
      }

      const instrumentsWithDividend = await prisma.instrumentFundamentals.findMany({
        where: {
          ...symbolFilter,
          dividendDate: { gte: now, lte: until },
        },
        select: { symbol: true, name: true, iconUrl: true, dividendDate: true, dividendAmount: true, dividendCurrency: true, excludingDate: true },
      });

      for (const inst of instrumentsWithDividend) {
        if (!inst.dividendDate) continue;
        const amountStr = inst.dividendAmount != null
          ? ` — ${inst.dividendAmount.toFixed(2)} ${inst.dividendCurrency ?? ''}`
          : '';
        events.push({
          id: `dividend-${inst.symbol}-${inst.dividendDate.toISOString().slice(0, 10)}`,
          symbol: inst.symbol,
          eventType: 'DIVIDEND',
          title: `${inst.name ?? inst.symbol} Dividend${amountStr}`,
          date: inst.dividendDate,
          details: {
            amount: inst.dividendAmount ?? null,
            currency: inst.dividendCurrency ?? null,
            excludingDate: inst.excludingDate?.toISOString() ?? null,
            companyName: inst.name ?? null,
            iconUrl: inst.iconUrl ?? null,
          },
        });
      }

      // ── Macro events (deterministic schedules — FOMC, CPI, NFP, etc.) ─────
      const macroSvc = MacroEventsService.getInstance();
      const macroEvents = macroSvc.getUpcomingMacroEvents(withinDays);
      for (const m of macroEvents) {
        events.push({
          id: `macro-${m.name.replace(/\s+/g, '-').toLowerCase()}-${m.date.toISOString().slice(0, 10)}`,
          symbol: null,
          eventType: 'MACRO',
          title: m.name,
          date: m.date,
          details: {
            country: m.country,
            importance: m.importance,
            category: m.category,
          },
        });
      }

      events.sort((a, b) => a.date.getTime() - b.date.getTime());

      return events;
    },

    systemConfig: () => {
      const routingEntries = Object.entries(DEFAULT_ROUTING_TABLE).map(
        ([taskType, entry]: [string, any]) => ({
          taskType,
          provider: entry.provider,
          model: entry.model,
          fallbacks: (entry.fallbacks ?? []).map((f: any) => ({
            provider: f.provider,
            model: f.model,
          })),
        }),
      );

      // Read exchange mappings from env
      const exchangeMappingsRaw = process.env['EXCHANGE_MAPPINGS'] ?? 'XNYS:paper,XNAS:paper,XSTO:nordnet';
      const exchangeMappings = exchangeMappingsRaw.split(',').map((pair) => {
        const [exchange, adapter] = pair.split(':');
        return { exchange: exchange ?? '', adapter: adapter ?? 'paper' };
      });

      return {
        brokerAdapter: process.env['BROKER_ADAPTER'] ?? 'paper',
        exchangeMappings,
        llmRouting: routingEntries,
        marketDataProvider: process.env['MARKET_DATA_PROVIDER'] ?? 'alpaca',
        paperTradingMode: (process.env['PAPER_TRADING'] ?? 'true') === 'true',
        initialCash: parseFloat(process.env['INITIAL_CASH'] ?? '100000'),
        currency: process.env['BASE_CURRENCY'] ?? 'USD',
        activeExchanges: (process.env['ACTIVE_EXCHANGES'] ?? 'XNYS,XNAS').split(','),
        orchestratorMode: process.env['ORCHESTRATOR_MODE'] ?? 'adk',
        cycleIntervalMs: parseInt(process.env['CYCLE_INTERVAL_MS'] ?? '60000', 10),
        priceWatcherIntervalMs: parseInt(process.env['PRICE_WATCHER_INTERVAL_MS'] ?? '10000', 10),
      };
    },

    agentRunnerStatus: () => getRunnerStatus(),

    watchlist: async (_: unknown, { activeOnly = true }: { activeOnly?: boolean }, { db: prisma }: Ctx) => {
      return prisma.watchlistEntry.findMany({
        where:   activeOnly ? { active: true } : undefined,
        orderBy: { addedAt: 'desc' },
      });
    },

    cycleDebriefs: async (_: unknown, { limit = 20 }: { limit?: number }, { db: prisma }: Ctx) => {
      return prisma.cycleDebrief.findMany({
        orderBy: { createdAt: 'desc' },
        take:    limit,
      });
    },

    cycleDebrief: async (_: unknown, { id }: { id: string }, { db: prisma }: Ctx) => {
      return prisma.cycleDebrief.findUnique({ where: { id } });
    },

    marketPhase: (_: unknown, { exchange }: { exchange: string }) => {
      return {
        exchange,
        phase:       'INTRADAY_NORMAL',
        isOpen:      true,
        localTime:   new Date().toTimeString().slice(0, 8),
        nextOpenAt:  null,
        nextCloseAt: null,
      };
    },

    montroseSessionStatus: () => buildMontroseSessionStatus(),

    newsArticles: async (
      _: unknown,
      { symbols, tags, newsType, search, limit = 50, offset = 0 }: {
        symbols?: string[]; tags?: string[]; newsType?: string; search?: string;
        limit?: number; offset?: number;
      },
      { db: prisma }: Ctx,
    ) => {
      const where: Record<string, unknown> = {};
      if (symbols && symbols.length > 0) {
        where['symbols'] = { hasSome: symbols.map(s => s.toUpperCase()) };
      }
      if (tags && tags.length > 0) {
        where['tags'] = { hasSome: tags };
      }
      if (newsType) {
        where['newsType'] = newsType;
      }
      if (search) {
        where['headline'] = { contains: search, mode: 'insensitive' };
      }

      return prisma.nordnetNewsArticle.findMany({
        where,
        orderBy: { publishedAt: 'desc' },
        take:    Math.min(limit, 200),
        skip:    offset,
      });
    },

    newsArticle: async (
      _: unknown,
      { id }: { id: string },
      { db: prisma }: Ctx,
    ) => {
      const article = await prisma.nordnetNewsArticle.findUnique({ where: { id } });
      if (!article) return null;

      if (!article.body) {
        const svc = NordnetNewsRefreshService.getInstance();
        if (svc) {
          const body = await svc.fetchArticleBody(article.externalId as string);
          if (body) {
            return { ...article, body };
          }
        }
      }

      return article;
    },

    newsRefreshStatus: async () => {
      const svc = NordnetNewsRefreshService.getInstance();
      if (!svc) {
        return { running: false, lastRefresh: null, articleCount: 0 };
      }
      return svc.getStatus();
    },

    nordnetRefreshStatus: () => {
      const svc = NordnetDataRefreshService.getInstance();
      if (!svc) {
        return {
          running: false, lastFullBootstrap: null, lastFundamentals: null,
          lastPriceRefresh: null, instrumentsCached: 0, isMarketHours: false,
        };
      }
      return svc.getStatus();
    },

    instrumentFundamentals: async (
      _: unknown,
      { symbol, exchange, sector, limit = 50 }: {
        symbol?: string; exchange?: string; sector?: string; limit?: number;
      },
      { db: prisma }: Ctx,
    ) => {
      const where: Record<string, unknown> = {};
      if (symbol)   where['symbol']   = symbol.toUpperCase();
      if (exchange) where['exchange'] = exchange;
      if (sector)   where['sector']   = { contains: sector, mode: 'insensitive' };

      const rows = await prisma.instrumentFundamentals.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        take:    limit,
      });

      return rows.map((r: Record<string, unknown>) => ({
        ...r,
        marketCap: r.marketCap != null ? Number(r.marketCap) : null,
        priceLast: r.priceLast != null ? Number(r.priceLast) : null,
        priceOpen: r.priceOpen != null ? Number(r.priceOpen) : null,
        priceClose: r.priceClose != null ? Number(r.priceClose) : null,
        priceHigh: r.priceHigh != null ? Number(r.priceHigh) : null,
        priceLow: r.priceLow != null ? Number(r.priceLow) : null,
        priceBid: r.priceBid != null ? Number(r.priceBid) : null,
        priceAsk: r.priceAsk != null ? Number(r.priceAsk) : null,
        volume: r.volume != null ? Number(r.volume) : null,
        turnover: r.turnover != null ? Number(r.turnover) : null,
      }));
    },

    sharevillePulse: async (
      _: unknown,
      { symbol, days = 7 }: { symbol: string; days?: number },
      { db: prisma }: Ctx,
    ) => {
      const since = new Date();
      since.setDate(since.getDate() - days);
      return (prisma as any).sharevillePulse.findMany({
        where: { symbol: symbol.toUpperCase(), date: { gte: since } },
        orderBy: { date: 'desc' },
      });
    },

    sharevillePosts: async (
      _: unknown,
      { symbol, limit = 20 }: { symbol: string; limit?: number },
      { db: prisma }: Ctx,
    ) => {
      return (prisma as any).sharevillePost.findMany({
        where: { symbol: symbol.toUpperCase() },
        orderBy: { publishedAt: 'desc' },
        take: limit,
      });
    },

    sharevillePulseStatus: async () => {
      const svc = SharevillePulseService.getInstance();
      if (!svc) {
        return {
          running: false, lastRefresh: null,
          pulseCount: 0, postCount: 0,
          lastCycleSymbols: [], lastCyclePulses: 0, lastCyclePosts: 0,
        };
      }
      return svc.getStatus();
    },

    llmCacheStats: () => {
      try {
        return LLMRouter.getInstance().getCacheStats();
      } catch {
        return { hits: 0, misses: 0, hitRate: 0, enabled: false };
      }
    },

    instrumentLiveData: async (
      _: unknown,
      { nordnetInstrId, name, symbol, exchange }: {
        nordnetInstrId: number; name?: string; symbol?: string; exchange?: string;
      },
      { db: prisma }: Ctx,
    ) => {
      let newsPreviews: Array<Record<string, unknown>> = [];
      let sharevilleThreads: Array<Record<string, unknown>> = [];
      let newsTotal = 0;
      let companySummary: string | null = null;
      let companyDescription: string | null = null;

      // Look up stored displaySlug from DB first, fall back to constructing it
      let slug: string | null = null;
      if (nordnetInstrId > 0) {
        const row = await prisma.instrumentFundamentals.findFirst({
          where: { nordnetInstrId },
          select: { displaySlug: true },
        });
        slug = (row?.displaySlug as string) ?? null;
      }
      if (!slug && name && symbol && exchange) {
        slug = slugify(name) + '-' + symbol.toLowerCase() + '-' + exchange.toLowerCase();
      }

      // Fetch via shared cache (5-min TTL, prevents hammering)
      const data = slug ? await fetchScreeningData(slug) : null;
      if (data) {
        // News previews
        const np = data.newsPreviews as Record<string, unknown> | undefined;
        if (np) {
          newsTotal = (np.total as number) ?? 0;
          const rawNews = (np.news as Array<Record<string, unknown>>) ?? [];
          newsPreviews = rawNews.map(n => ({
            id:            n.id,
            headline:      n.headline,
            agencyName:    (n.agency as Record<string, unknown>)?.name ?? null,
            agencyLogoUrl: (n.agency as Record<string, unknown>)?.logoLink ?? null,
            newsType:      n.newsType ?? null,
            publishedAt:   n.published ? new Date(n.published as string) : new Date(),
            symbols:       ((n.instruments as Array<Record<string, unknown>>) ?? [])
                             .map(i => i.symbol as string).filter(Boolean),
            instrumentIds: ((n.instruments as Array<Record<string, unknown>>) ?? [])
                             .map(i => i.instrumentId as string).filter(Boolean),
            originalLink:  n.originalArticleLink ?? null,
          }));
        }

        // Shareville content
        const sc = data.sharevilleContent as Record<string, unknown> | undefined;
        if (sc) {
          const threads = (sc.threads as Array<Record<string, unknown>>) ?? [];
          sharevilleThreads = parseSharevilleThreads(threads);
        }

        // AI news summary
        const nsp = data.newsSummaryPreview as Record<string, unknown> | undefined;
        if (nsp?.shortDescription) {
          companySummary = nsp.shortDescription as string;
        }

        // Company profile / business description
        const cp = data.companyProfile as Record<string, unknown> | undefined;
        const ci = cp?.companyIdentity as Record<string, unknown> | undefined;
        if (ci?.businessDescription) {
          companyDescription = ci.businessDescription as string;
          if (nordnetInstrId > 0) {
            prisma.instrumentFundamentals.updateMany({
              where: { nordnetInstrId },
              data: { companyDescription },
            }).catch(() => {});
          }
        }
      }

      // Fallback: fetch shareville directly if screening didn't return it
      if (sharevilleThreads.length === 0 && nordnetInstrId > 0) {
        const threads = await fetchSharevilleThreads(nordnetInstrId);
        sharevilleThreads = parseSharevilleThreads(threads);
      }

      return { newsPreviews, sharevilleThreads, newsTotal, companySummary, companyDescription };
    },
  },

  Mutation: {
    approveGoal: async (_: unknown, { id }: { id: string }, { db: prisma }: Ctx) => {
      return prisma.tradingGoal.update({ where: { id }, data: { status: 'APPROVED', activatedAt: new Date() } });
    },
    pauseGoal: async (_: unknown, { id }: { id: string }, { db: prisma }: Ctx) => {
      return prisma.tradingGoal.update({ where: { id }, data: { status: 'PAUSED' } });
    },
    abandonGoal: async (_: unknown, { id, reason }: { id: string; reason: string }, { db: prisma }: Ctx) => {
      return prisma.tradingGoal.update({ where: { id }, data: { status: 'ABANDONED', closedAt: new Date() } });
    },

    approveAction: async (_: unknown, { id }: { id: string }, { db: prisma }: Ctx) => {
      return prisma.pendingAction.update({
        where: { id },
        data:  { status: 'USER_APPROVED', resolvedAt: new Date() },
      });
    },
    rejectAction: async (_: unknown, { id, reason }: { id: string; reason?: string }, { db: prisma }: Ctx) => {
      return prisma.pendingAction.update({
        where: { id },
        data:  {
          status:     'USER_REJECTED',
          resolvedAt: new Date(),
          rationale:  reason ? `Rejected: ${reason}` : undefined,
        },
      });
    },

    markAlertRead: async (_: unknown, { id }: { id: string }, { db: prisma }: Ctx) => {
      return prisma.alertRecord.update({ where: { id }, data: { readAt: new Date() } });
    },
    markAllAlertsRead: async (_: unknown, __: unknown, { db: prisma }: Ctx) => {
      await prisma.alertRecord.updateMany({ where: { readAt: null }, data: { readAt: new Date() } });
      return true;
    },

    startAgents:   () => sendControl('start'),
    stopAgents:    () => sendControl('stop'),
    restartAgents: () => sendControl('restart'),

    updateMontroseCredentials: (
      _: unknown,
      args: { atCookie: string; authCookie?: string; csrfCookie?: string; sessionCookie?: string },
    ) => {
      const updates: Record<string, string> = {
        MONTROSE_AT_COOKIE: args.atCookie,
      };
      if (args.authCookie)    updates['MONTROSE_AUTH_COOKIE']    = args.authCookie;
      if (args.csrfCookie)    updates['MONTROSE_CSRF_COOKIE']    = args.csrfCookie;
      if (args.sessionCookie) updates['MONTROSE_SESSION_COOKIE'] = args.sessionCookie;

      updateEnvFile(updates);

      // Update process.env so the session manager picks up new values
      process.env['MONTROSE_AT_COOKIE']      = args.atCookie;
      if (args.authCookie)    process.env['MONTROSE_AUTH_COOKIE']    = args.authCookie;
      if (args.csrfCookie)    process.env['MONTROSE_CSRF_COOKIE']    = args.csrfCookie;
      if (args.sessionCookie) process.env['MONTROSE_SESSION_COOKIE'] = args.sessionCookie;

      // Reset the singleton so it reinitializes with new cookies
      MontroseSessionManager.reset();

      console.log('[api] Montrose credentials updated via dashboard');
      return buildMontroseSessionStatus();
    },

    testMontroseConnection: async () => {
      try {
        const mgr = MontroseSessionManager.getInstance();
        const cookies = mgr.getCookies();
        if (!cookies.atCookie) return false;

        const headers: Record<string, string> = {
          'Accept':              'application/json',
          'Content-Type':        'application/json',
          'Cookie':              mgr.buildCookieHeader(),
          'x-montrose-language': 'en',
          'x-montrose-platform': 'web',
        };
        const csrf = mgr.getCsrfToken();
        if (csrf) headers['x-montrose-csrf'] = csrf;

        const res = await fetch('https://app.montrose.io/api/marketdata/quotes', {
          method: 'POST',
          headers,
          body: JSON.stringify({ orderbookIds: [1118], delayType: 'REALTIME' }),
        });
        return res.ok;
      } catch {
        return false;
      }
    },

    refreshMontroseSession: async () => {
      try {
        const mgr = MontroseSessionManager.getInstance();
        await mgr.forceRefresh();
      } catch { /* ignore */ }
      return buildMontroseSessionStatus();
    },

    refreshNordnetData: async () => {
      const svc = NordnetDataRefreshService.getInstance();
      if (!svc) {
        return { total: 0, errors: 0, message: 'Nordnet refresh service not running' };
      }
      const result = await svc.forceRefresh();
      return {
        total:   result.total,
        errors:  result.errors,
        message: `Refreshed ${result.total} instruments (${result.errors} errors)`,
      };
    },

    refreshNews: async () => {
      const svc = NordnetNewsRefreshService.getInstance();
      if (!svc) {
        return { total: 0, errors: 0, message: 'News refresh service not running' };
      }
      const result = await svc.forceRefresh();
      return {
        total:   result.total,
        errors:  result.errors,
        message: `Refreshed ${result.total} news articles (${result.errors} errors)`,
      };
    },

    refreshSharevillePulse: async () => {
      const svc = SharevillePulseService.getInstance();
      if (!svc) {
        return { total: 0, errors: 0, message: 'Shareville pulse service not running' };
      }
      const result = await svc.forceRefresh();
      return {
        total:   result.total,
        errors:  result.errors,
        message: `Refreshed ${result.total} Shareville pulses (${result.errors} errors)`,
      };
    },

    flushLlmCache: async () => {
      try {
        return await LLMRouter.getInstance().flushCache();
      } catch {
        return 0;
      }
    },
  },

  Subscription: {
    portfolioUpdated: {
      subscribe: (_: unknown, __: unknown, { pubsub: ps }: Ctx) =>
        ps.asyncIterator(['PORTFOLIO_UPDATED']),
    },
    pendingActionCreated: {
      subscribe: (_: unknown, __: unknown, { pubsub: ps }: Ctx) =>
        ps.asyncIterator(['PENDING_ACTION_CREATED']),
    },
    agentLog: {
      subscribe: (_: unknown, __: unknown, { pubsub: ps }: Ctx) =>
        ps.asyncIterator(['AGENT_LOG']),
    },
    alertCreated: {
      subscribe: (_: unknown, __: unknown, { pubsub: ps }: Ctx) =>
        ps.asyncIterator(['ALERT_CREATED']),
    },
    goalUpdated: {
      subscribe: (_: unknown, __: unknown, { pubsub: ps }: Ctx) =>
        ps.asyncIterator(['GOAL_UPDATED']),
    },
    marketPhaseChanged: {
      subscribe: (_: unknown, __: unknown, { pubsub: ps }: Ctx) =>
        ps.asyncIterator(['MARKET_PHASE_CHANGED']),
    },
  },
};
