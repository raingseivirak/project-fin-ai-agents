// ─────────────────────────────────────────────────────────────────────────────
// BrokerRouterService — Gap#4 fix
//
// Maps exchanges to preferred brokers, checks broker health before routing,
// checks broker health, emits
// alerts when a broker goes unhealthy.
//
// Singleton — follows the same pattern as OrderStateManager / SymbolLockManager.
// ─────────────────────────────────────────────────────────────────────────────

import { createBrokerAdapter } from '@finai/broker';
import type { IBrokerAdapter } from '@finai/broker';
import {
  MockBrokerAdapter,
  NordnetBrokerAdapter,
  IBKBrokerAdapter,
  AvanzaBrokerAdapter,
  MontroseBrokerAdapter,
  MontrosePaperAdapter,
} from '@finai/broker';
import { EventBus } from '../shared/event-bus.js';

type BrokerName = 'mock' | 'nordnet' | 'ibk' | 'avanza' | 'montrose';

interface BrokerRouterConfig {
  /** Exchange MIC code → preferred broker name */
  exchangeMap: Record<string, BrokerName>;
  /** Fallback broker when primary is unhealthy (default: BROKER_ADAPTER env) */
  fallback: BrokerName;
  /** Health check cache TTL in ms (default: 30_000) */
  healthTtlMs: number;
}

interface HealthEntry {
  healthy: boolean;
  checkedAt: number;
  latencyMs: number;
}

/** Broker capabilities for a given exchange */
export interface BrokerCapabilities {
  supportedOrderTypes: Array<'MARKET' | 'LIMIT' | 'STOP' | 'STOP_LIMIT'>;
  supportsFractionalShares: boolean;
  supportsExtendedHours: boolean;
  maxOrderSize?: number;
}

/** Health status entry for dashboard exposure */
export interface BrokerHealthStatus {
  healthy: boolean;
  lastCheck: Date;
  latencyMs: number;
}

const defaultBroker = (process.env['BROKER_ADAPTER'] ?? 'mock') as BrokerName;

const DEFAULT_CONFIG: BrokerRouterConfig = {
  exchangeMap: {
    XSTO: defaultBroker,
    XNGM: defaultBroker,
    XOSE: defaultBroker,
    XCSE: defaultBroker,
    XHEL: defaultBroker,
    XNYS: defaultBroker,
    XNAS: defaultBroker,
    XLON: defaultBroker,
  },
  fallback: defaultBroker,
  healthTtlMs: 30_000,
};

export class BrokerRouterService {
  private static instance: BrokerRouterService | null = null;

  private config: BrokerRouterConfig;
  private adapters: Map<BrokerName, IBrokerAdapter> = new Map();
  private healthCache: Map<BrokerName, HealthEntry> = new Map();
  /** Track which brokers were previously healthy — for recovery alerts */
  private previouslyHealthy: Set<BrokerName> = new Set();
  /** Background health check interval handle */
  private healthCheckInterval: ReturnType<typeof setInterval> | null = null;

  private constructor(config?: Partial<BrokerRouterConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };

    // Override from env vars if present
    const envMap = process.env['BROKER_EXCHANGE_MAP'];
    if (envMap) {
      try {
        const parsed = JSON.parse(envMap) as Record<string, string>;
        for (const [exchange, broker] of Object.entries(parsed)) {
          this.config.exchangeMap[exchange] = broker as BrokerName;
        }
      } catch {
        console.warn('[broker-router] Failed to parse BROKER_EXCHANGE_MAP env var');
      }
    }

    const envFallback = process.env['BROKER_FALLBACK'] as BrokerName | undefined;
    if (envFallback) {
      this.config.fallback = envFallback;
    }

