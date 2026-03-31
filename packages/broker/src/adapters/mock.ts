// ─────────────────────────────────────────────────────────────────────────────
// MockBrokerAdapter — in-memory simulation for paper trading / tests
// ─────────────────────────────────────────────────────────────────────────────

import { randomUUID } from 'crypto';
import type {
  IBrokerAdapter,
  OrderRequest,
  OrderResult,
  Position,
  PortfolioSnapshot,
  Quote,
  OrderBook,
} from '../types.js';
import type { Currency } from '@finai/shared-types';

interface MockPosition {
  symbol:        string;
  quantity:      number;
  avgEntryPrice: number;
  currentPrice:  number;
  currency:      Currency;
  goalId?:       string;
}

export class MockBrokerAdapter implements IBrokerAdapter {
  readonly name = 'mock';

  private cashBalance:  number;
  private currency:     Currency;
  private positions:    Map<string, MockPosition> = new Map();
  private orders:       Map<string, OrderResult>  = new Map();
  /** Price overrides — set via setPrice() for testing */
  private prices:       Map<string, number>       = new Map();

  constructor(initialCash?: number, currency: Currency = 'USD') {
    this.cashBalance = initialCash ?? Number(process.env['SIM_INITIAL_CASH'] ?? 100_000);
    this.currency    = currency;
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  /** Seed a price for a symbol (useful for tests) */
  setPrice(symbol: string, price: number): void {
    this.prices.set(symbol.toUpperCase(), price);
    // Also update position current price
    const pos = this.positions.get(symbol.toUpperCase());
    if (pos) pos.currentPrice = price;
  }

  private getPrice(symbol: string): number {
    return this.prices.get(symbol.toUpperCase()) ?? 100; // default mock price
  }

  // ── IBrokerAdapter ─────────────────────────────────────────────────────────

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    const sym       = order.symbol.toUpperCase();
    const price     = order.type === 'LIMIT' ? (order.limitPrice ?? this.getPrice(sym)) : this.getPrice(sym);
    const orderId   = randomUUID();
    const cost      = price * order.quantity;

    if (order.side === 'BUY') {
      if (cost > this.cashBalance) {
        const result: OrderResult = {
          orderId,
          symbol:    sym,
          side:      order.side,
          type:      order.type,
          quantity:  order.quantity,
          status:    'REJECTED',
          currency:  this.currency,
          error:     `Insufficient cash: need ${cost.toFixed(2)}, have ${this.cashBalance.toFixed(2)}`,
          clientRef: order.clientRef,
          goalId:    order.goalId,
        };
        this.orders.set(orderId, result);
        return result;
      }

      this.cashBalance -= cost;

      const existing = this.positions.get(sym);
      if (existing) {
        const totalQty   = existing.quantity + order.quantity;
        const totalCost  = existing.avgEntryPrice * existing.quantity + price * order.quantity;
        existing.quantity      = totalQty;
        existing.avgEntryPrice = totalCost / totalQty;
      } else {
        this.positions.set(sym, {
          symbol:        sym,
          quantity:      order.quantity,
          avgEntryPrice: price,
          currentPrice:  price,
          currency:      this.currency,
          goalId:        order.goalId,
        });
      }
    } else {
      // SELL
      const pos = this.positions.get(sym);
      const available = pos?.quantity ?? 0;
      if (!pos || order.quantity > available) {
        const result: OrderResult = {
          orderId,
          symbol:   sym,
          side:     order.side,
          type:     order.type,
          quantity: order.quantity,
          status:   'REJECTED',
          currency: this.currency,
          error:    `Insufficient position: need ${order.quantity}, have ${available}`,
          clientRef: order.clientRef,
          goalId:    order.goalId,
        };
        this.orders.set(orderId, result);
        return result;
      }

      this.cashBalance += price * order.quantity;
      pos.quantity -= order.quantity;
      if (pos.quantity <= 0) this.positions.delete(sym);
    }

    const result: OrderResult = {
      orderId,
      symbol:    sym,
      side:      order.side,
      type:      order.type,
      quantity:  order.quantity,
      filledQty: order.quantity,
      fillPrice: price,
      status:    'FILLED',
      currency:  this.currency,
      filledAt:  new Date(),
      clientRef: order.clientRef,
      goalId:    order.goalId,
    };

    this.orders.set(orderId, result);
    return result;
  }

  async cancelOrder(orderId: string): Promise<boolean> {
    const order = this.orders.get(orderId);
    if (!order || order.status === 'FILLED') return false;
    order.status = 'CANCELLED';
    return true;
  }

  async cancelAllOrders(symbol: string, _goalId?: string): Promise<void> {
    const sym = symbol.toUpperCase();
    for (const [, order] of this.orders) {
      if (order.symbol === sym && order.status === 'PENDING') {
        order.status = 'CANCELLED';
      }
    }
  }

  async getPositions(): Promise<Position[]> {
    return Array.from(this.positions.values()).map(p => ({
      symbol:        p.symbol,
      quantity:      p.quantity,
      avgEntryPrice: p.avgEntryPrice,
      currentPrice:  p.currentPrice,
      marketValue:   p.quantity * p.currentPrice,
      unrealisedPnl: (p.currentPrice - p.avgEntryPrice) * p.quantity,
      unrealisedPct: ((p.currentPrice - p.avgEntryPrice) / p.avgEntryPrice) * 100,
      currency:      p.currency,
      goalId:        p.goalId,
    }));
  }

  async getCashBalance(): Promise<number> {
    return this.cashBalance;
  }

  async getOrderStatus(orderId: string): Promise<OrderResult> {
    const order = this.orders.get(orderId);
    if (!order) throw new Error(`[mock] Order not found: ${orderId}`);
    return order;
  }

  async getOpenOrders(): Promise<OrderResult[]> {
    return Array.from(this.orders.values()).filter(o => o.status === 'PENDING');
  }

  async getQuote(symbol: string): Promise<Quote> {
    const price = this.getPrice(symbol);
    return {
      symbol,
      bid:       price * 0.9995,
      ask:       price * 1.0005,
      last:      price,
      volume:    100_000,
      timestamp: new Date(),
    };
  }

  async getOrderBook(symbol: string): Promise<OrderBook> {
    const mid = this.getPrice(symbol);
    return {
      symbol,
      bids: Array.from({ length: 5 }, (_, i) => ({ price: mid * (1 - 0.001 * (i + 1)), quantity: 500 })),
      asks: Array.from({ length: 5 }, (_, i) => ({ price: mid * (1 + 0.001 * (i + 1)), quantity: 500 })),
      timestamp: new Date(),
    };
  }

  async getPortfolioSnapshot(): Promise<PortfolioSnapshot> {
    const positions = await this.getPositions();
    const investedValue = positions.reduce((sum, p) => sum + p.marketValue, 0);
    const totalValue    = this.cashBalance + investedValue;
    return {
      timestamp:     new Date(),
      totalValue,
      cashBalance:   this.cashBalance,
      investedValue,
      dailyPnl:      0,
      dailyPnlPct:   0,
      totalPnl:      0,
      currency:      this.currency,
      positions,
      drawdownPct:   0,
      peakValue:     totalValue,
    };
  }
}
