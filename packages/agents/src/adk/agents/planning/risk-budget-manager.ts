// ─────────────────────────────────────────────────────────────────────────────
// RiskBudgetManagerAgent (ADK) — allocates risk budget across goals
//
// Math-only agent: extends ADK BaseAgent, no LLM needed.
// Computes total risk exposure and emits DRAWDOWN_ALERT if exceeded.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseAgent, createEvent } from '@google/adk';
import type { InvocationContext, Event } from '@google/adk';
import { db } from '@finai/database';
import { EventBus } from '../../../shared/event-bus.js';

export class RiskBudgetManagerAdkAgent extends BaseAgent {
  constructor() {
    super({ name: 'risk_budget_manager', description: 'Allocates risk budget across goals' });
  }

  protected async *runAsyncImpl(
    _context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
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
    const maxRiskAllowedPct = 5;
    const maxRiskAmount = portfolioValue * (maxRiskAllowedPct / 100);

    const activeGoals = await db.tradingGoal.findMany({
      where: { status: 'ACTIVE' },
    });

    if (activeGoals.length === 0) {
      yield createEvent({
        author: this.name,
        content: { role: 'model', parts: [{ text: 'No active goals to assess' }] },
        turnComplete: true,
      });
      return;
    }

    let totalRiskExposure = 0;
    const goalRisks: Array<{ goalId: string; riskAmount: number }> = [];

    for (const goal of activeGoals) {
      const trades = await db.trade.findMany({
        where: { goalId: goal.id, status: 'OPEN' },
      });

      let goalRisk = 0;
      for (const trade of trades) {
        if (trade.stopPrice && trade.avgEntryPrice) {
          const riskPerShare = Math.abs(Number(trade.avgEntryPrice) - Number(trade.stopPrice));
          goalRisk += riskPerShare * Number(trade.quantity);
        }
      }

      totalRiskExposure += goalRisk;
      goalRisks.push({ goalId: goal.id, riskAmount: goalRisk });
    }

    const riskPct = (totalRiskExposure / portfolioValue) * 100;

    if (totalRiskExposure > maxRiskAmount) {
      await EventBus.getInstance().emit(
        'DRAWDOWN_ALERT',
        {
          totalRiskExposure,
          maxAllowed: maxRiskAmount,
          portfolioValue,
          riskPct,
        },
        { emitter: 'risk-budget-manager' },
      );

      await db.alertRecord.create({
        data: {
          severity: 'WARNING',
          title: 'Risk Budget Exceeded',
          message: `Total risk exposure (${riskPct.toFixed(2)}%) exceeds 5% limit`,
          source: 'risk-budget-manager',
        },
      });
    }

    const remainingRisk = Math.max(0, maxRiskAmount - totalRiskExposure);
    const riskPerGoal = activeGoals.length > 0 ? remainingRisk / activeGoals.length : 0;

    yield createEvent({
      author: this.name,
      content: {
        role: 'model',
        parts: [
          {
            text: JSON.stringify({
              portfolioValue: portfolioValue.toFixed(0),
              totalRiskExposure: totalRiskExposure.toFixed(0),
              riskPct: riskPct.toFixed(2),
              maxAllowed: maxRiskAmount.toFixed(0),
              remainingBudget: remainingRisk.toFixed(0),
              perGoalBudget: riskPerGoal.toFixed(0),
              goalCount: activeGoals.length,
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

export const riskBudgetManagerAgent = new RiskBudgetManagerAdkAgent();
