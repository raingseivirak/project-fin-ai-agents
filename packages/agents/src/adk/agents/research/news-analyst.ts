// ─────────────────────────────────────────────────────────────────────────────
// NewsAnalystAgent (ADK) — monitors and analyzes news sentiment using real
// market data feeds (Polygon, mock, etc.)
// ─────────────────────────────────────────────────────────────────────────────

import { LlmAgent, FunctionTool } from '@google/adk';
import { z } from 'zod';
import { db } from '@finai/database';
import { MarketDataRouter } from '@finai/market-data';
import type { NewsItem } from '@finai/shared-types';
import { EventBus } from '../../../shared/event-bus.js';
import { beforeAgentCallback, afterAgentCallback } from '../../callbacks.js';
import { isExchangeOpen } from '../../../shared/market-hours.js';
import { getNewsDetailTool, getSocialPulseTool, getInstrumentProfileTool } from '../../tools.js';

const fetchLiveNewsTool = new FunctionTool({
  name: 'fetch_live_news',
  description:
    'Fetch real news from market data adapter for watchlist symbols and open positions. ' +
    'Returns enriched data: headline, summary, source, newsType (PRESS_RELEASE vs NEWS), ' +
    'tags, all related instruments with symbols and price changes, and view counts.',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({}) as any as any,
  execute: async () => {
    const now = new Date();

    const [watchlistEntries, openTrades] = await Promise.all([
      db.watchlistEntry.findMany({
        where: { active: true },
        distinct: ['symbol'],
      }),
      db.trade.findMany({ where: { status: 'OPEN' }, select: { symbol: true } }),
    ]);

    const symbolSet = new Set<string>();
    for (const e of watchlistEntries) {
      if (isExchangeOpen(e.exchange, now)) {
        symbolSet.add(e.symbol.toUpperCase());
      }
    }
    for (const t of openTrades) symbolSet.add(t.symbol.toUpperCase());

    const heldSymbols = openTrades.map((t) => t.symbol.toUpperCase());
    const md = MarketDataRouter.getInstance();

    // Seed orderbookId cache
    try {
      const symbols = [...symbolSet];
      const registry = await db.symbolRegistry.findMany({
        where: { symbol: { in: symbols }, orderbookId: { not: null } },
        select: { symbol: true, orderbookId: true },
      });
      const entries = registry
        .filter((r): r is typeof r & { orderbookId: number } => r.orderbookId !== null)
        .map(r => ({ symbol: r.symbol, orderbookId: r.orderbookId }));
      if (entries.length > 0) md.seedOrderbookCache(entries);
    } catch { /* DB unavailable */ }

    // Fetch all recent news (DB-backed, already deduplicated)
    const allNews: Array<any & { isHeld: boolean }> = [];
    const seen = new Set<string>();

    // First get broad news feed to catch cross-instrument articles
    try {
      const broadNews = await md.getNews('*', 30);
      for (const item of broadNews) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        const linkedSymbols = item.symbols ?? [];
        const isHeld = linkedSymbols.some((s: string) => heldSymbols.includes(s.toUpperCase()));
        const isWatched = linkedSymbols.some((s: string) => symbolSet.has(s.toUpperCase()));
        if (isHeld || isWatched) {
          allNews.push({ ...item, isHeld });
        }
      }
    } catch { /* ignore */ }

    // Then get per-symbol news for any symbols not covered
    if (symbolSet.size > 0) {
      const symbols = [...symbolSet];
      await Promise.all(
        symbols.slice(0, 10).map(async (symbol) => {
          try {
            const items = await md.getNews(symbol, 5);
            for (const item of items) {
              if (seen.has(item.id)) continue;
              seen.add(item.id);
              allNews.push({ ...item, isHeld: heldSymbols.includes(symbol) });
            }
          } catch { /* skip */ }
        }),
      );
    }

    allNews.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());

    // Dedup against recent alerts
    const recentAlertTitles = new Set(
      (
        await db.alertRecord.findMany({
          where: {
            createdAt: { gte: new Date(Date.now() - 2 * 60 * 60_000) },
            source: 'news-analyst',
          },
          select: { message: true },
        })
      ).map((a) => a.message),
    );

    return {
      symbols: [...symbolSet],
      heldSymbols,
      totalNewsCount: allNews.length,
      news: allNews
        .filter((n) => !recentAlertTitles.has(n.headline))
        .slice(0, 30)
        .map((n: any) => ({
          id:               n.id,
          headline:         n.headline,
          summary:          n.summary ?? '',
          source:           n.source,
          newsType:         n.newsType ?? null,
          tags:             n.tags ?? [],
          allLinkedSymbols: n.symbols ?? [],
          instruments:      (n.instruments ?? []).map((i: any) => ({
            symbol:      i.symbol,
            name:        i.name,
            countryCode: i.countryCode,
            priceChange: i.development,
          })),
          views:            n.views ?? 0,
          publishedAt:      new Date(n.publishedAt).toISOString(),
          isHeldPosition:   n.isHeld,
        })),
    };
  },
});

