// ─────────────────────────────────────────────────────────────────────────────
// ADK Runner — replaces the old event-driven runner with ADK InMemoryRunner
//
// Initializes:
//   1. FinAILlm (registers with LLMRegistry)
//   2. Shared services (OrderStateManager, SymbolLockManager, etc.)
//   3. Market phase state machines
//   4. ADK Runner with root agent hierarchy
//   5. Event bridge (ADK events → EventBus → Redis)
//   6. Periodic cycle timer
// ─────────────────────────────────────────────────────────────────────────────

// Register FinAILlm before anything else
import './finai-llm.js';

import { InMemoryRunner, LoggingPlugin, toStructuredEvents } from '@google/adk';
import type { Event } from '@google/adk';
import { MarketPhaseStateMachine } from '@finai/calendar';
import { MarketDataRouter } from '@finai/market-data';
import { EventBus } from '../shared/event-bus.js';
import { OrderStateManager } from '../services/order-state-manager.js';
import { SymbolLockManager } from '../services/symbol-lock-manager.js';
import { BadDayProtocolService } from '../services/bad-day-protocol-service.js';
import { FXService } from '../services/fx-service.js';
import { rootAgent } from './agents/index.js';
import { bridgeAdkEvent } from './event-bridge.js';
import { buildCycleDebrief } from './debrief-builder.js';
import { setCurrentCycleId } from './callbacks.js';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { db } from '@finai/database';
import { BrokerRouterService } from '../services/broker-router-service.js';

const REDIS_URL = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
const CONTROL_CHANNEL = 'finai:control';
const STATUS_KEY      = 'finai:runner:status';

/** Redis clients for control (separate from EventBus connections) */
const redisPub = new Redis(REDIS_URL, { lazyConnect: true, enableOfflineQueue: false });
const redisSub = new Redis(REDIS_URL); // auto-connect + queue — needed for reliable subscribe
redisPub.on('error', (e: Error) => console.warn('[runner] Redis pub error:', e.message));
redisSub.on('error', (e: Error) => console.warn('[runner] Redis sub error:', e.message));

export interface RunnerStatus {
  running:             boolean;
  phase:               string;
  phases:              Record<string, string>;
  startedAt:           string | null;
  stoppedAt:           string | null;
  cycleCount:          number;
  lastCycleAt:         string | null;
  lastCycleDurationMs: number | null;
}

async function writeStatus(patch: Partial<RunnerStatus>): Promise<void> {
  try {
    const existing = await redisPub.get(STATUS_KEY);
    const current: RunnerStatus = existing
      ? (JSON.parse(existing) as RunnerStatus)
      : { running: false, phase: 'CLOSED', phases: {}, startedAt: null, stoppedAt: null, cycleCount: 0, lastCycleAt: null, lastCycleDurationMs: null };
    const next = { ...current, ...patch };
    await redisPub.set(STATUS_KEY, JSON.stringify(next), 'EX', 3600);
  } catch {
    // Redis optional
  }
}

const ACTIVE_EXCHANGES = (process.env['ACTIVE_EXCHANGES'] ?? 'XNYS').split(',').map(s => s.trim()) as any[];
const CYCLE_INTERVAL_MS = parseInt(
  process.env['ADK_CYCLE_MS'] ?? process.env['ORCHESTRATOR_CYCLE_MS'] ?? '300000',
  10,
); // 5 min default
const PHASE_TICK_MS = 30_000;

// Per-exchange phase tracking
const exchangePhases = new Map<string, string>();

const PHASE_PRIORITY: Record<string, number> = {
  CLOSED:             0,
  POST_MARKET:        1,
  PRE_MARKET_PREP:    2,
  MARKET_OPEN:        3,
  INTRADAY_NORMAL:    4,
  INTRADAY_VOLATILE:  5,
  POWER_HOUR:         6,
  MARKET_CRISIS:      7,
  MARKET_CLOSE:       3,
};

function getEffectivePhase(): string {
  let best = 'CLOSED';
  let bestPriority = 0;
  for (const [, phase] of exchangePhases) {
    const p = PHASE_PRIORITY[phase] ?? 0;
    if (p > bestPriority) {
      bestPriority = p;
      best = phase;
    }
  }
  return best;
}

function isAnyExchangeActive(): boolean {
  for (const [, phase] of exchangePhases) {
    if (phase !== 'CLOSED') return true;
  }
  return false;
}

