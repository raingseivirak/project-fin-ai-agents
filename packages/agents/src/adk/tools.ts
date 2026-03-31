// ─────────────────────────────────────────────────────────────────────────────
// ADK FunctionTool definitions — wrapping existing orchestrator tools
//
// Each tool uses Zod schemas for parameter validation and delegates to
// the same implementations in orchestrator/tools.ts.
// ─────────────────────────────────────────────────────────────────────────────

import { FunctionTool } from '@google/adk';
import { z } from 'zod';
import { db } from '@finai/database';
import { MarketDataRouter } from '@finai/market-data';
import { createBrokerAdapter } from '@finai/broker';
import { EventBus } from '../shared/event-bus.js';
import { checkEntryGuardrails, checkExitGuardrails } from '../orchestrator/guardrails.js';
import { AUTO_EXECUTE_WINDOWS } from '@finai/shared-types';

// ── get_quote ───────────────────────────────────────────────────────────────

export const getQuoteTool = new FunctionTool({
  name: 'get_quote',
  description: 'Get the latest bid/ask/last price for a symbol',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    symbol: z.string().describe('Ticker symbol (e.g. AAPL, VOLV-B)'),
  }) as any,
  execute: async (input: any) => {
    const quote = await MarketDataRouter.getInstance().getQuote(input.symbol);
    return {
      symbol: quote.symbol,
      bid: quote.bid,
      ask: quote.ask,
      last: quote.last,
      timestamp: quote.timestamp,
    };
  },
});

// ── get_bars ────────────────────────────────────────────────────────────────

export const getBarsTool = new FunctionTool({
  name: 'get_bars',
  description: 'Get recent OHLCV bars for a symbol',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    symbol: z.string(),
    timeframe: z.string().default('15m').describe('1m|5m|15m|1h|4h|1d'),
    limit: z.coerce.number().default(50).describe('Number of bars (max 100)'),
  }) as any,
  execute: async (input: any) => {
    const limit = Math.min(input.limit, 100);
    const from = new Date(Date.now() - limit * 15 * 60_000);
    const bars = await MarketDataRouter.getInstance().getBars(
      input.symbol,
      input.timeframe as any,
      from,
      new Date(),
      limit,
    );
    const summary = bars.slice(-5).map((b: any) => ({
      t: b.timestamp.toISOString().slice(11, 16),
      o: b.open,
      h: b.high,
      l: b.low,
      c: b.close,
    }));
    return { symbol: input.symbol, timeframe: input.timeframe, bars: summary, count: bars.length };
  },
});

// ── get_portfolio ───────────────────────────────────────────────────────────

export const getPortfolioTool = new FunctionTool({
  name: 'get_portfolio',
  description: 'Get current portfolio snapshot: total value, cash, P&L, drawdown, positions',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({}) as any as any,
  execute: async () => {
    const snapshot = await db.portfolioSnapshot.findFirst({ orderBy: { timestamp: 'desc' } });
    if (!snapshot) return { error: 'No portfolio snapshot' };
    return {
      totalValue: Number(snapshot.totalValue),
      cashBalance: Number(snapshot.cashBalance),
      investedValue: Number(snapshot.investedValue),
      dailyPnl: Number(snapshot.dailyPnl),
      dailyPnlPct: Number(snapshot.dailyPnlPct),
      drawdownPct: Number(snapshot.drawdownPct),
      positions: snapshot.positionsJson,
    };
  },
});

// ── get_open_trades ─────────────────────────────────────────────────────────

export const getOpenTradesTool = new FunctionTool({
  name: 'get_open_trades',
  description: 'List all currently open trades',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    goalId: z.string().nullish().describe('Optional: filter by goal ID'),
  }) as any,
  execute: async (input: any) => {
    const trades = await db.trade.findMany({
      where: { status: 'OPEN', ...(input.goalId ? { goalId: input.goalId } : {}) },
      take: 20,
      orderBy: { createdAt: 'desc' },
    });
    return trades.map((t) => ({
      id: t.id,
      symbol: t.symbol,
      side: t.side,
      quantity: Number(t.quantity),
      entryPrice: Number(t.avgEntryPrice),
      stopPrice: t.stopPrice ? Number(t.stopPrice) : null,
      targetPrice: t.targetPrice ? Number(t.targetPrice) : null,
    }));
  },
});

