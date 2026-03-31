/**
 * Trading fixtures for guardrails, position sizer, and execution agent tests.
 */

// ── Signal Records ──────────────────────────────────────────────────────────

export const LONG_SIGNAL_AAPL = {
  id:               'sig-aapl-long',
  symbol:           'AAPL',
  direction:        'LONG' as const,
  confidence:       0.75,
  timeframe:        '1d',
  entryPrice:       150.00,
  stopPrice:        145.00,
  targetPrice:      165.00,
  rationale:        'Breakout above 200-day MA with volume',
  technicalDetails: 'VWAP confirmation, RSI at 58',
  indicators:       {},
  goalId:           'goal-1',
  generatedAt:      new Date(Date.now() - 2 * 60_000),
  expiresAt:        null,
  actedOn:          false,
};

export const SHORT_SIGNAL_TSLA = {
  id:               'sig-tsla-short',
  symbol:           'TSLA',
  direction:        'SHORT' as const,
  confidence:       0.65,
  timeframe:        '4h',
  entryPrice:       250.00,
  stopPrice:        260.00,
  targetPrice:      230.00,
  rationale:        'Head and shoulders pattern on 4h',
  technicalDetails: 'MACD bearish crossover',
  indicators:       {},
  goalId:           'goal-2',
  generatedAt:      new Date(Date.now() - 1 * 60_000),
  expiresAt:        null,
  actedOn:          false,
};

export const INVALID_LONG_STOP_ABOVE = {
  ...LONG_SIGNAL_AAPL,
  id:        'sig-invalid-stop-above',
  stopPrice: 160.00, // stop above entry for LONG
};

export const INVALID_SHORT_STOP_BELOW = {
  ...SHORT_SIGNAL_TSLA,
  id:        'sig-invalid-stop-below',
  stopPrice: 240.00, // stop below entry for SHORT
};

export const SIGNAL_MISSING_PRICES = {
  ...LONG_SIGNAL_AAPL,
  id:         'sig-no-prices',
  entryPrice: null,
  stopPrice:  null,
};

// ── Alert Records (stop hits) ───────────────────────────────────────────────

export const STOP_HIT_ALERT = {
  id:        'alert-stop-1',
  severity:  'CRITICAL' as const,
  title:     'Stop Hit: AAPL',
  message:   'AAPL dropped below stop price 145.00',
  symbol:    'AAPL',
  goalId:    'goal-1',
  source:    'price-watcher',
  readAt:    null,
  createdAt: new Date(Date.now() - 10_000),
};

// ── Portfolio Snapshots ─────────────────────────────────────────────────────

export const HEALTHY_PORTFOLIO = {
  timestamp:     new Date(),
  totalValue:    100_000,
  cashBalance:   50_000,
  investedValue: 50_000,
  dailyPnl:      500,
  dailyPnlPct:   0.5,
  totalPnl:      5_000,
  drawdownPct:   0,
  peakValue:     100_000,
  currency:      'SEK',
  positionsJson:  [],
};

export const DRAWDOWN_PORTFOLIO = {
  ...HEALTHY_PORTFOLIO,
  dailyPnl:    -1_900,
  dailyPnlPct: -1.9,
  drawdownPct: 1.9,
};

export const LOW_CASH_PORTFOLIO = {
  ...HEALTHY_PORTFOLIO,
  totalValue:  100_000,
  cashBalance: 500,
};

// ── Trading Goals ───────────────────────────────────────────────────────────

export const DEFAULT_GOAL = {
  id:            'goal-1',
  description:   'Swing trading US large caps',
  thesis:        'Momentum following with tight stops',
  targetSymbols: ['AAPL', 'MSFT', 'GOOGL'],
  horizon:       'swing',
  status:        'ACTIVE',
  riskParams:    {
    maxPositionSizePct:     10,
    stopLossPct:            2,
    maxOpenPositions:       5,
    maxDailyDrawdownPct:    2,
  },
  activatedAt:   new Date(),
  closedAt:      null,
  pnl:           null,
  pnlPct:        null,
  createdAt:     new Date(),
  updatedAt:     new Date(),
};

export const TIGHT_RISK_GOAL = {
  ...DEFAULT_GOAL,
  id: 'goal-tight',
  riskParams: {
    maxPositionSizePct:     5,
    stopLossPct:            1,
    maxOpenPositions:       3,
    maxDailyDrawdownPct:    1,
  },
};

