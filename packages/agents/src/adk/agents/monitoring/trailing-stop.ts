// ─────────────────────────────────────────────────────────────────────────────
// TrailingStopAgent (ADK) — monitors and updates trailing stop losses
//
// Math-only agent: maintains high-water-mark and updates stops.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { db } from '@finai/database';
import { createBrokerAdapter } from '@finai/broker';
import type { IBrokerAdapter } from '@finai/broker';
import { EventBus } from '../../../shared/event-bus.js';

interface TrackedPosition {
  tradeId: string;
  symbol: string;
  goalId?: string;
  trailingStopPct: number;
  highWaterMark: number;
  currentStop: number;
}

const tracked: Map<string, TrackedPosition> = new Map();
let broker: IBrokerAdapter | null = null;

function getBroker(): IBrokerAdapter {
  if (!broker) broker = createBrokerAdapter();
  return broker;
}

export class TrailingStopAdkAgent extends BaseAgent {
  constructor() {
    super({
      name: 'trailing_stop',
      description: 'Monitors trailing stop losses for open positions',
    });
  }

  protected async *runAsyncImpl(
    _context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    // Sync tracked positions from DB
    const openTrades = await db.trade.findMany({ where: { status: 'OPEN' } });

    for (const trade of openTrades) {
      const riskParams = trade.goalId
        ? (
            (await db.tradingGoal.findUnique({ where: { id: trade.goalId } }))
              ?.riskParams as any
          )
        : null;

      const trailingStopPct = riskParams?.trailingStopPct;
      if (!trailingStopPct || trailingStopPct <= 0) continue;

      if (!tracked.has(trade.id)) {
        const entryPrice = Number(trade.avgEntryPrice);
        tracked.set(trade.id, {
          tradeId: trade.id,
          symbol: trade.symbol.toUpperCase(),
          goalId: trade.goalId ?? undefined,
          trailingStopPct,
          highWaterMark: entryPrice,
          currentStop: entryPrice * (1 - trailingStopPct / 100),
        });
      }
    }

    // Remove closed trades
    const openIds = new Set(openTrades.map((t) => t.id));
    for (const key of tracked.keys()) {
      if (!openIds.has(key)) tracked.delete(key);
    }

    if (tracked.size === 0) {
      yield createEvent({
        author: this.name,
        content: { role: 'model', parts: [{ text: 'No trailing stops to monitor' }] },
        turnComplete: true,
      });
      return;
    }

    const adapterBroker = getBroker();
    const results: string[] = [];

    for (const [tradeId, pos] of tracked) {
      try {
        const quote = await adapterBroker.getQuote(pos.symbol);
        const currentPrice = quote.last;

        // Update HWM
        if (currentPrice > pos.highWaterMark) {
          pos.highWaterMark = currentPrice;
          const newStop = pos.highWaterMark * (1 - pos.trailingStopPct / 100);
          if (newStop > pos.currentStop) {
            pos.currentStop = newStop;
            void db.trade
              .update({
                where: { id: tradeId },
                data: { stopPrice: pos.currentStop },
              })
              .catch(() => {});
          }
        }

        // Check if trailing stop is hit
        if (currentPrice <= pos.currentStop) {
          await EventBus.getInstance().emit(
            'TRAILING_STOP_HIT',
            {
              tradeId,
              symbol: pos.symbol,
              currentPrice,
              stopPrice: pos.currentStop,
              goalId: pos.goalId,
            },
            { emitter: 'trailing-stop', goalId: pos.goalId },
          );
          tracked.delete(tradeId);
          results.push(
            `${pos.symbol}: TRAILING STOP HIT @ ${currentPrice} (stop: ${pos.currentStop.toFixed(2)})`,
          );
        }
      } catch (err) {
        results.push(`${pos.symbol}: check failed`);
      }
    }

    yield createEvent({
      author: this.name,
      content: {
        role: 'model',
        parts: [
          {
            text: `Tracking ${tracked.size} trailing stops${results.length > 0 ? `\n${results.join('\n')}` : ' — all holding'}`,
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

export const trailingStopAgent = new TrailingStopAdkAgent();
