# FinAI v2 — Complete Agent Interaction Map

> The definitive reference for how every component connects. Use this when building each agent — it tells you exactly what events to emit, what to subscribe to, and what data to read/write.

---

## 1. Complete Component Roster

### Agents (31)

| # | Agent | Layer | LLM Task Type | Always-on? |
|---|---|---|---|---|
| 1 | OvernightIntelligenceAgent | Planning | strategic_reasoning | No — scheduled |
| 2 | MorningGameplanAgent | Planning | strategic_reasoning | No — scheduled |
| 3 | WatchlistBuilderAgent | Planning | fast_classification | No — scheduled |
| 4 | MarketContextAgent | Context | — (math only) | Yes — polling |
| 5 | RegimeDetectorAgent | Context | fast_classification | Yes — event-driven |
| 6 | ScannerAgent | Context | fast_classification | No — scheduled (5 min) |
| 7 | SocialIntelligenceAgent | Context | local_sentiment | No — scheduled (15 min) |
| 8 | CalendarContextAgent | Context | — (data lookup) | No — scheduled + event |
| 9 | FundamentalAnalystAgent | Research | research_analysis | No — on-demand |
| 10 | TechnicalAnalystAgent | Research | research_analysis | No — on-demand |
| 11 | SentimentAnalystAgent | Research | local_sentiment | No — on-demand |
| 12 | ResearchBatchAgent | Research | — (coordinator) | No — on-demand |
| 13 | HypothesisAgent | Signal | strategic_reasoning | No — event-driven |
| 14 | SignalScorerAgent | Signal | fast_classification | No — event-driven |
| 15 | CorrelationCheckerAgent | Signal | — (math only) | No — event-driven |
| 16 | RiskGuardAgent | Risk | — (rules + code) | No — event-driven |
| 17 | SoftRiskAgent | Risk | research_analysis | No — event-driven |
| 18 | OvernightRiskAgent | Risk | research_analysis | No — scheduled (15:00) |
| 19 | EntryTimingAgent | Execution | fast_classification | No — event-driven |
| 20 | ExecutionAgent | Execution | — (deterministic) | No — event-driven |
| 21 | BrokerRouterAgent | Execution | — (routing rules) | No — event-driven |
| 22 | WatchlistMonitorAgent | Monitoring | — (math only) | Yes — polling |
| 23 | PositionMonitorAgent | Monitoring | — (coordinator) | Yes — event-driven |
| 24 | PriceWatcherAgent | Monitoring | — (math only) | Yes — polling |
| 25 | ThesisCheckerAgent | Monitoring | research_analysis | No — scheduled + event |
| 26 | NewsWatcherAgent | Monitoring | local_sentiment | Yes — polling (2 min) |
| 27 | TrailingStopAgent | Monitoring | — (math only) | Yes — event-driven |
| 28 | ShortInterestMonitorAgent | Monitoring | fast_classification | No — scheduled (daily) |
| 29 | EvaluatorAgent | Learning | research_analysis | No — event-driven |
| 30 | SessionReviewAgent | Learning | strategic_reasoning | No — scheduled (post-close) |
| 31 | MemoryConsolidatorAgent | Learning | research_analysis | No — scheduled (nightly) |

### Services (7 — deterministic, no LLM)

| Service | Role |
|---|---|
| OrderStateManager | Order state machine — PENDING → FILLED/REJECTED/CANCELLED |
| SymbolLockManager | Cross-goal symbol exclusivity — prevents duplicate positions |
| BadDayProtocolService | Tracks daily losses, activates protocol steps |
| MarketPhaseStateMachine | Current market phase + transitions + schedule |
| FXService | FX rates, currency conversion, base currency P&L |
| BrokerRouterService | Exchange → broker mapping + health check + fallback |
| AlertService | Notification routing — in-app, push, webhook |

---

## 2. Complete Event Catalog

Every event: **who emits it**, **who subscribes**, **what triggers the emission**.

### Market & Phase Events

