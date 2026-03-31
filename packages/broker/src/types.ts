import type {
  OrderRequest,
  OrderResult,
  Position,
  PortfolioSnapshot,
  Quote,
  OrderBook,
} from '@finai/shared-types';

// Re-export so consumers only need @finai/broker
export type { OrderRequest, OrderResult, Position, PortfolioSnapshot, Quote, OrderBook };

/**
 * IBrokerAdapter — clean interface every broker must implement.
 * All money values in the account's native currency unless noted.
 */
export interface IBrokerAdapter {
  readonly name: string;

  /** Place an order. Returns immediately with status PENDING or FILLED. */
  placeOrder(order: OrderRequest): Promise<OrderResult>;

  /** Cancel a pending order by broker order ID */
  cancelOrder(orderId: string): Promise<boolean>;

  /** Cancel all open orders for a symbol (optional goalId filter) */
  cancelAllOrders(symbol: string, goalId?: string): Promise<void>;

  /** Current open positions */
  getPositions(): Promise<Position[]>;

  /** Available cash balance */
  getCashBalance(): Promise<number>;

  /** Status of a specific order */
  getOrderStatus(orderId: string): Promise<OrderResult>;

  /** All currently open (unfilled) orders */
  getOpenOrders(): Promise<OrderResult[]>;

  /** Real-time quote for a symbol */
  getQuote(symbol: string): Promise<Quote>;

  /** Order book depth (optional — not all brokers support) */
  getOrderBook?(symbol: string): Promise<OrderBook>;

  /** Full portfolio snapshot (positions + cash) */
  getPortfolioSnapshot(): Promise<PortfolioSnapshot>;

  /** Lightweight auth/connectivity check (optional — router falls back to getPositions) */
  healthCheck?(): Promise<boolean>;

  /** Optionally subscribe to real-time price updates */
  subscribeToQuotes?(
    symbols:  string[],
    callback: (quote: Quote) => void
  ): Promise<() => void>;  // returns unsubscribe fn
}
