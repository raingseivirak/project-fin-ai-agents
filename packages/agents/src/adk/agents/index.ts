// ─────────────────────────────────────────────────────────────────────────────
// ADK Agent Hierarchy — exports all agents and composite pipelines
// ─────────────────────────────────────────────────────────────────────────────

import { SequentialAgent, ParallelAgent, LoopAgent, LlmAgent } from '@google/adk';
import type { BaseAgent as AdkBaseAgent } from '@google/adk';
import {
  beforeAgentCallback,
  afterAgentCallback,
  beforeModelCallback,
  afterModelCallback,
  beforeToolCallback,
  afterToolCallback,
} from '../callbacks.js';

/** Recursively wire model/tool callbacks to all LlmAgent instances in the tree */
function wireCallbacks(agent: AdkBaseAgent): void {
  if (agent instanceof LlmAgent) {
    agent.beforeModelCallback = beforeModelCallback;
    agent.afterModelCallback = afterModelCallback;
    agent.beforeToolCallback = beforeToolCallback;
    agent.afterToolCallback = afterToolCallback;
  }
  for (const sub of agent.subAgents ?? []) {
    wireCallbacks(sub);
  }
}

// ── Planning ────────────────────────────────────────────────────────────────
export { overnightIntelligenceAgent } from './planning/overnight-intelligence.js';
export { morningBriefingAgent } from './planning/morning-briefing.js';
export { goalProposerAgent } from './planning/goal-proposer.js';
export { riskBudgetManagerAgent } from './planning/risk-budget-manager.js';

// ── Market Context ──────────────────────────────────────────────────────────
export { macroAnalystAgent } from './market-context/macro-analyst.js';
export { sectorRotationAgent } from './market-context/sector-rotation.js';
export { fxMonitorAgent } from './market-context/fx-monitor.js';
export { scannerAgent } from './market-context/scanner.js';

// ── Research ────────────────────────────────────────────────────────────────
export { fundamentalAnalystAgent } from './research/fundamental-analyst.js';
export { newsAnalystAgent } from './research/news-analyst.js';
export { socialIntelligenceAgent } from './research/social-intelligence.js';
export { earningsTrackerAgent } from './research/earnings-tracker.js';

// ── Signal ──────────────────────────────────────────────────────────────────
export { technicalAnalystAgent } from './signal/technical-analyst.js';
export { multiTimeframeAgent } from './signal/multi-timeframe.js';
export { signalAggregatorAgent } from './signal/signal-aggregator.js';

// ── Risk ────────────────────────────────────────────────────────────────────
export { positionSizerAgent } from './risk/position-sizer.js';
export { portfolioRiskAgent } from './risk/portfolio-risk.js';
export { correlationGuardAgent } from './risk/correlation-guard.js';

// ── Execution ───────────────────────────────────────────────────────────────
export { executionAgent } from './execution/execution-agent.js';
export { orderRouterAgent } from './execution/order-router.js';
export { slippageMonitorAgent } from './execution/slippage-monitor.js';

// ── Monitoring ──────────────────────────────────────────────────────────────
export { priceWatcherAgent } from './monitoring/price-watcher.js';
export { watchlistMonitorAgent } from './monitoring/watchlist-monitor.js';
export { trailingStopAgent } from './monitoring/trailing-stop.js';
export { thesisValidatorAgent } from './monitoring/thesis-validator.js';
export { badDayProtocolAgent } from './monitoring/bad-day-protocol.js';
export { circuitBreakerAgent } from './monitoring/circuit-breaker.js';
export { shortInterestMonitorAgent } from './monitoring/short-interest-monitor.js';

// ── Learning ────────────────────────────────────────────────────────────────
export { tradeEvaluatorAgent } from './learning/trade-evaluator.js';
export { patternLearnerAgent } from './learning/pattern-learner.js';
export { lessonSynthesizerAgent } from './learning/lesson-synthesizer.js';
export { sessionReviewAgent } from './learning/session-review.js';

// ── Import all for pipeline construction ────────────────────────────────────
import { overnightIntelligenceAgent } from './planning/overnight-intelligence.js';
import { morningBriefingAgent } from './planning/morning-briefing.js';
import { goalProposerAgent } from './planning/goal-proposer.js';
import { riskBudgetManagerAgent } from './planning/risk-budget-manager.js';
import { macroAnalystAgent } from './market-context/macro-analyst.js';
import { sectorRotationAgent } from './market-context/sector-rotation.js';
import { fxMonitorAgent } from './market-context/fx-monitor.js';
import { scannerAgent } from './market-context/scanner.js';
import { fundamentalAnalystAgent } from './research/fundamental-analyst.js';
import { newsAnalystAgent } from './research/news-analyst.js';
import { socialIntelligenceAgent } from './research/social-intelligence.js';
import { earningsTrackerAgent } from './research/earnings-tracker.js';
import { technicalAnalystAgent } from './signal/technical-analyst.js';
import { multiTimeframeAgent } from './signal/multi-timeframe.js';
import { signalAggregatorAgent } from './signal/signal-aggregator.js';
import { positionSizerAgent } from './risk/position-sizer.js';
import { portfolioRiskAgent } from './risk/portfolio-risk.js';
import { correlationGuardAgent } from './risk/correlation-guard.js';
import { executionAgent } from './execution/execution-agent.js';
import { orderRouterAgent } from './execution/order-router.js';
import { slippageMonitorAgent } from './execution/slippage-monitor.js';
import { priceWatcherAgent } from './monitoring/price-watcher.js';
import { watchlistMonitorAgent } from './monitoring/watchlist-monitor.js';
import { trailingStopAgent } from './monitoring/trailing-stop.js';
import { thesisValidatorAgent } from './monitoring/thesis-validator.js';
import { badDayProtocolAgent } from './monitoring/bad-day-protocol.js';
import { circuitBreakerAgent } from './monitoring/circuit-breaker.js';
import { shortInterestMonitorAgent } from './monitoring/short-interest-monitor.js';
import { tradeEvaluatorAgent } from './learning/trade-evaluator.js';
import { patternLearnerAgent } from './learning/pattern-learner.js';
import { lessonSynthesizerAgent } from './learning/lesson-synthesizer.js';
import { sessionReviewAgent } from './learning/session-review.js';