| Event | Emitter | Subscribers | Trigger |
|---|---|---|---|
| `PhaseChangedEvent` | MarketPhaseStateMachine | ALL agents that care about phase | Clock-based per exchange calendar |
| `PreMarketPrepStarted` | MarketPhaseStateMachine | TechnicalAnalystAgent, WatchlistBuilderAgent, CalendarContextAgent | T-15min before exchange open |
| `MarketOpenedEvent` | MarketPhaseStateMachine | MarketContextAgent, WatchlistMonitorAgent, PriceWatcherAgent, NewsWatcherAgent, PortfolioMonitorAgent | Exchange open time |
| `MarketClosedEvent` | MarketPhaseStateMachine | OvernightRiskAgent, SessionReviewAgent, WatchlistMonitorAgent (pause), PriceWatcherAgent (pause) | Exchange close time |
| `RegimeChangedEvent` | RegimeDetectorAgent | PortfolioMonitorAgent, Orchestrator, RiskGuardAgent, AlertService | Triggered by MarketContextAgent data |
| `MarketSelloffEvent` | MarketContextAgent | PortfolioMonitorAgent, RiskGuardAgent, Orchestrator | Index drops >1.5% in 15 min |
| `MarketCrisisEvent` | MarketContextAgent | RiskGuardAgent (hard exit), ExecutionAgent, AlertService | Index drops >3% in 30 min OR circuit breaker |

### Price Events

| Event | Emitter | Subscribers | Trigger |
|---|---|---|---|
| `PriceTickEvent` | PriceWatcherAgent | PriceWatcherAgent (internal — checks stop/target), TrailingStopAgent | Each poll cycle per held symbol |
| `StopHitEvent` | PriceWatcherAgent | ExecutionAgent (HARD — instant sell), AlertService, BadDayProtocolService, WatchlistMonitorAgent (cooldown) | price ≤ stopPrice |
| `TargetHitEvent` | PriceWatcherAgent | PortfolioMonitorAgent, TrailingStopAgent, AlertService | price ≥ target price |
| `TrailingStopHitEvent` | TrailingStopAgent | ExecutionAgent (HARD — instant sell), AlertService | trailing stop level breached |
| `StopAdjustedEvent` | TrailingStopAgent | PositionMonitorAgent, event_log | Stop moved (breakeven, trail update) |
| `EntryTriggerEvent` | WatchlistMonitorAgent | HypothesisAgent | watchlist symbol crosses entry trigger level |
| `VWAPCrossEvent` | PriceWatcherAgent | ThesisCheckerAgent, PositionMonitorAgent | price crosses VWAP (above or below) |
| `VolumeAnomalyEvent` | PriceWatcherAgent | ThesisCheckerAgent, ScannerAgent | volume >2x average pace |

### Order & Position Events

| Event | Emitter | Subscribers | Trigger |
|---|---|---|---|
| `OrderSubmittedEvent` | ExecutionAgent | OrderStateManager | Broker confirms order received |
| `OrderFilledEvent` | OrderStateManager | PositionMonitorAgent, CalendarContextAgent, SymbolLockManager (confirm hold), SlippageTracker, AlertService | Broker reports fill |
| `OrderPartialFillEvent` | OrderStateManager | PositionMonitorAgent, AlertService | Broker reports partial fill |
| `OrderRejectedEvent` | OrderStateManager | Orchestrator, AlertService | Broker rejects order |
| `OrderCancelledEvent` | OrderStateManager | Orchestrator, SymbolLockManager | Order cancelled (by system or broker) |
| `PositionOpenedEvent` | PositionMonitorAgent | SymbolLockManager (acquire lock), CalendarContextAgent, PriceWatcherAgent (add to watch), AlertService | After OrderFilledEvent on a BUY |
| `PositionClosedEvent` | PositionMonitorAgent | SymbolLockManager (release lock), EvaluatorAgent, BadDayProtocolService, SlippageTracker, WatchlistMonitorAgent (cooldown), AlertService | After OrderFilledEvent on full SELL |
| `PositionReducedEvent` | PositionMonitorAgent | AlertService, TrailingStopAgent | After partial sell fills |

### Research & Signal Events

