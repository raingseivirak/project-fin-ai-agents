// ─────────────────────────────────────────────────────────────────────────────
// NordnetBrokerAdapter — Nordnet nExt REST API
//
// Auth: nbx_session cookie (copy from browser after login, no MFA flow needed)
// Base: https://www.nordnet.se/api/2
//
// Key endpoints used:
//   GET  /accounts                     → list account IDs
//   GET  /accounts/{id}/positions      → open positions
//   GET  /accounts/{id}/ledgers        → cash balances
//   GET  /accounts/{id}/orders         → open orders
//   POST /accounts/{id}/orders         → place order
//   PUT  /accounts/{id}/orders/{oid}   → modify order
//   DELETE /accounts/{id}/orders/{oid} → cancel order
//   GET  /instruments                  → instrument search (identifier → id)
//   GET  /instruments/{id}/quotes      → real-time quote
// ─────────────────────────────────────────────────────────────────────────────

import type {
  IBrokerAdapter,
  OrderRequest,
  OrderResult,
  Position,
  PortfolioSnapshot,
  Quote,
} from '../types.js';
import type { Currency } from '@finai/shared-types';

interface NordnetConfig {
  /** Full session cookie string, e.g. "nbx_session=abc123" */
  sessionCookie: string;
  baseUrl?:      string;
  /** Nordnet account ID — auto-detected if omitted */
  accountId?:    string;
}

export class NordnetBrokerAdapter implements IBrokerAdapter {
  readonly name = 'nordnet';

  private config:    NordnetConfig;
  private baseUrl:   string;
  private accountId: string | null = null;
  /** instrument identifier → Nordnet instrument_id cache */
  private instrumentCache: Map<string, number> = new Map();

