'use client';

import { useQuery } from '@tanstack/react-query';
import { gql } from '@/lib/graphql';
import { EVENT_LOG_QUERY, AGENT_LOGS_QUERY } from '@/lib/queries';
import { useState, useMemo, useCallback } from 'react';
import { clsx } from 'clsx';
import { formatDistanceToNow, format } from 'date-fns';
import {
  Brain,
  Wrench,
  Check,
  AlertTriangle,
  TrendingUp,
  DollarSign,
  Activity,
  CircleDot,
  Clock,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Zap,
  Search,
  Filter,
  ArrowRight,
  MessageSquare,
  Code,
  FileText,
  Globe,
  Copy,
  CheckCircle,
  XCircle,
  RefreshCw,
  Layers,
  TerminalIcon,
} from 'lucide-react';

// ── Types ──────────────────────────────────────────────────────────────────────

interface EventLogEntry {
  id: string;
  type: string;
  emitter: string;
  payload: Record<string, unknown> | null;
  goalId?: string;
  correlationId?: string;
  cycleId?: string;
  createdAt: string;
}

interface LogEntry {
  id: string;
  agentName: string;
  level: string;
  message: string;
  metadata?: Record<string, unknown> | null;
  goalId?: string;
  cycleId?: string;
  createdAt: string;
}

// ── Agent → layer mapping ──────────────────────────────────────────────────────

const AGENT_LAYER: Record<string, string> = {
  overnight_intelligence: 'Planning',
  morning_briefing: 'Planning',
  goal_proposer: 'Planning',
  risk_budget_manager: 'Planning',
  macro_analyst: 'Market Context',
  sector_rotation: 'Market Context',
  fx_monitor: 'Market Context',
  scanner: 'Market Context',
  fundamental_analyst: 'Research',
  news_analyst: 'Research',
  social_intelligence: 'Research',
  earnings_tracker: 'Research',
  technical_analyst: 'Signal',
  multi_timeframe: 'Signal',
  signal_aggregator: 'Signal',
  position_sizer: 'Risk',
  portfolio_risk: 'Risk',
  correlation_guard: 'Risk',
  execution: 'Execution',
  order_router: 'Execution',
  slippage_monitor: 'Execution',
  price_watcher: 'Monitoring',
  watchlist_monitor: 'Monitoring',
  trailing_stop: 'Monitoring',
  thesis_validator: 'Monitoring',
  bad_day_protocol: 'Monitoring',
  circuit_breaker: 'Monitoring',
  short_interest_monitor: 'Monitoring',
  trade_evaluator: 'Learning',
  pattern_learner: 'Learning',
  lesson_synthesizer: 'Learning',
  session_review: 'Learning',
};

const LAYER_HEX: Record<string, string> = {
  Planning: '#22d3ee',
  'Market Context': '#e879f9',
  Research: '#4ade80',
  Signal: '#fb7185',
  Risk: '#fbbf24',
  Execution: '#34d399',
  Monitoring: '#38bdf8',
  Learning: '#c084fc',
};

const AGENT_TEXT: Record<string, string> = {
  overnight_intelligence: 'text-teal-400',
  morning_briefing: 'text-cyan-400',
  goal_proposer: 'text-blue-400',
  risk_budget_manager: 'text-amber-400',
  macro_analyst: 'text-fuchsia-400',
  sector_rotation: 'text-pink-400',
  fx_monitor: 'text-cyan-300',
  scanner: 'text-sky-300',
  fundamental_analyst: 'text-green-300',
  news_analyst: 'text-lime-400',
  social_intelligence: 'text-blue-300',
  earnings_tracker: 'text-yellow-300',
  technical_analyst: 'text-rose-400',
  multi_timeframe: 'text-red-300',
  signal_aggregator: 'text-indigo-400',
  position_sizer: 'text-amber-300',
  portfolio_risk: 'text-red-400',
  correlation_guard: 'text-purple-300',
  execution: 'text-green-400',
  order_router: 'text-emerald-400',
  slippage_monitor: 'text-yellow-400',
  price_watcher: 'text-sky-400',
  watchlist_monitor: 'text-blue-400',
  trailing_stop: 'text-orange-400',
  thesis_validator: 'text-violet-400',
  bad_day_protocol: 'text-red-400',
  circuit_breaker: 'text-red-300',
  short_interest_monitor: 'text-orange-300',
  trade_evaluator: 'text-purple-400',
  pattern_learner: 'text-indigo-300',
  lesson_synthesizer: 'text-emerald-300',
  session_review: 'text-teal-300',
  finai_root: 'text-white',
  system: 'text-slate-300',
  user: 'text-yellow-300',
};

// ── Types for trace grouping ───────────────────────────────────────────────────

interface Turn {
  agent: string;
  layer: string;
  layerHex: string;
  startTime: Date;
  endTime: Date;
  events: EventLogEntry[];
  logs: LogEntry[];
}

interface CycleTrace {
  cycleId: string;
  startTime: Date;
  endTime: Date;
  durationMs: number;
  turns: Turn[];
  agents: string[];
  layers: string[];
  eventCount: number;
  logCount: number;
  llmCalls: number;
  toolCalls: number;
}

// ── Build cycle traces ─────────────────────────────────────────────────────────

