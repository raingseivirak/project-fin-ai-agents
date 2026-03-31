/**
 * Correlation guard agent integration tests.
 *
 * Tests the CorrelationGuardAdkAgent via InMemoryRunner with mocked DB.
 * Validates sector-based correlation detection (tech, bank, energy groups)
 * and RISK_REJECTED emission when too many correlated positions are open.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { CorrelationGuardAdkAgent } from '../../adk/agents/risk/correlation-guard.js';
import { mockDb, mockEventBus } from '../helpers/setup.js';
import {
  OPEN_TRADE_AAPL,
  OPEN_TRADE_MSFT,
  PENDING_ENTRY_NVDA,
  PENDING_ENTRY_XOM,
} from '../fixtures/trading.js';

// ── Helpers ─────────────────────────────────────────────────────────────────

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  const gen = runner.runEphemeral({
    userId:     'test-user',
    newMessage: { role: 'user', parts: [{ text: 'check correlation' }] },
  });
  for await (const event of gen) events.push(event);
  return events;
}

function extractText(events: Event[]): string {
  return events.map(e => e.content?.parts?.map(p => p.text).join('') ?? '').join(' ');
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('CorrelationGuardAdkAgent', () => {
  let agent: CorrelationGuardAdkAgent;
  let runner: InMemoryRunner;

  beforeEach(() => {
    agent = new CorrelationGuardAdkAgent();
    runner = new InMemoryRunner({ agent, appName: 'finai-test' });

    mockDb.trade.findMany.mockResolvedValue([]);
    mockDb.pendingAction.findMany.mockResolvedValue([]);
  });

  it('reports no pending entries when none exist', async () => {
    const events = await collectEvents(runner);
    const text = extractText(events);
    expect(text).toContain('No pending entries to check');
  });

  it('allows entry with 0-1 correlated open positions', async () => {
    mockDb.trade.findMany.mockResolvedValue([OPEN_TRADE_AAPL]);
    mockDb.pendingAction.findMany.mockResolvedValue([PENDING_ENTRY_NVDA]);

    const events = await collectEvents(runner);
    const text = extractText(events);

    // AAPL + NVDA are both TECH but only 1 correlated open -> below threshold of 2
    expect(text).toContain('NVDA');
    expect(text).toContain('OK');
    expect(mockEventBus.instance.emit).not.toHaveBeenCalled();
  });

  it('rejects entry when 2+ correlated tech positions are open', async () => {
    // AAPL and MSFT already open (both TECH), trying to add NVDA (also TECH)
    mockDb.trade.findMany.mockResolvedValue([OPEN_TRADE_AAPL, OPEN_TRADE_MSFT]);
    mockDb.pendingAction.findMany.mockResolvedValue([PENDING_ENTRY_NVDA]);

    const events = await collectEvents(runner);
    const text = extractText(events);

    expect(text).toContain('NVDA');
    expect(text).toContain('REJECTED');
    expect(text).toContain('correlated');

    const emitCalls = mockEventBus.instance.emit.mock.calls;
    const rejectedCall = emitCalls.find((c: any[]) => c[0] === 'RISK_REJECTED');
    expect(rejectedCall).toBeDefined();
    expect(rejectedCall![1]).toEqual(expect.objectContaining({
      symbol: 'NVDA',
      alertType: 'CORRELATION_ALERT',
    }));
    expect(rejectedCall![1].correlatedSymbols).toEqual(
      expect.arrayContaining(['AAPL', 'MSFT']),
    );
  });

  it('allows non-correlated entry (energy vs tech)', async () => {
    mockDb.trade.findMany.mockResolvedValue([OPEN_TRADE_AAPL, OPEN_TRADE_MSFT]);
    // XOM is ENERGY, not correlated with TECH
    mockDb.pendingAction.findMany.mockResolvedValue([PENDING_ENTRY_XOM]);

    const events = await collectEvents(runner);
    const text = extractText(events);

    expect(text).toContain('XOM');
    expect(text).toContain('OK');
    expect(mockEventBus.instance.emit).not.toHaveBeenCalled();
  });

  it('detects bank sector correlation', async () => {
    const jpmTrade = { ...OPEN_TRADE_AAPL, id: 'trade-jpm', symbol: 'JPM' };
    const gsTrade  = { ...OPEN_TRADE_AAPL, id: 'trade-gs',  symbol: 'GS' };
    const bacEntry = {
      ...PENDING_ENTRY_NVDA,
      id: 'pa-bac', symbol: 'BAC',
      payload: { symbol: 'BAC', side: 'BUY', orderType: 'MARKET', quantity: 50 },
    };

    mockDb.trade.findMany.mockResolvedValue([jpmTrade, gsTrade]);
    mockDb.pendingAction.findMany.mockResolvedValue([bacEntry]);

    const events = await collectEvents(runner);
    const text = extractText(events);

    expect(text).toContain('BAC');
    expect(text).toContain('REJECTED');

    const emitCalls = mockEventBus.instance.emit.mock.calls;
    const rejectedCall = emitCalls.find((c: any[]) => c[0] === 'RISK_REJECTED');
    expect(rejectedCall).toBeDefined();
    expect(rejectedCall![1].correlatedSymbols).toEqual(
      expect.arrayContaining(['JPM', 'GS']),
    );
  });
});
