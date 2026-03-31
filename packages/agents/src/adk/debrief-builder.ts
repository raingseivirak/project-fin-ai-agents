// ─────────────────────────────────────────────────────────────────────────────
// Cycle Debrief Builder — auto-generates a structured trading team debrief
// after each agent cycle completes.
//
// Collects LLM responses, tool results, agent logs, gameplans, watchlist,
// goals, and aggregate stats from the time window of a single cycle.
// ─────────────────────────────────────────────────────────────────────────────

import { db } from '@finai/database';

interface CycleParams {
  cycleNumber: number;
  cycleId:     string;
  marketPhase: string;
  startedAt:   Date;
  completedAt: Date;
  durationMs:  number;
}

interface AgentSection {
  agentName:   string;
  status:      'ran' | 'skipped' | 'error' | 'no_output';
  summary:     string | null;
  toolResults: Array<{ tool: string; result: string }>;
  meta?:       Record<string, unknown>;
}

// Emitters that map to each debrief section
const SECTION_EMITTERS = {
  overnightIntel: ['overnight_intelligence', 'morning_briefing'],
  macroView:      ['macro_analyst', 'fx_monitor'],
  sectorView:     ['sector_rotation'],
  technicalView:  ['technical_analyst', 'multi_timeframe', 'signal_aggregator'],
  researchView:   ['fundamental_analyst', 'news_analyst', 'social_intelligence', 'earnings_tracker'],
  goalProposals:  ['goal_proposer', 'risk_budget_manager'],
  riskView:       ['position_sizer', 'portfolio_risk', 'correlation_guard'],
  executionView:  ['execution', 'order_router', 'slippage_monitor'],
  monitoringView: ['price_watcher', 'watchlist_monitor', 'trailing_stop', 'thesis_validator',
                   'bad_day_protocol', 'circuit_breaker', 'symbol-scanner', 'short_interest_monitor'],
  learningView:   ['trade_evaluator', 'pattern_learner', 'lesson_synthesizer'],
} as const;

function extractResponseText(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  const text = p['responseText'] as string | undefined;
  if (text && text.length > 0) return text;
  return null;
}

function extractToolCalls(payload: unknown): Array<{ name: string; args: string }> {
  if (!payload || typeof payload !== 'object') return [];
  const p = payload as Record<string, unknown>;
  const calls = p['toolCalls'] as Array<{ name: string; args: unknown }> | undefined;
  if (!Array.isArray(calls)) return [];
  return calls.map(c => ({
    name: c.name,
    args: JSON.stringify(c.args).slice(0, 200),
  }));
}

function buildAgentSection(
  emitterName: string,
  llmResponses: Array<{ payload: unknown; createdAt: Date }>,
  toolResults: Array<{ payload: unknown; createdAt: Date }>,
  agentLogs: Array<{ message: string; level: string }>,
): AgentSection {
  const hasResponse = llmResponses.length > 0;
  const hasError = agentLogs.some(l => l.level === 'ERROR');

  // Extract the most meaningful LLM output (last response with text)
  let summary: string | null = null;
  for (const resp of llmResponses) {
    const text = extractResponseText(resp.payload);
    if (text) summary = text;
  }

  // Collect tool results
  const tools: Array<{ tool: string; result: string }> = [];
  for (const tr of toolResults) {
    const p = tr.payload as Record<string, unknown> | null;
    if (p) {
      tools.push({
        tool:   (p['tool'] as string) ?? 'unknown',
        result: JSON.stringify(p['result'] ?? '').slice(0, 500),
      });
    }
  }

  // Determine status
  let status: AgentSection['status'] = 'no_output';
  if (hasError) status = 'error';
  else if (summary || tools.length > 0) status = 'ran';
  else if (hasResponse) status = 'ran';

  return {
    agentName: emitterName,
    status,
    summary: summary ? summary.slice(0, 2000) : null,
    toolResults: tools.slice(0, 10),
  };
}

