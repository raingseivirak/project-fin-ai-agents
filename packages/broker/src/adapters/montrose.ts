// ─────────────────────────────────────────────────────────────────────────────
// MontroseBrokerAdapter — Carnegie / Montrose.io
//
// Auth:     Cookie-based: montrose-at, montrose-csrf, __session
// REST:     https://app.montrose.io/api/...
// WS:       Azure SignalR at wss://signalr.montrose.io/client/?hub=marketdatahub
//           (use @microsoft/signalr npm package)
//
// Key notes:
//   - Instruments use integer orderbookId, NOT ticker symbols
//   - orderbookId cache must be populated via instrument search
//   - Custom headers: x-montrose-language: en  x-montrose-platform: web
//   - Price updates come via SignalR "QuoteUpdated" event
// ─────────────────────────────────────────────────────────────────────────────

import * as SignalR from '@microsoft/signalr';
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
import { MontroseSessionManager } from '@finai/market-data/montrose-session';

interface MontroseConfig {
  /** montrose-at cookie value */
  atCookie:      string;
  /** montrose-csrf cookie value (optional) */
  csrfCookie?:   string;
  /** __session cookie value (optional) */
  sessionCookie?: string;
  apiUrl?:        string;
  signalRUrl?:    string;
  accountId?:     string;
}

export class MontroseBrokerAdapter implements IBrokerAdapter {
  readonly name = 'montrose';

  private readonly sessionMgr: MontroseSessionManager;
  private apiUrl:   string;
  private signalRUrl: string;
  private accountId:  string | null = null;
  /** ticker/ISIN → orderbookId */
  private orderbookCache: Map<string, number> = new Map();
  private hubConnection:  SignalR.HubConnection | null = null;