| Event | Emitter | Subscribers | Trigger |
|---|---|---|---|
| `ResearchRequestedEvent` | Orchestrator / ScanAlertEvent handler | ResearchBatchAgent | Orchestrator decides to research symbols |
| `ResearchCompletedEvent` | ResearchBatchAgent | HypothesisAgent | All parallel research agents complete |
| `HypothesisCreatedEvent` | HypothesisAgent | SignalScorerAgent | Hypothesis formed |
| `SignalGeneratedEvent` | SignalScorerAgent | CorrelationCheckerAgent | Score ≥ threshold |
| `SignalBelowThresholdEvent` | SignalScorerAgent | WatchlistMonitorAgent (add as DEVELOPING) | Score < threshold but > 0.5 |
| `SignalDiscardedEvent` | SignalScorerAgent | event_log only | Score < 0.5 — not worth watching |
| `CorrelationCheckPassedEvent` | CorrelationCheckerAgent | RiskGuardAgent | Correlation within limits |
| `CorrelationCheckFailedEvent` | CorrelationCheckerAgent | Orchestrator, AlertService | Correlation would breach limit |
| `RiskApprovedEvent` | RiskGuardAgent | EntryTimingAgent | All risk checks pass |
| `RiskRejectedEvent` | RiskGuardAgent | Orchestrator, AlertService | Any hard rule fails |
| `ThesisInvalidatedEvent` | ThesisCheckerAgent | PortfolioMonitorAgent, AlertService | LLM determines thesis no longer valid |
| `ThesisConfirmedEvent` | ThesisCheckerAgent | PositionMonitorAgent | LLM confirms thesis still valid |

### News, Social & Calendar Events

| Event | Emitter | Subscribers | Trigger |
|---|---|---|---|
| `BreakingNewsEvent` | NewsWatcherAgent | PortfolioMonitorAgent, ThesisCheckerAgent (immediate trigger), AlertService | Negative/positive news on held symbol |
| `UnusualSocialActivityEvent` | SocialIntelligenceAgent | Orchestrator (research trigger), ScannerAgent | Discussion velocity >300% of average |
| `SqueezeAccelerationEvent` | SocialIntelligenceAgent | Orchestrator | Squeeze score rises above 8.0 |
| `ScanAlertEvent` | ScannerAgent | Orchestrator (eligibility check → research trigger) | Scanner finds qualifying setup |
| `EarningsApproachingEvent` | CalendarContextAgent | PortfolioMonitorAgent, OvernightRiskAgent, MorningGameplanAgent | Earnings within N days on held OR watchlist symbol |
| `EarningsResultEvent` | NewsWatcherAgent | OvernightIntelligenceAgent, TrailingStopAgent (stop recalc), PositionMonitorAgent | Earnings released (after-hours or pre-market) |
| `MacroEventApproachingEvent` | CalendarContextAgent | MorningGameplanAgent, RiskGuardAgent (widen stops) | FOMC, Riksbank meeting within 24h |
| `DividendExDateEvent` | CalendarContextAgent | PortfolioMonitorAgent | Ex-dividend date on held symbol |

### Risk & Protocol Events

| Event | Emitter | Subscribers | Trigger |
|---|---|---|---|
| `BadDayStep1Event` | BadDayProtocolService | RiskGuardAgent (reduce sizes), AlertService | 2 consecutive losses OR >1% daily loss |
| `BadDayStep2Event` | BadDayProtocolService | RiskGuardAgent (minimal trading), AlertService | 3 consecutive losses OR >2% daily loss |
| `BadDayStep3Event` | BadDayProtocolService | RiskGuardAgent (halt), WatchlistMonitorAgent (pause), ScannerAgent (pause), AlertService | >3% daily loss |
| `DailyLossLimitEvent` | BadDayProtocolService | ExecutionAgent (block orders), AlertService | Daily loss = maxDailyLoss |
| `BrokerHealthFailedEvent` | BrokerRouterService | AlertService, ExecutionAgent (use fallback) | Broker healthCheck() fails |
| `AuthExpiredEvent` | BrokerAdapter | AlertService (prompt user), ExecutionAgent (block until refreshed) | 401 from broker API |
| `LLMFallbackUsedEvent` | LLMRouter | event_log, AlertService (low priority) | Primary LLM fails, fallback used |
| `LLMFailedAllProvidersEvent` | LLMRouter | Orchestrator (pause LLM agents), AlertService (critical) | All providers fail |

### Goal & Session Events

| Event | Emitter | Subscribers | Trigger |
|---|---|---|---|
| `GoalActivatedEvent` | API (user action) | Orchestrator (start loop), WatchlistBuilderAgent, SymbolLockManager | User approves goal |
| `GoalPausedEvent` | API (user action) | Orchestrator (pause loop), WatchlistMonitorAgent (pause for goal) | User pauses goal |
| `GoalStoppedEvent` | API (user action) | ExecutionAgent (close positions if configured), SymbolLockManager (release locks) | User stops goal |
| `SessionStartedEvent` | MarketPhaseStateMachine | Orchestrator, all monitoring agents | Market opens |
| `SessionEndedEvent` | MarketPhaseStateMachine | SessionReviewAgent, OvernightRiskAgent | Market closes |

