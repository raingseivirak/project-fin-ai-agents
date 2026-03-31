# FinAI v2 — Google ADK Migration Plan

> **Date**: 2026-03-26
> **Package**: `@google/adk` v0.6.0 (TypeScript-native, Apache-2.0)
> **Goal**: Migrate from custom `BaseAgent` to ADK primitives, as originally planned in `ARCHITECTURE_PLAN.md §5`

---

## Why This Migration

The current implementation uses a custom `BaseAgent` class with a flat agent list. The plan called for Google ADK because it provides:

| Capability | Current (Custom) | With ADK |
|-----------|-----------------|----------|
| Agent composition | Flat — 28 peers in runner.ts | SequentialAgent, ParallelAgent, LoopAgent hierarchy |
| Tool calling | **Broken** — orchestrator defines 12 tools but never executes them | Built-in: LlmAgent + FunctionTool with Zod schemas |
| Session/State | None — agents are stateless between calls | Session with scoped state (session, user, app, temp) |
| Event stream | Custom EventBus (works but not replayable) | Typed Event system, every action recorded, replay-friendly |
| Observability | Manual `log()` calls | 6 callbacks: before/after Agent, Model, Tool — plus plugin system |
| Agent delegation | Not possible | AgentTool — wrap any agent as a callable tool |

**The biggest win**: ADK's `LlmAgent` has **native tool calling**. This fixes the broken orchestrator immediately — no custom tool-call parsing needed.

---

## How ADK Maps to FinAI

### ADK Primitives → FinAI Components

| ADK Concept | FinAI Usage |
|-------------|-------------|
| `LlmAgent` | Any agent that calls an LLM (26 of 28 agents) |
| `SequentialAgent` | Orchestrator pipeline: Research → Signal → Risk → Execution |
| `ParallelAgent` | ResearchBatchAgent: run Fundamental + Technical + Sentiment + Earnings in parallel |
| `LoopAgent` | PriceWatcher (continuous monitoring), Orchestrator ReAct cycle |
| `BaseAgent` (custom) | Deterministic agents: PriceWatcher, TrailingStop, CircuitBreaker (math only, no LLM) |
| `FunctionTool` | Orchestrator's 12 tools (get_quote, propose_entry, etc.), plus any agent-specific tools |
| `Session` | Trading session state — portfolio, phase, goals, daily gameplan |
| `Runner` | Replace `runner.ts` — manages the agent hierarchy lifecycle |
| `BaseLlm` | `FinAILlm` adapter bridging ADK → LLMRouter (exactly as planned in Architecture §5) |

### The Planned Agent Hierarchy (from Architecture §5)

```
Runner
├── StrategistAgent (LlmAgent — the orchestrator, with tools)
│   ├── ResearchBatchAgent (ParallelAgent)
│   │   ├── FundamentalAnalystAgent (LlmAgent)
│   │   ├── TechnicalAnalystAgent (LlmAgent)
│   │   ├── SentimentAnalystAgent (LlmAgent)    // NewsAnalyst + SocialIntelligence
│   │   └── EarningsTrackerAgent (LlmAgent)
│   │
│   ├── SignalPipeline (SequentialAgent)
│   │   ├── HypothesisAgent (LlmAgent)          // current: SignalAggregator
│   │   ├── SignalScorerAgent (LlmAgent)         // current: MultiTimeframe
│   │   └── CorrelationCheckerAgent (custom BaseAgent — math only)
│   │
│   ├── RiskPipeline (SequentialAgent)
│   │   ├── RiskGuardAgent (custom BaseAgent — hard rules, no LLM)
│   │   └── PositionSizerAgent (LlmAgent)
│   │
│   └── ExecutionPipeline (SequentialAgent)
│       ├── EntryTimingAgent (LlmAgent)
│       ├── ExecutionAgent (custom BaseAgent — deterministic order placement)
│       └── BrokerRouterAgent (custom BaseAgent — routing rules)
│
├── MonitoringOrchestrator (LoopAgent — always running, independent)
│   ├── PriceWatcherAgent (custom BaseAgent — polling, math)
│   ├── TrailingStopAgent (custom BaseAgent — math)
│   ├── WatchlistMonitorAgent (custom BaseAgent — polling)
│   ├── ThesisCheckerAgent (LlmAgent — periodic thesis invalidation)
│   ├── NewsWatcherAgent (LlmAgent — news polling + sentiment)
│   ├── CircuitBreakerAgent (custom BaseAgent — hard rules)
│   └── BadDayProtocolAgent (custom BaseAgent — hard rules)
│
├── PlanningPipeline (SequentialAgent — runs at market open)
│   ├── OvernightIntelligenceAgent (LlmAgent)    // NEW — currently missing
│   ├── MorningBriefingAgent (LlmAgent)          // creates DailyGameplan
│   ├── GoalProposerAgent (LlmAgent)
│   └── RiskBudgetManagerAgent (LlmAgent)
│
├── MarketContextLoop (LoopAgent — continuous during market hours)
│   ├── MacroAnalystAgent (LlmAgent)
│   ├── SectorRotationAgent (LlmAgent)
│   └── FxMonitorAgent (LlmAgent)
│
└── LearningPipeline (SequentialAgent — triggered on POSITION_CLOSED)
    ├── TradeEvaluatorAgent (LlmAgent)
    ├── PatternLearnerAgent (LlmAgent)
    └── LessonSynthesizerAgent (LlmAgent)
```

