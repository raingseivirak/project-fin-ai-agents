// ─────────────────────────────────────────────────────────────────────────────
// ScannerAgent — universe-first market scanner
//
// Phase 1 (every run): Pull universe via discovery screen (if supported),
//   score by momentum + volume + news catalyst.
// Phase 2: Run technical checks on top candidates (VWAP, volume, breakout).
// Phase 3: Upsert qualifying symbols into symbol_registry + watchlist_entries
//   so research and monitoring agents can pick them up automatically.
//
// This replaces the old "only scan watchlist" approach with a proper
// market-wide sweep that starts from scratch every cycle.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { MarketDataRouter } from '@finai/market-data';
import type { DiscoveryScreenResult } from '@finai/market-data';
import type { OHLCV } from '@finai/shared-types';
import { db } from '@finai/database';
import { TradingCalendar } from '@finai/calendar';
import type { ExchangeCode } from '@finai/shared-types';
import { EventBus } from '../../../shared/event-bus.js';

// ── Country → exchange mapping ────────────────────────────────────────────────

const COUNTRY_TO_EXCHANGE: Record<string, string> = {
  SE: 'XSTO',
  US: 'XNYS',
  DK: 'XCSE',
  FI: 'XHEL',
  NO: 'XOSL',
  GB: 'XLON',
  DE: 'XETR',
  CA: 'XTSE',
  CH: 'XSWX',
  FR: 'XPAR',
  NL: 'XAMS',
  IT: 'XMIL',
  ES: 'XMAD',
  AT: 'XWBO',
  BE: 'XBRU',
  PL: 'XWAR',
  PT: 'XLIS',
  IE: 'XDUB',
};

// ── Technical helpers ─────────────────────────────────────────────────────────

function calcVWAP(bars: OHLCV[]): number {
  let tpv = 0, vol = 0;
  for (const b of bars) {
    const tp = (b.high + b.low + b.close) / 3;
    const v  = Number(b.volume);
    tpv += tp * v;
    vol += v;
  }
  return vol > 0 ? tpv / vol : bars[bars.length - 1]?.close ?? 0;
}

function calcAverageVolume(bars: OHLCV[]): number {
  if (bars.length === 0) return 0;
  return bars.reduce((s, b) => s + Number(b.volume), 0) / bars.length;
}

function calcATR(bars: OHLCV[], period = 14): number {
  if (bars.length < 2) return bars[0] ? (bars[0].high - bars[0].low) : 0;
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const h = bars[i]!.high, l = bars[i]!.low, pc = bars[i - 1]!.close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  const n = Math.min(period, trs.length);
  return trs.slice(-n).reduce((s, v) => s + v, 0) / n;
}

// ── Setup detection ───────────────────────────────────────────────────────────

type SetupType = 'MOMENTUM' | 'UNUSUAL_VOLUME' | 'VWAP_RECLAIM' | 'BREAKOUT' | 'BREAKDOWN' | 'NEWS_CATALYST' | 'SOCIAL_SPIKE';

interface CandidateSetup {
  type:         SetupType;
  detail:       string;
  entryPrice?:  number;
  stopPrice?:   number;
  targetPrice?: number;
  urgency:      'HIGH' | 'NORMAL';
}

interface ScoredCandidate {
  instrument:   DiscoveryScreenResult;
  score:        number;
  setups:       CandidateSetup[];
  hasNews:      boolean;
  currentPrice: number;
}

// ── Agent ─────────────────────────────────────────────────────────────────────

export class ScannerAdkAgent extends BaseAgent {
  private lastScanAt   = 0;
  private readonly scanIntervalMs = 5 * 60_000; // 5 min intraday

  // Configurable limits
  private readonly universeSize      = 100; // top N from discovery screen
  private readonly technicalCheckN   = 30;  // run bars fetch on top N by screen score
  private readonly newsFetchN        = 20;  // fetch news for top N
  private readonly watchlistTopN     = 15;  // add top N to watchlist

  constructor() {
    super({
      name:        'symbol-scanner',
      description: 'Universe-first market scanner: discovery screen → technical filter → watchlist',
    });
  }

