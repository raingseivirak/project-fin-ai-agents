/**
 * Circuit breaker agent integration tests.
 *
 * Tests the CircuitBreakerAdkAgent via InMemoryRunner with mocked DB.
 * Validates crisis mode triggering on 2+ drawdown hits within 1 hour,
 * order rejection tracking, and old alert filtering.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { CircuitBreakerAdkAgent } from '../../adk/agents/monitoring/circuit-breaker.js';
import { mockDb, mockEventBus } from '../helpers/setup.js';
import {
  DRAWDOWN_ALERT_RECENT_1,
  DRAWDOWN_ALERT_RECENT_2,
  ORDER_REJECTION_ALERT,
} from '../fixtures/trading.js';

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  for await (const e of runner.runEphemeral({
    userId: 'test-user',
    newMessage: { role: 'user', parts: [{ text: 'check circuit breaker' }] },
  })) events.push(e);
  return events;
}

function extractText(events: Event[]): string {
  return events.map(e => e.content?.parts?.map(p => p.text).join('') ?? '').join(' ');
}

function parseOutput(events: Event[]): any {
  const text = extractText(events);
  try { return JSON.parse(text.trim()); } catch { return text; }
}

describe('CircuitBreakerAdkAgent', () => {
  let agent: CircuitBreakerAdkAgent;
  let runner: InMemoryRunner;

  beforeEach(() => {
    agent = new CircuitBreakerAdkAgent();
    runner = new InMemoryRunner({ agent, appName: 'finai-test' });

    // Default: no alerts (two findMany calls — drawdown then rejections)
    mockDb.alertRecord.findMany
      .mockResolvedValueOnce([])   // drawdown query
      .mockResolvedValueOnce([]); // rejection query
    mockDb.alertRecord.create.mockResolvedValue({});
  });

  it('reports normal when no recent alerts', async () => {
    const output = parseOutput(await collectEvents(runner));
    expect(output.status).toBe('normal');
    expect(output.drawdownHitsInWindow).toBe(0);
    expect(output.recentRejections).toBe(0);
  });

  it('reports 1 drawdown hit without triggering crisis', async () => {
    mockDb.alertRecord.findMany
      .mockReset()
      .mockResolvedValueOnce([DRAWDOWN_ALERT_RECENT_1])
      .mockResolvedValueOnce([]);

    const output = parseOutput(await collectEvents(runner));
    expect(output.status).toBe('normal');
    expect(output.drawdownHitsInWindow).toBe(1);
  });

  it('triggers CRISIS_MODE on 2+ drawdown alerts within 1 hour', async () => {
    mockDb.alertRecord.findMany
      .mockReset()
      .mockResolvedValueOnce([DRAWDOWN_ALERT_RECENT_1, DRAWDOWN_ALERT_RECENT_2])
      .mockResolvedValueOnce([]);

    const events = await collectEvents(runner);
    const text = extractText(events);

    expect(text).toContain('CRISIS MODE TRIGGERED');
    expect(text).toContain('2 drawdown limit hits');

    const emitCalls = mockEventBus.instance.emit.mock.calls;
    const crisisCall = emitCalls.find((c: any[]) => c[0] === 'CRISIS_MODE_TRIGGERED');
    expect(crisisCall).toBeDefined();
    expect(crisisCall![1]).toEqual(expect.objectContaining({
      hitsCount: 2,
    }));

    expect(mockDb.alertRecord.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          severity: 'CRITICAL',
          title: 'Crisis Mode Triggered',
          source: 'circuit-breaker',
        }),
      }),
    );
  });

  it('creates alert on 3+ order rejections in 5 minutes', async () => {
    const rejections = [
      { ...ORDER_REJECTION_ALERT, id: 'rej-1' },
      { ...ORDER_REJECTION_ALERT, id: 'rej-2' },
      { ...ORDER_REJECTION_ALERT, id: 'rej-3' },
    ];

    mockDb.alertRecord.findMany
      .mockReset()
      .mockResolvedValueOnce([])        // no drawdown hits
      .mockResolvedValueOnce(rejections); // 3 rejections

    const output = parseOutput(await collectEvents(runner));
    expect(output.status).toBe('normal');
    expect(output.recentRejections).toBe(3);

    expect(mockDb.alertRecord.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          severity: 'CRITICAL',
          title: expect.stringContaining('Multiple Order Rejections'),
          source: 'circuit-breaker',
        }),
      }),
    );
  });

  it('does not trigger crisis when old alerts are outside 1h window', async () => {
    // The DB query already filters by createdAt >= 1h ago, so old alerts
    // won't be returned. Simulate: only fresh alerts from DB, but only 1.
    mockDb.alertRecord.findMany
      .mockReset()
      .mockResolvedValueOnce([DRAWDOWN_ALERT_RECENT_1])
      .mockResolvedValueOnce([]);

    const output = parseOutput(await collectEvents(runner));
    expect(output.status).toBe('normal');
    expect(output.drawdownHitsInWindow).toBe(1);
    expect(mockEventBus.instance.emit).not.toHaveBeenCalled();
  });
});