  constructor(config: NordnetConfig) {
    this.config  = config;
    this.baseUrl = config.baseUrl ?? 'https://www.nordnet.se/api/2';
    if (config.accountId) this.accountId = config.accountId;
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private headers(): Record<string, string> {
    return {
      'Accept':       'application/json',
      'Content-Type': 'application/json',
      'Cookie':       this.config.sessionCookie,
      'client-id':    'NEXT',
    };
  }

  private async fetch<T>(path: string, init?: RequestInit): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const res = await fetch(url, { ...init, headers: { ...this.headers(), ...(init?.headers as object ?? {}) } });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`[nordnet] HTTP ${res.status} ${res.statusText} — ${path}\n${body}`);
    }
    return res.json() as Promise<T>;
  }

  private async getAccountId(): Promise<string> {
    if (this.accountId) return this.accountId;
    const accounts = await this.fetch<Array<{ id: number }>>('/accounts');
    if (!accounts[0]) throw new Error('[nordnet] No accounts found');
    this.accountId = String(accounts[0].id);
    return this.accountId;
  }

  /** Resolve identifier (ISIN / ticker) → Nordnet instrument_id */
  private async resolveInstrumentId(symbol: string): Promise<number> {
    const cached = this.instrumentCache.get(symbol);
    if (cached !== undefined) return cached;

    const results = await this.fetch<Array<{ instrument_id: number; symbol: string }>>(
      `/instruments?identifier=${encodeURIComponent(symbol)}`
    );
    if (!results[0]) throw new Error(`[nordnet] Cannot resolve instrument for "${symbol}"`);

    const id = results[0].instrument_id;
    this.instrumentCache.set(symbol, id);
    return id;
  }

  // ── IBrokerAdapter ─────────────────────────────────────────────────────────

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    const accountId    = await this.getAccountId();
    const instrumentId = await this.resolveInstrumentId(order.symbol);

    const body: Record<string, unknown> = {
      instrument_id: instrumentId,
      side:          order.side.toLowerCase(),
      volume:        order.quantity,
      order_type:    order.type.toLowerCase(),
    };
    if (order.limitPrice) body['price'] = { value: order.limitPrice, currency: order.currency ?? 'SEK' };

    const result = await this.fetch<{
      order_id: number;
      order_state: string;
      volume: number;
      price?: { value: number };
    }>(`/accounts/${accountId}/orders`, {
      method: 'POST',
      body:   JSON.stringify(body),
    });

    return {
      orderId:     String(result.order_id),
      symbol:      order.symbol,
      side:        order.side,
      type:        order.type,
      quantity:    order.quantity,
      fillPrice:   result.price?.value,
      status:      result.order_state === 'filled' ? 'FILLED' : 'PENDING',
      currency:    (order.currency ?? 'SEK') as Currency,
      clientRef:   order.clientRef,
      goalId:      order.goalId,
    };
  }

  async cancelOrder(orderId: string): Promise<boolean> {
    const accountId = await this.getAccountId();
    try {
      await this.fetch(`/accounts/${accountId}/orders/${orderId}`, { method: 'DELETE' });
      return true;
    } catch {
      return false;
    }
  }

  async cancelAllOrders(symbol: string, _goalId?: string): Promise<void> {
    const orders = await this.getOpenOrders();
    await Promise.all(
      orders
        .filter(o => o.symbol.toUpperCase() === symbol.toUpperCase())
        .map(o => this.cancelOrder(o.orderId))
    );
  }

  async getPositions(): Promise<Position[]> {
    const accountId = await this.getAccountId();
    const raw = await this.fetch<Array<{
      instrument:     { symbol: string };
      qty:            number;
      avg_price?:     { value: number; currency: string };
      market_value?:  { value: number };
      unrealized_profit_loss?: { value: number };
      unrealized_profit_loss_pct?: number;
    }>>(`/accounts/${accountId}/positions`);

    return raw.map(p => ({
      symbol:        p.instrument.symbol,
      quantity:      p.qty,
      avgEntryPrice: p.avg_price?.value ?? 0,
      currentPrice:  p.market_value ? p.market_value.value / p.qty : 0,
      marketValue:   p.market_value?.value ?? 0,
      unrealisedPnl: p.unrealized_profit_loss?.value ?? 0,
      unrealisedPct: p.unrealized_profit_loss_pct ?? 0,
      currency:      (p.avg_price?.currency ?? 'SEK') as Currency,
    }));
  }

  async getCashBalance(): Promise<number> {
    const accountId = await this.getAccountId();
    const ledgers   = await this.fetch<Array<{
      currency:     string;
      total_acc_int_credit: { value: number };
    }>>(`/accounts/${accountId}/ledgers`);

    // Return total balance for the first ledger
    return ledgers[0]?.total_acc_int_credit.value ?? 0;
  }

  async getOrderStatus(orderId: string): Promise<OrderResult> {
    const accountId = await this.getAccountId();
    const order = await this.fetch<{
      order_id:    number;
      instrument:  { symbol: string };
      side:        string;
      order_type:  string;
      volume:      number;
      traded_volume?: number;
      price?:      { value: number; currency: string };
      order_state: string;
    }>(`/accounts/${accountId}/orders/${orderId}`);

    return {
      orderId:   String(order.order_id),
      symbol:    order.instrument.symbol,
      side:      order.side.toUpperCase() as 'BUY' | 'SELL',
      type:      order.order_type.toUpperCase() as 'MARKET' | 'LIMIT',
      quantity:  order.volume,
      filledQty: order.traded_volume,
      fillPrice: order.price?.value,
      status:    order.order_state === 'filled' ? 'FILLED' :
                 order.order_state === 'deleted' ? 'CANCELLED' :
                 order.order_state === 'rejected' ? 'REJECTED' : 'PENDING',
      currency:  (order.price?.currency ?? 'SEK') as Currency,
    };
  }

  async getOpenOrders(): Promise<OrderResult[]> {
    const accountId = await this.getAccountId();
    const orders = await this.fetch<Array<{
      order_id:   number;
      instrument: { symbol: string };
      side:       string;
      order_type: string;
      volume:     number;
      price?:     { value: number; currency: string };
      order_state:string;
    }>>(`/accounts/${accountId}/orders`);

    return orders
      .filter(o => o.order_state === 'local' || o.order_state === 'remote')
      .map(o => ({
        orderId:  String(o.order_id),
        symbol:   o.instrument.symbol,
        side:     o.side.toUpperCase() as 'BUY' | 'SELL',
        type:     o.order_type.toUpperCase() as 'MARKET' | 'LIMIT',
        quantity: o.volume,
        status:   'PENDING' as const,
        currency: (o.price?.currency ?? 'SEK') as Currency,
      }));
  }

  async getQuote(symbol: string): Promise<Quote> {
    const instrumentId = await this.resolveInstrumentId(symbol);
    const raw = await this.fetch<Array<{
      bid?: { price: { value: number } };
      ask?: { price: { value: number } };
      last?: { price: { value: number } };
      trade_timestamp?: string;
    }>>(`/instruments/${instrumentId}/quotes`);

    const q = raw[0];
    if (!q) throw new Error(`[nordnet] No quote for ${symbol}`);

    const last = q.last?.price?.value ?? 0;
    return {
      symbol,
      bid:       q.bid?.price?.value  ?? last * 0.9995,
      ask:       q.ask?.price?.value  ?? last * 1.0005,
      last,
      volume:    0,
      timestamp: q.trade_timestamp ? new Date(q.trade_timestamp) : new Date(),
    };
  }

  async getPortfolioSnapshot(): Promise<PortfolioSnapshot> {
    const [positions, cash] = await Promise.all([this.getPositions(), this.getCashBalance()]);
    const investedValue = positions.reduce((s, p) => s + p.marketValue, 0);
    const totalValue    = cash + investedValue;
    return {
      timestamp:     new Date(),
      totalValue,
      cashBalance:   cash,
      investedValue,
      dailyPnl:      0,
      dailyPnlPct:   0,
      totalPnl:      0,
      currency:      'SEK',
      positions,
      drawdownPct:   0,
      peakValue:     totalValue,
    };
  }
}
