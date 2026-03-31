# FinAI v2 — Architecture Plan

> **Goal**: Rebuild FinAI from a "loop with simple logic" into a genuinely intelligent, professional-grade algorithmic trading platform. Multi-agent, multi-broker, multi-currency, multi-model, fully observable.

---

## What Was Wrong With v1

The POC was built incrementally: a scripted loop → add Nordnet → bolt on ReAct → add more agents. The result is:

- Agents are LLM-wrapped functions, not truly autonomous actors
- No real state machine — agents don't understand *what phase* the market is in
- LLM provider is hardcoded (Anthropic only), model routing is manual
- Nordnet was bolted on as a side-effect, not a first-class broker
- No financial calendar awareness (earnings, dividends, corporate actions)
- No understanding of short-side behaviour, order book depth, or microstructure
- No always-on position watcher — stop-losses and targets are only checked when the next scheduled cycle runs (could be 5–30 min later)
- No reactive layer — breaking news on a held position doesn't trigger anything until the next cycle
- No trailing stop or break-even stop management
- No thesis invalidation check — agent never asks "is my original reason to hold still valid?"
- Debugging requires reading log files — no proper event trace or replay

---

## Monorepo Package Structure

```
packages/
  shared-types/        (existing — expand enums, event types, broker types)
  database/            (existing — schema additions for new features)
  llm-router/          (NEW — multi-provider LLM abstraction + task routing)
  calendar/            (NEW — trading calendars, earnings, dividends, corporate actions)
  analytics/           (NEW — TA indicators, risk metrics, portfolio analytics)
  market-data/         (existing — keep adapters, add L2 / order book support)
  broker/              (rework — clean adapter interface, Nordnet + Montrose + IBK + Mock)
  agents/              (MAJOR REWORK — Google ADK-based agent hierarchy)

apps/
  api/                 (existing — extend GraphQL schema for new data types)
  dashboard/           (existing — new pages: Calendar, Trace Explorer)
```

**Build order:**
`shared-types` → `database` → `llm-router` → `calendar` → `analytics` → `market-data` → `broker` → `agents` → `api`

---

## 1. LLM Router (`packages/llm-router`)

### Problem
v1 hardcodes Anthropic Claude everywhere. Switching models = edit every agent.

### Design

A single `LLMRouter` that maps **task types** to **providers**, with a fallback chain and full debug tracing.

```typescript
type TaskType =
  | 'strategic_reasoning'     // goal proposal, portfolio strategy, complex synthesis
  | 'research_analysis'       // fundamental + macro research
  | 'signal_generation'       // signal scoring, pattern recognition
  | 'fast_classification'     // quick label/category decisions
  | 'local_sentiment'         // news sentiment, local-safe tasks
  | 'code_tool_execution'     // structured JSON output, tool calls

interface LLMProvider {
  id: string
  model: string
  call(messages: Message[], tools?: Tool[]): Promise<LLMResponse>
  stream(messages: Message[], tools?: Tool[]): AsyncIterable<LLMChunk>
}

interface TaskRouting {
  primary: LLMProvider
  fallback: LLMProvider
  localFallback?: LLMProvider  // Ollama
}
```

### Supported Providers

| Provider | Package | Models |
|---|---|---|
| **Anthropic** | `@anthropic-ai/sdk` | `claude-sonnet-4-6`, `claude-haiku-4-5-20251001`, `claude-opus-4-6` |
| **Groq** | `groq-sdk` | `llama-3.3-70b`, `mixtral-8x7b`, `gemma2-9b` |
| **Ollama** | OpenAI-compatible endpoint | `llama3.1:8b`, `qwen2.5:7b`, `phi3`, custom |
| **OpenAI** | `openai` | `gpt-4o`, `gpt-4o-mini` (optional/future) |

### Default Task Routing

| Task | Primary | Fallback | Local Option |
|---|---|---|---|
| `strategic_reasoning` | `claude-sonnet-4-6` | `claude-opus-4-6` | — |
| `research_analysis` | `claude-sonnet-4-6` | `groq/llama-3.3-70b` | — |
| `signal_generation` | `groq/llama-3.3-70b` | `claude-haiku-4-5-20251001` | `ollama/qwen2.5` |
| `fast_classification` | `claude-haiku-4-5-20251001` | `groq/gemma2-9b` | `ollama/phi3` |
| `local_sentiment` | `ollama/llama3.1` | `groq/gemma2-9b` | `ollama/llama3.1` |
| `code_tool_execution` | `claude-haiku-4-5-20251001` | `groq/llama-3.3-70b` | — |

### Debug Tracing

Every LLM call emits an `LLMCallTrace` event:
```typescript
interface LLMCallTrace {
  traceId: string
  taskType: TaskType
  provider: string
  model: string
  promptTokens: number
  completionTokens: number
  latencyMs: number
  inputSummary: string   // truncated
  outputSummary: string  // truncated
  toolCalls?: ToolCall[]
  stopReason: string
  fallbackUsed: boolean
  error?: string
}
```

Stored in `llm_traces` table. Queryable from dashboard Trace Explorer.

---

## 2. Trading Calendar (`packages/calendar`)

### Problem
v1 agents have no awareness of *when* things happen. An agent should know "ERIC B reports earnings in 3 days — don't build a large position now."

### Features

**Exchange Calendars**
- NYSE / NASDAQ trading hours, holidays, early closes
- Nasdaq Stockholm (XSTO) trading hours (09:00–17:30 CET), holidays
- Pre-market / post-market session windows

**Corporate Actions Calendar**
- Earnings dates (pre-market / after-market flag)
- Ex-dividend dates, dividend payment dates
- Stock splits, reverse splits
- Rights issues, IPOs
- M&A announcements (tracked from news)