  constructor(config: MontroseConfig) {
    this.sessionMgr = MontroseSessionManager.getInstance();
    this.apiUrl     = config.apiUrl     ?? 'https://app.montrose.io/api';
    this.signalRUrl = config.signalRUrl ?? 'wss://signalr.montrose.io/client/?hub=marketdatahub';
    if (config.accountId) this.accountId = config.accountId;
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      'Accept':               'application/json',
      'Content-Type':         'application/json',
      'Cookie':               this.sessionMgr.buildCookieHeader(),
      'x-montrose-language':  'en',
      'x-montrose-platform':  'web',
    };
    const csrf = this.sessionMgr.getCsrfToken();
    if (csrf) headers['x-montrose-csrf'] = csrf;
    return headers;
  }

  private async fetch<T>(path: string, init?: RequestInit, _retries = 1): Promise<T> {
    if (this.sessionMgr.isExpired()) {
      throw new Error(
        '[montrose-broker] Session expired — update MONTROSE_AT_COOKIE + MONTROSE_AUTH_COOKIE in .env and restart.',
      );
    }

    const url = `${this.apiUrl}${path}`;
    const res = await fetch(url, {
      ...init,
      headers: { ...this.headers(), ...(init?.headers as object ?? {}) },
    });

    if (res.status === 401 && _retries > 0) {
      console.warn('[montrose-broker] Got 401 — attempting session refresh...');
      const refreshed = await this.sessionMgr.forceRefresh();
      if (refreshed) {
        return this.fetch<T>(path, init, 0);
      }
      throw new Error(
        '[montrose-broker] Session expired and auto-refresh failed. ' +
        'Re-login in browser and update MONTROSE_AT_COOKIE + MONTROSE_AUTH_COOKIE in .env.',
      );
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`[montrose-broker] HTTP ${res.status} ${res.statusText} — ${path}\n${body}`);
    }
    return res.json() as Promise<T>;
  }

  /** Search for a ticker or ISIN and cache its orderbookId */
  private async resolveOrderbookId(symbol: string): Promise<number> {
    const cached = this.orderbookCache.get(symbol.toUpperCase());
    if (cached !== undefined) return cached;

    const results = await this.fetch<Array<{ orderbookId: number; name: string; ticker?: string }>>(
      `/instruments/search?query=${encodeURIComponent(symbol)}&limit=1`
    );
    if (!results[0]) throw new Error(`[montrose] Cannot resolve orderbookId for "${symbol}"`);
    this.orderbookCache.set(symbol.toUpperCase(), results[0].orderbookId);
    return results[0].orderbookId;
  }

  private async getAccountId(): Promise<string> {
    if (this.accountId) return this.accountId;
    const accounts = await this.fetch<Array<{ accountId: string; accountType: string }>>('/accounts');
    if (!accounts[0]) throw new Error('[montrose] No accounts found');
    this.accountId = accounts[0].accountId;
    return this.accountId;
  }

  // ── Real-time via Azure SignalR ────────────────────────────────────────────

  async subscribeToQuotes(
    symbols:  string[],
    callback: (quote: Quote) => void
  ): Promise<() => void> {
    if (!this.hubConnection) {
      this.hubConnection = new SignalR.HubConnectionBuilder()
        .withUrl(this.signalRUrl, {
          headers: this.headers(),
        })
        .withAutomaticReconnect()
        .build();

      await this.hubConnection.start();
    }

    const orderbookIds = await Promise.all(symbols.map(s => this.resolveOrderbookId(s)));

    // Subscribe each orderbookId
    for (const id of orderbookIds) {
      await this.hubConnection.invoke('SubscribeQuote', id);
    }

    const handler = (data: {
      orderbookId: number;
      last:        number;
      bid:         number;
      ask:         number;
      volume:      number;
      timestamp:   string;
    }) => {
      // Reverse-lookup symbol from orderbookId
      const symbol = [...this.orderbookCache.entries()]
        .find(([, id]) => id === data.orderbookId)?.[0] ?? String(data.orderbookId);

      callback({
        symbol,
        bid:       data.bid,
        ask:       data.ask,
        last:      data.last,
        volume:    data.volume,
        timestamp: new Date(data.timestamp),
      });
    };

    this.hubConnection.on('QuoteUpdated', handler);

    return async () => {
      this.hubConnection?.off('QuoteUpdated', handler);
      for (const id of orderbookIds) {
        await this.hubConnection?.invoke('UnsubscribeQuote', id).catch(() => {});
      }
    };
  }

  // ── IBrokerAdapter ─────────────────────────────────────────────────────────

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    const accountId    = await this.getAccountId();
    const orderbookId  = await this.resolveOrderbookId(order.symbol);

    const body: Record<string, unknown> = {
      accountId,
      orderbookId,
      side:       order.side === 'BUY' ? 'buy' : 'sell',
      orderType:  order.type.toLowerCase(),
      volume:     order.quantity,
    };
    if (order.limitPrice) body['limitPrice'] = order.limitPrice;

    const result = await this.fetch<{
      orderId:    string;
      orderState: string;
      fillPrice?: number;
    }>('/orders', { method: 'POST', body: JSON.stringify(body) });

    return {
      orderId:   result.orderId,
      symbol:    order.symbol,
      side:      order.side,
      type:      order.type,
      quantity:  order.quantity,
      fillPrice: result.fillPrice,
      status:    result.orderState === 'filled' ? 'FILLED' : 'PENDING',
      currency:  (order.currency ?? 'SEK') as Currency,
      clientRef: order.clientRef,
      goalId:    order.goalId,
    };
  }

  async cancelOrder(orderId: string): Promise<boolean> {
    try {
      await this.fetch(`/orders/${orderId}`, { method: 'DELETE' });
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
      ticker?:       string;
      orderbookId:   number;
      volume:        number;
      avgPrice:      number;
      currentPrice:  number;
      marketValue:   number;
      unrealizedPnl: number;
      unrealizedPct: number;
      currency:      string;
    }>>(`/accounts/${accountId}/positions`);

    return raw.map(p => ({
      symbol:        p.ticker ?? String(p.orderbookId),
      quantity:      p.volume,
      avgEntryPrice: p.avgPrice,
      currentPrice:  p.currentPrice,
      marketValue:   p.marketValue,
      unrealisedPnl: p.unrealizedPnl,
      unrealisedPct: p.unrealizedPct,
      currency:      (p.currency ?? 'SEK') as Currency,
    }));
  }

  async getCashBalance(): Promise<number> {
    const accountId = await this.getAccountId();
    const account = await this.fetch<{ cashBalance: number }>(`/accounts/${accountId}`);
    return account.cashBalance;
  }

  async getOrderStatus(orderId: string): Promise<OrderResult> {
    const raw = await this.fetch<{
      orderId:    string;
      ticker?:    string;
      orderbookId:number;
      side:       string;
      orderType:  string;
      volume:     number;
      filledVolume?:number;
      fillPrice?: number;
      orderState: string;
      currency?:  string;
    }>(`/orders/${orderId}`);

    return {
      orderId:   raw.orderId,
      symbol:    raw.ticker ?? String(raw.orderbookId),
      side:      raw.side.toUpperCase() as 'BUY' | 'SELL',
      type:      raw.orderType.toUpperCase() as 'MARKET' | 'LIMIT',
      quantity:  raw.volume,
      filledQty: raw.filledVolume,
      fillPrice: raw.fillPrice,
      status:    raw.orderState === 'filled' ? 'FILLED' :
                 raw.orderState === 'cancelled' ? 'CANCELLED' : 'PENDING',
      currency:  (raw.currency ?? 'SEK') as Currency,
    };
  }

  async getOpenOrders(): Promise<OrderResult[]> {
    const raw = await this.fetch<Array<{
      orderId:    string;
      ticker?:    string;
      orderbookId:number;
      side:       string;
      orderType:  string;
      volume:     number;
      currency?:  string;
    }>>('/orders?status=open');

    return raw.map(o => ({
      orderId:  o.orderId,
      symbol:   o.ticker ?? String(o.orderbookId),
      side:     o.side.toUpperCase() as 'BUY' | 'SELL',
      type:     o.orderType.toUpperCase() as 'MARKET' | 'LIMIT',
      quantity: o.volume,
      status:   'PENDING' as const,
      currency: (o.currency ?? 'SEK') as Currency,
    }));
  }

  async getQuote(symbol: string): Promise<Quote> {
    const orderbookId = await this.resolveOrderbookId(symbol);
    const raw = await this.fetch<{
      bid:       number;
      ask:       number;
      last:      number;
      volume:    number;
      timestamp: string;
    }>(`/instruments/${orderbookId}/quote`);

    return {
      symbol,
      bid:       raw.bid,
      ask:       raw.ask,
      last:      raw.last,
      volume:    raw.volume,
      timestamp: new Date(raw.timestamp),
    };
  }

  async getOrderBook(symbol: string): Promise<OrderBook> {
    const orderbookId = await this.resolveOrderbookId(symbol);
    const raw = await this.fetch<{
      bids: Array<{ price: number; volume: number }>;
      asks: Array<{ price: number; volume: number }>;
      timestamp: string;
    }>(`/instruments/${orderbookId}/orderbook`);

    return {
      symbol,
      bids:      raw.bids.map(b => ({ price: b.price, quantity: b.volume })),
      asks:      raw.asks.map(a => ({ price: a.price, quantity: a.volume })),
      timestamp: new Date(raw.timestamp),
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
