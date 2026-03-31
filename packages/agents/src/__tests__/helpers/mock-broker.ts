/**
 * Mock BrokerRouterService and broker adapter for agent tests.
 */

import { vi } from 'vitest';
import type { Position, OrderResult, PortfolioSnapshot, Quote, OrderBook } from '@finai/shared-types';

export function createMockBrokerAdapter() {
  return {
    name:              'mock-test-broker',
    getPositions:      vi.fn().mockResolvedValue([] as Position[]),
    getPortfolioSnapshot: vi.fn().mockResolvedValue({
      timestamp:     new Date(),
      totalValue:    100_000,
      cashBalance:   100_000,
      investedValue: 0,
      dailyPnl:      0,
      dailyPnlPct:   0,
      totalPnl:      0,
      currency:      'SEK',
      positions:     [],
      drawdownPct:   0,
      peakValue:     100_000,
    } satisfies PortfolioSnapshot),
    placeOrder:        vi.fn().mockResolvedValue({
      orderId:   'test-order-1',
      symbol:    'AAPL',
      side:      'BUY',
      type:      'MARKET',
      quantity:  10,
      status:    'FILLED',
      fillPrice: 100,
      filledQty: 10,
    } satisfies OrderResult),
    cancelOrder:       vi.fn().mockResolvedValue(true),
    cancelAllOrders:   vi.fn().mockResolvedValue(undefined),
    getCashBalance:    vi.fn().mockResolvedValue(100_000),
    getOrderStatus:    vi.fn().mockResolvedValue({
      orderId: 'test-order-1', symbol: 'AAPL', side: 'BUY',
      type: 'MARKET', quantity: 10, status: 'FILLED',
      fillPrice: 100, filledQty: 10,
    } satisfies OrderResult),
    getOpenOrders:     vi.fn().mockResolvedValue([] as OrderResult[]),
    getQuote:          vi.fn().mockImplementation((symbol: string) =>
      Promise.resolve({ symbol, bid: 100, ask: 100.5, last: 100.25, volume: 1_000_000, timestamp: new Date() } satisfies Quote),
    ),
    getOrderBook:      vi.fn().mockImplementation((symbol: string) =>
      Promise.resolve({ symbol, bids: [], asks: [], timestamp: new Date() } as OrderBook),
    ),
    healthCheck:       vi.fn().mockResolvedValue(true),
  };
}

export function createMockBrokerRouter() {
  const adapter = createMockBrokerAdapter();
  return {
    getInstance: vi.fn().mockReturnValue({
      getAdapter: vi.fn().mockReturnValue(adapter),
      checkBrokerHealth: vi.fn().mockResolvedValue(true),
      healthCheck: vi.fn().mockResolvedValue({ mock: true }),
      getPreferredBrokerName: vi.fn().mockReturnValue('mock'),
      getAdapterSync: vi.fn().mockReturnValue(adapter),
      getCapabilities: vi.fn().mockReturnValue({
        supportedOrderTypes: ['MARKET', 'LIMIT'],
        supportsFractionalShares: false,
        supportsExtendedHours: false,
      }),
      getHealthStatus: vi.fn().mockReturnValue({}),
    }),
    adapter,
  };
}

export type MockBrokerAdapter = ReturnType<typeof createMockBrokerAdapter>;
