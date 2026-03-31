// ─────────────────────────────────────────────────────────────────────────────
// SignalAggregatorAgent (ADK) — aggregates signals and confirms or rejects
//
// Math-only agent: collects signals per symbol, checks consensus and confidence.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { randomUUID } from 'node:crypto';
import { db } from '@finai/database';
import { EventBus } from '../../../shared/event-bus.js';
import type { Signal } from '@finai/shared-types';

const AGGREGATION_WINDOW_MS = 5 * 60_000;
const MIN_SIGNAL_COUNT = 2;
const MIN_CONFIDENCE = 0.60;

interface PendingSignalBucket {
  signals: Signal[];
  firstSeen: number;
  goalId?: string;
  traceId?: string;
}

// Module-level state for signal buckets (persists across invocations)
const buckets = new Map<string, PendingSignalBucket>();

function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const s = [...values].sort((a, b) => a - b);
  return s.length % 2
    ? s[Math.floor(s.length / 2)]
    : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
}

export class SignalAggregatorAdkAgent extends BaseAgent {
  constructor() {
    super({
      name: 'signal_aggregator',
      description: 'Aggregates trading signals and confirms when consensus is reached',
    });
  }

  protected async *runAsyncImpl(
    _context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    // Load recent signals from DB (last 5 minutes)
    const recentSignals = await db.signalRecord.findMany({
      where: { generatedAt: { gte: new Date(Date.now() - AGGREGATION_WINDOW_MS) } },
      orderBy: { generatedAt: 'desc' },
      take: 50,
    });

    // Group by symbol
    const bySymbol = new Map<string, typeof recentSignals>();
    for (const sig of recentSignals) {
      const arr = bySymbol.get(sig.symbol) ?? [];
      arr.push(sig);
      bySymbol.set(sig.symbol, arr);
    }

    const results: string[] = [];

    for (const [symbol, signals] of bySymbol) {
      const nonNeutral = signals.filter((s) => s.direction !== 'NEUTRAL');
      if (nonNeutral.length < MIN_SIGNAL_COUNT) {
        results.push(`${symbol}: ${nonNeutral.length} signal(s), need ${MIN_SIGNAL_COUNT}`);
        continue;
      }

      const longs = nonNeutral.filter((s) => s.direction === 'LONG').length;
      const shorts = nonNeutral.filter((s) => s.direction === 'SHORT').length;
      const dominant = longs >= shorts ? 'LONG' : 'SHORT';
      const agreeing = nonNeutral.filter((s) => s.direction === dominant);

      if (agreeing.length < MIN_SIGNAL_COUNT) {
        results.push(`${symbol}: Conflicting directions, no consensus`);
        await EventBus.getInstance().emit(
          'SIGNAL_REJECTED',
          { symbol, reason: 'Conflicting directions' },
          { emitter: 'signal-aggregator' },
        );
        continue;
      }

      const avgConf =
        agreeing.reduce((s, sig) => s + Number(sig.confidence ?? 0.5), 0) / agreeing.length;
      if (avgConf < MIN_CONFIDENCE) {
        results.push(
          `${symbol}: Avg confidence ${(avgConf * 100).toFixed(0)}% below ${(MIN_CONFIDENCE * 100).toFixed(0)}%`,
        );
        await EventBus.getInstance().emit(
          'SIGNAL_REJECTED',
          { symbol, reason: `Low confidence: ${(avgConf * 100).toFixed(0)}%` },
          { emitter: 'signal-aggregator' },
        );
        continue;
      }

      const entryPrices = agreeing.map((s) => Number(s.entryPrice)).filter((v) => v > 0);
      const stopPrices = agreeing.map((s) => Number(s.stopPrice)).filter((v) => v > 0);
      const targetPrices = agreeing.map((s) => Number(s.targetPrice)).filter((v) => v > 0);

      const composite: Signal = {
        id: randomUUID(),
        symbol,
        direction: dominant as 'LONG' | 'SHORT',
        confidence: parseFloat(avgConf.toFixed(3)),
        timeframe: agreeing[0]!.timeframe as any,
        entryPrice: median(entryPrices),
        stopPrice: median(stopPrices),
        targetPrice: median(targetPrices),
        rationale: `[${agreeing.length}/${nonNeutral.length} signals agree] ${agreeing.map((s) => s.rationale).join(' | ')}`,
        technicalDetails: agreeing.map((s) => s.technicalDetails).join('\n'),
        indicators: {},
        goalId: agreeing[0]!.goalId ?? undefined,
        generatedAt: new Date(),
        expiresAt: new Date(Date.now() + 30 * 60_000),
      };

      try {
        await db.signalRecord.create({
          data: {
            symbol,
            direction: composite.direction,
            confidence: composite.confidence,
            timeframe: composite.timeframe,
            entryPrice: composite.entryPrice,
            stopPrice: composite.stopPrice,
            targetPrice: composite.targetPrice,
            rationale: composite.rationale,
            technicalDetails: composite.technicalDetails,
            indicators: composite.indicators as object,
            goalId: composite.goalId,
            expiresAt: composite.expiresAt,
          },
        });
      } catch {
        // Ignore persistence errors
      }

      await EventBus.getInstance().emit('SIGNAL_CONFIRMED', composite, {
        emitter: 'signal-aggregator',
        goalId: composite.goalId,
      });

      results.push(
        `${symbol}: CONFIRMED ${dominant} conf=${(avgConf * 100).toFixed(0)}%`,
      );
    }

    yield createEvent({
      author: this.name,
      content: {
        role: 'model',
        parts: [
          {
            text:
              results.length > 0
                ? `Signal aggregation results:\n${results.join('\n')}`
                : 'No signals to aggregate',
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

export const signalAggregatorAgent = new SignalAggregatorAdkAgent();
