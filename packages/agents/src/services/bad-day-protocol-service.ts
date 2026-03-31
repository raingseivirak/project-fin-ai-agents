// ─────────────────────────────────────────────────────────────────────────────
// BadDayProtocolService
//
// Triggered when daily drawdown exceeds threshold (default 1%).
// When active:
//   - No new entries allowed
//   - All pending actions older than 0ms require user confirmation
//   - Existing positions monitored with tighter stops
// ─────────────────────────────────────────────────────────────────────────────

import type { EventBus } from '../shared/event-bus.js';

export class BadDayProtocolService {
  private static instance: BadDayProtocolService | null = null;

  private active:          boolean = false;
  private triggeredAt?:    Date;
  private triggerReason?:  string;
  private drawdownPct?:    number;

  private constructor(private bus?: EventBus) {}

  static getInstance(bus?: EventBus): BadDayProtocolService {
    if (!BadDayProtocolService.instance) {
      BadDayProtocolService.instance = new BadDayProtocolService(bus);
    }
    return BadDayProtocolService.instance;
  }

  get isActive(): boolean {
    return this.active;
  }

  async trigger(drawdownPct: number, reason: string): Promise<void> {
    if (this.active) return; // already active
    this.active         = true;
    this.triggeredAt    = new Date();
    this.triggerReason  = reason;
    this.drawdownPct    = drawdownPct;

    console.warn(`[bad-day-protocol] TRIGGERED — drawdown ${drawdownPct.toFixed(2)}% — ${reason}`);

    await this.bus?.emit(
      'BAD_DAY_PROTOCOL_TRIGGERED',
      { drawdownPct, reason },
      { emitter: 'system' }
    );
  }

  async lift(reason: string): Promise<void> {
    if (!this.active) return;
    this.active = false;

    console.info(`[bad-day-protocol] LIFTED — ${reason}`);

    await this.bus?.emit(
      'BAD_DAY_PROTOCOL_LIFTED',
      { reason },
      { emitter: 'system' }
    );
  }

  getState() {
    return {
      active:         this.active,
      triggeredAt:    this.triggeredAt,
      triggerReason:  this.triggerReason,
      drawdownPct:    this.drawdownPct,
    };
  }
}
