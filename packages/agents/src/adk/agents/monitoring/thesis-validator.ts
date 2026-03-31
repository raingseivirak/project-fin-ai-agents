// ─────────────────────────────────────────────────────────────────────────────
// ThesisValidatorAgent (ADK) — validates open trade theses against news
// ─────────────────────────────────────────────────────────────────────────────

import { LlmAgent, FunctionTool } from '@google/adk';
import { z } from 'zod';
import { db } from '@finai/database';
import { AUTO_EXECUTE_WINDOWS } from '@finai/shared-types';
import { EventBus } from '../../../shared/event-bus.js';
import { beforeAgentCallback, afterAgentCallback } from '../../callbacks.js';

const loadTradesAndNewsTool = new FunctionTool({
  name: 'load_trades_and_recent_news',
  description:
    'Load all open trades with theses and recent news alerts for validation',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({}) as any as any,
  execute: async () => {
    const trades = await db.trade.findMany({
      where: { status: 'OPEN', thesis: { not: null } },
    });

    const recentNews = await db.alertRecord.findMany({
      where: {
        createdAt: { gte: new Date(Date.now() - 60 * 60_000) },
        source: { in: ['news-analyst', 'earnings-tracker'] },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });

    return {
      trades: trades.map((t) => ({
        id: t.id,
        symbol: t.symbol,
        thesis: t.thesis?.slice(0, 300),
        goalId: t.goalId,
      })),
      recentNews: recentNews.map((n) => ({
        symbol: n.symbol,
        title: n.title,
        message: n.message?.slice(0, 200),
        severity: n.severity,
      })),
    };
  },
});

const invalidateThesisTool = new FunctionTool({
  name: 'invalidate_thesis',
  description:
    'Mark a trade thesis as invalidated and create a pending action for the user',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    tradeId: z.string(),
    symbol: z.string(),
    originalThesis: z.string(),
    newsHeadline: z.string(),
    invalidationReason: z.string(),
    goalId: z.string().nullish(),
  }) as any,
  execute: async (input: any) => {
    const actionWindow = AUTO_EXECUTE_WINDOWS['THESIS_INVALIDATED'];

    const action = await db.pendingAction.create({
      data: {
        actionType: 'THESIS_INVALIDATED',
        status: 'PENDING_USER',
        description: `Thesis invalidated for ${input.symbol}`,
        rationale: input.invalidationReason,
        proposedBy: 'thesis-validator',
        symbol: input.symbol,
        payload: {
          tradeId: input.tradeId,
          originalThesis: input.originalThesis,
          newsHeadline: input.newsHeadline,
          invalidationReason: input.invalidationReason,
        },
        autoExecuteWindowMs: actionWindow,
        autoExecuteAt: new Date(Date.now() + actionWindow),
        goalId: input.goalId,
      },
    });

    await EventBus.getInstance().emit(
      'THESIS_INVALIDATED',
      {
        tradeId: input.tradeId,
        symbol: input.symbol,
        originalThesis: input.originalThesis,
        newsHeadline: input.newsHeadline,
        invalidationReason: input.invalidationReason,
        pendingActionId: action.id,
      },
      { emitter: 'thesis-validator', goalId: input.goalId },
    );

    return { status: 'invalidated', actionId: action.id };
  },
});

export const thesisValidatorAgent = new LlmAgent({
  name: 'thesis_validator',
  description: 'Validates open trade theses against recent news and events',
  model: 'finai/research_analysis',
  instruction: `You validate whether recent news or events invalidate open trade theses.

Steps:
1. Call load_trades_and_recent_news to get current state
2. For each trade, check if any recent news contradicts the thesis
3. Consider:
   - Does the news contradict key assumptions?
   - Does it materially worsen the investment case?
   - Is the thesis still viable?
4. If a thesis is invalidated, call invalidate_thesis
5. If all theses are still valid, report that

Be conservative — only invalidate if news materially contradicts the thesis.`,
  tools: [loadTradesAndNewsTool, invalidateThesisTool],
  beforeAgentCallback,
  afterAgentCallback,
});
