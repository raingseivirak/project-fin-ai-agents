// ─────────────────────────────────────────────────────────────────────────────
// ExecutionAgent (ADK) — places orders, handles stops, manages pending actions
//
// Math-only agent: handles stop hits immediately, queues entries via PendingAction.
//
// Safety fixes:
//   Gap#10 — cancels ALL pending orders for a symbol before placing stop sell
//   Gap#9  — always uses MARKET for stop exits, records gap-through + slippage
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { randomUUID } from 'node:crypto';
import { db } from '@finai/database';
import type { Prisma } from '@finai/database';
import { AUTO_EXECUTE_WINDOWS } from '@finai/shared-types';
import { createBrokerAdapter } from '@finai/broker';
import type { IBrokerAdapter, OrderRequest } from '@finai/broker';
import { OrderStateManager } from '../../../services/order-state-manager.js';
import { SymbolLockManager } from '../../../services/symbol-lock-manager.js';
import { BadDayProtocolService } from '../../../services/bad-day-protocol-service.js';
import { EventBus } from '../../../shared/event-bus.js';

/** Cached metadata from STOP_HIT / TRAILING_STOP_HIT events */
interface StopHitMeta {
  symbol: string;
  stopPrice: number;
  currentPrice: number;
  gapBelow: number;
  tradeId?: string;
  goalId?: string;
  receivedAt: number;
}

/** TTL for cached stop-hit metadata (60 seconds) */
const STOP_HIT_CACHE_TTL = 60_000;

export class ExecutionAdkAgent extends BaseAgent {
  private broker: IBrokerAdapter;
  private osm: OrderStateManager;
  private slm: SymbolLockManager;
  private bdp: BadDayProtocolService;

  /** Cache of STOP_HIT event payloads keyed by uppercase symbol */
  private stopHitCache: Map<string, StopHitMeta> = new Map();
  private unsubscribers: Array<() => void> = [];

  constructor() {
    super({
      name: 'execution',
      description: 'Places orders, handles stops, manages pending actions',
    });
    this.broker = createBrokerAdapter();
    this.osm = OrderStateManager.getInstance();
    this.slm = SymbolLockManager.getInstance();
    this.bdp = BadDayProtocolService.getInstance();

    // Subscribe to STOP_HIT events to cache gap-through metadata
    const bus = EventBus.getInstance();
    this.unsubscribers.push(
      bus.on('STOP_HIT', (event) => {
        const p = event.payload as any;
        if (p?.symbol) {
          this.stopHitCache.set(p.symbol.toUpperCase(), {
            symbol: p.symbol,
            stopPrice: p.stopPrice,
            currentPrice: p.currentPrice,
            gapBelow: p.gapBelow ?? 0,
            tradeId: p.tradeId,
            goalId: p.goalId,
            receivedAt: Date.now(),
          });
        }
      }),
      bus.on('TRAILING_STOP_HIT', (event) => {
        const p = event.payload as any;
        if (p?.symbol) {
          this.stopHitCache.set(p.symbol.toUpperCase(), {
            symbol: p.symbol,
            stopPrice: p.stopPrice,
            currentPrice: p.currentPrice,
            gapBelow: p.gapBelow ?? 0,
            tradeId: p.tradeId,
            goalId: p.goalId,
            receivedAt: Date.now(),
          });
        }
      }),
    );
  }

  /** Retrieve and remove cached stop-hit metadata for a symbol (if not expired) */
  private getStopHitMeta(symbol: string): StopHitMeta | undefined {
    const key = symbol.toUpperCase();
    const meta = this.stopHitCache.get(key);
    if (!meta) return undefined;
    if (Date.now() - meta.receivedAt > STOP_HIT_CACHE_TTL) {
      this.stopHitCache.delete(key);
      return undefined;
    }
    this.stopHitCache.delete(key);
    return meta;
  }

