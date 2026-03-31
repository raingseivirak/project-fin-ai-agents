// ─────────────────────────────────────────────────────────────────────────────
// Orchestrator Memory / Context Builder
//
// Assembles the rich context object passed to the ReAct loop each cycle.
// Prunes conversation history to stay within token limits.
// ─────────────────────────────────────────────────────────────────────────────

import { db }             from '@finai/database';
import type { LLMMessage } from '@finai/llm-router';

type Message = LLMMessage & { tool_call_id?: string };

const MAX_HISTORY_TURNS  = 20;   // keep last 20 user+assistant pairs
const MAX_TOOL_RESULT_LEN = 800; // truncate long tool results

// ── Context assembly ─────────────────────────────────────────────────────────

export interface OrchestratorContext {
  date:           string;
  marketPhase:    string;
  portfolio:      PortfolioContext;
  openTrades:     TradeContext[];
  activeGoals:    GoalContext[];
  pendingActions: PendingActionContext[];
  recentEvents:   RecentEventContext[];
  todayGameplan:  string;
  lessons:        string[];
}

export interface PortfolioContext {
  totalValue:    number;
  cashBalance:   number;
  dailyPnlPct:   number;
  drawdownPct:   number;
  openCount:     number;
}

export interface TradeContext {
  id:            string;
  symbol:        string;
  side:          string;
  quantity:      number;
  entryPrice:    number;
  currentPrice?: number;
  stopPrice?:    number;
  targetPrice?:  number;
  unrealisedPct?: number;
  thesis?:       string;
}

export interface GoalContext {
  id:          string;
  description: string;
  status:      string;
  horizon:     string;
  pnl?:        number;
}

export interface PendingActionContext {
  id:          string;
  actionType:  string;
  symbol?:     string;
  description: string;
  expiresIn:   string;
}

export interface RecentEventContext {
  type:       string;
  summary:    string;
  timestamp:  string;
}

export async function buildContext(currentPhase: string): Promise<OrchestratorContext> {
  const today = new Date().toISOString().slice(0, 10);

  const [snapshot, openTrades, activeGoals, pendingActions, recentLogs, gameplan, lessons] = await Promise.all([
    db.portfolioSnapshot.findFirst({ orderBy: { timestamp: 'desc' } }),
    db.trade.findMany({ where: { status: 'OPEN' }, take: 20, orderBy: { createdAt: 'desc' } }),
    db.tradingGoal.findMany({ where: { status: { in: ['ACTIVE', 'APPROVED'] } }, take: 10 }),
    db.pendingAction.findMany({
      where: { status: { in: ['PENDING_USER', 'AUTO_APPROVED'] } },
      take: 10,
      orderBy: { createdAt: 'desc' }
    }),
    db.eventLog.findMany({
      where: { createdAt: { gte: new Date(Date.now() - 60 * 60_000) } },
      orderBy: { createdAt: 'desc' },
      take: 20
    }),
    db.dailyGameplan.findFirst({ where: { date: today } }),
    db.learnedLesson.findMany({ orderBy: { usedCount: 'desc' }, take: 5 }),
  ]);

  const portfolioCtx: PortfolioContext = snapshot
    ? {
        totalValue:  Number(snapshot.totalValue),
        cashBalance: Number(snapshot.cashBalance),
        dailyPnlPct: Number(snapshot.dailyPnlPct),
        drawdownPct: Number(snapshot.drawdownPct),
        openCount:   openTrades.length,
      }
    : { totalValue: 0, cashBalance: 0, dailyPnlPct: 0, drawdownPct: 0, openCount: 0 };

  const tradeCtx: TradeContext[] = openTrades.map(t => ({
    id:         t.id,
    symbol:     t.symbol,
    side:       t.side,
    quantity:   Number(t.quantity),
    entryPrice: Number(t.avgEntryPrice),
    stopPrice:  t.stopPrice ? Number(t.stopPrice) : undefined,
    targetPrice: t.targetPrice ? Number(t.targetPrice) : undefined,
    thesis:     t.thesis ?? undefined,
  }));

  const goalCtx: GoalContext[] = activeGoals.map(g => ({
    id:          g.id,
    description: g.description,
    status:      g.status,
    horizon:     g.horizon,
    pnl:         g.pnl ? Number(g.pnl) : undefined,
  }));

  const pendingCtx: PendingActionContext[] = pendingActions.map(a => ({
    id:          a.id,
    actionType:  a.actionType,
    symbol:      a.symbol ?? undefined,
    description: a.description,
    expiresIn:   a.autoExecuteAt
      ? `${Math.max(0, Math.round((a.autoExecuteAt.getTime() - Date.now()) / 1000))}s`
      : 'manual',
  }));

  const recentEvtCtx: RecentEventContext[] = recentLogs.map(e => ({
    type:      e.type,
    summary:   JSON.stringify(e.payload).slice(0, 100),
    timestamp: e.createdAt.toISOString().slice(11, 19),
  }));

  const gamePlanStr = gameplan
    ? `Bias=${gameplan.marketBias} Risk=${gameplan.riskTolerance} Focus=${gameplan.sectorFocus.join(',')} Notes=${gameplan.notes.slice(0, 200)}`
    : 'No gameplan for today yet.';

  return {
    date:           today,
    marketPhase:    currentPhase,
    portfolio:      portfolioCtx,
    openTrades:     tradeCtx,
    activeGoals:    goalCtx,
    pendingActions: pendingCtx,
    recentEvents:   recentEvtCtx,
    todayGameplan:  gamePlanStr,
    lessons:        lessons.map(l => l.lesson),
  };
}

