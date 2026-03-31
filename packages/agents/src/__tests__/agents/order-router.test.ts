/**
 * Order router agent integration tests.
 *
 * Tests the OrderRouterAdkAgent via InMemoryRunner with mocked DB
 * and BrokerRouterService. Validates exchange guessing, broker health
 * reporting, and routing display.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { OrderRouterAdkAgent } from '../../adk/agents/execution/order-router.js';
import { mockDb, mockBrokerRouter } from '../helpers/setup.js';
import { EXECUTED_ACTION_AAPL, EXECUTED_ACTION_VOLV } from '../fixtures/trading.js';

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  for await (const e of runner.runEphemeral({
    userId: 'test-user',
    newMessage: { role: 'user', parts: [{ text: 'route orders' }] },
  })) events.push(e);
  return events;
}

function extractText(events: Event[]): string {
  return events.map(e => e.content?.parts?.map(p => p.text).join('') ?? '').join(' ');
}

describe('OrderRouterAdkAgent', () => {
  let agent: OrderRouterAdkAgent;
  let runner: InMemoryRunner;
  const routerInstance = mockBrokerRouter.getInstance();

  beforeEach(() => {
    agent = new OrderRouterAdkAgent();
    runner = new InMemoryRunner({ agent, appName: 'finai-test' });

    mockDb.pendingAction.findMany.mockResolvedValue([]);
    routerInstance.healthCheck.mockResolvedValue({ mock: true });
    routerInstance.getPreferredBrokerName.mockReturnValue('mock');
  });

  it('reports broker health when no recent orders to route', async () => {
    const text = extractText(await collectEvents(runner));
    expect(text).toContain('Broker health');
    expect(text).toContain('OK');
    expect(text).not.toContain('Order routing');
  });

  it('routes AAPL to XNAS', async () => {
    mockDb.pendingAction.findMany.mockResolvedValue([EXECUTED_ACTION_AAPL]);
    routerInstance.getPreferredBrokerName.mockReturnValue('nordnet');

    const text = extractText(await collectEvents(runner));
    expect(text).toContain('AAPL');
    expect(text).toContain('nordnet');
    expect(text).toContain('XNAS');
  });

  it('routes hyphenated symbol VOLV-B to XSTO', async () => {
    mockDb.pendingAction.findMany.mockResolvedValue([EXECUTED_ACTION_VOLV]);
    routerInstance.getPreferredBrokerName.mockReturnValue('nordnet');

    const text = extractText(await collectEvents(runner));
    expect(text).toContain('VOLV-B');
    expect(text).toContain('XSTO');
  });

  it('shows broker health status', async () => {
    routerInstance.healthCheck.mockResolvedValue({ nordnet: true, ibk: false });

    const text = extractText(await collectEvents(runner));
    expect(text).toContain('nordnet: OK');
    expect(text).toContain('ibk: UNHEALTHY');
  });

  it('routes multiple actions to correct exchanges', async () => {
    mockDb.pendingAction.findMany.mockResolvedValue([EXECUTED_ACTION_AAPL, EXECUTED_ACTION_VOLV]);
    routerInstance.getPreferredBrokerName.mockReturnValue('mock');

    const text = extractText(await collectEvents(runner));
    expect(text).toContain('AAPL');
    expect(text).toContain('VOLV-B');
  });
});
