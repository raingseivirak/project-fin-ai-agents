'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { gql } from '@/lib/graphql';
import { AGENTS_QUERY, AGENT_LOGS_QUERY, EVENT_LOG_QUERY } from '@/lib/queries';
import { useState, useMemo, useEffect, useRef } from 'react';
import { clsx } from 'clsx';
import { formatDistanceToNow } from 'date-fns';
import {
  Brain,
  Wrench,
  Check,
  AlertTriangle,
  TrendingUp,
  DollarSign,
  Newspaper,
  Activity,
  CircleDot,
  Zap,
  Clock,
  ChevronDown,
  ChevronRight,
  Layers,
  Play,
  Square,
  RotateCw,
  Map,
} from 'lucide-react';

// ── Types ─────────────────────────────────────────────────────────────────────

interface Agent {
  id: string;
  name: string;
  status: 'IDLE' | 'RUNNING' | 'ERROR' | 'WAITING';
  lastRunAt?: string;
}

interface LogEntry {
  id: string;
  agentName: string;
  level: string;
  message: string;
  goalId?: string;
  createdAt: string;
}

interface EventLogEntry {
  id: string;
  type: string;
  emitter: string;
  payload: Record<string, unknown> | null;
  goalId?: string;
  correlationId?: string;
  createdAt: string;
}


// ── Agent Colors — all 31 agents ──────────────────────────────────────────────

const AGENT_COLORS: Record<string, string> = {
  'morning-briefing':       'text-cyan-400',
  'morning_briefing':       'text-cyan-400',
  'overnight-intelligence': 'text-teal-400',
  'overnight_intelligence': 'text-teal-400',
  'goal-proposer':          'text-blue-400',
  'goal_proposer':          'text-blue-400',
  'risk-budget-manager':    'text-amber-400',
  'risk_budget_manager':    'text-amber-400',
  'macro-analyst':          'text-fuchsia-400',
  'macro_analyst':          'text-fuchsia-400',
  'sector-rotation':        'text-pink-400',
  'sector_rotation':        'text-pink-400',
  'fx-monitor':             'text-cyan-300',
  'fx_monitor':             'text-cyan-300',
  'scanner':                'text-sky-300',
  'fundamental-analyst':    'text-green-300',
  'fundamental_analyst':    'text-green-300',
  'news-analyst':           'text-lime-400',
  'news_analyst':           'text-lime-400',
  'social-intelligence':    'text-blue-300',
  'social_intelligence':    'text-blue-300',
  'earnings-tracker':       'text-yellow-300',
  'earnings_tracker':       'text-yellow-300',
  'technical-analyst':      'text-rose-400',
  'technical_analyst':      'text-rose-400',
  'multi-timeframe':        'text-red-300',
  'multi_timeframe':        'text-red-300',
  'signal-aggregator':      'text-indigo-400',
  'signal_aggregator':      'text-indigo-400',
  'position-sizer':         'text-amber-300',
  'position_sizer':         'text-amber-300',
  'portfolio-risk':         'text-red-400',
  'portfolio_risk':         'text-red-400',
  'correlation-guard':      'text-purple-300',
  'correlation_guard':      'text-purple-300',
  'execution':              'text-green-400',
  'order-router':           'text-emerald-400',
  'order_router':           'text-emerald-400',
  'slippage-monitor':       'text-yellow-400',
  'slippage_monitor':       'text-yellow-400',
  'price-watcher':          'text-sky-400',
  'price_watcher':          'text-sky-400',
  'watchlist-monitor':      'text-blue-400',
  'watchlist_monitor':      'text-blue-400',
  'trailing-stop':          'text-orange-400',
  'trailing_stop':          'text-orange-400',
  'thesis-validator':       'text-violet-400',
  'thesis_validator':       'text-violet-400',
  'bad-day-protocol':       'text-red-400',
  'bad_day_protocol':       'text-red-400',
  'circuit-breaker':        'text-red-300',
  'circuit_breaker':        'text-red-300',
  'short-interest-monitor': 'text-orange-300',
  'short_interest_monitor': 'text-orange-300',
  'trade-evaluator':        'text-purple-400',
  'trade_evaluator':        'text-purple-400',
  'pattern-learner':        'text-indigo-300',
  'pattern_learner':        'text-indigo-300',
  'lesson-synthesizer':     'text-emerald-300',
  'lesson_synthesizer':     'text-emerald-300',
  'session-review':         'text-teal-300',
  'session_review':         'text-teal-300',
  'finai_root':             'text-white',
  'system':                 'text-slate-300',
  'user':                   'text-yellow-300',
};

const PIPELINE_BG: Record<string, string> = {
  'Planning':        'border-cyan-500/30',
  'Market Context':  'border-fuchsia-500/30',
  'Research':        'border-green-500/30',
  'Signal':          'border-rose-500/30',
  'Risk':            'border-amber-500/30',
  'Execution':       'border-emerald-500/30',
  'Monitoring':      'border-sky-500/30',
  'Learning':        'border-purple-500/30',
};

const PIPELINE_ICON_COLOR: Record<string, string> = {
  'Planning':        'text-cyan-400',
  'Market Context':  'text-fuchsia-400',
  'Research':        'text-green-400',
  'Signal':          'text-rose-400',
  'Risk':            'text-amber-400',
  'Execution':       'text-emerald-400',
  'Monitoring':      'text-sky-400',
  'Learning':        'text-purple-400',
};

// ── Agent hierarchy definition ────────────────────────────────────────────────

interface AgentDef {
  name: string;
  type: 'LlmAgent' | 'BaseAgent' | 'SequentialAgent' | 'ParallelAgent' | 'LoopAgent';
  taskType: string;
}

interface PipelineDef {
  name: string;
  pipelineName: string;
  pipelineType: 'SequentialAgent' | 'ParallelAgent' | 'LoopAgent';
  description: string;
  agents: AgentDef[];
}

const AGENT_HIERARCHY: PipelineDef[] = [
  {
    name: 'Planning',
    pipelineName: 'planning_pipeline',
    pipelineType: 'SequentialAgent',
    description: 'Overnight intelligence, briefing, goals, risk budget',
    agents: [
      { name: 'overnight_intelligence', type: 'LlmAgent', taskType: 'planning' },
      { name: 'morning_briefing',       type: 'LlmAgent', taskType: 'planning' },
      { name: 'goal_proposer',          type: 'LlmAgent', taskType: 'planning' },
      { name: 'risk_budget_manager',    type: 'LlmAgent', taskType: 'risk' },
    ],
  },
  {
    name: 'Market Context',
    pipelineName: 'market_context_batch',
    pipelineType: 'ParallelAgent',
    description: 'Macro, sector rotation, FX analysis in parallel',
    agents: [
      { name: 'macro_analyst',    type: 'LlmAgent', taskType: 'analysis' },
      { name: 'sector_rotation',  type: 'LlmAgent', taskType: 'analysis' },
      { name: 'fx_monitor',       type: 'LlmAgent', taskType: 'analysis' },
    ],
  },
  {
    name: 'Research',
    pipelineName: 'research_batch',
    pipelineType: 'ParallelAgent',
    description: 'Fundamentals, news, social, earnings in parallel',
    agents: [
      { name: 'fundamental_analyst',   type: 'LlmAgent', taskType: 'research' },
      { name: 'news_analyst',          type: 'LlmAgent', taskType: 'research' },
      { name: 'social_intelligence',   type: 'LlmAgent', taskType: 'research' },
      { name: 'earnings_tracker',      type: 'LlmAgent', taskType: 'research' },
    ],
  },
  {
    name: 'Signal',
    pipelineName: 'signal_pipeline',
    pipelineType: 'SequentialAgent',
    description: 'Technical analysis, MTF confirmation, aggregation',
    agents: [
      { name: 'technical_analyst',  type: 'LlmAgent', taskType: 'signal' },
      { name: 'multi_timeframe',    type: 'LlmAgent', taskType: 'signal' },
      { name: 'signal_aggregator',  type: 'LlmAgent', taskType: 'signal' },
    ],
  },
  {
    name: 'Risk',
    pipelineName: 'risk_pipeline',
    pipelineType: 'SequentialAgent',
    description: 'Position sizing, portfolio risk, correlation check',
    agents: [
      { name: 'position_sizer',    type: 'LlmAgent', taskType: 'risk' },
      { name: 'portfolio_risk',    type: 'LlmAgent', taskType: 'risk' },
      { name: 'correlation_guard',  type: 'LlmAgent', taskType: 'risk' },
    ],
  },
  {
    name: 'Execution',
    pipelineName: 'execution_pipeline',
    pipelineType: 'SequentialAgent',
    description: 'Order execution, routing, slippage monitoring',
    agents: [
      { name: 'execution',         type: 'LlmAgent', taskType: 'execution' },
      { name: 'order_router',      type: 'LlmAgent', taskType: 'execution' },
      { name: 'slippage_monitor',  type: 'LlmAgent', taskType: 'monitoring' },
    ],
  },
  {
    name: 'Monitoring',
    pipelineName: 'monitoring_loop',
    pipelineType: 'LoopAgent',
    description: 'Prices, watchlist, stops, thesis, BDP, circuit breaker, scanner',
    agents: [
      { name: 'price_watcher',          type: 'LlmAgent', taskType: 'monitoring' },
      { name: 'watchlist_monitor',       type: 'LlmAgent', taskType: 'monitoring' },
      { name: 'trailing_stop',          type: 'LlmAgent', taskType: 'monitoring' },
      { name: 'thesis_validator',        type: 'LlmAgent', taskType: 'monitoring' },
      { name: 'bad_day_protocol',        type: 'LlmAgent', taskType: 'risk' },
      { name: 'circuit_breaker',         type: 'LlmAgent', taskType: 'risk' },
      { name: 'scanner',                type: 'BaseAgent', taskType: 'monitoring' },
      { name: 'short_interest_monitor',  type: 'LlmAgent', taskType: 'monitoring' },
    ],
  },
  {
    name: 'Learning',
    pipelineName: 'learning_pipeline',
    pipelineType: 'SequentialAgent',
    description: 'Trade evaluation, pattern learning, lesson synthesis, session review',
    agents: [
      { name: 'trade_evaluator',     type: 'LlmAgent', taskType: 'learning' },
      { name: 'pattern_learner',     type: 'LlmAgent', taskType: 'learning' },
      { name: 'lesson_synthesizer',  type: 'LlmAgent', taskType: 'learning' },
      { name: 'session_review',      type: 'LlmAgent', taskType: 'learning' },
    ],
  },
];