  protected async *runAsyncImpl(
    _ctx: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    const now = Date.now();
    if (now - this.lastScanAt < this.scanIntervalMs) {
      yield this.textEvent('Scanner: skipped — too soon since last scan');
      return;
    }
    this.lastScanAt = now;

    const md = MarketDataRouter.getInstance();

    // ── Load gameplan constraints ──────────────────────────────────────────────
    const today      = new Date().toISOString().slice(0, 10);
    const gameplan   = await db.dailyGameplan.findUnique({ where: { date: today } });
    const avoidSectors = new Set<string>(
      (gameplan?.avoidSectors ?? []).map(s => s.toUpperCase()),
    );
    const focusCountries = this.resolveFocusCountries(gameplan);

    if (focusCountries.length === 0) {
      yield this.textEvent('Scanner: all configured markets are closed — skipping scan');
      return;
    }

    // ── Phase 1: Universe discovery ────────────────────────────────────────────
    const allInstruments: DiscoveryScreenResult[] = [];

    for (const cc of focusCountries) {
      try {
        const results = await md.getDiscoveryScreen({
          factName:            'MKT_VAL',
          countryCode:         cc,
          additionalFactNames: ['PERFORMANCE_1D'],
        });
        allInstruments.push(...results.slice(0, this.universeSize));
      } catch (err) {
        console.warn(`[scanner] discovery screen failed for ${cc}:`, err);
      }
    }

    // Deduplicate by symbol — same stock can appear on multiple exchanges
    const seenSymbols = new Set<string>();
    const deduped: DiscoveryScreenResult[] = [];
    for (const inst of allInstruments) {
      const key = inst.symbol.toUpperCase().trim();
      if (!seenSymbols.has(key)) {
        seenSymbols.add(key);
        deduped.push(inst);
      }
    }
    allInstruments.length = 0;
    allInstruments.push(...deduped);

    if (allInstruments.length === 0) {
      // Fallback: scan existing watchlist symbols the old way
      yield this.textEvent('Scanner: discovery screen unavailable — falling back to watchlist scan');
      yield* this.fallbackWatchlistScan(md, avoidSectors);
      return;
    }

    // ── Filter by sector and existing coverage ─────────────────────────────────
    const existingWatchlist = await db.watchlistEntry.findMany({
      where: { active: true },
      select: { symbol: true },
    });
    const alreadyWatched = new Set(existingWatchlist.map(e => e.symbol.toUpperCase()));

    const symbolMeta = await db.symbolRegistry.findMany({
      where: { symbol: { in: allInstruments.map(i => i.symbol) } },
      select: { symbol: true, sector: true },
    });
    const sectorMap = new Map(symbolMeta.map(m => [m.symbol.toUpperCase(), m.sector?.toUpperCase() ?? '']));

    const candidates = allInstruments.filter(inst => {
      const sector = sectorMap.get(inst.symbol);
      if (sector && avoidSectors.has(sector)) return false;
      // Include even if already watched — may have new setup
      return true;
    });

    // ── Phase 2: Score by discovery screen metrics ─────────────────────────────
    // Sort by absolute 1D performance (both up AND down moves are interesting)
    const byMomentum = [...candidates].sort((a, b) =>
      Math.abs(b.performance1d ?? 0) - Math.abs(a.performance1d ?? 0),
    );

    // ── Phase 3: News scan for top candidates ──────────────────────────────────
    const newsCheckList = byMomentum.slice(0, this.newsFetchN);
    const newsMap = new Map<string, boolean>(); // symbol → hasRecentNews

    await Promise.allSettled(
      newsCheckList.map(async inst => {
        try {
          const news = await md.getNews(inst.symbol, 3);
          const cutoff = Date.now() - 24 * 60 * 60_000;
          const hasRecent = news.some(n => new Date(n.publishedAt).getTime() > cutoff);
          newsMap.set(inst.symbol, hasRecent);
        } catch {
          newsMap.set(inst.symbol, false);
        }
      }),
    );

    // ── Phase 3b: Social pulse check (Shareville velocity) ─────────────────────
    const socialMap = new Map<string, number | null>(); // symbol → velocityRatio

    await Promise.allSettled(
      newsCheckList.map(async inst => {
        try {
          const pulse = await (db as any).sharevillePulse.findFirst({
            where: { symbol: inst.symbol.toUpperCase() },
            orderBy: { date: 'desc' },
            select: { velocityRatio: true },
          });
          socialMap.set(inst.symbol, pulse?.velocityRatio ?? null);
        } catch {
          socialMap.set(inst.symbol, null);
        }
      }),
    );

    // ── Phase 4: Technical scan for top candidates ────────────────────────────
    const technicalList = byMomentum.slice(0, this.technicalCheckN);
    const scored: ScoredCandidate[] = [];

    await Promise.allSettled(
      technicalList.map(async inst => {
        try {
          const todayFrom = new Date(); todayFrom.setHours(0, 0, 0, 0);
          const histFrom  = new Date(Date.now() - 30 * 24 * 60 * 60_000);

          const [intraday, daily] = await Promise.all([
            md.getBars(inst.symbol, '5m', todayFrom, new Date(), 120),
            md.getBars(inst.symbol, '1d', histFrom,  new Date(), 30),
          ]);

          if (intraday.length < 5 || daily.length < 5) return;

          const latest  = intraday[intraday.length - 1]!;
          const price   = latest.close;
          const setups: CandidateSetup[] = [];
          let score     = 0;

          // Base score from discovery screen performance
          const perf1d = inst.performance1d ?? 0;
          score += Math.abs(perf1d) * 10; // 3% move = +0.3 score

          // News catalyst bonus
          const hasNews = newsMap.get(inst.symbol) ?? false;
          if (hasNews) { score += 2; }

          // Social pulse bonus (Shareville velocity anomaly)
          const velocity = socialMap.get(inst.symbol);
          if (velocity != null && velocity > 2.0) {
            score += Math.min(velocity, 5); // cap bonus at 5
            setups.push({
              type:    'SOCIAL_SPIKE',
              detail:  `Shareville velocity ${velocity.toFixed(1)}x normal`,
              urgency: velocity > 3.0 ? 'HIGH' : 'NORMAL',
            });
          }

          // ── Setup: Unusual volume ──
          const avgVol   = calcAverageVolume(daily);
          const todayVol = intraday.reduce((s, b) => s + Number(b.volume), 0);
          if (avgVol > 0 && todayVol > avgVol * 1.5) {
            const ratio = todayVol / avgVol;
            const urgency: 'HIGH' | 'NORMAL' = ratio > 3 ? 'HIGH' : 'NORMAL';
            score += urgency === 'HIGH' ? 3 : 1.5;
            setups.push({
              type:    'UNUSUAL_VOLUME',
              detail:  `${ratio.toFixed(1)}x avg daily volume`,
              urgency,
            });
          }

          // ── Setup: VWAP reclaim (bullish) ──
          if (intraday.length >= 3 && perf1d > 0) {
            const vwap      = calcVWAP(intraday);
            const prev2     = intraday[intraday.length - 3]!.close;
            const prev1     = intraday[intraday.length - 2]!.close;
            if (prev2 < vwap && prev1 < vwap && price > vwap) {
              const stop   = vwap * 0.995;
              const target = price + (price - stop) * 2;
              score += 2.5;
              setups.push({
                type:        'VWAP_RECLAIM',
                detail:      `VWAP reclaim at ${vwap.toFixed(2)}`,
                entryPrice:  price,
                stopPrice:   stop,
                targetPrice: target,
                urgency:     'NORMAL',
              });
            }
          }

          // ── Setup: 5-day breakout (bullish) ──
          const recent5d    = daily.slice(-6, -1);
          const recentHigh  = Math.max(...recent5d.map(b => b.high));
          const recentLow   = Math.min(...recent5d.map(b => b.low));
          if (price > recentHigh && perf1d > 0.01) {
            const stop   = recentHigh * 0.99;
            const target = price + (price - stop) * 2.5;
            score += 3;
            setups.push({
              type:        'BREAKOUT',
              detail:      `Above 5-day high ${recentHigh.toFixed(2)} (+${(perf1d * 100).toFixed(1)}%)`,
              entryPrice:  price,
              stopPrice:   stop,
              targetPrice: target,
              urgency:     'HIGH',
            });
          }

          // ── Setup: 5-day breakdown (bearish) ──
          if (price < recentLow && perf1d < -0.01) {
            const stop   = recentLow * 1.01;
            const target = price - (stop - price) * 2.5;
            score += 3;
            setups.push({
              type:        'BREAKDOWN',
              detail:      `Below 5-day low ${recentLow.toFixed(2)} (${(perf1d * 100).toFixed(1)}%)`,
              entryPrice:  price,
              stopPrice:   stop,
              targetPrice: target,
              urgency:     'HIGH',
            });
          }

          // ── Setup: Pure momentum (strong move, no pattern needed) ──
          if (Math.abs(perf1d) > 0.03 && setups.length === 0) {
            const atr = calcATR(daily);
            const stop   = perf1d > 0 ? price - atr * 1.5 : price + atr * 1.5;
            const target = perf1d > 0 ? price + atr * 3   : price - atr * 3;
            score += 1;
            setups.push({
              type:        'MOMENTUM',
              detail:      `${perf1d > 0 ? '+' : ''}${(perf1d * 100).toFixed(1)}% today`,
              entryPrice:  price,
              stopPrice:   stop,
              targetPrice: target,
              urgency:     Math.abs(perf1d) > 0.05 ? 'HIGH' : 'NORMAL',
            });
          }

          // ── Setup: News catalyst alone ──
          if (hasNews && setups.length === 0) {
            setups.push({ type: 'NEWS_CATALYST', detail: 'Breaking news in last 24h', urgency: 'NORMAL' });
          }

          if (setups.length > 0 || score > 1) {
            scored.push({ instrument: inst, score, setups, hasNews, currentPrice: price });
          }
        } catch {
          // Skip — instrument may not be available or market closed
        }
      }),
    );

    // ── Sort by score, take top N ──────────────────────────────────────────────
    scored.sort((a, b) => b.score - a.score);
    const topCandidates = scored.slice(0, this.watchlistTopN);

    // ── Phase 5: Upsert into symbol_registry + watchlist_entries ──────────────
    let added = 0;
    let updated = 0;

    for (const candidate of topCandidates) {
      const { instrument, setups, currentPrice } = candidate;
      const exchange = COUNTRY_TO_EXCHANGE[instrument.countryCode] ?? 'UNKNOWN';

      // Upsert symbol_registry (instrument metadata)
      await db.symbolRegistry.upsert({
        where:  { symbol: instrument.symbol },
        create: {
          symbol:      instrument.symbol,
          name:        instrument.name,
          exchange,
          currency:    instrument.countryCode === 'SE' ? 'SEK' :
                       instrument.countryCode === 'US' ? 'USD' : 'EUR',
          orderbookId: instrument.orderbookId,
        },
        update: { orderbookId: instrument.orderbookId, name: instrument.name },
      }).catch(() => { /* ignore constraint errors */ });

      // Pick the best setup for entry levels
      const bestSetup = setups.find(s => s.entryPrice) ?? setups[0];
      const thesis    = this.buildThesis(candidate);
      const trigger   = setups.map(s => s.type).join(' + ');
      const priority  = setups.some(s => s.urgency === 'HIGH') ? 'HIGH' : 'MEDIUM';

      // Upsert into watchlist — find by symbol+active to prevent duplicates
      const existing = await db.watchlistEntry.findFirst({
        where: { symbol: instrument.symbol, active: true },
      });

      if (existing) {
        await db.watchlistEntry.update({
          where: { id: existing.id },
          data:  {
            thesis,
            entryTrigger: trigger,
            exchange,
            ...(bestSetup?.entryPrice  ? { entryPrice:  bestSetup.entryPrice  } : {}),
            ...(bestSetup?.stopPrice   ? { stopPrice:   bestSetup.stopPrice   } : {}),
            ...(bestSetup?.targetPrice ? { targetPrice: bestSetup.targetPrice } : {}),
            priority,
          },
        });
        updated++;
      } else {
        // Double-check no other row was inserted concurrently
        const dupeCheck = await db.watchlistEntry.count({
          where: { symbol: instrument.symbol, active: true },
        });
        if (dupeCheck > 0) { updated++; continue; }

        await db.watchlistEntry.create({
          data: {
            symbol:       instrument.symbol,
            exchange,
            thesis,
            entryTrigger: trigger,
            entryPrice:   bestSetup?.entryPrice   ?? null,
            stopPrice:    bestSetup?.stopPrice    ?? null,
            targetPrice:  bestSetup?.targetPrice  ?? null,
            priority,
            active:       true,
          },
        });
        added++;
      }

      // Emit SCAN_ALERT for each qualifying setup
      for (const setup of setups) {
        await EventBus.getInstance().emit(
          'SCAN_ALERT',
          {
            symbol:       instrument.symbol,
            name:         instrument.name,
            trigger:      setup.type,
            urgency:      setup.urgency,
            detail:       setup.detail,
            currentPrice,
            performance1d: instrument.performance1d,
            hasNews:      candidate.hasNews,
            score:        candidate.score,
            scannedAt:    new Date().toISOString(),
          },
          { emitter: 'symbol-scanner' },
        );
      }
    }

    // ── Deactivate stale entries (not seen in last 3 scans) ────────────────────
    const cutoff = new Date(Date.now() - 3 * this.scanIntervalMs);
    const topSymbols = new Set(topCandidates.map(c => c.instrument.symbol));

    // Only deactivate scanner-sourced entries (no goalId) that dropped out
    await db.watchlistEntry.updateMany({
      where: {
        goalId:  null,
        active:  true,
        addedAt: { lt: cutoff },
        symbol:  { notIn: Array.from(topSymbols) },
      },
      data: { active: false, removedAt: new Date() },
    });

    const summary = [
      `Scanner: ${allInstruments.length} instruments screened`,
      `→ ${scored.length} with setups`,
      `→ ${topCandidates.length} added/updated in watchlist (${added} new, ${updated} refreshed)`,
      topCandidates.length > 0
        ? '\nTop picks:\n' + topCandidates.slice(0, 5).map(c =>
            `  ${c.instrument.symbol} (${c.instrument.name}) — ${c.setups.map(s => s.type).join(', ')} — score ${c.score.toFixed(1)}`
          ).join('\n')
        : '',
    ].join(' ');

    yield this.textEvent(summary);
  }