**Macro Events Calendar**
- FOMC meeting dates + decision releases
- US CPI, PPI, NFP, GDP release dates
- ECB, Riksbank (Sweden's central bank) meeting dates
- Swedish macro: Statistiska centralbyrån (SCB) data releases

**Data Sources**
- Earnings: Nordnet's earnings calendar (via session), Polygon.io, or scraping
- Macro: FRED calendar API (free), ForexFactory
- Exchange hours: `exchange-calendars` patterns (implement in TS)

### Interface

```typescript
interface CalendarService {
  isMarketOpen(exchange: Exchange, at?: Date): boolean
  getNextOpen(exchange: Exchange): Date
  getNextClose(exchange: Exchange): Date

  getUpcomingEarnings(symbols: string[], withinDays: number): EarningsEvent[]
  getUpcomingDividends(symbols: string[], withinDays: number): DividendEvent[]
  getUpcomingMacroEvents(withinDays: number): MacroEvent[]

  isEarningsWeek(symbol: string): boolean
  daysTillEarnings(symbol: string): number | null
}
```

### Trading Behaviour Rules (driven by calendar)

- **3 days before earnings**: reduce position size by 50%, no new buys unless high-conviction
- **Earnings day**: no new positions, monitor for post-earnings gap trade
- **Ex-dividend day**: flag for dividend capture strategy consideration
- **FOMC week**: widen stop-losses, expect volatility
- **Riksbank week**: flag for SEK-denominated positions

---

## 3. Broker Abstraction (`packages/broker`)

### Problem
v1 has Mock + Alpaca as clean adapters but Nordnet was bolted on as a special case.

### Clean Interface

```typescript
interface BrokerAdapter {
  readonly id: BrokerId
  readonly name: string
  readonly capabilities: BrokerCapabilities

  // Lifecycle
  connect(): Promise<void>
  disconnect(): Promise<void>
  isConnected(): boolean

  // Account
  getAccount(): Promise<BrokerAccount>
  getBalances(): Promise<CurrencyBalance[]>  // multi-currency

  // Positions
  getPositions(): Promise<Position[]>
  getPosition(symbol: string): Promise<Position | null>

  // Orders
  getOrders(filter?: OrderFilter): Promise<Order[]>
  getOrder(orderId: string): Promise<Order>
  placeOrder(req: OrderRequest): Promise<OrderResult>
  cancelOrder(orderId: string): Promise<void>
  modifyOrder(orderId: string, changes: OrderModification): Promise<OrderResult>

  // Market Data (optional — not all brokers provide this)
  getQuote?(symbol: string): Promise<Quote>
  getOrderBook?(symbol: string, depth?: number): Promise<OrderBook>
  getLevel2?(symbol: string): Promise<Level2Data>
  getTradeHistory?(symbol: string, limit: number): Promise<Trade[]>
}

interface BrokerCapabilities {
  exchanges: Exchange[]
  currencies: Currency[]
  orderTypes: OrderType[]     // MARKET, LIMIT, STOP, STOP_LIMIT, TRAILING_STOP
  supportsShortSelling: boolean
  supportsOptions: boolean
  supportsOrderBook: boolean
  supportsLevel2: boolean
  requiresSession: boolean    // true for Nordnet / Montrose
}
```

### Implementations

**`MockBroker`**
- Full paper trading simulation
- Configurable slippage model (fixed bps, volume-weighted)
- Simulates partial fills, order rejections
- Supports all order types
- Default for development

**`NordnetBroker`**
- Auth: user provides session cookie (extracted from browser devtools)
- Exposes: Swedish + US stocks, funds, ETFs, warrants
- Provides: real-time quotes, order book depth, trade history, news
- Supports: market/limit/stop orders, short selling (for eligible accounts)
- Session refresh: detects 401 and prompts for new session via system setting

**`MontroseBroker`**
- Same session-cookie pattern as Nordnet
- Different endpoint base URL and response schemas
- Swedish focus (Stockholm Small Cap + Nordic markets)
- Implement once Nordnet adapter is stable — share session management code

**`IBKBroker`** (Interactive Brokers)
- Auth: TWS Gateway running locally on user's machine
- Library: `@stoqey/ib` (TypeScript IB client) or direct TWS REST Gateway
- Supports: US + global markets, options, futures, forex
- Full programmatic API — no session scraping needed
- Best for US trading; use alongside Nordnet for Swedish coverage

**Broker Selection Strategy**

```typescript
// In config / system settings:
{
  "defaultBroker": "nordnet",
  "brokers": {
    "nordnet": { "enabled": true, "primaryFor": ["XSTO", "XHEL", "XOSL"] },
    "ibk":     { "enabled": true, "primaryFor": ["XNYS", "XNAS"] },
    "montrose":{ "enabled": false },
    "mock":    { "enabled": true, "fallback": true }
  }
}
```

The execution agent picks the broker based on the symbol's exchange, with mock as fallback.

---

## 4. Analytics (`packages/analytics`)

Reusable, pure-function technical analysis and risk metrics. No LLM — just math.

### Technical Indicators
- **Trend**: SMA, EMA, WMA, VWAP, SuperTrend, Ichimoku Cloud
- **Momentum**: RSI, MACD, Stochastic, Williams %R, CCI, Rate of Change
- **Volatility**: Bollinger Bands, ATR, Keltner Channels, Historical Volatility
- **Volume**: OBV, Volume Profile, VWAP, Chaikin Money Flow
- **Pattern Recognition**: flags, pennants, head & shoulders, double top/bottom, engulfing candles

### Risk Metrics
- Value at Risk (VaR) — historical simulation
- Maximum Drawdown (current + historical)
- Sharpe Ratio, Sortino Ratio, Calmar Ratio
- Beta (vs S&P 500 or OMX Stockholm)
- Correlation matrix across held positions
- Position sizing: Kelly Criterion, fixed fractional, volatility-normalized

### Short Interest Metrics
- Short interest % of float (from data provider when available)
- Days-to-cover ratio
- Short squeeze score (RSI + volume + short interest combined)
- Borrow rate estimate

---

## 5. Agent Architecture (Google ADK)

### Why Google ADK

`@google/adk` (released Dec 2025) brings:
- First-class `SequentialAgent`, `ParallelAgent`, `LoopAgent` primitives
- Built-in `Session` and `Event` system — every agent transition is an event
- `Callback` system for observability (before/after tool calls, model calls)
- Multi-agent hierarchies where parent agents spawn child agents
- Replay-friendly event streams

### Model Adapters

ADK is optimized for Gemini but supports custom `BaseLlmModel`. We wrap our LLMRouter as an ADK-compatible model, so every agent gets the right model for its task type without any agent knowing about providers.

```typescript
import { BaseLlmModel } from '@google/adk'
import { LLMRouter } from '@finai/llm-router'

class FinAILlmModel extends BaseLlmModel {
  constructor(private router: LLMRouter, private taskType: TaskType) { super() }
  // delegate to LLMRouter
}
```

### Market Phase State Machine

Every orchestrator decision is made *within a market phase context*.

```
WEEKEND / HOLIDAY
    ↕
PRE_MARKET (NYSE: 09:00–14:30 UTC | XSTO: 08:00–09:00 CET)
    ↓
MARKET_OPEN (first 30 min — high volatility, wide spreads)
    ↓
INTRADAY_NORMAL
    ↓  (volatility spike → )
INTRADAY_VOLATILE
    ↓  (back to normal → )
INTRADAY_NORMAL
    ↓
POWER_HOUR (NYSE last 60 min — increased volume, trend continuation)
    ↓
MARKET_CLOSE
    ↓
POST_MARKET (earnings, news reactions)
    ↓
MARKET_CLOSED
```

Phase transitions are events. Agents subscribe to the phases they care about:
- Research Agent → wakes up in `PRE_MARKET`
- Portfolio Monitor → active in `INTRADAY_*`, `POST_MARKET`
- Evaluator → triggers on `MARKET_CLOSED`
- Goal Proposer → runs in `MARKET_CLOSED` + `PRE_MARKET`

### Agent Hierarchy

```
StrategistAgent  (SequentialAgent — runs the full cycle)
├── MacroContextAgent          (LoopAgent — continuous background monitoring)
│   ├── NewsWatcherAgent       (LoopAgent — polls news feeds)
│   └── MacroCalendarAgent     (LoopAgent — monitors upcoming macro events)
│
├── ResearchBatchAgent         (ParallelAgent — runs all research concurrently)
│   ├── FundamentalAnalystAgent
│   ├── TechnicalAnalystAgent
│   ├── SentimentAnalystAgent
│   └── EarningsCalendarAgent
│
├── SignalSynthesizerAgent     (SequentialAgent)
│   ├── HypothesisAgent        (builds a trading thesis from research)
│   └── SignalScorerAgent      (scores and ranks hypotheses)
│
├── RiskGuardAgent             (SequentialAgent — always runs before execution)
│   ├── HardGuardrailsCheck    (code-level, non-bypassable)
│   └── PositionSizerAgent     (LLM-assisted, Kelly + volatility-normalized)
│
├── ExecutionAgent             (SequentialAgent)
│   └── BrokerRouterAgent      (picks correct broker for symbol's exchange)
│
├── PortfolioMonitorAgent      (LoopAgent — always running)
│   ├── PriceAlertAgent        (watches targets + stop-losses)
│   ├── ShortInterestMonitor   (watches for squeeze setups)
│   └── CorpActionWatcher      (monitors ex-div, earnings, splits for held positions)
│
└── LearningAgent              (triggered async after trade close)
    ├── EvaluatorAgent
    └── MemoryConsolidatorAgent
```

### Professional Trader Intelligence

Agents are prompted to reason like a professional trader. This means they must understand and apply:

**Market Regime Awareness**
- Bull / Bear / Sideways regime detection (200-day MA relationship, breadth)
- Volatility regime (VIX equivalent for XSTO: OMXS30VIX)
- Sector rotation phase (early cycle, mid cycle, late cycle, recession)

**Short-Side Awareness**
- Short selling is valid — agents can propose short positions
- Before proposing a short: check short interest %, days-to-cover, borrow cost estimate
- Short squeeze risk: avoid shorting stocks with >20% short float + rising RSI + volume spike
- Cover triggers: target hit OR squeeze score breaches threshold

**Earnings Behaviour**
- Agents know standard earnings behaviours: "buy the rumor sell the news"
- Gap fill patterns post-earnings
- Implied move calculation from options market (even if not trading options)
- Historical earnings reactions for the specific stock (held in `symbol_registry.earnings_history`)

**Order Book Awareness** (when broker supports it)
- Large bid/ask imbalance → directional signal
- Thin order book → wider stop placement (higher slippage risk)
- Level 2 data surfaces hidden support/resistance

**Swedish Market Specifics**
- XSTO opens 09:00, closes 17:30 CET — different from NYSE
- A shares vs B shares (different voting rights, often price-divergent)
- SEK/USD FX impact on export-heavy stocks (Ericsson, Volvo, SKF)
- Swedish tax rules: ISK (investeringssparkonto) vs KF vs regular account — affects holding period preference
- Nordnet / Montrose provide Swedish analyst consensus + riktkurs (target price)

**Trading Vocabulary** (embedded in agent system prompts)
Full familiarity with: support/resistance, breakout, breakdown, consolidation, squeeze, capitulation, dead-cat bounce, gap up/down, VWAP reclaim, opening range breakout, HOD/LOD, distribution day, accumulation, short float, days-to-cover, relative strength, sector rotation, mean reversion, momentum continuation, Fibonacci retracements, pivot points, etc.

---

## 6. Reactive Monitoring Layer

### The Gap

The orchestrator cycle decides to buy. Then what? The POC relied on the *next scheduled cycle* to notice if a stop was hit. That's not how a real trader works. A position needs an **always-on watcher** that reacts the moment something happens — not 5 or 30 minutes later when the next cycle happens to run.

The monitoring layer is entirely separate from the orchestrator cycle. It runs continuously, independently, for every open position.

### Architecture

```
 ┌─────────────────────────────────────────────────────────────┐
 │              Monitoring Layer  (always running)              │
 │                                                              │
 │  ┌──────────────────┐  ┌────────────────┐  ┌─────────────┐ │
 │  │  Price Watcher   │  │  News Watcher  │  │ Calendar    │ │
 │  │  (every 30s)     │  │  (every 2min)  │  │ Watcher     │ │
 │  │  per position    │  │  held symbols  │  │ (hourly)    │ │
 │  └────────┬─────────┘  └───────┬────────┘  └──────┬──────┘ │
 │           │                    │                   │        │
 │           └────────────────────┼───────────────────┘        │
 │                                ↓                            │
 │                           Alert Bus                         │
 └────────────────────────────────┬────────────────────────────┘
                                  │
                   ┌──────────────┴──────────────┐
                   ↓                             ↓
        ┌─────────────────────┐      ┌───────────────────────┐
        │   Hard Reactions    │      │    Soft Reactions      │
        │   (code-level,      │      │    (LLM-assisted,      │
        │    no LLM, <100ms)  │      │     async decision)    │
        │                     │      │                        │
        │  • Stop-loss hit    │      │  • Target hit          │
        │    → sell now       │      │    → take all? partial?│
        │  • Daily drawdown   │      │    raise target?       │
        │    circuit breaker  │      │  • Breaking news       │
        │    → sell all       │      │    → hold / add / exit?│
        │  • Broker disconnect│      │  • Thesis invalidated  │
        │    → halt new orders│      │    → exit or reassess? │
        │                     │      │  • Volume spike        │
        └─────────────────────┘      │    → smart money move? │
                                     │  • Order book change   │
                                     │    → liquidity warning │
                                     └───────────────────────┘
```

### Position Lifecycle After Entry

When an agent places a buy order and it fills, the following is automatically set up:

```typescript
interface PositionMonitorConfig {
  tradeId: string
  symbol: string
  entryPrice: number
  targetPrice: number           // from signal agent
  stopLossPrice: number         // from risk guard agent
  thesis: string                // why we bought — stored for invalidation check
  thesisKeyFactors: string[]    // e.g. ["oversold RSI", "earnings catalyst", "sector rotation"]
  trailingStop?: {
    activateAt: number          // % gain before trailing kicks in (e.g. 3%)
    trailBy: number             // trail by X% below peak (e.g. 1.5%)
  }
  breakEvenStop?: {
    activateAt: number          // % gain before stop moves to breakeven (e.g. 2%)
  }
  maxHoldDays: number           // thesis expiry — exit if not playing out
  priceAlertThresholds: {
    volatilityAlert: number     // alert if 1-min candle moves >X% (e.g. 2%)
    volumeMultiplier: number    // alert if volume >X× 10-day avg (e.g. 3×)
  }
}
```

### What the Price Watcher Does Every 30 Seconds

For each open position it checks in order:

1. **Hard stop hit?** → emit `STOP_HIT` → code immediately queues a market sell, no LLM involved
2. **Daily drawdown limit breached (portfolio-level)?** → emit `DRAWDOWN_BREACH` → halt all new orders, sell most volatile positions
3. **Target hit?** → emit `TARGET_HIT` → soft reaction: LLM decides whether to take full profit, take partial, or raise the target
4. **Trailing stop logic** → if position is in profit past threshold, recalculate trailing stop price and update. If trailing stop now triggered → market sell
5. **Break-even stop** → if in profit past threshold and stop is still at original level, move stop to entry price automatically (no LLM needed)
6. **Abnormal price move** → if price moves >2% in 1 min → emit `VOLATILITY_SPIKE` → soft reaction
7. **Abnormal volume** → if volume is >3× 10-day average in current bar → emit `VOLUME_SPIKE` → soft reaction
8. **Max hold period expired?** → emit `THESIS_EXPIRED` → soft reaction: re-evaluate or exit

### Thesis Invalidation (runs every 5 minutes, LLM-assisted)

Each position stores *why* we entered. The thesis checker asks the LLM:

> "We bought ERIC B on the thesis: [oversold RSI, positive earnings expectation, sector rotation into telecom]. Current state: RSI is now 71 (overbought), earnings beat but stock sold off -4%. Is the thesis still valid? Answer: VALID / WEAKENED / INVALIDATED. Reasoning: ..."

- **VALID** → hold, no action
- **WEAKENED** → alert orchestrator, reduce position size by 50%, tighten stop
- **INVALIDATED** → exit signal, orchestrator decides final exit price/timing

This runs on a lightweight local model (Ollama) because it's a simple structured classification, not a complex reasoning task.

### News Watcher (every 2 minutes, held symbols only)

Monitors news feeds for every symbol with an open position. Breaking news triggers immediately, regardless of market phase.

Reaction levels:
- **Positive catalyst** (earnings beat, acquisition, upgrade) → alert: consider adding to position
- **Negative catalyst** (earnings miss, downgrade, fraud allegation, CEO departure) → immediate soft reaction: exit evaluation
- **Macro shock** (central bank surprise, geopolitical event) → portfolio-wide alert: tighten all stops, halt new entries

### Order Book Monitoring (when broker supports it — Nordnet does)

Every 60 seconds for open positions, fetch Level 2 / order depth:

- **Bid wall disappearing** (large buyer at support pulls out) → weakness signal, tighten stop
- **Ask wall building** (large seller stacking above) → resistance signal, consider reducing
- **Bid/ask spread widening significantly** → liquidity warning, don't add; if already large position consider reducing
- **Large iceberg order detected** (consistent fills at same price, replenishing) → institutional activity signal, note direction

This feeds into the soft reaction path — the LLM gets the order book summary as context when making a hold/exit decision.

### Trailing Stop Manager

Completely code-level, no LLM:

```
Entry at 100.00 SEK, target 110.00, initial stop 96.00

At +2%  (102.00) → move stop to 100.00 (break even)
At +3%  (103.00) → trailing stop activates, trails 1.5% below peak
At +5%  (105.00) → peak = 105.00, trailing stop = 103.43
At +7%  (107.00) → peak = 107.00, trailing stop = 105.40
Price drops to 105.00 → trailing stop = 105.40 → TRIGGERED → sell
```

The agent *never* needs to be involved in trailing stop adjustments. The Trailing Stop Manager runs as a deterministic module inside the Position Watcher.

### Soft Reaction Pipeline

When a soft alert fires (TARGET_HIT, BREAKING_NEWS, THESIS_INVALIDATED, etc.):

1. Alert is enqueued (non-blocking — price watcher keeps running)
2. Reaction Agent picks it up (LoopAgent, always running, processes queue)
3. Reaction Agent builds context: current price, position P&L, thesis, recent news, order book summary
4. Reaction Agent calls LLM (`signal_generation` task type → Groq/fast model) with a tight structured prompt:
   - Input: position state + alert details + context
   - Output: `{ action: 'HOLD' | 'EXIT' | 'PARTIAL_EXIT' | 'ADD' | 'RAISE_TARGET' | 'TIGHTEN_STOP', reasoning: string, urgency: 'IMMEDIATE' | 'NEXT_CYCLE' }`
5. If `IMMEDIATE` → execute right now (still goes through hard guardrails)
6. If `NEXT_CYCLE` → queued for orchestrator's next decision pass

Reaction Agent response time target: **under 3 seconds** (fast model + tight prompt).

### Monitoring Frequency by Market Phase

| Phase | Price Poll | News Poll | Thesis Check | Order Book |
|---|---|---|---|---|
| PRE_MARKET | 60s | 5min | — | — |
| MARKET_OPEN (first 30 min) | 15s | 1min | — | 30s |
| INTRADAY_NORMAL | 30s | 2min | 5min | 60s |
| INTRADAY_VOLATILE | 10s | 30s | 2min | 15s |
| POWER_HOUR | 15s | 1min | — | 30s |
| POST_MARKET | 60s | 2min | — | — |
| MARKET_CLOSED | — | 10min | on-demand | — |

The system automatically shifts monitoring frequency when the market phase state machine transitions.

### Updated Agent Hierarchy

The `PortfolioMonitorAgent` from the earlier plan is replaced with this more structured set:

```
MonitoringOrchestrator  (LoopAgent — meta-supervisor)
├── PositionWatcher     (LoopAgent — price + trailing stop + break-even, always on)
├── NewsWatcher         (LoopAgent — news feeds for held symbols, always on)
├── OrderBookWatcher    (LoopAgent — L2 data, only when broker supports it)
├── ThesisChecker       (LoopAgent — periodic thesis invalidation, LLM-assisted)
├── CalendarWatcher     (LoopAgent — upcoming earnings/dividends for held symbols)
└── ReactionAgent       (LoopAgent — processes alert queue, fast LLM decisions)
```

MonitoringOrchestrator is a sibling of StrategistAgent — they run completely independently. StrategistAgent decides *what to buy*. MonitoringOrchestrator decides *when to exit*.

---

## 7. Multi-Currency Support

### Base Currency (configurable)
System setting: `BASE_CURRENCY = 'SEK' | 'USD'`

### FX Rate Service

```typescript
interface FXService {
  getRate(from: Currency, to: Currency): Promise<number>
  getRates(base: Currency, targets: Currency[]): Promise<Record<Currency, number>>
  convert(amount: number, from: Currency, to: Currency): Promise<number>
  // Cached: 60-second TTL, sourced from ECB + Riksbank feeds (free)
}
```

### Position P&L in Two Currencies

```typescript
interface Position {
  symbol: string
  nativeCurrency: Currency      // e.g. SEK for Swedish stocks
  nativeValue: number           // current value in native currency
  baseCurrencyValue: number     // converted to base currency
  unrealizedPnlNative: number
  unrealizedPnlBase: number
  fxRate: number                // rate used for conversion
  fxRateCapturedAt: Date
}
```

### Dashboard Display
- All portfolio totals shown in base currency
- Per-position: shown in native + base
- P&L waterfall chart: position gain/loss + FX gain/loss separated
- FX exposure summary: how much SEK/USD/EUR exposure in portfolio

---

## 7. Observability & Debugging

### ADK Event Bus

Every agent action emits a typed `FinAIEvent`:

```typescript
type FinAIEvent =
  | { type: 'MARKET_PHASE_CHANGED'; from: MarketPhase; to: MarketPhase }
  | { type: 'AGENT_STARTED'; agentId: string; input: unknown }
  | { type: 'AGENT_COMPLETED'; agentId: string; output: unknown; durationMs: number }
  | { type: 'AGENT_FAILED'; agentId: string; error: string }
  | { type: 'LLM_CALLED'; trace: LLMCallTrace }
  | { type: 'TOOL_CALLED'; agentId: string; toolName: string; input: unknown; output: unknown; durationMs: number }
  | { type: 'SIGNAL_GENERATED'; signal: TradingSignal }
  | { type: 'RISK_CHECK'; result: RiskCheckResult }
  | { type: 'ORDER_PLACED'; order: Order }
  | { type: 'ORDER_FILLED'; order: Order; fill: Fill }
  | { type: 'PRICE_ALERT'; symbol: string; alertType: 'TARGET_HIT' | 'STOP_HIT' | 'CUSTOM' }
  | { type: 'BREAKING_NEWS'; symbols: string[]; headline: string }
  | { type: 'EARNINGS_ALERT'; symbol: string; daysUntil: number }
  | { type: 'GOAL_PROPOSED'; goal: Goal }
  | { type: 'TRADE_CLOSED'; trade: Trade }
  | { type: 'EVALUATION_COMPLETE'; evaluation: TradeEvaluation }
```

Events are stored in `event_log` table (TimescaleDB hypertable). Every event has: `id`, `type`, `payload`, `sessionId`, `goalId?`, `agentId?`, `createdAt`.

### Event Replay

To debug a decision: select a time window in the Trace Explorer, replay the event stream, and step through agent state transitions one event at a time.

### Decision Audit

For any closed trade, a "Why did this happen?" audit trail:
- Goal that spawned it → research that backed it → signal that generated it → risk check result → execution details → evaluation scores

Linked via `goal_id`, `cycle_id`, `trade_id`.

### Trace Explorer (Dashboard Page)

- Timeline view: events scrolling in real-time
- Filter by: agent, event type, goal, symbol, time range
- Click any LLM event: see full prompt + response (untruncated in dev mode)
- Click any agent event: see input/output state
- "Replay from here" button: re-run the event stream from a checkpoint
- Export trace as JSON for external analysis

---

## 8. Database Schema Changes

### New tables

```sql
-- Event log (hypertable)
event_log (id, type, payload jsonb, session_id, goal_id, agent_id, created_at)

-- FX rates cache
fx_rates (base_currency, quote_currency, rate, fetched_at)

-- Earnings calendar
earnings_calendar (symbol, report_date, timing, estimated_eps, actual_eps, surprise_pct, created_at)

-- Corporate actions
corporate_actions (symbol, action_type, ex_date, record_date, payment_date, details jsonb)

-- Macro events
macro_events (name, event_date, country, importance, actual, forecast, previous)

-- LLM traces (replace existing llm_logs for richer schema)
llm_traces (id, trace_id, task_type, provider, model, prompt_tokens, completion_tokens, latency_ms, input_hash, output_summary, tool_calls jsonb, stop_reason, fallback_used, error, created_at)

-- Broker sessions (for session-based brokers)
broker_sessions (broker_id, session_token, expires_at, created_at)
```

### Modified tables

- `trades` → add `broker_id`, `native_currency`, `native_entry_price`, `fx_rate_at_entry`
- `portfolio` → add `base_currency`, `positions` with dual-currency values
- `symbol_registry` → add `short_interest_pct`, `days_to_cover`, `next_earnings_date`, `earnings_timing`, `country`, `isin`

---

## 9. Dashboard: New & Updated Pages

| Page | Status | What's New |
|------|--------|------------|
| Dashboard | update | Multi-currency totals, FX exposure widget |
| Agents | update | State machine phase visualization, market phase indicator |
| Trades | update | Broker column, native currency column |
| Goals | existing | Minor improvements |
| Rewards | existing | Keep as-is |
| Research | update | Per-cycle research with hypothesis cards |
| Calendar | **NEW** | Earnings, dividends, macro events for watched symbols |
| Markets | update | Order book depth panel (when broker supports L2) |
| Registry | update | Earnings dates, short interest, country columns |
| **Trace Explorer** | **NEW** | Real-time event timeline, event replay, decision audit |
| LLM Logs | update | Richer LLM trace view from new schema |
| Settings | update | Broker config (Nordnet session, IBK TWS port, Montrose session), model routing config, base currency |

---

## 10. Environment Variables

New variables on top of existing:

```env
# LLM Router
LLM_GROQ_API_KEY=...
LLM_OLLAMA_BASE_URL=http://localhost:11434    # Ollama local endpoint
LLM_OLLAMA_MODEL=llama3.1:8b                  # default local model
LLM_ROUTING_OVERRIDE={}                        # JSON to override task→model mapping

# Brokers
BROKER_DEFAULT=mock
BROKER_NORDNET_SESSION=...                     # refreshed manually
BROKER_NORDNET_ACCOUNT_ID=...
BROKER_MONTROSE_SESSION=...
BROKER_IBK_TWS_HOST=localhost
BROKER_IBK_TWS_PORT=4001
BROKER_IBK_CLIENT_ID=1

# Currency
BASE_CURRENCY=SEK                              # SEK or USD
FX_REFRESH_INTERVAL_MS=60000

# Calendar
CALENDAR_EARNINGS_LOOKAHEAD_DAYS=14
CALENDAR_MACRO_LOOKAHEAD_DAYS=30
```

---

## 11. Implementation Phases

### Phase 1 — Foundation (do first)
1. `packages/llm-router` — provider abstraction, task routing, trace emission
2. `packages/calendar` — exchange hours, earnings calendar
3. `packages/broker` — clean interface + Mock adapter
4. Nordnet adapter (port from POC, first-class this time)
5. IBK adapter (TWS Gateway)
6. Update `shared-types` — currency types, event types, broker types

### Phase 2 — Agent Rebuild
1. Install `@google/adk` in `packages/agents`
2. Implement `FinAILlmModel` adapter bridging ADK → LLMRouter
3. Market phase state machine
4. Rebuild each agent using ADK primitives (start with Orchestrator → Research → Signal → Risk → Execution)
5. Professional trading prompts with vocabulary, calendar awareness, short-side logic
6. Multi-currency position handling in Portfolio Monitor

### Phase 3 — Observability
1. ADK event bus → `event_log` persistence
2. Trace Explorer page in dashboard
3. LLM trace enrichment
4. Decision audit linkage

### Phase 4 — Analytics & Calendar
1. `packages/analytics` — TA indicators, risk metrics, short metrics
2. Feed analytics into agent context (TA summary injected into Research Agent)
3. Calendar integration into agent behaviour rules
4. Earnings alert system (Portfolio Monitor subscribes)

### Phase 5 — Polish
1. Montrose broker adapter
2. Multi-currency dashboard views
3. Event replay in Trace Explorer
4. Performance benchmarking vs POC baseline

---

## Key Design Principles

**1. Agents are citizens of the market, not just tools**
They know what time it is, what day it is, what events are coming. They adjust behaviour based on market phase without being told to.

**2. Intelligence at the edges, determinism at the core**
LLMs reason about *what to do*. Code enforces *whether it's allowed*. Hard guardrails are never bypassable.

**3. Every broker is a first-class adapter**
No special-casing in agent logic. Agents request "place order for ERIC B on its home exchange" — the broker router handles the rest.

**4. Models are assigned by task, not by agent**
The LLM router picks the right model for the job. High-reasoning tasks get Claude Sonnet. Fast classification gets Groq or Ollama. Agents don't hardcode their model.

**5. Everything is observable**
Every LLM call, tool call, agent transition, and market event is stored and queryable. Debugging is a UI feature, not a log-grepping exercise.

**6. Currencies are first-class**
SEK and USD are not afterthoughts. Every price, P&L, and risk metric exists in both native and base currency.

---

## 12. What a High-Performance Trader Actually Does — The Gaps

> Everything below was missing from the original plan. These are not nice-to-haves — they are the difference between a loop that places orders and a system that trades like a professional.

---

### The Daily Rhythm (What Agents Must Mirror)

A professional trader doesn't just react. They follow a structured daily ritual:

```
04:00–06:00  Overnight Review
06:00–09:00  Pre-Market Intelligence Gathering
09:00–09:30  Morning Gameplan Construction  ← CRITICAL MISSING PIECE
09:30–10:00  Market Open Observation (NO TRADING — watching only)
10:00–15:30  Active Trading Session
15:00–15:30  Power Hour + Position Management
15:30–16:00  Session Close + Flat or Hold Decision
16:00–17:00  Post-Session Review + Next-Day Watchlist
```

**Currently missing**: the system has no structured daily playbook. Agents fire reactively. A real trader prepares a written gameplan every morning *before* the market opens, and every intraday decision is made relative to that gameplan — not in isolation.

---

### 12.1 Morning Gameplan Agent (NEW — Critical)

This is the most important missing piece. Every morning, before XSTO opens at 09:00 or NYSE at 14:30, this agent runs and produces a structured **Daily Gameplan** document that every other agent reads before acting.

**What the Gameplan contains:**

```typescript
interface DailyGameplan {
  date: Date
  marketBias: 'STRONG_BULL' | 'BULL' | 'NEUTRAL' | 'BEAR' | 'STRONG_BEAR'
  biasRationale: string           // why: macro, technicals, overnight futures

  keyLevels: {                    // price levels every agent must be aware of
    spyPivot: number              // S&P 500 pivot point
    omxsPivot: number             // OMXS30 pivot
    vixLevel: number              // fear gauge
    usdSekRate: number            // FX rate for the day
  }

  topSetups: WatchlistEntry[]     // ranked list of today's best opportunities
  avoidList: string[]             // symbols to stay away from today (earnings, news, thin)

  maxDailyLoss: number            // hard stop — if account loses this much, all trading halts
  maxPositionSize: number         // maximum single position in SEK/USD today
  riskAppetite: 'FULL' | 'HALF' | 'MINIMAL'  // adjusted for market conditions

  ifThenRules: ConditionalRule[]  // see below
  focusExchanges: Exchange[]      // XSTO today? NYSE? Both?
}

interface ConditionalRule {
  condition: string    // e.g. "OMXS30 drops below 2380 in first hour"
  action: string       // e.g. "switch bias to BEAR, close all longs, look for shorts only"
}
```

**Example gameplan if-then rules a trader writes every morning:**
- "If VIX spikes above 22 at open → reduce all position sizes by 50%, no new longs"
- "If OMXS30 opens below yesterday's low → bearish day, only short setups"
- "If ERIC B gaps up more than 3% on volume → wait for 15-min pullback to VWAP, then enter long"
- "If USD/SEK breaks above 10.80 → Swedish exporters (Volvo, SKF, Ericsson) get tailwind"

Every agent reads the gameplan at the start of their run. Signals that contradict the bias are downgraded. Risk Guard enforces the `maxDailyLoss` and `riskAppetite` from the gameplan.

---

### 12.2 Market Context Layer (Always Running — NEW)

The single biggest gap in the current design. Before ANY trade decision, agents need to know **what the market is doing right now**, not just what the individual stock is doing.

**The Market Context object (refreshed every 60 seconds):**

```typescript
interface MarketContext {
  // Index health
  spyPriceVsVwap: 'ABOVE' | 'BELOW' | 'AT'
  omxsPriceVsVwap: 'ABOVE' | 'BELOW' | 'AT'
  spyTrend1h: 'UPTREND' | 'DOWNTREND' | 'CHOPPY'
  omxsTrend1h: 'UPTREND' | 'DOWNTREND' | 'CHOPPY'

  // Internals
  advanceDeclineRatio: number       // how many stocks up vs down
  newHighsVsNewLows: number         // breadth signal
  vixLevel: number
  vixDirection: 'RISING' | 'FALLING' | 'FLAT'

  // Sector rotation (which sectors are leading/lagging right now)
  hotSectors: Sector[]              // top 3 performing sectors today
  coldSectors: Sector[]             // bottom 3 performing sectors today

  // Volatility regime
  isHighVolatilityDay: boolean      // ATR expanding vs normal
  avgIntrabarRange: number          // expected intrabar move — affects stop placement

  // Regime
  regime: 'TRENDING_UP' | 'TRENDING_DOWN' | 'RANGE_BOUND' | 'VOLATILE_WHIPSAW'
  regimeConfidence: number          // 0-1
}
```

**How agents use it:**
- Signal agent: only generate BUY signals on stocks in hot sectors on bullish days. In a bear trending day, only shorts or no trades.
- Risk Guard: widens stops when `isHighVolatilityDay = true`. Cuts size on `VOLATILE_WHIPSAW`.
- Orchestrator: if `advanceDeclineRatio < 0.3` (70% of stocks falling), goes to cash-preservation mode.
- Portfolio Monitor: if regime shifts to `TRENDING_DOWN` mid-day, alerts on all long positions immediately.

---

### 12.3 Real-Time Position Monitor (Redesigned — Critical)

This is what the user originally called out as missing. Here is the full design.

**Architecture:**

```
Position Monitor (always-on, per open position)
├── Price Feed Subscriber        ← raw tick data from broker / market-data
│     └── fires: PriceTickEvent every N seconds
│
├── VWAP Tracker                 ← recalculates VWAP on each tick
│     └── fires: VWAPCrossEvent when price crosses VWAP
│
├── Volume Tracker               ← cumulative volume vs average
│     └── fires: VolumeAnomalyEvent when volume spikes >2x average pace
│
├── Order Book Monitor (if L2 available)
│     └── fires: OrderBookEvent when bid wall appears/disappears or ask stacks up
│
├── Stop/Target Checker          ← pure math, no LLM, runs on every tick
│     ├── fires: StopHitEvent    ← immediate code-level sell, NO LLM delay
│     └── fires: TargetHitEvent  ← triggers partial/full exit protocol
│
├── Trailing Stop Manager        ← rule-based, adjusts stop as price moves
│     └── fires: StopAdjustedEvent when stop moves to breakeven or trails
│
└── Thesis Checker               ← runs every 15 min, LLM-assisted
      └── fires: ThesisInvalidatedEvent when original buy reason is no longer true
```

**Monitoring frequency by market phase:**

| Phase | Price poll | News check | Order book | Thesis check |
|---|---|---|---|---|
| PRE_MARKET | 60s | 5 min | — | on open |
| MARKET_OPEN (first 30 min) | 5s | 1 min | 30s | — |
| INTRADAY_NORMAL | 15s | 2 min | 60s | 15 min |
| INTRADAY_VOLATILE | 5s | 30s | 15s | 5 min |
| POWER_HOUR | 10s | 1 min | 30s | 10 min |
| POST_MARKET | 60s | 5 min | — | on news |
| MARKET_CLOSED | — | 10 min | — | — |

**Hard reactions (code-level, zero LLM latency):**
- Stop hit → `SELL FULL POSITION IMMEDIATELY` — this cannot wait for an LLM
- Daily max loss hit → `CLOSE ALL POSITIONS, HALT TRADING` — same
- Drawdown > X% intraday → `REDUCE ALL POSITIONS BY 50%`

**Soft reactions (LLM-evaluated, within 30 seconds):**
- Target 1 hit → ask: take 1/3 profit, raise stop to breakeven, let the rest run?
- Target 2 hit → ask: take another 1/3, trail remaining 1/3?
- Breaking news on held symbol → ask: hold / add / exit?
- VWAP breakdown after entry → ask: is this a stop-out situation or just noise?
- Volume spike against position → ask: is smart money exiting?
- Market regime shifts to BEAR mid-day → ask: close all longs or hold thesis?
- Thesis invalidated → ask: what has changed? Is exit warranted?

---

### 12.4 Position Lifecycle (Full Protocol — Missing)

A position has 5 stages. Currently the system only handles Open → Closed.

```
WATCHING → STAGED_ENTRY → FULL_POSITION → SCALING_OUT → CLOSED
```

**WATCHING:** Symbol is on the watchlist, no capital deployed. Agent is waiting for the setup to trigger. Defines in advance: entry trigger, entry price zone, stop placement, target 1, target 2, size.

**STAGED_ENTRY (scale in):** Start with 25-50% of intended size. Reason: if you're wrong, you lose less. If you're right, add more on confirmation.
- "Enter 50% at breakout, add 50% on first pullback that holds"
- Never enter full size into an unconfirmed breakout

**FULL_POSITION:** Both tranches filled. Stop at technical level (not a percentage — below support, below VWAP, below prior day low).

**SCALING_OUT (staged exits):**
- Target 1 hit (e.g. +5%) → sell 1/3, move stop to breakeven. Now the trade is "free" — worst case is breakeven.
- Target 2 hit (e.g. +10%) → sell another 1/3. Trail final 1/3 with a 2% trailing stop.
- Let the runner run — the final tranche is where the big wins come from.

**CLOSED:** Full exit. Triggers post-trade evaluation.

```typescript
interface PositionStage {
  stage: 'WATCHING' | 'STAGED_ENTRY' | 'FULL_POSITION' | 'SCALING_OUT' | 'CLOSED'
  intendedSize: number           // full intended position
  filledSize: number             // current filled amount
  entryTranches: Tranche[]       // each buy with price, size, timestamp
  exitTranches: Tranche[]        // each sell with price, size, reason
  stopPrice: number              // technical stop — recalculated on each candle close
  target1: number
  target2: number
  trailingStopActive: boolean
  trailingStopDistance: number
  stopAtBreakeven: boolean       // after target 1 hit
}
```

---

### 12.5 The Scanner (NEW — Missing Entirely)

Throughout the day, a scanner runs continuously identifying NEW opportunities. Currently agents only look at a fixed watchlist. A real trader's scanner catches things they weren't watching.

**Scanner types:**

**Pre-Market Scanner (runs at 08:00, before XSTO open):**
- Gap up/down candidates (price vs prior close)
- Earnings movers from overnight (US pre-market)
- High relative volume in pre-market
- Analyst upgrades/downgrades from overnight
- Swedish news (Nordnet morning briefing)

**Intraday Scanner (runs every 5 minutes):**
- Stocks making new intraday highs on volume
- Stocks reclaiming VWAP after being below it
- Unusual options activity (put/call imbalance, large premium purchases)
- Stocks up/down 5%+ on the day with above-average volume
- Sectors showing unusual strength or weakness vs index
- Opening range breakouts (after first 30 minutes)

**Short Squeeze Scanner:**
- Short interest > 15% of float
- Borrow rate rising
- Price up >3% on volume spike
- RSI above 70
- "This could squeeze — flag for review"

**Output:** Scanner results feed into `ScannerResultEvent`, which the Orchestrator and Goal Proposer read. When a high-quality setup appears, it can trigger an immediate mini-research cycle even outside the normal scheduled cadence.

---

### 12.6 Multi-Timeframe Analysis (Missing from Signal Agent)

A signal generated from only a daily chart is dangerous. Professional traders align multiple timeframes:

| Timeframe | Purpose |
|---|---|
| Weekly | Trend direction — the "big picture" |
| Daily | Setup quality — is the pattern forming? |
| 1-hour | Entry timing — when to start watching closely |
| 15-minute | Precise entry zone |
| 5-minute | Stop placement and entry execution |

**Alignment rule:** Only take a trade when at least 3 of the 5 timeframes agree on direction. A daily chart breakout with a downtrending weekly chart is a low-probability trade.

The Signal Agent must produce a `timeframeAlignment` score (0-5) and include it in the signal. Risk Guard should penalize size on signals with alignment score below 3.

---

### 12.7 The "No Trade" Intelligence (Missing — Important)

Currently agents are implicitly biased toward action. A professional trader knows that **the best trade is sometimes no trade at all.** On choppy, directionless days with no clean setups, the right answer is to stay flat and protect capital.

Agents need explicit logic for this:

```typescript
interface SessionAssessment {
  tradeabilityScore: number       // 0-10: how good is today for trading?
  reasons: string[]
  recommendation: 'FULL_TRADING' | 'SELECTIVE' | 'MINIMAL' | 'STAY_FLAT'
}
```

**Reasons to recommend STAY_FLAT:**
- VIX > 30 (too volatile, spreads too wide, stops get hit randomly)
- Advance/Decline ratio between 0.45 and 0.55 (no directional conviction in market)
- OMXS30 in 0.3% range all morning (no range to trade)
- Account already down X% on the day (bad day protocol active)
- No setups scoring above threshold in scanner (no edge today)
- Major macro event in next 60 minutes (FOMC, Riksbank — don't trade before)

A "No Trade Day" should be logged, tracked, and reviewed — it's a valid outcome that protects the account.

---

### 12.8 Correlation & Concentration Check (Missing from Risk Guard)

Before entering any new position, Risk Guard must answer: **does this increase my concentration risk?**

```typescript
interface PortfolioConcentration {
  bySector: Record<Sector, number>        // % of portfolio in each sector
  byTheme: Record<string, number>         // e.g. "AI stocks", "Swedish exporters"
  byCurrency: Record<Currency, number>    // SEK vs USD exposure
  byExchange: Record<Exchange, number>    // XSTO vs NYSE
  topHoldingPct: number                   // what % is your biggest single position?
  correlationMatrix: number[][]           // pairwise correlation of holdings
}
```

**Hard limits (configurable):**
- No single sector > 40% of portfolio
- No single position > 15% of portfolio
- No more than 3 positions with pairwise correlation > 0.8
- SEK/USD exposure ratio must stay within configured band

If adding a new position would breach these limits, Risk Guard blocks it — even if the signal is strong.

---

### 12.9 Bad Day Protocol (Missing from Risk Management)

Professional traders have rules for when things are going wrong:

```typescript
interface BadDayProtocol {
  // Triggers
  consecutiveLosses: number           // e.g. 2 consecutive losses → step 1
  dailyLossPct: number                // e.g. -1% → step 1, -2% → step 2, -3% → full stop
  
  // Step 1: Caution
  reduceSizeBy: 0.5                   // cut all new positions to 50% size
  noNewSetups: false                  // still looking for trades
  
  // Step 2: Minimal
  reduceSizeBy: 0.25                  // only 25% size
  noNewSetups: false                  // only A+ setups
  minimumSignalScore: 0.85            // only very high conviction trades
  
  // Step 3: Full Stop
  noNewPositions: true                // no new trades for the rest of the day
  closeAllPositions: boolean          // configurable — close existing or let them ride
  reason: string                      // logged to event_log for post-session review
}
```

When step 3 triggers, the orchestrator stops calling Signal and Execution agents for the remainder of the session. Only Portfolio Monitor stays active to manage open positions.

---

### 12.10 Overnight Risk Assessment (Missing)

Every position held overnight carries extra risk: gaps, overnight news, earnings. Before market close, the Portfolio Monitor must evaluate each held position:

```typescript
interface OvernightAssessment {
  symbol: string
  holdRecommendation: 'HOLD_FULL' | 'REDUCE_HALF' | 'CLOSE'
  risks: {
    hasEarningsPreMarket: boolean       // earnings after close or before tomorrow's open
    hasAnalystEventTomorrow: boolean    // investor day, conference presentation
    newsRisk: 'HIGH' | 'MEDIUM' | 'LOW'
    technicalRisk: 'HIGH' | 'MEDIUM' | 'LOW'  // near resistance, extended move, etc.
    gapRisk: number                     // estimated max gap % based on ATR
  }
  recommendedOvernightSize: number      // what % of position to hold overnight
}
```

**Default rules:**
- Never hold full position through earnings → reduce to 25% or close
- If news risk is HIGH → reduce by 50%
- If position is >5% profit → move stop to +2% (protect gains)
- On Friday close → assess weekend risk (geopolitical events, macro news)

---

### 12.11 Relative Strength Ranking (Missing from Research Layer)

Every day, stocks fall into one of four buckets relative to the market:

| Bucket | Definition | Trading Implication |
|---|---|---|
| **RS Leaders** | Up more than index on up days, down less on down days | Best longs — institutional accumulation |
| **RS Laggards** | Down more than index on both days | Best shorts — institutional distribution |
| **Neutral** | Moves in line with market | Only trade with strong catalyst |
| **Disconnected** | Moves opposite to market | Either special situation or about to snap back |

The Research Agent should compute a 20-day Relative Strength rank for every symbol on the watchlist. Signals on RS Leaders should be prioritized. Signals on RS Laggards should flip to short consideration.

This is different from RSI (which is price momentum). This is comparative strength vs a benchmark index.

---

### 12.12 Entry Pattern System (Missing from Signal Agent)

Currently signals are "BUY/SELL with confidence score." A real trader needs to know **exactly** when and how to enter. Different setups have different entry mechanics, stop placement, and expected holding time.

**Core entry patterns the Signal Agent should identify:**

| Pattern | Entry | Stop | Target | Holding Time |
|---|---|---|---|---|
| **Breakout** | Above prior resistance on volume | Below breakout level | 1:2 risk/reward | Hours–days |
| **VWAP Reclaim** | Cross above VWAP after holding below | Below VWAP | Prior high | 30–90 min |
| **Opening Range Breakout** | Above/below first 30-min high/low | Other side of ORB | 2x ORB range | Intraday |
| **Pullback to Support** | Bounce off key support on low volume | Below support | Prior high | Days |
| **Earnings Gap Follow-through** | Day 2-3 after earnings gap, on dip | Below earnings gap | Next resistance | Days |
| **Short Squeeze Setup** | Break above key resistance with high short float | Recent low | Momentum target | Hours |
| **VWAP Short** | Cross below VWAP from above, failed reclaim | Above VWAP | Day's low | Intraday |

The signal output should include `entryPattern`, `preciseEntryZone`, `technicalStop`, and `expectedHoldTime`. This gives the Execution Agent and Portfolio Monitor everything they need.

---

### 12.13 Post-Session Review Agent (Upgrade from Evaluator)

The Evaluator currently scores individual trades. A real trader also reviews **the session as a whole**:

```typescript
interface SessionReview {
  date: Date
  
  // Performance
  tradesTotal: number
  tradesWon: number
  tradesLost: number
  winRate: number
  profitFactor: number          // gross profit / gross loss
  dailyPnl: number
  bestTrade: TradeRef
  worstTrade: TradeRef

  // Process quality (separate from outcome)
  gamePlanAdherence: number     // did agents follow the morning gameplan?
  setupQuality: number          // were setups taken high-quality?
  executionQuality: number      // were entries/exits at good prices?
  riskDiscipline: number        // were position sizes and stops correct?

  // Patterns
  mistakePatterns: string[]     // e.g. "3 trades entered too early before setup confirmed"
  whatWorked: string[]          // e.g. "VWAP reclaim setups worked well today"
  
  // Next day prep
  watchlistForTomorrow: WatchlistEntry[]
  keyLevelsForTomorrow: KeyLevel[]
  biasForTomorrow: string
}
```

This session review becomes part of the context for the next morning's gameplan. Over time, the system learns which setups work in which market conditions — not just from individual trade evaluations but from session-level pattern recognition.

---

### 12.14 Summary: The Complete Agent Roster

Replacing the original flat list with a structured hierarchy that mirrors how a real trading desk operates:

```
PLANNING LAYER (pre-market)
├── OvernightIntelligenceAgent    Processes news, futures, global markets while closed
├── MorningGameplanAgent          Produces the daily gameplan document
└── WatchlistBuilderAgent         Ranks and prioritizes today's setups

MARKET CONTEXT LAYER (always running)
├── MarketContextAgent            Tracks index, internals, sector rotation in real-time
├── RegimeDetectorAgent           Classifies current market regime (trending/choppy/volatile)
└── ScannerAgent                  Continuously scans for new setups (gap, volume, ORB, squeeze)

RESEARCH LAYER (on-demand, parallel)
├── FundamentalAnalystAgent       Earnings, guidance, valuation
├── TechnicalAnalystAgent         Multi-timeframe analysis, pattern identification, RS rank
├── SentimentAnalystAgent         News sentiment, social, analyst consensus
└── CalendarContextAgent          What events are coming for this specific symbol?

SIGNAL LAYER
├── HypothesisAgent               Builds a specific trade thesis with entry pattern
├── SignalScorerAgent             Scores and ranks hypotheses against each other
└── CorrelationCheckerAgent       Portfolio-level concentration check

RISK LAYER (hard guardrails + sizing)
├── HardGuardrailsAgent           Code-enforced: market hours, drawdown, position limits
├── SoftRiskAgent                 LLM-assisted: sizing, bad day protocol, concentration
└── OvernightRiskAgent            Pre-close: should we hold this overnight?

EXECUTION LAYER
├── EntryTimingAgent              Determines precise entry: now? wait for pullback? staged?
└── BrokerRouterAgent             Routes order to correct broker for symbol's exchange

MONITORING LAYER (always running, per position)
├── PriceWatcherAgent             Tick-level: stop/target/VWAP/volume monitoring
├── ThesisCheckerAgent            Every 15 min: is the reason we bought still valid?
├── NewsWatcherAgent              Breaking news on held symbols
└── TrailingStopAgent             Rule-based stop management (breakeven, trail, partial exit)

LEARNING LAYER (async, post-trade and post-session)
├── TradeEvaluatorAgent           Per-trade scoring (4 dimensions)
├── SessionReviewAgent            Daily session review + next-day prep
└── MemoryConsolidatorAgent       Pattern extraction, standing lessons, watchlist persistence
```

---

### 12.15 The Agent Mindset: Principles That Must Be Embedded

These are not rules — they are the internalized beliefs that make the difference between a system that trades and a system that trades *well*. Every agent's system prompt must reflect this.

**"The market is always right."** If a position moves against you, the market is telling you something. Don't average down. Respect the stop. There will be another trade.

**"Plan the trade, trade the plan."** Every entry is decided before entering. No improvising once in a position. The only decision mid-trade is whether to exit — and that's already scripted.

**"Small losses, large wins."** Cut losers fast (at the pre-determined stop). Let winners run (staged exits, trailing stop on the runner). Never invert this.

**"Protect the account first."** A bad day protocol, correlation limits, and position sizing are not obstacles — they are what lets you come back tomorrow.

**"Quality over quantity."** Five high-conviction trades are better than twenty mediocre ones. On bad days, zero trades is correct.

**"Know your edge."** The system should track which setups are working in the current regime. If VWAP reclaim trades have been failing for 10 sessions, stop taking them until conditions change.

---

## 13. Transparency, Control & Human-in-the-Loop

> An autonomous trading system making real financial decisions must be glass-box, not black-box. The human should always know what the system is doing, why, and have the ability to intervene at any moment. This is not optional.

---

### 13.1 The Four Pillars of Transparency

A well-designed system gives the operator four things:

| Pillar | Question answered | Where |
|---|---|---|
| **Visibility** | What is happening right now? | Live Activity Feed |
| **Understanding** | Why did the agent decide this? | Decision Audit Trail |
| **Prediction** | What is the system about to do? | Pending Actions Queue |
| **Control** | Can I stop, modify, or override it? | Intervention Panel |

All four must be accessible in real-time from the dashboard — not buried in logs.

---

### 13.2 Live Activity Feed (Dashboard — Always Visible)

A real-time stream showing every agent action as it happens, in plain English. Not log lines — human-readable sentences. Always visible on the main dashboard as a sidebar or collapsible panel.

**Examples of what the feed shows:**
```
09:02:14  🧠 Morning Gameplan Agent   Built today's gameplan. Bias: BULLISH. 4 setups identified. Max loss: 2,000 SEK.
09:14:31  🔍 Scanner Agent            Found: ERIC B forming opening range breakout. Volume 2.4x average. Adding to watchlist.
09:31:05  📊 Technical Analyst        ERIC B: Daily chart breakout above 95.50. RSI 58. VWAP alignment confirmed on 3 timeframes.
09:31:22  💡 Hypothesis Agent         Thesis: ERIC B Q4 earnings catalyst + technical breakout. Entry zone 95.50–96.00. Target 1: 99.00. Stop: 94.20.
09:31:45  🛡️ Risk Guard               APPROVED. Position size: 8,500 SEK (4.25% of portfolio). Correlation check passed.
09:31:46  ⏳ Entry Timing             Waiting for first 30-min range to confirm before entry.
09:47:12  ✅ Execution Agent          BUY 89 shares ERIC B @ 95.50 (Nordnet). Order filled. Stop set at 94.20.
10:15:00  👁️ Position Monitor         ERIC B: +1.8%. VWAP holding. Volume supporting. Thesis intact.
11:02:44  🎯 Position Monitor         ERIC B: Target 1 hit (99.00). Auto-selling 30 shares @ 99.10. Stop moved to breakeven (95.50).
```

Every entry is clickable — clicking opens the full Decision Detail for that event.

**Color coding:**
- 🔵 Blue = information/monitoring
- 🟡 Yellow = analysis in progress
- 🟠 Orange = requires attention or approval
- 🟢 Green = executed / successful
- 🔴 Red = alert / error / stop hit

---

### 13.3 Decision Audit Trail ("Why did this happen?")

For any trade, action, or agent decision, the user can drill down into the complete reasoning chain. This answers the most important question: **"Why did the agent do that?"**

**Example: drilling into the ERIC B buy decision:**

```
BUY ERIC B @ 95.50  ─── Why?

├── Gameplan said: "Bullish bias today. Focus on XSTO momentum longs."
│
├── Scanner flagged at 09:14: "Volume 2.4x average, forming ORB"
│
├── Research (ran 09:31):
│   ├── Fundamental: Q4 revenue beat +8% vs consensus. Guidance raised.
│   ├── Technical: ORB breakout, RSI 58 (not overbought), VWAP aligned on Daily/1h/15m
│   ├── Sentiment: 3 analyst upgrades in past 7 days. No negative news.
│   └── Calendar: No earnings for 67 days. No events this week.
│
├── Hypothesis scored 0.82 / 1.00
│   Reason: "Strong catalyst + technical alignment + sector tailwind (XLK +1.2% today)"
│
├── Risk check passed:
│   ├── Market hours: ✓ XSTO open
│   ├── Daily drawdown: ✓ No losses today
│   ├── Correlation: ✓ No overlapping XSTO tech positions
│   ├── Concentration: ✓ 4.25% position within 15% limit
│   └── Bad day protocol: ✓ Not triggered
│
└── LLM call (claude-sonnet-4-6, 847 tokens, 1.2s):
    "Given the earnings catalyst and technical structure, this is a quality setup
     with well-defined risk. Entry above ORB high confirms institutional participation."
```

This full chain is stored in the `decision_audit` table, linked by `trade_id`.

---

### 13.4 Pending Actions Queue

Before the system executes any significant action, it stages it in a **Pending Actions Queue** that the user can see — and optionally cancel — before it fires.

```typescript
interface PendingAction {
  id: string
  type: ActionType
  description: string           // plain English: "Buy 89 shares ERIC B @ market"
  reason: string                // short: "ORB breakout confirmed with volume"
  broker: BrokerId
  symbol: string
  estimatedValue: number        // in base currency
  riskAmount: number            // max loss if stop hit
  requiresApproval: boolean     // does this need human approval before executing?
  approvalDeadlineMs: number    // how long before auto-action (if configured)
  createdAt: Date
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'EXECUTED'
}
```

**Every pending action is visible in the dashboard** as a card with: Approve / Reject / Modify buttons. If the user ignores it, the system either auto-executes (if confidence is high and position is small) or auto-cancels (if approval is required and deadline passes).

---

### 13.5 Human Approval Gates

Not every action needs approval — that would make the system unusable. The approval requirement scales with risk and novelty:

**Always auto-execute (no approval needed):**
- Moving a stop to breakeven
- Trailing stop adjustment
- Hard stop-loss hit (these must be instant — no human delay tolerable)
- Closing a position that's been open > max hold time
- Small trades under configured threshold (e.g. < 2,000 SEK)

**Notify + auto-execute after N seconds (configurable):**
- Standard buy/sell within a known working setup pattern
- Adding to an existing position
- Closing a position at target
- Default: 30-second window to cancel

**Require explicit approval (await human confirmation):**
- First trade of a new goal (you haven't seen this strategy live yet)
- Position larger than X% of portfolio (configurable threshold)
- Short positions (higher risk profile)
- Trade during earnings week for that symbol
- Any trade when bad day protocol is at step 2 or higher
- First time using a new broker adapter
- Any action when system confidence < configured minimum

**Always require approval:**
- Trades > 10% of portfolio value
- Short positions on symbols with < 2M SEK average daily volume (low liquidity)
- Any action flagged as "unusual" by the Risk Guard

```typescript
interface ApprovalConfig {
  autoExecuteThresholdSEK: number       // trades below this: auto-execute
  notifyWindowSeconds: number           // seconds before auto-execute on notify actions
  requireApprovalAboveSEK: number       // trades above this: always require approval
  requireApprovalForShorts: boolean
  requireApprovalFirstTradePerGoal: boolean
  requireApprovalDuringEarningsWeek: boolean
}
```

---

### 13.6 Intervention Controls

The user needs to be able to intervene at any level, at any time, without needing to dig through code or restart processes.

**Position-level controls (per open position):**
- **Tighten stop** — manually set a tighter stop price
- **Loosen stop** — give more room (requires confirmation, this increases risk)
- **Set target** — override the agent's target price
- **Take partial profit** — manually exit N% of position right now
- **Close position** — force full exit with reason (logged)
- **Lock position** — freeze this position (agent cannot modify stop/target/size until unlocked)
- **Pause monitoring** — agent won't alert on this position for X minutes

**Agent-level controls:**
- **Pause agent** — agent stops running, resumes on next scheduled cycle or on demand
- **Skip next run** — agent skips its next scheduled execution only
- **Force run now** — trigger an agent immediately outside its normal schedule
- **Override last decision** — mark a decision as overridden, log your reasoning

**Session-level controls:**
- **Pause all agents** — everything stops. Positions remain open but no new actions taken.
- **Emergency close all** — close every open position immediately at market (one-click)
- **Reduce all positions by 50%** — sell half of every open position
- **Activate bad day protocol** — manually trigger step 1/2/3
- **Override market bias** — force the system to bearish/bullish/neutral regardless of analysis
- **Set manual risk appetite** — override today's risk sizing

**Goal-level controls:**
- **Pause goal** — stop all trading for this goal, keep positions open
- **Stop goal + close positions** — stop trading and close all associated positions
- **Modify goal parameters** — adjust max position size, target return, time horizon

All interventions are logged to `intervention_log` with: who, what, when, and why (you enter a reason). This becomes part of the post-session review.

---

### 13.7 Alert System (Active Notifications)

The dashboard is passive — you have to look at it. The alert system is active — it comes to you.

**Alert channels (configurable):**
- In-app notification (always on)
- Browser push notification (desktop)
- Webhook (for custom integrations — Slack, Discord, Telegram bot, etc.)
- Email summary (daily digest — not per-event)

**Alert priority levels:**

| Priority | Color | Examples | Default behavior |
|---|---|---|---|
| **CRITICAL** | 🔴 Red | Stop hit, emergency, system error, daily loss limit reached | Always notify immediately |
| **HIGH** | 🟠 Orange | Approval needed, target hit, breaking news on held position | Notify + sound |
| **MEDIUM** | 🟡 Yellow | New setup found, thesis weakening, goal proposed | Notify silently |
| **LOW** | 🔵 Blue | Agent completed cycle, scanner result, position monitor check | In-app only |

**Critical alerts (always immediate):**
- Stop-loss hit on any position
- Daily max loss limit reached (trading halted)
- Any position down >5% intraday
- Breaking news on a held symbol (negative)
- Broker connection lost
- Agent error or crash
- Approval deadline approaching (30 seconds left)

**High-priority alerts:**
- Target hit on any position (what to do with the runner?)
- Approval request for a trade
- New goal proposed (needs your review)
- Bad day protocol triggered
- Market regime shift detected

**You can always mute LOW and MEDIUM alerts** during the trading day and catch up on them in the post-session review.

---

### 13.8 The "What's About to Happen" Panel

This is different from the Pending Actions Queue. It shows the system's upcoming planned schedule so you can anticipate what agents will do next.

```
UPCOMING SCHEDULED ACTIONS
─────────────────────────────────────────────────────
In 4 min   📊 Technical Analyst        Re-runs on VOLV B, SKF, SAND (scheduled 15-min cycle)
In 12 min  👁️ Portfolio Monitor        ERIC B thesis check (last check: 42 min ago)
In 28 min  🧭 Orchestrator             Full cycle for Goal: "XSTO momentum plays Q1"
In 45 min  📰 News Watcher             Breaking news scan (held positions: ERIC B, VOLV B)
At 15:30   📋 Overnight Assessment     Pre-close position review for all held positions
At 17:30   📝 Session Review Agent     Post-session evaluation + tomorrow's watchlist
─────────────────────────────────────────────────────
```

This panel lets you know in advance: "I have 12 minutes before the thesis checker runs on ERIC B — I can watch that play out or manually check it now."

---

### 13.9 Agent State Transparency

For each agent, the dashboard shows its full current state — not just IDLE/RUNNING/ERROR, but what it is currently thinking about and what data it last acted on.

**Agent card (expanded view):**
```
┌─────────────────────────────────────────────────────────┐
│  📊 Technical Analyst                     ● RUNNING     │
│  Model: groq/llama-3.3-70b   Last run: 4m ago           │
│                                                          │
│  Currently analyzing: VOLV B                             │
│  Timeframes: W, D, 1H, 15M                              │
│  Indicators: RSI(14), MACD, BB(20), VWAP               │
│                                                          │
│  Last output:                                            │
│  "VOLV B: Consolidating below 280 resistance.            │
│   RSI 51, no momentum. Await breakout or reject."        │
│                                                          │
│  Tools used this run: get_bars(4), calc_indicators(1)    │
│  LLM tokens: 1,240  │  Duration: 2.1s                   │
│                                                          │
│  [View Full Trace]  [Pause Agent]  [Force Run Now]       │
└─────────────────────────────────────────────────────────┘
```

---

### 13.10 Transparency Dashboard Layout

The dashboard needs a fundamental restructuring around observability as a first-class concern. Suggested layout:

**Main dashboard — always visible:**
- Portfolio summary (top bar: total value, daily P&L, open positions count)
- Live Activity Feed (right sidebar — scrolling, always visible)
- Pending Actions Queue (center — most urgent thing at any moment)
- Market Phase Indicator (current phase + time to next transition)
- Upcoming Actions (what happens in the next 2 hours)

**Dedicated pages:**
- **Command Center** (new) — all intervention controls in one place
- **Agent Status** (existing, upgraded) — expanded agent cards with full state
- **Decision Audit** (new) — searchable trail of all decisions + why chains
- **Trace Explorer** (new) — event timeline, LLM call viewer, replay
- **Alerts** (new) — alert history, alert config, channel settings
- **Positions** — current positions with real-time P&L, controls per position
- **Trades** — closed trades with full evaluation
- **Goals** — goal lifecycle + approval interface
- **Calendar** — upcoming events for watched symbols
- **Settings** — broker config, model routing, approval thresholds, alert channels

---

### 13.11 The Transparency Mindset

The system should operate on one core principle: **you are the fund manager, the agents are your analysts and traders.** You set the strategy, you approve the big decisions, you can override anything. The agents do the leg work — the analysis, the monitoring, the execution of routine trades — but they always explain their reasoning, always ask when the stakes are high, and always yield to your judgment.

This is not a "set and forget" system. It is a **human-augmented trading desk**.

---

## 14. Remaining Gaps (Final Checklist)

These are the smaller items not yet addressed in depth:

**Transaction Cost Modeling** — Before any trade, calculate expected round-trip cost (spread + commission + slippage). If expected profit after costs < threshold, don't trade. Especially important for illiquid XSTO small caps.

**Market Impact Awareness** — For small Swedish stocks with <500k SEK average daily volume, a large order can move the price against you. Cap order size at a percentage of average daily volume (e.g. max 2% of ADV per order).

**Tax Optimization (Swedish)** — ISK accounts have flat tax on account value; KF and regular have capital gains tax. The hold/sell decision should factor in which account the position is in. Realizing a loss in December for tax purposes is a valid reason to close a position.

**Benchmark Performance Tracking** — Track system return vs. OMXS30 (Swedish stocks) and S&P 500 (US stocks). If the system underperforms the index over a rolling 3-month period, the Goal Proposer should flag this and propose a strategy review.

**FOMO Filter** — Agents must never enter a position that has already moved >5% from the setup trigger without a confirmed pullback and re-entry. Chasing is one of the most common and costly trading mistakes.

**News Source Quality Scoring** — Sources ranked by reliability: official exchange filings > Nasdaq Nordic > Bloomberg/Reuters > Nordnet analysis > Google News > forums. Lower-quality sources require higher confirmation before acting.

**False Breakout Detection** — Before acting on a breakout, check: (1) has this level been tested 3+ times previously? (more tests = weaker breakout), (2) is volume at least 1.5x average on the breakout candle? (3) is the breakout above the level for at least 5 minutes? All three required to confirm.

**Drawdown Recovery Protocol** — After a significant drawdown (>5% portfolio), automatically enter recovery mode: reduce max position size to 50%, raise minimum signal score threshold, focus only on highest-RS stocks. Exit recovery mode only after recovering 50% of the drawdown.

**Slippage Tracking** — Record expected vs. actual fill prices for every order. Track slippage by broker, by time of day, by symbol. Feed this back into order sizing and entry timing decisions over time.

---

## 15. Social Intelligence & Alternative Data Layer

> This is potentially the platform's strongest competitive edge. Most algorithmic systems have access to the same price data, the same news feeds, the same technical indicators. What they don't have is the social/community data that Nordnet and Swedish platforms uniquely expose — and official institutional short position data that most retail traders don't bother to use.

---

### 15.1 The Full Data Source Map

```
TIER 1 — Official, Free, Reliable
├── Nordnet nExt API v2          REST + WebSocket. Trading, quotes, account, orders.
├── Finansinspektionen (FI)      Swedish short position registry. Official, free, daily.
├── Nasdaq Nordic                Company announcements, IR releases. Free.
├── ECB / Riksbank               FX rates (USD/SEK, EUR/SEK). Free.
└── Börsdata                     Swedish fundamentals API (free tier + paid).

TIER 2 — Session-based (Nordnet cookies, rich data)
├── Shareville                   Social trading platform. Long/short ratios, discussions,
│                                top investor positions, trending stocks.
├── Nordnet News                 Curated news per stock, Swedish analyst targets (riktkurs),
│                                buy/sell/hold consensus, analyst price target history.
├── Nordnet Community stats      Most bought/sold/watched today by all Nordnet users.
├── Order book (L2)              Bid/ask depth, trade history. Real-time via WebSocket.
└── Insider transactions         Disclosed insider buys/sells per company.

TIER 3 — Unofficial APIs
├── Avanza (fhqvst/avanza)       JavaScript/TypeScript client, well-maintained.
│                                Quotes, positions, watchlists, orders, community.
│                                If Montrose = Avanza, the adapter is already 80% built.
└── Avanza Community             Similar to Shareville — discussion forums, sentiment.

TIER 4 — Scraping / RSS
├── Di.se (Dagens Industri)      Major Swedish financial newspaper. RSS available.
├── Redeye                       Swedish equity research, buy/sell recommendations.
├── Aktiespararna                Shareholder association. Swedish retail investor voice.
└── Telegram channels            Swedish stock discussion groups (via Bot API or MTProto).
```

---

### 15.2 Shareville — The Crown Jewel

Shareville is integrated into Nordnet and has 300,000+ users sharing portfolios in real-time. This is unique intelligence for Nordic markets.

**What Shareville exposes (via Nordnet session):**

| Data point | What it tells you |
|---|---|
| Long/short ratio per stock | What % of Nordnet holders are net long vs net short |
| Discussion count + velocity | How much people are talking — spikes precede moves |
| Trending stocks | What's generating buzz right now across all Nordnet users |
| Top investor positions | What the best-performing Shareville users are holding |
| Top investor trade alerts | When a verified top performer adds/exits a position |
| Discussion text | Raw community sentiment — rich source for NLP analysis |
| Most bought today | What Nordnet's entire user base is buying in real-time |
| Most sold today | What they're selling |

**The key signals Shareville enables:**

**Contrarian signal (crowd is wrong):**
When Shareville long sentiment is >80% on a stock sitting at major resistance, with price extended and FI data showing new institutional short positions appearing → this is often the setup for a fade. The retail crowd is fully positioned long, institutions are fading them. This combination of data is essentially unique to this platform.

**Confirmation signal (crowd is right):**
When top-performing Shareville investors (those with 2+ year track records) are accumulating a position AND price is technically constructive AND fundamental catalyst exists → this adds conviction to a long setup. Smart retail (not dumb retail) moving in.

**Discussion spike scanner:**
A stock that normally generates 5 Shareville comments per day suddenly gets 80 in one morning. Something is happening. This triggers an immediate research cycle on that symbol even if it wasn't on the watchlist.

**Crowded trade warning:**
Before adding to a long position, check: is this one of the top 10 most-held stocks on Shareville? If yes, the exit could be crowded. Adjust position size or use tighter stop.

---

### 15.3 Finansinspektionen — Official Swedish Short Data

This is completely free, official, and most Swedish traders don't bother to use it programmatically.

**What it provides:**
- All net short positions >0.5% of issued share capital, published daily after 15:30
- Position holder name (hedge funds, institutions)
- Position size as % of share capital
- Historical changes — when positions were opened, increased, decreased, closed

**Available at:** `https://www.fi.se/sv/vara-register/blankningsregistret/`
Published as downloadable data + per-company pages. Java library: [w3stling/blankningsregistret](https://github.com/w3stling/blankningsregistret) — we implement the same in TypeScript.

**How agents use FI short data:**

For the **Short Interest Agent**, this replaces estimated short interest with real institutional data:

```typescript
interface FIShortPosition {
  symbol: string
  isin: string
  positionHolder: string          // e.g. "Marshall Wace LLP"
  positionPct: number             // e.g. 2.34 (% of share capital)
  reportDate: Date
  change: 'NEW' | 'INCREASED' | 'DECREASED' | 'CLOSED'
  changePct: number               // how much it changed since last report
}
```

**Signals from FI data:**
- New short position appears → bearish signal, institutions are betting against this stock
- Multiple institutional shorts building simultaneously → strong bearish conviction
- Large short position being closed → potential squeeze fuel (short covering)
- High aggregate short % + Shareville discussion spike + rising price → **short squeeze alert**

The combination of FI institutional short data + Shareville retail positioning data gives a complete picture of who is on which side of the trade.

---

### 15.4 Telegram Channel Monitoring

Swedish stock traders are active on Telegram. Groups like "Aktier Sverige", sector-specific channels, and small-cap focus groups share tips, news reactions, and analysis in real-time. This is noisy but contains signals.

**Integration approach:**

Option A — **Telegram Bot API** (simpler, limited to public channels the bot is added to):
- Create a bot, add it to relevant channels
- Bot receives all messages, filters for ticker mentions
- Low latency, officially supported

Option B — **Telegram MTProto client** (full power, accesses any public group):
- Use a library like `telegram` (JavaScript) or `gramjs`
- Authenticate as a real user account (requires phone number)
- Can monitor any public group without being added
- More data, more complex setup

**What we do with Telegram data:**
- NLP: extract ticker mentions, score sentiment (bullish/bearish/neutral)
- Volume tracking: how many times is `$ERIC` or `ERIC B` mentioned per hour?
- Spike detection: unusual mention volume → flag for research
- Source quality: known pump-and-dump channels are blacklisted, credible analyst channels get higher weight

**Important**: Telegram sentiment is mostly retail and often low-quality. It's useful as a spike detector (something unusual is happening) and a contrarian indicator (when Telegram is euphoric about a stock, be cautious). It should never be a primary signal on its own.

---

### 15.5 The Social Intelligence Agent (New)

A dedicated agent that aggregates all social/alternative data and produces a structured `SocialSignal` for each tracked symbol.

```typescript
interface SocialSignal {
  symbol: string
  generatedAt: Date

  // Shareville
  sharevilleLongPct: number              // % of holders long
  sharevilleDiscussionVelocity: number   // comments per hour (normalized vs 30-day avg)
  sharevilleTrendingRank: number | null  // if in top trending, what rank?
  topInvestorActivity: 'BUYING' | 'SELLING' | 'NEUTRAL' | 'UNKNOWN'
  mostBoughtRank: number | null          // rank in Nordnet's most-bought list today
  analystConsensus: 'BUY' | 'HOLD' | 'SELL' | null
  analystTargetPrice: number | null      // Nordnet aggregated analyst riktkurs

  // Short data (FI)
  institutionalShortPct: number          // total institutional short % from FI
  shortPositionTrend: 'BUILDING' | 'COVERING' | 'STABLE' | 'UNKNOWN'
  newShortPositionsToday: FIShortPosition[]

  // Telegram / community
  telegramMentionVelocity: number        // mentions per hour normalized
  telegramSentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'NOISY'

  // Composite signals
  crowdPositioningRisk: 'HIGH' | 'MEDIUM' | 'LOW'   // is this a crowded trade?
  squeezeScore: number                               // 0-10: potential for short squeeze
  unusualActivityFlag: boolean                       // something is different today

  // Plain English summary for agents
  summary: string  // e.g. "Retail heavily long (78%), new Marshall Wace short (1.8%),
                   //  discussion spike 4x normal. Crowded setup — trade with caution."
}
```

This signal feeds directly into:
- **Research layer**: context for why a stock is interesting or risky
- **Scanner**: unusual activity triggers research even outside normal schedule
- **Risk Guard**: crowded trade → reduce size, widen stops
- **Short Interest Monitor**: squeeze score drives alert priority

---

### 15.6 Avanza (Montrose?) Integration

If Montrose is Avanza, the [fhqvst/avanza](https://github.com/fhqvst/avanza) JavaScript library is already a clean, well-maintained reverse-engineered client. It uses 2FA TOTP auth (not raw session cookies) which is actually more stable than Nordnet's session approach.

**What the Avanza unofficial API provides:**
- Account overview, positions, transactions
- Stock quotes, historical prices
- Watchlists
- Orders (place, cancel, get)
- Search (stocks, funds, ETFs)
- Community discussions per stock (similar to Shareville)
- News per stock

**Why having both Nordnet + Avanza data matters:**
Nordnet has ~1M Swedish customers. Avanza has ~2.2M. Together they represent the vast majority of Swedish retail investors. Combining their sentiment data gives a near-complete picture of Swedish retail positioning — something even professional funds don't easily have.

Cross-platform signal: if a stock is #1 most-bought on BOTH Nordnet and Avanza simultaneously, that's a much stronger retail momentum signal (or a stronger contrarian warning if the stock is extended).

---

### 15.7 Package Architecture Update

Add a new package `packages/social-data` (separate from `market-data` since the data type and update frequency is different):

```
packages/social-data/
  src/
    clients/
      shareville.ts        Nordnet session → Shareville long/short, discussions, trending
      nordnet-community.ts Nordnet session → most bought/sold, analyst consensus, riktkurs
      avanza.ts            fhqvst/avanza wrapper → community, sentiment, quotes
      fi-shorts.ts         Finansinspektionen short position data (TypeScript port)
      telegram.ts          Telegram Bot API / gramjs for channel monitoring
    
    aggregator.ts          Combines all sources → SocialSignal per symbol
    cache.ts               Redis cache: 5-min TTL for social data, 24h for FI shorts
    index.ts
```

**Update frequency:**
- Shareville long/short ratios: every 15 minutes during market hours
- Discussion velocity: every 5 minutes (spikes matter)
- FI short data: once per day after 15:30
- Analyst consensus/targets: once per day (rarely changes)
- Most bought/sold: every 10 minutes
- Telegram mentions: real-time (streaming)

---

### 15.8 How This Changes the Agent Roster

**SentimentAnalystAgent** (upgraded):
Previously: news headlines only.
Now: news + Shareville discussion text + Telegram mentions + analyst consensus. Four separate input streams, combined into a weighted sentiment score. Shareville and news get highest weight; Telegram gets lowest.

**SocialIntelligenceAgent** (new):
Runs every 15 minutes on all watchlist + held symbols. Produces `SocialSignal` for each. Stores in `social_signals` table (hypertable). Feeds into Research, Scanner, and Risk Guard.

**ShortInterestAgent** (upgraded):
Previously: estimated short interest from market data.
Now: actual FI institutional positions. Knows exactly which hedge funds are short, how much, and whether they're covering or building. Combined with Shareville retail data → complete picture of who is positioned where.

**ScannerAgent** (upgraded):
New scan type: **Social Spike Scan**.
- Shareville discussion velocity >300% of 7-day average → immediate flag
- Telegram mention spike >400% in 30 minutes → flag
- Stock appearing on both Nordnet AND Avanza most-bought lists simultaneously → flag
- New large FI short position filed today → flag (potential short candidate OR squeeze candidate depending on other signals)

---

### 15.9 The Edge This Creates

To be concrete about why this matters:

**Swedish market context**: The Stockholm market has relatively concentrated retail participation through Nordnet and Avanza. A large % of Swedish retail investment flows through just these two platforms. This means their community data is statistically significant — it's not just noise.

**Information you have that most algo systems don't:**
1. Exact institutional short positions (FI data) — most traders check this manually at best
2. Real-time retail positioning ratio (Shareville) — unique to Nordnet ecosystem
3. Analyst Swedish-language consensus (Nordnet/Avanza riktkurs) — not in Bloomberg for many Swedish small/mid caps
4. Cross-platform buying pressure (Nordnet + Avanza most-bought) — no third party aggregates this
5. Swedish retail community text (Shareville discussions, Telegram) — for NLP sentiment

**The killer combination:**
```
FI data: Marshall Wace just increased short from 1.2% → 2.1% on VOLV B
Shareville: 71% of holders are long, discussion velocity spiking
Avanza: VOLV B is #3 most-bought today despite price falling
Technical: RSI 31, testing major support at 200-day MA

Signal: Retail is bottom-fishing while institutions are increasing short.
Risk Guard: retail vs. institutional divergence — stay flat or go short.
```

Without this data layer, that trade looks like a potential bottom. With it, you know smart money is on the other side.

---

## 16. Montrose & Avanza — Broker + Data Source Details

### 16.1 Montrose (montrose.io)

Montrose is not just another broker — it's owned by **Carnegie Group**, Sweden's most prestigious investment bank, ranked #1 in Nordic equity research for 11 consecutive years. Launched in 2023, named Bank of the Year 2025 by Privata Affärer. This changes things significantly.

**As a broker:**
- 18 markets (more than Nordnet or Avanza)
- 0.1% per trade, min 1 SEK, max 99 SEK for Swedish stocks — simple pricing
- Mobile-first (Android package: `io.montrose.mobile`)
- Modern JWT-based auth (not session cookies like Nordnet — cleaner and more stable)

**As a data source — the real value:**
Montrose exposes Carnegie's institutional research to retail users. This is normally only available to fund managers and institutional clients paying tens of thousands per year:
- Carnegie analyst recommendations (BUY / HOLD / SELL) on Swedish and Nordic stocks
- Price targets with analyst rationale
- Research notes and company updates
- Nordic sector analysis and strategy notes

Carnegie's Nordic coverage is comprehensive and considered the gold standard for Swedish equities. This data should be treated as **Tier 1** in the research layer — highest credibility, highest weight, fed directly into the FundamentalAnalystAgent and SentimentAnalystAgent.

**Session/Auth approach:**
Unlike Nordnet's cookie-based session, Montrose uses JWT tokens (modern mobile-first pattern). The approach:
1. User logs in via browser at montrose.io or via mobile app
2. Extract JWT Bearer token from browser devtools (Network tab → any API call → Authorization header)
3. Store in system settings as `BROKER_MONTROSE_JWT`
4. Token likely expires — system detects 401 and prompts for refresh

The mobile app intercept approach (mitmproxy or Charles Proxy) can reveal all API endpoints for a comprehensive reverse-engineering. Since the app is `io.montrose.mobile`, this is straightforward to proxy.

**What to reverse-engineer (priority order):**
1. Quote / price data endpoints (for 18 markets coverage)
2. Carnegie analyst data endpoints (the unique value)
3. Order placement / account / positions
4. News and research report endpoints

**Architecture impact:**
```typescript
// MontroseBroker extends BrokerAdapter as usual
// PLUS a dedicated MontroseCarnegieResearch data source:

interface CarnegieResearchSignal {
  symbol: string
  analyst: string
  firm: 'Carnegie'
  recommendation: 'BUY' | 'ADD' | 'HOLD' | 'REDUCE' | 'SELL'
  targetPrice: number
  targetCurrency: Currency
  publishedAt: Date
  rationale: string       // summary from research note
  reportUrl?: string
}
```

Carnegie signals feed into the Research layer with highest source weight. An upgrade from HOLD → BUY by Carnegie on a Swedish stock is a meaningful event — far more signal than a blog post or Telegram mention.

---

### 16.2 Avanza

**As a broker:**
- 2.2M customers — Sweden's largest retail broker
- Well-maintained unofficial TypeScript client: [fhqvst/avanza](https://github.com/fhqvst/avanza)
- 2FA TOTP auth (more stable than raw session cookies)
- Swedish stocks, US stocks, funds, ETFs, warrants, certificates

**As a data source:**
- Community discussion forums per stock (similar to Shareville in volume)
- Most bought / most sold today across 2.2M users — statistically significant
- Analyst consensus and price targets (from their own aggregation)
- News per stock

**The Avanza + Nordnet + Montrose combination:**
Together these three platforms cover the overwhelming majority of Swedish retail and now institutional (via Carnegie) perspectives:

| Platform | Users | Unique value |
|---|---|---|
| Nordnet | ~1M | Shareville social data, real-time L2 order book |
| Avanza | ~2.2M | Largest user base, strongest crowd signal |
| Montrose | Growing | Carnegie institutional research — unique edge |

Cross-referencing all three gives a uniquely complete picture of Swedish market positioning.

---

### 16.3 Updated Data Source Tiers

```
TIER 1 — Highest credibility (act on directly)
├── Finansinspektionen (FI)      Official institutional short positions
├── Nasdaq Nordic                Official company announcements, IR
├── Montrose / Carnegie          Institutional Nordic research, analyst targets
└── Börsdata                     Official Swedish fundamentals

TIER 2 — High credibility (strong supporting signal)
├── Nordnet nExt API             Market data, order book, account
├── Nordnet news/riktkurs        Aggregated analyst consensus + targets
├── Avanza consensus             Analyst consensus from 2.2M-user platform
└── Riksbank / ECB               FX rates, macro policy

TIER 3 — Social signal (sentiment + volume indicators)
├── Shareville (Nordnet session) Long/short ratio, discussion velocity, top investors
├── Avanza community             Discussion forums, most bought/sold
├── Montrose community           If available post-reverse-engineering
└── Di.se / Redeye / Affärsvärlden Swedish financial press

TIER 4 — Noise with signal inside (spike detection only)
└── Telegram channels            Swedish stock groups — useful for activity spikes,
                                  dangerous as primary signal
```

### 16.4 Carnegie Research as a Special Agent Input

Given Carnegie's quality and institutional standing, it deserves dedicated handling beyond just being "another data source."

The **FundamentalAnalystAgent** should explicitly check for Carnegie coverage on any symbol being researched:
- Is this stock covered by Carnegie?
- What is their current recommendation and target?
- Has the recommendation changed recently?
- Is the current price significantly above or below the Carnegie target?

A stock trading 30% above Carnegie's target with a HOLD rating is a very different setup than one trading 10% below a BUY target. This context should be injected into every research cycle for covered stocks.

For uncovered stocks (mainly US), fall back to aggregated consensus from other sources.

---

## 17. Montrose — Technical API Details (Reverse Engineered)

### 17.1 Authentication

Montrose uses **Carnegie's OAuth 2.0 server** with **Swedish BankID** as the identity provider.

```
Auth flow:
  User → BankID → Carnegie OAuth (identity-internal.carnegie.se) → JWT
  JWT stored as: montrose-at cookie (REST) + access_token param (SignalR)
  Token lifetime: ~60 minutes
  CSRF: montrose-csrf cookie + value extracted into __session cookie
```

**Adapter auth approach:**
- User logs into montrose.io via BankID in their browser
- Extracts `montrose-at` cookie value from browser devtools (Application → Cookies)
- Pastes into Settings as `BROKER_MONTROSE_JWT`
- Adapter attaches as cookie on all REST calls + as `access_token` on SignalR URL
- On 401: emit `AUTH_EXPIRED` event, prompt user to refresh token in Settings dashboard

No programmatic BankID auth possible — BankID is an out-of-band identity flow. Token refresh is always a manual step. Design the UX around this: make the token refresh action one click from the alert.

### 17.2 REST API

```
Base URL:    https://app.montrose.io/api/
Auth:        Cookie: montrose-at=<jwt>; montrose-csrf=<csrf_value>
Headers:
  x-montrose-language: sv          (or en)
  x-montrose-platform: web
  content-type: application/json
```

**Known endpoints:**

```
POST /api/pricehistory/v2/history
Body: {
  orderbookIds: number[],          // integer instrument IDs
  from: number,                    // Unix timestamp
  resolution: "1"|"5"|"15"|"60"|"D",
  studies: [],                     // server-side indicator calc (explore)
  comparisons: [],
  marks: [{ type: "transactions" }]
}
```

**Instrument identification — orderbookId:**
Montrose uses integer `orderbookId` values, not ticker symbols directly. The instrument page URL pattern `/instrument/778/oversikt` confirms the ID. A search endpoint (to be confirmed) likely resolves ticker → orderbookId:
```
GET /api/instruments/search?q=ERIC+B     (endpoint TBC — capture from UI search)
GET /api/instruments/{orderbookId}       (instrument metadata)
```

The adapter must maintain a local `ticker → orderbookId` cache, populated on first use and persisted in the database.

**Endpoints still to capture (intercept during next session):**
- Search/instrument lookup
- Account balance and positions
- Order placement (POST), cancellation (DELETE/PATCH)
- News per instrument
- Carnegie research/analyst data

### 17.3 Real-Time Feed — Azure SignalR

```
WebSocket URL:  wss://signalr.montrose.io/client/?hub=marketdatahub&access_token=<jwt>
Protocol:       Azure SignalR Service (NOT raw WebSocket)
npm package:    @microsoft/signalr
Hub:            marketdatahub
```

**Client implementation:**
```typescript
import * as signalR from '@microsoft/signalr'

class MontroseFeed {
  private connection: signalR.HubConnection

  connect(jwt: string) {
    this.connection = new signalR.HubConnectionBuilder()
      .withUrl('https://signalr.montrose.io/client', {
        accessTokenFactory: () => jwt,
        skipNegotiation: true,
        transport: signalR.HttpTransportType.WebSockets
      })
      .withAutomaticReconnect([0, 2000, 5000, 10000, 30000])
      .build()

    // Event names TBC — capture from browser WS inspector
    this.connection.on('PriceUpdate', this.onPriceUpdate)
    this.connection.on('OrderBookUpdate', this.onOrderBookUpdate)
    this.connection.on('TradeNotification', this.onTradeNotification)

    this.connection.start()
  }

  subscribe(orderbookIds: number[]) {
    // Invoke name TBC — likely 'SubscribeToOrderbooks' or similar
    this.connection.invoke('Subscribe', { orderbookIds })
  }
}
```

**Token expiry handling for SignalR:**
Azure SignalR token is embedded in the connection URL and expires with the JWT (~60 min). The `withAutomaticReconnect` will retry, but a new token is needed for the reconnect URL. The adapter should listen for `onreconnecting` and emit an auth refresh event.

### 17.4 Key Observations for Adapter Design

| Property | Detail |
|---|---|
| Auth type | JWT Bearer (from Carnegie OAuth + BankID) |
| Token storage | `montrose-at` cookie + CSRF cookie |
| Token lifetime | ~60 minutes — manual refresh required |
| Instrument IDs | Integer orderbookId — not ISIN or ticker |
| Real-time protocol | Azure SignalR (use `@microsoft/signalr`) |
| Markets | 18 exchanges (broadest coverage of Swedish brokers) |
| Unique data | Carnegie institutional research (to be confirmed via API) |
| Language | Swedish-first (`x-montrose-language: sv`) |

### 17.5 Next Intercept Session Checklist

Before building the adapter, capture these requests from browser devtools:

- [ ] Stock search → instrument lookup (ticker → orderbookId mapping)
- [ ] Account overview page → account balance + positions endpoint
- [ ] Place a test order → order creation endpoint + payload shape
- [ ] Navigate to a stock's analysis tab → Carnegie research data endpoint
- [ ] Navigate to a stock's news tab → news endpoint
- [ ] Chrome DevTools → Network → WS → click SignalR connection → Messages tab → note event names and payload shapes

---

## 18. Gap Fixes (from Scenario Analysis)

> All 26 gaps found during scenario walkthroughs. Each fix is concrete and build-ready.

### New Agents

**WatchlistMonitorAgent** (Gap #2 — Critical)
Watches entry trigger levels on non-held watchlist symbols. Runs on the same tick schedule as PriceWatcherAgent. When price crosses a defined entry trigger level, fires `EntryTriggerEvent`. This is separate from PositionMonitorAgent which only watches held positions.

```typescript
interface WatchlistEntry {
  symbol: string
  goalId: string
  entryTriggerPrice: number
  triggerDirection: 'ABOVE' | 'BELOW'
  entryPattern: EntryPattern
  hypothesis: TradeHypothesis        // pre-computed, ready to pass to RiskGuard
  status: 'ACTIVE' | 'DEVELOPING' | 'COOLING_DOWN'
  cooldownUntil?: Date               // Gap #11 — post-stop cooldown
  addedAt: Date
  origin: 'GAMEPLAN' | 'SCANNER' | 'MANUAL'  // Gap #17
}
```

### New Services (deterministic, non-LLM)

**OrderStateManager** (Gap #5 — Critical)
State machine for every order. Activated by broker adapter callbacks.
```
PENDING → SUBMITTED → PARTIAL_FILL → FILLED
                   ↘ REJECTED
                   ↘ CANCELLED
                   ↘ EXPIRED
```
On `FILLED`: emits `OrderFilledEvent` → activates PositionMonitor for that symbol.
On `REJECTED`: emits `OrderRejectedEvent` → Orchestrator notified, user alerted.

**SymbolLockManager** (Gap #23 — Critical)
Prevents two goals from opening positions in the same symbol simultaneously.
```typescript
interface SymbolLock {
  symbol: string
  heldByGoalId: string
  acquiredAt: Date
}
// acquire(symbol, goalId): boolean — returns false if already locked by another goal
// release(symbol, goalId): void — called on position close
// isLocked(symbol): boolean
```

### Phase Machine Additions (Gaps #1, #19)

```
WEEKEND/HOLIDAY
    ↕
MARKET_CLOSED
    ↓  (T-15min before exchange open)
PRE_MARKET_PREP          ← NEW: triggers pre-open TA run, watchlist setup
    ↓  (exchange open)
MARKET_OPEN              (first 30 min — observation only, no new entries)
    ↓
INTRADAY_NORMAL
    ↓  (-1.5% index in 15min)
INTRADAY_VOLATILE
    ↓  (-3%+ index in 30min OR circuit breaker)
MARKET_CRISIS            ← NEW: hard-exit all longs, halt all new entries
    ↓  (stabilises)
INTRADAY_VOLATILE / NORMAL
    ↓
POWER_HOUR
    ↓
MARKET_CLOSE
    ↓
POST_MARKET
    ↓
MARKET_CLOSED
```

`MARKET_CRISIS` triggers a hard rule in RiskGuard (code-level, not LLM):
close all long positions at market immediately, halt all new entries for the session.

### Schema Additions

```sql
-- symbol_registry: add aliases for company name matching (Gap #6)
ALTER TABLE symbol_registry ADD COLUMN aliases text[] DEFAULT '{}';
-- e.g. ['Ericsson', 'LM Ericsson', 'Telefonaktiebolaget LM Ericsson']

-- trades: add exit plan (Gap #12)
ALTER TABLE trades ADD COLUMN exit_plan jsonb;
-- { t1Fraction: 0.33, t2Fraction: 0.33, runnerFraction: 0.34,
--   trailingStopDistance: 0.02, stopAtBreakevenAfterT1: true }

-- trades: add composite P&L fields (Gap #14)
ALTER TABLE trades ADD COLUMN entry_tranches jsonb DEFAULT '[]';
ALTER TABLE trades ADD COLUMN exit_tranches  jsonb DEFAULT '[]';
ALTER TABLE trades ADD COLUMN composite_pnl  decimal(12,2);

-- pending_actions: scheduling + origin (Gaps #7, #17, #21)
ALTER TABLE pending_actions ADD COLUMN auto_execute_window_ms int DEFAULT 60000;
ALTER TABLE pending_actions ADD COLUMN scheduled_for          timestamptz;
ALTER TABLE pending_actions ADD COLUMN auto_execute_at        timestamptz;
ALTER TABLE pending_actions ADD COLUMN origin varchar(32);  -- GAMEPLAN|SCANNER|STOP|TARGET|NEWS|MANUAL
ALTER TABLE pending_actions ADD COLUMN batch_id uuid;       -- Gap #18: groups related actions

-- all events: correlation chain (Gap #8)
ALTER TABLE event_log ADD COLUMN correlation_id uuid;

-- watchlist_entries: status + cooldown (Gaps #11, #26)
CREATE TABLE watchlist_entries (
  id uuid PRIMARY KEY,
  goal_id uuid REFERENCES goals(id),
  symbol varchar(20),
  entry_trigger_price decimal(12,4),
  trigger_direction varchar(8),     -- ABOVE | BELOW
  hypothesis jsonb,
  status varchar(20) DEFAULT 'ACTIVE',  -- ACTIVE|DEVELOPING|COOLING_DOWN
  cooldown_until timestamptz,
  origin varchar(20),               -- GAMEPLAN|SCANNER|MANUAL
  added_at timestamptz DEFAULT now()
);

-- gameplan_config: daily overrides readable by all agents (Gap #25)
CREATE TABLE gameplan_config (
  date date PRIMARY KEY,
  signal_threshold_override decimal(4,2),
  max_position_size_override decimal(12,2),
  risk_appetite varchar(10),         -- FULL|HALF|MINIMAL
  extra_rules jsonb                  -- arbitrary if-then rules
);
```

### ExecutionAgent Fixes (Gaps #9, #10)

```typescript
// Gap #9: on StopHitEvent — always MARKET order, never LIMIT
async onStopHit(event: StopHitEvent) {
  // record that we're filling below stop (slippage)
  const slippage = event.stopPrice - event.currentPrice
  // Gap #10: cancel all pending orders for this symbol first
  await this.orderStateManager.cancelAllPending(event.symbol, event.goalId)
  // then submit market sell
  await this.broker.placeOrder({ symbol: event.symbol, side: 'SELL',
                                   type: 'MARKET', quantity: event.quantity })
  this.slippageTracker.record(event.symbol, event.stopPrice, fillPrice, 'STOP_HIT')
}
```

### RiskGuard Additions (Gaps #3, #4)

```typescript
// Gap #3: market phase rules
const MARKET_PHASE_RULES: MarketPhaseRule[] = [
  { phase: 'MARKET_OPEN', durationMinutes: 30, rule: 'NO_NEW_ENTRIES' },
  { phase: 'MARKET_CRISIS', rule: 'NO_NEW_ENTRIES' },
  { phase: 'MARKET_CLOSED', rule: 'NO_NEW_ENTRIES' },
]

// Gap #4: broker health check before routing
async routeOrder(order: OrderRequest, exchange: Exchange): Promise<BrokerAdapter> {
  const primary = this.getBrokerForExchange(exchange)
  if (await primary.healthCheck()) return primary
  // fallback
  this.alertService.critical(`${primary.id} unavailable — using fallback broker`)
  return this.fallbackBroker  // Mock if nothing else available
}
```

### Agent Behaviour Fixes

**CalendarContextAgent** (Gap #20): subscribes to `OrderFilledEvent` in addition to scheduled pre-market run. On new position fill: immediately checks earnings/dividend/event proximity and fires `EarningsApproachingEvent` if within threshold.

**TrailingStopAgent** (Gap #13): explicitly subscribes to:
- `TargetHitEvent(T1)` → move stop to breakeven
- `TargetHitEvent(T2)` → activate trailing stop on runner
- `EarningsResultEvent(positive)` → recalculate stop from gap price (Gap #22)
- `PriceTick` → update trailing stop high-water mark

**ResearchBatchAgent** (Gap #16): adds `runOnDemand(symbols, reason)` method. Called by: Orchestrator on scanner alerts, Orchestrator on BreakingNewsEvent, GoalProposer on new goal activation.

**BadDayProtocolService** (Gap #24): on Step 3 activation, behaviour for open positions is configurable:
```typescript
badDayProtocol: {
  step3CloseOpenPositions: false,   // default: don't force-close, let stops work
  step3TightenAllStops: true,       // default: move all stops to breakeven minimum
}
```

**SessionReviewAgent** (Gap #25): generates `GameplanRecommendations` stored in `gameplan_config`. Auto-apply is off by default — user sees recommendations in dashboard and can toggle "Apply to tomorrow" per recommendation.

**SignalScorerAgent** (Gap #26): when a signal scores below threshold, instead of discarding, creates a `WatchlistEntry` with `status: DEVELOPING`. SocialIntelligenceAgent and ScannerAgent continue monitoring. If squeeze score or technical setup improves past threshold, triggers fresh research automatically.

**PendingAction system** (Gap #7): configurable window per action type:
```typescript
const AUTO_EXECUTE_WINDOWS: Record<ActionType, number> = {
  STOP_HIT:             0,      // instant — no window
  TRAILING_STOP_HIT:    0,      // instant
  THESIS_INVALIDATED:   45_000, // 45 seconds
  TARGET_HIT:           60_000, // 60 seconds
  ROUTINE_EXIT:         120_000,// 2 minutes
  NEW_ENTRY:            60_000, // 60 seconds
  SCANNER_ENTRY:        90_000, // 90 seconds (scanner trades need more review)
  EARNINGS_REDUCTION:   300_000,// 5 minutes (scheduled, not urgent)
  OVERNIGHT_REDUCTION:  300_000,// 5 minutes
}
```
