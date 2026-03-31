// ─────────────────────────────────────────────────────────────────────────────
// SessionReviewAgent (ADK) — post-session review and analysis
//
// Triggers on MARKET_CLOSED events. Gathers the day's trading stats,
// calls LLM for analysis, stores the review, emits SESSION_REVIEW_COMPLETE.
// ─────────────────────────────────────────────────────────────────────────────

import { LlmAgent, FunctionTool } from '@google/adk';
import { z } from 'zod';
import { db } from '@finai/database';
import { EventBus } from '../../../shared/event-bus.js';
import { beforeAgentCallback, afterAgentCallback } from '../../callbacks.js';

// ── Tool: gather session stats ────────────────────────────────────────────

const gatherSessionStatsTool = new FunctionTool({
  name: 'gather_session_stats',
  description: 'Gather today\'s trading stats: trades opened/closed, win rate, P&L, gameplan, errors',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({}) as any as any,
  execute: async () => {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);
    const today = todayStart.toISOString().slice(0, 10);

    // Trades opened today
    const tradesOpened = await db.trade.findMany({
      where: { openedAt: { gte: todayStart, lte: todayEnd } },
    });

    // Trades closed today
    const tradesClosed = await db.trade.findMany({
      where: { closedAt: { gte: todayStart, lte: todayEnd }, status: 'CLOSED' },
    });

    // Calculate win rate and P&L from closed trades
    const winners = tradesClosed.filter((t) => Number(t.realisedPnl ?? 0) > 0);
    const losers = tradesClosed.filter((t) => Number(t.realisedPnl ?? 0) < 0);
    const totalPnl = tradesClosed.reduce((sum, t) => sum + Number(t.realisedPnl ?? 0), 0);
    const winRate = tradesClosed.length > 0
      ? ((winners.length / tradesClosed.length) * 100).toFixed(1)
      : 'N/A';

    const largestWinner = winners.length > 0
      ? winners.reduce((best, t) =>
          Number(t.realisedPnl ?? 0) > Number(best.realisedPnl ?? 0) ? t : best,
        )
      : null;

    const largestLoser = losers.length > 0
      ? losers.reduce((worst, t) =>
          Number(t.realisedPnl ?? 0) < Number(worst.realisedPnl ?? 0) ? t : worst,
        )
      : null;

    // Today's gameplan
    const gameplan = await db.dailyGameplan.findUnique({ where: { date: today } });

    // Agent errors today
    const agentErrors = await db.agentLog.findMany({
      where: {
        level: 'ERROR',
        createdAt: { gte: todayStart, lte: todayEnd },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });

    // Still-open positions
    const openPositions = await db.trade.findMany({
      where: { status: 'OPEN' },
    });

    return {
      date: today,
      tradesOpened: tradesOpened.map((t) => ({
        id: t.id,
        symbol: t.symbol,
        side: t.side,
        quantity: Number(t.quantity),
        avgEntryPrice: Number(t.avgEntryPrice),
        thesis: t.thesis ?? 'No thesis',
      })),
      tradesClosed: tradesClosed.map((t) => ({
        id: t.id,
        symbol: t.symbol,
        side: t.side,
        pnl: Number(t.realisedPnl ?? 0).toFixed(2),
        pnlPct: Number(t.realisedPct ?? 0).toFixed(2),
        thesis: t.thesis ?? 'No thesis',
      })),
      summary: {
        tradesOpenedCount: tradesOpened.length,
        tradesClosedCount: tradesClosed.length,
        winnersCount: winners.length,
        losersCount: losers.length,
        winRate,
        totalPnl: totalPnl.toFixed(2),
        largestWinner: largestWinner
          ? { symbol: largestWinner.symbol, pnl: Number(largestWinner.realisedPnl ?? 0).toFixed(2) }
          : null,
        largestLoser: largestLoser
          ? { symbol: largestLoser.symbol, pnl: Number(largestLoser.realisedPnl ?? 0).toFixed(2) }
          : null,
        openPositionsCount: openPositions.length,
      },
      gameplan: gameplan
        ? {
            marketBias: gameplan.marketBias,
            riskTolerance: gameplan.riskTolerance,
            maxNewPositions: gameplan.maxNewPositions,
            sectorFocus: gameplan.sectorFocus,
            avoidSectors: gameplan.avoidSectors,
            notes: gameplan.notes,
          }
        : null,
      agentErrors: agentErrors.map((e) => ({
        agent: e.agentName,
        message: e.message,
        time: e.createdAt.toISOString(),
      })),
    };
  },
});

// ── Tool: store session review ────────────────────────────────────────────

const storeSessionReviewTool = new FunctionTool({
  name: 'store_session_review',
  description: 'Store the session review analysis and emit SESSION_REVIEW_COMPLETE',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    date: z.string(),
    whatWentRight: z.array(z.string()),
    whatWentWrong: z.array(z.string()),
    recommendations: z.array(z.string()),
    overallGrade: z.enum(['A', 'B', 'C', 'D', 'F']),
    summary: z.string(),
  }) as any,
  execute: async (input: any) => {
    const review = {
      date: input.date,
      whatWentRight: input.whatWentRight,
      whatWentWrong: input.whatWentWrong,
      recommendations: input.recommendations,
      overallGrade: input.overallGrade,
      summary: input.summary,
      reviewedAt: new Date().toISOString(),
    };

    // Store as an agent log entry with structured metadata
    await db.agentLog.create({
      data: {
        agentName: 'session-review',
        level: 'INFO',
        message: `Session review for ${input.date}: Grade ${input.overallGrade}`,
        metadata: review as object,
      },
    });

    // Emit completion event
    await EventBus.getInstance().emit(
      'SESSION_REVIEW_COMPLETE',
      review,
      { emitter: 'session-review' },
    );

    return {
      status: 'stored',
      date: input.date,
      grade: input.overallGrade,
    };
  },
});

export const sessionReviewAgent = new LlmAgent({
  name: 'session_review',
  description: 'Post-session review agent — analyzes the day\'s performance after market close',
  model: 'finai/strategic_reasoning',
  instruction: `You are a session review analyst. After the market closes, you review the entire day's trading activity.

Steps:
1. Call gather_session_stats to get today's complete trading data.
2. Call store_session_review with your analysis. Include:
   - whatWentRight: profitable trades, good risk management, gameplan adherence
   - whatWentWrong: losing trades, risk violations, missed opportunities, agent errors
   - recommendations: specific actionable items for tomorrow (not generic advice)
   - overallGrade: A (excellent), B (good), C (average), D (poor), F (terrible)
   - summary: concise paragraph with actual numbers and trade details

Be honest, specific, and constructive. Use actual numbers from the stats.`,
  tools: [gatherSessionStatsTool, storeSessionReviewTool],
  beforeAgentCallback,
  afterAgentCallback,
});