// ── get_pending_actions ─────────────────────────────────────────────────────

export const getPendingActionsTool = new FunctionTool({
  name: 'get_pending_actions',
  description: 'List pending actions awaiting execution or user approval',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({}) as any as any,
  execute: async () => {
    const actions = await db.pendingAction.findMany({
      where: { status: { in: ['PENDING_USER', 'AUTO_APPROVED'] } },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    return actions.map((a) => ({
      id: a.id,
      actionType: a.actionType,
      symbol: a.symbol,
      description: a.description,
      autoExecuteAt: a.autoExecuteAt,
    }));
  },
});

// ── get_active_goals ────────────────────────────────────────────────────────

export const getActiveGoalsTool = new FunctionTool({
  name: 'get_active_goals',
  description: 'List all active trading goals with their thesis and risk parameters',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({}) as any as any,
  execute: async () => {
    const goals = await db.tradingGoal.findMany({
      where: { status: { in: ['ACTIVE', 'APPROVED'] } },
      take: 10,
    });
    return goals.map((g) => ({
      id: g.id,
      description: g.description,
      thesis: g.thesis.slice(0, 300),
      status: g.status,
      horizon: g.horizon,
      riskParams: g.riskParams,
    }));
  },
});

// ── propose_entry ───────────────────────────────────────────────────────────

export const proposeEntryTool = new FunctionTool({
  name: 'propose_entry',
  description:
    'Propose a new entry order — creates a PendingAction with 60s auto-execute window',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    symbol: z.string(),
    quantity: z.coerce.number().describe('Number of shares'),
    entryPrice: z.coerce.number().describe('Limit entry price'),
    stopPrice: z.coerce.number().describe('Stop loss price (required)'),
    targetPrice: z.coerce.number().nullish().describe('Take profit target (optional)'),
    rationale: z.string().describe('Why you want to enter this trade'),
    goalId: z.string().nullish().describe('Goal ID to associate with'),
  }) as any,
  execute: async (input: any) => {
    if (!input.symbol || !input.quantity || !input.entryPrice || !input.stopPrice) {
      return { error: 'symbol, quantity, entryPrice, stopPrice required' };
    }

    const guardrail = await checkEntryGuardrails(
      {
        symbol: input.symbol,
        goalId: input.goalId,
        quantity: input.quantity,
        entryPrice: input.entryPrice,
        side: 'BUY',
      },
      { exchange: 'XNYS' },
    );

    if (!guardrail.allowed) {
      return { error: `Guardrail blocked: ${guardrail.reason}` };
    }

    const windowMs = AUTO_EXECUTE_WINDOWS['NEW_ENTRY'];
    const action = await db.pendingAction.create({
      data: {
        actionType: 'NEW_ENTRY',
        status: 'PENDING_USER',
        description: `Enter ${input.symbol} x${input.quantity} @ $${input.entryPrice}`,
        rationale: input.rationale,
        proposedBy: 'orchestrator',
        symbol: input.symbol,
        goalId: input.goalId,
        payload: {
          symbol: input.symbol,
          quantity: input.quantity,
          entryPrice: input.entryPrice,
          stopPrice: input.stopPrice,
          targetPrice: input.targetPrice,
          side: 'BUY',
        },
        autoExecuteWindowMs: windowMs,
        autoExecuteAt: new Date(Date.now() + windowMs),
        origin: 'orchestrator',
      },
    });

    await EventBus.getInstance().emit(
      'ORDER_PLACED',
      {
        pendingActionId: action.id,
        symbol: input.symbol,
        quantity: input.quantity,
        entryPrice: input.entryPrice,
        stopPrice: input.stopPrice,
      },
      { emitter: 'orchestrator', goalId: input.goalId },
    );

    return {
      pendingActionId: action.id,
      message: `Entry proposed for ${input.symbol} — auto-executes in ${windowMs / 1000}s`,
    };
  },
});

