# FinAI v2 — Implementation Audit

> **Date**: 2026-03-26
> **Audited against**: `ARCHITECTURE_PLAN.md`, `AGENT_INTERACTIONS.md`, `SCENARIOS_AND_GAPS.md`
> **Overall completeness**: ~75% of planned features implemented

---

## 1. Component Completeness Summary

| Component | Planned | Implemented | Status |
|-----------|---------|-------------|--------|
| Agents (28 of 31 planned) | 31 | 28 | 90% |
| LLM Router | Full | Full | 100% |
| Broker Adapters | 5 (Mock, Nordnet, IBK, Montrose, Avanza) | 5 | 100% |
| Market Data Adapters | 4 (Mock, Stooq, Polygon, TwelveData) | 3 (no TwelveData) | 75% |
| Calendar + Phase Machine | Full | Full | 100% |
| Core Services | 7 planned | 4 built | 57% |
| Database Schema | Full | Full (17 models) | 90% |
| EventBus + Redis | Full | Full (29+ event types) | 100% |
| GraphQL API | Full | Mostly complete | 85% |
| Dashboard Pages | 9 planned | 6 built | 67% |
| Analytics Package | Planned | Not started | 0% |
| Observability / Trace Explorer | Planned | Not started | 0% |

---

## 2. Agents — Detailed Status

All 28 implemented agents are **real implementations** — they contain actual LLM prompts, subscribe to events, write to the database, and participate in the trading pipeline. None are empty stubs.

### Implemented (28)

