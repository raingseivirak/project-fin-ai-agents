// ─────────────────────────────────────────────────────────────────────────────
// IBKBrokerAdapter — Interactive Brokers Client Portal API
//
// Requires the IB Client Portal Gateway running locally:
//   https://localhost:5000/v1/api
//   (gateway must be authenticated via browser before use)
//
// Also wraps @stoqey/ib for streaming market data via TWS API.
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

interface IBKConfig {
  baseUrl?:   string;
  accountId?: string;
  /** Skip TLS verification for localhost gateway */
  insecure?:  boolean;
}

export class IBKBrokerAdapter implements IBrokerAdapter {
  readonly name = 'ibk';

  private baseUrl:   string;
  private accountId: string | null = null;
  /** conid cache: symbol → IB contract ID */
  private conidCache: Map<string, number> = new Map();

  constructor(private config: IBKConfig = {}) {
    this.baseUrl = config.baseUrl ?? process.env['IBK_BASE_URL'] ?? 'https://localhost:5000/v1/api';
    if (config.accountId) this.accountId = config.accountId;
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private async fetch<T>(path: string, init?: RequestInit): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    // Note: IB gateway uses self-signed cert — in production use proper cert or
    // run gateway behind nginx with valid cert. NODE_TLS_REJECT_UNAUTHORIZED=0 for dev.
    const res = await fetch(url, {
      ...init,
      headers: {
        'Accept':       'application/json',
        'Content-Type': 'application/json',
        ...(init?.headers as object ?? {}),
      },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`[ibk] HTTP ${res.status} ${res.statusText} — ${path}\n${body}`);
    }
    return res.json() as Promise<T>;
  }

  private async getAccountId(): Promise<string> {
    if (this.accountId) return this.accountId;
    const envId = process.env['IBK_ACCOUNT_ID'];
    if (envId) { this.accountId = envId; return envId; }

    const res = await this.fetch<{ accounts: string[] }>('/portfolio/accounts');
    const first = res.accounts[0];
    if (!first) throw new Error('[ibk] No accounts found in Client Portal gateway');
    this.accountId = first;
    return first;
  }

  /** Resolve ticker → IB contract ID (conid) */
  private async resolveConid(symbol: string): Promise<number> {
    const cached = this.conidCache.get(symbol.toUpperCase());
    if (cached !== undefined) return cached;

    const results = await this.fetch<Array<{ conid: number; symbol: string; secType: string }>>(
      `/trsrv/stocks?symbols=${encodeURIComponent(symbol)}`
    );
    const stock = results.find(r => r.secType === 'STK');
    if (!stock) throw new Error(`[ibk] Cannot resolve conid for "${symbol}"`);
    this.conidCache.set(symbol.toUpperCase(), stock.conid);
    return stock.conid;
  }

  // ── IBrokerAdapter ─────────────────────────────────────────────────────────

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    const accountId = await this.getAccountId();
    const conid     = await this.resolveConid(order.symbol);

    const body = {
      orders: [{
        conid,
        secType:   'STK',
        orderType: order.type === 'MARKET' ? 'MKT' :
                   order.type === 'LIMIT'  ? 'LMT' :
                   order.type === 'STOP'   ? 'STP' : 'STP LMT',
        side:      order.side,
        quantity:  order.quantity,
        price:     order.limitPrice,
        auxPrice:  order.stopPrice,
        tif:       'DAY',
      }],
    };

    const results = await this.fetch<Array<{
      order_id?:  string;
      id?:        string;
      order_status: string;
    }>>(`/iserver/account/${accountId}/orders`, {
      method: 'POST',
      body:   JSON.stringify(body),
    });

    const r = results[0];
    if (!r) throw new Error('[ibk] Empty order response');

