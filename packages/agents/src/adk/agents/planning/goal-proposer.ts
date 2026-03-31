// ─────────────────────────────────────────────────────────────────────────────
// GoalProposerAgent (ADK) — proposes 1-2 trading goals
// ─────────────────────────────────────────────────────────────────────────────

import { LlmAgent, FunctionTool } from '@google/adk';
import { z } from 'zod';
import { db } from '@finai/database';
import { AUTO_EXECUTE_WINDOWS } from '@finai/shared-types';
import { EventBus } from '../../../shared/event-bus.js';
import { beforeAgentCallback, afterAgentCallback } from '../../callbacks.js';

const loadGoalContextTool = new FunctionTool({
  name: 'load_goal_context',
  description: 'Load context for goal proposal: gameplan, trades, lessons, existing goals',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({}) as any as any,
  execute: async () => {
    const today = new Date().toISOString().slice(0, 10);
    const gameplan = await db.dailyGameplan.findFirst({ where: { date: today } });

    const [recentTrades, activeTrades, lessons, existingGoals] = await Promise.all([
      db.trade.findMany({ where: { status: 'CLOSED' }, orderBy: { closedAt: 'desc' }, take: 10 }),
      db.trade.findMany({ where: { status: 'OPEN' } }),
      db.learnedLesson.findMany({ orderBy: { usedCount: 'desc' }, take: 5 }),
      db.tradingGoal.findMany({
        where: { status: { in: ['PROPOSED', 'APPROVED', 'ACTIVE'] } },
      }),
    ]);

    const activeCount = existingGoals.filter((g) => g.status !== 'PROPOSED').length;

    return {
      gameplan: gameplan
        ? {
            marketBias: gameplan.marketBias,
            riskTolerance: gameplan.riskTolerance,
            sectorFocus: gameplan.sectorFocus,
            notes: gameplan.notes,
          }
        : null,
      recentPnl: recentTrades.reduce((s, t) => s + Number(t.realisedPnl ?? 0), 0),
      openPositions: activeTrades.length,
      activeGoalCount: activeCount,
      maxReached: activeCount >= 3,
      lessons: lessons.map((l) => l.lesson),
    };
  },
});

const createGoalTool = new FunctionTool({
  name: 'create_trading_goal',
  description: 'Create a new trading goal in PROPOSED status with a pending action for user approval',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    description: z.string().describe('Short goal title'),
    thesis: z.string().describe('Detailed thesis and rationale'),
    targetSymbols: z.array(z.string()),
    horizon: z.enum(['intraday', 'swing', 'position']),
    maxDailyDrawdownPct: z.coerce.number().default(2),
    maxPositionSizePct: z.coerce.number().default(8),
    maxOpenPositions: z.coerce.number().default(3),
    stopLossPct: z.coerce.number().default(1.5),
    trailingStopPct: z.coerce.number().default(1.0),
    takeProfitPct: z.coerce.number().default(3.0),
    horizonDays: z.coerce.number().default(3),
  }) as any,
  execute: async (input: any) => {
    const riskParams = {
      maxDailyDrawdownPct: input.maxDailyDrawdownPct,
      maxPositionSizePct: input.maxPositionSizePct,
      maxOpenPositions: input.maxOpenPositions,
      stopLossPct: input.stopLossPct,
      trailingStopPct: input.trailingStopPct,
      takeProfitPct: input.takeProfitPct,
      horizonDays: input.horizonDays,
    };

    const created = await db.tradingGoal.create({
      data: {
        description: input.description,
        thesis: input.thesis,
        targetSymbols: input.targetSymbols,
        horizon: input.horizon,
        status: 'PROPOSED',
        riskParams,
      },
    });

    const windowMs = AUTO_EXECUTE_WINDOWS['GOAL_APPROVE'];
    await db.pendingAction.create({
      data: {
        actionType: 'GOAL_APPROVE',
        status: 'PENDING_USER',
        description: `New goal proposed: ${input.description}`,
        rationale: input.thesis,
        proposedBy: 'goal-proposer',
        goalId: created.id,
        payload: { goalId: created.id },
        autoExecuteWindowMs: windowMs,
        autoExecuteAt: new Date(Date.now() + windowMs),
        origin: 'agent',
      },
    });

    await EventBus.getInstance().emit('GOAL_PROPOSED', created, {
      emitter: 'goal-proposer',
    });

    return { goalId: created.id, description: input.description, status: 'PROPOSED' };
  },
});

export const goalProposerAgent = new LlmAgent({
  name: 'goal_proposer',
  description: 'Proposes 1-2 trading goals based on daily gameplan and recent performance',
  model: 'finai/strategic_reasoning',
  instruction: `You are a trading goal proposer. Your job is to propose specific, actionable trading goals.

Steps:
1. Call load_goal_context to get the current state
2. If maxReached is true, respond that we already have enough active goals
3. Otherwise, propose 1-2 goals by calling create_trading_goal for each
4. Each goal needs a clear thesis, target symbols, and appropriate risk parameters

Be conservative with risk parameters. Each goal should have a clear edge and thesis.`,
  tools: [loadGoalContextTool, createGoalTool],
  beforeAgentCallback,
  afterAgentCallback,
});
