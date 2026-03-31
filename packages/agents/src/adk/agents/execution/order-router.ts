// ─────────────────────────────────────────────────────────────────────────────
// OrderRouterAgent (ADK) — routes orders to optimal broker
//
// Math-only agent: determines broker based on exchange/symbol.
//
// Gap#4 enhancement: uses BrokerRouterService for health-checked routing
// with automatic fallback when a broker is unhealthy.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { db } from '@finai/database';
import { BrokerRouterService } from '../../../services/broker-router-service.js';

function guessExchange(symbol: string): string {
  const sym = symbol.toUpperCase();
  if (['AAPL', 'MSFT', 'GOOGL', 'AMZN', 'NVDA', 'META', 'TSLA', 'NFLX'].includes(sym)) {
    return 'XNAS';
  }
  if (sym.includes('-') || sym.includes('_')) return 'XSTO';
  return sym.length <= 4 ? 'XNAS' : 'XSTO';
}

export class OrderRouterAdkAgent extends BaseAgent {
  private brokerRouter: BrokerRouterService;

  constructor() {
    super({
      name: 'order_router',
      description: 'Routes orders to the optimal broker based on exchange',
    });
    this.brokerRouter = BrokerRouterService.getInstance();
  }

  protected async *runAsyncImpl(
    _context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    // Run a health check on all configured brokers
    const healthStatus = await this.brokerRouter.healthCheck();

    const healthLines = Object.entries(healthStatus).map(
      ([broker, healthy]) => `  ${broker}: ${healthy ? 'OK' : 'UNHEALTHY'}`,
    );

    // Check recent orders that need routing info
    const recentActions = await db.pendingAction.findMany({
      where: {
        status: 'EXECUTED',
        resolvedAt: { gte: new Date(Date.now() - 5 * 60_000) },
      },
      take: 10,
    });

    const routings: string[] = [];

    for (const action of recentActions) {
      const payload = action.payload as any;
      const symbol = payload?.symbol ?? action.symbol;
      if (!symbol) continue;

      const exchange = guessExchange(symbol);
      const preferredBroker = this.brokerRouter.getPreferredBrokerName(exchange);

      routings.push(`${symbol} → ${preferredBroker} (${exchange})`);
    }

    const parts: string[] = [];
    if (healthLines.length > 0) {
      parts.push(`Broker health:\n${healthLines.join('\n')}`);
    }
    if (routings.length > 0) {
      parts.push(`Order routing:\n${routings.join('\n')}`);
    }

    yield createEvent({
      author: this.name,
      content: {
        role: 'model',
        parts: [
          {
            text: parts.length > 0
              ? parts.join('\n\n')
              : 'No recent orders to route — all brokers nominal',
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

export const orderRouterAgent = new OrderRouterAdkAgent();