// ── Level / Event color helpers ───────────────────────────────────────────────

const LEVEL_COLORS: Record<string, string> = {
  DEBUG: 'text-slate-600',
  INFO: 'text-slate-400',
  WARN: 'text-amber-400',
  ERROR: 'text-red-400',
};

function getEventIcon(type: string) {
  switch (type) {
    case 'LLM_REQUEST':
    case 'LLM_RESPONSE':
      return Brain;
    case 'TOOL_CALL':
      return Wrench;
    case 'TOOL_RESULT':
      return Check;
    case 'SIGNAL_GENERATED':
    case 'SIGNAL_CONFIRMED':
      return TrendingUp;
    case 'ORDER_PLACED':
    case 'ORDER_FILLED':
    case 'POSITION_OPENED':
    case 'POSITION_CLOSED':
      return DollarSign;
    case 'OVERNIGHT_BRIEFING_COMPLETE':
    case 'GAMEPLAN_CREATED':
      return Newspaper;
    case 'STOP_HIT':
    case 'TRAILING_STOP_HIT':
    case 'DRAWDOWN_ALERT':
    case 'BAD_DAY_PROTOCOL_TRIGGERED':
    case 'BROKER_UNHEALTHY':
      return AlertTriangle;
    default:
      return CircleDot;
  }
}

function getEventColor(type: string): string {
  switch (type) {
    case 'LLM_REQUEST': return 'text-purple-400';
    case 'LLM_RESPONSE': return 'text-purple-300';
    case 'TOOL_CALL': return 'text-blue-400';
    case 'TOOL_RESULT': return 'text-blue-300';
    case 'SIGNAL_GENERATED':
    case 'SIGNAL_CONFIRMED': return 'text-indigo-400';
    case 'ORDER_PLACED':
    case 'ORDER_FILLED': return 'text-green-400';
    case 'STOP_HIT':
    case 'TRAILING_STOP_HIT':
    case 'BAD_DAY_PROTOCOL_TRIGGERED':
    case 'DRAWDOWN_ALERT':
    case 'BROKER_UNHEALTHY': return 'text-red-400';
    default: return 'text-slate-400';
  }
}

function eventSummary(type: string, payload: Record<string, unknown> | null): string {
  if (!payload) return type.replace(/_/g, ' ').toLowerCase();
  switch (type) {
    case 'LLM_REQUEST': {
      const tools = payload['tools'] as string[] | undefined;
      const msgCount = (payload['messages'] as unknown[])?.length ?? 0;
      return `LLM request -- ${msgCount} messages${tools?.length ? `, ${tools.length} tools` : ''}`;
    }
    case 'LLM_RESPONSE': {
      const model = String(payload['model'] ?? 'unknown');
      const latency = Number(payload['latencyMs'] ?? 0);
      const inTok = Number(payload['inputTokens'] ?? 0);
      const outTok = Number(payload['outputTokens'] ?? 0);
      return `${model} -- ${inTok + outTok} tok, ${latency}ms`;
    }
    case 'TOOL_CALL': {
      const tool = String(payload['tool'] ?? 'unknown');
      const args = payload['args'];
      const argsPreview = args ? JSON.stringify(args).slice(0, 80) : '';
      return `${tool}(${argsPreview}${argsPreview.length >= 80 ? '...' : ''})`;
    }
    case 'TOOL_RESULT': {
      const tool = String(payload['tool'] ?? 'unknown');
      const result = String(payload['result'] ?? '');
      return `${tool} -> ${result.slice(0, 80)}${result.length > 80 ? '...' : ''}`;
    }
    default: {
      const str = JSON.stringify(payload);
      return str.length > 100 ? str.slice(0, 100) + '...' : str;
    }
  }
}

// ── Sub-components ────────────────────────────────────────────────────────────

function StatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    IDLE: 'bg-slate-500/20 text-slate-300 border border-slate-500/30',
    RUNNING: 'bg-blue-500/20 text-blue-400 border border-blue-500/30',
    ERROR: 'bg-red-500/20 text-red-400 border border-red-500/30',
    WAITING: 'bg-yellow-500/20 text-yellow-400 border border-yellow-500/30',
  };
  return (
    <span className={clsx('text-xs font-medium px-2.5 py-1 rounded-full', colors[status] || colors.IDLE)}>
      {status}
    </span>
  );
}

function StatsBar({ events }: { events: EventLogEntry[] }) {
  const stats = useMemo(() => {
    let llmCalls = 0;
    let totalTokens = 0;
    let toolCalls = 0;
    let totalLatency = 0;
    let latencyCount = 0;

    for (const e of events) {
      if (e.type === 'LLM_RESPONSE') {
        llmCalls++;
        const p = e.payload;
        if (p) {
          totalTokens += Number(p['inputTokens'] ?? 0) + Number(p['outputTokens'] ?? 0);
          const lat = Number(p['latencyMs'] ?? 0);
          if (lat > 0) {
            totalLatency += lat;
            latencyCount++;
          }
        }
      }
      if (e.type === 'TOOL_CALL') toolCalls++;
    }

    return {
      llmCalls,
      totalTokens,
      toolCalls,
      avgLatency: latencyCount > 0 ? Math.round(totalLatency / latencyCount) : 0,
    };
  }, [events]);

  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
      <div className="bg-[#0f1929] border border-[#1e2d45] rounded-lg p-3">
        <div className="flex items-center gap-2 mb-1">
          <Brain className="w-4 h-4 text-purple-400" />
          <span className="text-xs text-slate-500">LLM Calls</span>
        </div>
        <p className="text-lg font-bold text-white">{stats.llmCalls}</p>
      </div>
      <div className="bg-[#0f1929] border border-[#1e2d45] rounded-lg p-3">
        <div className="flex items-center gap-2 mb-1">
          <Zap className="w-4 h-4 text-amber-400" />
          <span className="text-xs text-slate-500">Total Tokens</span>
        </div>
        <p className="text-lg font-bold text-white">{stats.totalTokens.toLocaleString()}</p>
      </div>
      <div className="bg-[#0f1929] border border-[#1e2d45] rounded-lg p-3">
        <div className="flex items-center gap-2 mb-1">
          <Wrench className="w-4 h-4 text-blue-400" />
          <span className="text-xs text-slate-500">Tool Calls</span>
        </div>
        <p className="text-lg font-bold text-white">{stats.toolCalls}</p>
      </div>
      <div className="bg-[#0f1929] border border-[#1e2d45] rounded-lg p-3">
        <div className="flex items-center gap-2 mb-1">
          <Clock className="w-4 h-4 text-sky-400" />
          <span className="text-xs text-slate-500">Avg Latency</span>
        </div>
        <p className="text-lg font-bold text-white">{stats.avgLatency}ms</p>
      </div>
    </div>
  );
}

