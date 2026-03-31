// ─────────────────────────────────────────────────────────────────────────────
// Orchestrator Guardrails — hard constraints checked before every tool call
//
// The ReAct loop MUST pass every check before executing an order-related tool.
// Guardrails run synchronously and cannot be overridden by the LLM.
// ─────────────────────────────────────────────────────────────────────────────

import { db }                    from '@finai/database';
import { MarketPhaseStateMachine } from '@finai/calendar';
import { BadDayProtocolService }  from '../services/bad-day-protocol-service.js';
import { SymbolLockManager }      from '../services/symbol-lock-manager.js';

export interface GuardrailResult {
  allowed:  boolean;
  reason?:  string;
}

export interface TradeIntent {
  symbol:   string;
  goalId?:  string;
  quantity?: number;
  /** entryPrice used to compute position value */
  entryPrice?: number;
  side:     'BUY' | 'SELL';
}

export interface GuardrailContext {
  exchange:  string;
  phase?:    string;
}

/** All guards that must pass before the orchestrator places a new entry order */
export async function checkEntryGuardrails(
  intent: TradeIntent,
  ctx:    GuardrailContext
): Promise<GuardrailResult> {

  // ── 1. Bad-day protocol ──
  if (BadDayProtocolService.getInstance().isActive) {
    return { allowed: false, reason: 'BadDayProtocol active — no new entries today' };
  }

  // ── 2. Symbol lock ──
  if (intent.goalId) {
    const locked = SymbolLockManager.getInstance().tryLock(intent.symbol, intent.goalId);
    if (!locked) {
      return { allowed: false, reason: `${intent.symbol} is locked by another goal` };
    }
    // Release immediately — ExecutionAgent re-acquires it when trade opens
    SymbolLockManager.getInstance().release(intent.symbol, intent.goalId);
  }

  // ── 3. Market phase ──
  const blockedPhases = ['CLOSED', 'PRE_MARKET_PREP'];
  if (ctx.phase && blockedPhases.includes(ctx.phase)) {
    return { allowed: false, reason: `Market phase ${ctx.phase} — entries not allowed` };
  }

  // ── 4. Max open positions ──
  const openCount = await db.trade.count({ where: { status: 'OPEN' } });
  const goal = intent.goalId
    ? await db.tradingGoal.findUnique({ where: { id: intent.goalId } })
    : null;
  const maxPositions = (goal?.riskParams as any)?.maxOpenPositions ?? 5;
  if (openCount >= maxPositions) {
    return { allowed: false, reason: `Max open positions reached (${openCount}/${maxPositions})` };
  }

  // ── 5. Daily drawdown already critical ──
  const snapshot = await db.portfolioSnapshot.findFirst({ orderBy: { timestamp: 'desc' } });
  if (snapshot) {
    const dailyLoss = Math.abs(Math.min(0, Number(snapshot.dailyPnlPct)));
    const maxDd = (goal?.riskParams as any)?.maxDailyDrawdownPct ?? 2;
    if (dailyLoss >= maxDd * 0.9) {
      return { allowed: false, reason: `Daily drawdown at ${dailyLoss.toFixed(1)}% — within 10% of limit` };
    }
  }

  // ── 6. Position size cap ──
  if (intent.quantity && intent.entryPrice && snapshot) {
    const posValue    = intent.quantity * intent.entryPrice;
    const portfolioV  = Number(snapshot.totalValue);
    const maxPct      = (goal?.riskParams as any)?.maxPositionSizePct ?? 10;
    const actualPct   = (posValue / portfolioV) * 100;
    if (actualPct > maxPct * 1.05) { // 5% tolerance
      return { allowed: false, reason: `Position size ${actualPct.toFixed(1)}% exceeds max ${maxPct}%` };
    }
  }

  return { allowed: true };
}

/** Guards for exits — less restrictive, mostly sanity checks */
export async function checkExitGuardrails(
  intent: TradeIntent
): Promise<GuardrailResult> {

  // Exits are always allowed if the trade exists and is open
  if (!intent.goalId) return { allowed: true };

  const trade = await db.trade.findFirst({
    where: { symbol: intent.symbol, status: 'OPEN', goalId: intent.goalId }
  });
  if (!trade) {
    return { allowed: false, reason: `No open trade found for ${intent.symbol} under goal ${intent.goalId}` };
  }

  return { allowed: true };
}