// ── Pending Actions ─────────────────────────────────────────────────────────

export const PENDING_ENTRY_ACTION = {
  id:                  'pa-entry-1',
  actionType:          'NEW_ENTRY' as const,
  status:              'AUTO_APPROVED' as const,
  description:         'Buy AAPL 10 shares at market',
  rationale:           'Confirmed signal with risk approval',
  proposedBy:          'position-sizer',
  symbol:              'AAPL',
  payload:             {
    symbol:    'AAPL',
    side:      'BUY',
    orderType: 'MARKET',
    quantity:  10,
  },
  autoExecuteWindowMs: 60_000,
  scheduledFor:        null,
  autoExecuteAt:       new Date(Date.now() - 5_000),
  origin:              'agent',
  batchId:             null,
  goalId:              'goal-1',
  createdAt:           new Date(Date.now() - 30_000),
  resolvedAt:          null,
};

export const PENDING_ACTION_INVALID = {
  ...PENDING_ENTRY_ACTION,
  id:      'pa-invalid',
  payload: { noSymbol: true },
};

// ── Positions (from broker) ─────────────────────────────────────────────────

export const AAPL_POSITION = {
  symbol:           'AAPL',
  quantity:         10,
  avgEntryPrice:    150.00,
  currentPrice:     142.00,
  marketValue:      1_420,
  unrealisedPnl:    -80,
  unrealisedPnlPct: -5.33,
  currency:         'USD',
};

// ── Open Trades (DB records for price-watcher / trailing-stop) ──────────────

export const OPEN_TRADE_AAPL = {
  id:              'trade-aapl-1',
  symbol:          'AAPL',
  goalId:          'goal-1',
  status:          'OPEN' as const,
  side:            'BUY' as const,
  quantity:        10,
  avgEntryPrice:   150.00,
  avgExitPrice:    null,
  realisedPnl:     null,
  realisedPct:     null,
  currency:        'USD',
  entryTranches:   [],
  exitTranches:    [],
  compositePnl:    null,
  stopPrice:       145.00,
  targetPrice:     165.00,
  trailingStopPct: null,
  thesis:          'Momentum breakout',
  exitPlan:        null,
  openedAt:        new Date(Date.now() - 3600_000),
  closedAt:        null,
  maxDrawdownPct:  null,
  createdAt:       new Date(Date.now() - 3600_000),
  updatedAt:       new Date(),
};

export const OPEN_TRADE_MSFT = {
  ...OPEN_TRADE_AAPL,
  id:     'trade-msft-1',
  symbol: 'MSFT',
  stopPrice:    340.00,
  targetPrice:  380.00,
  avgEntryPrice: 350.00,
};

export const OPEN_TRADE_NVDA = {
  ...OPEN_TRADE_AAPL,
  id:     'trade-nvda-1',
  symbol: 'NVDA',
  goalId: 'goal-2',
  stopPrice:    800.00,
  targetPrice:  950.00,
  avgEntryPrice: 850.00,
};

// ── Trading Goals with trailing stop config ─────────────────────────────────

export const GOAL_WITH_TRAILING_STOP = {
  ...DEFAULT_GOAL,
  id: 'goal-trailing',
  riskParams: {
    ...DEFAULT_GOAL.riskParams,
    trailingStopPct: 3.0,
  },
};

// ── Pipeline Signal Seeds (for multi-timeframe / signal-aggregator tests) ───

export const PIPELINE_SIGNAL_AAPL_1 = {
  ...LONG_SIGNAL_AAPL,
  id:               'sig-pipeline-aapl-1',
  timeframe:        '15m',
  confidence:       0.70,
  generatedAt:      new Date(Date.now() - 3 * 60_000),
  rationale:        'RSI oversold bounce with volume',
  technicalDetails: 'RSI 28, MACD bullish crossover',
};

export const PIPELINE_SIGNAL_AAPL_2 = {
  ...LONG_SIGNAL_AAPL,
  id:               'sig-pipeline-aapl-2',
  timeframe:        '15m',
  confidence:       0.72,
  entryPrice:       151.00,
  stopPrice:        146.00,
  targetPrice:      166.00,
  generatedAt:      new Date(Date.now() - 2 * 60_000),
  rationale:        'Breakout above resistance with VWAP confirmation',
  technicalDetails: 'VWAP above, BB squeeze breakout',
};