---

## 3. Agent Trigger Matrix

What causes each agent to run. Every agent has exactly one or more defined triggers — nothing should fire without a reason.

### Planning Layer

| Agent | Triggers | Outputs |
|---|---|---|
| OvernightIntelligenceAgent | Scheduled: 06:30 CET weekdays | OvernightBriefing → stored in DB |
| MorningGameplanAgent | OvernightIntelligenceAgent completes | DailyGameplan → stored in `gameplan_config` |
| WatchlistBuilderAgent | MorningGameplanAgent completes, GoalActivatedEvent | WatchlistEntries → stored in `watchlist_entries` |

### Market Context Layer

| Agent | Triggers | Outputs |
|---|---|---|
| MarketContextAgent | Polling: every 60s during market hours | MarketContext → stored in memory + DB; fires RegimeChangedEvent, MarketSelloffEvent, MarketCrisisEvent |
| RegimeDetectorAgent | MarketContextAgent data update | RegimeChangedEvent |
| ScannerAgent | Scheduled: every 5 min during market hours; PreMarketPrepStarted | ScanAlertEvent per qualifying setup |
| SocialIntelligenceAgent | Scheduled: every 15 min; UnusualSocialActivityEvent threshold check | SocialSignal per tracked symbol; UnusualSocialActivityEvent, SqueezeAccelerationEvent |
| CalendarContextAgent | PreMarketPrepStarted; OrderFilledEvent; Scheduled: daily refresh | EarningsApproachingEvent, MacroEventApproachingEvent, DividendExDateEvent |

### Research Layer

| Agent | Triggers | Outputs |
|---|---|---|
| ResearchBatchAgent | ResearchRequestedEvent (from Orchestrator) | Spawns parallel: FundamentalAnalyst, TechnicalAnalyst, SentimentAnalyst. Fires ResearchCompletedEvent when all done. |
| FundamentalAnalystAgent | Spawned by ResearchBatchAgent | FundamentalReport → stored in DB |
| TechnicalAnalystAgent | Spawned by ResearchBatchAgent; PreMarketPrepStarted | TechnicalReport → stored in DB |
| SentimentAnalystAgent | Spawned by ResearchBatchAgent | SentimentReport → stored in DB |

### Signal Layer

| Agent | Triggers | Outputs |
|---|---|---|
| HypothesisAgent | ResearchCompletedEvent; EntryTriggerEvent (for pre-computed re-check) | HypothesisCreatedEvent |
| SignalScorerAgent | HypothesisCreatedEvent | SignalGeneratedEvent (≥threshold) OR SignalBelowThresholdEvent (<threshold, >0.5) OR SignalDiscardedEvent (<0.5) |
| CorrelationCheckerAgent | SignalGeneratedEvent | CorrelationCheckPassedEvent OR CorrelationCheckFailedEvent |

### Risk Layer

| Agent | Triggers | Outputs |
|---|---|---|
| RiskGuardAgent | CorrelationCheckPassedEvent | Runs hard rules (code). RiskApprovedEvent OR RiskRejectedEvent |
| SoftRiskAgent | RiskApprovedEvent (after hard checks pass) | Refines position size. Emits SizedPositionEvent |
| OvernightRiskAgent | Scheduled: 15:00 daily; EarningsApproachingEvent | OvernightAssessment per position → PendingActions for reductions |

### Execution Layer

| Agent | Triggers | Outputs |
|---|---|---|
| EntryTimingAgent | SizedPositionEvent from SoftRiskAgent | Entry timing decision: NOW / WAIT_FOR_PULLBACK / STAGED. Emits EntryDecisionEvent |
| ExecutionAgent | EntryDecisionEvent; StopHitEvent (hard); TrailingStopHitEvent (hard); TargetHitEvent (via PortfolioMonitor → PendingAction approval); OvernightRisk PendingAction approved | Places order via BrokerRouterService. Fires OrderSubmittedEvent |
| BrokerRouterAgent | Called by ExecutionAgent | Returns correct BrokerAdapter for exchange. Health check + fallback. |