| # | Agent | Layer | LLM | Real Logic | DB Writes | Events |
|---|-------|-------|-----|------------|-----------|--------|
| 1 | MorningBriefingAgent | Planning | strategic_reasoning | Generates DailyGameplan | gameplan | GAMEPLAN_CREATED |
| 2 | GoalProposerAgent | Planning | strategic_reasoning | Proposes 1–2 goals with risk params | tradingGoal | GOAL_CREATED |
| 3 | RiskBudgetManagerAgent | Planning | risk_assessment | Allocates risk budget across active goals | agentLog | RISK_BUDGET_UPDATED |
| 4 | MacroAnalystAgent | Market Context | research_analysis | Assesses macro environment, VIX, rotations | agentLog | MACRO_CONTEXT_UPDATED |
| 5 | SectorRotationAgent | Market Context | research_analysis | Monitors sector momentum | agentLog | SECTOR_ROTATION_UPDATED |
| 6 | FxMonitorAgent | Market Context | fast_classification | Monitors FX rates and exposure | agentLog | FX_ALERT |
| 7 | FundamentalAnalystAgent | Research | research_analysis | Analyzes fundamentals | agentLog | RESEARCH_COMPLETED |
| 8 | NewsAnalystAgent | Research | local_sentiment | Classifies news sentiment (BULLISH/BEARISH/NEUTRAL) | agentLog | NEWS_ALERT |
| 9 | SocialIntelligenceAgent | Research | local_sentiment | Monitors social sentiment | agentLog | SOCIAL_SIGNAL |
| 10 | EarningsTrackerAgent | Research | research_analysis | Tracks earnings events | agentLog | EARNINGS_APPROACHING |
| 11 | TechnicalAnalystAgent | Signal | signal_generation | Computes RSI-14, MACD(12,26,9), Bollinger(20,2), VWAP | signalRecord | SIGNAL_GENERATED |
| 12 | MultiTimeframeAgent | Signal | signal_generation | Confirms signals across 15m/1h/4h timeframes | agentLog | MTF_CONFIRMED |
| 13 | SignalAggregatorAgent | Signal | signal_generation | Collects signals in 5-min windows, requires 2+ agreement | signalRecord | AGGREGATED_SIGNAL |
| 14 | PositionSizerAgent | Risk | risk_assessment | Fixed-fraction risk sizing, validates entry/stop | agentLog | POSITION_SIZED |
| 15 | PortfolioRiskAgent | Risk | risk_assessment | Tracks total risk exposure, stress tests | portfolioSnapshot | RISK_ASSESSED |
| 16 | CorrelationGuardAgent | Risk | risk_assessment | Checks symbol correlations before new entries | agentLog | CORRELATION_CHECK |
| 17 | ExecutionAgent | Execution | execution_decision | Places orders, handles STOP_HIT (instant) and TARGET_HIT (pending) | order, trade | ORDER_PLACED, TRADE_OPENED |
| 18 | OrderRouterAgent | Execution | — | Manages order routing | agentLog | ORDER_ROUTED |
| 19 | SlippageMonitorAgent | Execution | — | Tracks slippage vs expected fill | agentLog | SLIPPAGE_RECORDED |
| 20 | PriceWatcherAgent | Monitoring | — (math only) | 10s polling, fires stop/target/trailing events | priceBar | STOP_HIT, TARGET_HIT, TRAILING_STOP_HIT |
| 21 | WatchlistMonitorAgent | Monitoring | — | Watches entry trigger levels on watchlist symbols | agentLog | ENTRY_TRIGGER |
| 22 | TrailingStopAgent | Monitoring | — (math only) | Maintains trailing stops, breakeven stops | agentLog | STOP_ADJUSTED |
| 23 | ThesisValidatorAgent | Monitoring | research_analysis | Validates trade thesis still holds | agentLog | THESIS_INVALIDATED, THESIS_CONFIRMED |
| 24 | BadDayProtocolAgent | Monitoring | — | Monitors daily P&L, activates protocol steps | agentLog | BAD_DAY_ACTIVATED |
| 25 | CircuitBreakerAgent | Monitoring | — | 2+ drawdown hits in 1hr → CRISIS; 3+ rejections → critical | agentLog | CRISIS_MODE_TRIGGERED |
| 26 | TradeEvaluatorAgent | Learning | evaluation | Grades closed trades on 4 dimensions (0–10 scale) | tradeEvaluation | EVALUATION_COMPLETE |
| 27 | PatternLearnerAgent | Learning | research_analysis | Extracts patterns from trade history | learnedLesson | PATTERN_LEARNED |
| 28 | LessonSynthesizerAgent | Learning | research_analysis | Consolidates lessons into playbook | learnedLesson | LESSON_SYNTHESIZED |

### Missing Agents (3 from plan)

| Planned Agent | Plan Reference | Why Missing |
|---------------|---------------|-------------|
| **ScannerAgent** | AGENT_INTERACTIONS #6 | No proactive mid-session symbol discovery. The plan specifies scanning for unusual volume, VWAP reclaims, ORB breakouts every 5 min. |
| **OvernightIntelligenceAgent** | AGENT_INTERACTIONS #1 | No pre-market overnight analysis (global markets, overnight futures, FX moves). MorningBriefingAgent partially covers this but runs at market open, not 06:30. |
| **SessionReviewAgent** | AGENT_INTERACTIONS #30 | No post-session review. The plan specifies analyzing win rate, mistakes, and generating recommendations for tomorrow's gameplan. TradeEvaluatorAgent evaluates individual trades but doesn't review the full session. |

---

## 3. Orchestrator — 50% Complete

The ReAct orchestrator has the **structure** but not the **execution path**.

| Sub-component | Status | Notes |
|---------------|--------|-------|
| `loop.ts` — Cycle loop | Implemented | Runs every 5 min, builds context, calls LLM |
| `memory.ts` — Context builder | Implemented | Reads portfolio, goals, events, phase from DB |
| `guardrails.ts` — Pre-execution checks | Implemented | Entry + exit guardrails with real validation |
| `tools.ts` — 12 tool definitions | Implemented | get_quote, propose_entry, propose_exit, etc. |
| **Tool invocation by LLM** | **Not working** | LLM response doesn't include tool_call format; tool execution path is dead code |