---

## The FinAILlm Adapter (Architecture §5)

This bridges ADK's model system to the existing LLMRouter:

```typescript
import { BaseLlm, LLMRegistry } from '@google/adk';
import type { LlmRequest, LlmResponse } from '@google/adk';
import { LLMRouter } from '@finai/llm-router';
import type { TaskType } from '@finai/llm-router';

class FinAILlm extends BaseLlm {
  static readonly supportedModels = [/^finai\/.+/];
  private router = LLMRouter.getInstance();
  private taskType: TaskType;

  constructor({ model }: { model: string }) {
    super({ model });
    // model format: "finai/strategic_reasoning", "finai/signal_generation", etc.
    this.taskType = model.replace('finai/', '') as TaskType;
  }

  async *generateContentAsync(
    request: LlmRequest,
    stream = false
  ): AsyncGenerator<LlmResponse> {
    // Convert ADK LlmRequest → LLMRouter format
    // Call this.router.call({ taskType, messages, ... })
    // Convert LLMRouter response → ADK LlmResponse (including tool_calls)
    // Yield the response
  }

  async connect(request: LlmRequest) {
    // For streaming — can delegate to generateContentAsync
  }
}

// Register so ADK can resolve "finai/*" model names
LLMRegistry.register(FinAILlm);
```

Then every agent declares its model by task type:

```typescript
const fundamentalAnalyst = new LlmAgent({
  name: 'fundamental-analyst',
  model: 'finai/research_analysis',      // → routes to Claude Sonnet → Groq fallback
  instruction: '...the existing prompt...',
  tools: [...],
});

const technicalAnalyst = new LlmAgent({
  name: 'technical-analyst',
  model: 'finai/signal_generation',       // → routes to Groq llama-3.3-70b → Haiku fallback
  instruction: '...the existing prompt...',
  tools: [getQuoteTool, getBarsTool],
});
```

**Key benefit**: Agents don't know about providers. The LLMRouter handles model selection + fallback as before. ADK just needs a model string.

---

## Migration Surface Analysis

### What Changes Per Agent