function getPhasesSummary(): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [exchange, phase] of exchangePhases) {
    result[exchange] = phase;
  }
  return result;
}

let running = false;
let cycleTimer: NodeJS.Timeout | undefined;
let phaseTimer: NodeJS.Timeout | undefined;
let sessionId: string | undefined;
let cycleCount = 0;
let startedAt: string | null = null;
let controlSubscribed = false;

export async function startAgentRunner(): Promise<void> {
  console.log('[adk-runner] FinAI ADK agent system starting...');

  // ── Shared services ──────────────────────────────────────────────────────
  const bus = EventBus.getInstance();
  OrderStateManager.getInstance();
  SymbolLockManager.getInstance();
  BadDayProtocolService.getInstance(bus);
  FXService.getInstance();

  // ── Seed market data cache from symbol_registry ─────────────────────────
  try {
    const registryEntries = await db.symbolRegistry.findMany({
      where: { orderbookId: { not: null } },
      select: { symbol: true, orderbookId: true },
    });
    const entries = registryEntries
      .filter((e): e is typeof e & { orderbookId: number } => e.orderbookId !== null)
      .map(e => ({ symbol: e.symbol, orderbookId: e.orderbookId }));
    if (entries.length > 0) {
      MarketDataRouter.getInstance().seedOrderbookCache(entries);
      console.log(`[adk-runner] Seeded ${entries.length} orderbookIds from symbol_registry`);
    }
  } catch (err) {
    console.warn('[adk-runner] Failed to seed orderbookId cache:', (err as Error).message);
  }

  // ── Market phase machines (one per exchange) ─────────────────────────────
  for (const ex of ACTIVE_EXCHANGES) {
    exchangePhases.set(ex, 'CLOSED');
  }

  const machines = ACTIVE_EXCHANGES.map((exchange) => {
    const machine = new MarketPhaseStateMachine(exchange);
    machine.onTransition(async (event) => {
      exchangePhases.set(event.exchange, event.to);
      const effective = getEffectivePhase();
      const phases = getPhasesSummary();

      console.log(
        `[adk-runner] ${event.exchange}: ${event.from} -> ${event.to} (${event.reason}) | effective=${effective} | ${Object.entries(phases).map(([k, v]) => `${k}=${v}`).join(', ')}`,
      );

      void writeStatus({ phase: effective, phases });
      await bus.emit(
        event.to === 'PRE_MARKET_PREP'
          ? 'PRE_MARKET_STARTED'
          : event.to === 'MARKET_OPEN'
            ? 'MARKET_OPENED'
            : event.to === 'MARKET_CLOSE'
              ? 'MARKET_CLOSED'
              : 'MARKET_PHASE_CHANGED',
        event,
        { emitter: 'system' },
      );
    });
    return machine;
  });

  // ── ADK Runner with LoggingPlugin ────────────────────────────────────────
  // LoggingPlugin logs every: agent start/end, LLM request/response,
  // tool call/result, errors — all to console with structured format.
  // Set ADK_LOGGING=false to disable.
  const plugins = process.env['ADK_LOGGING'] !== 'false'
    ? [new LoggingPlugin('finai-logger')]
    : [];

  const runner = new InMemoryRunner({
    agent: rootAgent,
    appName: 'finai',
    plugins,
  });

  // ── Create initial session ───────────────────────────────────────────────
  const session = await runner.sessionService.createSession({
    appName: 'finai',
    userId: 'system',
  });
  sessionId = session.id;

  // ── Phase tick loop ──────────────────────────────────────────────────────
  phaseTimer = setInterval(() => {
    for (const machine of machines) {
      void machine.tick();
    }
  }, PHASE_TICK_MS);

  // Initial tick
  for (const machine of machines) await machine.tick();

  // ── Portfolio snapshot helper ────────────────────────────────────────────
  async function takePortfolioSnapshot(): Promise<void> {
    try {
      const brokerRouter = BrokerRouterService.getInstance();
      const exchanges = (process.env['ACTIVE_EXCHANGES'] ?? 'XSTO').split(',');
      const currency = process.env['SIM_CURRENCY'] ?? 'SEK';

      let snap: Awaited<ReturnType<typeof adapter.getPortfolioSnapshot>> | null = null;
      let adapter: Awaited<ReturnType<typeof brokerRouter.getAdapter>>;

      for (const exchange of exchanges) {
        try {
          adapter = await brokerRouter.getAdapter(exchange.trim());
          snap = await adapter.getPortfolioSnapshot();
          if (snap.positions.length > 0 || snap.totalValue > 0) break;
        } catch {
          continue;
        }
      }

      if (!snap) {
        adapter = await brokerRouter.getAdapter('XSTO');
        snap = await adapter!.getPortfolioSnapshot();
      }

      const prev = await db.portfolioSnapshot.findFirst({ orderBy: { timestamp: 'desc' } });
      const peakValue = prev ? Math.max(Number(prev.peakValue), snap.totalValue) : snap.totalValue;
      const drawdownPct = peakValue > 0 ? ((peakValue - snap.totalValue) / peakValue) * 100 : 0;

      await db.portfolioSnapshot.create({
        data: {
          totalValue:    snap.totalValue,
          cashBalance:   snap.cashBalance,
          investedValue: snap.investedValue,
          dailyPnl:      snap.dailyPnl,
          dailyPnlPct:   snap.dailyPnlPct,
          totalPnl:      snap.totalPnl,
          drawdownPct,
          peakValue,
          currency,
          positionsJson: snap.positions as any ?? [],
        },
      });
      console.log(`[adk-runner] Portfolio snapshot: ${snap.totalValue.toFixed(0)} ${currency} (${snap.positions.length} positions)`);
    } catch (err) {
      console.warn('[adk-runner] Portfolio snapshot failed:', (err as Error).message);
    }
  }

  // ── Main cycle function ──────────────────────────────────────────────────
  async function runCycle(): Promise<void> {
    if (!running) return;

    const cycleStart = Date.now();
    const cycleId = randomUUID();
    setCurrentCycleId(cycleId);

    const effectivePhase = getEffectivePhase();
    const phases = getPhasesSummary();
    const phaseStr = Object.entries(phases).map(([k, v]) => `${k}=${v}`).join(', ');

    console.log(`[adk-runner] Cycle starting (${phaseStr}, effective=${effectivePhase}, cycleId=${cycleId.slice(0, 8)})`);

    // Skip only if ALL exchanges are closed
    if (!isAnyExchangeActive()) {
      console.log('[adk-runner] All markets closed — skipping cycle');
      setCurrentCycleId(null);
      return;
    }

    // Take portfolio snapshot before running agents
    await takePortfolioSnapshot();

    // Build context message with per-exchange phase info
    const activeExchanges = Object.entries(phases)
      .filter(([, p]) => p !== 'CLOSED')
      .map(([ex, p]) => `${ex}: ${p}`)
      .join(', ');
    const closedExchanges = Object.entries(phases)
      .filter(([, p]) => p === 'CLOSED')
      .map(([ex]) => ex)
      .join(', ');

    const cycleMessage = [
      `[Cycle at ${new Date().toISOString().slice(11, 19)} UTC]`,
      `Active markets: ${activeExchanges || 'none'}.`,
      closedExchanges ? `Closed markets: ${closedExchanges}.` : '',
      `Effective phase: ${effectivePhase}.`,
      `Review current state and take necessary actions.`,
    ].filter(Boolean).join(' ');

    try {
      const events = runner.runAsync({
        userId: 'system',
        sessionId: sessionId!,
        newMessage: {
          role: 'user',
          parts: [{ text: cycleMessage }],
        },
        stateDelta: {
          marketPhase:    effectivePhase,
          exchangePhases: phases,
          cycleTimestamp:  new Date().toISOString(),
        },
      });

      // Process all events from the cycle
      let eventCount = 0;
      for await (const event of events) {
        bridgeAdkEvent(event);
        eventCount++;

        // Log structured events for visibility
        if (process.env['ADK_TRACE'] !== 'false') {
          for (const se of toStructuredEvents(event)) {
            const author = event.author ?? 'system';
            switch (se.type) {
              case 'tool_call':
                console.log(`[trace] ${author} → tool:${se.call.name}(${JSON.stringify(se.call.args).slice(0, 100)})`);
                break;
              case 'tool_result':
                console.log(`[trace] ${author} ← tool:${se.result.name} = ${JSON.stringify(se.result.response).slice(0, 100)}`);
                break;
              case 'thought':
                console.log(`[trace] ${author} 💭 ${se.content.slice(0, 150)}`);
                break;
              case 'content':
                console.log(`[trace] ${author} → ${se.content.slice(0, 150)}`);
                break;
              case 'error':
                console.error(`[trace] ${author} ❌ ${se.error.message}`);
                break;
              case 'finished':
                console.log(`[trace] ${author} ✓ finished`);
                break;
            }
          }
        }
      }

      const elapsed = Date.now() - cycleStart;
      cycleCount++;
      void writeStatus({ lastCycleAt: new Date().toISOString(), lastCycleDurationMs: elapsed, cycleCount });
      console.log(
        `[adk-runner] Cycle complete in ${elapsed}ms (${eventCount} events)`,
      );

      // Build and store the cycle debrief asynchronously
      void buildCycleDebrief({
        cycleNumber: cycleCount,
        cycleId,
        marketPhase: effectivePhase,
        startedAt:   new Date(cycleStart),
        completedAt: new Date(),
        durationMs:  elapsed,
      }).catch(err => console.error('[adk-runner] Debrief build error:', err));

      setCurrentCycleId(null);
    } catch (err) {
      console.error('[adk-runner] Cycle error:', err);
    }
  }

  // ── Start the cycle loop ─────────────────────────────────────────────────
  running = true;
  startedAt = new Date().toISOString();
  void writeStatus({ running: true, phase: getEffectivePhase(), phases: getPhasesSummary(), startedAt, stoppedAt: null, cycleCount });

  // Run first cycle immediately
  void runCycle();

  // Schedule subsequent cycles
  cycleTimer = setInterval(() => void runCycle(), CYCLE_INTERVAL_MS);

  // ── Listen for phase changes to trigger extra cycles ─────────────────────
  bus.on('PRE_MARKET_STARTED', () => {
    console.log('[adk-runner] Pre-market started — triggering cycle');
    void runCycle();
  });

  bus.on('MARKET_OPENED', () => {
    console.log('[adk-runner] Market opened — triggering cycle');
    void runCycle();
  });

  // ── Subscribe to control channel (once) ─────────────────────────────────
  if (!controlSubscribed) {
    controlSubscribed = true;
    void redisSub.subscribe(CONTROL_CHANNEL).catch(() => {});
    redisSub.on('message', (_channel: string, message: string) => {
      const cmd = message.trim();
      console.log(`[adk-runner] Control command received: ${cmd}`);
      if (cmd === 'stop') {
        stopAgentRunner();
      } else if (cmd === 'start') {
        if (!running) {
          void startAgentRunner();
        }
      } else if (cmd === 'restart') {
        stopAgentRunner();
        setTimeout(() => void startAgentRunner(), 1000);
      }
    });
  }

  console.log(
    `[adk-runner] ADK system ready — cycle every ${CYCLE_INTERVAL_MS / 60_000}m across ${machines.length} exchange(s)`,
  );
  console.log(
    `[adk-runner] Agent tree: ${rootAgent.subAgents.length} pipelines, ${countAgents(rootAgent)} total agents`,
  );
  console.log('[adk-runner] Ready.');
}

