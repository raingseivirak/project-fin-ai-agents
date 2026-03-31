// ─────────────────────────────────────────────────────────────────────────────
// OvernightIntelligenceAgent (ADK) — Agent #1 from the master plan
//
// Runs before market open (triggered by PRE_MARKET_STARTED or scheduled).
// Gathers overnight futures/index moves, FX rates, and recent news.
// Produces an OvernightBriefing that feeds into MorningBriefingAgent.
// ─────────────────────────────────────────────────────────────────────────────

import { LlmAgent, FunctionTool } from '@google/adk';
import { z } from 'zod';
import { db } from '@finai/database';
import { MarketDataRouter } from '@finai/market-data';
import { EventBus } from '../../../shared/event-bus.js';
import { beforeAgentCallback, afterAgentCallback } from '../../callbacks.js';
import { getMarketOverviewTool, getMarketMoversTool } from '../../tools.js';

// ── Exchange → reference symbols for overnight intelligence ─────────────────

const EXCHANGE_REFERENCE_SYMBOLS: Record<string, { indices: string[]; fx: string[] }> = {
  XSTO: {
    indices: ['OMXS30'],
    fx:      ['USDSEK', 'EURSEK'],
  },
  XNYS: {
    indices: ['SPY', 'QQQ', 'IWM', 'DIA'],
    fx:      ['EURUSD', 'USDJPY', 'GBPUSD'],
  },
  XNAS: {
    indices: ['QQQ', 'SPY'],
    fx:      ['EURUSD'],
  },
  XCSE: {
    indices: ['OMXC25'],
    fx:      ['USDDKK', 'EURDKK'],
  },
  XHEL: {
    indices: ['OMXH25'],
    fx:      ['EURJPY'],
  },
  XOSL: {
    indices: ['OBX'],
    fx:      ['USDNOK', 'EURNOK'],
  },
};

function getOvernightSymbols(): string[] {
  const activeExchanges = (process.env['ACTIVE_EXCHANGES'] ?? 'XSTO').split(',').map(s => s.trim());
  const symbols = new Set<string>();
  for (const ex of activeExchanges) {
    const ref = EXCHANGE_REFERENCE_SYMBOLS[ex];
    if (ref) {
      for (const s of ref.indices) symbols.add(s);
      for (const s of ref.fx) symbols.add(s);
    }
  }
  // Always include VIX as a volatility gauge
  symbols.add('VIX');
  return [...symbols];
}

// ── Tools ───────────────────────────────────────────────────────────────────