**Impact**: The orchestrator calls the LLM and gets a text response, but never parses tool calls or executes them. The system operates in event-driven mode only, not in the planned ReAct autonomous mode.

---

## 4. Core Services

| Service | Planned | Status | Notes |
|---------|---------|--------|-------|
| OrderStateManager | Yes | **Implemented** | Tracks pending/open orders, prevents duplicates |
| SymbolLockManager | Yes (Gap #23) | **Implemented** | Cross-goal symbol coordination |
| BadDayProtocolService | Yes | **Implemented** | Active/inactive state, blocks new entries |
| FXService | Yes | **Implemented** | Currency conversion, rate caching |
| BrokerRouterService | Yes | **Not implemented** | Exchange → broker routing with health check + fallback (plan section 3). Currently broker is selected by env var, not per-exchange. |
| AlertService | Yes | **Not implemented** | Notification routing (in-app, push, webhook). Currently alerts are written to DB only. |
| MarketPhaseStateMachine | Yes | **Implemented** (in `@finai/calendar`) | Full state machine with 8 phases |

---

## 5. Broker Adapters — 100% Complete

All 5 planned brokers are implemented with real API integrations:

| Adapter | Auth Method | Real API | Order Lifecycle | Notes |
|---------|------------|----------|-----------------|-------|
| **Mock** | None | In-memory simulation | Full | Paper trading, configurable initial cash/currency |
| **Nordnet** | nbx_session cookie | Nordnet nExt REST API | Full | Swedish + US stocks, quotes, order book |
| **IBK** | Client Portal Gateway (localhost:5000) | IB REST API | Full | conid caching, US + global markets |
| **Montrose** | JWT Bearer token | Montrose.io REST + SignalR | Full | Carnegie, Azure SignalR for real-time data |
| **Avanza** | Session cookies (auth + push) | Avanza REST API | Full | Swedish broker, orderbookId resolution |

---

## 6. Market Data Adapters — 75% Complete

| Adapter | Status | Notes |
|---------|--------|-------|
| **Mock** | Implemented | Deterministic pseudorandom OHLCV, real-time subscribe, mock news |
| **Stooq** | Implemented | Free EOD + delayed intraday, CSV parsing, rate limiting |
| **Polygon** | Implemented | REST + WebSocket, historical bars, real-time quotes, news |
| **TwelveData** | Not implemented | Env var referenced in `.env` but no adapter code |

---

## 7. LLM Router — 100% Complete

| Feature | Status | Notes |
|---------|--------|-------|
| Multi-provider support | Implemented | Anthropic, Groq, Ollama |
| Task-type routing table | Implemented | 8 task types with configurable routes |
| Fallback chains | Implemented | Primary → fallback1 → fallback2 |
| Env-based overrides | Implemented | `ROUTE_<TASK>_PROVIDER` / `ROUTE_<TASK>_MODEL` |
| Call logging | Implemented | Latency, tokens, fallback usage to `LlmCallLog` |
| Provider health checks | Implemented | Per-provider availability check |

### Routing Table (as implemented)

| Task Type | Primary | Fallback 1 | Fallback 2 |
|-----------|---------|------------|------------|
| strategic_reasoning | Claude Sonnet | Claude Haiku | Groq llama-3.3-70b |
| research_analysis | Claude Sonnet | Groq llama-3.3-70b | Ollama llama3.1:8b |
| signal_generation | Groq llama-3.3-70b | Claude Haiku | Groq mixtral-8x7b |
| risk_assessment | Claude Haiku | Groq mixtral-8x7b | Groq llama-3.3-70b |
| execution_decision | Groq llama-3.3-70b | Claude Haiku | Groq mixtral-8x7b |
| fast_classification | Groq llama-3.1-8b | Groq mixtral-8x7b | Ollama qwen2.5:7b |
| local_sentiment | Ollama qwen2.5:7b | Groq mixtral-8x7b | — |
| evaluation | Claude Sonnet | Claude Haiku | Groq llama-3.3-70b |

---

## 8. Calendar & Market Phase — 100% Complete

| Feature | Status | Notes |
|---------|--------|-------|
| Exchange hours | Implemented | XNYS, XNAS, XSTO, XNGM, XOSE, XCSE |
| Pre/post-market sessions | Implemented | Per-exchange session windows |
| Holiday detection | Implemented | Weekend + configurable holidays |
| Phase state machine | Implemented | 8 phases, all transitions, VIX/drawdown crisis triggers |
| Phase transition events | Implemented | Callbacks fire on every transition |
| **Earnings calendar** | **Not implemented** | Plan section 2: earnings dates, ex-dividend, corporate actions |
| **Macro events calendar** | **Not implemented** | Plan section 2: FOMC, CPI, NFP, Riksbank meetings |
| **Calendar behaviour rules** | **Not implemented** | Plan section 2: "3 days before earnings → reduce 50%" |

---

## 9. Database Schema — 90% Complete

### Implemented (17 models)

SymbolRegistry, TradingGoal, Trade, Order, TradeEvaluation, WatchlistEntry, DailyGameplan, PendingAction, PortfolioSnapshot (hypertable), PriceBar (hypertable), EventLog (hypertable), SignalRecord, LearnedLesson, AgentLog, LlmCallLog, AlertRecord

### Missing from plan

| Planned Table | Plan Reference | Status |
|---------------|---------------|--------|
| `earnings_calendar` | Architecture §2, §8 | Not created |
| `corporate_actions` | Architecture §8 | Not created |
| `macro_events` | Architecture §8 | Not created |
| `fx_rates` | Architecture §8 | Not created (FXService uses in-memory cache) |
| `broker_sessions` | Architecture §8 | Not created |
| `social_signals` | Interactions §6 | Not created |
| `fi_short_positions` | Interactions §6 | Not created |
| `trailing_stops` | Interactions §6 | Not created (in-memory in TrailingStopAgent) |
| `symbol_locks` | Interactions §6 | Not created (in-memory in SymbolLockManager) |

### Schema gaps on existing tables

| Table | Missing Field | Plan Reference |
|-------|--------------|---------------|
| `trades` | `exitPlan` (staged exit definition) | Gap #12 |
| `trades` | `broker_id`, `native_currency`, `fx_rate_at_entry` | Architecture §8 |
| `symbol_registry` | `short_interest_pct`, `days_to_cover` | Architecture §8 |
| `symbol_registry` | `next_earnings_date`, `earnings_timing` | Architecture §8 |
| `pending_actions` | `scheduledFor` (time-based scheduling) | Gap #21 |
| `pending_actions` | `origin` (scanner vs gameplan) | Gap #17 |
| `pending_actions` | `batchId` (group related actions) | Gap #18 |

---

## 10. Dashboard — 67% Complete

### Implemented Pages (6)

| Page | Components | Data Source |
|------|-----------|-------------|
| `/` (Home) | PortfolioSummary, PendingActions, AgentActivityFeed, MarketPhaseBar, AlertBanner | GraphQL queries + subscriptions |
| `/portfolio` | Portfolio stats, positions table | `portfolio` query |
| `/goals` | Goal list, approve/abandon actions | `goals` query + mutations |
| `/agents` | Agent status, log viewer | `agents`, `agentLogs` queries |
| `/actions` | Pending action queue with approve/reject | `pendingActions` query + mutations |
| `/alerts` | Alert history with read/unread | `alerts` query + mutations |

### Missing Pages (3)

| Planned Page | Plan Reference | Description |
|-------------|---------------|-------------|
| **Trace Explorer** | Architecture §7 | Real-time event timeline, filter by agent/event/symbol, LLM prompt/response viewer, event replay |
| **Calendar** | Architecture §9 | Earnings dates, dividends, macro events for watched symbols |
| **Settings** | Architecture §9 | Broker config, model routing config, base currency |

---

## 11. Gap Resolution Status (from SCENARIOS_AND_GAPS.md)

### Resolved (8 of 26)

| # | Gap | How Resolved |
|---|-----|-------------|
| 1 | PRE_MARKET_PREP phase | MarketPhaseStateMachine has PRE_MARKET_PREP (60 min before open) |
| 2 | WatchlistMonitorAgent missing | Implemented in `agents/monitoring/watchlist-monitor.ts` |
| 5 | No OrderStateManager | Implemented in `services/order-state-manager.ts` |
| 7 | Auto-execute window not configurable | PendingAction has `autoExecuteWindowMs` field |
| 8 | No correlationId on events | EventLog has `correlationId` field in schema |
| 13 | TrailingStopAgent trigger undefined | Subscribes to TARGET_HIT and PRICE_UPDATED events |
| 19 | No MARKET_CRISIS phase | Phase machine includes MARKET_CRISIS (drawdown ≥3% or VIX ≥35) |
| 23 | No SymbolLockManager | Implemented in `services/symbol-lock-manager.ts` |

### Not Yet Addressed (18 of 26)

| # | Gap | Severity | Notes |
|---|-----|----------|-------|
| 3 | No-trade-first-30-min rule not encoded | Medium | Not in RiskGuard phase rules |
| 4 | BrokerRouter no health check or fallback | High | Broker selected by env var only |
| 6 | Company→symbol alias mapping | High | `symbol_registry.aliases` not populated/used |
| 9 | Gap-through-stop handling | High | ExecutionAgent doesn't track gap-below amount |
| 10 | Cancel pending orders before stop sell | **Critical** | ExecutionAgent doesn't cancel existing orders before stop execution |
| 11 | Post-stop watchlist cooldown | Medium | No cooldown after stop-out |
| 12 | Exit plan not stored on trade | High | No `exitPlan` field for staged exits |
| 14 | Composite P&L across tranches | High | No multi-tranche P&L calculation |
| 15 | Scanner results not eligibility-checked | Medium | No scanner agent exists |
| 16 | ResearchBatch on-demand requests | High | No dynamic single-symbol research trigger |
| 17 | Scanner trades not flagged | Low | No scanner agent exists |
| 18 | BatchPendingAction for simultaneous alerts | Medium | No batch grouping |
| 20 | CalendarContext only pre-market | Medium | No OrderFilledEvent subscription |
| 21 | No scheduled pending actions | Medium | No `scheduledFor` field |
| 22 | Post-earnings stop recalculation | Medium | TrailingStopAgent doesn't subscribe to EarningsResultEvent |
| 24 | Bad day Step 3 open position handling | Medium | No configurable `closeOpenPositionsOnStep3` |
| 25 | Session review not auto-applied | Low | No SessionReviewAgent |
| 26 | Below-threshold signals discarded | Medium | No DEVELOPING watchlist status |

---

## 12. Planned But Not Implemented — Full List

### Packages

| Package | Plan Section | Description |
|---------|-------------|-------------|
| `packages/analytics` | Architecture §4 | Pure-function TA indicators (SMA, EMA, VWAP, RSI, MACD, Bollinger, Ichimoku, etc.), risk metrics (VaR, Sharpe, Sortino, Beta), short squeeze scoring, pattern recognition |

### Integrations

| Integration | Plan Section | Description |
|-------------|-------------|-------------|
| Google ADK | Architecture §5 | `@google/adk` SequentialAgent, ParallelAgent, LoopAgent primitives. Dropped in implementation — custom BaseAgent used instead. |
| TwelveData adapter | Architecture, `.env` | Global multi-asset market data. Env var exists but no adapter code. |
| Order book / Level 2 | Architecture §6 | Broker-provided order book depth. Interface methods defined (`getOrderBook?`, `getLevel2?`) but not used by agents. |
| FI short data | Scenarios §10 | Swedish Financial Inspectorate short position data. No integration. |
| News feeds (real) | Architecture §6 | Always-on news polling (Nordnet news, RSS, Google News). NewsAnalystAgent exists but uses mock/placeholder data source. |
| Earnings data API | Architecture §2 | Real earnings dates from Polygon, Nordnet, or scraping. No integration. |
| Macro events API | Architecture §2 | FRED calendar, ForexFactory for FOMC/CPI/NFP dates. No integration. |

### Dashboard Features

| Feature | Plan Section | Description |
|---------|-------------|-------------|
| Trace Explorer | Architecture §7 | Real-time event timeline, filter by agent/event/symbol/time, click to see full LLM prompt+response, event replay |
| Calendar page | Architecture §9 | Visual earnings/dividend/macro calendar for watched symbols |
| Settings page | Architecture §9 | Broker config, model routing config, base currency, risk parameters |
| Event replay | Architecture §7 | Re-run historical event streams from checkpoint, step through agent states |
| Multi-currency P&L waterfall | Architecture §7 | Position gain/loss + FX gain/loss separated in charts |
| FX exposure widget | Architecture §9 | Portfolio currency exposure breakdown |
| "Why did this happen?" audit | Architecture §7 | Per-trade decision chain: goal → research → signal → risk → execution → evaluation |

---

## 13. Architecture Decisions That Diverged from Plan

| Decision | Plan Said | Implementation Did | Assessment |
|----------|----------|-------------------|------------|
| Agent framework | Google ADK (`@google/adk`) | Custom `BaseAgent` abstract class | See discussion below |
| Agent count | 31 specific agents | 28 different agents (some renamed, 3 missing) | Reasonable — core flow covered |
| Monitoring frequency | Phase-dependent (5s–60s per phase) | Fixed 10s for PriceWatcher, 5s for TrailingStop | Simplified but functional |
| Orchestrator mode | ReAct with 12 tools as primary mode | Event-driven as primary, ReAct optional (and broken) | Significant gap |
| Research pipeline | ResearchBatchAgent → parallel sub-agents | Individual research agents, no batch coordinator | Works but less structured |
| Risk pipeline | RiskGuard (hard) → SoftRisk (LLM) → sizing | PositionSizer + PortfolioRisk + CorrelationGuard | Equivalent coverage |

---

## 14. Recommended Priority for Remaining Work

### P0 — Critical for Trading Safety

1. **Fix orchestrator tool calling** — The ReAct loop is the planned decision-making core
2. **Gap #10: Cancel pending orders before stop sell** — Oversell risk
3. **Gap #9: Gap-through-stop handling** — Must always use market orders on stop hit
4. **Gap #4: Broker health check + fallback** — Orders fail silently if broker is down

### P1 — High Value

5. **Real news feed integration** — NewsAnalystAgent needs real data source
6. **ScannerAgent** — Proactive mid-session opportunity discovery
7. **SessionReviewAgent** — Learning loop is incomplete without session-level review
8. **`packages/analytics`** — Centralized TA removes duplicate code across agents
9. **Earnings calendar integration** — Agents can't protect against earnings events

### P2 — Important for Production

10. **Trace Explorer dashboard** — Debugging is impossible without it
11. **Gap #12: Exit plan on trades** — Staged exits need structured storage
12. **Gap #14: Multi-tranche P&L** — Required for accurate reporting
13. **OvernightIntelligenceAgent** — Pre-market preparation gap
14. **BrokerRouterService** — Per-exchange broker selection with failover

### P3 — Nice to Have

15. Calendar dashboard page
16. Settings page
17. Short interest monitoring
18. Order book / Level 2 data
19. Macro events calendar
20. Event replay system
