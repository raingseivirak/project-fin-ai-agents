/**
 * Execution pipeline E2E integration test.
 *
 * Tests the sequential chain: ExecutionAgent -> OrderRouter -> SlippageMonitor.
 * Verifies data contracts between the three agents in the execution pipeline.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { ExecutionAdkAgent } from '../../adk/agents/execution/execution-agent.js';
import { OrderRouterAdkAgent } from '../../adk/agents/execution/order-router.js';
import { SlippageMonitorAdkAgent } from '../../adk/agents/execution/slippage-monitor.js';
import { BadDayProtocolService } from '../../services/bad-day-protocol-service.js';
import { SymbolLockManager } from '../../services/symbol-lock-manager.js';
import { mockDb, mockBrokerAdapter, mockBrokerRouter, mockEventBus } from '../helpers/setup.js';
import { PENDING_ENTRY_ACTION } from '../fixtures/trading.js';

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  for await (const e of runner.runEphemeral({
    userId: 'test-user',
    newMessage: { role: 'user', parts: [{ text: 'run' }] },
  })) events.push(e);
  return events;
}

function extractText(events: Event[]): string {
  return events.map(e => e.content?.parts?.map(p => p.text).join('') ?? '').join(' ');
}

describe('Execution Pipeline E2E', () => {
  const routerInstance = mockBrokerRouter.getInstance();

  beforeEach(async () => {
    const bdp = BadDayProtocolService.getInstance();
    if (bdp.isActive) await bdp.lift('test reset');

    const slm = SymbolLockManager.getInstance();
    slm.release('AAPL', slm.lockHolder('AAPL') ?? '');

    mockDb.alertRecord.findMany.mockResolvedValue([]);
    mockDb.alertRecord.create.mockResolvedValue({});
    mockDb.trade.findMany.mockResolvedValue([]);
    mockDb.trade.findFirst.mockResolvedValue(null);
    mockDb.trade.update.mockResolvedValue({});
    mockDb.pendingAction.update.mockResolvedValue({});
    routerInstance.healthCheck.mockResolvedValue({ mock: true });
    routerInstance.getPreferredBrokerName.mockReturnValue('mock');
  });

  it('execution -> order-router -> slippage-monitor chain processes an order', async () => {
    // Step 1: Run ExecutionAgent to process the pending action
    mockDb.pendingAction.findMany.mockResolvedValue([PENDING_ENTRY_ACTION]);

    const execAgent = new ExecutionAdkAgent();
    const execRunner = new InMemoryRunner({ agent: execAgent, appName: 'finai-test' });
    const execText = extractText(await collectEvents(execRunner));

    expect(execText).toContain('AAPL: Executed BUY x10');
    expect(mockBrokerAdapter.placeOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        symbol: 'AAPL',
        side: 'BUY',
        type: 'MARKET',
        quantity: 10,
      }),
    );

    // Verify ORDER_PLACED event was emitted
    const orderPlacedCall = mockEventBus.instance.emit.mock.calls.find(
      (c: any[]) => c[0] === 'ORDER_PLACED',
    );
    expect(orderPlacedCall).toBeDefined();

    // Step 2: Run OrderRouter — simulate the executed action is now in DB
    const executedAction = {
      ...PENDING_ENTRY_ACTION,
      status: 'EXECUTED',
      resolvedAt: new Date(),
    };
    mockDb.pendingAction.findMany.mockResolvedValue([executedAction]);

    const routerAgent = new OrderRouterAdkAgent();
    const routerRunner = new InMemoryRunner({ agent: routerAgent, appName: 'finai-test' });
    const routerText = extractText(await collectEvents(routerRunner));

    expect(routerText).toContain('AAPL');
    expect(routerText).toContain('XNAS');
    expect(routerText).toContain('Broker health');

    // Step 3: Run SlippageMonitor — verify it reads recent trades
    const recentTrade = {
      id: 'trade-exec-pipeline',
      symbol: 'AAPL',
      avgEntryPrice: 150.00,
      quantity: 10,
      createdAt: new Date(),
    };
    mockDb.trade.findMany.mockResolvedValue([recentTrade]);

    const slippageAgent = new SlippageMonitorAdkAgent();
    const slippageRunner = new InMemoryRunner({ agent: slippageAgent, appName: 'finai-test' });
    const slippageText = extractText(await collectEvents(slippageRunner));

    expect(slippageText).toContain('Slippage within normal bounds');

    SymbolLockManager.getInstance().release('AAPL', 'goal-1');
  });

  it('verifies data contracts: execution produces events that downstream agents can consume', async () => {
    mockDb.pendingAction.findMany.mockResolvedValue([PENDING_ENTRY_ACTION]);

    const execAgent = new ExecutionAdkAgent();
    const execRunner = new InMemoryRunner({ agent: execAgent, appName: 'finai-test' });
    await collectEvents(execRunner);

    // Verify the ORDER_PLACED event has the expected shape
    const orderEvent = mockEventBus.instance.emit.mock.calls.find(
      (c: any[]) => c[0] === 'ORDER_PLACED',
    );
    expect(orderEvent).toBeDefined();
    const eventPayload = orderEvent![1];

    // Data contract: ORDER_PLACED must contain these fields
    expect(eventPayload).toEqual(expect.objectContaining({
      symbol: 'AAPL',
      side: 'BUY',
      quantity: 10,
    }));

    // Must contain orderId from broker response
    expect(eventPayload).toHaveProperty('orderId');
    expect(typeof eventPayload.orderId).toBe('string');

    SymbolLockManager.getInstance().release('AAPL', 'goal-1');
  });
});
