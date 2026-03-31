// ─────────────────────────────────────────────────────────────────────────────
// OrderStateManager — tracks all pending/open orders per symbol
//
// Prevents duplicate orders and ensures ExecutionAgent can cancel all pending
// orders before placing a defensive market sell on stop hit.
// ─────────────────────────────────────────────────────────────────────────────

import type { OrderResult } from '@finai/broker';

export class OrderStateManager {
  private static instance: OrderStateManager | null = null;

  /** symbol → orderId[] */
  private pending: Map<string, Set<string>> = new Map();
  /** orderId → OrderResult */
  private orders:  Map<string, OrderResult>  = new Map();

  private constructor() {}

  static getInstance(): OrderStateManager {
    if (!OrderStateManager.instance) OrderStateManager.instance = new OrderStateManager();
    return OrderStateManager.instance;
  }

  register(order: OrderResult): void {
    this.orders.set(order.orderId, order);
    if (order.status === 'PENDING') {
      const set = this.pending.get(order.symbol) ?? new Set();
      set.add(order.orderId);
      this.pending.set(order.symbol, set);
    }
  }

  markFilled(orderId: string, fillPrice: number): void {
    const order = this.orders.get(orderId);
    if (!order) return;
    order.status    = 'FILLED';
    order.fillPrice = fillPrice;
    this.pending.get(order.symbol)?.delete(orderId);
  }

  markCancelled(orderId: string): void {
    const order = this.orders.get(orderId);
    if (!order) return;
    order.status = 'CANCELLED';
    this.pending.get(order.symbol)?.delete(orderId);
  }

  getPendingOrderIds(symbol: string): string[] {
    return Array.from(this.pending.get(symbol) ?? []);
  }

  hasPending(symbol: string): boolean {
    return (this.pending.get(symbol)?.size ?? 0) > 0;
  }

  getOrder(orderId: string): OrderResult | undefined {
    return this.orders.get(orderId);
  }

  /** Cancel all pending orders for a symbol — called before a market stop sell */
  cancelAll(symbol: string): string[] {
    const ids = this.getPendingOrderIds(symbol);
    for (const id of ids) this.markCancelled(id);
    return ids;
  }
}
