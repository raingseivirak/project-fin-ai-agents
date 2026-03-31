// ─────────────────────────────────────────────────────────────────────────────
// Agent types, names, status, events, and Redis channels
// ─────────────────────────────────────────────────────────────────────────────

// ── Agent Names ───────────────────────────────────────────────────────────────

/** All 31 agents in the system */
export type AgentName =
  // Planning Layer
  | 'morning-briefing'
  | 'goal-proposer'
  | 'risk-budget-manager'
  // Market Context Layer
  | 'macro-analyst'
  | 'sector-rotation'
  | 'fx-monitor'
  // Research Layer
  | 'fundamental-analyst'
  | 'news-analyst'
  | 'social-intelligence'
  | 'earnings-tracker'
  // Signal Layer
  | 'technical-analyst'
  | 'multi-timeframe'
  | 'signal-aggregator'
  // Risk Layer
  | 'position-sizer'
  | 'portfolio-risk'
  | 'correlation-guard'
  // Execution Layer
  | 'execution'
  | 'order-router'
  | 'slippage-monitor'
  // Monitoring Layer
  | 'price-watcher'
  | 'watchlist-monitor'
  | 'trailing-stop'
  | 'thesis-validator'
  | 'bad-day-protocol'
  | 'circuit-breaker'
  // Learning Layer
  | 'trade-evaluator'
  | 'pattern-learner'
  | 'lesson-synthesizer'
  | 'session-review'
  // Orchestration
  | 'orchestrator'
  | 'symbol-scanner'
  | 'portfolio-monitor'
  | 'overnight-intelligence';

export type AgentStatus = 'IDLE' | 'RUNNING' | 'WAITING' | 'ERROR' | 'DISABLED';

export interface AgentInfo {
  id:           string;
  name:         AgentName;
  provider:     string;
  model:        string;
  status:       AgentStatus;
  lastRunAt?:   Date;
  currentTask?: string;
  errorMsg?:    string;
}

// ── Agent Log ─────────────────────────────────────────────────────────────────

export interface AgentLog {
  id:        string;
  agentName: AgentName;
  level:     'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
  message:   string;
  metadata?: Record<string, unknown>;
  goalId?:   string;
  traceId?:  string;
  timestamp: Date;
}

// ── Market Phase ──────────────────────────────────────────────────────────────

export type MarketPhase =
  | 'CLOSED'
  | 'PRE_MARKET_PREP'
  | 'MARKET_OPEN'
  | 'INTRADAY_NORMAL'
  | 'INTRADAY_VOLATILE'
  | 'MARKET_CRISIS'
  | 'POWER_HOUR'
  | 'MARKET_CLOSE'
  | 'POST_MARKET';

export interface MarketPhaseEvent {
  from:      MarketPhase;
  to:        MarketPhase;
  exchange:  string;
  reason:    string;
  timestamp: Date;
}

// ── Goal Types ────────────────────────────────────────────────────────────────

export type GoalStatus =
  | 'PROPOSED'
  | 'APPROVED'
  | 'ACTIVE'
  | 'PAUSED'
  | 'COMPLETED'
  | 'ABANDONED';

export interface TradingGoal {
  id:            string;
  description:   string;
  thesis:        string;
  targetSymbols: string[];
  horizon:       'intraday' | 'swing' | 'position';
  riskParams:    RiskParams;
  status:        GoalStatus;
  createdAt:     Date;
  activatedAt?:  Date;
  closedAt?:     Date;
  pnl?:          number;
  pnlPct?:       number;
}

export interface RiskParams {
  maxDailyDrawdownPct: number;   // e.g. 2 for 2%
  maxPositionSizePct:  number;   // e.g. 10 for 10%
  maxOpenPositions:    number;
  stopLossPct:         number;   // e.g. 2 for 2%
  trailingStopPct?:    number;
  takeProfitPct?:      number;
  allowedSectors?:     string[];
  allowedExchanges?:   string[];
  horizonDays:         number;
}

// ── Daily Gameplan ────────────────────────────────────────────────────────────

export interface DailyGameplan {
  date:             string;            // YYYY-MM-DD
  marketBias:       'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'MIXED';
  vixLevel:         number;
  riskTolerance:    'HIGH' | 'NORMAL' | 'LOW' | 'MINIMAL';
  maxNewPositions:  number;
  sectorFocus:      string[];
  avoidSectors:     string[];
  keyLevels:        Record<string, number>;  // symbol → price level
  watchlist:        WatchlistEntry[];
  activeGoals:      string[];          // goal IDs
  notes:            string;
  generatedAt:      Date;
  expiresAt:        Date;
}

export interface WatchlistEntry {
  symbol:        string;
  exchange:      string;
  thesis:        string;
  entryTrigger:  string;
  entryPrice?:   number;
  stopPrice?:    number;
  targetPrice?:  number;
  priority:      'HIGH' | 'MEDIUM' | 'LOW';
  goalId?:       string;
  addedAt:       Date;
}

// ── Events (Event Bus) ────────────────────────────────────────────────────────

