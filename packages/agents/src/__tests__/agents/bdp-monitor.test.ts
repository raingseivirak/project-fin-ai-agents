/**
 * Bad Day Protocol monitor agent integration tests.
 *
 * Tests the BadDayProtocolAdkAgent via InMemoryRunner with mocked DB.
 * Validates goal pausing on BDP activation, goal restoration on BDP lift,
 * and idempotent state transitions.
 *
 * The module-level `pausedGoals` Set persists between tests, so tests
 * that exercise pause/restore run the full lifecycle within a single test.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRunner } from '@google/adk';
import type { Event } from '@google/adk';
import { BadDayProtocolAdkAgent } from '../../adk/agents/monitoring/bad-day-protocol.js';
import { BadDayProtocolService } from '../../services/bad-day-protocol-service.js';
import { mockDb } from '../helpers/setup.js';

async function collectEvents(runner: InMemoryRunner): Promise<Event[]> {
  const events: Event[] = [];
  for await (const e of runner.runEphemeral({
    userId: 'test-user',
    newMessage: { role: 'user', parts: [{ text: 'check bdp' }] },
  })) events.push(e);
  return events;
}

function extractText(events: Event[]): string {
  return events.map(e => e.content?.parts?.map(p => p.text).join('') ?? '').join(' ');
}

describe('BadDayProtocolAdkAgent', () => {
  let agent: BadDayProtocolAdkAgent;
  let runner: InMemoryRunner;

  beforeEach(async () => {
    agent = new BadDayProtocolAdkAgent();
    runner = new InMemoryRunner({ agent, appName: 'finai-test' });

    const bdp = BadDayProtocolService.getInstance();
    if (bdp.isActive) await bdp.lift('test reset');

    mockDb.tradingGoal.findMany.mockResolvedValue([]);
    mockDb.tradingGoal.update.mockResolvedValue({});
  });

  it('reports all clear when BDP is inactive', async () => {
    const text = extractText(await collectEvents(runner));
    expect(text).toContain('inactive');
    expect(text).toContain('all clear');
  });

  it('full lifecycle: trigger pauses goals, idempotent on re-run, lift restores, then all clear', async () => {
    // Step 1: Trigger BDP
    await BadDayProtocolService.getInstance().trigger(5.0, 'Test drawdown');

    const goals = [
      { id: 'lifecycle-goal-1', status: 'ACTIVE' },
      { id: 'lifecycle-goal-2', status: 'ACTIVE' },
    ];
    mockDb.tradingGoal.findMany.mockResolvedValue(goals);

    // Step 2: First run — pauses all active goals
    const text1 = extractText(await collectEvents(runner));
    expect(text1).toContain('paused 2 goals');
    expect(mockDb.tradingGoal.update).toHaveBeenCalledTimes(2);
    expect(mockDb.tradingGoal.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'lifecycle-goal-1' },
        data: { status: 'PAUSED' },
      }),
    );

    // Step 3: Second run — BDP still active, goals already paused (idempotent)
    mockDb.tradingGoal.update.mockClear();
    const text2 = extractText(await collectEvents(runner));
    expect(text2).toContain('2 goals paused');
    expect(mockDb.tradingGoal.update).not.toHaveBeenCalled();

    // Step 4: Lift BDP
    await BadDayProtocolService.getInstance().lift('Recovery');
    mockDb.tradingGoal.update.mockClear();

    // Step 5: Run after lift — restores goals
    const text3 = extractText(await collectEvents(runner));
    expect(text3).toContain('lifted');
    expect(text3).toContain('restored 2 goals');
    expect(mockDb.tradingGoal.update).toHaveBeenCalledTimes(2);
    expect(mockDb.tradingGoal.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'lifecycle-goal-1' },
        data: { status: 'ACTIVE' },
      }),
    );
    expect(mockDb.tradingGoal.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'lifecycle-goal-2' },
        data: { status: 'ACTIVE' },
      }),
    );

    // Step 6: Run again — all clear
    const text4 = extractText(await collectEvents(runner));
    expect(text4).toContain('inactive');
    expect(text4).toContain('all clear');
  });

  it('handles zero active goals on BDP trigger', async () => {
    await BadDayProtocolService.getInstance().trigger(3.0, 'Mild drawdown');
    mockDb.tradingGoal.findMany.mockResolvedValue([]);

    const text = extractText(await collectEvents(runner));
    expect(text).toContain('paused 0 goals');
    expect(mockDb.tradingGoal.update).not.toHaveBeenCalled();

    await BadDayProtocolService.getInstance().lift('cleanup');
  });
});
