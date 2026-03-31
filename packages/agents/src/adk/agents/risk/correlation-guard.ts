// ─────────────────────────────────────────────────────────────────────────────
// CorrelationGuardAgent (ADK) — prevents over-concentration in correlated assets
//
// Math-only agent: checks sector correlations for open positions.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { db } from '@finai/database';
import { EventBus } from '../../../shared/event-bus.js';

const TECH_STOCKS = new Set([
  'AAPL', 'MSFT', 'GOOGL', 'GOOG', 'META', 'NVDA', 'TSLA', 'AMD', 'INTC', 'NFLX',
]);
const BANK_STOCKS = new Set([
  'JPM', 'BAC', 'WFC', 'GS', 'MS', 'BLK', 'SCHW', 'COIN',
]);
const ENERGY_STOCKS = new Set([
  'XOM', 'CVX', 'COP', 'SLB', 'EOG', 'MPC', 'PSX',
]);

function areCorrelated(s1: string, s2: string): boolean {
  const a = s1.toUpperCase();
  const b = s2.toUpperCase();
  if (a === b) return true;
  if (TECH_STOCKS.has(a) && TECH_STOCKS.has(b)) return true;
  if (BANK_STOCKS.has(a) && BANK_STOCKS.has(b)) return true;
  if (ENERGY_STOCKS.has(a) && ENERGY_STOCKS.has(b)) return true;
  return false;
}

export class CorrelationGuardAdkAgent extends BaseAgent {
  constructor() {
    super({
      name: 'correlation_guard',
      description: 'Prevents over-concentration in correlated assets',
    });
  }

  protected async *runAsyncImpl(
    _context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    const openTrades = await db.trade.findMany({ where: { status: 'OPEN' } });

    // Check for recently approved signals (pending execution)
    const recentApprovals = await db.pendingAction.findMany({
      where: {
        actionType: 'NEW_ENTRY',
        status: { in: ['PENDING_USER', 'AUTO_APPROVED'] },
        createdAt: { gte: new Date(Date.now() - 10 * 60_000) },
      },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });

    const results: string[] = [];

    for (const action of recentApprovals) {
      const symbol = (action.symbol ?? '').toUpperCase();
      if (!symbol) continue;

      const correlatedSymbols = openTrades
        .map((t) => t.symbol.toUpperCase())
        .filter((s) => areCorrelated(symbol, s));

      if (correlatedSymbols.length >= 2) {
        await EventBus.getInstance().emit(
          'RISK_REJECTED',
          {
            symbol,
            reason: `Too many correlated positions (${correlatedSymbols.length} open)`,
            correlatedSymbols,
            alertType: 'CORRELATION_ALERT',
          },
          { emitter: 'correlation-guard', goalId: action.goalId ?? undefined },
        );
        results.push(
          `${symbol}: REJECTED — ${correlatedSymbols.length} correlated positions open (${correlatedSymbols.join(', ')})`,
        );
      } else {
        results.push(
          `${symbol}: OK — ${correlatedSymbols.length} correlated positions`,
        );
      }
    }

    yield createEvent({
      author: this.name,
      content: {
        role: 'model',
        parts: [
          {
            text:
              results.length > 0
                ? `Correlation check results:\n${results.join('\n')}`
                : 'No pending entries to check for correlation',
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

export const correlationGuardAgent = new CorrelationGuardAdkAgent();
