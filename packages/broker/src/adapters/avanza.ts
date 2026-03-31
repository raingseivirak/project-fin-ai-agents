// ─────────────────────────────────────────────────────────────────────────────
// AvanzaBrokerAdapter — Avanza (unofficial JS client via fhqvst/avanza)
//
// Auth: TOTP 2FA → authenticationSession + pushSubscriptionSession cookies
// The unofficial client handles login, session renewal, and WebSocket (Primusd).
//
// Install: the unofficial library is not on npm under this path;
//   use the REST approach below (same endpoints the library uses).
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

const AVANZA_BASE = 'https://www.avanza.se';

interface AvanzaConfig {
  /** Cookie: authentication_session value */
  authenticationSession:    string;
  /** Cookie: push_subscription_session value (for WebSocket) */
  pushSubscriptionSession?: string;
  accountId?:               string;
}

export class AvanzaBrokerAdapter implements IBrokerAdapter {
  readonly name = 'avanza';

  private config:    AvanzaConfig;
  private accountId: string | null = null;
  /** Avanza uses "orderbookId" integers internally, similar to Montrose */
  private orderbookCache: Map<string, string> = new Map();

  constructor(config: AvanzaConfig) {
    this.config = config;
    if (config.accountId) this.accountId = config.accountId;
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private headers(): Record<string, string> {
    return {
      'Accept':       'application/json',
      'Content-Type': 'application/json',
      'Cookie':       `authentication_session=${this.config.authenticationSession}`,
    };
  }

  private async fetch<T>(path: string, init?: RequestInit): Promise<T> {
    const url = `${AVANZA_BASE}${path}`;
    const res = await fetch(url, {
      ...init,
      headers: { ...this.headers(), ...(init?.headers as object ?? {}) },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`[avanza] HTTP ${res.status} ${res.statusText} — ${path}\n${body}`);
    }
    return res.json() as Promise<T>;
  }

  private async resolveOrderbookId(symbol: string): Promise<string> {
    const cached = this.orderbookCache.get(symbol.toUpperCase());
    if (cached) return cached;

    const results = await this.fetch<Array<{ id: string; name: string; orderbookId: string }>>(
      `/_api/search/filtered/5?text=${encodeURIComponent(symbol)}&type=STOCK`
    );
    const first = results[0];
    if (!first) throw new Error(`[avanza] Cannot resolve orderbookId for "${symbol}"`);
    this.orderbookCache.set(symbol.toUpperCase(), first.orderbookId);
    return first.orderbookId;
  }

  private async getAccountId(): Promise<string> {
    if (this.accountId) return this.accountId;
    const overview = await this.fetch<{ accounts: Array<{ accountId: string; type: string }> }>(
      '/_api/account/overview'
    );
    const first = overview.accounts[0];
    if (!first) throw new Error('[avanza] No accounts found');
    this.accountId = first.accountId;
    return this.accountId;
  }

  // ── IBrokerAdapter ─────────────────────────────────────────────────────────

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    const accountId    = await this.getAccountId();
    const orderbookId  = await this.resolveOrderbookId(order.symbol);

    const body: Record<string, unknown> = {
      accountId,
      orderbookId,
      side:       order.side === 'BUY' ? 'BUY' : 'SELL',
      volume:     order.quantity,
      orderType:  order.type,
    };
    if (order.limitPrice) body['price'] = order.limitPrice;

    const result = await this.fetch<{
      orderId:    string;
      orderState: string;
    }>('/_api/trading/order', { method: 'POST', body: JSON.stringify(body) });

    return {
      orderId:   result.orderId,
      symbol:    order.symbol,
      side:      order.side,
      type:      order.type,
      quantity:  order.quantity,
      status:    result.orderState === 'OPEN' ? 'PENDING' : 'FILLED',
      currency:  'SEK' as Currency,
      clientRef: order.clientRef,
      goalId:    order.goalId,
    };
  }

