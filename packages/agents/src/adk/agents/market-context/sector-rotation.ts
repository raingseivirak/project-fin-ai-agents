// ─────────────────────────────────────────────────────────────────────────────
// SectorRotationAgent (ADK) — analyzes sector strength/weakness
// ─────────────────────────────────────────────────────────────────────────────

import { LlmAgent, FunctionTool } from '@google/adk';
import { z } from 'zod';
import { EventBus } from '../../../shared/event-bus.js';
import { beforeAgentCallback, afterAgentCallback } from '../../callbacks.js';
import { getMarketMoversTool } from '../../tools.js';

const sectorSchema = z.object({
  sectors: z.array(
    z.object({
      sector: z.string(),
      trend: z.enum(['strong', 'weak', 'neutral']),
      rationale: z.string(),
    }),
  ),
});

const emitSectorAnalysisTool = new FunctionTool({
  name: 'emit_sector_analysis',
  description: 'Emit sector rotation analysis to the event bus',
  parameters: sectorSchema as any,
  execute: async (input: any) => {
    if (input.sectors.length > 0) {
      await EventBus.getInstance().emit(
        'MARKET_PHASE_CHANGED',
        { sectorStrength: input.sectors },
        { emitter: 'sector-rotation' },
      );
    }
    return {
      status: 'emitted',
      strong: input.sectors.filter((s: any) => s.trend === 'strong').map((s: any) => s.sector),
      weak: input.sectors.filter((s: any) => s.trend === 'weak').map((s: any) => s.sector),
    };
  },
});

export const sectorRotationAgent = new LlmAgent({
  name: 'sector_rotation',
  description: 'Analyzes which sectors are gaining or losing strength',
  model: 'finai/research_analysis',
  instruction: `You analyze sector strength and rotation using REAL market data from live feeds.

MARKET-AWARENESS:
- The cycle message tells you which markets are OPEN and which are CLOSED.
- Only call get_market_movers for markets that are currently OPEN.
- Do NOT analyze closed markets — their data is stale.

Steps:
1. Read the cycle message to determine which markets are active
2. Call get_market_movers for each OPEN market (SE, US, etc.)
3. Group the movers by sector to identify rotation patterns
4. Call emit_sector_analysis with your findings

Base your analysis on ACTUAL stock moves from open markets, not generic assumptions.`,
  tools: [getMarketMoversTool, emitSectorAnalysisTool],
  beforeAgentCallback,
  afterAgentCallback,
});