/** All 47 event types on the internal event bus */
export type EventType =
  // Market Phase events
  | 'MARKET_PHASE_CHANGED'
  | 'PRE_MARKET_STARTED'
  | 'MARKET_OPENED'
  | 'MARKET_CLOSED'
  | 'POWER_HOUR_STARTED'
  | 'CRISIS_MODE_TRIGGERED'
  | 'CRISIS_MODE_LIFTED'
  // Gameplan events
  | 'GAMEPLAN_CREATED'
  | 'GAMEPLAN_UPDATED'
  // Goal events
  | 'GOAL_PROPOSED'
  | 'GOAL_APPROVED'
  | 'GOAL_ACTIVATED'
  | 'GOAL_PAUSED'
  | 'GOAL_COMPLETED'
  | 'GOAL_ABANDONED'
  // Signal events
  | 'SIGNAL_GENERATED'
  | 'SIGNAL_CONFIRMED'
  | 'SIGNAL_REJECTED'
  // Risk events
  | 'RISK_APPROVED'
  | 'RISK_REJECTED'
  | 'DRAWDOWN_ALERT'
  | 'DRAWDOWN_LIMIT_HIT'
  | 'CORRELATION_ALERT'
  // Watchlist / scanner events
  | 'SYMBOL_ADDED_TO_WATCHLIST'
  | 'SYMBOL_REMOVED_FROM_WATCHLIST'
  | 'ENTRY_TRIGGER_HIT'
  | 'SCANNER_SETUP_FOUND'
  // Trade lifecycle events
  | 'ORDER_PLACED'
  | 'ORDER_FILLED'
  | 'ORDER_CANCELLED'
  | 'ORDER_REJECTED'
  | 'POSITION_OPENED'
  | 'POSITION_UPDATED'
  | 'POSITION_CLOSED'
  // Price / stop events
  | 'STOP_HIT'
  | 'TRAILING_STOP_HIT'
  | 'TARGET_HIT'
  | 'THESIS_INVALIDATED'
  // Portfolio events
  | 'PORTFOLIO_UPDATED'
  | 'BAD_DAY_PROTOCOL_TRIGGERED'
  | 'BAD_DAY_PROTOCOL_LIFTED'
  // News / social events
  | 'NEWS_ALERT'
  | 'EARNINGS_ANNOUNCED'
  | 'EARNINGS_APPROACHING'
  | 'SOCIAL_SQUEEZE_DETECTED'
  | 'SHORT_RATIO_CHANGED'
  // Evaluation events
  | 'TRADE_EVALUATED'
  | 'LESSON_LEARNED'
  // Short interest events
  | 'SHORT_SQUEEZE_ALERT'
  // Scanner events
  | 'SCAN_ALERT'
  // Session review events
  | 'SESSION_REVIEW_COMPLETE'
  // Overnight intelligence events
  | 'OVERNIGHT_BRIEFING_COMPLETE'
  // Broker health events
  | 'BROKER_UNHEALTHY'
  | 'BROKER_RECOVERED';

export interface BusEvent<T = unknown> {
  id:          string;
  type:        EventType;
  payload:     T;
  emitter:     AgentName | 'system' | 'user';
  goalId?:     string;
  traceId?:    string;
  timestamp:   Date;
}

// ── Pending Actions (transparency / intercept layer) ─────────────────────────

export type ActionType =
  | 'NEW_ENTRY'
  | 'SCANNER_ENTRY'
  | 'ROUTINE_EXIT'
  | 'TARGET_HIT'
  | 'STOP_HIT'
  | 'TRAILING_STOP_HIT'
  | 'THESIS_INVALIDATED'
  | 'EARNINGS_REDUCTION'
  | 'OVERNIGHT_REDUCTION'
  | 'POSITION_SIZE_ADJUST'
  | 'GOAL_APPROVE';

/** Auto-execute windows (ms) per action type. 0 = instant, no user confirm. */
export const AUTO_EXECUTE_WINDOWS: Record<ActionType, number> = {
  STOP_HIT:            0,
  TRAILING_STOP_HIT:   0,
  THESIS_INVALIDATED:  45_000,
  TARGET_HIT:          60_000,
  ROUTINE_EXIT:        120_000,
  NEW_ENTRY:           60_000,
  SCANNER_ENTRY:       90_000,
  EARNINGS_REDUCTION:  300_000,
  OVERNIGHT_REDUCTION: 300_000,
  POSITION_SIZE_ADJUST:120_000,
  GOAL_APPROVE:        300_000,
};

export type PendingActionStatus =
  | 'PENDING_USER'
  | 'AUTO_APPROVED'
  | 'USER_APPROVED'
  | 'USER_REJECTED'
  | 'EXPIRED'
  | 'EXECUTED'
  | 'CANCELLED';

export interface PendingAction {
  id:                    string;
  actionType:            ActionType;
  status:                PendingActionStatus;
  description:           string;
  rationale:             string;
  proposedBy:            AgentName;
  goalId?:               string;
  symbol?:               string;
  payload:               Record<string, unknown>;
  autoExecuteWindowMs:   number;
  scheduledFor?:         Date;
  autoExecuteAt?:        Date;
  origin:                string;
  batchId?:              string;
  createdAt:             Date;
  resolvedAt?:           Date;
}

// ── Redis channels ────────────────────────────────────────────────────────────

export const REDIS_CHANNELS = {
  // Agent status
  AGENT_STATUS:         'agent:status',
  AGENT_LOG:            'agent:log',
  // Trade & portfolio
  TRADE_UPDATED:        'trade:updated',
  PORTFOLIO_UPDATED:    'portfolio:updated',
  // Pending actions (for dashboard)
  PENDING_ACTION:       'action:pending',
  ACTION_RESOLVED:      'action:resolved',
  // Market phase
  MARKET_PHASE:         'market:phase',
  // Events
  BUS_EVENT:            'event:bus',
  // Goals
  GOAL_UPDATED:         'goal:updated',
  // Gameplan
  GAMEPLAN_UPDATED:     'gameplan:updated',
  // Alerts
  ALERT:                'alert',
} as const;

export type RedisChannel = (typeof REDIS_CHANNELS)[keyof typeof REDIS_CHANNELS];
