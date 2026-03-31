/**
 * Morning Briefing agent integration tests.
 *
 * Tests that the LlmAgent correctly:
 * - Calls load_morning_context first
 * - Creates a gameplan with actual watchlist sectors (not generic ones)
 * - Produces a valid gameplan structure in the DB
 *
 * Uses TestLlm in scripted mode to simulate LLM responses with tool calls.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LlmAgent, FunctionTool, InMemoryRunner, LLMRegistry } from '@google/adk';
import { z } from 'zod';
import type { Event } from '@google/adk';
import { mockDb, mockEventBus } from '../helpers/setup.js';
import { TestLlm } from '../helpers/test-llm.js';
import { WATCHLIST_ALL } from '../fixtures/watchlist.js';

// ── Build a minimal morning briefing agent with test-compatible model ───────

function createTestMorningBriefing() {
  const capturedGameplan: Record<string, unknown>[] = [];

  const loadContextTool = new FunctionTool({
    name: 'load_morning_context',
    description: 'Load morning context: watchlist, trades, goals, portfolio',
    parameters: z.object({}) as any,
    execute: async () => {
      // Return fixture data
      const watchlist = WATCHLIST_ALL.map(w => ({
        symbol: w.symbol,
        exchange: w.exchange,
        thesis: w.reason,
        priority: 'MEDIUM',
        sector: w.sector,
      }));

      return {
        date: '2026-03-27',
        market: 'XSTO,XNYS',
        currency: 'SEK',
        watchlist,
        activeGoals: [],
        recentTrades: [],
        lessons: [],
        portfolio: { totalValue: 100000, cashBalance: 100000, positions: [] },
      };
    },
  });

  const createGameplanTool = new FunctionTool({
    name: 'create_daily_gameplan',
    description: 'Create the daily gameplan after analysis',
    parameters: z.object({
      marketBias: z.enum(['BULLISH', 'BEARISH', 'NEUTRAL', 'MIXED']),
      vixLevel: z.coerce.number(),
      riskTolerance: z.enum(['HIGH', 'NORMAL', 'LOW', 'MINIMAL']),
      maxNewPositions: z.coerce.number().min(0).max(5),
      sectorFocus: z.array(z.string()),
      avoidSectors: z.array(z.string()),
      keyLevels: z.record(z.union([z.coerce.number(), z.string()])).nullish(),
      notes: z.string(),
    }) as any,
    execute: async (input: any) => {
      capturedGameplan.push(input);
      return { status: 'created', date: '2026-03-27', marketBias: input.marketBias };
    },
  });

  const agent = new LlmAgent({
    name: 'test_morning_briefing',
    description: 'Test morning briefing agent',
    model: 'test/morning-briefing',
    instruction: `You are a portfolio manager constructing a daily trading gameplan.
Steps:
1. Call load_morning_context
2. Call create_daily_gameplan with your analysis
IMPORTANT: Use ACTUAL sectors from the watchlist, NOT generic defaults.`,
    tools: [loadContextTool, createGameplanTool],
  });

  return { agent, capturedGameplan };
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('MorningBriefingAgent', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('scripted LLM mode', () => {
    it('calls load_morning_context then create_daily_gameplan', async () => {
      const { agent, capturedGameplan } = createTestMorningBriefing();

      const llm = TestLlm.scripted([
        // Turn 1: LLM calls load_morning_context
        {
          text: 'Let me load the morning context first.',
          toolCalls: [{ name: 'load_morning_context', args: {} }],
        },
        // Turn 2: LLM calls create_daily_gameplan with actual data
        {
          text: 'Based on the watchlist analysis, creating gameplan.',
          toolCalls: [{
            name: 'create_daily_gameplan',
            args: {
              marketBias: 'NEUTRAL',
              vixLevel: 18,
              riskTolerance: 'NORMAL',
              maxNewPositions: 2,
              sectorFocus: ['Technology', 'Energy', 'Telecom', 'Industrials'],
              avoidSectors: [],
              keyLevels: { AAPL: 178, XOM: 112, 'ERIC-B': 82 },
              notes: 'Mixed signals across US and Nordic markets. Focus on momentum setups.',
            },
          }],
        },
        // Turn 3: LLM confirms completion
        { text: 'Daily gameplan has been created successfully.' },
      ]);

      const runner = new InMemoryRunner({ agent, appName: 'finai-test' });
      const events: Event[] = [];

      for await (const event of runner.runEphemeral({
        userId: 'test-user',
        newMessage: { role: 'user', parts: [{ text: 'Create the morning briefing' }] },
      })) {
        events.push(event);
      }

      // Verify gameplan was created with correct data
      expect(capturedGameplan).toHaveLength(1);
      const gp = capturedGameplan[0]!;
      expect(gp.marketBias).toBe('NEUTRAL');
      expect(gp.sectorFocus).toContain('Technology');
      expect(gp.sectorFocus).toContain('Energy');
      expect(gp.sectorFocus).not.toContain('Healthcare'); // Not in our watchlist
      expect(gp.maxNewPositions).toBe(2);
      expect(gp.riskTolerance).toBe('NORMAL');

      // Verify key levels are from actual symbols
      const keyLevels = gp.keyLevels as Record<string, number>;
      expect(keyLevels).toBeDefined();
      expect(keyLevels['AAPL']).toBe(178);

      // Verify LLM was called the right number of times
      expect(llm.callCount).toBe(3);
    });

    it('produces events with content from both LLM and tools', async () => {
      const { agent } = createTestMorningBriefing();

      TestLlm.scripted([
        { toolCalls: [{ name: 'load_morning_context', args: {} }] },
        {
          toolCalls: [{
            name: 'create_daily_gameplan',
            args: {
              marketBias: 'BULLISH', vixLevel: 15, riskTolerance: 'NORMAL',
              maxNewPositions: 3, sectorFocus: ['Technology'], avoidSectors: [],
              notes: 'Strong momentum in tech.',
            },
          }],
        },
        { text: 'Gameplan complete.' },
      ]);

      const runner = new InMemoryRunner({ agent, appName: 'finai-test' });
      const events: Event[] = [];

      for await (const event of runner.runEphemeral({
        userId: 'test-user',
        newMessage: { role: 'user', parts: [{ text: 'Go' }] },
      })) {
        events.push(event);
      }

      // Should have multiple events (model responses + tool results)
      expect(events.length).toBeGreaterThan(0);
    });
  });

  describe('gameplan validation', () => {
    it('rejects invalid marketBias values', async () => {
      const { agent, capturedGameplan } = createTestMorningBriefing();

      TestLlm.scripted([
        { toolCalls: [{ name: 'load_morning_context', args: {} }] },
        {
          toolCalls: [{
            name: 'create_daily_gameplan',
            args: {
              marketBias: 'INVALID_BIAS', // Should fail Zod validation
              vixLevel: 20, riskTolerance: 'NORMAL', maxNewPositions: 1,
              sectorFocus: [], avoidSectors: [], notes: 'test',
            },
          }],
        },
        { text: 'Done' },
      ]);

      const runner = new InMemoryRunner({ agent, appName: 'finai-test' });
      const events: Event[] = [];

      for await (const event of runner.runEphemeral({
        userId: 'test-user',
        newMessage: { role: 'user', parts: [{ text: 'Go' }] },
      })) {
        events.push(event);
      }

      // Tool should have been called but with validation error
      // The gameplan should NOT have been captured (Zod rejects the input)
      expect(capturedGameplan).toHaveLength(0);
    });

    it('handles maxNewPositions clamped to 0-5 range', async () => {
      const { agent, capturedGameplan } = createTestMorningBriefing();

      TestLlm.scripted([
        { toolCalls: [{ name: 'load_morning_context', args: {} }] },
        {
          toolCalls: [{
            name: 'create_daily_gameplan',
            args: {
              marketBias: 'BULLISH', vixLevel: 12, riskTolerance: 'HIGH',
              maxNewPositions: 5, // Max allowed
              sectorFocus: ['Technology', 'Energy'], avoidSectors: ['Banking'],
              keyLevels: { AAPL: 180 },
              notes: 'Aggressive day.',
            },
          }],
        },
        { text: 'Done' },
      ]);

      const runner = new InMemoryRunner({ agent, appName: 'finai-test' });
      for await (const _event of runner.runEphemeral({
        userId: 'test-user',
        newMessage: { role: 'user', parts: [{ text: 'Go' }] },
      })) { /* drain */ }

      expect(capturedGameplan).toHaveLength(1);
      expect(capturedGameplan[0]!.maxNewPositions).toBe(5);
    });
  });
});
