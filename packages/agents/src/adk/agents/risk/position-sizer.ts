// ─────────────────────────────────────────────────────────────────────────────
// PositionSizerAgent (ADK) — computes position size using fixed-fraction risk
//
// Math-only agent: no LLM needed.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { db } from '@finai/database';
import { EventBus } from '../../../shared/event-bus.js';
import { BadDayProtocolService } from '../../../services/bad-day-protocol-service.js';

export class PositionSizerAdkAgent extends BaseAgent {
  constructor() {
    super({
      name: 'position_sizer',
      description: 'Computes position size for confirmed signals using fixed-fraction risk',
    });
  }

  protected async *runAsyncImpl(
    _context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    // Check bad day protocol
    if (BadDayProtocolService.getInstance().isActive) {
      yield createEvent({
        author: this.name,
        content: {
          role: 'model',
          parts: [{ text: 'BadDayProtocol active — no new entries allowed' }],
        },
        turnComplete: true,
      });
      return;
    }

    // Load recently confirmed signals (last 5 min)
    const confirmedSignals = await db.signalRecord.findMany({
      where: {
        generatedAt: { gte: new Date(Date.now() - 5 * 60_000) },
        confidence: { gte: 0.6 },
        direction: { in: ['LONG', 'SHORT'] },
      },
      orderBy: { generatedAt: 'desc' },
      take: 5,
    });

    if (confirmedSignals.length === 0) {
      yield createEvent({
        author: this.name,
        content: { role: 'model', parts: [{ text: 'No confirmed signals to size' }] },
        turnComplete: true,
      });
      return;
    }

    const latestSnapshot = await db.portfolioSnapshot.findFirst({
      orderBy: { timestamp: 'desc' },
    });

    if (!latestSnapshot) {
      yield createEvent({
        author: this.name,
        content: { role: 'model', parts: [{ text: 'No portfolio snapshot available' }] },
        turnComplete: true,
      });
      return;
    }

    const portfolioValue = Number(latestSnapshot.totalValue);
    const cashBalance = Number(latestSnapshot.cashBalance);
    const results: string[] = [];

    for (const signal of confirmedSignals) {
      const entryPrice = Number(signal.entryPrice);
      const stopPrice = Number(signal.stopPrice);

      if (!entryPrice || entryPrice <= 0 || !stopPrice || stopPrice <= 0) {
        results.push(`${signal.symbol}: REJECTED — missing entry/stop price`);
        await EventBus.getInstance().emit(
          'RISK_REJECTED',
          { signal, reason: 'Missing entry or stop price' },
          { emitter: 'position-sizer', goalId: signal.goalId ?? undefined },
        );
        continue;
      }

      if (signal.direction === 'LONG' && stopPrice >= entryPrice) {
        results.push(`${signal.symbol}: REJECTED — stop above entry for LONG`);
        continue;
      }
      if (signal.direction === 'SHORT' && stopPrice <= entryPrice) {
        results.push(`${signal.symbol}: REJECTED — stop below entry for SHORT`);
        continue;
      }

      // Load goal risk params
      const goal = signal.goalId
        ? await db.tradingGoal.findUnique({ where: { id: signal.goalId } })
        : null;

      const riskParams = (goal?.riskParams as any) ?? {
        maxPositionSizePct: 10,
        stopLossPct: 2,
      };

      const riskPctDecimal = (riskParams.stopLossPct ?? 2) / 100;
      const maxPosPctDecimal = (riskParams.maxPositionSizePct ?? 10) / 100;

      const riskDollars = portfolioValue * riskPctDecimal;
      const riskPerShare = Math.abs(entryPrice - stopPrice);
      let quantity = riskDollars / riskPerShare;

      // Cap by max position size
      quantity = Math.min(quantity, (portfolioValue * maxPosPctDecimal) / entryPrice);
      // Cap by available cash
      quantity = Math.min(quantity, (cashBalance * 0.95) / entryPrice);
      quantity = Math.floor(quantity);

      if (quantity <= 0) {
        results.push(`${signal.symbol}: REJECTED — computed quantity = 0`);
        await EventBus.getInstance().emit(
          'RISK_REJECTED',
          { signal, reason: 'Computed quantity = 0' },
          { emitter: 'position-sizer', goalId: signal.goalId ?? undefined },
        );
        continue;
      }

      const approvalRiskPct = ((riskPerShare * quantity) / portfolioValue) * 100;

      const approval = {
        signal: {
          id: signal.id,
          symbol: signal.symbol,
          direction: signal.direction,
          confidence: signal.confidence,
          entryPrice,
          stopPrice,
          targetPrice: signal.targetPrice ? Number(signal.targetPrice) : undefined,
          rationale: signal.rationale,
          goalId: signal.goalId,
        },
        quantity,
        stopPrice,
        targetPrice: signal.targetPrice ? Number(signal.targetPrice) : undefined,
        riskDollars: riskPerShare * quantity,
        riskPct: approvalRiskPct,
      };

      await EventBus.getInstance().emit('RISK_APPROVED', approval, {
        emitter: 'position-sizer',
        goalId: signal.goalId ?? undefined,
      });

      results.push(
        `${signal.symbol}: APPROVED x${quantity} @ ${entryPrice} risk=${approvalRiskPct.toFixed(2)}%`,
      );
    }

    yield createEvent({
      author: this.name,
      content: {
        role: 'model',
        parts: [{ text: `Position sizing results:\n${results.join('\n')}` }],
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

export const positionSizerAgent = new PositionSizerAdkAgent();