const classifyNewsTool = new FunctionTool({
  name: 'classify_and_emit_news',
  description:
    'Classify a news headline and emit a NEWS_ALERT if bearish and urgent',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    symbol: z.string(),
    headline: z.string(),
    sentiment: z.enum(['BULLISH', 'BEARISH', 'NEUTRAL']),
    urgency: z.enum(['HIGH', 'NORMAL', 'LOW']),
    reasoning: z.string(),
  }) as any,
  execute: async (input: any) => {
    // Store as alert
    await db.alertRecord.create({
      data: {
        severity: input.urgency === 'HIGH' ? 'WARNING' : 'INFO',
        title: `News: ${input.symbol}`,
        message: input.headline,
        symbol: input.symbol,
        source: 'news-analyst',
      },
    });

    // Emit alert if bearish and urgent
    if (input.sentiment === 'BEARISH' && input.urgency === 'HIGH') {
      await EventBus.getInstance().emit(
        'NEWS_ALERT',
        {
          symbol: input.symbol,
          headline: input.headline,
          sentiment: 'BEARISH',
          urgency: 'HIGH',
          reasoning: input.reasoning,
          source: 'news-analyst',
        },
        { emitter: 'news-analyst' },
      );
      return { status: 'alerted', symbol: input.symbol };
    }

    return { status: 'logged', symbol: input.symbol, sentiment: input.sentiment };
  },
});

export const newsAnalystAgent = new LlmAgent({
  name: 'news_analyst',
  description: 'Monitors and classifies real news sentiment for watchlist symbols and held positions',
  model: 'finai/research_analysis',
  instruction: `You are a news sentiment analyst. Your job is to fetch and analyze real news for watchlist symbols and held positions.

Steps:
1. Call fetch_live_news to get enriched news data: headline, summary, source, newsType, tags, all related instruments with price changes, and view counts.

2. Triage each news item using the enriched data:
   - newsType: PRESS_RELEASE items are company-issued (earnings, M&A, regulatory filings) — treat as higher signal. NEWS items are journalist analysis — verify independently.
   - tags: Use tags (FINANCIALS, ENERGY, BUYBACKS, HEALTH_CARE, etc.) to quickly categorize sector impact.
   - instruments: Check ALL linked instruments, not just the first symbol. A single article may affect multiple stocks (e.g., a Shell buyback affects SHEL and R6C0 across exchanges).
   - views: High view count suggests market attention — prioritize these.
   - isHeldPosition: TRUE means we hold this stock. Any negative news here is urgent.

3. For articles that seem material (especially PRESS_RELEASE type, or high-views NEWS about held positions), use get_news_detail to read the full article body and deeply analyze:
   - Exact earnings figures vs estimates
   - M&A deal terms and pricing
   - Regulatory filing details
   - Dividend changes or special distributions

4. Classify each significant item: BULLISH / BEARISH / NEUTRAL with HIGH / NORMAL / LOW urgency.
   Call classify_and_emit_news for each.

5. For key symbols (especially held positions), call get_social_pulse to check Shareville discussion activity:
   - velocityRatio > 2.0 means unusual discussion volume — something is happening
   - Check notablePosts for insights from experienced users (high follower count)
   - Cross-reference: news article + high Shareville velocity = stronger signal

6. For critical signals (BEARISH + HIGH on a held position, or unusually high social velocity),
   call get_instrument_profile for a full deep-dive: company description, all recent news headlines,
   and live Shareville discussions. This gives you the complete picture to make your assessment.

7. Pay EXTRA attention to:
   - News for isHeldPosition=true symbols — any BEARISH + HIGH triggers immediate alert
   - Cross-instrument effects — if article links multiple symbols, classify for each
   - Press releases about earnings surprises, guidance changes, or insider transactions
   - Regulatory or legal risks (FDA, SEC, lawsuits)
   - High-views articles that the market is paying attention to
   - Shareville velocity spikes without corresponding news — retail knows something

If there is no significant news, summarize briefly (e.g., "No material news for watched symbols").`,
  tools: [fetchLiveNewsTool, classifyNewsTool, getNewsDetailTool, getSocialPulseTool, getInstrumentProfileTool],
  beforeAgentCallback,
  afterAgentCallback,
});