// ── Message history management ────────────────────────────────────────────────

export function pruneMessages(messages: Message[]): Message[] {
  if (messages.length <= MAX_HISTORY_TURNS * 2) return messages;
  // Keep system message (if any) + last N turns
  const system = messages.filter(m => m.role === 'system');
  const convo  = messages.filter(m => m.role !== 'system');
  return [...system, ...convo.slice(-MAX_HISTORY_TURNS * 2)];
}

export function truncateToolResults(messages: Message[]): Message[] {
  return messages.map(m => {
    if (m.role !== 'user') return m;
    if (typeof m.content !== 'string') return m;
    if (m.content.length > MAX_TOOL_RESULT_LEN) {
      return { ...m, content: m.content.slice(0, MAX_TOOL_RESULT_LEN) + '\n[truncated]' };
    }
    return m;
  });
}

export function contextToSystemPrompt(ctx: OrchestratorContext): string {
  return `You are the FinAI orchestrator — an autonomous trading agent managing a multi-goal algorithmic trading system.

## Current State
Date: ${ctx.date}
Market Phase: ${ctx.marketPhase}
Today's Gameplan: ${ctx.todayGameplan}

## Portfolio
Total Value: $${ctx.portfolio.totalValue.toLocaleString()}
Cash: $${ctx.portfolio.cashBalance.toLocaleString()}
Daily P&L: ${ctx.portfolio.dailyPnlPct >= 0 ? '+' : ''}${(ctx.portfolio.dailyPnlPct * 100).toFixed(2)}%
Drawdown: ${ctx.portfolio.drawdownPct.toFixed(2)}%
Open Positions: ${ctx.portfolio.openCount}

## Active Goals (${ctx.activeGoals.length})
${ctx.activeGoals.map(g => `- [${g.id.slice(-6)}] ${g.description} (${g.status}, ${g.horizon})${g.pnl ? ` P&L=$${g.pnl.toFixed(0)}` : ''}`).join('\n') || 'None'}

## Open Trades (${ctx.openTrades.length})
${ctx.openTrades.map(t => `- ${t.symbol} ${t.side} ×${t.quantity} @ $${t.entryPrice}${t.stopPrice ? ` stop=$${t.stopPrice}` : ''}${t.targetPrice ? ` target=$${t.targetPrice}` : ''}`).join('\n') || 'None'}

## Pending Actions Awaiting Execution (${ctx.pendingActions.length})
${ctx.pendingActions.map(a => `- [${a.id.slice(-6)}] ${a.actionType}${a.symbol ? ` ${a.symbol}` : ''}: ${a.description} (auto-executes in ${a.expiresIn})`).join('\n') || 'None'}

## Recent Events (last 1h)
${ctx.recentEvents.slice(0, 8).map(e => `${e.timestamp} ${e.type}: ${e.summary}`).join('\n') || 'None'}

## Key Lessons
${ctx.lessons.map(l => `• ${l}`).join('\n') || 'No lessons yet'}

## Instructions
- Use available tools to analyze, decide, and act
- Always check guardrails before placing orders
- Prefer pending actions over direct orders when time allows
- Think step by step using the ReAct pattern (Thought → Action → Observation)
- Be conservative: preserve capital is priority #1`;
}