function buildCycleTraces(events: EventLogEntry[], logs: LogEntry[]): CycleTrace[] {
  const cycleEvents = new Map<string, EventLogEntry[]>();
  const cycleLogs = new Map<string, LogEntry[]>();
  const noCycleEvents: EventLogEntry[] = [];
  const noCycleLogs: LogEntry[] = [];

  for (const ev of events) {
    const cid = ev.cycleId ?? '';
    if (!cid) { noCycleEvents.push(ev); continue; }
    if (!cycleEvents.has(cid)) cycleEvents.set(cid, []);
    cycleEvents.get(cid)!.push(ev);
  }

  for (const log of logs) {
    const cid = log.cycleId ?? '';
    if (!cid) { noCycleLogs.push(log); continue; }
    if (!cycleLogs.has(cid)) cycleLogs.set(cid, []);
    cycleLogs.get(cid)!.push(log);
  }

  // Group uncycled events into 5-minute windows
  if (noCycleEvents.length > 0 || noCycleLogs.length > 0) {
    const allItems = [
      ...noCycleEvents.map(e => ({ t: new Date(e.createdAt).getTime(), ev: e })),
      ...noCycleLogs.map(l => ({ t: new Date(l.createdAt).getTime(), log: l })),
    ].sort((a, b) => a.t - b.t);

    if (allItems.length > 0) {
      let windowStart = allItems[0]!.t;
      let windowKey = `uncycled-${windowStart}`;
      for (const item of allItems) {
        if (item.t - windowStart > 5 * 60_000) {
          windowStart = item.t;
          windowKey = `uncycled-${windowStart}`;
        }
        if (item.ev) {
          if (!cycleEvents.has(windowKey)) cycleEvents.set(windowKey, []);
          cycleEvents.get(windowKey)!.push(item.ev);
        }
        if (item.log) {
          if (!cycleLogs.has(windowKey)) cycleLogs.set(windowKey, []);
          cycleLogs.get(windowKey)!.push(item.log);
        }
      }
    }
  }

  const allCycleIds = new Set([...cycleEvents.keys(), ...cycleLogs.keys()]);
  const traces: CycleTrace[] = [];

  for (const cycleId of allCycleIds) {
    const evs = (cycleEvents.get(cycleId) ?? []).sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
    const lgs = (cycleLogs.get(cycleId) ?? []).sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );

    if (evs.length === 0 && lgs.length === 0) continue;

    const turns = buildTurns(evs, lgs);
    const allTimes = [
      ...evs.map(e => new Date(e.createdAt).getTime()),
      ...lgs.map(l => new Date(l.createdAt).getTime()),
    ];
    const startTime = new Date(Math.min(...allTimes));
    const endTime = new Date(Math.max(...allTimes));

    const agentSet = new Set<string>();
    const layerSet = new Set<string>();
    for (const t of turns) {
      agentSet.add(t.agent);
      layerSet.add(t.layer);
    }

    traces.push({
      cycleId,
      startTime,
      endTime,
      durationMs: endTime.getTime() - startTime.getTime(),
      turns,
      agents: Array.from(agentSet),
      layers: Array.from(layerSet),
      eventCount: evs.length,
      logCount: lgs.length,
      llmCalls: evs.filter(e => e.type === 'LLM_REQUEST').length,
      toolCalls: evs.filter(e => e.type === 'TOOL_CALL').length,
    });
  }

  return traces.sort((a, b) => b.startTime.getTime() - a.startTime.getTime());
}

function buildTurns(events: EventLogEntry[], logs: LogEntry[]): Turn[] {
  const allItems: Array<{ time: Date; agent: string; ev?: EventLogEntry; log?: LogEntry }> = [
    ...events.map(e => ({ time: new Date(e.createdAt), agent: e.emitter, ev: e })),
    ...logs.map(l => ({ time: new Date(l.createdAt), agent: l.agentName, log: l })),
  ].sort((a, b) => a.time.getTime() - b.time.getTime());

  if (allItems.length === 0) return [];

  const turns: Turn[] = [];
  let current: Turn | null = null;

  for (const item of allItems) {
    const sameAgent = current?.agent === item.agent;
    const closeInTime = current
      ? item.time.getTime() - current.endTime.getTime() < 10_000
      : false;

    if (current && sameAgent && closeInTime) {
      if (item.ev) current.events.push(item.ev);
      if (item.log) current.logs.push(item.log);
      if (item.time > current.endTime) current.endTime = item.time;
    } else {
      const layer = AGENT_LAYER[item.agent] ?? 'System';
      current = {
        agent: item.agent,
        layer,
        layerHex: LAYER_HEX[layer] ?? '#94a3b8',
        startTime: item.time,
        endTime: item.time,
        events: item.ev ? [item.ev] : [],
        logs: item.log ? [item.log] : [],
      };
      turns.push(current);
    }
  }

  return turns;
}

// ── Duration formatting ────────────────────────────────────────────────────────