  // ── Fallback: scan existing watchlist symbols (old behaviour) ─────────────

  private async *fallbackWatchlistScan(
    md: MarketDataRouter,
    avoidSectors: Set<string>,
  ): AsyncGenerator<Event, void, void> {
    const watchlist = await db.watchlistEntry.findMany({
      where: { active: true },
      distinct: ['symbol'],
    });
    if (watchlist.length === 0) {
      yield this.textEvent('Scanner: no watchlist symbols to scan');
      return;
    }

    const symbolMeta = await db.symbolRegistry.findMany({
      where: { symbol: { in: watchlist.map(e => e.symbol) } },
      select: { symbol: true, sector: true },
    });
    const sectorMap = new Map(symbolMeta.map(m => [m.symbol.toUpperCase(), m.sector?.toUpperCase() ?? '']));

    const results: string[] = [];

    for (const entry of watchlist) {
      const sym = entry.symbol.toUpperCase();
      if (avoidSectors.has(sectorMap.get(sym) ?? '')) continue;
      try {
        const todayFrom = new Date(); todayFrom.setHours(0, 0, 0, 0);
        const histFrom  = new Date(Date.now() - 20 * 24 * 60 * 60_000);
        const [today5m, hist1d] = await Promise.all([
          md.getBars(sym, '5m', todayFrom, new Date(), 100),
          md.getBars(sym, '1d', histFrom,  new Date(), 20),
        ]);
        if (today5m.length < 5 || hist1d.length < 5) continue;

        const price   = today5m[today5m.length - 1]!.close;
        const avgVol  = calcAverageVolume(hist1d);
        const todVol  = today5m.reduce((s, b) => s + Number(b.volume), 0);

        if (avgVol > 0 && todVol > avgVol * 2) {
          results.push(`${sym}: UNUSUAL_VOLUME (${(todVol / avgVol).toFixed(1)}x)`);
          await EventBus.getInstance().emit('SCAN_ALERT',
            { symbol: sym, trigger: 'UNUSUAL_VOLUME', urgency: 'NORMAL', currentPrice: price, scannedAt: new Date().toISOString() },
            { emitter: 'symbol-scanner' },
          );
        }
      } catch { /* skip */ }
    }

    yield this.textEvent(results.length > 0
      ? `Fallback scan: ${results.join(', ')}`
      : `Fallback scan: ${watchlist.length} symbols checked — no alerts`);
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private resolveFocusCountries(gameplan: unknown): string[] {
    const gp = gameplan as { focusExchanges?: string[] } | null;
    const exchangeToCountry: Record<string, string> = {
      XSTO: 'SE', XNGM: 'SE', XNYS: 'US', XNAS: 'US', XLON: 'GB',
      XCSE: 'DK', XHEL: 'FI', XOSL: 'NO', XETR: 'DE',
      XTSE: 'CA', XSWX: 'CH', XPAR: 'FR', XAMS: 'NL', XMIL: 'IT',
      XMAD: 'ES', XWBO: 'AT', XBRU: 'BE', XWAR: 'PL', XLIS: 'PT', XDUB: 'IE',
    };

    // Determine which exchanges are configured
    let exchanges: string[];
    if (gp?.focusExchanges?.length) {
      exchanges = gp.focusExchanges;
    } else {
      exchanges = (process.env['ACTIVE_EXCHANGES'] ?? 'XSTO').split(',').map(e => e.trim());
    }

    // Filter to only exchanges that are currently open or in pre-market
    const now = new Date();
    const openExchanges: string[] = [];
    const closedExchanges: string[] = [];

    for (const ex of exchanges) {
      try {
        const cal = new TradingCalendar(ex as ExchangeCode);
        const status = cal.getSessionStatus(now);
        if (status.isOpen || status.sessionType === 'pre_market') {
          openExchanges.push(ex);
        } else {
          closedExchanges.push(ex);
        }
      } catch {
        openExchanges.push(ex);
      }
    }

    if (closedExchanges.length > 0) {
      console.log(`[scanner] Skipping closed markets: ${closedExchanges.join(', ')}`);
    }
    if (openExchanges.length > 0) {
      console.log(`[scanner] Scanning open markets: ${openExchanges.join(', ')}`);
    }

    // Only scan open exchanges
    const countries = [...new Set(openExchanges.map(e => exchangeToCountry[e] ?? 'SE'))];

    if (countries.length === 0) {
      console.log('[scanner] No markets open — skipping scan');
    }

    return countries;
  }

  private buildThesis(c: ScoredCandidate): string {
    const parts: string[] = [];
    if (c.instrument.performance1d) {
      parts.push(`${c.instrument.performance1d > 0 ? '+' : ''}${(c.instrument.performance1d * 100).toFixed(1)}% today`);
    }
    if (c.hasNews) parts.push('news catalyst');
    parts.push(...c.setups.map(s => s.detail));
    return `Universe scan: ${parts.join(', ')}`;
  }

  private textEvent(text: string): Event {
    return createEvent({
      author: this.name,
      content: { role: 'model', parts: [{ text }] },
      turnComplete: true,
    });
  }

  protected async *runLiveImpl(ctx: InvocationContext): AsyncGenerator<Event, void, void> {
    yield* this.runAsyncImpl(ctx);
  }
}

export const scannerAgent = new ScannerAdkAgent();
