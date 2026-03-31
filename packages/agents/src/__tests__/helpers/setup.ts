/**
 * Global test setup for agent tests.
 *
 * Registers the TestLlm with ADK's LLMRegistry and sets up module mocks
 * for heavy singletons (DB, Redis, MarketDataRouter, EventBus, Broker).
 *
 * Individual test files can override specific mock behaviors as needed.
 */

import { resolve } from 'path';
import { readFileSync } from 'fs';

if (process.env['TEST_LLM_MODE'] === 'live' || process.env['TEST_LLM_MODE'] === 'record') {
  const envPath = resolve(new URL('.', import.meta.url).pathname, '../../../../..', '.env');
  try {
    const content = readFileSync(envPath, 'utf8');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx < 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim();
      if (!process.env[key]) process.env[key] = val;
    }
  } catch { /* .env not found — rely on shell env */ }
}

import { vi, beforeEach } from 'vitest';
import { createMockDb } from './mock-db.js';
import { createMockMarketData } from './mock-market-data.js';
import { createMockEventBus } from './mock-event-bus.js';
import { createMockBrokerRouter, createMockBrokerAdapter } from './mock-broker.js';

// Register TestLlm with ADK (side-effect import)
import './test-llm.js';

// ── Create mock instances ───────────────────────────────────────────────────

export const mockDb           = createMockDb();
export const mockMarketData   = createMockMarketData();
export const mockEventBus     = createMockEventBus();
export const mockBrokerRouter = createMockBrokerRouter();
export const mockBrokerAdapter = createMockBrokerAdapter();

// ── Module mocks ────────────────────────────────────────────────────────────

vi.mock('@finai/database', () => ({
  db: mockDb,
  PrismaClient: vi.fn(),
}));

vi.mock('@finai/market-data', () => ({
  MarketDataRouter: mockMarketData,
  MockMarketDataAdapter: vi.fn(),
}));

vi.mock('../../shared/event-bus.js', () => ({
  EventBus: mockEventBus,
}));

vi.mock('../../services/broker-router-service.js', () => ({
  BrokerRouterService: mockBrokerRouter,
}));

vi.mock('@finai/broker', () => ({
  createBrokerAdapter: vi.fn().mockReturnValue(mockBrokerAdapter),
}));

// Mock Redis to prevent real connections
vi.mock('ioredis', () => {
  class RedisMock {
    on()          { return this; }
    connect()     { return Promise.resolve(undefined); }
    disconnect()  {}
    subscribe()   { return Promise.resolve(undefined); }
    unsubscribe() { return Promise.resolve(undefined); }
    publish()     { return Promise.resolve(0); }
    get()         { return Promise.resolve(null); }
    set()         { return Promise.resolve('OK'); }
    del()         { return Promise.resolve(0); }
    quit()        { return Promise.resolve('OK'); }
    status = 'ready';
  }
  return { Redis: RedisMock, default: RedisMock };
});

// ── Reset mocks between tests ───────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
});
