// ─────────────────────────────────────────────────────────────────────────────
// TradeEvaluatorAgent (ADK) — evaluates closed trades for learning
// ─────────────────────────────────────────────────────────────────────────────

import { LlmAgent, FunctionTool } from '@google/adk';
import { z } from 'zod';
import { db } from '@finai/database';
import { EventBus } from '../../../shared/event-bus.js';
import { beforeAgentCallback, afterAgentCallback } from '../../callbacks.js';

const loadClosedTradesTool = new FunctionTool({
  name: 'load_unevaluated_trades',
  description: 'Load recently closed trades that have not been evaluated yet',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({}) as any as any,
  execute: async () => {
    const trades = await db.trade.findMany({
      where: {
        status: 'CLOSED',
        closedAt: { gte: new Date(Date.now() - 24 * 60 * 60_000) },
      },
      orderBy: { closedAt: 'desc' },
      take: 10,
    });

    // Filter out already evaluated trades
    const evaluatedIds = new Set(
      (
        await db.tradeEvaluation.findMany({
          where: { tradeId: { in: trades.map((t) => t.id) } },
          select: { tradeId: true },
        })
      ).map((e) => e.tradeId),
    );

    return trades
      .filter((t) => !evaluatedIds.has(t.id))
      .map((t) => ({
        id: t.id,
        symbol: t.symbol,
        thesis: t.thesis ?? 'No thesis recorded',
        entryPrice: Number(t.avgEntryPrice),
        exitPrice: t.avgExitPrice ? Number(t.avgExitPrice) : null,
        pnl: Number(t.realisedPnl ?? 0),
        pnlPct: Number(t.realisedPct ?? 0),
        maxDrawdownPct: Number(t.maxDrawdownPct ?? 0),
        stopPrice: t.stopPrice ? Number(t.stopPrice) : null,
        targetPrice: t.targetPrice ? Number(t.targetPrice) : null,
        goalId: t.goalId,
      }));
  },
});

const saveEvaluationTool = new FunctionTool({
  name: 'save_trade_evaluation',
  description: 'Save a trade evaluation with scores and lessons',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    tradeId: z.string(),
    symbol: z.string(),
    researchQuality: z.coerce.number().min(0).max(10),
    signalQuality: z.coerce.number().min(0).max(10),
    riskDiscipline: z.coerce.number().min(0).max(10),
    executionQuality: z.coerce.number().min(0).max(10),
    lessons: z.array(z.string()),
    goalId: z.string().nullish(),
  }) as any,
  execute: async (input: any) => {
    const overallScore =
      (input.researchQuality +
        input.signalQuality +
        input.riskDiscipline +
        input.executionQuality) /
      4;

    const evaluation = await db.tradeEvaluation.create({
      data: {
        tradeId: input.tradeId,
        researchQuality: input.researchQuality as any,
        signalQuality: input.signalQuality as any,
        riskDiscipline: input.riskDiscipline as any,
        executionQuality: input.executionQuality as any,
        overallScore: overallScore as any,
        lessons: input.lessons,
        evaluatedAt: new Date(),
      },
    });

    await EventBus.getInstance().emit(
      'TRADE_EVALUATED',
      {
        tradeId: input.tradeId,
        symbol: input.symbol,
        evaluationId: evaluation.id,
        overallScore,
        scores: {
          researchQuality: input.researchQuality,
          signalQuality: input.signalQuality,
          riskDiscipline: input.riskDiscipline,
          executionQuality: input.executionQuality,
        },
        lessons: input.lessons,
      },
      { emitter: 'trade-evaluator', goalId: input.goalId },
    );

    return {
      evaluationId: evaluation.id,
      overallScore: overallScore.toFixed(1),
    };
  },
});

export const tradeEvaluatorAgent = new LlmAgent({
  name: 'trade_evaluator',
  description: 'Evaluates closed trades for learning and improvement',
  model: 'finai/evaluation',
  instruction: `You evaluate closed trades to identify what went well and what can be improved.

Steps:
1. Call load_unevaluated_trades to get trades needing evaluation
2. For each trade, grade it on these dimensions (0-10 scale):
   - Research Quality: Was the original thesis sound?
   - Signal Quality: How reliable was the entry signal?
   - Risk Discipline: Were risk parameters well set? Position sizing appropriate?
   - Execution Quality: How clean was entry and exit?
3. Extract 1-2 lessons from each trade
4. Call save_trade_evaluation for each trade

Be honest and constructive in your evaluations.`,
  tools: [loadClosedTradesTool, saveEvaluationTool],
  beforeAgentCallback,
  afterAgentCallback,
});
