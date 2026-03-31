// ─────────────────────────────────────────────────────────────────────────────
// PortfolioRiskAgent (ADK) — monitors drawdown and total open risk
//
// Math-only agent: checks drawdown, triggers BadDayProtocol if needed.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { db } from '@finai/database';
import { EventBus } from '../../../shared/event-bus.js';
import { BadDayProtocolService } from '../../../services/bad-day-protocol-service.js';

const DEFAULT_MAX_DAILY_DRAWDOWN_PCT = 2.0;
const ALERT_THRESHOLD = 0.5;

let lastAlertedDrawdown = 0;

export class PortfolioRiskAdkAgent extends BaseAgent {
  constructor() {
    super({
      name: 'portfolio_risk',
      description: 'Monitors portfolio drawdown and triggers BadDayProtocol when needed',
    });
  }

  protected async *runAsyncImpl(
    _context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    const snapshot = await db.portfolioSnapshot.findFirst({
      orderBy: { timestamp: 'desc' },
    });

    if (!snapshot) {
      yield createEvent({
        author: this.name,
        content: { role: 'model', parts: [{ text: 'No portfolio snapshot' }] },
        turnComplete: true,
      });
      return;
    }

    const dailyLossPct = Math.abs(Math.min(0, Number(snapshot.dailyPnlPct)));

    const activeGoals = await db.tradingGoal.findMany({
      where: { status: { in: ['ACTIVE', 'APPROVED'] } },
    });

    const maxDailyDrawdown = activeGoals.reduce((max, g) => {
      const rp = g.riskParams as any;
      return Math.min(max, rp?.maxDailyDrawdownPct ?? DEFAULT_MAX_DAILY_DRAWDOWN_PCT);
    }, DEFAULT_MAX_DAILY_DRAWDOWN_PCT);

    const alerts: string[] = [];

    if (dailyLossPct >= maxDailyDrawdown) {
      if (!BadDayProtocolService.getInstance().isActive) {
        await BadDayProtocolService.getInstance().trigger(
          dailyLossPct,
          `Daily drawdown ${dailyLossPct.toFixed(2)}% exceeded limit`,
        );
        await EventBus.getInstance().emit(
          'DRAWDOWN_LIMIT_HIT',
          { drawdownPct: dailyLossPct, limit: maxDailyDrawdown },
          { emitter: 'portfolio-risk' },
        );
        await db.alertRecord.create({
          data: {
            severity: 'CRITICAL',
            title: 'Daily Drawdown Limit Hit',
            message: `Portfolio down ${dailyLossPct.toFixed(2)}% today — BadDayProtocol activated.`,
            source: 'portfolio-risk',
          },
        });
        alerts.push(`CRITICAL: Drawdown limit hit at ${dailyLossPct.toFixed(2)}%`);
      }
    } else if (
      dailyLossPct >= maxDailyDrawdown * ALERT_THRESHOLD &&
      dailyLossPct > lastAlertedDrawdown
    ) {
      lastAlertedDrawdown = dailyLossPct;
      await EventBus.getInstance().emit(
        'DRAWDOWN_ALERT',
        { drawdownPct: dailyLossPct, limit: maxDailyDrawdown },
        { emitter: 'portfolio-risk' },
      );
      await db.alertRecord.create({
        data: {
          severity: 'WARNING',
          title: 'Drawdown Alert',
          message: `Portfolio down ${dailyLossPct.toFixed(2)}% today (limit: ${maxDailyDrawdown}%)`,
          source: 'portfolio-risk',
        },
      });
      alerts.push(`WARNING: Drawdown at ${dailyLossPct.toFixed(2)}%`);
    }

    if (dailyLossPct < maxDailyDrawdown * ALERT_THRESHOLD) {
      lastAlertedDrawdown = 0;
    }

    // Max open positions check
    const openTrades = await db.trade.count({ where: { status: 'OPEN' } });
    const maxPositions = activeGoals.reduce((max, g) => {
      const rp = g.riskParams as any;
      return Math.max(max, rp?.maxOpenPositions ?? 5);
    }, 5);

    if (openTrades > maxPositions) {
      alerts.push(`WARNING: ${openTrades} open positions exceeds max ${maxPositions}`);
    }

    yield createEvent({
      author: this.name,
      content: {
        role: 'model',
        parts: [
          {
            text: JSON.stringify({
              dailyLossPct: dailyLossPct.toFixed(2),
              maxDailyDrawdown,
              badDayActive: BadDayProtocolService.getInstance().isActive,
              openPositions: openTrades,
              maxPositions,
              alerts,
            }),
          },
        ],
      },
      turnComplete: true,
    });
  }

  protected async *runLiveImpl(
    context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    yield* this.runAsyncImpl(context);
  }
}

export const portfolioRiskAgent = new PortfolioRiskAdkAgent();
