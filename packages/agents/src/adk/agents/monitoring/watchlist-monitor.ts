// ─────────────────────────────────────────────────────────────────────────────
// WatchlistMonitorAgent (ADK) — monitors watchlist entries for entry triggers
//
// Math-only agent: polls watchlist entries and checks price proximity.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { db } from '@finai/database';
import { createBrokerAdapter } from '@finai/broker';
import type { IBrokerAdapter } from '@finai/broker';
import { EventBus } from '../../../shared/event-bus.js';

const triggered: Set<string> = new Set();
let broker: IBrokerAdapter | null = null;

function getBroker(): IBrokerAdapter {
  if (!broker) broker = createBrokerAdapter();
  return broker;
}

export class WatchlistMonitorAdkAgent extends BaseAgent {
  constructor() {
    super({
      name: 'watchlist_monitor',
      description: 'Monitors watchlist entries for entry trigger price hits',
    });
  }

  protected async *runAsyncImpl(
    _context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    const entries = await db.watchlistEntry.findMany({
      where: { entryPrice: { not: null }, active: true },
    });

    if (entries.length === 0) {
      yield createEvent({
        author: this.name,
        content: { role: 'model', parts: [{ text: 'No watchlist entries with entry prices' }] },
        turnComplete: true,
      });
      return;
    }

    const adapterBroker = getBroker();
    const results: string[] = [];

    for (const entry of entries) {
      if (!entry.entryPrice) continue;

      try {
        const quote = await adapterBroker.getQuote(entry.symbol);
        const currentPrice = quote.last;
        const entryPrice = Number(entry.entryPrice);
        const tolerance = entryPrice * 0.005; // 0.5%
        const key = `${entry.symbol}@${entry.id}`;
        const inZone =
          currentPrice >= entryPrice - tolerance &&
          currentPrice <= entryPrice + tolerance;

        if (inZone && !triggered.has(key)) {
          triggered.add(key);

          await EventBus.getInstance().emit(
            'ENTRY_TRIGGER_HIT',
            {
              symbol: entry.symbol,
              entryPrice,
              currentPrice,
              watchlistId: entry.id,
              goalId: entry.goalId,
              thesis: entry.thesis,
              stopPrice: entry.stopPrice ? Number(entry.stopPrice) : undefined,
              targetPrice: entry.targetPrice ? Number(entry.targetPrice) : undefined,
            },
            { emitter: 'watchlist-monitor', goalId: entry.goalId ?? undefined },
          );

          results.push(
            `${entry.symbol}: TRIGGER HIT @ ${currentPrice} (entry: ${entryPrice})`,
          );
        }

        // Clear trigger if price moves away (>1%)
        if (!inZone && triggered.has(key)) {
          const awayTolerance = entryPrice * 0.01;
          const farEnough =
            currentPrice < entryPrice - awayTolerance ||
            currentPrice > entryPrice + awayTolerance;
          if (farEnough) triggered.delete(key);
        }
      } catch (err) {
        results.push(`${entry.symbol}: quote failed`);
      }
    }

    yield createEvent({
      author: this.name,
      content: {
        role: 'model',
        parts: [
          {
            text: `Checking ${entries.length} watchlist entries${results.length > 0 ? `\n${results.join('\n')}` : ' — none triggered'}`,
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

export const watchlistMonitorAgent = new WatchlistMonitorAdkAgent();
