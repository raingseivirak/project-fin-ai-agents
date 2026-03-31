// ─────────────────────────────────────────────────────────────────────────────
// MarketPhaseStateMachine
//
// Transitions:
//   CLOSED
//     → PRE_MARKET_PREP  (60 min before open, or configurable)
//   PRE_MARKET_PREP
//     → MARKET_OPEN      (at regular open)
//   MARKET_OPEN
//     → INTRADAY_NORMAL  (5 min after open — opening volatility settles)
//   INTRADAY_NORMAL
//     → INTRADAY_VOLATILE  (VIX spike or circuit-breaker criteria)
//     → POWER_HOUR         (60 min before close)
//     → MARKET_CRISIS      (extreme drawdown / halt)
//   INTRADAY_VOLATILE
//     → INTRADAY_NORMAL    (volatility normalises)
//     → POWER_HOUR
//     → MARKET_CRISIS
//   MARKET_CRISIS
//     → MARKET_CLOSE       (forced at close regardless)
//   POWER_HOUR
//     → MARKET_CLOSE       (at regular close)
//   MARKET_CLOSE
//     → POST_MARKET        (immediately after close)
//   POST_MARKET
//     → CLOSED             (when after-hours ends / next morning reset)
// ─────────────────────────────────────────────────────────────────────────────

import type { ExchangeCode, MarketPhase, MarketPhaseEvent } from '@finai/shared-types';
import { TradingCalendar } from '../exchanges/trading-calendar.js';

export type PhaseTransitionCallback = (event: MarketPhaseEvent) => void | Promise<void>;

interface PhaseConfig {
  /** Minutes before open to enter PRE_MARKET_PREP */
  prepWindowMins: number;
  /** Minutes after open before MARKET_OPEN → INTRADAY_NORMAL */
  openingWindowMins: number;
  /** Minutes before close to enter POWER_HOUR */
  powerHourMins: number;
  /** VIX threshold for INTRADAY_VOLATILE */
  vixVolatileThreshold: number;
  /** VIX threshold for MARKET_CRISIS */
  vixCrisisThreshold: number;
  /** Portfolio drawdown % for MARKET_CRISIS */
  crisisDrawdownPct: number;
}

const DEFAULT_PHASE_CONFIG: PhaseConfig = {
  prepWindowMins:      60,
  openingWindowMins:   5,
  powerHourMins:       60,
  vixVolatileThreshold: 25,
  vixCrisisThreshold:   35,
  crisisDrawdownPct:    3,
};

export class MarketPhaseStateMachine {
  private exchange:  ExchangeCode;
  private calendar:  TradingCalendar;
  private config:    PhaseConfig;
  private current:   MarketPhase = 'CLOSED';
  private callbacks: PhaseTransitionCallback[] = [];

  constructor(exchange: ExchangeCode, config: Partial<PhaseConfig> = {}) {
    this.exchange = exchange;
    this.calendar = new TradingCalendar(exchange);
    this.config   = { ...DEFAULT_PHASE_CONFIG, ...config };
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  get phase(): MarketPhase {
    return this.current;
  }

  onTransition(cb: PhaseTransitionCallback): void {
    this.callbacks.push(cb);
  }

  /**
   * Tick — call this periodically (e.g. every 30s) to check for phase changes.
   * Also accepts market signals (vix, drawdownPct) to trigger crisis modes.
   */
  async tick(
    now:         Date = new Date(),
    vix?:        number,
    drawdownPct?: number
  ): Promise<MarketPhase> {
    const next = this.evaluate(now, vix, drawdownPct);
    if (next !== this.current) {
      await this.transition(next, this.reasonFor(next, vix, drawdownPct));
    }
    return this.current;
  }

  /**
   * Force a specific phase — used for manual interventions and tests.
   */
  async forcePhase(phase: MarketPhase, reason: string): Promise<void> {
    await this.transition(phase, reason);
  }

  // ── Evaluation logic ───────────────────────────────────────────────────────

  private evaluate(now: Date, vix?: number, drawdownPct?: number): MarketPhase {
    const status         = this.calendar.getSessionStatus(now);
    const minsToClose    = this.calendar.minutesToRegularClose(now);
    const minsToOpen     = this.calendar.minutesToRegularOpen(now);
    const inRegular      = status.sessionType === 'regular';
    const inAfterHours   = status.sessionType === 'after_hours';
    const inPreMarket    = status.sessionType === 'pre_market';

    // Crisis takes priority over everything except hard close
    if (
      (vix !== undefined && vix >= this.config.vixCrisisThreshold) ||
      (drawdownPct !== undefined && drawdownPct >= this.config.crisisDrawdownPct)
    ) {
      if (inRegular) return 'MARKET_CRISIS';
    }

    // Hard close — always transition out of crisis / power-hour
    if (!status.isOpen && !inAfterHours) {
      if (this.current === 'POST_MARKET' || this.current === 'MARKET_CLOSE') {
        return 'CLOSED';
      }
    }

    if (!status.isOpen) {
      // Pre-prep window
      if (minsToOpen > 0 && minsToOpen <= this.config.prepWindowMins) {
        return 'PRE_MARKET_PREP';
      }
      if (inAfterHours) return 'POST_MARKET';
      return 'CLOSED';
    }

    if (inPreMarket) return 'PRE_MARKET_PREP';

    if (inRegular) {
      // Still in opening window
      if (minsToClose > 0 && (390 - minsToClose) < this.config.openingWindowMins) {
        return 'MARKET_OPEN';
      }
      // Power hour
      if (minsToClose > 0 && minsToClose <= this.config.powerHourMins) {
        return 'POWER_HOUR';
      }
      // Volatility
      if (vix !== undefined && vix >= this.config.vixVolatileThreshold) {
        return 'INTRADAY_VOLATILE';
      }
      // Already in volatile / normalize
      if (this.current === 'INTRADAY_VOLATILE') {
        return 'INTRADAY_VOLATILE'; // stays volatile until tick drops
      }
      return 'INTRADAY_NORMAL';
    }

    // After regular close but before after-hours open
    if (this.current === 'MARKET_CLOSE' || this.current === 'POWER_HOUR') {
      return 'POST_MARKET';
    }

    return this.current; // no change
  }

  private async transition(to: MarketPhase, reason: string): Promise<void> {
    const event: MarketPhaseEvent = {
      from:      this.current,
      to,
      exchange:  this.exchange,
      reason,
      timestamp: new Date(),
    };
    this.current = to;
    for (const cb of this.callbacks) {
      await cb(event);
    }
  }

  private reasonFor(phase: MarketPhase, vix?: number, drawdownPct?: number): string {
    const vixStr      = vix        !== undefined ? ` (VIX=${vix})`           : '';
    const ddStr       = drawdownPct !== undefined ? ` (drawdown=${drawdownPct}%)` : '';
    const phaseLabels: Record<MarketPhase, string> = {
      CLOSED:             'market closed',
      PRE_MARKET_PREP:    `approaching open — pre-market prep${vixStr}`,
      MARKET_OPEN:        'market just opened — opening window',
      INTRADAY_NORMAL:    `normal intraday${vixStr}`,
      INTRADAY_VOLATILE:  `elevated volatility${vixStr}`,
      MARKET_CRISIS:      `crisis conditions${vixStr}${ddStr}`,
      POWER_HOUR:         'entering power hour',
      MARKET_CLOSE:       'market close',
      POST_MARKET:        'post-market / after-hours',
    };
    return phaseLabels[phase] ?? phase;
  }
}
