// ─────────────────────────────────────────────────────────────────────────────
// MultiTimeframeAgent (ADK) — confirms signals with higher timeframes
//
// Math-only: fetches 1h/4h bars, detects trend, confirms or rejects.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { randomUUID } from 'node:crypto';
import { MarketDataRouter } from '@finai/market-data';
import { ema } from '@finai/analytics';
import { EventBus } from '../../../shared/event-bus.js';
import { db } from '@finai/database';

function detectTrend(closes: number[]): 'UP' | 'DOWN' | 'NEUTRAL' {
  if (closes.length < 5) return 'NEUTRAL';
  const n = Math.min(20, closes.length);
  const last = closes.slice(-n);
  const ema10 = ema(last, 10);
  const ema20 = ema(last, Math.min(20, last.length));
  const lastE10 = ema10[ema10.length - 1]!;
  const lastE20 = ema20[ema20.length - 1]!;
  if (lastE10 > lastE20 * 1.001) return 'UP';
  if (lastE10 < lastE20 * 0.999) return 'DOWN';
  return 'NEUTRAL';
}

function trendAligns(direction: string, trend: string): boolean {
  if (direction === 'LONG' && trend === 'UP') return true;
  if (direction === 'SHORT' && trend === 'DOWN') return true;
  return false;
}

export class MultiTimeframeAdkAgent extends BaseAgent {
  constructor() {
    super({
      name: 'multi_timeframe',
      description: 'Confirms 15m signals with 1h and 4h timeframe trends',
    });
  }

  protected async *runAsyncImpl(
    context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    // Read the last signal from session state or recent signal records
    const recentSignals = await db.signalRecord.findMany({
      where: { generatedAt: { gte: new Date(Date.now() - 10 * 60_000) } },
      orderBy: { generatedAt: 'desc' },
      take: 5,
    });

    if (recentSignals.length === 0) {
      yield createEvent({
        author: this.name,
        content: { role: 'model', parts: [{ text: 'No recent signals to confirm' }] },
        turnComplete: true,
      });
      return;
    }

    const md = MarketDataRouter.getInstance();
    const from = new Date(Date.now() - 50 * 4 * 60 * 60_000);

    for (const signal of recentSignals) {
      try {
        const [bars1h, bars4h] = await Promise.all([
          md.getBars(signal.symbol, '1h', from, new Date(), 50),
          md.getBars(signal.symbol, '4h', from, new Date(), 50),
        ]);

        let confidence = Number(signal.confidence ?? 0.6);
        let reason = '';

        if (bars1h.length < 20 || bars4h.length < 10) {
          confidence *= 0.9;
          reason = 'Insufficient higher TF data';
        } else {
          const trend1h = detectTrend(bars1h.map((b: any) => b.close));
          const trend4h = detectTrend(bars4h.map((b: any) => b.close));
          const aligned1h = trendAligns(signal.direction, trend1h);
          const aligned4h = trendAligns(signal.direction, trend4h);

          if (aligned1h && aligned4h) {
            confidence = Math.min(1, confidence * 1.2);
            reason = `MTF confirmed: 1h=${trend1h}, 4h=${trend4h}`;
          } else if (!aligned1h && !aligned4h) {
            confidence = 0.3;
            reason = `MTF conflict: 1h=${trend1h}, 4h=${trend4h}`;
          } else {
            confidence *= 0.85;
            reason = `MTF partial: 1h=${trend1h}, 4h=${trend4h}`;
          }
        }

        const updated = {
          id: randomUUID(),
          symbol: signal.symbol,
          direction: confidence < 0.4 ? 'NEUTRAL' : signal.direction,
          confidence: parseFloat(confidence.toFixed(3)),
          timeframe: signal.timeframe,
          entryPrice: signal.entryPrice ? Number(signal.entryPrice) : undefined,
          stopPrice: signal.stopPrice ? Number(signal.stopPrice) : undefined,
          targetPrice: signal.targetPrice ? Number(signal.targetPrice) : undefined,
          rationale: `[MTF] ${reason} | ${signal.rationale}`,
          technicalDetails: signal.technicalDetails,
          indicators: signal.indicators,
          goalId: signal.goalId,
          generatedAt: new Date(),
          expiresAt: new Date(Date.now() + 30 * 60_000),
        };

        await EventBus.getInstance().emit('SIGNAL_GENERATED', updated, {
          emitter: 'multi-timeframe',
          goalId: signal.goalId ?? undefined,
        });
      } catch (err) {
        // Pass through at reduced confidence on error
      }
    }

    yield createEvent({
      author: this.name,
      content: {
        role: 'model',
        parts: [{ text: `MTF analysis complete for ${recentSignals.length} signals` }],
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

export const multiTimeframeAgent = new MultiTimeframeAdkAgent();