| Current Pattern | ADK Pattern | Effort |
|----------------|-------------|--------|
| `extends BaseAgent` | `new LlmAgent({...})` or `extends BaseAgent` (ADK's) | Medium |
| `this.callLLM({ messages, taskType })` | ADK handles automatically via `model: 'finai/<taskType>'` | Low — removed |
| `this.bus.on('EVENT', handler)` | Session state + event system (or keep EventBus as bridge) | Medium |
| `this.bus.emit('EVENT', payload)` | Yield events from `runAsyncImpl()` or use session state | Medium |
| `this.log('INFO', msg)` | `afterAgentCallback` + `afterModelCallback` for observability | Low |
| `db.someModel.create(...)` | Tools — wrap DB writes as FunctionTool | Low |

### What Stays the Same

- **LLMRouter** — becomes the backend of `FinAILlm`, no changes needed
- **EventBus + Redis** — kept as the dashboard bridge (ADK events → EventBus → Redis → GraphQL subscriptions)
- **Prisma/Database** — all DB access stays the same, just wrapped in FunctionTool where needed
- **Broker adapters** — unchanged, called from ExecutionAgent tools
- **Market data adapters** — unchanged, called from agent tools
- **Calendar + Phase machine** — unchanged, provides state to session context
- **All agent prompts** — move from inline strings to `instruction` field, content unchanged

---

## Phased Migration Plan

### Phase 0: Foundation (do first, enables everything else)

**Install ADK + Create FinAILlm adapter**

1. `pnpm --filter @finai/agents add @google/adk`
2. Create `packages/agents/src/adk/finai-llm.ts` — the `FinAILlm` class
3. Create `packages/agents/src/adk/session-service.ts` — session service backed by Redis/Prisma
4. Create `packages/agents/src/adk/event-bridge.ts` — bridge ADK events → existing EventBus → Redis
5. Create `packages/agents/src/adk/callbacks.ts` — observability callbacks (logging, tracing)
6. Register `FinAILlm` in `LLMRegistry`
7. Write integration test: create a simple `LlmAgent` with `model: 'finai/general'`, verify it routes through LLMRouter

**Estimated effort**: 2–3 days
**Risk**: Low — purely additive, nothing breaks
**Validates**: ADK ↔ LLMRouter integration works end-to-end

---

### Phase 1: Orchestrator (highest-impact fix)

**Replace the broken ReAct loop with ADK's native LlmAgent + tools**

The orchestrator is the single biggest gap — tool calling doesn't work. ADK fixes this immediately.

1. Convert 12 orchestrator tools from plain objects → `FunctionTool` with Zod schemas:
   ```typescript
   const getPortfolioTool = new FunctionTool({
     name: 'get_portfolio',
     description: 'Get current portfolio state',
     parameters: z.object({}),
     execute: async () => { /* existing tools.ts logic */ },
   });
   ```

2. Create the StrategistAgent as an `LlmAgent`:
   ```typescript
   const strategist = new LlmAgent({
     name: 'strategist',
     model: 'finai/strategic_reasoning',
     instruction: '...orchestrator system prompt with market context...',
     tools: [getPortfolioTool, proposeEntryTool, proposeExitTool, ...],
   });
   ```

3. Create a `Runner` that manages the strategist's session:
   - Session state includes: portfolio, goals, phase, recent events
   - Runs on the existing 5-min cycle timer
   - ADK handles the tool call loop internally (no more broken `toolCalls` parsing)

4. Keep `memory.ts` and `guardrails.ts` — wrap guardrails as `beforeToolCallback`:
   ```typescript
   beforeToolCallback: ({ tool, args, context }) => {
     if (tool.name === 'propose_entry') {
       const check = validateEntryGuardrails(args);
       if (!check.ok) return { rejected: true, reason: check.reason };
     }
     return undefined; // proceed
   }
   ```

5. Bridge: StrategistAgent events → EventBus → Redis → Dashboard

**Estimated effort**: 3–4 days
**Risk**: Medium — replacing the core decision loop
**Validates**: Tool calling works, orchestrator can actually trade
**Test**: Run in scripted mode alongside, compare decisions

---

### Phase 2: Monitoring Layer (LoopAgent)

**Convert always-on monitors to ADK LoopAgent**

These agents run continuously — they're natural `LoopAgent` candidates:

1. Create `MonitoringOrchestrator` as a `LoopAgent`:
   - Sub-agents: PriceWatcher, TrailingStop, Watchlist, ThesisChecker, News, CircuitBreaker, BadDay
   - Each sub-agent runs one iteration per loop cycle
   - `maxIterations`: unlimited (runs until market close)

2. PriceWatcher, TrailingStop, CircuitBreaker → `extends BaseAgent` (ADK's custom agent):
   - These are math-only, no LLM — custom `runAsyncImpl()` that yields events
   - Keep existing logic, just wrap in ADK's generator pattern

3. ThesisChecker, NewsAnalyst → `LlmAgent`:
   - LLM-powered, benefit from native tool calling
   - ThesisChecker gets tools: `get_trade_thesis`, `get_recent_news`, `check_price_action`

4. Phase-dependent polling frequency:
   - `beforeAgentCallback` checks current phase, adjusts sleep/skip behavior
   - VOLATILE: every 5s | NORMAL: every 15s | CLOSED: skip

**Estimated effort**: 3–4 days
**Risk**: Low — monitoring logic is independent from orchestrator
**Validates**: LoopAgent pattern, custom BaseAgent for deterministic agents

---

### Phase 3: Research Pipeline (ParallelAgent)

**Implement the ResearchBatchAgent as a ParallelAgent**

This is where ADK shines — the plan explicitly wanted parallel research:

1. Create `ResearchBatchAgent` as a `ParallelAgent`:
   ```typescript
   const researchBatch = new ParallelAgent({
     name: 'research-batch',
     subAgents: [
       fundamentalAnalyst,  // LlmAgent
       technicalAnalyst,    // LlmAgent
       sentimentAnalyst,    // LlmAgent (merged news + social)
       earningsTracker,     // LlmAgent
     ],
   });
   ```

2. Each sub-agent is an `LlmAgent` with:
   - `model: 'finai/research_analysis'` (or appropriate task type)
   - Tools for DB reads (get_symbol_info, get_price_bars, get_news)
   - `instruction`: existing research prompts

3. Wrap ResearchBatch in a trigger mechanism:
   - Called by StrategistAgent via `AgentTool` (agent-as-tool)
   - Also triggered by events: SCAN_ALERT, ENTRY_TRIGGER

4. Results aggregated in session state, available to SignalPipeline

**Estimated effort**: 2–3 days
**Risk**: Low — research agents are self-contained
**Validates**: ParallelAgent, AgentTool delegation

---

### Phase 4: Signal → Risk → Execution Pipeline (SequentialAgent)

**Wire the trading pipeline as SequentialAgent chains**

1. `SignalPipeline` = `SequentialAgent([SignalAggregator, MultiTimeframe, CorrelationGuard])`
2. `RiskPipeline` = `SequentialAgent([PortfolioRisk, PositionSizer])`
3. `ExecutionPipeline` = `SequentialAgent([ExecutionAgent, OrderRouter, SlippageMonitor])`

Each pipeline passes results through session state:
- SignalPipeline writes `temp:signal` → RiskPipeline reads it, writes `temp:sized_position` → ExecutionPipeline reads it

4. Guard between pipelines via `beforeAgentCallback`:
   - Between Signal → Risk: check signal confidence ≥ threshold
   - Between Risk → Execution: check all guardrails pass

**Estimated effort**: 2–3 days
**Risk**: Medium — this is the core trading logic
**Validates**: SequentialAgent, state passing between pipeline stages

---

### Phase 5: Planning + Learning + Market Context

**Convert remaining agent groups**

1. `PlanningPipeline` = `SequentialAgent([OvernightIntel, MorningBriefing, GoalProposer, RiskBudgetManager])`
   - Runs at PRE_MARKET_PREP phase
   - OvernightIntelligenceAgent: **new agent** (currently missing)

2. `MarketContextLoop` = `LoopAgent([MacroAnalyst, SectorRotation, FxMonitor])`
   - Runs every 60s during market hours

3. `LearningPipeline` = `SequentialAgent([TradeEvaluator, PatternLearner, LessonSynthesizer])`
   - Triggered on POSITION_CLOSED event

**Estimated effort**: 2–3 days
**Risk**: Low — these are mostly independent from the core trading path

---

### Phase 6: New Runner + Session Management

**Replace `runner.ts` with ADK Runner**

1. Create new `packages/agents/src/adk/runner.ts`:
   ```typescript
   import { Runner } from '@google/adk';

   const runner = new Runner({
     appName: 'finai',
     agent: rootAgent,  // the top-level agent containing all hierarchies
     sessionService,    // Redis-backed or Prisma-backed
   });
   ```

2. Root agent composes all pipelines:
   ```typescript
   const rootAgent = new ParallelAgent({
     name: 'finai-root',
     subAgents: [
       strategistAgent,          // LlmAgent with tools
       monitoringOrchestrator,   // LoopAgent
       planningPipeline,         // SequentialAgent
       marketContextLoop,        // LoopAgent
       // LearningPipeline triggered by events, not always-on
     ],
   });
   ```

3. Session service stores state in Redis (fast) with Prisma backup (persistent)

4. Event bridge: ADK Runner events → EventBus → Redis → Dashboard subscriptions

5. Remove old `runner.ts`, old `BaseAgent`, old `EventBus` (or keep EventBus as Redis bridge only)

**Estimated effort**: 2–3 days
**Risk**: High — this is the final cutover
**Test**: Run old and new in parallel, compare behavior

---

## Total Effort Estimate

| Phase | Scope | Days | Risk |
|-------|-------|------|------|
| 0 | Foundation (FinAILlm + session + bridge) | 2–3 | Low |
| 1 | Orchestrator (fix broken tool calling) | 3–4 | Medium |
| 2 | Monitoring (LoopAgent) | 3–4 | Low |
| 3 | Research (ParallelAgent) | 2–3 | Low |
| 4 | Signal → Risk → Execution (SequentialAgent) | 2–3 | Medium |
| 5 | Planning + Learning + Context | 2–3 | Low |
| 6 | New Runner + cutover | 2–3 | High |
| **Total** | | **16–23 days** | |

---

## Key Decisions to Make Before Starting

1. **EventBus fate**: Keep as Redis bridge alongside ADK events, or fully replace with ADK event system?
   - **Recommendation**: Keep EventBus as the Redis→Dashboard bridge. ADK events feed into it via the event bridge. This avoids touching the API/Dashboard layer.

2. **Session storage**: InMemory (fast, lost on restart) or Prisma-backed (persistent)?
   - **Recommendation**: Redis for session state (fast reads), with periodic Prisma snapshots. ADK supports custom `BaseSessionService`.

3. **Migration strategy**: Big-bang or incremental?
   - **Recommendation**: Incremental. Phase 0 + 1 first (fix orchestrator). Then convert other layers one at a time. Old agents and new agents can coexist — ADK custom BaseAgent can wrap existing agents.

4. **Agent naming**: Keep current 28 agent names or rename to match plan's 31?
   - **Recommendation**: Keep current names where they map clearly. Add the 3 missing agents (Scanner, OvernightIntel, SessionReview) as new ADK agents.

5. **Existing agent prompts**: Rewrite for ADK or keep as-is?
   - **Recommendation**: Keep existing prompts — they work. Move them to `instruction` field. Adjust only where tools change the interaction pattern.

---

## What We Get After Migration

| Before | After |
|--------|-------|
| Broken orchestrator tool calling | Working ReAct loop with 12+ tools |
| Flat agent list (28 peers) | Structured hierarchy: SequentialAgent → ParallelAgent → LlmAgent |
| No agent composition | ResearchBatch runs 4 agents in parallel automatically |
| Custom logging only | 6 observability callbacks + plugin system |
| No session/state | Scoped state: session, user, app, temp |
| No event replay | ADK event stream is replay-friendly |
| Custom BaseAgent (159 lines) | ADK framework with built-in patterns |
| Manual tool-call parsing (broken) | Native FunctionTool with Zod validation |

---

## Risk Mitigation

- **Phase 0 is purely additive** — install ADK, create adapter, nothing breaks
- **Phases 1–5 can run in parallel with old agents** — new ADK agents coexist with old ones
- **Phase 6 (cutover) is the only destructive step** — can be deferred until everything is validated
- **Rollback**: Old code stays in git. If ADK has issues, revert to old runner.
- **ADK devtools** (`npx adk web`): Built-in dev UI for testing agents in isolation before production integration