const gatherOvernightDataTool = new FunctionTool({
  name: 'gather_overnight_data',
  description:
    'Gather overnight market data: futures, index moves, FX rates, and recent news from the past 8 hours',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({}) as any as any,
  execute: async () => {
    const eightHoursAgo = new Date(Date.now() - 8 * 3600_000);

    // Gather recent events from the event log (news, market data, etc.)
    const [recentEvents, recentAlerts, activeGoals, watchlistSymbols] = await Promise.all([
      db.eventLog.findMany({
        where: {
          createdAt: { gte: eightHoursAgo },
          type: {
            in: [
              'MARKET_PHASE_CHANGED',
              'NEWS_ALERT',
              'EARNINGS_ANNOUNCED',
              'SOCIAL_SQUEEZE_DETECTED',
              'BROKER_UNHEALTHY',
              'BROKER_RECOVERED',
            ],
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      db.alertRecord.findMany({
        where: { createdAt: { gte: eightHoursAgo } },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
      db.tradingGoal.findMany({
        where: { status: { in: ['ACTIVE', 'APPROVED'] } },
        select: { id: true, description: true, targetSymbols: true },
      }),
      db.watchlistEntry.findMany({
        where: { active: true },
        select: { symbol: true },
        take: 5,
      }),
    ]);

    // Use exchange-appropriate reference symbols + top watchlist picks
    const majorSymbols = getOvernightSymbols();
    const topWatchlist = watchlistSymbols.map(w => w.symbol).slice(0, 5);

    // Try live quotes from market data router first, fall back to DB price bars
    const md = MarketDataRouter.getInstance();
    const allSymbols = [...new Set([...majorSymbols, ...topWatchlist])];
    const recentPrices = await db.priceBar.findMany({
      where: {
        symbol: { in: allSymbols },
        timeframe: '1d',
        timestamp: { gte: new Date(Date.now() - 2 * 86400_000) },
      },
      orderBy: { timestamp: 'desc' },
      take: allSymbols.length * 2,
    });

    // Fetch top watchlist news from the market data provider
    const watchlistNews: Array<{ symbol: string; headline: string }> = [];
    for (const sym of topWatchlist.slice(0, 3)) {
      try {
        const news = await md.getNews(sym, 2);
        for (const n of news) {
          watchlistNews.push({ symbol: sym, headline: n.headline });
        }
      } catch { /* skip if unavailable */ }
    }

    // Compute overnight moves from price data
    const overnightMoves: Array<{ symbol: string; change: number; changePct: number }> = [];
    const symbolPrices = new Map<string, Array<{ close: number; timestamp: Date }>>();
    for (const bar of recentPrices) {
      const arr = symbolPrices.get(bar.symbol) ?? [];
      arr.push({ close: Number(bar.close), timestamp: bar.timestamp });
      symbolPrices.set(bar.symbol, arr);
    }
    for (const [symbol, prices] of symbolPrices) {
      if (prices.length >= 2) {
        const latest = prices[0]!;
        const prev = prices[1]!;
        const change = latest.close - prev.close;
        const changePct = prev.close > 0 ? (change / prev.close) * 100 : 0;
        overnightMoves.push({ symbol, change: Math.round(change * 100) / 100, changePct: Math.round(changePct * 100) / 100 });
      }
    }

    return {
      timestamp: new Date().toISOString(),
      activeExchanges: (process.env['ACTIVE_EXCHANGES'] ?? 'XSTO'),
      overnightMoves,
      watchlistNews,
      recentEvents: recentEvents.map(e => ({
        type: e.type,
        emitter: e.emitter,
        payload: e.payload,
        createdAt: e.createdAt.toISOString(),
      })),
      recentAlerts: recentAlerts.map(a => ({
        severity: a.severity,
        title: a.title,
        message: a.message,
        symbol: a.symbol,
      })),
      activeGoals: activeGoals.map(g => ({
        id: g.id,
        description: g.description,
        symbols: g.targetSymbols,
      })),
    };
  },
});

const saveOvernightBriefingTool = new FunctionTool({
  name: 'save_overnight_briefing',
  description:
    'Save the overnight intelligence briefing and emit OVERNIGHT_BRIEFING_COMPLETE event',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    marketMood: z.enum(['RISK_ON', 'RISK_OFF', 'NEUTRAL', 'MIXED', 'UNCERTAIN']),
    keyHeadlines: z.array(z.string()).describe('Top 3-5 overnight headlines'),
    indexMoves: z.array(
      z.object({
        symbol: z.string(),
        changePct: z.coerce.number(),
        note: z.string().nullish(),
      }),
    ),
    fxMoves: z.array(
      z.object({
        pair: z.string(),
        changePct: z.coerce.number(),
        note: z.string().nullish(),
      }),
    ),
    riskFlags: z.array(z.string()).describe('Any risk flags or concerns'),
    summary: z.string().describe('1-2 paragraph briefing summary'),
  }) as any,
  execute: async (input: any) => {
    const briefing = {
      marketMood: input.marketMood,
      keyHeadlines: input.keyHeadlines,
      indexMoves: input.indexMoves,
      fxMoves: input.fxMoves,
      riskFlags: input.riskFlags,
      summary: input.summary,
      generatedAt: new Date().toISOString(),
    };

    // Store as structured agent log
    await db.agentLog.create({
      data: {
        agentName: 'overnight-intelligence',
        level: 'INFO',
        message: `Overnight briefing: ${input.marketMood} — ${input.keyHeadlines.length} headlines, ${input.riskFlags.length} risk flags`,
        metadata: briefing as object,
      },
    });

    // Emit the event so MorningBriefingAgent picks it up
    await EventBus.getInstance().emit(
      'OVERNIGHT_BRIEFING_COMPLETE' as any,
      briefing,
      { emitter: 'overnight-intelligence' as any },
    );

    return {
      status: 'published',
      marketMood: input.marketMood,
      headlineCount: input.keyHeadlines.length,
      riskFlagCount: input.riskFlags.length,
    };
  },
});

// ── Agent ───────────────────────────────────────────────────────────────────

export const overnightIntelligenceAgent = new LlmAgent({
  name: 'overnight_intelligence',
  description:
    'Gathers overnight market intelligence — futures, FX, news — and produces a pre-market briefing',
  model: 'finai/strategic_reasoning',
  instruction: `You are the OvernightIntelligenceAgent. You produce a concise, actionable
overnight briefing that the MorningBriefingAgent will use to construct the day's gameplan.

Steps:
1. Call gather_overnight_data to get the latest overnight market data.
2. Optionally call get_market_overview or get_market_movers for additional context.
3. Call save_overnight_briefing with your analysis. Include:
   - marketMood: RISK_ON, RISK_OFF, NEUTRAL, MIXED, or UNCERTAIN
   - keyHeadlines: top 3-5 overnight headlines
   - indexMoves: overnight index/futures changes with changePct
   - fxMoves: FX rate changes with changePct
   - riskFlags: any red flags (large drops, geopolitical events, earnings surprises)
   - summary: 1-2 paragraph briefing focused on what matters for today's trading

If data is sparse, acknowledge the gap and provide a conservative NEUTRAL/UNCERTAIN assessment.`,
  tools: [gatherOvernightDataTool, getMarketOverviewTool, getMarketMoversTool, saveOvernightBriefingTool],
  beforeAgentCallback,
  afterAgentCallback,
});
