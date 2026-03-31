// ─────────────────────────────────────────────────────────────────────────────
// MacroAnalystAgent (ADK) — assesses macro market conditions
// ─────────────────────────────────────────────────────────────────────────────

import { LlmAgent, FunctionTool } from '@google/adk';
import { z } from 'zod';
import { EventBus } from '../../../shared/event-bus.js';
import { beforeAgentCallback, afterAgentCallback } from '../../callbacks.js';
import { getMarketOverviewTool, getMarketMoversTool } from '../../tools.js';

const emitMacroAssessmentTool = new FunctionTool({
  name: 'emit_macro_assessment',
  description: 'Emit macro market assessment to the event bus for other agents to consume',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    environment: z.string().describe('Overall market environment'),
    sentiment: z.enum(['risk-on', 'risk-off', 'neutral']),
    rotations: z.string().describe('Key sector rotations or trends'),
    volatilityOutlook: z.string(),
    keyRisks: z.string(),
  }) as any,
  execute: async (input: any) => {
    await EventBus.getInstance().emit(
      'MARKET_PHASE_CHANGED',
      {
        marketEnvironment: input.environment,
        sentiment: input.sentiment,
        sectorRotations: input.rotations,
        volatilityOutlook: input.volatilityOutlook,
        keyRisks: input.keyRisks,
      },
      { emitter: 'macro-analyst' },
    );
    return { status: 'emitted', sentiment: input.sentiment };
  },
});

export const macroAnalystAgent = new LlmAgent({
  name: 'macro_analyst',
  description: 'Assesses macro market conditions including environment, sentiment, and risks',
  model: 'finai/research_analysis',
  instruction: `You are a macro market analyst with access to REAL market data via live market feeds.

MARKET-AWARENESS:
- The cycle message tells you which markets are OPEN and which are CLOSED.
- Only call get_market_overview and get_market_movers for OPEN markets.
- If the US market is open but Stockholm is closed, analyze US data only.
- If Stockholm is open but the US is closed, analyze Nordic data only.
- When both are open, analyze both and compare.

Steps:
1. Read the cycle message to determine which markets are active
2. Call get_market_overview for each open market to get real breadth data
3. Call get_market_movers for each open market to see today's movers
4. Analyze the real data to assess:
   - Overall market environment (bull/bear/range/correction/recovery)
   - Market sentiment (risk-on/risk-off/neutral)
   - Key sector rotations or trends visible from the movers
   - Volatility outlook based on breadth and move magnitudes
   - Key risks to watch
5. Call emit_macro_assessment with your findings

IMPORTANT: Base your analysis on the ACTUAL data from the tools, not generic assumptions.
Keep each section to 2-3 sentences max.`,
  tools: [getMarketOverviewTool, getMarketMoversTool, emitMacroAssessmentTool],
  beforeAgentCallback,
  afterAgentCallback,
});