### Monitoring Layer

| Agent | Triggers | Outputs |
|---|---|---|
| WatchlistMonitorAgent | MarketOpenedEvent (activate); MarketClosedEvent (pause); Polling: every 15s during INTRADAY, 5s during VOLATILE | EntryTriggerEvent when price crosses entry level |
| PositionMonitorAgent | PositionOpenedEvent (add position); PositionClosedEvent (remove); RegimeChangedEvent; BreakingNewsEvent; TargetHitEvent | Coordinates sub-agents. Creates PendingActions for soft decisions. |
| PriceWatcherAgent | PositionOpenedEvent (add symbol); MarketOpenedEvent; Polling schedule per phase | StopHitEvent, TargetHitEvent, VWAPCrossEvent, VolumeAnomalyEvent |
| ThesisCheckerAgent | Scheduled: every 15 min per position; BreakingNewsEvent (immediate); VWAPCrossEvent (on held symbols) | ThesisInvalidatedEvent OR ThesisConfirmedEvent |
| NewsWatcherAgent | Polling: every 2 min for held + watchlist symbols; MarketClosedEvent (continue for after-hours) | BreakingNewsEvent, EarningsResultEvent |
| TrailingStopAgent | TargetHitEvent (T1 → breakeven, T2 → trail); PriceTickEvent (update trail); EarningsResultEvent (recalc) | StopAdjustedEvent, TrailingStopHitEvent |
| ShortInterestMonitorAgent | Scheduled: daily 16:00 (after FI publishes) | Updates symbol_registry short data; fires SqueezeAlertEvent if conditions met |

### Learning Layer

| Agent | Triggers | Outputs |
|---|---|---|
| EvaluatorAgent | PositionClosedEvent | TradeEvaluation stored in DB; lessons → MemoryConsolidatorAgent |
| SessionReviewAgent | SessionEndedEvent | SessionReview stored in DB; GameplanRecommendations → gameplan_config |
| MemoryConsolidatorAgent | Scheduled: nightly; EvaluatorAgent completes (batch) | Standing lessons → Orchestrator context; updates symbol_registry with performance history |

---

## 4. Critical Data Flows

The most important paths through the system — traced end-to-end.

### Flow A: Morning → Trade Execution

```
06:30 OvernightIntelligenceAgent
         ↓ OvernightBriefing
07:00 MorningGameplanAgent
         ↓ DailyGameplan (stored in gameplan_config)
07:30 WatchlistBuilderAgent
         ↓ WatchlistEntries (stored in watchlist_entries)
08:45 PreMarketPrepStarted
         ↓ triggers parallel:
         ├── TechnicalAnalystAgent (runs on all watchlist symbols)
         └── CalendarContextAgent (earnings/event check)
09:00 MarketOpenedEvent
         ↓ activates:
         ├── MarketContextAgent (polling)
         ├── WatchlistMonitorAgent (watching entry levels)
         └── NewsWatcherAgent (polling)
         (first 30 min: MARKET_OPEN phase — no entries)
09:30 Phase → INTRADAY_NORMAL
         ↓ WatchlistMonitorAgent watching
[T+N min] EntryTriggerEvent (price crosses entry level)
         ↓
         HypothesisAgent (reads stored research + social signal + gameplan)
         ↓ HypothesisCreatedEvent
         SignalScorerAgent
         ↓ SignalGeneratedEvent
         CorrelationCheckerAgent
         ↓ CorrelationCheckPassedEvent
         RiskGuardAgent (hard rules)
         ↓ RiskApprovedEvent
         SoftRiskAgent (sizing)
         ↓ SizedPositionEvent
         EntryTimingAgent
         ↓ EntryDecisionEvent { timing: NOW }
         ExecutionAgent → BrokerRouterService → Nordnet
         ↓ OrderSubmittedEvent
         OrderStateManager (PENDING → SUBMITTED → FILLED)
         ↓ OrderFilledEvent
         ├── PositionMonitorAgent activated
         ├── PriceWatcherAgent adds symbol
         ├── CalendarContextAgent checks events
         └── SymbolLockManager acquires lock
```

### Flow B: Stop Hit → Position Closed → Evaluation

