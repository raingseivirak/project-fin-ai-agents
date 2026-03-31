// ─────────────────────────────────────────────────────────────────────────────
// FxMonitorAgent (ADK) — monitors FX rates for material moves
//
// Math-only agent: no LLM needed. Checks FX rates and emits alerts.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { FXService } from '../../../services/fx-service.js';
import { EventBus } from '../../../shared/event-bus.js';

interface RateSnapshot {
  rate: number;
  timestamp: Date;
}

const rateSnapshots: Map<string, RateSnapshot> = new Map();

export class FxMonitorAdkAgent extends BaseAgent {
  constructor() {
    super({ name: 'fx_monitor', description: 'Monitors FX rates for material moves' });
  }

  protected async *runAsyncImpl(
    _context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    const fxService = FXService.getInstance();
    const rates = fxService.getAllRates();
    const alerts: string[] = [];

    for (const rate of rates) {
      const pairKey = `${rate.base}/${rate.quote}`;
      const snapshot = rateSnapshots.get(pairKey);

      if (snapshot) {
        const changePercent =
          Math.abs((rate.rate - snapshot.rate) / snapshot.rate) * 100;

        if (changePercent > 1) {
          alerts.push(
            `${pairKey}: ${changePercent.toFixed(2)}% move (${snapshot.rate.toFixed(4)} -> ${rate.rate.toFixed(4)})`,
          );

          await EventBus.getInstance().emit(
            'NEWS_ALERT',
            {
              symbol: pairKey,
              headline: `Major FX move: ${pairKey} moved ${changePercent.toFixed(2)}%`,
              type: 'fx_alert',
              severity: 'WARNING',
              changePercent,
              newRate: rate.rate,
              oldRate: snapshot.rate,
            },
            { emitter: 'fx-monitor' },
          );
        }
      }

      rateSnapshots.set(pairKey, {
        rate: rate.rate,
        timestamp: rate.fetchedAt,
      });
    }

    const rateStrings = rates
      .slice(0, 5)
      .map((r) => `${r.base}/${r.quote}: ${r.rate.toFixed(4)}`)
      .join(', ');

    yield createEvent({
      author: this.name,
      content: {
        role: 'model',
        parts: [
          {
            text: JSON.stringify({
              rates: rateStrings,
              alertCount: alerts.length,
              alerts: alerts.slice(0, 5),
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

export const fxMonitorAgent = new FxMonitorAdkAgent();
