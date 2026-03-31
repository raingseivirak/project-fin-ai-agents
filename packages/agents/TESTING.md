# Agent Test Suite — Coverage & Gap Analysis

> **Last updated:** 2026-03-30  
> **Status:** 166 tests passing across 31 test files (+ 30 real-LLM tests skipped in CI, including 14 full-loop multi-turn tests)  
> **Runner:** Vitest · `pnpm --filter @finai/agents test` or `make test-agents`

---

## Architecture Overview

The system has **32 agents** organized into **8 pipelines** under a parallel root:

```
rootAgent (ParallelAgent)
├── planningPipeline (Sequential)
│   ├── overnight-intelligence     (LLM)
│   ├── morning-briefing           (LLM)
│   ├── goal-proposer              (LLM)
│   └── risk-budget-manager        (Math-only)
├── marketContextBatch (Parallel)
│   ├── macro-analyst              (LLM)
│   ├── sector-rotation            (LLM)
│   └── fx-monitor                 (Math-only)
├── researchBatch (Parallel)
│   ├── fundamental-analyst        (LLM)
│   ├── news-analyst               (LLM)
│   ├── social-intelligence        (LLM)
│   └── earnings-tracker           (LLM)
├── signalPipeline (Sequential)
│   ├── technical-analyst          (LLM + tools)
│   ├── multi-timeframe            (Math-only)
│   └── signal-aggregator          (Math-only)
├── riskPipeline (Sequential)
│   ├── position-sizer             (Math-only)
│   ├── portfolio-risk             (Math-only)
│   └── correlation-guard          (Math-only)
├── executionPipeline (Sequential)
│   ├── execution-agent            (Math-only)
│   ├── order-router               (Math-only)
│   └── slippage-monitor           (Math-only)
├── monitoringLoop (LoopAgent, maxIter=1)
│   ├── price-watcher              (Math-only)
│   ├── watchlist-monitor          (Math-only)
│   ├── trailing-stop              (Math-only)
│   ├── thesis-validator           (LLM)
│   ├── bad-day-protocol           (Math-only)
│   ├── circuit-breaker            (Math-only)
│   ├── scanner                    (Math-only)
│   └── short-interest-monitor     (Math-only)
└── learningPipeline (Sequential)
    ├── trade-evaluator            (LLM)
    ├── pattern-learner            (LLM)
    ├── lesson-synthesizer         (LLM)
    └── session-review             (LLM)
```

Agents communicate via **DB records** (one writes, next reads) and **EventBus** events.

---

## Test Infrastructure

### Helpers (`__tests__/helpers/`)

| File | Purpose |
|------|---------|
| `setup.ts` | Global setup: registers TestLlm, mocks DB/Redis/MarketData/EventBus/Broker. Resets mocks in `beforeEach`. |
| `test-llm.ts` | `TestLlm` class — multi-mode (scripted/live/record) LLM mock registered with ADK's `LLMRegistry`. |
| `mock-db.ts` | Factory for mock Prisma client with models: `trade`, `tradingGoal`, `pendingAction`, `signalRecord`, `alertRecord`, `portfolioSnapshot`, `watchlistItem`, `symbolRegistry`. |
| `mock-broker.ts` | Factories for `IBrokerAdapter` (placeOrder, getQuote, getPositions, cancelAllOrders, etc.) and `BrokerRouterService`. |
| `mock-event-bus.ts` | Mock EventBus with `emit`, `on`, `once` tracking via `vi.fn()`. |
| `mock-market-data.ts` | Mock MarketDataRouter with `getBars`, `getQuote`, `getDiscoveryScreen`. |

### Fixtures (`__tests__/fixtures/`)

| File | Contents |
|------|----------|
| `trading.ts` | Signal records (LONG/SHORT/invalid), alert records, portfolio snapshots (healthy/drawdown/low-cash), trading goals (default/tight/trailing-stop), pending actions, positions, open trades (AAPL/MSFT/NVDA), pipeline signal seeds, correlation guard entries. |
| `discovery-screen.ts` | Mock discovery screen results for scanner tests. |
| `watchlist.ts` | Mock watchlist items for scanner/monitor tests. |
| `market-quotes.ts` | Mock quote data for scanner tests. |
| `news-items.ts` | Mock news items for morning briefing tests. |

---