// ── propose_exit ────────────────────────────────────────────────────────────

export const proposeExitTool = new FunctionTool({
  name: 'propose_exit',
  description:
    'Propose an exit order — creates a PendingAction with 120s auto-execute window',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    symbol: z.string(),
    quantity: z.coerce.number().nullish().describe('Shares to exit (omit for full position)'),
    reason: z.string().describe('Why you want to exit'),
    goalId: z.string().nullish(),
  }) as any,
  execute: async (input: any) => {
    if (!input.symbol) return { error: 'symbol required' };

    const guard = await checkExitGuardrails({
      symbol: input.symbol,
      goalId: input.goalId,
      side: 'SELL',
    });
    if (!guard.allowed) return { error: guard.reason };

    const windowMs = AUTO_EXECUTE_WINDOWS['ROUTINE_EXIT'];
    const action = await db.pendingAction.create({
      data: {
        actionType: 'ROUTINE_EXIT',
        status: 'PENDING_USER',
        description: `Exit ${input.symbol}${input.quantity ? ` x${input.quantity}` : ' (full position)'}`,
        rationale: input.reason,
        proposedBy: 'orchestrator',
        symbol: input.symbol,
        goalId: input.goalId,
        payload: { symbol: input.symbol, quantity: input.quantity, side: 'SELL' },
        autoExecuteWindowMs: windowMs,
        autoExecuteAt: new Date(Date.now() + windowMs),
        origin: 'orchestrator',
      },
    });

    return {
      pendingActionId: action.id,
      message: `Exit proposed for ${input.symbol} — auto-executes in ${windowMs / 1000}s`,
    };
  },
});

// ── approve_pending_action ──────────────────────────────────────────────────

export const approveActionTool = new FunctionTool({
  name: 'approve_pending_action',
  description: 'Force-approve a pending action immediately',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    actionId: z.string(),
  }) as any,
  execute: async (input: any) => {
    if (!input.actionId) return { error: 'actionId required' };
    await db.pendingAction.update({
      where: { id: input.actionId },
      data: { status: 'AUTO_APPROVED', resolvedAt: new Date() },
    });
    return `Action ${input.actionId} approved`;
  },
});

// ── reject_pending_action ───────────────────────────────────────────────────

export const rejectActionTool = new FunctionTool({
  name: 'reject_pending_action',
  description: 'Cancel/reject a pending action',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    actionId: z.string(),
    reason: z.string().optional(),
  }) as any,
  execute: async (input: any) => {
    if (!input.actionId) return { error: 'actionId required' };
    await db.pendingAction.update({
      where: { id: input.actionId },
      data: { status: 'USER_REJECTED', resolvedAt: new Date() },
    });
    return `Action ${input.actionId} rejected`;
  },
});

// ── get_news ────────────────────────────────────────────────────────────────

export const getNewsTool = new FunctionTool({
  name: 'get_news',
  description:
    'Get recent news for a symbol (or all symbols if "*"). ' +
    'Returns headline, summary, source agency, tags, newsType (PRESS_RELEASE vs NEWS), ' +
    'all linked symbols and their instrument details, views count, and publish time. ' +
    'Use this to scan for material events, cross-check related instruments, and gauge news volume.',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    symbol: z.string().describe('Ticker symbol (e.g. AAPL) or "*" for all news'),
    limit: z.coerce.number().default(10),
  }) as any,
  execute: async (input: any) => {
    const md = MarketDataRouter.getInstance();

    try {
      const reg = await db.symbolRegistry.findFirst({
        where: { symbol: { equals: input.symbol, mode: 'insensitive' as const } },
        select: { symbol: true, orderbookId: true },
      });
      if (reg?.orderbookId) {
        md.seedOrderbookCache([{ symbol: reg.symbol, orderbookId: reg.orderbookId }]);
      }
    } catch { /* ignore */ }

    const news = await md.getNews(input.symbol, input.limit);
    return (news as any[]).map((n: any) => ({
      id:          n.id,
      headline:    n.headline,
      summary:     n.summary ?? '',
      source:      n.source,
      newsType:    n.newsType ?? null,
      symbols:     n.symbols ?? [],
      instruments: (n.instruments ?? []).map((i: any) => ({
        symbol:      i.symbol,
        name:        i.name,
        countryCode: i.countryCode,
        change:      i.development,
      })),
      tags:        n.tags ?? [],
      views:       n.views ?? 0,
      sentiment:   n.sentiment,
      publishedAt: n.publishedAt,
    }));
  },
});