export const PIPELINE_SIGNAL_CONFLICTING = {
  ...LONG_SIGNAL_AAPL,
  id:               'sig-pipeline-conflict',
  direction:        'SHORT' as const,
  confidence:       0.65,
  timeframe:        '15m',
  generatedAt:      new Date(Date.now() - 1 * 60_000),
  rationale:        'Bearish divergence on RSI',
};

// ── Pending entry for correlation guard ─────────────────────────────────────

export const PENDING_ENTRY_NVDA = {
  ...PENDING_ENTRY_ACTION,
  id:      'pa-nvda-entry',
  symbol:  'NVDA',
  goalId:  'goal-1',
  payload: {
    symbol:    'NVDA',
    side:      'BUY',
    orderType: 'MARKET',
    quantity:  5,
  },
  createdAt: new Date(Date.now() - 2 * 60_000),
};

export const PENDING_ENTRY_XOM = {
  ...PENDING_ENTRY_ACTION,
  id:      'pa-xom-entry',
  symbol:  'XOM',
  goalId:  'goal-1',
  payload: {
    symbol:    'XOM',
    side:      'BUY',
    orderType: 'MARKET',
    quantity:  20,
  },
  createdAt: new Date(Date.now() - 2 * 60_000),
};

// ── Drawdown Alert Records (for circuit breaker) ────────────────────────────

export const DRAWDOWN_ALERT_RECENT_1 = {
  id:        'alert-dd-1',
  severity:  'CRITICAL' as const,
  title:     'Drawdown limit hit — 3.0%',
  message:   'Daily drawdown exceeded 2.0% threshold',
  symbol:    null,
  goalId:    null,
  source:    'portfolio-risk',
  readAt:    null,
  createdAt: new Date(Date.now() - 20 * 60_000),
};

export const DRAWDOWN_ALERT_RECENT_2 = {
  ...DRAWDOWN_ALERT_RECENT_1,
  id:        'alert-dd-2',
  createdAt: new Date(Date.now() - 10 * 60_000),
};

export const DRAWDOWN_ALERT_OLD = {
  ...DRAWDOWN_ALERT_RECENT_1,
  id:        'alert-dd-old',
  createdAt: new Date(Date.now() - 2 * 3600_000),
};

// ── Order Rejection Alerts (for circuit breaker) ────────────────────────────

export const ORDER_REJECTION_ALERT = {
  id:        'alert-rej-1',
  severity:  'WARNING' as const,
  title:     'Order Rejected: AAPL',
  message:   'Insufficient buying power',
  symbol:    'AAPL',
  goalId:    'goal-1',
  source:    'execution',
  readAt:    null,
  createdAt: new Date(Date.now() - 2 * 60_000),
};

// ── Watchlist Entries (for watchlist monitor) ────────────────────────────────

export const WATCHLIST_ENTRY_AAPL = {
  id:          'wl-aapl-1',
  symbol:      'AAPL',
  entryPrice:  150.00,
  stopPrice:   145.00,
  targetPrice: 165.00,
  thesis:      'Breakout play above 200-day MA',
  goalId:      'goal-1',
  active:      true,
  createdAt:   new Date(),
  updatedAt:   new Date(),
};

export const WATCHLIST_ENTRY_NO_PRICE = {
  ...WATCHLIST_ENTRY_AAPL,
  id:         'wl-no-price',
  symbol:     'MSFT',
  entryPrice: null,
};

// ── Second Goal (for multi-goal tests) ──────────────────────────────────────

export const SECOND_GOAL = {
  ...DEFAULT_GOAL,
  id:          'goal-2',
  description: 'Momentum trading mid caps',
  status:      'ACTIVE' as const,
};

// ── Executed Pending Action (for order router) ──────────────────────────────

export const EXECUTED_ACTION_AAPL = {
  ...PENDING_ENTRY_ACTION,
  id:         'pa-exec-aapl',
  status:     'EXECUTED' as const,
  resolvedAt: new Date(Date.now() - 60_000),
};

export const EXECUTED_ACTION_VOLV = {
  ...PENDING_ENTRY_ACTION,
  id:         'pa-exec-volv',
  symbol:     'VOLV-B',
  status:     'EXECUTED' as const,
  payload:    { symbol: 'VOLV-B', side: 'BUY', orderType: 'MARKET', quantity: 50 },
  resolvedAt: new Date(Date.now() - 30_000),
};