export async function buildCycleDebrief(params: CycleParams): Promise<void> {
  const { cycleNumber, cycleId, marketPhase, startedAt, completedAt, durationMs } = params;

  // Query all data linked to this cycle via cycleId (precise, not time-window)
  const [eventLogs, agentLogs, llmCallLogs, gameplan, watchlist, goals, lessons] =
    await Promise.all([
      db.eventLog.findMany({
        where: { cycleId },
        orderBy: { createdAt: 'asc' },
      }),
      db.agentLog.findMany({
        where: { cycleId },
        orderBy: { createdAt: 'asc' },
      }),
      db.llmCallLog.findMany({
        where: { cycleId },
      }),
      db.dailyGameplan.findUnique({
        where: { date: new Date().toISOString().slice(0, 10) },
      }),
      db.watchlistEntry.findMany({
        where: { active: true },
        orderBy: { addedAt: 'desc' },
        take: 20,
      }),
      db.tradingGoal.findMany({
        where: { status: { in: ['PROPOSED', 'APPROVED', 'ACTIVE'] } },
      }),
      db.learnedLesson.findMany({
        where: { updatedAt: { gte: startedAt } },
      }),
    ]);

  // Index events by type + emitter for fast lookup
  const llmResponses = eventLogs.filter(e => e.type === 'LLM_RESPONSE');
  const toolResultEvents = eventLogs.filter(e => e.type === 'TOOL_RESULT');
  const agentLogsByName = new Map<string, typeof agentLogs>();
  for (const log of agentLogs) {
    const arr = agentLogsByName.get(log.agentName) ?? [];
    arr.push(log);
    agentLogsByName.set(log.agentName, arr);
  }

  function getEventsForEmitters(emitters: readonly string[], type: string) {
    return eventLogs.filter(e => e.type === type && emitters.includes(e.emitter));
  }

  // Build each section
  function buildSection(emitters: readonly string[]): AgentSection[] {
    return emitters.map(em => buildAgentSection(
      em,
      getEventsForEmitters([em], 'LLM_RESPONSE'),
      getEventsForEmitters([em], 'TOOL_RESULT'),
      agentLogsByName.get(em) ?? [],
    ));
  }

  // Gameplan section
  const gameplanSection = gameplan ? {
    date:             gameplan.date,
    marketBias:       gameplan.marketBias,
    riskTolerance:    gameplan.riskTolerance,
    maxNewPositions:  gameplan.maxNewPositions,
    sectorFocus:      gameplan.sectorFocus,
    avoidSectors:     gameplan.avoidSectors,
    keyLevels:        gameplan.keyLevels,
    notes:            gameplan.notes,
  } : null;

  // Scanner results — summarize the watchlist
  const scannerSection = {
    agents: buildSection(SECTION_EMITTERS.monitoringView),
    watchlist: watchlist.map(w => ({
      symbol:       w.symbol,
      exchange:     w.exchange,
      thesis:       w.thesis?.slice(0, 200),
      entryTrigger: w.entryTrigger,
      entryPrice:   w.entryPrice ? Number(w.entryPrice) : null,
      stopPrice:    w.stopPrice ? Number(w.stopPrice) : null,
      targetPrice:  w.targetPrice ? Number(w.targetPrice) : null,
      priority:     w.priority,
    })),
  };

  // Goal proposals
  const goalSection = {
    agents: buildSection(SECTION_EMITTERS.goalProposals),
    activeGoals: goals.map(g => ({
      id:          g.id,
      description: g.description?.slice(0, 300),
      thesis:      g.thesis?.slice(0, 300),
      status:      g.status,
      symbols:     g.targetSymbols,
    })),
  };

  // Learning section
  const learningSection = {
    agents: buildSection(SECTION_EMITTERS.learningView),
    lessonsThisCycle: lessons.map(l => ({
      category:   l.category,
      lesson:     l.lesson.slice(0, 300),
      confidence: Number(l.confidence),
    })),
  };

  // Aggregate stats
  const uniqueAgents = new Set(agentLogs.filter(l => l.message === 'Agent starting').map(l => l.agentName));
  const errorCount = agentLogs.filter(l => l.level === 'ERROR').length;
  const totalTokens = llmCallLogs.reduce((s, l) => s + l.inputTokens + l.outputTokens, 0);
  const toolCallCount = eventLogs.filter(e => e.type === 'TOOL_CALL').length;

  // Prisma's Json type requires plain JSON-serializable objects
  const toJson = (v: unknown) => JSON.parse(JSON.stringify(v));

  await db.cycleDebrief.create({
    data: {
      cycleId,
      cycleNumber,
      marketPhase,
      startedAt,
      completedAt,
      durationMs,
      gameplan:       gameplanSection ? toJson(gameplanSection) : undefined,
      overnightIntel: toJson(buildSection(SECTION_EMITTERS.overnightIntel)),
      macroView:      toJson(buildSection(SECTION_EMITTERS.macroView)),
      sectorView:     toJson(buildSection(SECTION_EMITTERS.sectorView)),
      technicalView:  toJson(buildSection(SECTION_EMITTERS.technicalView)),
      researchView:   toJson(buildSection(SECTION_EMITTERS.researchView)),
      goalProposals:  toJson(goalSection),
      riskView:       toJson(buildSection(SECTION_EMITTERS.riskView)),
      executionView:  toJson(buildSection(SECTION_EMITTERS.executionView)),
      monitoringView: toJson(scannerSection),
      learningView:   toJson(learningSection),
      llmCallCount:   llmCallLogs.length,
      toolCallCount,
      totalTokens,
      agentsActive:   uniqueAgents.size,
      errorsCount:    errorCount,
    },
  });

  console.log(
    `[debrief] Cycle #${cycleNumber} debrief stored — ` +
    `${uniqueAgents.size} agents, ${llmCallLogs.length} LLM calls, ${toolCallCount} tool calls, ${totalTokens} tokens`,
  );
}