    return {
      orderId:  r.order_id ?? r.id ?? 'unknown',
      symbol:   order.symbol,
      side:     order.side,
      type:     order.type,
      quantity: order.quantity,
      status:   r.order_status === 'Filled' ? 'FILLED' : 'PENDING',
      currency: (order.currency ?? 'USD') as Currency,
      clientRef: order.clientRef,
      goalId:    order.goalId,
    };
  }

  async cancelOrder(orderId: string): Promise<boolean> {
    const accountId = await this.getAccountId();
    try {
      await this.fetch(`/iserver/account/${accountId}/order/${orderId}`, { method: 'DELETE' });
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
      ticker:       string;
      position:     number;
      avgCost:      number;
      mktPrice:     number;
      mktValue:     number;
      unrealizedPnl:number;
      currency:     string;
    }>>(`/portfolio/${accountId}/positions/0`);

    return raw.map(p => ({
      symbol:        p.ticker,
      quantity:      p.position,
      avgEntryPrice: p.avgCost,
      currentPrice:  p.mktPrice,
      marketValue:   p.mktValue,
      unrealisedPnl: p.unrealizedPnl,
      unrealisedPct: ((p.mktPrice - p.avgCost) / p.avgCost) * 100,
      currency:      (p.currency ?? 'USD') as Currency,
    }));
  }

  async getCashBalance(): Promise<number> {
    const accountId = await this.getAccountId();
    const summary   = await this.fetch<Record<string, { amount: number }>>(
      `/portfolio/${accountId}/summary`
    );
    return summary['totalcashvalue']?.amount ?? 0;
  }

  async getOrderStatus(orderId: string): Promise<OrderResult> {
    const raw = await this.fetch<{
      orderId:     number;
      ticker:      string;
      side:        string;
      orderType:   string;
      totalSize:   number;
      filledQuantity?: number;
      avgPrice?:   number;
      status:      string;
      currency?:   string;
    }>(`/iserver/account/order/status/${orderId}`);

    return {
      orderId:   String(raw.orderId),
      symbol:    raw.ticker,
      side:      raw.side.toUpperCase() as 'BUY' | 'SELL',
      type:      raw.orderType === 'MKT' ? 'MARKET' : 'LIMIT',
      quantity:  raw.totalSize,
      filledQty: raw.filledQuantity,
      fillPrice: raw.avgPrice,
      status:    raw.status === 'Filled'    ? 'FILLED' :
                 raw.status === 'Cancelled' ? 'CANCELLED' : 'PENDING',
      currency:  (raw.currency ?? 'USD') as Currency,
    };
  }

  async getOpenOrders(): Promise<OrderResult[]> {
    const raw = await this.fetch<Array<{
      orderId:   number;
      ticker:    string;
      side:      string;
      orderType: string;
      totalSize: number;
      currency?: string;
    }>>('/iserver/account/orders');

    return raw.map(o => ({
      orderId:  String(o.orderId),
      symbol:   o.ticker,
      side:     o.side.toUpperCase() as 'BUY' | 'SELL',
      type:     o.orderType === 'MKT' ? 'MARKET' : 'LIMIT',
      quantity: o.totalSize,
      status:   'PENDING' as const,
      currency: (o.currency ?? 'USD') as Currency,
    }));
  }

  async getQuote(symbol: string): Promise<Quote> {
    const conid = await this.resolveConid(symbol);
    const raw   = await this.fetch<Array<{
      conid:   number;
      '84'?:  number;  // bid
      '86'?:  number;  // ask
      '31'?:  number;  // last
      '7762'?:number;  // volume
    }>>(`/iserver/marketdata/snapshot?conids=${conid}&fields=31,84,86,7762`);

    const q = raw[0];
    if (!q) throw new Error(`[ibk] No snapshot for ${symbol}`);
    const last = q['31'] ?? 0;
    return {
      symbol,
      bid:       q['84']   ?? last,
      ask:       q['86']   ?? last,
      last,
      volume:    q['7762'] ?? 0,
      timestamp: new Date(),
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
      currency:      'USD',
      positions,
      drawdownPct:   0,
      peakValue:     totalValue,
    };
  }

  async healthCheck(): Promise<boolean> {
    try {
      const res = await this.fetch<{ authenticated: boolean; competing: boolean }>(
        '/iserver/auth/status',
      );
      return res.authenticated === true;
    } catch {
      return false;
    }
  }
}
