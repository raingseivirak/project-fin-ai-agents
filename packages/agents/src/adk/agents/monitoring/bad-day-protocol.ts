// ─────────────────────────────────────────────────────────────────────────────
// BadDayProtocolAgent (ADK) — pauses trading on severe drawdown
//
// Math-only agent: pauses/restores goals based on BDP status.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { db } from '@finai/database';
import { BadDayProtocolService } from '../../../services/bad-day-protocol-service.js';

const pausedGoals: Set<string> = new Set();

export class BadDayProtocolAdkAgent extends BaseAgent {
  constructor() {
    super({
      name: 'bad_day_protocol',
      description: 'Pauses trading on severe drawdown, restores when lifted',
    });
  }

  protected async *runAsyncImpl(
    _context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    const bdp = BadDayProtocolService.getInstance();

    if (bdp.isActive && pausedGoals.size === 0) {
      // BDP just triggered — pause all active goals
      const activeGoals = await db.tradingGoal.findMany({
        where: { status: 'ACTIVE' },
      });

      for (const goal of activeGoals) {
        await db.tradingGoal.update({
          where: { id: goal.id },
          data: { status: 'PAUSED' },
        });
        pausedGoals.add(goal.id);
      }

      yield createEvent({
        author: this.name,
        content: {
          role: 'model',
          parts: [
            {
              text: `Bad day protocol active — paused ${activeGoals.length} goals`,
            },
          ],
        },
        turnComplete: true,
      });
      return;
    }

    if (!bdp.isActive && pausedGoals.size > 0) {
      // BDP lifted — restore paused goals
      for (const id of pausedGoals) {
        await db.tradingGoal.update({
          where: { id },
          data: { status: 'ACTIVE' },
        });
      }

      const count = pausedGoals.size;
      pausedGoals.clear();

      yield createEvent({
        author: this.name,
        content: {
          role: 'model',
          parts: [{ text: `Bad day protocol lifted — restored ${count} goals` }],
        },
        turnComplete: true,
      });
      return;
    }

    yield createEvent({
      author: this.name,
      content: {
        role: 'model',
        parts: [
          {
            text: bdp.isActive
              ? `Bad day protocol active — ${pausedGoals.size} goals paused`
              : 'Bad day protocol inactive — all clear',
          },
        ],
      },
      turnComplete: true,
    });
  }

  protected async *runLiveImpl(
    context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    yield* this.runAsyncImpl(context);
  }
}

export const badDayProtocolAgent = new BadDayProtocolAdkAgent();
