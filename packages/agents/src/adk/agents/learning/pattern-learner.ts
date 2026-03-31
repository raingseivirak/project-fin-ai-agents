// ─────────────────────────────────────────────────────────────────────────────
// PatternLearnerAgent (ADK) — extracts lessons from trade evaluations
// ─────────────────────────────────────────────────────────────────────────────

import { LlmAgent, FunctionTool } from '@google/adk';
import { z } from 'zod';
import { db } from '@finai/database';
import { beforeAgentCallback, afterAgentCallback } from '../../callbacks.js';

const loadRecentEvaluationsTool = new FunctionTool({
  name: 'load_recent_evaluations',
  description: 'Load recent trade evaluations for pattern analysis',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({}) as any as any,
  execute: async () => {
    const recentEvals = await db.tradeEvaluation.findMany({
      take: 20,
      orderBy: { evaluatedAt: 'desc' },
      include: { trade: true },
    });

    const winning = recentEvals
      .filter((e) => e.trade.realisedPct && Number(e.trade.realisedPct) > 0)
      .slice(0, 5)
      .map((e) => ({
        symbol: e.trade.symbol,
        pnlPct: Number(e.trade.realisedPct),
        researchQuality: Number(e.researchQuality),
        signalQuality: Number(e.signalQuality),
        executionQuality: Number(e.executionQuality),
      }));

    const losing = recentEvals
      .filter((e) => e.trade.realisedPct && Number(e.trade.realisedPct) <= 0)
      .slice(0, 5)
      .map((e) => ({
        symbol: e.trade.symbol,
        pnlPct: Number(e.trade.realisedPct),
        researchQuality: Number(e.researchQuality),
        signalQuality: Number(e.signalQuality),
        executionQuality: Number(e.executionQuality),
      }));

    const existingLessons = await db.learnedLesson.findMany({
      take: 20,
    });

    return {
      winningTrades: winning,
      losingTrades: losing,
      existingLessonCount: existingLessons.length,
      existingLessons: existingLessons.map((l) => l.lesson),
    };
  },
});

const saveLessonTool = new FunctionTool({
  name: 'save_learned_lesson',
  description: 'Save a new learned lesson if it is not a duplicate of existing ones',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    category: z.enum(['entry', 'exit', 'risk', 'timing', 'psychology']),
    lesson: z.string(),
    confidence: z.coerce.number().min(0).max(1),
  }) as any,
  execute: async (input: any) => {
    // Check for duplicates using simple string matching
    const existing = await db.learnedLesson.findMany();
    const normalized = String(input.lesson).toLowerCase();

    const isDuplicate = existing.some((l) => {
      const existingNorm = l.lesson.toLowerCase();
      // Simple word overlap check
      const words1 = new Set(normalized.split(/\s+/));
      const words2 = new Set(existingNorm.split(/\s+/));
      const overlap = [...words1].filter((w) => words2.has(w)).length;
      return overlap / Math.max(words1.size, words2.size) > 0.7;
    });

    if (isDuplicate) {
      return { status: 'skipped', reason: 'Similar lesson already exists' };
    }

    await db.learnedLesson.create({
      data: {
        category: input.category,
        lesson: input.lesson,
        confidence: input.confidence as any,
        usedCount: 0,
      },
    });

    return { status: 'saved', category: input.category };
  },
});

export const patternLearnerAgent = new LlmAgent({
  name: 'pattern_learner',
  description: 'Extracts trading lessons from patterns in recent evaluations',
  model: 'finai/research_analysis',
  instruction: `You analyze patterns across recent trade evaluations to extract actionable lessons.

Steps:
1. Call load_recent_evaluations to get the data.
2. For each pattern you find (winning commonalities, losing patterns, quality correlations),
   call save_learned_lesson with:
   - category: entry, exit, risk, timing, or psychology
   - lesson: specific, actionable insight (not a generic observation)
   - confidence: how confident you are (0.0-1.0)

Focus on novel insights not already in existing lessons. Call save_learned_lesson at least once.`,
  tools: [loadRecentEvaluationsTool, saveLessonTool],
  beforeAgentCallback,
  afterAgentCallback,
});