export const getNewsDetailTool = new FunctionTool({
  name: 'get_news_detail',
  description:
    'Get the full article body (markdown) for a specific news article by its ID. ' +
    'Use this when you need to deeply analyze a specific article — e.g., to understand ' +
    'earnings details, M&A terms, regulatory implications, or any material event. ' +
    'The body is lazy-fetched from Nordnet on first read.',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    articleId: z.string().describe('The article externalId (UUID from get_news results)'),
  }) as any,
  execute: async (input: any) => {
    try {
      const article = await (db as any).nordnetNewsArticle.findUnique({
        where: { externalId: input.articleId },
      });
      if (!article) return { error: 'Article not found' };

      if (article.body) {
        return {
          id:        article.externalId,
          headline:  article.headline,
          body:      article.body,
          source:    article.agencyName,
          symbols:   article.symbols,
          tags:      article.tags,
          publishedAt: article.publishedAt,
        };
      }

      const { NordnetNewsRefreshService } = await import('@finai/market-data');
      const svc = NordnetNewsRefreshService.getInstance();
      if (!svc) return { error: 'News service not available' };

      const body = await svc.fetchArticleBody(input.articleId);
      return {
        id:        article.externalId,
        headline:  article.headline,
        body:      body ?? '(article body not available)',
        source:    article.agencyName,
        symbols:   article.symbols,
        tags:      article.tags,
        publishedAt: article.publishedAt,
      };
    } catch (e) {
      return { error: `Failed to fetch article: ${(e as Error).message}` };
    }
  },
});

// ── get_social_pulse ────────────────────────────────────────────────────

export const getSocialPulseTool = new FunctionTool({
  name: 'get_social_pulse',
  description:
    'Get Shareville social discussion pulse for a symbol. Returns aggregated metrics: ' +
    'thread count, reply count, unique commenters, likes, velocity ratio (today vs 7-day avg), ' +
    'and notable posts from high-follower users or highly-engaged threads. ' +
    'Use to detect unusual retail attention, sentiment shifts, or crowd positioning.',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    symbol: z.string().describe('Ticker symbol (e.g. VOLV-B, SHB-A)'),
    days: z.coerce.number().default(1).describe('How many days of pulse data to return (default 1 = today)'),
  }) as any,
  execute: async (input: any) => {
    try {
      const symbol = input.symbol.toUpperCase();
      const daysBack = Math.min(input.days ?? 1, 14);
      const since = new Date();
      since.setDate(since.getDate() - daysBack);

      const pulses = await (db as any).sharevillePulse.findMany({
        where: {
          symbol,
          date: { gte: since },
        },
        orderBy: { date: 'desc' },
      });

      const posts = await (db as any).sharevillePost.findMany({
        where: {
          symbol,
          publishedAt: { gte: since },
        },
        orderBy: { publishedAt: 'desc' },
        take: 10,
      });

      if (pulses.length === 0 && posts.length === 0) {
        return { symbol, hasData: false, message: 'No Shareville data for this symbol' };
      }

      const latestPulse = pulses[0];
      const isAnomalous = latestPulse?.velocityRatio != null && latestPulse.velocityRatio > 2.0;

      return {
        symbol,
        hasData: true,
        latestPulse: latestPulse ? {
          date:              latestPulse.date,
          threadCount:       latestPulse.threadCount,
          replyCount:        latestPulse.replyCount,
          uniqueCommenters:  latestPulse.uniqueCommenters,
          totalLikes:        latestPulse.totalLikes,
          maxLikes:          latestPulse.maxLikes,
          highFollowerPosts: latestPulse.highFollowerPosts,
          velocityRatio:     latestPulse.velocityRatio,
          isAnomalous,
        } : null,
        pulseTrend: pulses.map((p: any) => ({
          date:        p.date,
          threads:     p.threadCount,
          velocity:    p.velocityRatio,
        })),
        notablePosts: (posts as any[]).map((p: any) => ({
          username:      p.username,
          followers:     p.followerCount,
          message:       p.message.slice(0, 200),
          likes:         p.likes,
          replies:       p.replies,
          publishedAt:   p.publishedAt,
        })),
      };
    } catch (e) {
      return { error: `Failed to fetch social pulse: ${(e as Error).message}` };
    }
  },
});