```
PriceWatcherAgent: price ≤ stopPrice
         ↓ StopHitEvent (with correlationId)
         ExecutionAgent:
           1. OrderStateManager.cancelAllPending(symbol)   ← Gap #10 fix
           2. broker.placeOrder(SELL MARKET)               ← Gap #9 fix
         ↓ OrderFilledEvent (correlationId inherited)
         OrderStateManager: SUBMITTED → FILLED
         ↓ PositionClosedEvent (correlationId inherited)
         ├── SymbolLockManager.release(symbol)
         ├── BadDayProtocolService.recordLoss(amount)
         │     ↓ if threshold → BadDayStepNEvent
         ├── SlippageTracker.record(stopPrice, fillPrice)
         ├── WatchlistMonitorAgent.setCooldown(symbol, 60min)  ← Gap #11 fix
         └── EvaluatorAgent (async)
               ↓ TradeEvaluation stored
               MemoryConsolidatorAgent (batched nightly)
```

### Flow C: Breaking News → Thesis Check → Exit

```
NewsWatcherAgent: negative headline found for held symbol
         ↓ BreakingNewsEvent { correlationId: X }
         ├── ThesisCheckerAgent (immediate, overrides 15-min schedule)
         │     reads: original thesis, news content
         │     LLM: is thesis still valid?
         │     ↓ ThesisInvalidatedEvent { correlationId: X }
         │     PortfolioMonitorAgent
         │     ↓ PendingAction { type: THESIS_INVALIDATED,
         │                       autoExecuteWindowMs: 45000,
         │                       correlationId: X }
         │     AlertService → HIGH priority notification
         │     [45 seconds pass, no user response]
         │     ExecutionAgent: SELL at market
         └── AlertService: immediate notification to user
```

### Flow D: Scanner → Developing Signal → Squeeze Trade

```
ScannerAgent: finds unusual volume + VWAP reclaim
         ↓ ScanAlertEvent { symbol, trigger }
         Orchestrator: eligibility check (registry ✅, avoidList ✅, goal criteria ✅)
         ↓ ResearchRequestedEvent
         ResearchBatchAgent → parallel research
         ↓ ResearchCompletedEvent
         HypothesisAgent → score: 0.61 (below 0.70 threshold)
         SignalScorerAgent
         ↓ SignalBelowThresholdEvent
         WatchlistMonitorAgent: adds entry with status DEVELOPING
         [later...] SocialIntelligenceAgent: squeeze score rises to 8.1
         ↓ SqueezeAccelerationEvent
         Orchestrator: triggers ResearchRequestedEvent (fresh cycle)
         [new research → score 0.78 → full approval flow → trade]
```

### Flow E: Multi-Goal Symbol Conflict Resolution

```
Goal A Orchestrator: wants to buy ERIC B
         ↓ SymbolLockManager.acquire('ERIC B', goalA)  →  ✅ acquired
         → proceeds to research → signal → execution
Goal B Orchestrator (simultaneously): wants to buy ERIC B
         ↓ SymbolLockManager.acquire('ERIC B', goalB)  →  ❌ locked by goalA
         → SignalRejectedEvent (reason: SYMBOL_LOCKED)
         → WatchlistEntry status: WAITING_FOR_LOCK
         → Goal B notified: "ERIC B available when Goal A exits"
[Goal A closes position]
         ↓ SymbolLockManager.release('ERIC B', goalA)
         → SymbolLockReleasedEvent
         → Goal B: re-evaluates if ERIC B thesis still valid (fresh mini-research)
```

---

## 5. Polling Schedule Summary

What is running at all times during market hours:

| Component | Interval | Phase | What it checks |
|---|---|---|---|
| MarketContextAgent | 60s | Market hours | Index, VIX, breadth, sector rotation |
| PriceWatcherAgent | 5s | VOLATILE / OPEN | Stop/target/VWAP for each held position |
| PriceWatcherAgent | 15s | INTRADAY_NORMAL | Same |
| PriceWatcherAgent | 60s | POST_MARKET | Same |
| WatchlistMonitorAgent | 5s | VOLATILE / OPEN | Entry triggers on watchlist |
| WatchlistMonitorAgent | 15s | INTRADAY_NORMAL | Same |
| NewsWatcherAgent | 120s | Market hours | News on held + watchlist symbols |
| NewsWatcherAgent | 300s | POST_MARKET | After-hours news |
| ScannerAgent | 300s | Market hours | Full intraday scan |
| SocialIntelligenceAgent | 900s | Market hours | Shareville, Avanza, Telegram |
| ThesisCheckerAgent | 900s | Market hours | Per held position (per schedule) |

