// ─────────────────────────────────────────────────────────────────────────────
// FundamentalAnalystAgent (ADK) — analyzes real fundamental data for symbols
//
// Uses getCompanyOverview + getFinancialFacts from the market data provider
// to get actual numbers instead of relying on LLM knowledge alone.
// ─────────────────────────────────────────────────────────────────────────────

import { LlmAgent, FunctionTool } from '@google/adk';
import { z } from 'zod';
import { db } from '@finai/database';
import { MarketDataRouter } from '@finai/market-data';
import { beforeAgentCallback, afterAgentCallback } from '../../callbacks.js';
import { isExchangeOpen } from '../../../shared/market-hours.js';

const loadAnalysisTargetsTool = new FunctionTool({
  name: 'load_analysis_targets',
  description: 'Load symbols from active goals and watchlist that need fundamental analysis',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({}) as any as any,
  execute: async () => {
    const [goals, watchlist] = await Promise.all([
      db.tradingGoal.findMany({
        where: { status: { in: ['ACTIVE', 'APPROVED'] } },
        select: { id: true, targetSymbols: true, thesis: true },
      }),
      db.watchlistEntry.findMany({
        where: { active: true },
        distinct: ['symbol'],
        select: { symbol: true, thesis: true, exchange: true },
        take: 20,
      }),
    ]);

    const now = new Date();
    const symbolMap = new Map<string, { goalId?: string; thesis: string }>();
    for (const g of goals) {
      for (const sym of g.targetSymbols) {
        symbolMap.set(sym.toUpperCase(), { goalId: g.id, thesis: g.thesis.slice(0, 200) });
      }
    }

    // Only include watchlist symbols whose exchange is currently open
    const openCount = { included: 0, skipped: 0 };
    for (const w of watchlist) {
      if (!isExchangeOpen(w.exchange, now)) {
        openCount.skipped++;
        continue;
      }
      if (!symbolMap.has(w.symbol.toUpperCase())) {
        symbolMap.set(w.symbol.toUpperCase(), { thesis: w.thesis.slice(0, 200) });
        openCount.included++;
      }
    }
    console.log(`[fundamental] Targets: ${symbolMap.size} (${openCount.included} watchlist from open markets, ${openCount.skipped} skipped from closed markets)`);

    return [...symbolMap.entries()].map(([symbol, meta]) => ({ symbol, ...meta }));
  },
});

const getCompanyDataTool = new FunctionTool({
  name: 'get_company_data',
  description: 'Fetch real fundamental data: analyst consensus, target price, PE, revenue, margins, EPS',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    symbol: z.string().describe('Ticker symbol e.g. ERIC B or NVDA'),
  }) as any,
  execute: async (input: any) => {
    const md = MarketDataRouter.getInstance();
    const symbol: string = input.symbol;

    const [overview, facts] = await Promise.all([
      md.getCompanyOverview(symbol).catch(() => null),
      md.getFinancialFacts(symbol, {
        factNames:      ['SALES', 'OPER_MGN', 'EPS_BASIC', 'EBITDA_OPER'],
        resolution:     'YEAR',
        totalValues:    4,
        totalEstimates: 2,
      }).catch(() => []),
    ]);

    // Format facts for LLM consumption
    const formattedFacts = facts.map(f => ({
      metric: f.factName,
      unit:   f.unit,
      data:   f.periods.map(p => ({
        period:     p.date.slice(0, 4),   // year only
        value:      Math.round(p.value * 100) / 100,
        isEstimate: p.isEstimate,
      })),
    }));

    return {
      symbol,
      overview: overview ? {
        companyName:   overview.companyName,
        description:   overview.description?.slice(0, 200),
        consensus:     overview.consensus,
        targetPrice:   overview.targetPrice,
        targetCurrency: overview.targetCurrency,
        pe:            overview.pe,
        divYield:      overview.divYield ? `${(overview.divYield * 100).toFixed(1)}%` : null,
        marketCapM:    overview.marketCap,
      } : null,
      financials: formattedFacts,
    };
  },
});

const saveFundamentalAnalysisTool = new FunctionTool({
  name: 'save_fundamental_analysis',
  description: 'Save the completed fundamental analysis',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    symbol:   z.string(),
    analysis: z.string().describe('The fundamental analysis text, max 500 chars'),
    goalId:   z.string().optional(),
    verdict:  z.enum(['BULLISH', 'BEARISH', 'NEUTRAL']),
  }) as any,
  execute: async (input: any) => {
    await db.alertRecord.create({
      data: {
        severity: 'INFO',
        title:    `Fundamental: ${input.symbol} — ${input.verdict}`,
        message:  input.analysis.substring(0, 500),
        symbol:   input.symbol,
        goalId:   input.goalId,
        source:   'fundamental-analyst',
      },
    });
    return { status: 'saved', symbol: input.symbol, verdict: input.verdict };
  },
});

export const fundamentalAnalystAgent = new LlmAgent({
  name: 'fundamental_analyst',
  description: 'Analyzes real fundamental data (revenue, margins, EPS, consensus) for watchlist and goal symbols',
  model: 'finai/research_analysis',
  instruction: `You are a fundamental analyst with access to real market data.

Steps:
1. Call load_analysis_targets to get symbols to analyze
2. For each symbol, call get_company_data to fetch real data:
   - Analyst consensus and target price
   - PE ratio and market cap
   - Revenue trend (SALES)
   - Operating margin (OPER_MGN)
   - EPS trajectory (EPS_BASIC)
   - EBITDA trend (EBITDA_OPER)
3. Analyze the data:
   - Is revenue growing or shrinking?
   - Are margins expanding or compressing?
   - Is EPS trending up with analyst estimates positive?
   - Is the consensus OVERWEIGHT/UNDERWEIGHT, and does it align with the data?
4. Call save_fundamental_analysis with verdict BULLISH/BEARISH/NEUTRAL and 3-4 sentence summary

Focus on what the numbers say, not general knowledge. Use isEstimate=true values as forward guidance.`,
  tools: [loadAnalysisTargetsTool, getCompanyDataTool, saveFundamentalAnalysisTool],
  beforeAgentCallback,
  afterAgentCallback,
});