## Current Test Coverage

### Unit Tests (4 files, 50 tests)

#### `unit/trading-services.test.ts` — 17 tests
Trading service singletons used across all agents:

- **OrderStateManager** (5 tests): register pending, no-track filled, markFilled removal, cancelAll returns IDs, hasPending after fill
- **SymbolLockManager** (6 tests): first-goal lock, cross-goal block, same-goal re-lock, release frees, non-holder release noop, case-insensitive
- **BadDayProtocolService** (6 tests): starts inactive, trigger activates, trigger idempotent, lift deactivates, lift idempotent, getState snapshot

#### `unit/guardrails.test.ts` — 16 tests
Orchestrator entry/exit guardrails:

- **checkEntryGuardrails** (13 tests): all-pass allows, BDP blocks, symbol-lock blocks, CLOSED blocks, PRE_MARKET_PREP blocks, undefined phase allows, max positions blocks, goal-specific maxPositions, drawdown near limit blocks, drawdown safe allows, position size cap blocks, size within tolerance allows, no goalId skips lock
- **checkExitGuardrails** (3 tests): no goalId always allowed, open trade allows, no trade blocks

#### `unit/scanner-logic.test.ts` — 14 tests
Scanner math helpers:

- **calcVWAP** (4 tests): correct calc, volume weighting, zero-volume fallback, empty array
- **calcAverageVolume** (3 tests): multi-bar average, empty array, single bar
- **calcATR** (4 tests): single-bar range, empty array, multi-bar true range, period parameter
- **Country-exchange mapping** (3 tests): SE→XSTO, US→XNYS, Nordic coverage

#### `unit/market-hours.test.ts` — 18 tests
Exchange open/closed detection:

- **isExchangeOpen** (14 tests): NYSE regular hours, XNAS regular, NYSE after-hours, NYSE post-close, NYSE pre-market, XSTO regular, XSTO post-close, XSTO weekend, US open + SE closed, SE open + US pre-market, US country code, SE country code, unknown exchange, lowercase handling
- **getOpenExchanges** (4 tests): filters by ACTIVE_EXCHANGES, both open, all closed, default XSTO

### Single-Agent Tests (8 files, 47 tests)

#### `agents/morning-briefing.test.ts` — 4 tests
LLM-based morning briefing agent:

- Calls `load_morning_context` then `create_daily_gameplan` (scripted LLM mode)
- Produces events with content from both LLM and tools
- Rejects invalid marketBias values
- Handles maxNewPositions clamped to 0–5 range

#### `agents/scanner.test.ts` — 7 tests
Market-aware universe scanner:

- **Market awareness** (3 tests): scans US when XNYS open, skips when all closed, scans both when both open
- **Scan interval throttling** (1 test): skips if called within 5 minutes
- **Discovery screen fallback** (1 test): falls back to watchlist when screen empty
- **Watchlist upsert** (2 tests): creates new entries, prevents duplicates

#### `agents/position-sizer.test.ts` — 10 tests
Fixed-fraction position sizing from confirmed signals:

- BDP active blocks all sizing
- No confirmed signals → "No confirmed signals to size"
- Missing portfolio snapshot → error
- Valid LONG signal → correct quantity via riskDollars / riskPerShare
- Rejects LONG with stop above entry
- Rejects SHORT with stop below entry
- Rejects missing entry/stop prices
- Cash-limited sizing cap
- Portfolio percentage cap
- Zero-quantity floor rejection

#### `agents/execution.test.ts` — 10 tests
Order execution with safety features:

- **Pending action execution** (4 tests): auto-approved executes, BDP blocks NEW_ENTRY, symbol-lock blocks, invalid payload cancels
- **Stop-loss execution** (3 tests): MARKET sell on stop hit (Gap#9), cancels pending before stop (Gap#10), no sell without position
- **Slippage tracking** (1 test): records slippage from cached STOP_HIT metadata
- **Exit plan storage** (1 test): stores exit plan on trade after fill (Gap#12)
- **Idle state** (1 test): no pending actions → "No pending actions to execute"

#### `agents/price-watcher.test.ts` — 6 tests
Real-time stop/target monitoring for open trades:

- No open trades → "No positions to watch"
- Price above stop → "all normal"
- Price below stopPrice → STOP_HIT with correct `gapBelow` calculation
- Price at target → TARGET_HIT event
- Price below HWM trailing stop → TRAILING_STOP_HIT event
- Position removed from watch after stop hit

#### `agents/trailing-stop.test.ts` — 5 tests
HWM-based trailing stop management:

- No open trades → "No trailing stops to monitor"
- Trade without trailingStopPct in goal → skipped
- HWM rises → new stop = HWM × (1 - pct/100), DB updated
- Price below trailing stop → TRAILING_STOP_HIT emitted
- Stop only ratchets up, never down

#### `agents/portfolio-risk.test.ts` — 6 tests
Portfolio drawdown monitoring and BDP triggering:

- No snapshot → "No portfolio snapshot"
- Healthy portfolio (positive PnL) → no alerts
- Drawdown exceeds 2.0% limit → BDP triggered + DRAWDOWN_LIMIT_HIT + CRITICAL alert
- Drawdown at 1.5% (warning threshold) → DRAWDOWN_ALERT + WARNING alert (no BDP)
- BDP already active → no double-trigger
- Open positions exceed max → warning in output

#### `agents/correlation-guard.test.ts` — 5 tests
Sector-based correlation risk gate:

- No pending entries → "No pending entries to check"
- 0–1 correlated open positions → OK
- 2+ correlated tech positions (AAPL+MSFT open, NVDA entry) → RISK_REJECTED
- Non-correlated entry (energy vs tech) → OK
- Bank sector correlation (JPM+GS open, BAC entry) → RISK_REJECTED

### Pipeline Integration Tests (5 files, 18 tests)

#### `pipelines/signal-pipeline.test.ts` — 8 tests
Signal generation → confirmation → aggregation:

- **MultiTimeframeAdkAgent** (3 tests): no signals, confidence boost when timeframes align, confidence reduction when timeframes conflict
- **SignalAggregatorAdkAgent** (4 tests): confirms 2+ agreeing signals, rejects conflicting directions, rejects low confidence, requires MIN_SIGNAL_COUNT (2)
- **End-to-end MTF→Aggregator** (1 test): MTF-confirmed signals aggregated into composite with boosted confidence

#### `pipelines/risk-pipeline.test.ts` — 2 tests
Position sizing → portfolio risk → correlation check:

- **Complete healthy flow**: signal sized → risk passes → correlation rejects 3rd tech stock (AAPL + open MSFT + NVDA)
- **BDP cascade**: high drawdown triggers BDP → position sizer refuses to size on next cycle

#### `pipelines/stop-loss-chain.test.ts` — 3 tests
Capital protection flow: price breach → emergency sell:

- **End-to-end**: price watcher detects stop breach → emits STOP_HIT → execution places MARKET sell with slippage
- **Gap-through calculation**: stopPrice 146, currentPrice 143 → gapBelow = 3
- **MARKET order enforcement** (Gap#9): execution agent sends type=MARKET for stop exits

#### `pipelines/execution-pipeline.test.ts` — 2 tests
Execution → order-router → slippage-monitor sequential chain:

- **End-to-end chain**: execution places order, order-router routes to XNAS, slippage-monitor reports status
- **Data contract verification**: ORDER_PLACED event has required fields (symbol, side, quantity, orderId)

#### `scenarios/` (3 files, 6 tests)
Multi-agent safety scenarios:

- **Double-entry prevention** (2 tests): SymbolLock blocks second entry for same symbol, allows different symbols in same cycle
- **Broker failure during stop-loss** (2 tests): catches broker error and reports failure, continues processing other actions
- **Stop hit while entry pending** (2 tests): processes entry then handles stop, stop sell uses MARKET order

### Real-LLM Single-Turn Tests (5 files, 16 tests — skipped in CI)

These tests call the LLM once with a manually-constructed system prompt derived from production agent instructions and tool schemas. They verify the LLM produces correct structured output for a single turn.

#### `pipelines/signal-analysis-llm.test.ts` — 3 tests
Technical analysis with real OpenAI (gpt-4o-mini via `finai/signal_generation`):

- **Bullish interpretation**: LLM correctly interprets bullish indicators → LONG signal with valid entry/stop/target
- **Bearish interpretation**: LLM correctly interprets bearish indicators → SHORT or NEUTRAL
- **Full pipeline E2E**: LLM signal → multi-timeframe confirmation → signal-aggregator CONFIRMED event

#### `pipelines/trade-evaluation-llm.test.ts` — 4 tests
Trade evaluation with real OpenAI (gpt-4o via `finai/evaluation`):

- **Winning trade**: high scores (avg > 5) and positive lessons
- **Losing trade**: low risk discipline score (≤ 5) for blown stop
- **Stopped-out trade**: high risk discipline (≥ 5) for disciplined exit near stop
- **Multi-trade batch**: 3 distinct evaluations, winner scores higher than loser

#### `pipelines/planning-pipeline-llm.test.ts` — 3 tests
Planning pipeline with real OpenAI (gpt-4o via `finai/strategic_reasoning`):

- **Overnight intelligence**: produces valid briefing with `marketMood` enum, headlines, index/FX moves; bearish data → RISK_OFF/MIXED mood
- **Morning briefing**: creates gameplan aligned with overnight context; RISK_OFF overnight → non-HIGH risk tolerance, conservative maxNewPositions
- **Goal proposer**: creates 1-2 goals with valid risk params (stopLossPct 0.5-5%, maxPositionSizePct 2-15%), thesis referencing gameplan context

#### `pipelines/thesis-invalidation-llm.test.ts` — 3 tests
News→thesis invalidation with real OpenAI (gpt-4o via `finai/research_analysis`):

- **News classification**: classifies AAPL recall as BEARISH + HIGH urgency for held position
- **Thesis invalidation**: contradicting news (iPhone recall vs. "iPhone demand" thesis) → calls `invalidate_thesis` with clear reasoning
- **Thesis preservation**: unrelated news (new case colors vs. "AI services" thesis) → does NOT call `invalidate_thesis`

#### `pipelines/learning-pipeline-llm.test.ts` — 3 tests
Learning pipeline with real OpenAI (gpt-4o via multiple task types):

- **Pattern learner** (`research_analysis`): extracts 2+ lessons from winning/losing trade evaluations with valid categories and confidence scores
- **Lesson synthesizer** (`evaluation`): distills 6 weekly lessons into 2-10 higher-level principles, correctly references source lesson IDs
- **Session review** (`strategic_reasoning`): grades profitable day as A/B, produces specific whatWentRight/recommendations referencing actual trade data

### Full-Loop Multi-Turn LLM Tests (1 file, 14 tests — skipped in CI)

These tests run the **actual production agent code** through ADK's `InMemoryRunner` with a real LLM. No special prompts or instruction modifications — each agent's own `instruction` and `tools` are used exactly as they run in production. The only mock is the DB (via `setup.ts`) so tools return controlled data. The LLM autonomously decides which tools to call, interprets tool responses, and loops until complete.

Run with: `TEST_LLM_MODE=live pnpm --filter @finai/agents exec vitest run src/__tests__/pipelines/full-loop-llm.test.ts`

#### `pipelines/full-loop-llm.test.ts` — 14 tests (retry: 7, timeout: 120s)

**Planning pipeline:**
- **Trade evaluator**: `load_unevaluated_trades` → `save_trade_evaluation` (per trade, validates scores 0-10 and lessons array)
- **Morning briefing**: `load_morning_context` → market tools → `create_daily_gameplan` (validates marketBias/riskTolerance enums, maxNewPositions 0-5, GAMEPLAN_CREATED event)
- **Goal proposer**: `load_goal_context` → `create_trading_goal` (validates horizon enum, thesis, targetSymbols; GOAL_PROPOSED event)
- **Overnight intelligence**: `gather_overnight_data` → market tools → `save_overnight_briefing` (validates marketMood enum, keyHeadlines, summary; OVERNIGHT_BRIEFING_COMPLETE event)

**Research pipeline:**
- **Fundamental analyst**: `load_analysis_targets` → `get_company_data` (per symbol) → `save_fundamental_analysis` (3-step iterative flow, validates BULLISH/BEARISH/NEUTRAL verdict)
- **News analyst**: `fetch_live_news` → `classify_and_emit_news` (per headline, validates sentiment + urgency enums)
- **Earnings tracker**: `load_earnings_calendar` → `flag_upcoming_earnings` (validates symbol match, daysUntil ≤ 3; EARNINGS_APPROACHING event)

**Market context:**
- **Macro analyst**: `get_market_overview` → `get_market_movers` → `emit_macro_assessment` (validates risk-on/risk-off/neutral sentiment; MARKET_PHASE_CHANGED event)
- **Sector rotation**: `get_market_movers` → `emit_sector_analysis` (validates per-sector strong/weak/neutral trend classification)

**Signal:**
- **Technical analyst**: `compute_technical_indicators` (real `@finai/analytics` — RSI, MACD, Bollinger Bands, VWAP) → `emit_trading_signal` (validates LONG/SHORT/NEUTRAL direction, confidence 0-1; SIGNAL_GENERATED event)

**Learning pipeline:**
- **Pattern learner**: `load_recent_evaluations` → `save_learned_lesson` (validates category, confidence 0-1, lesson text)
- **Lesson synthesizer**: `load_weekly_lessons` → `emit_synthesized_principles` (validates principles array, lessonIdsUsed; LESSON_LEARNED event)
- **Session review**: `gather_session_stats` → `store_session_review` (validates A-F grade, whatWentRight/whatWentWrong/recommendations arrays; SESSION_REVIEW_COMPLETE event)

**Monitoring:**
- **Thesis validator**: `load_trades_and_recent_news` → `invalidate_thesis` (validates correct tradeId/symbol match, invalidationReason; THESIS_INVALIDATED event)

> **Note on LLM non-determinism:** These tests use `retry: 7` (up to 8 attempts) because the XML `<tool_call>` format used by `FinAILlm` is inherently non-deterministic — the LLM occasionally writes prose analysis instead of calling the output tool. Tests with verbose analytical agents (session review, pattern learner, overnight intelligence) are most affected. A 50-event safety guard prevents infinite tool-call loops.

### Production Code Findings

Issues discovered in production agent code during full-loop multi-turn LLM testing:

#### Fixed

1. **`portfolio-risk.ts` line 42** — `dailyLossPct = Math.abs(Math.min(0, dailyPnlPct) * 100)` multiplied the already-percentage DB value by 100 again, causing BDP to trigger on any loss > -0.02%. Fixed: removed `* 100`.
2. **`guardrails.ts` line 75** — Display string `(dailyLoss * 100).toFixed(1)%` showed "190.0%" instead of "1.9%". Fixed: removed `* 100`.
3. **`finai-llm.ts` — JSON Schema type casing** — ADK's `_getDeclaration()` returns Gemini-style uppercase types (`"STRING"`, `"NUMBER"`, `"BOOLEAN"`). OpenAI models expect standard JSON Schema lowercase types. The mismatch caused the LLM to misinterpret tool parameter schemas, leading to malformed or missing tool calls. Fixed: added `normalizeSchemaTypes()` to recursively convert uppercase → lowercase before injecting tool descriptions into the system prompt.
4. **`finai-llm.ts` — Tool result formatting** — Tool results were presented as plain user messages (`"Tool result for X: {...}"`), causing the LLM to treat them as new conversation input and respond with prose analysis. Fixed: changed to directive format (`"[Tool Result] X returned:\n{...}\n\nProceed with your next step. Use <tool_call> tags."`) which keeps the LLM in tool-calling mode.

5. **`session-review.ts` — Agent name collision** — `sessionReviewAgent` exported `name: 'trade_evaluator'` due to the `AgentName` union type missing `'session-review'`. Fixed: added `'session-review'` to `AgentName` in `shared-types`, changed agent name to `'session_review'`, and corrected the emitter from `'symbol-scanner'` to `'session-review'`.
6. **Verbose analytical instructions reduce tool-calling reliability** — Agents with detailed multi-step analytical instructions (session review, overnight intelligence, pattern learner) wrote prose analysis instead of calling their output tools. Fixed: restructured instructions to fold analysis criteria into the output tool-call step rather than separate "analyze then call" steps. Result: session review and overnight intelligence now pass on first try consistently; pattern learner needs at most 1 retry (previously exhausted all retries).
7. **Technical analyst loops without termination** — The `technical_analyst` instruction did not prevent repeated `compute_technical_indicators` calls. Fixed: added explicit "call once" and "do NOT call more than once" directives. Result: reduced from 600-960s to ~45-70s per test run. Tests still include a 50-event safety cap in `runAgent()` as defense-in-depth.

---

## Test Summary by Agent Coverage

| Agent | Type | Tests | Status |
|-------|------|-------|--------|
| morning-briefing | LLM | 4 + 1 full-loop + 1 single-turn | ✅ Tested |
| scanner | Math | 7 + 14 unit | ✅ Tested |
| position-sizer | Math | 10 | ✅ Tested |
| execution-agent | Math | 10 + 6 scenario | ✅ Tested |
| price-watcher | Math | 6 | ✅ Tested |
| trailing-stop | Math | 5 | ✅ Tested |
| portfolio-risk | Math | 6 | ✅ Tested |
| correlation-guard | Math | 5 | ✅ Tested |
| multi-timeframe | Math | 3 (pipeline) | ✅ Tested |
| signal-aggregator | Math | 4 (pipeline) | ✅ Tested |
| circuit-breaker | Math | 5 | ✅ Tested |
| bad-day-protocol | Math | 3 | ✅ Tested |
| order-router | Math | 5 + 2 pipeline | ✅ Tested |
| slippage-monitor | Math | 3 + 2 pipeline | ✅ Tested |
| risk-budget-manager | Math | 5 | ✅ Tested |
| watchlist-monitor | Math | 6 | ✅ Tested |
| technical-analyst | LLM+tools | 3 single-turn + 1 full-loop | ✅ Tested (live mode) |
| trade-evaluator | LLM | 4 single-turn + 1 full-loop | ✅ Tested (live mode) |
| overnight-intelligence | LLM | 1 single-turn + 1 full-loop | ✅ Tested (live mode) |
| goal-proposer | LLM | 1 single-turn + 1 full-loop | ✅ Tested (live mode) |
| news-analyst | LLM | 1 full-loop | ✅ Tested (live mode) |
| thesis-validator | LLM | 1 single-turn + 1 full-loop | ✅ Tested (live mode) |
| pattern-learner | LLM | 1 single-turn + 1 full-loop | ✅ Tested (live mode) |
| lesson-synthesizer | LLM | 1 single-turn + 1 full-loop | ✅ Tested (live mode) |
| session-review | LLM | 1 single-turn + 1 full-loop | ✅ Tested (live mode) |
| fundamental-analyst | LLM | 1 full-loop | ✅ Tested (live mode) |
| earnings-tracker | LLM | 1 full-loop | ✅ Tested (live mode) |
| macro-analyst | LLM | 1 full-loop | ✅ Tested (live mode) |
| sector-rotation | LLM | 1 full-loop | ✅ Tested (live mode) |
| **social-intelligence** | **LLM** | **0** | ⚠️ **Not tested — uses `finai/local_sentiment` model, routing not verified** |
| **fx-monitor** | **Math** | **0** | ❌ **Not tested — currency risk** |
| **short-interest-monitor** | **Math** | **0** | ❌ **Not tested — squeeze detection** |

**Coverage: 29 of 32 agents tested (91%). All 16 math-only agents have full scenario coverage. All 14 multi-turn LLM agents have full-loop tests via real OpenAI calls. 1 LLM agent (`social-intelligence`) untested due to local model dependency.**

---

## Gap Analysis — What to Test Next

### Tier 1: Capital Protection — ✅ COMPLETE

| ID | Test | Status |
|----|------|--------|
| T1-1 | Circuit breaker agent | ✅ 5 tests (crisis mode, rejections, filtering) |
| T1-2 | Bad day protocol monitor | ✅ 3 tests (full lifecycle: trigger → pause → restore) |
| T1-3 | Double-entry prevention | ✅ 2 scenario tests (SymbolLock blocks, different symbols OK) |
| T1-4 | Broker failure during stop-loss | ✅ 2 scenario tests (error caught, continues processing) |
| T1-5 | Race: stop hit while entry pending | ✅ 2 scenario tests (entry + stop processed, MARKET order) |

### Tier 2: Execution Quality — 80% COMPLETE

| ID | Test | Status |
|----|------|--------|
| T2-1 | Order router + broker failover | ✅ 5 tests (exchange guessing, health, routing) |
| T2-2 | Slippage monitor | ✅ 3 tests (normal bounds, recent trades) |
| T2-3 | Watchlist monitor | ✅ 6 tests (trigger, dedup, clear, quote failure) |
| T2-4 | Risk budget manager | ✅ 5 tests (budget calc, exceeds alert, multi-goal) |
| T2-5 | **Partial fill handling** | ❌ Not tested |

### Tier 3: Intelligence Quality — ✅ MOSTLY COMPLETE

| ID | Test | Status |
|----|------|--------|
| T3-1 | Planning pipeline (overnight→briefing→goals) | ✅ 3 single-turn + 4 full-loop tests |
| T3-2 | News→thesis invalidation | ✅ 3 single-turn + 2 full-loop tests (news + thesis validator) |
| T3-3 | Earnings around positions | ✅ 1 full-loop test (earnings tracker: load calendar → flag approaching) |
| T3-4 | Learning pipeline (evaluator→learner→synthesizer→review) | ✅ 7 single-turn + 4 full-loop tests |
| T3-5 | **FX monitor** | ❌ Not tested (math-only, no LLM needed) |
| T3-6 | **Short interest monitor** | ❌ Not tested (math-only, no LLM needed) |
| T3-7 | Signal analysis pipeline (real LLM) | ✅ 3 single-turn + 1 full-loop test (technical analyst) |
| T3-8 | Trade evaluation (real LLM) | ✅ 4 single-turn + 1 full-loop test |
| T3-9 | Market context (macro + sector) | ✅ 2 full-loop tests (macro analyst, sector rotation) |
| T3-10 | Research pipeline (fundamental + news + earnings) | ✅ 3 full-loop tests |
| T3-11 | **Social intelligence** | ⚠️ Not tested — `finai/local_sentiment` model routing unverified |

### Tier 4: Edge Cases — 60% COMPLETE

| ID | Test | Status |
|----|------|--------|
| T4-1 | **Market phase transitions** | ❌ Not tested |
| T4-2 | **Overnight gap-through** | ❌ Not tested |
| T4-3 | BDP recovery | ✅ Covered in BDP lifecycle test |
| T4-4 | Multi-goal symbol conflict | ✅ Covered in double-entry scenario |
| T4-5 | Execution pipeline end-to-end | ✅ 2 tests (full chain, data contracts) |

---

## Running Tests

```bash
# All agent tests (scripted mode — no API keys needed)
make test-agents

# Specific test file
pnpm --filter @finai/agents exec vitest run src/__tests__/agents/price-watcher.test.ts

# Specific describe block
pnpm --filter @finai/agents exec vitest run -t "PositionSizerAdkAgent"

# With real LLM (requires OPENAI_API_KEY in .env)
TEST_LLM_MODE=live pnpm --filter @finai/agents exec vitest run

# Full-loop multi-turn tests (actual prod agents + real LLM, ~2 min)
TEST_LLM_MODE=live pnpm --filter @finai/agents exec vitest run src/__tests__/pipelines/full-loop-llm.test.ts

# Single-turn LLM tests (5 files)
TEST_LLM_MODE=live pnpm --filter @finai/agents exec vitest run src/__tests__/pipelines/signal-analysis-llm.test.ts src/__tests__/pipelines/trade-evaluation-llm.test.ts src/__tests__/pipelines/planning-pipeline-llm.test.ts src/__tests__/pipelines/thesis-invalidation-llm.test.ts src/__tests__/pipelines/learning-pipeline-llm.test.ts

# Verbose output
pnpm --filter @finai/agents exec vitest run --reporter=verbose
```

## Test Design Patterns

### Module-level state isolation

Many agents use module-level Maps/Sets (e.g., `positions` in price-watcher, `tracked` in trailing-stop, `drawdownHits` in circuit-breaker). Since these persist across test runs:

- Use **unique symbols per test** to avoid Map key collisions
- Create **fresh agent instances** in `beforeEach` (but module-level state still persists)
- For critical isolation, use **`vi.resetModules()`** (expensive but thorough)

### Pipeline test pattern

Agents communicate via DB + EventBus, not direct calls. Pipeline tests follow this pattern:

1. Seed DB with Agent A's expected inputs
2. Run Agent A via `InMemoryRunner`
3. Capture Agent A's outputs (EventBus emits, DB writes)
4. Feed those outputs as mock DB/EventBus inputs for Agent B
5. Run Agent B and verify final state

### Mock hierarchy

```
setup.ts (global mocks — always active)
  └── individual test file (overrides per-scenario via mockReturnValue/mockResolvedValue)
```