---

## 6. State That Must Persist (Database)

Every piece of state that agents depend on. If the system restarts, everything here survives.

| Data | Table | Owner | Consumers |
|---|---|---|---|
| Daily gameplan | `gameplan_config` | MorningGameplanAgent | All agents (read daily context) |
| Watchlist entries + status | `watchlist_entries` | WatchlistBuilderAgent, ScannerAgent | WatchlistMonitorAgent, Orchestrator |
| Active positions + exit plan | `trades` | ExecutionAgent | PriceWatcherAgent, ThesisChecker, TrailingStop |
| Symbol locks | `symbol_locks` | SymbolLockManager | All execution paths |
| Order states | `orders` | OrderStateManager | ExecutionAgent, PositionMonitor |
| Social signals (latest) | `social_signals` | SocialIntelligenceAgent | Research, Risk, Scanner |
| FI short positions | `fi_short_positions` | ShortInterestMonitorAgent | ShortInterestMonitor, Research |
| Trailing stop state | `trailing_stops` | TrailingStopAgent | PriceWatcherAgent |
| Bad day protocol state | `bad_day_state` | BadDayProtocolService | RiskGuard |
| Standing lessons | `standing_lessons` | MemoryConsolidatorAgent | MorningGameplan, HypothesisAgent |
| Agent states | `agent_states` | Each agent | Dashboard, Orchestrator |
| Event log | `event_log` | All agents | Trace Explorer, SessionReview |
| LLM traces | `llm_traces` | LLMRouter | Dashboard LLM Logs |

---

## 7. What Each Agent Reads from the Gameplan

The DailyGameplan is the shared context document. Every agent that makes decisions reads it.

| Agent | What it reads from gameplan |
|---|---|
| WatchlistBuilderAgent | topSetups, focusExchanges, avoidList |
| RiskGuardAgent | maxDailyLoss, riskAppetite, maxPositionSize |
| SoftRiskAgent | riskAppetite (scales position sizes) |
| SignalScorerAgent | marketBias (downgrade signals against bias) |
| EntryTimingAgent | ifThenRules (e.g. "wait for pullback if market choppy") |
| HypothesisAgent | marketBias, biasRationale (context for thesis construction) |
| WatchlistMonitorAgent | avoidList (skip symbols on avoid list) |
| ScannerAgent | focusExchanges, avoidList |
| OvernightRiskAgent | riskAppetite (how aggressively to reduce positions) |

---

## 8. LLM Call Budget Estimate

Rough estimate per trading session to understand cost + latency profile:

| Agent | Calls/session | Model | ~Tokens each | Notes |
|---|---|---|---|---|
| OvernightIntelligenceAgent | 1 | claude-sonnet | 3,000 | Once, pre-market |
| MorningGameplanAgent | 1 | claude-sonnet | 4,000 | Once, high quality needed |
| TechnicalAnalystAgent | 5–10 | groq/llama | 1,500 | Per watchlist symbol |
| SentimentAnalystAgent | 5–10 | ollama | 800 | Per symbol, local |
| HypothesisAgent | 2–5 | claude-sonnet | 2,500 | Per signal candidate |
| SignalScorerAgent | 2–5 | groq | 500 | Fast scoring |
| SoftRiskAgent | 2–5 | claude-haiku | 800 | Per approved signal |
| EntryTimingAgent | 2–5 | claude-haiku | 400 | Per entry |
| ThesisCheckerAgent | 3–8 | groq/llama | 1,200 | Per check per position |
| SentimentAnalystAgent (news) | 10–20 | ollama | 300 | Each news item |
| OvernightRiskAgent | 1 | claude-sonnet | 2,000 | Once, post-market |
| SessionReviewAgent | 1 | claude-sonnet | 3,000 | Once, post-session |
| EvaluatorAgent | 1–5 | claude-haiku | 1,500 | Per closed trade |

Estimated: **~40–80 LLM calls per session**. Heavier on Groq/Ollama for speed-sensitive tasks, reserved Claude Sonnet for strategic decisions. Roughly €0.50–2.00/day in API costs at current prices.