// ── Hierarchy Tab ─────────────────────────────────────────────────────────────

function HierarchyTab() {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {AGENT_HIERARCHY.map(pipeline => (
        <div
          key={pipeline.pipelineName}
          className={clsx(
            'bg-[#0f1929] border rounded-lg overflow-hidden',
            PIPELINE_BG[pipeline.name] ?? 'border-[#1e2d45]',
          )}
        >
          <div className="px-4 py-3 border-b border-[#1e2d45]">
            <div className="flex items-center gap-2">
              <Layers className={clsx('w-4 h-4', PIPELINE_ICON_COLOR[pipeline.name] ?? 'text-slate-400')} />
              <h3 className="text-sm font-semibold text-white">{pipeline.name}</h3>
              <span className="text-xs bg-slate-500/20 text-slate-400 px-2 py-0.5 rounded">
                {pipeline.pipelineType.replace('Agent', '')}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">{pipeline.description}</p>
          </div>
          <div className="divide-y divide-[#1e2d45]/50">
            {pipeline.agents.map((agent, idx) => (
              <div key={agent.name} className="px-4 py-2.5 flex items-center gap-3">
                <span className="text-xs text-slate-600 font-mono w-4">{idx + 1}</span>
                <span className={clsx('text-xs font-medium', AGENT_COLORS[agent.name] ?? 'text-slate-400')}>
                  {agent.name}
                </span>
                <span className="text-xs bg-slate-700/30 text-slate-500 px-1.5 py-0 rounded ml-auto">
                  {agent.type}
                </span>
                <span className="text-xs text-slate-600">{agent.taskType}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Activity Tab ──────────────────────────────────────────────────────────────

type ActivityFeedItem =
  | { kind: 'log';   id: string; time: Date; agent: string; level: string; message: string; goalId?: string }
  | { kind: 'llm';   id: string; time: Date; agent: string; req: EventLogEntry; res: EventLogEntry | null }
  | { kind: 'tool';  id: string; time: Date; agent: string; call: EventLogEntry; result: EventLogEntry | null }
  | { kind: 'event'; id: string; time: Date; agent: string; type: string; payload: Record<string,unknown>|null; goalId?: string };

function buildActivityFeed(
  logs: LogEntry[],
  events: EventLogEntry[],
  filterAgent: string,
  filterLevel: string,
  showDebug: boolean,
): ActivityFeedItem[] {
  const filtered = filterAgent ? events.filter(e => e.emitter === filterAgent) : events;
  const filteredLogs = logs.filter(l => {
    if (filterAgent && l.agentName !== filterAgent) return false;
    if (filterLevel && l.level !== filterLevel) return false;
    if (!showDebug && l.level === 'DEBUG') return false;
    return true;
  });

  const items: ActivityFeedItem[] = [];
  const llmReqs   = filtered.filter(e => e.type === 'LLM_REQUEST');
  const llmRes    = filtered.filter(e => e.type === 'LLM_RESPONSE');
  const toolCalls = filtered.filter(e => e.type === 'TOOL_CALL');
  const toolRes   = filtered.filter(e => e.type === 'TOOL_RESULT');
  const usedRes   = new Set<string>();
  const usedTool  = new Set<string>();

  for (const req of llmReqs) {
    const reqTime = new Date(req.createdAt).getTime();
    const match = llmRes
      .filter(r => !usedRes.has(r.id) && r.emitter === req.emitter)
      .filter(r => new Date(r.createdAt).getTime() >= reqTime)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())[0] ?? null;
    if (match) usedRes.add(match.id);
    items.push({ kind: 'llm', id: `llm-${req.id}`, time: new Date(req.createdAt), agent: req.emitter, req, res: match });
  }
  for (const res of llmRes) {
    if (!usedRes.has(res.id)) {
      items.push({ kind: 'llm', id: `llm-${res.id}`, time: new Date(res.createdAt), agent: res.emitter, req: res, res: null });
    }
  }
  for (const call of toolCalls) {
    const callTime = new Date(call.createdAt).getTime();
    const callTool = String(call.payload?.['tool'] ?? '');
    const match = toolRes
      .filter(r => !usedTool.has(r.id) && r.emitter === call.emitter && String(r.payload?.['tool'] ?? '') === callTool)
      .filter(r => new Date(r.createdAt).getTime() >= callTime)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())[0] ?? null;
    if (match) usedTool.add(match.id);
    items.push({ kind: 'tool', id: `tool-${call.id}`, time: new Date(call.createdAt), agent: call.emitter, call, result: match });
  }
  for (const ev of filtered) {
    if (['LLM_REQUEST','LLM_RESPONSE','TOOL_CALL','TOOL_RESULT'].includes(ev.type)) continue;
    items.push({ kind: 'event', id: `evt-${ev.id}`, time: new Date(ev.createdAt), agent: ev.emitter, type: ev.type, payload: ev.payload, goalId: ev.goalId });
  }
  for (const log of filteredLogs) {
    items.push({ kind: 'log', id: `log-${log.id}`, time: new Date(log.createdAt), agent: log.agentName, level: log.level, message: log.message, goalId: log.goalId });
  }

  items.sort((a, b) => b.time.getTime() - a.time.getTime());
  return items.slice(0, 200);
}

function ActivityTab({
  logs,
  events,
  filterAgent,
  filterLevel,
  agents,
  setFilterAgent,
  setFilterLevel,
}: {
  logs: LogEntry[];
  events: EventLogEntry[];
  filterAgent: string;
  filterLevel: string;
  agents: Agent[];
  setFilterAgent: (v: string) => void;
  setFilterLevel: (v: string) => void;
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showDebug, setShowDebug] = useState(false);

  const feed = useMemo(
    () => buildActivityFeed(logs, events, filterAgent, filterLevel, showDebug),
    [logs, events, filterAgent, filterLevel, showDebug],
  );

  const toggle = (id: string) => setExpandedId(prev => prev === id ? null : id);

  return (
    <div className="space-y-3">
      {/* Filters */}
      <div className="flex gap-2 flex-wrap items-center">
        <select
          value={filterAgent}
          onChange={e => setFilterAgent(e.target.value)}
          className="text-xs bg-[#0a1520] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-slate-100"
        >
          <option value="">All Agents</option>
          {AGENT_HIERARCHY.flatMap(p => p.agents).map(a => (
            <option key={a.name} value={a.name}>{a.name}</option>
          ))}
        </select>
        <select
          value={filterLevel}
          onChange={e => setFilterLevel(e.target.value)}
          className="text-xs bg-[#0a1520] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-slate-100"
        >
          <option value="">All Levels</option>
          {['INFO', 'WARN', 'ERROR'].map(level => (
            <option key={level} value={level}>{level}</option>
          ))}
        </select>
        <label className="flex items-center gap-1.5 text-xs text-slate-500 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={showDebug}
            onChange={e => setShowDebug(e.target.checked)}
            className="accent-slate-600"
          />
          Show DEBUG
        </label>
        <span className="ml-auto text-xs text-slate-600">{feed.length} items</span>
      </div>

      {/* Feed */}
      <div className="bg-[#0f1929] border border-[#1e2d45] rounded-lg divide-y divide-[#1e2d45]/40 max-h-[calc(100vh-380px)] overflow-y-auto">
        {feed.length === 0 ? (
          <div className="px-4 py-8 text-center text-slate-400">No activity yet</div>
        ) : (
          feed.map(item => {
            const expanded = expandedId === item.id;

            if (item.kind === 'llm') {
              const res = item.res?.payload;
              const req = item.req.payload;
              const model = res ? String(res['model'] ?? '') : '';
              const tokens = res ? Number(res['inputTokens']??0) + Number(res['outputTokens']??0) : null;
              const latency = res ? Number(res['latencyMs']??0) : null;
              const toolCalls = (res?.['toolCalls'] as Array<{name:string}>|undefined) ?? [];
              const msgCount = (req?.['messages'] as unknown[]|undefined)?.length ?? 0;
              return (
                <div key={item.id}>
                  <button onClick={() => toggle(item.id)} className="w-full text-left px-4 py-2 hover:bg-white/[0.02] transition-colors">
                    <div className="flex items-center gap-2">
                      <Brain className="w-3.5 h-3.5 shrink-0 text-purple-400" />
                      <span className="text-xs text-slate-600 font-mono shrink-0">{item.time.toLocaleTimeString()}</span>
                      <span className={clsx('text-xs font-medium shrink-0', AGENT_COLORS[item.agent] ?? 'text-slate-400')}>{item.agent}</span>
                      <span className="text-xs text-slate-500 shrink-0">{model || 'LLM'}</span>
                      {tokens !== null && <span className="text-xs text-slate-600 shrink-0">{tokens.toLocaleString()} tok</span>}
                      {latency !== null && <span className="text-xs text-slate-600 shrink-0">{latency}ms</span>}
                      {toolCalls.length > 0 && <span className="text-xs bg-blue-500/10 text-blue-400 px-1.5 rounded shrink-0">{toolCalls.length} tool{toolCalls.length > 1 ? 's' : ''}</span>}
                      {!item.res && <span className="text-xs text-slate-600">({msgCount} msgs)</span>}
                      {expanded ? <ChevronDown className="w-3 h-3 text-slate-600 ml-auto" /> : <ChevronRight className="w-3 h-3 text-slate-600 ml-auto" />}
                    </div>
                    {res?.['responseText'] ? (
                      <p className="text-xs text-slate-500 mt-0.5 line-clamp-1 pl-5 font-mono">{String(res['responseText']).slice(0,120)}</p>
                    ) : null}
                  </button>
                  {expanded && (
                    <div className="px-4 pb-3 space-y-2">
                      {req && <div>
                        <p className="text-xs text-slate-600 mb-1">Request — {msgCount} msgs, {(req['tools'] as string[]|undefined)?.length??0} tools</p>
                        {req['systemPrompt'] ? <pre className="text-xs text-slate-400 bg-[#0a1520] border border-[#1e2d45] rounded p-2 max-h-24 overflow-y-auto font-mono whitespace-pre-wrap">{String(req['systemPrompt']).slice(0,400)}</pre> : null}
                      </div>}
                      {res && <div>
                        <div className="flex gap-2 items-center mb-1">
                          <span className="text-xs bg-purple-500/10 text-purple-300 border border-purple-500/20 px-2 py-0.5 rounded">{String(res['provider']??'')}/{model}</span>
                          <span className="text-xs text-slate-500">{latency}ms · {Number(res['inputTokens']??0).toLocaleString()} in / {Number(res['outputTokens']??0).toLocaleString()} out</span>
                        </div>
                        {res['responseText'] ? <pre className="text-xs text-slate-300 bg-[#0a1520] border border-[#1e2d45] rounded p-2 max-h-40 overflow-y-auto font-mono whitespace-pre-wrap">{String(res['responseText']).slice(0,800)}</pre> : null}
                        {toolCalls.length > 0 && <div className="flex flex-wrap gap-1 mt-1">{toolCalls.map((tc,i) => <span key={i} className="text-xs bg-blue-500/10 text-blue-400 border border-blue-500/20 px-1.5 py-0.5 rounded">{tc.name}</span>)}</div>}
                      </div>}
                    </div>
                  )}
                </div>
              );
            }

            if (item.kind === 'tool') {
              const toolName = String(item.call.payload?.['tool'] ?? 'unknown');
              const args = item.call.payload?.['args'];
              const result = item.result ? String(item.result.payload?.['result'] ?? '') : null;
              return (
                <div key={item.id}>
                  <button onClick={() => toggle(item.id)} className="w-full text-left px-4 py-2 hover:bg-white/[0.02] transition-colors">
                    <div className="flex items-center gap-2">
                      <Wrench className="w-3.5 h-3.5 shrink-0 text-blue-400" />
                      <span className="text-xs text-slate-600 font-mono shrink-0">{item.time.toLocaleTimeString()}</span>
                      <span className={clsx('text-xs font-medium shrink-0', AGENT_COLORS[item.agent] ?? 'text-slate-400')}>{item.agent}</span>
                      <span className="text-xs text-blue-300 font-medium shrink-0">{toolName}</span>
                      {result !== null
                        ? <span className="text-xs text-slate-500 truncate max-w-[200px]">→ {result.slice(0,60)}{result.length>60?'…':''}</span>
                        : <span className="text-xs text-slate-600">pending…</span>}
                      {expanded ? <ChevronDown className="w-3 h-3 text-slate-600 ml-auto" /> : <ChevronRight className="w-3 h-3 text-slate-600 ml-auto" />}
                    </div>
                  </button>
                  {expanded && (
                    <div className="px-4 pb-3 space-y-2">
                      <div>
                        <p className="text-xs text-slate-600 mb-1">Arguments</p>
                        <pre className="text-xs text-slate-300 bg-[#0a1520] border border-[#1e2d45] rounded p-2 max-h-32 overflow-y-auto font-mono whitespace-pre-wrap">{JSON.stringify(args, null, 2)}</pre>
                      </div>
                      {result !== null && <div>
                        <p className="text-xs text-slate-600 mb-1">Result</p>
                        <pre className="text-xs text-slate-300 bg-[#0a1520] border border-[#1e2d45] rounded p-2 max-h-32 overflow-y-auto font-mono whitespace-pre-wrap">{result}</pre>
                      </div>}
                    </div>
                  )}
                </div>
              );
            }

            if (item.kind === 'event') {
              const color = getEventColor(item.type);
              const Icon = getEventIcon(item.type);
              return (
                <div key={item.id}>
                  <button onClick={() => toggle(item.id)} className="w-full text-left px-4 py-2 hover:bg-white/[0.02] transition-colors">
                    <div className="flex items-center gap-2">
                      <Icon className={clsx('w-3.5 h-3.5 shrink-0', color)} />
                      <span className="text-xs text-slate-600 font-mono shrink-0">{item.time.toLocaleTimeString()}</span>
                      <span className={clsx('text-xs font-medium shrink-0', AGENT_COLORS[item.agent] ?? 'text-slate-400')}>{item.agent}</span>
                      <span className={clsx('text-xs shrink-0', color)}>{item.type.replace(/_/g,' ').toLowerCase()}</span>
                      {expanded ? <ChevronDown className="w-3 h-3 text-slate-600 ml-auto" /> : <ChevronRight className="w-3 h-3 text-slate-600 ml-auto" />}
                    </div>
                  </button>
                  {expanded && item.payload && (
                    <div className="px-4 pb-3">
                      <pre className="text-xs text-slate-300 bg-[#0a1520] border border-[#1e2d45] rounded p-2 max-h-32 overflow-y-auto font-mono">{JSON.stringify(item.payload, null, 2)}</pre>
                    </div>
                  )}
                </div>
              );
            }

            // log
            const logColor = LEVEL_COLORS[item.level ?? 'INFO'] ?? 'text-slate-500';
            const LogIcon = item.level === 'ERROR' ? AlertTriangle : item.level === 'WARN' ? Zap : Activity;
            return (
              <div key={item.id} className="px-4 py-2 flex items-start gap-2">
                <LogIcon className={clsx('w-3.5 h-3.5 shrink-0 mt-0.5', logColor)} />
                <span className="text-xs text-slate-600 font-mono shrink-0">{item.time.toLocaleTimeString()}</span>
                <span className={clsx('text-xs font-medium shrink-0', AGENT_COLORS[item.agent] ?? 'text-slate-400')}>{item.agent}</span>
                <span className="text-xs text-slate-400 flex-1 truncate">{item.message}</span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

// ── LLM Calls Tab ─────────────────────────────────────────────────────────────

interface LLMCallPair {
  id: string;
  agent: string;
  time: Date;
  req: EventLogEntry | null;
  res: EventLogEntry | null;
  model: string;
  provider: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  toolCalls: Array<{ name: string; args?: unknown }>;
  responseText: string;
  msgCount: number;
  toolCount: number;
  status: 'complete' | 'pending' | 'orphan';
}

function LLMCallsTab({ events }: { events: EventLogEntry[] }) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [filterAgent, setFilterAgent] = useState('');

  const pairs = useMemo(() => {
    const requests  = events.filter(e => e.type === 'LLM_REQUEST');
    const responses = events.filter(e => e.type === 'LLM_RESPONSE');
    const usedRes   = new Set<string>();
    const result: LLMCallPair[] = [];

    for (const req of requests) {
      const reqTime = new Date(req.createdAt).getTime();
      const match = responses
        .filter(r => !usedRes.has(r.id) && r.emitter === req.emitter)
        .filter(r => new Date(r.createdAt).getTime() >= reqTime)
        .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())[0] ?? null;
      if (match) usedRes.add(match.id);

      const rp = match?.payload;
      result.push({
        id: `pair-${req.id}`,
        agent: req.emitter,
        time: new Date(req.createdAt),
        req,
        res: match,
        model:        rp ? String(rp['model'] ?? '') : '',
        provider:     rp ? String(rp['provider'] ?? '') : '',
        latencyMs:    rp ? Number(rp['latencyMs'] ?? 0) : 0,
        inputTokens:  rp ? Number(rp['inputTokens'] ?? 0) : 0,
        outputTokens: rp ? Number(rp['outputTokens'] ?? 0) : 0,
        toolCalls:    rp ? ((rp['toolCalls'] as Array<{ name: string }>) ?? []) : [],
        responseText: rp ? String(rp['responseText'] ?? '') : '',
        msgCount:     (req.payload?.['messages'] as unknown[])?.length ?? 0,
        toolCount:    (req.payload?.['tools'] as unknown[])?.length ?? 0,
        status:       match ? 'complete' : 'pending',
      });
    }

    for (const res of responses) {
      if (usedRes.has(res.id)) continue;
      const rp = res.payload;
      result.push({
        id: `pair-${res.id}`,
        agent: res.emitter,
        time: new Date(res.createdAt),
        req: null,
        res,
        model:        rp ? String(rp['model'] ?? '') : '',
        provider:     rp ? String(rp['provider'] ?? '') : '',
        latencyMs:    rp ? Number(rp['latencyMs'] ?? 0) : 0,
        inputTokens:  rp ? Number(rp['inputTokens'] ?? 0) : 0,
        outputTokens: rp ? Number(rp['outputTokens'] ?? 0) : 0,
        toolCalls:    rp ? ((rp['toolCalls'] as Array<{ name: string }>) ?? []) : [],
        responseText: rp ? String(rp['responseText'] ?? '') : '',
        msgCount: 0, toolCount: 0,
        status: 'orphan',
      });
    }

    result.sort((a, b) => b.time.getTime() - a.time.getTime());
    return result;
  }, [events]);

  const filtered = filterAgent ? pairs.filter(p => p.agent === filterAgent) : pairs;
  const agents = [...new Set(pairs.map(p => p.agent))].sort();

  return (
    <div className="space-y-3">
      <div className="flex gap-2 items-center">
        <select
          value={filterAgent}
          onChange={e => setFilterAgent(e.target.value)}
          className="text-xs bg-[#0a1520] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-slate-100"
        >
          <option value="">All Agents</option>
          {agents.map(a => <option key={a} value={a}>{a}</option>)}
        </select>
        <span className="ml-auto text-xs text-slate-600">{filtered.length} calls</span>
      </div>

      <div className="bg-[#0f1929] border border-[#1e2d45] rounded-lg divide-y divide-[#1e2d45]/50 max-h-[calc(100vh-400px)] overflow-y-auto">
        {filtered.length === 0 ? (
          <div className="px-4 py-8 text-center text-slate-400">No LLM calls recorded yet</div>
        ) : (
          filtered.map(pair => {
            const expanded = expandedId === pair.id;
            const totalTokens = pair.inputTokens + pair.outputTokens;
            const hasTools = pair.toolCalls.length > 0;
            const hasText  = pair.responseText.length > 0;

            return (
              <div key={pair.id}>
                <button
                  onClick={() => setExpandedId(expanded ? null : pair.id)}
                  className="w-full text-left px-4 py-3 hover:bg-white/[0.02] transition-colors"
                >
                  {/* Row 1: main info */}
                  <div className="flex items-center gap-2 flex-wrap">
                    <Brain className={clsx('w-4 h-4 shrink-0', pair.status === 'complete' ? 'text-purple-400' : 'text-slate-500')} />
                    <span className="text-xs text-slate-600 font-mono shrink-0">
                      {pair.time.toLocaleTimeString()}
                    </span>
                    <span className={clsx('text-xs font-medium shrink-0', AGENT_COLORS[pair.agent] ?? 'text-slate-400')}>
                      {pair.agent}
                    </span>

                    {pair.model && (
                      <span className="text-xs bg-purple-500/10 text-purple-300 border border-purple-500/20 px-1.5 py-0.5 rounded shrink-0">
                        {pair.provider}/{pair.model}
                      </span>
                    )}

                    {pair.status === 'complete' && (
                      <>
                        <span className="text-xs text-slate-500 shrink-0">{totalTokens.toLocaleString()} tok</span>
                        <span className="text-xs text-slate-600 shrink-0">{pair.latencyMs}ms</span>
                      </>
                    )}

                    {hasTools && (
                      <span className="text-xs bg-blue-500/10 text-blue-400 px-1.5 py-0.5 rounded shrink-0">
                        {pair.toolCalls.length} tool{pair.toolCalls.length > 1 ? 's' : ''}
                      </span>
                    )}

                    {pair.status === 'pending' && (
                      <span className="text-xs bg-amber-500/10 text-amber-400 px-1.5 py-0.5 rounded shrink-0">pending</span>
                    )}
                    {pair.status === 'orphan' && (
                      <span className="text-xs bg-slate-500/10 text-slate-500 px-1.5 py-0.5 rounded shrink-0">orphan response</span>
                    )}

                    {expanded
                      ? <ChevronDown className="w-3 h-3 text-slate-600 ml-auto shrink-0" />
                      : <ChevronRight className="w-3 h-3 text-slate-600 ml-auto shrink-0" />}
                  </div>

                  {/* Row 2: preview */}
                  {hasText && (
                    <p className="text-xs text-slate-500 mt-1 line-clamp-1 pl-6 font-mono">
                      {pair.responseText.slice(0, 150)}
                    </p>
                  )}
                  {!hasText && hasTools && (
                    <p className="text-xs text-blue-400/60 mt-1 pl-6">
                      → {pair.toolCalls.map(tc => tc.name).join(', ')}
                    </p>
                  )}
                </button>

                {/* Expanded detail */}
                {expanded && (
                  <div className="px-4 pb-4 space-y-3">
                    {/* Request section */}
                    {pair.req?.payload && (
                      <div className="border border-purple-500/20 rounded-lg overflow-hidden">
                        <div className="flex items-center gap-2 px-3 py-1.5 bg-purple-500/5 border-b border-purple-500/20">
                          <span className="text-xs font-medium text-purple-400">REQUEST</span>
                          <span className="text-xs text-slate-500">{pair.msgCount} messages, {pair.toolCount} tools</span>
                        </div>
                        <div className="p-3 space-y-2">
                          <ExpandedEventDetail eventType="LLM_REQUEST" payload={pair.req.payload} />
                        </div>
                      </div>
                    )}

                    {/* Response section */}
                    {pair.res?.payload && (
                      <div className="border border-emerald-500/20 rounded-lg overflow-hidden">
                        <div className="flex items-center gap-2 px-3 py-1.5 bg-emerald-500/5 border-b border-emerald-500/20">
                          <span className="text-xs font-medium text-emerald-400">RESPONSE</span>
                          <span className="text-xs text-slate-500">
                            {pair.inputTokens.toLocaleString()} in / {pair.outputTokens.toLocaleString()} out · {pair.latencyMs}ms
                          </span>
                        </div>
                        <div className="p-3 space-y-2">
                          <ExpandedEventDetail eventType="LLM_RESPONSE" payload={pair.res.payload} />
                        </div>
                      </div>
                    )}

                    {pair.status === 'pending' && (
                      <div className="text-xs text-amber-400 bg-amber-500/5 border border-amber-500/20 rounded-lg px-3 py-2">
                        Response not yet received — the LLM call may still be in progress.
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

// ── Tool Calls Tab ────────────────────────────────────────────────────────────

function ToolCallsTab({ events }: { events: EventLogEntry[] }) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const toolEvents = useMemo(() => {
    return events
      .filter(e => e.type === 'TOOL_CALL' || e.type === 'TOOL_RESULT')
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [events]);

  return (
    <div className="bg-[#0f1929] border border-[#1e2d45] rounded-lg divide-y divide-[#1e2d45]/50 max-h-[calc(100vh-360px)] overflow-y-auto">
      {toolEvents.length === 0 ? (
        <div className="px-4 py-8 text-center text-slate-400">No tool calls recorded yet</div>
      ) : (
        toolEvents.map(event => {
          const isExpanded = expandedId === event.id;
          const p = event.payload;
          const isCall = event.type === 'TOOL_CALL';
          const toolName = p ? String(p['tool'] ?? 'unknown') : 'unknown';

          return (
            <div key={event.id}>
              <button
                onClick={() => setExpandedId(isExpanded ? null : event.id)}
                className="w-full text-left px-4 py-3 hover:bg-white/[0.02] transition-colors"
              >
                <div className="flex items-center gap-2 flex-wrap">
                  {isCall ? (
                    <Wrench className="w-4 h-4 shrink-0 text-blue-400" />
                  ) : (
                    <Check className="w-4 h-4 shrink-0 text-blue-300" />
                  )}
                  <span className="text-xs text-slate-600 font-mono shrink-0">
                    {new Date(event.createdAt).toLocaleTimeString()}
                  </span>
                  <span className={clsx('text-xs font-medium', AGENT_COLORS[event.emitter] ?? 'text-slate-400')}>
                    {event.emitter}
                  </span>
                  <span className={clsx(
                    'text-xs px-1.5 py-0.5 rounded',
                    isCall ? 'bg-blue-500/10 text-blue-400' : 'bg-blue-500/20 text-blue-300',
                  )}>
                    {event.type}
                  </span>
                  <span className="text-xs text-white font-medium">{toolName}</span>
                  <span className="ml-auto">
                    {isExpanded ? <ChevronDown className="w-3 h-3 text-slate-600" /> : <ChevronRight className="w-3 h-3 text-slate-600" />}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-1 line-clamp-1 pl-6 font-mono">
                  {isCall
                    ? (p?.['args'] ? JSON.stringify(p['args']).slice(0, 120) : '')
                    : String(p?.['result'] ?? '').slice(0, 120)}
                </p>
              </button>
              {isExpanded && p && (
                <div className="px-4 pb-3">
                  <ExpandedEventDetail eventType={event.type} payload={p} />
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}

// ── Expanded event detail (shared) ────────────────────────────────────────────

function ExpandedEventDetail({ eventType, payload }: { eventType: string; payload: Record<string, unknown> }) {
  switch (eventType) {
    case 'LLM_REQUEST': {
      const systemPrompt = String(payload['systemPrompt'] ?? '');
      const messages = (payload['messages'] as string[]) ?? [];
      const tools = (payload['tools'] as string[]) ?? [];
      return (
        <div className="space-y-2">
          {systemPrompt && (
            <div>
              <p className="text-xs text-slate-500 mb-1">System Prompt</p>
              <pre className="text-xs text-slate-300 bg-[#0a1520] border border-[#1e2d45] rounded-lg p-2 overflow-x-auto max-h-40 overflow-y-auto font-mono whitespace-pre-wrap">
                {systemPrompt}
              </pre>
            </div>
          )}
          {messages.length > 0 && (
            <div>
              <p className="text-xs text-slate-500 mb-1">Conversation ({messages.length} parts)</p>
              <div className="bg-[#0a1520] border border-[#1e2d45] rounded-lg p-2 max-h-60 overflow-y-auto space-y-1.5">
                {messages.map((msg, i) => {
                  const isUser = msg.startsWith('[user]');
                  const isModel = msg.startsWith('[model]');
                  const isTool = msg.startsWith('[tool_call]') || msg.startsWith('[tool_result]');
                  return (
                    <div key={i} className={clsx(
                      'text-xs font-mono px-2 py-1 rounded',
                      isUser ? 'bg-blue-500/5 text-blue-300' :
                      isModel ? 'bg-purple-500/5 text-purple-300' :
                      isTool ? 'bg-amber-500/5 text-amber-300' :
                      'text-slate-300',
                    )}>
                      {msg}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {tools.length > 0 && (
            <div>
              <p className="text-xs text-slate-500 mb-1">Available Tools ({tools.length})</p>
              <div className="flex flex-wrap gap-1">
                {tools.map(t => (
                  <span key={t} className="text-xs bg-blue-500/10 text-blue-400 border border-blue-500/20 px-1.5 py-0.5 rounded">
                    {t}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      );
    }
    case 'LLM_RESPONSE': {
      const model = String(payload['model'] ?? 'unknown');
      const provider = String(payload['provider'] ?? 'unknown');
      const latency = Number(payload['latencyMs'] ?? 0);
      const inTok = Number(payload['inputTokens'] ?? 0);
      const outTok = Number(payload['outputTokens'] ?? 0);
      const responseText = String(payload['responseText'] ?? '');
      const toolCalls = (payload['toolCalls'] as Array<{ name: string; args: unknown }>) ?? [];
      const stopReason = String(payload['stopReason'] ?? '');
      return (
        <div className="space-y-2">
          <div className="flex gap-3 flex-wrap items-center">
            <span className="text-xs bg-purple-500/10 text-purple-300 border border-purple-500/20 px-2 py-0.5 rounded">
              {provider}/{model}
            </span>
            <span className="text-xs text-slate-400"><Clock className="inline w-3 h-3 mr-0.5" />{latency}ms</span>
            <span className="text-xs text-slate-400">In: {inTok.toLocaleString()} tok</span>
            <span className="text-xs text-slate-400">Out: {outTok.toLocaleString()} tok</span>
            {stopReason && <span className="text-xs text-slate-500">Stop: {stopReason}</span>}
          </div>
          {responseText && (
            <div>
              <p className="text-xs text-slate-500 mb-1">Response Text</p>
              <pre className="text-xs text-slate-300 bg-[#0a1520] border border-[#1e2d45] rounded-lg p-2 overflow-x-auto max-h-48 overflow-y-auto font-mono whitespace-pre-wrap">
                {responseText}
              </pre>
            </div>
          )}
          {toolCalls.length > 0 && (
            <div>
              <p className="text-xs text-slate-500 mb-1">Tool Calls ({toolCalls.length})</p>
              <div className="space-y-1.5">
                {toolCalls.map((tc, i) => (
                  <div key={i} className="bg-[#0a1520] border border-blue-500/20 rounded-lg p-2">
                    <div className="flex items-center gap-2 mb-1">
                      <Wrench className="w-3 h-3 text-blue-400" />
                      <span className="text-xs text-blue-400 font-medium">{tc.name}</span>
                    </div>
                    <pre className="text-xs text-slate-400 font-mono overflow-x-auto">{JSON.stringify(tc.args, null, 2)}</pre>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      );
    }
    case 'TOOL_CALL': {
      const tool = String(payload['tool'] ?? 'unknown');
      const args = payload['args'];
      return (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Wrench className="w-4 h-4 text-blue-400" />
            <span className="text-sm text-blue-400 font-medium">{tool}</span>
          </div>
          <div>
            <p className="text-xs text-slate-500 mb-1">Arguments</p>
            <pre className="text-xs text-slate-300 bg-[#0a1520] border border-[#1e2d45] rounded-lg p-2 overflow-x-auto max-h-48 overflow-y-auto font-mono whitespace-pre-wrap">
              {JSON.stringify(args, null, 2)}
            </pre>
          </div>
        </div>
      );
    }
    case 'TOOL_RESULT': {
      const tool = String(payload['tool'] ?? 'unknown');
      const result = String(payload['result'] ?? '');
      // Try to parse result as JSON for pretty printing
      let formattedResult = result;
      try {
        const parsed = JSON.parse(result);
        formattedResult = JSON.stringify(parsed, null, 2);
      } catch { /* keep as-is */ }
      return (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Check className="w-4 h-4 text-blue-300" />
            <span className="text-sm text-blue-300 font-medium">{tool}</span>
          </div>
          <div>
            <p className="text-xs text-slate-500 mb-1">Result</p>
            <pre className="text-xs text-slate-300 bg-[#0a1520] border border-[#1e2d45] rounded-lg p-2 overflow-x-auto max-h-48 overflow-y-auto font-mono whitespace-pre-wrap">
              {formattedResult}
            </pre>
          </div>
        </div>
      );
    }
    default:
      return (
        <pre className="text-xs text-slate-300 bg-[#0a1520] border border-[#1e2d45] rounded-lg p-3 overflow-x-auto max-h-48 overflow-y-auto font-mono">
          {JSON.stringify(payload, null, 2)}
        </pre>
      );
  }
}

// ── System Map Tab ────────────────────────────────────────────────────────────

// Layer accent colors (hex) for glow effects
const LAYER_HEX: Record<string, string> = {
  'Planning':        '#22d3ee',
  'Market Context':  '#e879f9',
  'Research':        '#4ade80',
  'Signal':          '#fb7185',
  'Risk':            '#fbbf24',
  'Execution':       '#34d399',
  'Monitoring':      '#38bdf8',
  'Learning':        '#c084fc',
};

// Text color class per layer (for Tailwind)
const LAYER_TEXT: Record<string, string> = {
  'Planning':        'text-cyan-400',
  'Market Context':  'text-fuchsia-400',
  'Research':        'text-green-400',
  'Signal':          'text-rose-400',
  'Risk':            'text-amber-400',
  'Execution':       'text-emerald-400',
  'Monitoring':      'text-sky-400',
  'Learning':        'text-purple-400',
};

// Border color class per layer
const LAYER_BORDER: Record<string, string> = {
  'Planning':        'border-cyan-500/40',
  'Market Context':  'border-fuchsia-500/40',
  'Research':        'border-green-500/40',
  'Signal':          'border-rose-500/40',
  'Risk':            'border-amber-500/40',
  'Execution':       'border-emerald-500/40',
  'Monitoring':      'border-sky-500/40',
  'Learning':        'border-purple-500/40',
};

interface ActivityEvent {
  agent: string;
  time: number; // epoch ms
  label: string;
  layer: string;
  color: string;
}

function SystemMapTab({
  logs,
  events,
}: {
  logs: LogEntry[];
  events: EventLogEntry[];
}) {
  const [now, setNow] = useState(Date.now());
  const [ticker, setTicker] = useState<ActivityEvent[]>([]);
  const prevLogsLen   = useRef(0);
  const prevEventsLen = useRef(0);

  // Refresh "now" every second for age calculations
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Build agent → layer lookup
  const agentLayer = useMemo<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const pipeline of AGENT_HIERARCHY) {
      for (const agent of pipeline.agents) {
        map[agent.name] = pipeline.name;
      }
    }
    return map;
  }, []);

  // Build lastSeen map: agentName → epoch ms
  const lastSeen = useMemo<Record<string, number>>(() => {
    const map: Record<string, number> = {};
    for (const log of logs) {
      const t = new Date(log.createdAt).getTime();
      if (!map[log.agentName] || t > map[log.agentName]!) map[log.agentName] = t;
    }
    for (const ev of events) {
      const t = new Date(ev.createdAt).getTime();
      if (!map[ev.emitter] || t > map[ev.emitter]!) map[ev.emitter] = t;
    }
    return map;
  }, [logs, events]);

  // Append new events to ticker when data refreshes
  useEffect(() => {
    const newLogs   = logs.slice(0, logs.length - prevLogsLen.current);
    const newEvents = events.slice(0, events.length - prevEventsLen.current);
    prevLogsLen.current   = logs.length;
    prevEventsLen.current = events.length;

    const additions: ActivityEvent[] = [];

    for (const log of newLogs) {
      const layer = agentLayer[log.agentName] ?? 'unknown';
      additions.push({
        agent: log.agentName,
        time: new Date(log.createdAt).getTime(),
        label: log.message.slice(0, 60),
        layer,
        color: LAYER_HEX[layer] ?? '#94a3b8',
      });
    }

    for (const ev of newEvents) {
      if (ev.type === 'LLM_REQUEST' || ev.type === 'TOOL_CALL') continue;
      const layer = agentLayer[ev.emitter] ?? 'unknown';
      additions.push({
        agent: ev.emitter,
        time: new Date(ev.createdAt).getTime(),
        label: ev.type.replace(/_/g, ' ').toLowerCase(),
        layer,
        color: LAYER_HEX[layer] ?? '#94a3b8',
      });
    }

    if (additions.length === 0) return;
    setTicker(prev =>
      [...additions, ...prev]
        .sort((a, b) => b.time - a.time)
        .slice(0, 20),
    );
  }, [logs, events, agentLayer]);

  // How stale is an agent's last activity?
  function agentAge(name: string): 'active' | 'recent' | 'idle' {
    const t = lastSeen[name];
    if (!t) return 'idle';
    const age = now - t;
    if (age < 10_000)  return 'active';   // < 10s
    if (age < 120_000) return 'recent';   // < 2min
    return 'idle';
  }

  // Layer-level status
  function layerAge(pipeline: PipelineDef): 'active' | 'recent' | 'idle' {
    let best: 'active' | 'recent' | 'idle' = 'idle';
    for (const agent of pipeline.agents) {
      const a = agentAge(agent.name);
      if (a === 'active') return 'active';
      if (a === 'recent') best = 'recent';
    }
    return best;
  }

  return (
    <div className="space-y-3">
      {/* Legend */}
      <div className="flex items-center gap-4 px-1 text-xs text-slate-500">
        <span className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-green-400 shadow-[0_0_6px_#4ade80]" />
          active ({"<"}10s)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-slate-400" />
          recent ({"<"}2min)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-slate-700" />
          idle
        </span>
      </div>

      {/* Layer grid */}
      <div className="space-y-2">
        {AGENT_HIERARCHY.map(pipeline => {
          const status  = layerAge(pipeline);
          const hex     = LAYER_HEX[pipeline.name]    ?? '#94a3b8';
          const text    = LAYER_TEXT[pipeline.name]   ?? 'text-slate-400';
          const border  = LAYER_BORDER[pipeline.name] ?? 'border-slate-700/40';

          return (
            <div
              key={pipeline.pipelineName}
              className={clsx(
                'rounded-lg border px-3 py-2.5 transition-all duration-500',
                border,
                status === 'active' ? 'bg-[#0f1929]' : 'bg-[#080f1a]',
              )}
              style={status === 'active' ? { boxShadow: `0 0 12px ${hex}20` } : undefined}
            >
              {/* Layer header */}
              <div className="flex items-center gap-2 mb-2">
                <span
                  className={clsx('w-1.5 h-1.5 rounded-full transition-all', {
                    'bg-green-400 shadow-[0_0_5px_#4ade80]': status === 'active',
                    'bg-slate-400': status === 'recent',
                    'bg-slate-700': status === 'idle',
                  })}
                />
                <span className={clsx('text-xs font-semibold tracking-wide', text)}>
                  {pipeline.name}
                </span>
                <span className="text-xs text-slate-600 ml-1">
                  {pipeline.pipelineType.replace('Agent', '')}
                </span>
              </div>

              {/* Agent nodes */}
              <div className="flex flex-wrap gap-1.5">
                {pipeline.agents.map(agent => {
                  const age = agentAge(agent.name);
                  return (
                    <span
                      key={agent.name}
                      title={`${agent.name} — ${age === 'idle' ? 'no recent activity' : `last seen ${Math.round((now - (lastSeen[agent.name] ?? 0)) / 1000)}s ago`}`}
                      className={clsx(
                        'inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs border transition-all duration-300 select-none',
                        age === 'active'
                          ? 'border-current font-medium'
                          : age === 'recent'
                          ? 'border-slate-600/50 text-slate-400'
                          : 'border-slate-800/50 text-slate-700',
                      )}
                      style={
                        age === 'active'
                          ? { color: hex, borderColor: `${hex}80`, boxShadow: `0 0 8px ${hex}40`, backgroundColor: `${hex}12` }
                          : undefined
                      }
                    >
                      {age === 'active' && (
                        <span
                          className="w-1 h-1 rounded-full animate-ping"
                          style={{ backgroundColor: hex }}
                        />
                      )}
                      {agent.name.replace(/_/g, ' ')}
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Event ticker */}
      <div className="bg-[#080f1a] border border-[#1e2d45] rounded-lg overflow-hidden">
        <div className="px-3 py-2 border-b border-[#1e2d45] flex items-center gap-2">
          <Activity className="w-3.5 h-3.5 text-slate-500" />
          <span className="text-xs font-medium text-slate-400">Recent Activity</span>
          {ticker.length > 0 && (
            <span className="text-xs text-slate-600 ml-auto">
              {ticker.length} events
            </span>
          )}
        </div>
        <div className="divide-y divide-[#1e2d45]/30 max-h-48 overflow-y-auto">
          {ticker.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs text-slate-600">
              No recent activity — start agents to see events here
            </div>
          ) : (
            ticker.map((ev, i) => (
              <div key={i} className="px-3 py-1.5 flex items-center gap-2">
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: ev.color }}
                />
                <span className="text-xs font-medium shrink-0" style={{ color: ev.color }}>
                  {ev.layer}
                </span>
                <span className="text-xs text-slate-500 shrink-0 font-mono">
                  {ev.agent.replace(/_/g, '_')}
                </span>
                <span className="text-xs text-slate-400 truncate flex-1">{ev.label}</span>
                <span className="text-xs text-slate-600 shrink-0 font-mono">
                  {new Date(ev.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

// ── Runner Control ────────────────────────────────────────────────────────────

const RUNNER_STATUS_QUERY = /* GraphQL */ `
  query AgentRunnerStatus {
    agentRunnerStatus {
      running
      phase
      phases
      startedAt
      stoppedAt
      cycleCount
      lastCycleAt
      lastCycleDurationMs
    }
  }
`;

const START_AGENTS_MUTATION = /* GraphQL */ `
  mutation StartAgents {
    startAgents { running phase cycleCount lastCycleAt lastCycleDurationMs startedAt stoppedAt }
  }
`;

const STOP_AGENTS_MUTATION = /* GraphQL */ `
  mutation StopAgents {
    stopAgents { running phase cycleCount lastCycleAt lastCycleDurationMs startedAt stoppedAt }
  }
`;

const RESTART_AGENTS_MUTATION = /* GraphQL */ `
  mutation RestartAgents {
    restartAgents { running phase cycleCount lastCycleAt lastCycleDurationMs startedAt stoppedAt }
  }
`;

interface RunnerStatus {
  running: boolean;
  phase: string;
  phases: Record<string, string> | null;
  startedAt: string | null;
  stoppedAt: string | null;
  cycleCount: number;
  lastCycleAt: string | null;
  lastCycleDurationMs: number | null;
}

function RunnerControlPanel() {
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['runner-status'],
    queryFn: () => gql<{ agentRunnerStatus: RunnerStatus }>(RUNNER_STATUS_QUERY),
    refetchInterval: 5000,
  });

  const status = data?.agentRunnerStatus;

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['runner-status'] });

  const startMutation   = useMutation({ mutationFn: () => gql(START_AGENTS_MUTATION),   onSuccess: invalidate, onError: (e) => console.error('[control] start failed', e) });
  const stopMutation    = useMutation({ mutationFn: () => gql(STOP_AGENTS_MUTATION),    onSuccess: invalidate, onError: (e) => console.error('[control] stop failed', e) });
  const restartMutation = useMutation({ mutationFn: () => gql(RESTART_AGENTS_MUTATION), onSuccess: invalidate, onError: (e) => console.error('[control] restart failed', e) });

  const isBusy = startMutation.isPending || stopMutation.isPending || restartMutation.isPending;
  const controlError = startMutation.error || stopMutation.error || restartMutation.error;

  return (
    <div className="bg-[#0f1929] border border-[#1e2d45] rounded-lg px-4 py-3">
      <div className="flex items-center gap-4 flex-wrap">
        {/* Status indicator */}
        <div className="flex items-center gap-2">
          {isLoading ? (
            <CircleDot className="w-4 h-4 text-slate-500 animate-pulse" />
          ) : status?.running ? (
            <span className="relative flex h-3 w-3">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-3 w-3 bg-green-500" />
            </span>
          ) : (
            <span className="inline-flex rounded-full h-3 w-3 bg-slate-600" />
          )}
          <span className={clsx('text-sm font-medium', status?.running ? 'text-green-400' : 'text-slate-500')}>
            {isLoading ? 'Checking...' : status?.running ? 'Running' : 'Stopped'}
          </span>
          {status?.phases && Object.keys(status.phases).length > 0 ? (
            <div className="flex items-center gap-1.5">
              {Object.entries(status.phases).map(([exchange, phase]) => (
                <span key={exchange} className={clsx(
                  'text-[10px] px-1.5 py-0.5 rounded border font-mono',
                  phase === 'CLOSED'
                    ? 'text-slate-500 bg-slate-800/50 border-slate-700'
                    : phase.includes('MARKET_OPEN') || phase.includes('INTRADAY')
                      ? 'text-green-400 bg-green-500/10 border-green-500/20'
                      : phase === 'PRE_MARKET_PREP'
                        ? 'text-amber-400 bg-amber-500/10 border-amber-500/20'
                        : 'text-sky-400 bg-sky-500/10 border-sky-500/20',
                )}>
                  {exchange}: {phase.replace(/_/g, ' ')}
                </span>
              ))}
            </div>
          ) : status?.phase ? (
            <span className="text-xs text-slate-500 bg-slate-800 px-2 py-0.5 rounded">
              {status.phase}
            </span>
          ) : null}
        </div>

        {/* Stats */}
        {status && (
          <div className="flex items-center gap-4 text-xs text-slate-500">
            <span><span className="text-slate-400 font-medium">{status.cycleCount}</span> cycles</span>
            {status.lastCycleDurationMs !== null && (
              <span>last <span className="text-slate-400">{status.lastCycleDurationMs}ms</span></span>
            )}
            {status.lastCycleAt && (
              <span>
                {formatDistanceToNow(new Date(status.lastCycleAt), { addSuffix: true })}
              </span>
            )}
            {status.startedAt && status.running && (
              <span>up {formatDistanceToNow(new Date(status.startedAt))}</span>
            )}
          </div>
        )}

        {/* Error */}
        {controlError && (
          <span className="text-xs text-red-400">
            {String((controlError as Error).message ?? controlError).slice(0, 80)}
          </span>
        )}

        {/* Controls */}
        <div className="flex items-center gap-2 ml-auto">
          {!status?.running ? (
            <button
              onClick={() => startMutation.mutate()}
              disabled={isBusy}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-green-500/10 hover:bg-green-500/20 text-green-400 border border-green-500/30 rounded-lg disabled:opacity-50 transition-colors"
            >
              <Play className="w-3 h-3" />
              Start
            </button>
          ) : (
            <button
              onClick={() => stopMutation.mutate()}
              disabled={isBusy}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/30 rounded-lg disabled:opacity-50 transition-colors"
            >
              <Square className="w-3 h-3" />
              Stop
            </button>
          )}
          <button
            onClick={() => restartMutation.mutate()}
            disabled={isBusy}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 border border-amber-500/30 rounded-lg disabled:opacity-50 transition-colors"
          >
            <RotateCw className={clsx('w-3 h-3', restartMutation.isPending && 'animate-spin')} />
            Restart
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────

type TabId = 'map' | 'hierarchy' | 'activity' | 'llm' | 'tools';

export default function AgentsPage() {
  const [activeTab, setActiveTab] = useState<TabId>('map');
  const [filterAgent, setFilterAgent] = useState<string>('');
  const [filterLevel, setFilterLevel] = useState<string>('');

  const { data: agentsData, isLoading: agentsLoading } = useQuery({
    queryKey: ['agents'],
    queryFn: () => gql<{ agents: Agent[] }>(AGENTS_QUERY),
    refetchInterval: 3000,
  });

  const { data: logsData } = useQuery({
    queryKey: ['agent-logs', filterAgent, filterLevel],
    queryFn: () =>
      gql<{ agentLogs: LogEntry[] }>(AGENT_LOGS_QUERY, {
        agentName: filterAgent || undefined,
        level: filterLevel || undefined,
        limit: 100,
      }),
    refetchInterval: 3000,
  });

  const { data: eventsData } = useQuery({
    queryKey: ['agent-events'],
    queryFn: () =>
      gql<{ eventLog: EventLogEntry[] }>(EVENT_LOG_QUERY, {
        limit: 200,
      }),
    refetchInterval: 3000,
  });

  const agents = agentsData?.agents ?? [];
  const logs = logsData?.agentLogs ?? [];
  const events = eventsData?.eventLog ?? [];

  if (agentsLoading) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-100">Agents</h1>
        <div className="text-center py-8 text-slate-400">Loading agents...</div>
      </div>
    );
  }

  const TABS: { id: TabId; label: string; icon: typeof Brain }[] = [
    { id: 'map',       label: 'Live Map',   icon: Map      },
    { id: 'hierarchy', label: 'Structure',  icon: Layers   },
    { id: 'activity',  label: 'Activity',   icon: Activity },
    { id: 'llm',       label: 'LLM Calls',  icon: Brain    },
    { id: 'tools',     label: 'Tool Calls', icon: Wrench   },
  ];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-slate-100">Agents</h1>
      </div>

      {/* Runner control panel */}
      <RunnerControlPanel />

      {/* Stats Bar */}
      <StatsBar events={events} />

      {/* Tabs */}
      <div className="flex gap-1 border-b border-[#1e2d45]">
        {TABS.map(tab => {
          const TabIcon = tab.icon;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={clsx(
                'flex items-center gap-1.5 px-4 py-2.5 text-xs font-medium border-b-2 transition-colors',
                activeTab === tab.id
                  ? 'border-blue-400 text-blue-400'
                  : 'border-transparent text-slate-500 hover:text-slate-300',
              )}
            >
              <TabIcon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      {activeTab === 'map' && <SystemMapTab logs={logs} events={events} />}
      {activeTab === 'hierarchy' && <HierarchyTab />}
      {activeTab === 'activity' && (
        <ActivityTab
          logs={logs}
          events={events}
          filterAgent={filterAgent}
          filterLevel={filterLevel}
          agents={agents}
          setFilterAgent={setFilterAgent}
          setFilterLevel={setFilterLevel}
        />
      )}
      {activeTab === 'llm' && <LLMCallsTab events={events} />}
      {activeTab === 'tools' && <ToolCallsTab events={events} />}
    </div>
  );
}
