// ─────────────────────────────────────────────────────────────────────────────
// CircuitBreakerAgent (ADK) — halts trading on severe failures
//
// Math-only agent: tracks drawdown hits and order rejections.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { db } from '@finai/database';
import { EventBus } from '../../../shared/event-bus.js';

interface DrawdownHit {
  timestamp: Date;
  drawdownPct: number;
}

const drawdownHits: DrawdownHit[] = [];
const DRAWDOWN_WINDOW_MS = 60 * 60 * 1000; // 1 hour

export class CircuitBreakerAdkAgent extends BaseAgent {
  constructor() {
    super({
      name: 'circuit_breaker',
      description: 'Halts all trading when multiple drawdown limits hit in short period',
    });
  }

  protected async *runAsyncImpl(
    _context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    // Check recent critical alerts for drawdown hits
    const recentCritical = await db.alertRecord.findMany({
      where: {
        severity: 'CRITICAL',
        title: { contains: 'Drawdown' },
        createdAt: { gte: new Date(Date.now() - DRAWDOWN_WINDOW_MS) },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Sync hits
    const now = new Date();
    const recentHits = recentCritical.map((a) => ({
      timestamp: a.createdAt,
      drawdownPct: 0,
    }));

    // Remove old hits
    const validHits = recentHits.filter(
      (h) => now.getTime() - h.timestamp.getTime() < DRAWDOWN_WINDOW_MS,
    );

    if (validHits.length >= 2) {
      // Trigger crisis mode
      await db.alertRecord.create({
        data: {
          severity: 'CRITICAL',
          title: 'Crisis Mode Triggered',
          message: 'Two drawdown limit hits within 1 hour. All trading halted.',
          source: 'circuit-breaker',
        },
      });

      await EventBus.getInstance().emit(
        'CRISIS_MODE_TRIGGERED',
        {
          reason: 'Multiple drawdown limit hits within 1 hour',
          hitsCount: validHits.length,
        },
        { emitter: 'circuit-breaker' },
      );

      yield createEvent({
        author: this.name,
        content: {
          role: 'model',
          parts: [
            {
              text: `CRISIS MODE TRIGGERED — ${validHits.length} drawdown limit hits in 1 hour. All trading halted.`,
            },
          ],
        },
        turnComplete: true,
      });
      return;
    }

    // Check for consecutive order rejections
    const recentRejections = await db.alertRecord.findMany({
      where: {
        source: { in: ['execution', 'order-router'] },
        severity: { in: ['WARNING', 'CRITICAL'] },
        title: { contains: 'Reject' },
        createdAt: { gte: new Date(Date.now() - 5 * 60_000) },
      },
    });

    if (recentRejections.length >= 3) {
      await db.alertRecord.create({
        data: {
          severity: 'CRITICAL',
          title: `Multiple Order Rejections (${recentRejections.length})`,
          message: `${recentRejections.length} order rejections in 5 minutes. Possible broker/network issue.`,
          source: 'circuit-breaker',
        },
      });
    }

    yield createEvent({
      author: this.name,
      content: {
        role: 'model',
        parts: [
          {
            text: JSON.stringify({
              status: 'normal',
              drawdownHitsInWindow: validHits.length,
              recentRejections: recentRejections.length,
            }),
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

export const circuitBreakerAgent = new CircuitBreakerAdkAgent();