  async cancelOrder(orderId: string): Promise<boolean> {
    try {
      await this.fetch(`/_api/trading/order/${orderId}`, { method: 'DELETE' });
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
    const raw = await this.fetch<{
      instrumentPositions: Array<{
        positions: Array<{
          orderbookId:      string;
          value:            number;
          volume:           number;
          acquiredValue:    number;
          profitPercent?:   number;
          profit?:          number;
          averageAcquiredPrice?: number;
          lastPrice?:       number;
          instrument:       { name: string };
          currency?:        string;
        }>;
      }>;
    }>('/_api/position-data/positions');

    const positions: Position[] = [];
    for (const group of raw.instrumentPositions) {
      for (const p of group.positions) {
        positions.push({
          symbol:        p.orderbookId,
          quantity:      p.volume,
          avgEntryPrice: p.averageAcquiredPrice ?? p.acquiredValue / p.volume,
          currentPrice:  p.lastPrice ?? p.value / p.volume,
          marketValue:   p.value,
          unrealisedPnl: p.profit ?? 0,
          unrealisedPct: p.profitPercent ?? 0,
          currency:      (p.currency ?? 'SEK') as Currency,
        });
      }
    }
    return positions;
  }

  async getCashBalance(): Promise<number> {
    const overview = await this.fetch<{
      accounts: Array<{ accountId: string; balance: number }>;
    }>('/_api/account/overview');
    return overview.accounts.reduce((sum, a) => sum + a.balance, 0);
  }

  async getOrderStatus(orderId: string): Promise<OrderResult> {
    const raw = await this.fetch<{
      orderId:        string;
      instrument?:    { orderbookId: string };
      side:           string;
      orderType:      string;
      volume:         number;
      executedVolume?: number;
      price?:         number;
      orderState:     string;
      currency?:      string;
    }>(`/_api/trading/order/${orderId}`);

    return {
      orderId:   raw.orderId,
      symbol:    raw.instrument?.orderbookId ?? orderId,
      side:      raw.side === 'BUY' ? 'BUY' : 'SELL',
      type:      raw.orderType as 'MARKET' | 'LIMIT',
      quantity:  raw.volume,
      filledQty: raw.executedVolume,
      fillPrice: raw.price,
      status:    raw.orderState === 'EXECUTED' ? 'FILLED' :
                 raw.orderState === 'DELETED'  ? 'CANCELLED' : 'PENDING',
      currency:  (raw.currency ?? 'SEK') as Currency,
    };
  }

  async getOpenOrders(): Promise<OrderResult[]> {
    const raw = await this.fetch<Array<{
      orderId:    string;
      orderbookId:string;
      side:       string;
      orderType:  string;
      volume:     number;
      currency?:  string;
    }>>('/_api/trading/orders');

    return raw.map(o => ({
      orderId:  o.orderId,
      symbol:   o.orderbookId,
      side:     o.side === 'BUY' ? 'BUY' : 'SELL',
      type:     o.orderType as 'MARKET' | 'LIMIT',
      quantity: o.volume,
      status:   'PENDING' as const,
      currency: (o.currency ?? 'SEK') as Currency,
    }));
  }

  async getQuote(symbol: string): Promise<Quote> {
    const orderbookId = await this.resolveOrderbookId(symbol);
    const raw = await this.fetch<{
      lastPrice?:    number;
      buyPrice?:     number;
      sellPrice?:    number;
      totalVolumeTraded?: number;
      lastTradedAt?: string;
    }>(`/_api/market-guide/stock/${orderbookId}`);

    const last = raw.lastPrice ?? 0;
    return {
      symbol,
      bid:       raw.sellPrice ?? last,
      ask:       raw.buyPrice  ?? last,
      last,
      volume:    raw.totalVolumeTraded ?? 0,
      timestamp: raw.lastTradedAt ? new Date(raw.lastTradedAt) : new Date(),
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
