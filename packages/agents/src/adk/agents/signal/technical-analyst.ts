// ─────────────────────────────────────────────────────────────────────────────
// TechnicalAnalystAgent (ADK) — computes indicators and generates signals
//
// Pure BaseAgent: fetches watchlist symbols, computes indicators in parallel,
// applies deterministic signal rules, and emits qualifying signals.
//
// Previously this was an LlmAgent that processed symbols one-at-a-time via
// multi-turn conversation (2-3 LLM calls per symbol). With 20 watchlist
// symbols that meant 40-60 LLM roundtrips taking several minutes and often
// orphaning execution past the cycle boundary.
//
// Now: zero LLM calls, all symbols in parallel, completes in seconds.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { randomUUID } from 'node:crypto';
import { MarketDataRouter } from '@finai/market-data';
import { rsi, macd, bollingerBands, vwap } from '@finai/analytics';
import type { OHLCV } from '@finai/shared-types';
import { EventBus } from '../../../shared/event-bus.js';
import { db } from '@finai/database';

const DEFAULT_TIMEFRAME = '15m' as const;
const LOOKBACK_BARS = 100;
const MIN_BARS = 30;
const MAX_SYMBOLS_PER_CYCLE = 20;

// ── Signal rules (same logic that was in the LlmAgent instruction) ────────

type Direction = 'LONG' | 'SHORT' | 'NEUTRAL';

interface IndicatorResult {
  symbol: string;
  price: number;
  rsi14: number;
  macdHistogram: number;
  bbLower: number;
  bbMid: number;
  bbUpper: number;
  vwap: number;
  recentHigh: number;
  recentLow: number;
  barCount: number;
}

interface SignalDecision {
  direction: Direction;
  confidence: number;
  rationale: string;
}

function interpretIndicators(ind: IndicatorResult): SignalDecision {
  let bullish = 0;
  let bearish = 0;
  const reasons: string[] = [];

  // RSI
  if (ind.rsi14 > 70) {
    bearish += 1;
    reasons.push(`RSI ${ind.rsi14.toFixed(0)} overbought`);
  } else if (ind.rsi14 < 30) {
    bullish += 1;
    reasons.push(`RSI ${ind.rsi14.toFixed(0)} oversold`);
  }

  // MACD histogram
  if (ind.macdHistogram > 0) {
    bullish += 1;
    reasons.push('MACD bullish');
  } else if (ind.macdHistogram < 0) {
    bearish += 1;
    reasons.push('MACD bearish');
  }

  // Bollinger Bands — price position relative to bands
  const bbRange = ind.bbUpper - ind.bbLower;
  if (bbRange > 0) {
    const bbPosition = (ind.price - ind.bbLower) / bbRange;
    if (bbPosition < 0.1) {
      bullish += 1;
      reasons.push('near BB lower (bounce zone)');
    } else if (bbPosition > 0.9) {
      bearish += 1;
      reasons.push('near BB upper (reversal zone)');
    }
  }

  // VWAP
  if (ind.price > ind.vwap * 1.002) {
    bullish += 1;
    reasons.push('above VWAP');
  } else if (ind.price < ind.vwap * 0.998) {
    bearish += 1;
    reasons.push('below VWAP');
  }

  // Determine direction and confidence
  const net = bullish - bearish;
  const total = bullish + bearish;

  if (Math.abs(net) >= 2 && total >= 3) {
    const direction: Direction = net > 0 ? 'LONG' : 'SHORT';
    const confidence = Math.min(0.9, 0.5 + Math.abs(net) * 0.1);
    return { direction, confidence, rationale: reasons.join('; ') };
  }

  return {
    direction: 'NEUTRAL',
    confidence: 0,
    rationale: reasons.length > 0
      ? `Mixed signals: ${reasons.join('; ')}`
      : 'No clear setup',
  };
}

// ── Agent ─────────────────────────────────────────────────────────────────

export class TechnicalAnalystAdkAgent extends BaseAgent {
  constructor() {
    super({
      name: 'technical_analyst',
      description: 'Computes technical indicators and generates trading signals',
    });
  }

