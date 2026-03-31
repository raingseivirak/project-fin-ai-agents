// ─────────────────────────────────────────────────────────────────────────────
// SocialIntelligenceAgent (ADK) — assesses social sentiment and squeeze conditions
// ─────────────────────────────────────────────────────────────────────────────

import { LlmAgent, FunctionTool } from '@google/adk';
import { z } from 'zod';
import { EventBus } from '../../../shared/event-bus.js';
import { db } from '@finai/database';
import { beforeAgentCallback, afterAgentCallback } from '../../callbacks.js';

const loadScannerSymbolsTool = new FunctionTool({
  name: 'load_scanner_symbols',
  description: 'Load symbols from active watchlist and recent scanner findings',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({}) as any as any,
  execute: async () => {
    const entries = await db.watchlistEntry.findMany({
      where: { active: true },
      distinct: ['symbol'],
      take: 10,
    });
    return { symbols: entries.map((e) => ({ symbol: e.symbol, goalId: e.goalId })) };
  },
});

const emitSocialAssessmentTool = new FunctionTool({
  name: 'emit_social_assessment',
  description: 'Emit social sentiment assessment for a symbol',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    symbol: z.string(),
    socialSentiment: z.enum(['BULLISH', 'BEARISH', 'NEUTRAL']),
    retailInterest: z.enum(['HIGH', 'NORMAL', 'LOW']),
    shortRatio: z.coerce.number().min(0).max(1),
    squeezeRisk: z.enum(['HIGH', 'NORMAL', 'LOW']),
    rationale: z.string(),
    goalId: z.string().nullish(),
  }) as any,
  execute: async (input: any) => {
    if (input.shortRatio > 0.5) {
      await EventBus.getInstance().emit(
        'SHORT_RATIO_CHANGED',
        {
          symbol: input.symbol,
          shortRatio: input.shortRatio,
          previous: 0.3,
          squeezeRisk: input.squeezeRisk,
        },
        { emitter: 'social-intelligence', goalId: input.goalId },
      );
    }

    if (input.squeezeRisk === 'HIGH' && input.shortRatio > 0.4) {
      await EventBus.getInstance().emit(
        'SOCIAL_SQUEEZE_DETECTED',
        {
          symbol: input.symbol,
          shortRatio: input.shortRatio,
          retailInterest: input.retailInterest,
          sentiment: input.socialSentiment,
        },
        { emitter: 'social-intelligence', goalId: input.goalId },
      );
      return { status: 'squeeze_detected', symbol: input.symbol };
    }

    return { status: 'assessed', symbol: input.symbol, sentiment: input.socialSentiment };
  },
});

export const socialIntelligenceAgent = new LlmAgent({
  name: 'social_intelligence',
  description: 'Assesses social sentiment and short squeeze potential for symbols',
  model: 'finai/local_sentiment',
  instruction: `You assess social sentiment and squeeze potential for trading symbols.

Steps:
1. Call load_scanner_symbols to get symbols to analyze
2. For each symbol, assess:
   - Retail interest level (high/normal/low)
   - Short squeeze risk (is float heavily shorted?)
   - Sentiment trend (bullish/bearish/mixed)
   - Volatility expectations
3. Call emit_social_assessment for each symbol with your findings

Use general market knowledge. Be calibrated - don't over-estimate squeeze risk.`,
  tools: [loadScannerSymbolsTool, emitSocialAssessmentTool],
  beforeAgentCallback,
  afterAgentCallback,
});