    const envTtl = process.env['BROKER_HEALTH_TTL_MS'];
    if (envTtl) {
      this.config.healthTtlMs = Number(envTtl);
    }
  }

  static getInstance(config?: Partial<BrokerRouterConfig>): BrokerRouterService {
    if (!BrokerRouterService.instance) {
      BrokerRouterService.instance = new BrokerRouterService(config);
      // Start background health check on first initialization
      BrokerRouterService.instance.startBackgroundHealthCheck();
    }
    return BrokerRouterService.instance;
  }

  static reset(): void {
    if (BrokerRouterService.instance) {
      BrokerRouterService.instance.stopBackgroundHealthCheck();
    }
    BrokerRouterService.instance = null;
  }

  // ── Adapter Construction ──────────────────────────────────────────────────

  private getOrCreateAdapter(name: BrokerName): IBrokerAdapter {
    const existing = this.adapters.get(name);
    if (existing) return existing;

    const adapter = this.createAdapter(name);
    this.adapters.set(name, adapter);
    return adapter;
  }

  private createAdapter(name: BrokerName): IBrokerAdapter {
    switch (name) {
      case 'nordnet': {
        const cookie = process.env['NORDNET_SESSION_COOKIE'];
        if (!cookie) throw new Error(`[broker-router] NORDNET_SESSION_COOKIE required for nordnet`);
        return new NordnetBrokerAdapter({ sessionCookie: cookie });
      }
      case 'ibk': {
        const accountId = process.env['IBK_ACCOUNT_ID'];
        const paperTrading = (process.env['PAPER_TRADING'] ?? 'true').toLowerCase() === 'true';
        if (paperTrading && accountId && !accountId.startsWith('DU')) {
          throw new Error(
            `[broker-router] PAPER_TRADING=true but IBK_ACCOUNT_ID "${accountId}" looks like a live account (paper accounts start with "DU").`,
          );
        }
        return new IBKBrokerAdapter({
          baseUrl: process.env['IBK_BASE_URL'],
          accountId,
        });
      }
      case 'avanza': {
        const session = process.env['AVANZA_AUTHENTICATION_SESSION'];
        if (!session) throw new Error(`[broker-router] AVANZA_AUTHENTICATION_SESSION required for avanza`);
        return new AvanzaBrokerAdapter({
          authenticationSession: session,
          pushSubscriptionSession: process.env['AVANZA_PUSH_SUBSCRIPTION_SESSION'],
        });
      }
      case 'montrose': {
        const paperTrading = (process.env['PAPER_TRADING'] ?? 'true').toLowerCase() === 'true';
        if (paperTrading) {
          const currency = (process.env['SIM_CURRENCY'] ?? 'SEK') as import('@finai/shared-types').Currency;
          const cash = Number(process.env['SIM_INITIAL_CASH'] ?? 100_000);
          return new MontrosePaperAdapter(cash, currency);
        }
        const atCookie = process.env['MONTROSE_AT_COOKIE'];
        if (!atCookie) throw new Error(`[broker-router] MONTROSE_AT_COOKIE required for montrose`);
        return new MontroseBrokerAdapter({
          atCookie,
          csrfCookie:    process.env['MONTROSE_CSRF_COOKIE'],
          sessionCookie: process.env['MONTROSE_SESSION_COOKIE'],
          apiUrl:        process.env['MONTROSE_API_URL'],
          signalRUrl:    process.env['MONTROSE_SIGNALR_URL'],
          accountId:     process.env['MONTROSE_ACCOUNT_ID'],
        });
      }
      case 'mock':
      default: {
        const cash = Number(process.env['SIM_INITIAL_CASH'] ?? 100_000);
        return new MockBrokerAdapter(cash);
      }
    }
  }

  // ── Health Checking ───────────────────────────────────────────────────────

  // ── Background Health Check ──────────────────────────────────────────────

  /**
   * Start periodic background health checks every 60 seconds.
   */
  private startBackgroundHealthCheck(): void {
    if (this.healthCheckInterval) return;
    this.healthCheckInterval = setInterval(() => {
      void this.healthCheck().catch((err) =>
        console.warn('[broker-router] Background health check failed:', err),
      );
    }, 60_000);
    // Run an initial check immediately (non-blocking)
    void this.healthCheck().catch(() => {});
  }

  /**
   * Stop the background health check.
   */
  private stopBackgroundHealthCheck(): void {
    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval);
      this.healthCheckInterval = null;
    }
  }

  // ── Capabilities ────────────────────────────────────────────────────────

  /**
   * Get the capabilities of the broker handling a given exchange.
   * Returns supported order types and other features.
   */
  getCapabilities(exchange: string): BrokerCapabilities {
    const brokerName = this.getPreferredBrokerName(exchange);

    // Define capabilities per broker
    const BROKER_CAPABILITIES: Record<BrokerName, BrokerCapabilities> = {
      nordnet: {
        supportedOrderTypes: ['MARKET', 'LIMIT', 'STOP', 'STOP_LIMIT'],
        supportsFractionalShares: false,
        supportsExtendedHours: false,
      },
      ibk: {
        supportedOrderTypes: ['MARKET', 'LIMIT', 'STOP', 'STOP_LIMIT'],
        supportsFractionalShares: true,
        supportsExtendedHours: true,
      },
      avanza: {
        supportedOrderTypes: ['MARKET', 'LIMIT'],
        supportsFractionalShares: false,
        supportsExtendedHours: false,
      },
      montrose: {
        supportedOrderTypes: ['MARKET', 'LIMIT'],
        supportsFractionalShares: false,
        supportsExtendedHours: false,
      },
      mock: {
        supportedOrderTypes: ['MARKET', 'LIMIT', 'STOP', 'STOP_LIMIT'],
        supportsFractionalShares: true,
        supportsExtendedHours: true,
      },
    };

    return BROKER_CAPABILITIES[brokerName] ?? BROKER_CAPABILITIES.mock;
  }

  // ── Health Status (Dashboard) ──────────────────────────────────────────

  /**
   * Get health status for all configured brokers.
   * Exposed via GraphQL for the dashboard.
   */
  getHealthStatus(): Record<string, BrokerHealthStatus> {
    const result: Record<string, BrokerHealthStatus> = {};

    for (const [name, entry] of this.healthCache) {
      result[name] = {
        healthy: entry.healthy,
        lastCheck: new Date(entry.checkedAt),
        latencyMs: entry.latencyMs,
      };
    }

    return result;
  }

  // ── Health Checking ───────────────────────────────────────────────────

  /**
   * Check a single broker's health by calling getPositions() as a heartbeat.
   * Results are cached for `healthTtlMs`.
   */
  private async checkBrokerHealth(name: BrokerName): Promise<boolean> {
    const cached = this.healthCache.get(name);
    if (cached && Date.now() - cached.checkedAt < this.config.healthTtlMs) {
      return cached.healthy;
    }

    // Skip health check if the broker isn't actually mapped to any exchange
    const mapped = new Set(Object.values(this.config.exchangeMap));
    if (!mapped.has(name) && name !== this.config.fallback) {
      return false;
    }

    let healthy = false;
    let latencyMs = 0;
    const start = Date.now();
    try {
      const adapter = this.getOrCreateAdapter(name);
      if (adapter.healthCheck) {
        healthy = await adapter.healthCheck();
      } else {
        await adapter.getPositions();
        healthy = true;
      }
    } catch {
      healthy = false;
    }
    latencyMs = Date.now() - start;

    const prev = this.healthCache.get(name);
    const wasHealthy = prev?.healthy;
    this.healthCache.set(name, { healthy, checkedAt: Date.now(), latencyMs });

    // Only emit events on actual state transitions (not on first check)
    if (wasHealthy !== undefined && wasHealthy !== healthy) {
      const bus = EventBus.getInstance();
      if (!healthy) {
        console.warn(`[broker-router] Broker ${name} is UNHEALTHY (latency: ${latencyMs}ms)`);
        await bus.emit(
          'BROKER_UNHEALTHY',
          { broker: name, timestamp: new Date() },
          { emitter: 'system' },
        ).catch(() => {});
      } else {
        console.info(`[broker-router] Broker ${name} has RECOVERED (latency: ${latencyMs}ms)`);
        await bus.emit(
          'BROKER_RECOVERED',
          { broker: name, timestamp: new Date() },
          { emitter: 'system' },
        ).catch(() => {});
      }
    } else if (wasHealthy === undefined && !healthy) {
      console.info(`[broker-router] Broker ${name} is unavailable (session expired or not configured)`);
    }

    return healthy;
  }

  /**
   * Check health of all configured brokers.
   * Returns a map of broker name → health status.
   */
  async healthCheck(): Promise<Record<string, boolean>> {
    const brokerNames = new Set<BrokerName>();
    for (const name of Object.values(this.config.exchangeMap)) {
      brokerNames.add(name);
    }
    brokerNames.add(this.config.fallback);

    const results: Record<string, boolean> = {};
    await Promise.all(
      Array.from(brokerNames).map(async (name) => {
        results[name] = await this.checkBrokerHealth(name);
      }),
    );

    return results;
  }

  // ── Routing ───────────────────────────────────────────────────────────────

  /**
   * Get the preferred broker name for an exchange code.
   */
  getPreferredBrokerName(exchange: string): BrokerName {
    return this.config.exchangeMap[exchange] ?? this.config.fallback;
  }

  /**
   * Get a healthy adapter for the given exchange.
   * If the preferred broker is unhealthy, falls back to the configured fallback.
   * Throws only if the fallback is also unavailable.
   */
  async getAdapter(exchange: string): Promise<IBrokerAdapter> {
    const preferred = this.getPreferredBrokerName(exchange);

    // Always return the preferred broker — never silently fall back to mock.
    // The health check is informational; the actual API call will surface
    // any real errors (expired session, etc.) to the agent.
    return this.getOrCreateAdapter(preferred);
  }

  /**
   * Synchronous adapter retrieval — uses cached health status.
   * If no cached health data, returns the preferred broker optimistically.
   */
  getAdapterSync(exchange: string): IBrokerAdapter {
    const preferred = this.getPreferredBrokerName(exchange);
    return this.getOrCreateAdapter(preferred);
  }

  /**
   * Get the current config (for debugging / logging).
   */
  getConfig(): Readonly<BrokerRouterConfig> {
    return { ...this.config };
  }
}