  protected async *runAsyncImpl(
    _ctx: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    // Load symbols from active watchlist
    const watchlist = await db.watchlistEntry.findMany({
      where: { active: true },
      distinct: ['symbol'],
      take: MAX_SYMBOLS_PER_CYCLE,
      orderBy: { addedAt: 'desc' },
    });

    if (watchlist.length === 0) {
      yield this.textEvent('Technical analyst: no watchlist symbols to analyze');
      return;
    }

    const symbols = watchlist.map(e => ({
      symbol: e.symbol,
      goalId: e.goalId,
    }));

    console.log(`[technical_analyst] Analyzing ${symbols.length} symbols in parallel`);
    const t0 = Date.now();

    // Compute indicators for ALL symbols in parallel
    const md = MarketDataRouter.getInstance();
    const from = new Date(Date.now() - LOOKBACK_BARS * 15 * 60_000);

    const indicatorResults = await Promise.allSettled(
      symbols.map(async ({ symbol }) => {
        const bars = await md.getBars(symbol, DEFAULT_TIMEFRAME, from, new Date(), LOOKBACK_BARS);

        if (bars.length < MIN_BARS) {
          return { symbol, error: `Insufficient bars: ${bars.length}` };
        }

        const closes = bars.map((b: OHLCV) => b.close);
        const highs = bars.map((b: OHLCV) => b.high);
        const lows = bars.map((b: OHLCV) => b.low);

        const rsi14 = rsi(closes, 14);
        const macdResult = macd(closes, 12, 26, 9);
        const bb = bollingerBands(closes, 20, 2);
        const vwapValue = vwap(bars.map((b: OHLCV) => ({
          open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume,
        })));

        const result: IndicatorResult = {
          symbol,
          price: closes[closes.length - 1]!,
          rsi14: rsi14[rsi14.length - 1] ?? 50,
          macdHistogram: macdResult.histogram[macdResult.histogram.length - 1] ?? 0,
          bbLower: bb.lower[bb.lower.length - 1] ?? 0,
          bbMid: bb.middle[bb.middle.length - 1] ?? 0,
          bbUpper: bb.upper[bb.upper.length - 1] ?? 0,
          vwap: vwapValue,
          recentHigh: Math.max(...highs.slice(-10)),
          recentLow: Math.min(...lows.slice(-10)),
          barCount: bars.length,
        };

        return result;
      }),
    );

    // Apply signal rules and emit qualifying signals
    let signalsEmitted = 0;
    let skipped = 0;
    let errors = 0;
    const summaryLines: string[] = [];

    for (let i = 0; i < indicatorResults.length; i++) {
      const settled = indicatorResults[i]!;
      const entry = symbols[i]!;

      if (settled.status === 'rejected') {
        errors++;
        continue;
      }

      const result = settled.value;
      if ('error' in result) {
        errors++;
        continue;
      }

      const decision = interpretIndicators(result);

      if (decision.direction === 'NEUTRAL' || decision.confidence < 0.5) {
        skipped++;
        continue;
      }

      // Calculate entry/stop/target from indicators
      const range = result.recentHigh - result.recentLow;
      const atrProxy = range > 0 ? range : result.price * 0.02;

      const entryPrice = result.price;
      const stopPrice = decision.direction === 'LONG'
        ? entryPrice - atrProxy * 1.5
        : entryPrice + atrProxy * 1.5;
      const targetPrice = decision.direction === 'LONG'
        ? entryPrice + atrProxy * 2.5
        : entryPrice - atrProxy * 2.5;

      const signal = {
        id: randomUUID(),
        symbol: entry.symbol,
        direction: decision.direction,
        confidence: decision.confidence,
        timeframe: DEFAULT_TIMEFRAME,
        entryPrice,
        stopPrice,
        targetPrice,
        rationale: decision.rationale,
        technicalDetails: `RSI=${result.rsi14.toFixed(1)} MACD=${result.macdHistogram.toFixed(4)} BB=[${result.bbLower.toFixed(2)},${result.bbUpper.toFixed(2)}] VWAP=${result.vwap.toFixed(2)}`,
        indicators: {
          rsi14: result.rsi14,
          macdHistogram: result.macdHistogram,
          bbLower: result.bbLower,
          bbMid: result.bbMid,
          bbUpper: result.bbUpper,
          vwap: result.vwap,
        },
        goalId: entry.goalId,
        generatedAt: new Date(),
        expiresAt: new Date(Date.now() + 20 * 60_000),
      };

      await EventBus.getInstance().emit('SIGNAL_GENERATED', signal, {
        emitter: 'technical-analyst',
        goalId: entry.goalId ?? undefined,
      });

      signalsEmitted++;
      summaryLines.push(`  ${entry.symbol}: ${decision.direction} (${(decision.confidence * 100).toFixed(0)}%) — ${decision.rationale}`);
    }

    const elapsed = Date.now() - t0;
    console.log(
      `[technical_analyst] Complete in ${elapsed}ms — ${signalsEmitted} signals, ${skipped} neutral, ${errors} errors`,
    );

    const summary = [
      `Technical analysis: ${symbols.length} symbols analyzed in ${elapsed}ms`,
      `→ ${signalsEmitted} signals emitted, ${skipped} neutral/skipped, ${errors} errors`,
      signalsEmitted > 0 ? '\nSignals:\n' + summaryLines.join('\n') : '',
    ].filter(Boolean).join('\n');

    yield this.textEvent(summary);
  }

  protected async *runLiveImpl(
    ctx: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    yield* this.runAsyncImpl(ctx);
  }

  private textEvent(text: string): Event {
    return createEvent({
      author: this.name,
      content: { role: 'model', parts: [{ text }] },
      turnComplete: true,
    });
  }
}

export const technicalAnalystAgent = new TechnicalAnalystAdkAgent();
