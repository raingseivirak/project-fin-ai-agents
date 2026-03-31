// ─────────────────────────────────────────────────────────────────────────────
// EarningsTrackerAgent (ADK) — monitors upcoming earnings for open positions
//
// Uses getCompanyEvents from the market data provider to get real earnings
// dates instead of guessing from news headlines.
// ─────────────────────────────────────────────────────────────────────────────

import { LlmAgent, FunctionTool } from '@google/adk';
import { z } from 'zod';
import { db } from '@finai/database';
import { MarketDataRouter } from '@finai/market-data';
import { AUTO_EXECUTE_WINDOWS } from '@finai/shared-types';
import { EventBus } from '../../../shared/event-bus.js';
import { beforeAgentCallback, afterAgentCallback } from '../../callbacks.js';

const loadEarningsCalendarTool = new FunctionTool({
  name: 'load_earnings_calendar',
  description: 'Load open positions and fetch their upcoming earnings dates from the market data provider',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({}) as any as any,
  execute: async () => {
    const [trades, watchlistEntries] = await Promise.all([
      db.trade.findMany({ where: { status: 'OPEN' } }),
      db.watchlistEntry.findMany({ where: { active: true }, distinct: ['symbol'] }),
    ]);

    const symbolSet = new Set<string>();
    for (const t of trades) symbolSet.add(t.symbol.toUpperCase());
    for (const w of watchlistEntries) symbolSet.add(w.symbol.toUpperCase());

    if (symbolSet.size === 0) {
      return { symbols: [], events: [], message: 'No open positions or watchlist entries' };
    }

    const symbols = [...symbolSet];
    const md = MarketDataRouter.getInstance();

    const today    = new Date().toISOString().slice(0, 10);
    const twoWeeks = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);

    let events: Array<{
      symbol:       string;
      title:        string;
      date:         string;
      daysUntil:    number;
      projected:    boolean;
      isHeldTrade:  boolean;
      tradeId?:     string;
      goalId?:      string;
    }> = [];

    try {
      const rawEvents = await md.getCompanyEvents(symbols, {
        fromDate:   today,
        toDate:     twoWeeks,
        eventTypes: ['Quarterly', 'QuarterlyLink'],
        direction:  'Ascending',
        count:      50,
      });

      const heldSymbols = new Map(trades.map(t => [t.symbol.toUpperCase(), t]));

      for (const evt of rawEvents) {
        const ticker = md['adapter'] ? symbols.find(s => {
          // match by ticker name
          return s.toUpperCase() === evt.orderbookId?.toString() || true;
        }) ?? '' : '';

        const evtDate  = new Date(evt.date);
        const daysUntil = Math.round((evtDate.getTime() - Date.now()) / 86_400_000);
        if (daysUntil < 0) continue;

        // Find which symbol this orderbookId maps to via registry
        const registryEntry = await db.symbolRegistry.findFirst({
          where: { orderbookId: evt.orderbookId },
        });
        const symbol = registryEntry?.symbol ?? String(evt.orderbookId);

        const trade = heldSymbols.get(symbol.toUpperCase());

        events.push({
          symbol,
          title:       evt.title,
          date:        evt.date,
          daysUntil,
          projected:   evt.projected,
          isHeldTrade: !!trade,
          tradeId:     trade?.id,
          goalId:      trade?.goalId ?? undefined,
        });
      }
    } catch (err) {
      console.warn('[earnings-tracker] getCompanyEvents failed:', (err as Error).message);
      // Return what we have
    }

    // Deduplicate by symbol+date (Quarterly + QuarterlyLink often appear together)
    const seen = new Set<string>();
    events = events.filter(e => {
      const key = `${e.symbol}:${e.date}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    return { symbols, events, total: events.length };
  },
});

const flagEarningsTool = new FunctionTool({
  name: 'flag_upcoming_earnings',
  description: 'Flag a trade that has upcoming earnings and create a pending action to reduce position',
  // -expect-error Zod version mismatch with ADK bundled zod
  parameters: z.object({
    tradeId:         z.string(),
    symbol:          z.string(),
    daysUntil:       z.coerce.number(),
    currentQuantity: z.coerce.number(),
    goalId:          z.string().nullish(),
  }) as any,
  execute: async (input: any) => {
    await EventBus.getInstance().emit(
      'EARNINGS_APPROACHING',
      { symbol: input.symbol, tradeId: input.tradeId, daysUntil: input.daysUntil },
      { emitter: 'earnings-tracker', goalId: input.goalId },
    );

    const actionWindow = AUTO_EXECUTE_WINDOWS['EARNINGS_REDUCTION'];
    await db.pendingAction.create({
      data: {
        actionType:         'EARNINGS_REDUCTION',
        status:             'PENDING_USER',
        description:        `Reduce position in ${input.symbol} before earnings`,
        rationale:          `Earnings report in ${input.daysUntil} day(s). Consider reducing to manage gap risk.`,
        proposedBy:         'earnings-tracker',
        symbol:             input.symbol,
        payload: {
          tradeId:               input.tradeId,
          currentQuantity:       input.currentQuantity,
          recommendedReduction:  Math.ceil(input.currentQuantity * 0.5),
          daysUntil:             input.daysUntil,
        },
        autoExecuteWindowMs: actionWindow,
        autoExecuteAt:       new Date(Date.now() + actionWindow),
        goalId:              input.goalId,
      },
    });

    return { status: 'flagged', symbol: input.symbol, daysUntil: input.daysUntil };
  },
});

export const earningsTrackerAgent = new LlmAgent({
  name: 'earnings_tracker',
  description: 'Monitors upcoming earnings for open positions and watchlist using real event data',
  model: 'finai/research_analysis',
  instruction: `You monitor upcoming earnings for open positions and watchlist symbols.

Steps:
1. Call load_earnings_calendar to get real earnings dates from the market data provider
2. Review each event:
   - daysUntil <= 2 AND isHeldTrade=true → call flag_upcoming_earnings IMMEDIATELY
   - daysUntil <= 5 AND isHeldTrade=true → flag with a note about proximity
   - Watchlist symbols with earnings soon → mention in summary (no action needed)
3. If no events within 14 days, report all clear

Rules:
- Only flag symbols where isHeldTrade=true (open position in the trade book)
- projected=true means the date is estimated — still worth flagging if close
- Skip QuarterlyLink events (they are supplemental links, not the main report)`,
  tools: [loadEarningsCalendarTool, flagEarningsTool],
  beforeAgentCallback,
  afterAgentCallback,
});
