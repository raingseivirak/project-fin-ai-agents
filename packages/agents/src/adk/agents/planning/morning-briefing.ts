// ─────────────────────────────────────────────────────────────────────────────
// MorningBriefingAgent (ADK) — runs once at PRE_MARKET_PREP
//
// Produces the DailyGameplan that all other agents read throughout the session.
// Uses LlmAgent with finai/strategic_reasoning model.
// ─────────────────────────────────────────────────────────────────────────────

import { LlmAgent, FunctionTool } from '@google/adk';
import { z } from 'zod';
import { db } from '@finai/database';
import { EventBus } from '../../../shared/event-bus.js';
import { beforeAgentCallback, afterAgentCallback } from '../../callbacks.js';
import { getMarketOverviewTool, getMarketMoversTool } from '../../tools.js';

const createGameplanTool = new FunctionTool({
  name: 'create_daily_gameplan',
  description:
    'Create the daily gameplan in the database after analyzing market conditions. Call this with your analysis results.',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    marketBias: z.enum(['BULLISH', 'BEARISH', 'NEUTRAL', 'MIXED']),
    vixLevel: z.coerce.number(),
    riskTolerance: z.enum(['HIGH', 'NORMAL', 'LOW', 'MINIMAL']),
    maxNewPositions: z.coerce.number().min(0).max(5),
    sectorFocus: z.array(z.string()),
    avoidSectors: z.array(z.string()),
    keyLevels: z.record(z.union([z.coerce.number(), z.string()])).nullish().describe('Map of symbol to NUMERIC price level to watch, e.g. {"AZN": 245.50, "ERIC B": 82.10}. Use actual price numbers, NOT text.'),
    notes: z.string(),
  }) as any,
  execute: async (input: any) => {
    const today = new Date().toISOString().slice(0, 10);
    const goals = await db.tradingGoal.findMany({ where: { status: { in: ['ACTIVE', 'APPROVED'] } } });
    const watchlist = await db.watchlistEntry.findMany({
      where: { active: true },
      distinct: ['symbol'],
      take: 20,
    });

    const data = {
      date: today,
      marketBias: input.marketBias,
      vixLevel: input.vixLevel,
      riskTolerance: input.riskTolerance,
      maxNewPositions: input.maxNewPositions,
      sectorFocus: input.sectorFocus,
      avoidSectors: input.avoidSectors,
      keyLevels: input.keyLevels
        ? Object.fromEntries(
            Object.entries(input.keyLevels as Record<string, unknown>)
              .map(([k, v]) => [k, Number(v)])
              .filter(([, v]) => !isNaN(v as number)),
          )
        : {},
      watchlistJson: watchlist.map((w) => w.symbol),
      activeGoalIds: goals.map((g) => g.id),
      notes: input.notes,
      expiresAt: new Date(Date.now() + 24 * 3600_000),
    };

    const gameplan = await db.dailyGameplan.upsert({
      where: { date: today },
      create: data,
      update: data,
    });

    await EventBus.getInstance().emit('GAMEPLAN_CREATED', gameplan, {
      emitter: 'morning-briefing',
    });

    return {
      status: 'created',
      date: today,
      marketBias: gameplan.marketBias,
      riskTolerance: gameplan.riskTolerance,
    };
  },
});

const loadContextTool = new FunctionTool({
  name: 'load_morning_context',
  description:
    'Load full context for morning briefing: watchlist, recent trades, lessons, goals, portfolio',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({}) as any as any,
  execute: async () => {
    const [recentTrades, lessons, goals, watchlist, snapshot] = await Promise.all([
      db.trade.findMany({
        where: { closedAt: { gte: new Date(Date.now() - 7 * 86400_000) } },
        orderBy: { closedAt: 'desc' },
        take: 10,
      }),
      db.learnedLesson.findMany({ orderBy: { usedCount: 'desc' }, take: 10 }),
      db.tradingGoal.findMany({ where: { status: { in: ['ACTIVE', 'APPROVED'] } } }),
      db.watchlistEntry.findMany({
        where: { active: true },
        distinct: ['symbol'],
        take: 20,
      }),
      db.portfolioSnapshot.findFirst({ orderBy: { timestamp: 'desc' } }),
    ]);

    return {
      date: new Date().toISOString().slice(0, 10),
      market: process.env['ACTIVE_EXCHANGES'] ?? 'XSTO',
      currency: process.env['SIM_CURRENCY'] ?? 'SEK',
      watchlist: watchlist.map((w) => ({
        symbol: w.symbol,
        exchange: w.exchange,
        thesis: w.thesis,
        priority: w.priority,
      })),
      activeGoals: goals.map((g) => ({
        id: g.id,
        description: g.description,
        targetSymbols: g.targetSymbols,
      })),
      recentTrades: recentTrades.map((t) => ({
        symbol: t.symbol,
        pnl: Number(t.realisedPnl ?? 0),
      })),
      lessons: lessons.map((l) => ({ category: l.category, lesson: l.lesson })),
      portfolio: snapshot ? {
        totalValue: Number(snapshot.totalValue),
        cashBalance: Number(snapshot.cashBalance),
        positions: snapshot.positionsJson,
      } : null,
    };
  },
});

export const morningBriefingAgent = new LlmAgent({
  name: 'morning_briefing',
  description: 'Generates the daily trading gameplan at market open',
  model: 'finai/strategic_reasoning',
  instruction: `You are a professional portfolio manager constructing a daily trading gameplan across multiple markets (US and Nordic/Swedish).

Steps:
1. First, call load_morning_context to get the current state — pay attention to which markets are OPEN vs CLOSED
2. Analyze: watchlist symbols, their sectors, recent performance, active goals, portfolio
3. Call get_market_overview and get_market_movers for OPEN markets only
4. Call create_daily_gameplan with your analysis

MARKET-AWARENESS:
- ONLY focus on symbols from OPEN markets — do NOT plan trades for stocks on closed exchanges
- The cycle message tells you which markets are active and which are closed
- If only the US market is open, focus on US stocks and ignore Swedish/Nordic names
- If only Stockholm is open, focus on Nordic stocks and ignore US names
- When both are open, cover both

IMPORTANT:
- Use the ACTUAL symbols and sectors from the watchlist — do NOT default to generic sectors like "Healthcare, Technology"
- For sectorFocus, use the sectors that your watchlist symbols belong to (e.g. "Pharma", "Telecom", "Industrials", "Forest Products")
- For keyLevels, use price levels from your watchlist symbols
- Base your marketBias on overnight intelligence and live market data, not generic analysis
- Be conservative. Risk discipline above all.`,
  tools: [loadContextTool, getMarketOverviewTool, getMarketMoversTool, createGameplanTool],
  beforeAgentCallback,
  afterAgentCallback,
});