  protected async *runAsyncImpl(
    _context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    const results: string[] = [];

    // ── 1. Process auto-executing pending actions ──
    const readyActions = await db.pendingAction.findMany({
      where: {
        status: { in: ['PENDING_USER', 'AUTO_APPROVED'] },
        autoExecuteAt: { lte: new Date() },
      },
      take: 10,
    });

    for (const action of readyActions) {
      try {
        const payload = action.payload as any;
        if (!payload?.symbol || !payload?.side) {
          await db.pendingAction.update({
            where: { id: action.id },
            data: { status: 'CANCELLED', resolvedAt: new Date() },
          });
          continue;
        }

        // Check BDP for new entries
        if (action.actionType === 'NEW_ENTRY' && this.bdp.isActive) {
          results.push(
            `${payload.symbol}: Skipped — BadDayProtocol active`,
          );
          continue;
        }

        // Check symbol lock for entries
        if (
          action.actionType === 'NEW_ENTRY' &&
          !this.slm.tryLock(payload.symbol, action.goalId ?? 'unknown')
        ) {
          results.push(
            `${payload.symbol}: Skipped — symbol locked`,
          );
          continue;
        }

        const order: OrderRequest = {
          symbol: payload.symbol,
          side: payload.side,
          type: payload.orderType ?? 'MARKET',
          quantity: payload.quantity,
          limitPrice: payload.limitPrice,
          goalId: action.goalId ?? undefined,
        };

        const result = await this.broker.placeOrder(order);
        this.osm.register(result);

        await db.pendingAction.update({
          where: { id: action.id },
          data: { status: 'EXECUTED', resolvedAt: new Date() },
        });

        // ── Gap#12: Store exit plan when opening a new trade ──
        if (action.actionType === 'NEW_ENTRY' && result.fillPrice != null) {
          const exitPlan = payload.exitPlan ?? {
            t1Fraction: 0.33,
            t2Fraction: 0.33,
            runnerFraction: 0.34,
            trailingStopPct: 2.0,
          };

          // Find the trade for this symbol/goal and update with exit plan
          const trade = await db.trade.findFirst({
            where: {
              symbol: payload.symbol,
              status: 'OPEN',
              goalId: action.goalId ?? undefined,
            },
            orderBy: { createdAt: 'desc' },
          });

          if (trade) {
            await db.trade.update({
              where: { id: trade.id },
              data: { exitPlan: exitPlan as object },
            });
          }
        }

        await EventBus.getInstance().emit('ORDER_PLACED', result, {
          emitter: 'execution',
          goalId: action.goalId ?? undefined,
        });

        results.push(
          `${payload.symbol}: Executed ${order.side} x${order.quantity}`,
        );
      } catch (err) {
        results.push(
          `Action ${action.id}: FAILED — ${String(err)}`,
        );
      }
    }

    // ── 2. Check for pending stop hits (from price watcher events) ──
    const recentStopAlerts = await db.alertRecord.findMany({
      where: {
        source: 'price-watcher',
        severity: 'CRITICAL',
        createdAt: { gte: new Date(Date.now() - 60_000) },
      },
      take: 5,
    });

    for (const alert of recentStopAlerts) {
      if (alert.symbol) {
        // ── Gap#10: Cancel ALL pending orders before stop sell to prevent oversell ──
        const cancelledIds = this.osm.cancelAll(alert.symbol);
        if (cancelledIds.length > 0) {
          results.push(
            `${alert.symbol}: Cancelled ${cancelledIds.length} pending order(s) before stop sell`,
          );
          await Promise.all(
            cancelledIds.map((id) => this.broker.cancelOrder(id).catch(() => {})),
          );
        }
        // Also call broker bulk cancel as a safety net (catches orders OSM missed)
        await this.broker.cancelAllOrders(alert.symbol).catch(() => {});

        // ── Gap#9: Always use MARKET order for stop exits — never LIMIT at stop price ──
        const positions = await this.broker.getPositions();
        const pos = positions.find(
          (p) => p.symbol.toUpperCase() === alert.symbol!.toUpperCase(),
        );
        if (pos && pos.quantity > 0) {
          // Retrieve gap-through metadata cached from the STOP_HIT event
          const stopMeta = this.getStopHitMeta(alert.symbol);

          try {
            const sellResult = await this.broker.placeOrder({
              symbol: alert.symbol,
              side: 'SELL',
              type: 'MARKET', // ALWAYS market — never limit at stop price
              quantity: pos.quantity,
              goalId: alert.goalId ?? undefined,
            });
            this.osm.register(sellResult);

            // ── Gap#9: Record stop-exit slippage (stopPrice vs fillPrice) ──
            const fillPrice = sellResult.fillPrice;
            const stopPrice = stopMeta?.stopPrice;
            const gapBelow = stopMeta?.gapBelow ?? 0;

            if (fillPrice != null && stopPrice != null) {
              const slippage = stopPrice - fillPrice;
              const slippagePct = (slippage / stopPrice) * 100;

              await EventBus.getInstance().emit(
                'ORDER_FILLED',
                {
                  ...sellResult,
                  stopExitMeta: {
                    stopPrice,
                    fillPrice,
                    gapBelow,
                    slippage,
                    slippagePct,
                  },
                },
                { emitter: 'execution', goalId: alert.goalId ?? undefined },
              );

              results.push(
                `${alert.symbol}: Emergency stop sell x${pos.quantity} @ ${fillPrice.toFixed(2)} ` +
                `(stop: ${stopPrice.toFixed(2)}, gap: ${gapBelow.toFixed(2)}, slippage: ${slippage.toFixed(2)})`,
              );
            } else {
              await EventBus.getInstance().emit(
                'ORDER_FILLED',
                sellResult,
                { emitter: 'execution', goalId: alert.goalId ?? undefined },
              );

              results.push(
                `${alert.symbol}: Emergency stop sell executed x${pos.quantity}`,
              );
            }
          } catch (err) {
            results.push(`${alert.symbol}: Stop sell FAILED — ${String(err)}`);
          }
        }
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
                ? `Execution results:\n${results.join('\n')}`
                : 'No pending actions to execute',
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

export const executionAgent = new ExecutionAdkAgent();