// ── get_order_book ──────────────────────────────────────────────────────

export const getOrderBookTool = new FunctionTool({
  name: 'get_order_book',
  description: 'Get order book (Level 2) depth for a symbol — bid/ask levels with quantities',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    symbol: z.string().describe('Ticker symbol (e.g. AAPL, VOLV-B)'),
    depth: z.coerce.number().default(5).describe('Number of levels to return (default 5)'),
  }) as any,
  execute: async (input: any) => {
    const adapter = createBrokerAdapter();
    if (!adapter.getOrderBook) {
      return { error: 'Order book not supported by current broker adapter' };
    }

    try {
      const book = await adapter.getOrderBook(input.symbol);
      const depth = Math.min(input.depth ?? 5, 20);
      return {
        symbol: book.symbol,
        bids: book.bids.slice(0, depth).map((l) => ({ price: l.price, qty: l.quantity })),
        asks: book.asks.slice(0, depth).map((l) => ({ price: l.price, qty: l.quantity })),
        timestamp: book.timestamp,
      };
    } catch (err) {
      return { error: `Failed to fetch order book: ${String(err)}` };
    }
  },
});

// ── get_market_movers ───────────────────────────────────────────────────────

export const getMarketMoversTool = new FunctionTool({
  name: 'get_market_movers',
  description:
    'Get top gainers and losers from the market-wide discovery screen. ' +
    'Returns real-time 1D performance, YTD, 1Y, and market cap for each instrument. ' +
    'Filter by country code (SE, US, DK, FI, NO, etc.) or leave empty for all markets.',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    countryCode: z.string().nullish().describe('Country code filter (SE, US, DK, FI, NO, GB, DE, etc.). Omit for all markets.'),
    topN: z.coerce.number().default(10).describe('Number of top gainers and losers to return'),
  }) as any,
  execute: async (input: any) => {
    const md = MarketDataRouter.getInstance();
    try {
      const results = await md.getDiscoveryScreen({
        factName: 'MKT_VAL',
        countryCode: input.countryCode || undefined,
        additionalFactNames: ['PERFORMANCE_1D', 'PERFORMANCE_YTD', 'VOLUME'],
      });

      const withPerf = results.filter(r => r.performance1d !== undefined);
      const sorted = [...withPerf].sort((a, b) => (b.performance1d ?? 0) - (a.performance1d ?? 0));
      const topN = input.topN ?? 10;

      const gainers = sorted.slice(0, topN).map(r => ({
        symbol: r.symbol, name: r.name, country: r.countryCode,
        change1d: `${((r.performance1d ?? 0) * 100).toFixed(2)}%`,
        changeYtd: r.performanceYtd ? `${(r.performanceYtd * 100).toFixed(1)}%` : null,
        marketCapM: r.marketCap ? Math.round(r.marketCap) : null,
        currency: r.currency,
      }));

      const losers = sorted.slice(-topN).reverse().map(r => ({
        symbol: r.symbol, name: r.name, country: r.countryCode,
        change1d: `${((r.performance1d ?? 0) * 100).toFixed(2)}%`,
        changeYtd: r.performanceYtd ? `${(r.performanceYtd * 100).toFixed(1)}%` : null,
        marketCapM: r.marketCap ? Math.round(r.marketCap) : null,
        currency: r.currency,
      }));

      return {
        totalInstruments: results.length,
        country: input.countryCode ?? 'ALL',
        gainers,
        losers,
      };
    } catch (err) {
      return { error: `Failed to fetch market movers: ${(err as Error).message}` };
    }
  },
});