function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}min`;
  return `${(ms / 3_600_000).toFixed(1)}h`;
}

// ── Copy helper ────────────────────────────────────────────────────────────────

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }, [text]);
  return (
    <button onClick={handleCopy} className="text-slate-600 hover:text-slate-400 transition-colors p-0.5">
      {copied ? <CheckCircle className="w-3 h-3 text-green-400" /> : <Copy className="w-3 h-3" />}
    </button>
  );
}

// ── JSON viewer ────────────────────────────────────────────────────────────────

function JsonBlock({ data, maxHeight = 'max-h-60' }: { data: unknown; maxHeight?: string }) {
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  return (
    <div className="relative group">
      <div className="absolute right-1 top-1 opacity-0 group-hover:opacity-100 transition-opacity">
        <CopyButton text={text} />
      </div>
      <pre className={clsx(
        'text-[11px] text-slate-400 font-mono overflow-x-auto overflow-y-auto whitespace-pre-wrap p-3 rounded bg-[#060d17] border border-[#1a2538]',
        maxHeight,
      )}>
        {text}
      </pre>
    </div>
  );
}

// ── Event detail renderers ─────────────────────────────────────────────────────

function LlmRequestDetail({ event }: { event: EventLogEntry }) {
  const p = event.payload ?? {};
  const systemPrompt = String(p['systemPrompt'] ?? '');
  const messages = (p['messages'] as string[]) ?? [];
  const tools = (p['tools'] as string[]) ?? [];

  return (
    <div className="space-y-3">
      {/* System Prompt */}
      {systemPrompt && (
        <div>
          <div className="flex items-center gap-1.5 mb-1">
            <FileText className="w-3 h-3 text-purple-400/60" />
            <span className="text-[10px] font-semibold text-purple-400/80 uppercase tracking-wider">System Prompt</span>
          </div>
          <div className="bg-purple-500/5 border border-purple-500/15 rounded p-3">
            <pre className="text-[11px] text-purple-300/80 font-mono whitespace-pre-wrap max-h-40 overflow-y-auto">
              {systemPrompt}
            </pre>
          </div>
        </div>
      )}

      {/* Conversation */}
      {messages.length > 0 && (
        <div>
          <div className="flex items-center gap-1.5 mb-1">
            <MessageSquare className="w-3 h-3 text-sky-400/60" />
            <span className="text-[10px] font-semibold text-sky-400/80 uppercase tracking-wider">
              Conversation ({messages.length} messages)
            </span>
          </div>
          <div className="space-y-1 max-h-60 overflow-y-auto">
            {messages.map((msg, i) => {
              const roleMatch = msg.match(/^\[(.*?)\]\s*/);
              const role = roleMatch ? roleMatch[1] : 'unknown';
              const content = roleMatch ? msg.slice(roleMatch[0].length) : msg;
              const isUser = role === 'user';
              const isTool = role === 'tool_call' || role === 'tool_result';
              return (
                <div
                  key={i}
                  className={clsx(
                    'rounded px-2.5 py-1.5 text-[11px] font-mono',
                    isUser ? 'bg-blue-500/8 border border-blue-500/15 text-blue-300/80' :
                    isTool ? 'bg-amber-500/8 border border-amber-500/15 text-amber-300/80' :
                    'bg-slate-700/20 border border-slate-600/15 text-slate-400',
                  )}
                >
                  <span className={clsx(
                    'text-[9px] font-bold uppercase mr-1.5',
                    isUser ? 'text-blue-400/60' : isTool ? 'text-amber-400/60' : 'text-slate-500',
                  )}>
                    {role}
                  </span>
                  <span className="whitespace-pre-wrap break-all">{content.length > 500 ? content.slice(0, 500) + '…' : content}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Tools */}
      {tools.length > 0 && (
        <div>
          <div className="flex items-center gap-1.5 mb-1">
            <Wrench className="w-3 h-3 text-blue-400/60" />
            <span className="text-[10px] font-semibold text-blue-400/80 uppercase tracking-wider">
              Available Tools ({tools.length})
            </span>
          </div>
          <div className="flex flex-wrap gap-1">
            {tools.map(t => (
              <span key={t} className="text-[10px] px-1.5 py-0.5 bg-blue-500/10 text-blue-400/70 rounded border border-blue-500/15 font-mono">
                {t}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function LlmResponseDetail({ event }: { event: EventLogEntry }) {
  const p = event.payload ?? {};
  const model = String(p['model'] ?? 'unknown');
  const provider = String(p['provider'] ?? '');
  const latencyMs = Number(p['latencyMs'] ?? 0);
  const inputTokens = Number(p['inputTokens'] ?? 0);
  const outputTokens = Number(p['outputTokens'] ?? 0);
  const responseText = String(p['responseText'] ?? '');
  const toolCalls = (p['toolCalls'] as Array<{ name: string; args: unknown }>) ?? [];
  const stopReason = String(p['stopReason'] ?? '');

  return (
    <div className="space-y-3">
      {/* Stats bar */}
      <div className="flex items-center gap-3 flex-wrap text-[10px]">
        <span className="flex items-center gap-1 text-purple-400/70">
          <Brain className="w-3 h-3" />
          {provider}/{model}
        </span>
        <span className="text-slate-500">
          {inputTokens.toLocaleString()} in / {outputTokens.toLocaleString()} out tokens
        </span>
        <span className="text-slate-500">
          <Clock className="w-2.5 h-2.5 inline mr-0.5" />{latencyMs}ms
        </span>
        {stopReason && stopReason !== 'unknown' && (
          <span className={clsx(
            'px-1.5 py-0.5 rounded border text-[9px] font-medium',
            stopReason === 'STOP' ? 'bg-green-500/10 text-green-400/70 border-green-500/15' :
            'bg-amber-500/10 text-amber-400/70 border-amber-500/15',
          )}>
            {stopReason}
          </span>
        )}
      </div>

      {/* Response text */}
      {responseText && (
        <div>
          <div className="flex items-center gap-1.5 mb-1">
            <MessageSquare className="w-3 h-3 text-green-400/60" />
            <span className="text-[10px] font-semibold text-green-400/80 uppercase tracking-wider">Response</span>
          </div>
          <div className="bg-green-500/5 border border-green-500/15 rounded p-3">
            <pre className="text-[11px] text-green-300/80 font-mono whitespace-pre-wrap max-h-60 overflow-y-auto">
              {responseText}
            </pre>
          </div>
        </div>
      )}

      {/* Tool calls from response */}
      {toolCalls.length > 0 && (
        <div>
          <div className="flex items-center gap-1.5 mb-1">
            <Code className="w-3 h-3 text-amber-400/60" />
            <span className="text-[10px] font-semibold text-amber-400/80 uppercase tracking-wider">
              Tool Calls ({toolCalls.length})
            </span>
          </div>
          <div className="space-y-1.5">
            {toolCalls.map((tc, i) => (
              <div key={i} className="bg-amber-500/5 border border-amber-500/15 rounded p-2.5">
                <span className="text-[11px] font-mono font-semibold text-amber-300">{tc.name}</span>
                <JsonBlock data={tc.args} maxHeight="max-h-32" />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ToolCallDetail({ event }: { event: EventLogEntry }) {
  const p = event.payload ?? {};
  const toolName = String(p['tool'] ?? 'unknown');
  const args = p['args'];

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Wrench className="w-3.5 h-3.5 text-blue-400" />
        <span className="text-xs font-mono font-semibold text-blue-300">{toolName}</span>
        <ArrowRight className="w-3 h-3 text-slate-600" />
        <span className="text-[10px] text-slate-500">Input Arguments</span>
      </div>
      {args && <JsonBlock data={args} />}
    </div>
  );
}

function ToolResultDetail({ event }: { event: EventLogEntry }) {
  const p = event.payload ?? {};
  const toolName = String(p['tool'] ?? 'unknown');
  const result = p['result'];

  let parsedResult = result;
  if (typeof result === 'string') {
    try { parsedResult = JSON.parse(result); } catch { parsedResult = result; }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Check className="w-3.5 h-3.5 text-green-400" />
        <span className="text-xs font-mono font-semibold text-green-300">{toolName}</span>
        <ArrowRight className="w-3 h-3 text-slate-600" />
        <span className="text-[10px] text-slate-500">Output Result</span>
      </div>
      {parsedResult && <JsonBlock data={parsedResult} />}
    </div>
  );
}

function BusinessEventDetail({ event }: { event: EventLogEntry }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Zap className="w-3.5 h-3.5 text-sky-400" />
        <span className="text-xs font-semibold text-sky-300">{event.type.replace(/_/g, ' ')}</span>
      </div>
      {event.payload && <JsonBlock data={event.payload} />}
    </div>
  );
}

// ── Event type icon/badge helpers ──────────────────────────────────────────────

function getEventIcon(type: string) {
  switch (type) {
    case 'LLM_REQUEST': return Brain;
    case 'LLM_RESPONSE': return Brain;
    case 'TOOL_CALL': return Wrench;
    case 'TOOL_RESULT': return Check;
    case 'SIGNAL_GENERATED':
    case 'SIGNAL_CONFIRMED': return TrendingUp;
    case 'ORDER_PLACED':
    case 'ORDER_FILLED':
    case 'POSITION_OPENED':
    case 'POSITION_CLOSED': return DollarSign;
    case 'STOP_HIT':
    case 'TRAILING_STOP_HIT':
    case 'RISK_REJECTED': return AlertTriangle;
    default: return CircleDot;
  }
}

const EVENT_BADGE_STYLE: Record<string, string> = {
  LLM_REQUEST:       'bg-purple-500/15 text-purple-400 border-purple-500/25',
  LLM_RESPONSE:      'bg-purple-500/15 text-purple-300 border-purple-500/25',
  TOOL_CALL:         'bg-blue-500/15 text-blue-400 border-blue-500/25',
  TOOL_RESULT:       'bg-blue-500/15 text-blue-300 border-blue-500/25',
  SIGNAL_GENERATED:  'bg-indigo-500/15 text-indigo-400 border-indigo-500/25',
  SIGNAL_CONFIRMED:  'bg-blue-500/15 text-blue-400 border-blue-500/25',
  ORDER_PLACED:      'bg-green-500/15 text-green-400 border-green-500/25',
  ORDER_FILLED:      'bg-green-500/15 text-green-300 border-green-500/25',
  POSITION_OPENED:   'bg-emerald-500/15 text-emerald-400 border-emerald-500/25',
  POSITION_CLOSED:   'bg-slate-500/15 text-slate-300 border-slate-500/25',
  RISK_APPROVED:     'bg-green-500/15 text-green-400 border-green-500/25',
  RISK_REJECTED:     'bg-red-500/15 text-red-400 border-red-500/25',
  STOP_HIT:          'bg-red-500/15 text-red-400 border-red-500/25',
  TRAILING_STOP_HIT: 'bg-red-500/15 text-red-300 border-red-500/25',
  TARGET_HIT:        'bg-sky-500/15 text-sky-400 border-sky-500/25',
};

const DEFAULT_BADGE = 'bg-slate-700/30 text-slate-400 border-slate-600/25';

// ── Single event row (expanded) ────────────────────────────────────────────────

function EventRow({ event }: { event: EventLogEntry }) {
  const [expanded, setExpanded] = useState(false);
  const Icon = getEventIcon(event.type);

  const summaryLine = useMemo(() => {
    const p = event.payload;
    if (!p) return '';
    switch (event.type) {
      case 'LLM_REQUEST': {
        const msgs = (p['messages'] as unknown[])?.length ?? 0;
        const tools = (p['tools'] as unknown[])?.length ?? 0;
        return `${msgs} messages${tools ? `, ${tools} tools` : ''}`;
      }
      case 'LLM_RESPONSE': {
        const model = String(p['model'] ?? '').split(':')[0];
        const tok = Number(p['inputTokens'] ?? 0) + Number(p['outputTokens'] ?? 0);
        const lat = Number(p['latencyMs'] ?? 0);
        const tc = (p['toolCalls'] as unknown[])?.length ?? 0;
        return `${model} · ${tok.toLocaleString()} tok · ${lat}ms${tc ? ` · ${tc} tool call${tc > 1 ? 's' : ''}` : ''}`;
      }
      case 'TOOL_CALL': return String(p['tool'] ?? '');
      case 'TOOL_RESULT': {
        const result = String(p['result'] ?? '');
        return `${String(p['tool'] ?? '')} → ${result.length > 80 ? result.slice(0, 80) + '…' : result}`;
      }
      default: {
        const s = JSON.stringify(p);
        return s.length > 100 ? s.slice(0, 100) + '…' : s;
      }
    }
  }, [event]);

  return (
    <div className="group">
      <button
        onClick={() => setExpanded(!expanded)}
        className={clsx(
          'w-full text-left flex items-start gap-2 px-3 py-2 rounded-lg transition-all',
          expanded
            ? 'bg-[#0c1525] border border-[#1e2d45]'
            : 'hover:bg-[#0a1320] border border-transparent',
        )}
      >
        {/* Icon */}
        <Icon className={clsx('w-3.5 h-3.5 mt-0.5 shrink-0',
          event.type.startsWith('LLM') ? 'text-purple-400/70' :
          event.type.startsWith('TOOL') ? 'text-blue-400/70' :
          'text-slate-500',
        )} />

        {/* Content */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={clsx(
              'text-[10px] font-semibold px-1.5 py-0.5 rounded border',
              EVENT_BADGE_STYLE[event.type] ?? DEFAULT_BADGE,
            )}>
              {event.type.replace(/_/g, ' ')}
            </span>
            <span className="text-[10px] text-slate-500 truncate flex-1">{summaryLine}</span>
            <span className="text-[10px] text-slate-600 font-mono shrink-0">
              {format(new Date(event.createdAt), 'HH:mm:ss.SSS')}
            </span>
            <span className="text-slate-700">
              {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            </span>
          </div>
        </div>
      </button>

      {/* Expanded detail */}
      {expanded && (
        <div className="ml-6 mt-1 mb-2 pl-3 border-l-2 border-[#1e2d45]">
          {event.type === 'LLM_REQUEST' && <LlmRequestDetail event={event} />}
          {event.type === 'LLM_RESPONSE' && <LlmResponseDetail event={event} />}
          {event.type === 'TOOL_CALL' && <ToolCallDetail event={event} />}
          {event.type === 'TOOL_RESULT' && <ToolResultDetail event={event} />}
          {!['LLM_REQUEST', 'LLM_RESPONSE', 'TOOL_CALL', 'TOOL_RESULT'].includes(event.type) && (
            <BusinessEventDetail event={event} />
          )}
        </div>
      )}
    </div>
  );
}

// ── Log entry row ──────────────────────────────────────────────────────────────

function LogRow({ log }: { log: LogEntry }) {
  return (
    <div className="flex items-start gap-2 px-3 py-1.5 text-[11px]">
      <TerminalIcon className={clsx('w-3 h-3 mt-0.5 shrink-0',
        log.level === 'ERROR' ? 'text-red-400' :
        log.level === 'WARN' ? 'text-amber-400' :
        log.level === 'DEBUG' ? 'text-slate-600' :
        'text-slate-500',
      )} />
      <span className={clsx('font-mono',
        log.level === 'ERROR' ? 'text-red-400/80' :
        log.level === 'WARN' ? 'text-amber-400/80' :
        log.level === 'DEBUG' ? 'text-slate-600' :
        'text-slate-400',
      )}>
        {log.message}
      </span>
      <span className="text-[9px] text-slate-600 font-mono ml-auto shrink-0">
        {format(new Date(log.createdAt), 'HH:mm:ss')}
      </span>
    </div>
  );
}

// ── Turn component ─────────────────────────────────────────────────────────────

function TurnBlock({ turn, index, isLast }: { turn: Turn; index: number; isLast: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const agentColor = AGENT_TEXT[turn.agent] ?? 'text-slate-400';

  const llmRequests = turn.events.filter(e => e.type === 'LLM_REQUEST');
  const llmResponses = turn.events.filter(e => e.type === 'LLM_RESPONSE');
  const toolCalls = turn.events.filter(e => e.type === 'TOOL_CALL');
  const toolResults = turn.events.filter(e => e.type === 'TOOL_RESULT');
  const businessEvents = turn.events.filter(e =>
    !['LLM_REQUEST', 'LLM_RESPONSE', 'TOOL_CALL', 'TOOL_RESULT'].includes(e.type),
  );

  const durationMs = turn.endTime.getTime() - turn.startTime.getTime();

  return (
    <div className="flex gap-3">
      {/* Left: timeline connector */}
      <div className="flex flex-col items-center flex-shrink-0 w-7">
        {/* Step number */}
        <div
          className="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold border-2 shrink-0"
          style={{
            borderColor: turn.layerHex,
            backgroundColor: `${turn.layerHex}20`,
            color: turn.layerHex,
          }}
        >
          {index + 1}
        </div>
        {!isLast && (
          <div
            className="w-px flex-1 mt-1"
            style={{ backgroundColor: `${turn.layerHex}25`, minHeight: '20px' }}
          />
        )}
      </div>

      {/* Right: turn content */}
      <div className="flex-1 pb-4 min-w-0">
        {/* Turn header */}
        <button
          onClick={() => setExpanded(!expanded)}
          className={clsx(
            'w-full text-left rounded-lg border px-3 py-2.5 transition-all',
            expanded
              ? 'bg-[#0c1525] border-[#1e2d45]'
              : 'bg-[#080f1a] border-[#161f30] hover:border-[#1e2d45] hover:bg-[#0a1320]',
          )}
        >
          <div className="flex items-center gap-2 flex-wrap">
            {/* Layer badge */}
            <span
              className="text-[10px] font-semibold px-1.5 py-0.5 rounded border"
              style={{
                color: turn.layerHex,
                borderColor: `${turn.layerHex}40`,
                backgroundColor: `${turn.layerHex}10`,
              }}
            >
              {turn.layer}
            </span>

            {/* Agent name */}
            <span className={clsx('text-xs font-semibold', agentColor)}>
              {turn.agent.replace(/_/g, ' ')}
            </span>

            {/* Quick stats */}
            <div className="flex items-center gap-2 ml-auto text-[10px] text-slate-600">
              {llmRequests.length > 0 && (
                <span className="flex items-center gap-0.5 text-purple-400/50">
                  <Brain className="w-2.5 h-2.5" />
                  {llmRequests.length}
                </span>
              )}
              {toolCalls.length > 0 && (
                <span className="flex items-center gap-0.5 text-blue-400/50">
                  <Wrench className="w-2.5 h-2.5" />
                  {toolCalls.length}
                </span>
              )}
              {businessEvents.length > 0 && (
                <span className="flex items-center gap-0.5 text-sky-400/50">
                  <Zap className="w-2.5 h-2.5" />
                  {businessEvents.length}
                </span>
              )}
              {turn.logs.length > 0 && (
                <span className="flex items-center gap-0.5 text-slate-500">
                  <TerminalIcon className="w-2.5 h-2.5" />
                  {turn.logs.length}
                </span>
              )}
              {durationMs > 0 && (
                <span className="text-slate-600">
                  <Clock className="w-2.5 h-2.5 inline mr-0.5" />{fmtDuration(durationMs)}
                </span>
              )}
              <span className="font-mono text-slate-600">{format(turn.startTime, 'HH:mm:ss')}</span>
              <span className="text-slate-700">
                {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              </span>
            </div>
          </div>

          {/* Collapsed summary */}
          {!expanded && (
            <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
              {businessEvents.slice(0, 3).map(ev => (
                <span
                  key={ev.id}
                  className={clsx(
                    'inline-flex items-center gap-1 text-[9px] px-1.5 py-0.5 rounded border font-medium',
                    EVENT_BADGE_STYLE[ev.type] ?? DEFAULT_BADGE,
                  )}
                >
                  {ev.type.replace(/_/g, ' ')}
                </span>
              ))}
              {llmResponses.length > 0 && (() => {
                const resp = llmResponses[0]!;
                const p = resp.payload ?? {};
                const model = String(p['model'] ?? '').split('/').pop()?.split(':')[0] ?? '';
                const tok = Number(p['inputTokens'] ?? 0) + Number(p['outputTokens'] ?? 0);
                return (
                  <span className="text-[9px] text-purple-400/50">
                    {model} · {tok.toLocaleString()} tok
                  </span>
                );
              })()}
              {toolCalls.length > 0 && (
                <span className="text-[9px] text-blue-400/50">
                  {toolCalls.map(tc => String(tc.payload?.['tool'] ?? '')).filter(Boolean).join(', ')}
                </span>
              )}
            </div>
          )}
        </button>

        {/* Expanded: all events in order */}
        {expanded && (
          <div className="mt-2 space-y-0.5">
            {/* Interleave events and logs in chronological order */}
            {(() => {
              const items: Array<{ time: number; ev?: EventLogEntry; log?: LogEntry }> = [
                ...turn.events.map(ev => ({ time: new Date(ev.createdAt).getTime(), ev })),
                ...turn.logs.map(log => ({ time: new Date(log.createdAt).getTime(), log })),
              ].sort((a, b) => a.time - b.time);

              return items.map((item, i) => {
                if (item.ev) return <EventRow key={`ev-${item.ev.id}`} event={item.ev} />;
                if (item.log) return <LogRow key={`log-${item.log.id}`} log={item.log} />;
                return null;
              });
            })()}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Cycle card (left sidebar) ──────────────────────────────────────────────────

function CycleCard({
  trace,
  isSelected,
  onClick,
}: {
  trace: CycleTrace;
  isSelected: boolean;
  onClick: () => void;
}) {
  const isUncycled = trace.cycleId.startsWith('uncycled-');

  return (
    <button
      onClick={onClick}
      className={clsx(
        'w-full text-left rounded-lg border px-3 py-2.5 transition-all',
        isSelected
          ? 'border-sky-500/40 bg-sky-500/5'
          : 'border-[#1e2d45] bg-[#0f1929] hover:border-slate-600',
      )}
    >
      <div className="flex items-start gap-2">
        <RefreshCw className={clsx(
          'w-3.5 h-3.5 mt-0.5 shrink-0',
          isSelected ? 'text-sky-400' : 'text-slate-500',
        )} />
        <div className="flex-1 min-w-0">
          {/* Cycle ID + time */}
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono text-slate-300 truncate">
              {isUncycled ? 'Uncycled events' : `Cycle ${trace.cycleId.slice(0, 8)}`}
            </span>
            <span className="text-[10px] text-slate-600 ml-auto shrink-0">
              {format(trace.startTime, 'HH:mm')}
            </span>
          </div>

          {/* Layers path */}
          {trace.layers.length > 0 && (
            <div className="flex items-center gap-0.5 mt-0.5 flex-wrap">
              {trace.layers.slice(0, 4).map((layer, i) => (
                <span key={layer} className="flex items-center gap-0.5">
                  <span
                    className="text-[8px] font-medium px-1 py-0 rounded"
                    style={{
                      color: LAYER_HEX[layer] ?? '#94a3b8',
                      backgroundColor: `${LAYER_HEX[layer] ?? '#94a3b8'}12`,
                    }}
                  >
                    {layer}
                  </span>
                  {i < Math.min(trace.layers.length, 4) - 1 && (
                    <span className="text-slate-700 text-[8px]">→</span>
                  )}
                </span>
              ))}
              {trace.layers.length > 4 && (
                <span className="text-[8px] text-slate-600">+{trace.layers.length - 4}</span>
              )}
            </div>
          )}

          {/* Stats */}
          <div className="flex items-center gap-2 mt-1 text-[10px] text-slate-600">
            <span>{trace.turns.length} turns</span>
            <span>·</span>
            <span className="flex items-center gap-0.5">
              <Brain className="w-2.5 h-2.5 text-purple-400/40" />
              {trace.llmCalls}
            </span>
            <span className="flex items-center gap-0.5">
              <Wrench className="w-2.5 h-2.5 text-blue-400/40" />
              {trace.toolCalls}
            </span>
            <span>·</span>
            <span>{fmtDuration(trace.durationMs)}</span>
          </div>
        </div>
      </div>
    </button>
  );
}

// ── Cycle detail view ──────────────────────────────────────────────────────────

function CycleDetail({ trace }: { trace: CycleTrace }) {
  const isUncycled = trace.cycleId.startsWith('uncycled-');

  const totalTokens = useMemo(() => {
    let input = 0, output = 0;
    for (const t of trace.turns) {
      for (const ev of t.events) {
        if (ev.type === 'LLM_RESPONSE') {
          input += Number(ev.payload?.['inputTokens'] ?? 0);
          output += Number(ev.payload?.['outputTokens'] ?? 0);
        }
      }
    }
    return { input, output, total: input + output };
  }, [trace]);

  return (
    <div className="space-y-4">
      {/* Cycle header */}
      <div className="bg-[#0f1929] border border-[#1e2d45] rounded-lg px-4 py-3">
        <div className="flex items-start gap-3 flex-wrap">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <RefreshCw className="w-4 h-4 text-sky-400" />
              <span className="text-sm font-semibold text-slate-200 font-mono">
                {isUncycled ? 'Uncycled Events' : `Cycle ${trace.cycleId.slice(0, 12)}`}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              {format(trace.startTime, 'HH:mm:ss')} → {format(trace.endTime, 'HH:mm:ss')}
              {' '}· {format(trace.startTime, 'MMM d, yyyy')}
            </p>
          </div>

          {/* Stats */}
          <div className="flex items-center gap-4 text-xs text-slate-500 flex-wrap">
            <span>
              <span className="text-slate-300 font-medium">{trace.turns.length}</span> turns
            </span>
            <span>
              <span className="text-purple-400/70 font-medium">{trace.llmCalls}</span> LLM calls
            </span>
            <span>
              <span className="text-blue-400/70 font-medium">{trace.toolCalls}</span> tool calls
            </span>
            <span>
              <span className="text-slate-300 font-medium">{totalTokens.total.toLocaleString()}</span> tokens
            </span>
            <span className="flex items-center gap-1">
              <Clock className="w-3 h-3" />
              <span className="text-slate-300 font-medium">{fmtDuration(trace.durationMs)}</span>
            </span>
          </div>
        </div>

        {/* Agent chips */}
        {trace.agents.length > 0 && (
          <div className="flex items-center gap-1.5 mt-2 flex-wrap">
            <span className="text-[10px] text-slate-600">agents:</span>
            {trace.agents.map(a => (
              <span key={a} className={clsx('text-[10px] font-medium', AGENT_TEXT[a] ?? 'text-slate-400')}>
                {a.replace(/_/g, ' ')}
              </span>
            ))}
          </div>
        )}

        {/* Layer path */}
        {trace.layers.length > 0 && (
          <div className="flex items-center gap-1 mt-1.5 flex-wrap">
            {trace.layers.map((layer, i) => (
              <span key={layer} className="flex items-center gap-1">
                <span
                  className="text-[10px] font-medium px-1.5 py-0.5 rounded"
                  style={{
                    color: LAYER_HEX[layer] ?? '#94a3b8',
                    backgroundColor: `${LAYER_HEX[layer] ?? '#94a3b8'}12`,
                  }}
                >
                  {layer}
                </span>
                {i < trace.layers.length - 1 && (
                  <span className="text-slate-700 text-xs">→</span>
                )}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Turn timeline */}
      {trace.turns.length === 0 ? (
        <div className="text-center py-8 text-slate-500 text-sm">No turns to display</div>
      ) : (
        <div className="space-y-0">
          {trace.turns.map((turn, i) => (
            <TurnBlock
              key={`${turn.agent}-${i}`}
              turn={turn}
              index={i}
              isLast={i === trace.turns.length - 1}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ── Empty state ────────────────────────────────────────────────────────────────

function EmptyState() {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <Layers className="w-10 h-10 text-slate-700 mb-3" />
      <p className="text-sm font-medium text-slate-400 mb-1">No traces yet</p>
      <p className="text-xs text-slate-600 max-w-xs">
        Once agents start processing, each cycle will appear here with all steps, turns, LLM inputs/outputs, tool calls, and results.
      </p>
    </div>
  );
}

// ── Main Page ──────────────────────────────────────────────────────────────────

export default function TracePage() {
  const [selectedCycleId, setSelectedCycleId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [agentFilter, setAgentFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');

  const { data: eventsData, isLoading: eventsLoading } = useQuery({
    queryKey: ['trace-events'],
    queryFn: () => gql<{ eventLog: EventLogEntry[] }>(EVENT_LOG_QUERY, { limit: 1000 }),
    refetchInterval: 5000,
  });

  const { data: logsData, isLoading: logsLoading } = useQuery({
    queryKey: ['trace-logs'],
    queryFn: () => gql<{ agentLogs: LogEntry[] }>(AGENT_LOGS_QUERY, { limit: 500 }),
    refetchInterval: 5000,
  });

  const events = eventsData?.eventLog ?? [];
  const logs = logsData?.agentLogs ?? [];

  const allTraces = useMemo(() => buildCycleTraces(events, logs), [events, logs]);

  // Unique agent names for filter dropdown
  const allAgents = useMemo(() => {
    const set = new Set<string>();
    for (const t of allTraces) for (const a of t.agents) set.add(a);
    return Array.from(set).sort();
  }, [allTraces]);

  // Apply filters
  const filtered = useMemo(() => {
    let result = allTraces;

    if (agentFilter !== 'all') {
      result = result.filter(t => t.agents.includes(agentFilter));
    }

    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter(t =>
        t.cycleId.toLowerCase().includes(q) ||
        t.agents.some(a => a.toLowerCase().includes(q)) ||
        t.layers.some(l => l.toLowerCase().includes(q)),
      );
    }

    return result;
  }, [allTraces, agentFilter, search]);

  const selectedTrace = filtered.find(t => t.cycleId === selectedCycleId) ?? filtered[0] ?? null;

  const isLoading = eventsLoading || logsLoading;

  return (
    <div className="space-y-4">
      {/* Page header */}
      <div className="flex items-center gap-3 flex-wrap">
        <h1 className="text-2xl font-bold text-slate-100">Trace</h1>
        <span className="text-sm text-slate-500">
          {allTraces.length} cycle{allTraces.length !== 1 ? 's' : ''}
          {' · '}{events.length} events
        </span>
        {isLoading && <RefreshCw className="w-4 h-4 text-slate-600 animate-spin" />}
      </div>

      {allTraces.length === 0 && !isLoading ? (
        <EmptyState />
      ) : (
        <div className="flex gap-4 items-start">
          {/* Left sidebar: cycle list */}
          <div className="w-72 flex-shrink-0 space-y-2">
            {/* Search */}
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-500" />
              <input
                type="text"
                placeholder="Search cycles…"
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="w-full pl-8 pr-3 py-2 text-xs bg-[#0f1929] border border-[#1e2d45] rounded-lg text-slate-300 placeholder-slate-600 focus:outline-none focus:border-sky-500/50"
              />
            </div>

            {/* Agent filter */}
            <div className="relative">
              <Filter className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-slate-500" />
              <select
                value={agentFilter}
                onChange={e => setAgentFilter(e.target.value)}
                className="w-full pl-7 pr-3 py-1.5 text-xs bg-[#0f1929] border border-[#1e2d45] rounded-lg text-slate-300 focus:outline-none focus:border-sky-500/50 appearance-none cursor-pointer"
              >
                <option value="all">All agents</option>
                {allAgents.map(a => (
                  <option key={a} value={a}>{a.replace(/_/g, ' ')}</option>
                ))}
              </select>
            </div>

            {/* Cycle list */}
            <div className="space-y-1.5 max-h-[calc(100vh-250px)] overflow-y-auto pr-1">
              {filtered.map(t => (
                <CycleCard
                  key={t.cycleId}
                  trace={t}
                  isSelected={t.cycleId === selectedTrace?.cycleId}
                  onClick={() => setSelectedCycleId(t.cycleId)}
                />
              ))}
              {filtered.length === 0 && (
                <div className="text-center py-6 text-slate-600 text-xs">No matching cycles</div>
              )}
            </div>
          </div>

          {/* Right: cycle detail */}
          <div className="flex-1 min-w-0 max-h-[calc(100vh-200px)] overflow-y-auto pr-1">
            {selectedTrace ? (
              <CycleDetail key={selectedTrace.cycleId} trace={selectedTrace} />
            ) : (
              <div className="text-center py-12 text-slate-500 text-sm">
                Select a cycle to view the trace
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
