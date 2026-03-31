// ─────────────────────────────────────────────────────────────────────────────
// LessonSynthesizerAgent (ADK) — synthesizes lessons into trading principles
// ─────────────────────────────────────────────────────────────────────────────

import { LlmAgent, FunctionTool } from '@google/adk';
import { z } from 'zod';
import { db } from '@finai/database';
import { EventBus } from '../../../shared/event-bus.js';
import { beforeAgentCallback, afterAgentCallback } from '../../callbacks.js';

const loadWeeklyLessonsTool = new FunctionTool({
  name: 'load_weekly_lessons',
  description: 'Load all lessons from the past week for synthesis',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({}) as any as any,
  execute: async () => {
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const lessons = await db.learnedLesson.findMany({
      where: { createdAt: { gte: weekAgo } },
      orderBy: { confidence: 'desc' },
      take: 50,
    });

    const byCategory = new Map<string, typeof lessons>();
    for (const lesson of lessons) {
      if (!byCategory.has(lesson.category)) byCategory.set(lesson.category, []);
      byCategory.get(lesson.category)!.push(lesson);
    }

    return {
      totalLessons: lessons.length,
      categories: Object.fromEntries(
        Array.from(byCategory.entries()).map(([cat, ls]) => [
          cat,
          ls.map((l) => ({
            id: l.id,
            lesson: l.lesson,
            confidence: l.confidence,
          })),
        ]),
      ),
    };
  },
});

const emitSynthesizedPrinciplesTool = new FunctionTool({
  name: 'emit_synthesized_principles',
  description:
    'Save the synthesized trading principles and update lesson used counts',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    principles: z.array(z.string()).max(10),
    lessonIdsUsed: z.array(z.string()),
  }) as any,
  execute: async (input: any) => {
    // Update used count on referenced lessons
    for (const id of input.lessonIdsUsed) {
      try {
        const lesson = await db.learnedLesson.findUnique({ where: { id } });
        if (lesson) {
          await db.learnedLesson.update({
            where: { id },
            data: { usedCount: lesson.usedCount + 1 },
          });
        }
      } catch {
        // Skip if lesson not found
      }
    }

    await EventBus.getInstance().emit(
      'LESSON_LEARNED',
      {
        lessonsUsed: input.lessonIdsUsed.length,
        synthesizedPrinciples: input.principles,
        weekStarting: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
      },
      { emitter: 'lesson-synthesizer' },
    );

    return {
      status: 'synthesized',
      principleCount: input.principles.length,
      lessonsUsed: input.lessonIdsUsed.length,
    };
  },
});

export const lessonSynthesizerAgent = new LlmAgent({
  name: 'lesson_synthesizer',
  description: 'Synthesizes weekly lessons into top trading principles',
  model: 'finai/evaluation',
  instruction: `You synthesize accumulated trading lessons into concise, actionable principles.

Steps:
1. Call load_weekly_lessons to get this week's lessons
2. Analyze the lessons across categories (entry, exit, risk, timing, psychology)
3. Distill them into the top 10 most important trading principles
4. Focus on:
   - High-confidence lessons
   - Actionable, specific rules
   - Avoiding redundancy
   - Covering different aspects
5. Call emit_synthesized_principles with the principles and the lesson IDs used

If there are no lessons to synthesize, just report that.`,
  tools: [loadWeeklyLessonsTool, emitSynthesizedPrinciplesTool],
  beforeAgentCallback,
  afterAgentCallback,
});