// ── get_market_overview ────────────────────────────────────────────────────

export const getMarketOverviewTool = new FunctionTool({
  name: 'get_market_overview',
  description:
    'Get aggregate market statistics from the discovery screen: ' +
    'average performance, breadth (% advancing vs declining), sector breakdown. ' +
    'Filter by country code or get all markets.',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    countryCode: z.string().nullish().describe('Country code (SE, US, etc.). Omit for all.'),
  }) as any,
  execute: async (input: any) => {
    const md = MarketDataRouter.getInstance();
    try {
      const results = await md.getDiscoveryScreen({
        factName: 'MKT_VAL',
        countryCode: input.countryCode || undefined,
        additionalFactNames: ['PERFORMANCE_1D', 'PERFORMANCE_YTD', 'VOLUME'],
      });

      const withPerf = results.filter(r => r.performance1d !== undefined);
      const advancing = withPerf.filter(r => (r.performance1d ?? 0) > 0).length;
      const declining = withPerf.filter(r => (r.performance1d ?? 0) < 0).length;
      const unchanged = withPerf.length - advancing - declining;

      const avg1d = withPerf.length > 0
        ? withPerf.reduce((s, r) => s + (r.performance1d ?? 0), 0) / withPerf.length
        : 0;

      // Group by country
      const byCountry = new Map<string, { count: number; avg1d: number; total1d: number }>();
      for (const r of withPerf) {
        const cc = r.countryCode;
        const entry = byCountry.get(cc) ?? { count: 0, avg1d: 0, total1d: 0 };
        entry.count++;
        entry.total1d += (r.performance1d ?? 0);
        byCountry.set(cc, entry);
      }
      const countryBreakdown = [...byCountry.entries()]
        .map(([cc, e]) => ({
          country: cc,
          instruments: e.count,
          avgChange1d: `${((e.total1d / e.count) * 100).toFixed(2)}%`,
        }))
        .sort((a, b) => b.instruments - a.instruments);

      return {
        totalInstruments: results.length,
        country: input.countryCode ?? 'ALL',
        breadth: {
          advancing,
          declining,
          unchanged,
          advanceDeclineRatio: declining > 0 ? (advancing / declining).toFixed(2) : 'N/A',
        },
        averageChange1d: `${(avg1d * 100).toFixed(2)}%`,
        countryBreakdown: countryBreakdown.slice(0, 10),
      };
    } catch (err) {
      return { error: `Failed to fetch market overview: ${(err as Error).message}` };
    }
  },
});

// ── log_thought ─────────────────────────────────────────────────────────────

export const logThoughtTool = new FunctionTool({
  name: 'log_thought',
  description: 'Log an internal reasoning step (no side effects)',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    thought: z.string(),
  }) as any,
  execute: (input: any) => {
    return `Thought logged: ${input.thought}`;
  },
});

// ── Export all tools as an array ────────────────────────────────────────────

// ── get_instrument_profile ────────────────────────────────────────────────

