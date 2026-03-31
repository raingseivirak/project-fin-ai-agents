// ─────────────────────────────────────────────────────────────────────────────
// PriceWatcherAgent (ADK) — always-on position monitor
//
// Math-only agent: polls prices and fires stop/target events.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { db } from '@finai/database';
import { createBrokerAdapter } from '@finai/broker';
import type { IBrokerAdapter } from '@finai/broker';
import { EventBus } from '../../../shared/event-bus.js';

interface WatchedPosition {
  symbol: string;
  goalId?: string;
  tradeId: string;
  stopPrice?: number;
  targetPrice?: number;
  trailingStopPct?: number;
  highWaterMark: number;
}

const positions: Map<string, WatchedPosition> = new Map();
let broker: IBrokerAdapter | null = null;

function getBroker(): IBrokerAdapter {
  if (!broker) broker = createBrokerAdapter();
  return broker;
}

export class PriceWatcherAdkAgent extends BaseAgent {
  constructor() {
    super({
      name: 'price_watcher',
      description: 'Polls prices for open positions and fires stop/target events',
    });
  }

  protected async *runAsyncImpl(
    _context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    // Load open trades from DB and sync watch list
    const openTrades = await db.trade.findMany({ where: { status: 'OPEN' } });

    for (const trade of openTrades) {
      const key = trade.symbol.toUpperCase();
      if (!positions.has(key)) {
        positions.set(key, {
          symbol: key,
          goalId: trade.goalId ?? undefined,
          tradeId: trade.id,
          stopPrice: trade.stopPrice ? Number(trade.stopPrice) : undefined,
          targetPrice: trade.targetPrice ? Number(trade.targetPrice) : undefined,
          trailingStopPct: ((trade as any).trailingStopPct as number) ?? undefined,
          highWaterMark: Number(trade.avgEntryPrice),
        });
      }
    }

    // Remove positions that are no longer open
    const openSymbols = new Set(openTrades.map((t) => t.symbol.toUpperCase()));
    for (const key of positions.keys()) {
      if (!openSymbols.has(key)) positions.delete(key);
    }

    if (positions.size === 0) {
      yield createEvent({
        author: this.name,
        content: { role: 'model', parts: [{ text: 'No positions to watch' }] },
        turnComplete: true,
      });
      return;
    }

    const results: string[] = [];
    const adapterBroker = getBroker();

    for (const [symbol, pos] of positions) {
      try {
        const quote = await adapterBroker.getQuote(symbol);
        const price = quote.last;

        // Update trailing stop HWM
        if (pos.trailingStopPct && price > pos.highWaterMark) {
          pos.highWaterMark = price;
        }

        const trailingStop = pos.trailingStopPct
          ? pos.highWaterMark * (1 - pos.trailingStopPct / 100)
          : undefined;

        // Check stop hit
        if (pos.stopPrice && price <= pos.stopPrice) {
          // Gap-through-stop: price may have gapped below the stop level
          const gapBelow = pos.stopPrice - price;
          await EventBus.getInstance().emit(
            'STOP_HIT',
            {
              symbol,
              tradeId: pos.tradeId,
              currentPrice: price,
              stopPrice: pos.stopPrice,
              gapBelow,
              goalId: pos.goalId,
            },
            { emitter: 'price-watcher', goalId: pos.goalId },
          );
          positions.delete(symbol);
          const gapMsg = gapBelow > 0 ? ` [GAP-THROUGH: ${gapBelow.toFixed(2)} below stop]` : '';
          results.push(`${symbol}: STOP HIT @ ${price} (stop: ${pos.stopPrice})${gapMsg}`);
          continue;
        }

        // Check trailing stop
        if (trailingStop && price <= trailingStop) {
          const gapBelow = trailingStop - price;
          await EventBus.getInstance().emit(
            'TRAILING_STOP_HIT',
            {
              symbol,
              tradeId: pos.tradeId,
              currentPrice: price,
              stopPrice: trailingStop,
              gapBelow,
              goalId: pos.goalId,
            },
            { emitter: 'price-watcher', goalId: pos.goalId },
          );
          positions.delete(symbol);
          const gapMsg = gapBelow > 0 ? ` [GAP-THROUGH: ${gapBelow.toFixed(2)} below stop]` : '';
          results.push(`${symbol}: TRAILING STOP HIT @ ${price}${gapMsg}`);
          continue;
        }

        // Check target hit
        if (pos.targetPrice && price >= pos.targetPrice) {
          await EventBus.getInstance().emit(
            'TARGET_HIT',
            {
              symbol,
              tradeId: pos.tradeId,
              currentPrice: price,
              targetPrice: pos.targetPrice,
              goalId: pos.goalId,
            },
            { emitter: 'price-watcher', goalId: pos.goalId },
          );
          results.push(`${symbol}: TARGET HIT @ ${price}`);
        }
      } catch (err) {
        results.push(`${symbol}: quote failed — ${String(err)}`);
      }
    }

    yield createEvent({
      author: this.name,
      content: {
        role: 'model',
        parts: [
          {
            text: `Watching ${positions.size} positions${results.length > 0 ? `\n${results.join('\n')}` : ' — all normal'}`,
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

export const priceWatcherAgent = new PriceWatcherAdkAgent();
