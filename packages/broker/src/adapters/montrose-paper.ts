// ─────────────────────────────────────────────────────────────────────────────
// MontrosePaperAdapter — real Montrose market data + local paper trading
//
// Reads: quotes, order book, instrument search → Montrose API (real data)
// Writes: orders, positions, cash → local in-memory simulation
//
// This gives agents accurate market data while never placing real orders.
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
import { MarketDataRouter } from '@finai/market-data';

interface PaperPosition {
  symbol:        string;
  quantity:      number;
  avgEntryPrice: number;
  currentPrice:  number;
  currency:      Currency;
  goalId?:       string;
}

export class MontrosePaperAdapter implements IBrokerAdapter {
  readonly name = 'montrose-paper';

  private cashBalance: number;
  private currency:    Currency;
  private positions:   Map<string, PaperPosition> = new Map();
  private orders:      Map<string, OrderResult>   = new Map();
  private marketData:  MarketDataRouter;

  constructor(initialCash?: number, currency: Currency = 'SEK') {
    this.cashBalance = initialCash ?? Number(process.env['SIM_INITIAL_CASH'] ?? 100_000);
    this.currency    = currency;
    this.marketData  = MarketDataRouter.getInstance();
  }

  // ── Real market data from Montrose ──────────────────────────────────────────

  async getQuote(symbol: string): Promise<Quote> {
    const quotes = await this.marketData.getQuotes([symbol]);
    const q = quotes.get(symbol);
    if (q) {
      this.updatePositionPrice(symbol, q.last);
      return q;
    }
    throw new Error(`[montrose-paper] No quote available for ${symbol}`);
  }

  async getOrderBook(symbol: string): Promise<OrderBook> {
    return this.marketData.getOrderBook(symbol);
  }

  // ── Paper trading (local simulation) ────────────────────────────────────────

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    const sym     = order.symbol.toUpperCase();
    const orderId = randomUUID();

    // Fetch real price from Montrose for accurate fills
    let fillPrice: number;
    try {
      const quote = await this.getQuote(sym);
      fillPrice = order.side === 'BUY' ? quote.ask : quote.bid;
      if (!fillPrice || fillPrice <= 0) fillPrice = quote.last;
    } catch {
      if (order.type === 'LIMIT' && order.limitPrice) {
        fillPrice = order.limitPrice;
      } else {
        return this.reject(orderId, order, 'Cannot fetch real-time price for paper fill');
      }
    }

    if (order.type === 'LIMIT' && order.limitPrice) {
      if (order.side === 'BUY' && fillPrice > order.limitPrice) {
        return this.pending(orderId, order);
      }
      if (order.side === 'SELL' && fillPrice < order.limitPrice) {
        return this.pending(orderId, order);
      }
      fillPrice = order.limitPrice;
    }

    const cost = fillPrice * order.quantity;

    if (order.side === 'BUY') {
      if (cost > this.cashBalance) {
        return this.reject(orderId, order,
          `Insufficient cash: need ${cost.toFixed(2)} ${this.currency}, have ${this.cashBalance.toFixed(2)}`,
        );
      }

      this.cashBalance -= cost;

      const existing = this.positions.get(sym);
      if (existing) {
        const totalQty  = existing.quantity + order.quantity;
        const totalCost = existing.avgEntryPrice * existing.quantity + fillPrice * order.quantity;
        existing.quantity      = totalQty;
        existing.avgEntryPrice = totalCost / totalQty;
        existing.currentPrice  = fillPrice;
      } else {
        this.positions.set(sym, {
          symbol:        sym,
          quantity:      order.quantity,
          avgEntryPrice: fillPrice,
          currentPrice:  fillPrice,
          currency:      this.currency,
          goalId:        order.goalId,
        });
      }
    } else {
      const pos = this.positions.get(sym);
      if (!pos || order.quantity > pos.quantity) {
        return this.reject(orderId, order,
          `Insufficient position: need ${order.quantity}, have ${pos?.quantity ?? 0}`,
        );
      }

      this.cashBalance += fillPrice * order.quantity;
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
      fillPrice,
      status:    'FILLED',
      currency:  this.currency,
      filledAt:  new Date(),
      clientRef: order.clientRef,
      goalId:    order.goalId,
    };
    this.orders.set(orderId, result);

    console.log(
      `[montrose-paper] ${order.side} ${order.quantity} ${sym} @ ${fillPrice.toFixed(2)} ${this.currency} (paper)`,
    );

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
    // Refresh prices from Montrose for accurate P&L
    await this.refreshPositionPrices();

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
    if (!order) throw new Error(`[montrose-paper] Order not found: ${orderId}`);
    return order;
  }

  async getOpenOrders(): Promise<OrderResult[]> {
    return Array.from(this.orders.values()).filter(o => o.status === 'PENDING');
  }

  async getPortfolioSnapshot(): Promise<PortfolioSnapshot> {
    const positions     = await this.getPositions();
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

  // ── Internals ───────────────────────────────────────────────────────────────

  private updatePositionPrice(symbol: string, price: number): void {
    const pos = this.positions.get(symbol.toUpperCase());
    if (pos) pos.currentPrice = price;
  }

  private async refreshPositionPrices(): Promise<void> {
    const symbols = Array.from(this.positions.keys());
    if (symbols.length === 0) return;

    try {
      const quotes = await this.marketData.getQuotes(symbols);
      for (const [sym, quote] of quotes) {
        this.updatePositionPrice(sym, quote.last);
      }
    } catch {
      // Keep stale prices rather than failing
    }
  }

  private reject(orderId: string, order: OrderRequest, error: string): OrderResult {
    const result: OrderResult = {
      orderId,
      symbol:   order.symbol.toUpperCase(),
      side:     order.side,
      type:     order.type,
      quantity: order.quantity,
      status:   'REJECTED',
      currency: this.currency,
      error,
      clientRef: order.clientRef,
      goalId:    order.goalId,
    };
    this.orders.set(orderId, result);
    return result;
  }

  private pending(orderId: string, order: OrderRequest): OrderResult {
    const result: OrderResult = {
      orderId,
      symbol:   order.symbol.toUpperCase(),
      side:     order.side,
      type:     order.type,
      quantity: order.quantity,
      status:   'PENDING',
      currency: this.currency,
      clientRef: order.clientRef,
      goalId:    order.goalId,
    };
    this.orders.set(orderId, result);
    return result;
  }
}