export const getInstrumentProfileTool = new FunctionTool({
  name: 'get_instrument_profile',
  description:
    'Get comprehensive instrument profile from Nordnet: company description, recent news headlines, ' +
    'Shareville discussion threads, and key financial figures. Use this when you need full context ' +
    'on a stock before making a decision — especially for deep-dive research, earnings analysis, ' +
    'or when checking what the market/community is saying about a company. ' +
    'Results are cached for 5 minutes — safe to call multiple times.',
  parameters: z.object({
    symbol: z.string().describe('Ticker symbol (e.g. SIVE, VOLV-B, SHB-A)'),
  }) as any,
  execute: async (input: any) => {
    try {
      const symbol = input.symbol.toUpperCase();

      const inst = await (db as any).instrumentFundamentals.findUnique({
        where: { symbol },
        select: {
          displaySlug: true,
          nordnetInstrId: true,
          name: true,
          longName: true,
          companyDescription: true,
          sector: true,
          exchange: true,
          exchangeLists: true,
        },
      });

      if (!inst) {
        return { error: `Instrument ${symbol} not found in database` };
      }

      const result: Record<string, unknown> = {
        symbol,
        name: inst.longName ?? inst.name,
        sector: inst.sector,
        exchange: inst.exchange,
        exchangeLists: inst.exchangeLists ?? [],
        companyDescription: inst.companyDescription ?? null,
        news: [],
        sharevilleThreads: [],
        newsSummary: null,
      };

      const slug = inst.displaySlug;
      if (!slug) {
        return { ...result, note: 'No displaySlug stored — profile data limited to DB' };
      }

      // Uses shared in-memory cache (5-min TTL)
      const { fetchScreeningData } = await import('@finai/market-data');
      const data = await fetchScreeningData(slug);
      if (!data) {
        return { ...result, note: 'Screening API unavailable' };
      }

      // Company profile
      const cp = data.companyProfile as Record<string, unknown> | undefined;
      const ci = cp?.companyIdentity as Record<string, unknown> | undefined;
      if (ci?.businessDescription && !result.companyDescription) {
        result.companyDescription = ci.businessDescription;
        (db as any).instrumentFundamentals.update({
          where: { symbol },
          data: { companyDescription: ci.businessDescription },
        }).catch(() => {});
      }

      // News
      const np = data.newsPreviews as Record<string, unknown> | undefined;
      const rawNews = (np?.news as Array<Record<string, unknown>>) ?? [];
      result.news = rawNews.slice(0, 10).map(n => ({
        headline: n.headline,
        agency: (n.agency as Record<string, unknown>)?.name ?? null,
        newsType: n.newsType ?? null,
        published: n.published ? new Date(n.published as number).toISOString() : null,
        symbols: ((n.instruments as Array<Record<string, unknown>>) ?? [])
          .map(i => i.symbol).filter(Boolean),
      }));
      result.newsTotal = np?.total ?? rawNews.length;

      // AI summary
      const nsp = data.newsSummaryPreview as Record<string, unknown> | undefined;
      if (nsp?.shortDescription) {
        result.newsSummary = nsp.shortDescription;
      }

      // Shareville
      const sc = data.sharevilleContent as Record<string, unknown> | undefined;
      const threads = (sc?.threads as Array<Record<string, unknown>>) ?? [];
      result.sharevilleThreads = threads.slice(0, 8).map(t => {
        const root = t.root as Record<string, unknown>;
        const profile = root.profile as Record<string, unknown> | undefined;
        const reactions = (root.reactions as Array<Record<string, unknown>>) ?? [];
        const likeReaction = reactions.find(r => r.type === 'LIKE');
        return {
          username: profile?.username ?? 'Unknown',
          message: ((root.translation as Record<string, unknown>)?.message ?? root.message ?? '') as string,
          likes: (likeReaction?.count as number) ?? 0,
          replies: (root.childCount as number) ?? 0,
          published: root.createdAt ? new Date(root.createdAt as number).toISOString() : null,
        };
      });

      return result;
    } catch (e) {
      return { error: `Failed to fetch instrument profile: ${(e as Error).message}` };
    }
  },
});

export const ALL_ORCHESTRATOR_TOOLS = [
  getQuoteTool,
  getBarsTool,
  getPortfolioTool,
  getOpenTradesTool,
  getPendingActionsTool,
  getActiveGoalsTool,
  proposeEntryTool,
  proposeExitTool,
  approveActionTool,
  rejectActionTool,
  getNewsTool,
  getNewsDetailTool,
  getSocialPulseTool,
  getInstrumentProfileTool,
  getOrderBookTool,
  getMarketMoversTool,
  getMarketOverviewTool,
  logThoughtTool,
];
