// ─────────────────────────────────────────────────────────────────────────────
// ShortInterestMonitorAgent (ADK) — daily short interest & squeeze detection
//
// Math-only agent: reads symbol registry + positions, calculates squeeze
// scores using @finai/analytics, and emits SHORT_SQUEEZE_ALERT events.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { db } from '@finai/database';
import {
  calculateSqueezeScore,
  calculateDaysToCover,
  isSqueezeCandidate,
} from '@finai/analytics';
import { EventBus } from '../../../shared/event-bus.js';

const SQUEEZE_ALERT_THRESHOLD = 7.0;
const RUN_INTERVAL_MS = 24 * 60 * 60_000; // 24 hours

let lastRunAt: Date | null = null;

export class ShortInterestMonitorAdkAgent extends BaseAgent {
  constructor() {
    super({
      name: 'short_interest_monitor',
      description:
        'Daily scan of short interest data for held positions and watchlist symbols. Emits SHORT_SQUEEZE_ALERT when squeeze score > 7.',
    });
  }

  protected async *runAsyncImpl(
    _context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    // Throttle: only run once per day
    const now = new Date();
    if (lastRunAt && now.getTime() - lastRunAt.getTime() < RUN_INTERVAL_MS) {
      yield createEvent({
        author: this.name,
        content: {
          role: 'model',
          parts: [{ text: 'Short interest check skipped — already ran today' }],
        },
        turnComplete: true,
      });
      return;
    }
    lastRunAt = now;

    // Collect symbols from open trades + active watchlist
    const openTrades = await db.trade.findMany({
      where: { status: 'OPEN' },
      select: { symbol: true },
    });

    const watchlistEntries = await db.watchlistEntry.findMany({
      where: { active: true },
      select: { symbol: true },
    });

    const symbolSet = new Set<string>();
    for (const t of openTrades) symbolSet.add(t.symbol.toUpperCase());
    for (const w of watchlistEntries) symbolSet.add(w.symbol.toUpperCase());

    if (symbolSet.size === 0) {
      yield createEvent({
        author: this.name,
        content: {
          role: 'model',
          parts: [{ text: 'No symbols to monitor for short interest' }],
        },
        turnComplete: true,
      });
      return;
    }

    const results: string[] = [];
    const alerts: string[] = [];

    for (const symbol of symbolSet) {
      // Look up the symbol registry for any stored short interest data
      const registry = await db.symbolRegistry.findUnique({
        where: { symbol },
      });

      if (!registry) {
        results.push(`${symbol}: not in registry`);
        continue;
      }

      // Short interest data could be stored in the registry or fetched externally.
      // For now, we check if signal records contain short-interest metadata
      // or use any cached data available.
      const recentSignals = await db.signalRecord.findMany({
        where: {
          symbol,
          generatedAt: { gte: new Date(now.getTime() - 7 * 24 * 60 * 60_000) },
        },
        orderBy: { generatedAt: 'desc' },
        take: 1,
      });

      // Extract short interest data from indicators JSON if available
      const latestSignal = recentSignals[0];
      const indicators = (latestSignal?.indicators as Record<string, unknown>) ?? {};
      const shortInterestPct = typeof indicators['shortInterestPct'] === 'number'
        ? indicators['shortInterestPct'] as number
        : null;
      const rsiValue = typeof indicators['rsi'] === 'number'
        ? indicators['rsi'] as number
        : null;
      const volumeRatio = typeof indicators['volumeRatio'] === 'number'
        ? indicators['volumeRatio'] as number
        : null;
      const shortShares = typeof indicators['shortShares'] === 'number'
        ? indicators['shortShares'] as number
        : null;
      const avgDailyVolume = typeof indicators['avgDailyVolume'] === 'number'
        ? indicators['avgDailyVolume'] as number
        : null;

      if (shortInterestPct === null || rsiValue === null || volumeRatio === null) {
        results.push(`${symbol}: insufficient short interest data`);
        continue;
      }

      const squeezeScore = calculateSqueezeScore(shortInterestPct, rsiValue, volumeRatio);
      const daysToCover = shortShares !== null && avgDailyVolume !== null
        ? calculateDaysToCover(shortShares, avgDailyVolume)
        : null;
      const isSqueeze = isSqueezeCandidate(shortInterestPct, rsiValue, volumeRatio, SQUEEZE_ALERT_THRESHOLD);

      const dtcStr = daysToCover !== null ? `, DTC=${daysToCover.toFixed(1)}` : '';
      results.push(
        `${symbol}: SI=${shortInterestPct.toFixed(1)}%, RSI=${rsiValue.toFixed(0)}, Vol=${volumeRatio.toFixed(1)}x, Score=${squeezeScore.toFixed(1)}${dtcStr}`,
      );

      if (isSqueeze) {
        alerts.push(symbol);
        await EventBus.getInstance().emit(
          'SHORT_SQUEEZE_ALERT',
          {
            symbol,
            squeezeScore,
            shortInterestPct,
            rsi: rsiValue,
            volumeRatio,
            daysToCover,
          },
          { emitter: 'price-watcher' }, // closest matching AgentName from union
        );
      }
    }

    const alertSummary = alerts.length > 0
      ? `\nSQUEEZE ALERTS: ${alerts.join(', ')}`
      : '';

    yield createEvent({
      author: this.name,
      content: {
        role: 'model',
        parts: [
          {
            text: `Short interest scan: ${symbolSet.size} symbols checked\n${results.join('\n')}${alertSummary}`,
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

export const shortInterestMonitorAgent = new ShortInterestMonitorAdkAgent();