export function stopAgentRunner(): void {
  running = false;
  if (cycleTimer) clearInterval(cycleTimer);
  if (phaseTimer) clearInterval(phaseTimer);
  void writeStatus({ running: false, stoppedAt: new Date().toISOString() });
  console.log('[adk-runner] ADK system stopped');
}

function countAgents(agent: any): number {
  let count = 1;
  for (const sub of agent.subAgents ?? []) {
    count += countAgents(sub);
  }
  return count;
}

// Entry point — wait for manual start via dashboard (finai:control channel)
async function waitForStart(): Promise<void> {
  console.log('[adk-runner] Process ready — waiting for manual start (use dashboard or send "start" to finai:control)');
  await writeStatus({ running: false, phase: 'CLOSED', startedAt: null, stoppedAt: null, cycleCount: 0, lastCycleAt: null, lastCycleDurationMs: null });

  // Subscribe to control channel and wait for "start"
  await redisSub.subscribe(CONTROL_CHANNEL).catch(() => {
    console.warn('[adk-runner] Redis unavailable — cannot receive start command remotely');
  });

  redisSub.on('message', (_channel: string, message: string) => {
    const cmd = message.trim();
    if (cmd === 'start' && !running) {
      controlSubscribed = true; // prevent double-subscribe inside startAgentRunner
      startAgentRunner().catch((err) => console.error('[adk-runner] Start error:', err));
    } else if (cmd === 'stop') {
      stopAgentRunner();
    } else if (cmd === 'restart') {
      stopAgentRunner();
      setTimeout(() => startAgentRunner().catch(console.error), 1000);
    }
  });
}

waitForStart().catch((err) => {
  console.error('[adk-runner] Fatal startup error:', err);
  process.exit(1);
});
