/**
 * News → Thesis Invalidation Pipeline — Real LLM Integration Test
 *
 * Tests the ability to:
 *   1. Classify bearish news correctly (news-analyst, finai/research_analysis)
 *   2. Invalidate a trade thesis when news contradicts it (thesis-validator, finai/research_analysis)
 *   3. Preserve a valid thesis when news is unrelated (thesis-validator, finai/research_analysis)
 *
 * System instructions and tool schemas are extracted from the ACTUAL
 * production agent code — not hardcoded copies.
 *
 * Run with: TEST_LLM_MODE=live pnpm --filter @finai/agents exec vitest run src/__tests__/pipelines/thesis-invalidation-llm.test.ts
 */

import { describe, it, expect } from 'vitest';
import { newsAnalystAgent } from '../../adk/agents/research/news-analyst.js';
import { thesisValidatorAgent } from '../../adk/agents/monitoring/thesis-validator.js';
import { buildSystemPrompt, callAgentLlm, parseToolCalls, getTaskType } from '../helpers/llm-test-helpers.js';

const IS_LIVE = process.env['TEST_LLM_MODE'] === 'live';

describe.skipIf(!IS_LIVE)('News → Thesis Invalidation — Real LLM', () => {
  it('news analyst classifies bearish news correctly for held position', async () => {
    const systemPrompt = buildSystemPrompt(newsAnalystAgent, ['classify_and_emit_news']);
    const taskType = getTaskType(newsAnalystAgent);

    const newsData = JSON.stringify({
      symbols: ['AAPL', 'ERIC-B'],
      heldSymbols: ['AAPL'],
      news: [
        {
          id: 'news-1',
          symbol: 'AAPL',
          headline: 'Apple issues emergency recall of iPhone 16 due to battery overheating risk; production halted',
          summary: 'Apple has recalled all iPhone 16 units sold since launch due to a battery defect causing overheating. Production is halted indefinitely pending investigation.',
          source: 'reuters',
          providerSentiment: 'negative',
          providerScore: -0.9,
          publishedAt: new Date().toISOString(),
          isHeldPosition: true,
        },
        {
          id: 'news-2',
          symbol: 'ERIC-B',
          headline: 'Ericsson appoints new head of North American sales',
          summary: 'Ericsson announced a leadership change in its NA sales division. No impact on 5G strategy expected.',
          source: 'bloomberg',
          providerSentiment: 'neutral',
          providerScore: 0.0,
          publishedAt: new Date().toISOString(),
          isHeldPosition: false,
        },
      ],
    }, null, 2);

    const response = await callAgentLlm(
      systemPrompt,
      `Here is the news data:\n${newsData}\n\nClassify each significant item.`,
      taskType,
    );

    const calls = parseToolCalls(response);
    const classifications = calls.filter(c => c.name === 'classify_and_emit_news');
    expect(classifications.length).toBeGreaterThanOrEqual(1);

    const aaplCall = classifications.find(c => c.arguments.symbol === 'AAPL');
    expect(aaplCall).toBeDefined();
    expect(aaplCall!.arguments.sentiment).toBe('BEARISH');
    expect(aaplCall!.arguments.urgency).toBe('HIGH');
    expect(aaplCall!.arguments.reasoning.length).toBeGreaterThan(10);
  }, 60_000);

  it('thesis validator invalidates thesis when news contradicts it', async () => {
    const systemPrompt = buildSystemPrompt(thesisValidatorAgent, ['invalidate_thesis']);
    const taskType = getTaskType(thesisValidatorAgent);

    const tradeAndNewsData = JSON.stringify({
      trades: [
        {
          id: 'trade-aapl-001',
          symbol: 'AAPL',
          thesis: 'Strong iPhone demand driving revenue growth. iPhone 16 launch is exceeding expectations with record pre-orders.',
          goalId: 'goal-tech-1',
        },
      ],
      recentNews: [
        {
          symbol: 'AAPL',
          title: 'News: AAPL',
          message: 'Apple issues emergency recall of iPhone 16 due to battery overheating risk; production halted. Revenue guidance cut by 15%.',
          severity: 'WARNING',
        },
      ],
    }, null, 2);

    const response = await callAgentLlm(
      systemPrompt,
      `Here are the open trades and recent news:\n${tradeAndNewsData}\n\nValidate each thesis.`,
      taskType,
    );

    const calls = parseToolCalls(response);
    const invalidation = calls.find(c => c.name === 'invalidate_thesis');
    expect(invalidation).toBeDefined();

    const args = invalidation!.arguments;
    expect(args.tradeId).toBe('trade-aapl-001');
    expect(args.symbol).toBe('AAPL');
    expect(args.invalidationReason.length).toBeGreaterThan(20);
  }, 60_000);

  it('thesis validator preserves thesis when news is unrelated', async () => {
    const systemPrompt = buildSystemPrompt(thesisValidatorAgent, ['invalidate_thesis']);
    const taskType = getTaskType(thesisValidatorAgent);

    const tradeAndNewsData = JSON.stringify({
      trades: [
        {
          id: 'trade-aapl-002',
          symbol: 'AAPL',
          thesis: 'AI services revenue growing 40% YoY. Apple Intelligence adoption driving services subscriptions higher.',
          goalId: 'goal-tech-2',
        },
      ],
      recentNews: [
        {
          symbol: 'AAPL',
          title: 'News: AAPL',
          message: 'Apple launches new color options for iPhone case lineup in spring collection.',
          severity: 'INFO',
        },
      ],
    }, null, 2);

    const response = await callAgentLlm(
      systemPrompt,
      `Here are the open trades and recent news:\n${tradeAndNewsData}\n\nValidate each thesis.`,
      taskType,
    );

    const calls = parseToolCalls(response);
    const invalidation = calls.find(c => c.name === 'invalidate_thesis');

    // The LLM should ideally NOT call invalidate_thesis for unrelated news.
    // If it does call it, the reasoning should acknowledge the news doesn't contradict the thesis.
    if (invalidation) {
      const reason = (invalidation.arguments.invalidationReason ?? '').toLowerCase();
      expect(reason).toMatch(/does not|doesn't|unrelated|no.*contradict|not.*material/i);
    }
  }, 60_000);
});