// ── Composite Pipelines ─────────────────────────────────────────────────────

/** Planning: overnight intelligence → morning briefing → goal proposal → risk budget */
export const planningPipeline = new SequentialAgent({
  name: 'planning_pipeline',
  description: 'Sequential planning: overnight intelligence, briefing, goals, risk budget',
  subAgents: [overnightIntelligenceAgent, morningBriefingAgent, goalProposerAgent, riskBudgetManagerAgent],
});

/** Market Context: macro + sector + fx in parallel */
export const marketContextBatch = new ParallelAgent({
  name: 'market_context_batch',
  description: 'Parallel market context: macro, sector rotation, FX',
  subAgents: [macroAnalystAgent, sectorRotationAgent, fxMonitorAgent],
});

/** Research: fundamental + news + social + earnings in parallel */
export const researchBatch = new ParallelAgent({
  name: 'research_batch',
  description: 'Parallel research: fundamentals, news, social, earnings',
  subAgents: [
    fundamentalAnalystAgent,
    newsAnalystAgent,
    socialIntelligenceAgent,
    earningsTrackerAgent,
  ],
});

/** Signal: technical → multi-timeframe → aggregator */
export const signalPipeline = new SequentialAgent({
  name: 'signal_pipeline',
  description: 'Sequential signal: technical analysis → MTF confirmation → aggregation',
  subAgents: [technicalAnalystAgent, multiTimeframeAgent, signalAggregatorAgent],
});

/** Risk: position sizer → portfolio risk → correlation guard */
export const riskPipeline = new SequentialAgent({
  name: 'risk_pipeline',
  description: 'Sequential risk: position sizing → portfolio risk → correlation check',
  subAgents: [positionSizerAgent, portfolioRiskAgent, correlationGuardAgent],
});

/** Execution: execution → order routing → slippage monitoring */
export const executionPipeline = new SequentialAgent({
  name: 'execution_pipeline',
  description: 'Sequential execution: orders → routing → slippage monitoring',
  subAgents: [executionAgent, orderRouterAgent, slippageMonitorAgent],
});

/** Monitoring: all monitors in a loop (runs continuously) */
export const monitoringLoop = new LoopAgent({
  name: 'monitoring_loop',
  description: 'Continuous monitoring loop: prices, watchlist, stops, thesis, BDP, circuit breaker, scanner',
  subAgents: [
    priceWatcherAgent,
    watchlistMonitorAgent,
    trailingStopAgent,
    thesisValidatorAgent,
    badDayProtocolAgent,
    circuitBreakerAgent,
    scannerAgent,
    shortInterestMonitorAgent,
  ],
  maxIterations: 1, // Single pass per cycle; runner controls the loop timing
});

/** Learning: evaluate → learn → synthesize → session review */
export const learningPipeline = new SequentialAgent({
  name: 'learning_pipeline',
  description: 'Sequential learning: trade evaluation → pattern learning → lesson synthesis → session review',
  subAgents: [tradeEvaluatorAgent, patternLearnerAgent, lessonSynthesizerAgent, sessionReviewAgent],
});

// ── Root Agent ──────────────────────────────────────────────────────────────

/** The root agent runs all pipelines in parallel.
 *  Callbacks on root propagate to ALL sub-agents — this gives us full observability:
 *  - beforeAgent/afterAgent: log agent start/end to DB
 *  - beforeModel/afterModel: save full LLM request/response to event_log + llm_call_log
 *  - beforeTool/afterTool: save tool calls + results to event_log
 */
export const rootAgent = new ParallelAgent({
  name: 'finai_root',
  description: 'FinAI root agent — runs all trading pipelines in parallel',
  subAgents: [
    planningPipeline,
    marketContextBatch,
    researchBatch,
    signalPipeline,
    riskPipeline,
    executionPipeline,
    monitoringLoop,
    learningPipeline,
  ],
  beforeAgentCallback,
  afterAgentCallback,
});

// Wire model/tool callbacks to all LlmAgent instances in the tree
wireCallbacks(rootAgent);
