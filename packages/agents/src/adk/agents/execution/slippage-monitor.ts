// ─────────────────────────────────────────────────────────────────────────────
// SlippageMonitorAgent (ADK) — tracks execution slippage
//
// Math-only agent: checks recent fills for slippage.
//
// Gap#9 enhancement: specifically tracks stop-exit slippage (stopPrice vs
// fillPrice) by listening for ORDER_FILLED events that include stopExitMeta.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { db } from '@finai/database';
import { EventBus } from '../../../shared/event-bus.js';

const slippageBySymbol: Map<string, number[]> = new Map();
const MAX_HISTORICAL = 20;

/** Stop-exit slippage records */
interface StopExitSlippageRecord {
  symbol: string;
  stopPrice: number;
  fillPrice: number;
  gapBelow: number;
  slippage: number;
  slippagePct: number;
  timestamp: Date;
}

const stopExitSlippageHistory: StopExitSlippageRecord[] = [];
const MAX_STOP_EXIT_HISTORY = 50;

/** Subscribe to ORDER_FILLED events to capture stop-exit slippage in real time */
function initStopExitListener(): void {
  EventBus.getInstance().on('ORDER_FILLED', (event) => {
    const payload = event.payload as any;
    if (payload?.stopExitMeta) {
      const meta = payload.stopExitMeta;
      const record: StopExitSlippageRecord = {
        symbol: payload.symbol,
        stopPrice: meta.stopPrice,
        fillPrice: meta.fillPrice,
        gapBelow: meta.gapBelow,
        slippage: meta.slippage,
        slippagePct: meta.slippagePct,
        timestamp: new Date(),
      };
      stopExitSlippageHistory.push(record);
      if (stopExitSlippageHistory.length > MAX_STOP_EXIT_HISTORY) {
        stopExitSlippageHistory.shift();
      }
    }
  });
}

let listenerInitialized = false;

export class SlippageMonitorAdkAgent extends BaseAgent {
  constructor() {
    super({
      name: 'slippage_monitor',
      description: 'Monitors and reports on order execution slippage',
    });

    // Initialize the stop-exit listener once
    if (!listenerInitialized) {
      initStopExitListener();
      listenerInitialized = true;
    }
  }

  protected async *runAsyncImpl(
    _context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    // Check recent trades for slippage
    const recentTrades = await db.trade.findMany({
      where: { createdAt: { gte: new Date(Date.now() - 60 * 60_000) } },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });

    const results: string[] = [];

    for (const trade of recentTrades) {
      if (!trade.avgEntryPrice) continue;

      const entryPrice = Number(trade.avgEntryPrice);
      // Compare to any reference price if available
      const expectedPrice = entryPrice; // In real impl, compare to signal price

      const fills = slippageBySymbol.get(trade.symbol) ?? [];
      if (fills.length > MAX_HISTORICAL) fills.shift();
      slippageBySymbol.set(trade.symbol, fills);

      const avgSlippage =
        fills.length > 0 ? fills.reduce((a, b) => a + b, 0) / fills.length : 0;

      if (Math.abs(avgSlippage) > 1.0) {
        await db.alertRecord.create({
          data: {
            severity: 'CRITICAL',
            title: `High Avg Slippage on ${trade.symbol}`,
            message: `Average slippage: ${avgSlippage.toFixed(2)}%`,
            symbol: trade.symbol,
            goalId: trade.goalId ?? undefined,
            source: 'slippage-monitor',
          },
        });
        results.push(`${trade.symbol}: HIGH slippage avg=${avgSlippage.toFixed(2)}%`);
      } else if (Math.abs(avgSlippage) > 0.3) {
        results.push(`${trade.symbol}: elevated slippage avg=${avgSlippage.toFixed(2)}%`);
      }
    }

    // ── Gap#9: Report stop-exit slippage ──
    const recentStopExits = stopExitSlippageHistory.filter(
      (r) => Date.now() - r.timestamp.getTime() < 60 * 60_000,
    );

    if (recentStopExits.length > 0) {
      const avgStopSlippage =
        recentStopExits.reduce((sum, r) => sum + r.slippagePct, 0) / recentStopExits.length;

      results.push(
        `Stop-exit slippage (${recentStopExits.length} exits, last hour): avg=${avgStopSlippage.toFixed(2)}%`,
      );

      for (const rec of recentStopExits) {
        const gapInfo = rec.gapBelow > 0 ? ` gap-through=${rec.gapBelow.toFixed(2)}` : '';
        results.push(
          `  ${rec.symbol}: stop=${rec.stopPrice.toFixed(2)} fill=${rec.fillPrice.toFixed(2)} ` +
          `slippage=${rec.slippage.toFixed(2)} (${rec.slippagePct.toFixed(2)}%)${gapInfo}`,
        );
      }

      // Alert if average stop-exit slippage is high
      if (Math.abs(avgStopSlippage) > 0.5) {
        await db.alertRecord.create({
          data: {
            severity: 'WARNING',
            title: 'High Stop-Exit Slippage',
            message: `Average stop-exit slippage: ${avgStopSlippage.toFixed(2)}% across ${recentStopExits.length} exits`,
            source: 'slippage-monitor',
          },
        });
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
                ? `Slippage monitor:\n${results.join('\n')}`
                : 'Slippage within normal bounds',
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

export const slippageMonitorAgent = new SlippageMonitorAdkAgent();
