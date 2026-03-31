'use client';

import { useEffect, useState } from 'react';
import { gql } from '../../lib/graphql';
import { CYCLE_DEBRIEFS_QUERY, CYCLE_DEBRIEF_DETAIL_QUERY } from '../../lib/queries';
import {
  BookOpen, Clock, Cpu, Zap, AlertTriangle, ChevronRight,
  TrendingUp, Globe, BarChart3, Search, Target, Shield,
  Play, Eye, GraduationCap, Sunrise,
} from 'lucide-react';
import { clsx } from 'clsx';
import Markdown from 'react-markdown';

// ── Types ────────────────────────────────────────────────────────────────────

interface DebriefSummary {
  id: string;
  cycleId: string;
  cycleNumber: number;
  marketPhase: string;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  llmCallCount: number;
  toolCallCount: number;
  totalTokens: number;
  agentsActive: number;
  errorsCount: number;
  createdAt: string;
}

interface AgentSection {
  agentName: string;
  status: 'ran' | 'skipped' | 'error' | 'no_output';
  summary: string | null;
  toolResults: Array<{ tool: string; result: string }>;
}

interface DebriefDetail extends DebriefSummary {
  gameplan: Record<string, unknown> | null;
  overnightIntel: AgentSection[] | null;
  macroView: AgentSection[] | null;
  sectorView: AgentSection[] | null;
  scannerResults: { agents: AgentSection[]; watchlist: WatchlistItem[] } | null;
  technicalView: AgentSection[] | null;
  researchView: AgentSection[] | null;
  goalProposals: { agents: AgentSection[]; activeGoals: GoalItem[] } | null;
  riskView: AgentSection[] | null;
  executionView: AgentSection[] | null;
  monitoringView: { agents: AgentSection[]; watchlist: WatchlistItem[] } | null;
  learningView: { agents: AgentSection[]; lessonsThisCycle: LessonItem[] } | null;
}

interface WatchlistItem {
  symbol: string;
  exchange: string;
  thesis: string;
  entryTrigger: string;
  entryPrice: number | null;
  stopPrice: number | null;
  targetPrice: number | null;
  priority: string;
}

interface GoalItem {
  id: string;
  description: string;
  thesis: string;
  status: string;
  symbols: string[];
}

interface LessonItem {
  category: string;
  lesson: string;
  confidence: number;
}

// ── Desk Config ──────────────────────────────────────────────────────────────

const DESKS = [
  { key: 'gameplan',       label: 'Strategist',    subtitle: 'Daily Gameplan',       icon: Target,         color: 'sky' },
  { key: 'overnightIntel', label: 'Night Watch',   subtitle: 'Overnight Intel',      icon: Sunrise,        color: 'indigo' },
  { key: 'macroView',      label: 'Economist',     subtitle: 'Macro Analysis',       icon: Globe,          color: 'emerald' },
  { key: 'sectorView',     label: 'Flow Tracker',  subtitle: 'Sector Rotation',      icon: TrendingUp,     color: 'violet' },
  { key: 'monitoringView', label: 'Screener',      subtitle: 'Scanner & Watchlist',  icon: Search,         color: 'amber' },
  { key: 'technicalView',  label: 'Chart Reader',  subtitle: 'Technical Analysis',   icon: BarChart3,      color: 'pink' },
  { key: 'researchView',   label: 'Research',      subtitle: 'Fundamentals & News',  icon: BookOpen,       color: 'cyan' },
  { key: 'goalProposals',  label: 'Idea Generator',subtitle: 'Goal Proposals',       icon: Target,         color: 'orange' },
  { key: 'riskView',       label: 'Risk Desk',     subtitle: 'Risk Management',      icon: Shield,         color: 'red' },
  { key: 'executionView',  label: 'Execution',     subtitle: 'Orders & Fills',       icon: Play,           color: 'green' },
  { key: 'learningView',   label: 'Coach',         subtitle: 'Learning & Review',    icon: GraduationCap,  color: 'yellow' },
] as const;

const PHASE_COLORS: Record<string, string> = {
  CLOSED:            'text-slate-400 bg-slate-400/10',
  PRE_MARKET_PREP:   'text-amber-400 bg-amber-400/10',
  MARKET_OPEN:       'text-emerald-400 bg-emerald-400/10',
  INTRADAY_NORMAL:   'text-sky-400 bg-sky-400/10',
  INTRADAY_VOLATILE: 'text-orange-400 bg-orange-400/10',
  MARKET_CRISIS:     'text-red-400 bg-red-400/10',
  POWER_HOUR:        'text-violet-400 bg-violet-400/10',
  MARKET_CLOSE:      'text-slate-400 bg-slate-400/10',
  POST_MARKET:       'text-indigo-400 bg-indigo-400/10',
};

// ── Helpers ──────────────────────────────────────────────────────────────────

function formatTime(iso: string) {
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatDuration(ms: number) {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

function getAgentSummary(sections: AgentSection[] | null | undefined): string | null {
  if (!sections || sections.length === 0) return null;
  for (const s of sections) {
    if (s.summary) return s.summary;
  }
  return null;
}

function getAgentStatus(sections: AgentSection[] | null | undefined): 'ran' | 'no_output' | 'error' {
  if (!sections || sections.length === 0) return 'no_output';
  if (sections.some(s => s.status === 'error')) return 'error';
  if (sections.some(s => s.status === 'ran')) return 'ran';
  return 'no_output';
}

// ── Components ───────────────────────────────────────────────────────────────

function StatBadge({ icon: Icon, value, label }: { icon: typeof Cpu; value: number; label: string }) {
  return (
    <div className="flex items-center gap-1.5 text-xs text-slate-400">
      <Icon size={12} />
      <span className="font-mono text-slate-200">{value.toLocaleString()}</span>
      <span>{label}</span>
    </div>
  );
}

function GameplanCard({ data }: { data: Record<string, unknown> | null }) {
  if (!data) return <p className="text-slate-500 text-sm italic">No gameplan generated this cycle.</p>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <span className={clsx('px-2 py-0.5 rounded text-xs font-medium',
          data.marketBias === 'BULLISH' ? 'bg-emerald-500/20 text-emerald-400' :
          data.marketBias === 'BEARISH' ? 'bg-red-500/20 text-red-400' :
          'bg-slate-500/20 text-slate-300'
        )}>
          {String(data.marketBias ?? 'N/A')}
        </span>
        <span className={clsx('px-2 py-0.5 rounded text-xs font-medium',
          data.riskTolerance === 'HIGH' ? 'bg-red-500/20 text-red-400' :
          data.riskTolerance === 'LOW' ? 'bg-amber-500/20 text-amber-400' :
          'bg-slate-500/20 text-slate-300'
        )}>
          Risk: {String(data.riskTolerance ?? 'N/A')}
        </span>
        <span className="px-2 py-0.5 rounded text-xs font-medium bg-sky-500/20 text-sky-400">
          Max {String(data.maxNewPositions ?? 0)} new positions
        </span>
      </div>
      {Array.isArray(data.sectorFocus) && data.sectorFocus.length > 0 && (
        <p className="text-sm text-slate-300">
          <span className="text-slate-500">Focus:</span> {data.sectorFocus.join(', ')}
        </p>
      )}
      {Array.isArray(data.avoidSectors) && data.avoidSectors.length > 0 && (
        <p className="text-sm text-slate-300">
          <span className="text-slate-500">Avoid:</span> {data.avoidSectors.join(', ')}
        </p>
      )}
      {data.notes && <MdContent text={String(data.notes)} />}
    </div>
  );
}

function MdContent({ text }: { text: string }) {
  return (
    <div className="prose-debrief text-sm text-slate-300 leading-relaxed">
      <Markdown
        components={{
          h1: ({ children }) => <h3 className="text-base font-semibold text-slate-100 mt-3 mb-1">{children}</h3>,
          h2: ({ children }) => <h4 className="text-sm font-semibold text-slate-200 mt-2.5 mb-1">{children}</h4>,
          h3: ({ children }) => <h5 className="text-sm font-medium text-slate-200 mt-2 mb-0.5">{children}</h5>,
          p:  ({ children }) => <p className="mb-1.5 text-slate-300">{children}</p>,
          ul: ({ children }) => <ul className="list-disc list-inside mb-1.5 space-y-0.5 text-slate-300">{children}</ul>,
          ol: ({ children }) => <ol className="list-decimal list-inside mb-1.5 space-y-0.5 text-slate-300">{children}</ol>,
          li: ({ children }) => <li className="text-slate-300">{children}</li>,
          strong: ({ children }) => <strong className="font-semibold text-slate-100">{children}</strong>,
          em: ({ children }) => <em className="text-slate-400 italic">{children}</em>,
          code: ({ children }) => <code className="px-1 py-0.5 rounded bg-[#0a1020] text-sky-400 text-xs font-mono">{children}</code>,
          pre: ({ children }) => <pre className="p-2 rounded bg-[#0a1020] text-xs overflow-x-auto mb-1.5">{children}</pre>,
          blockquote: ({ children }) => <blockquote className="border-l-2 border-sky-500/30 pl-3 my-1.5 text-slate-400 italic">{children}</blockquote>,
          hr: () => <hr className="border-[#1e2d45] my-2" />,
          table: ({ children }) => <table className="w-full text-xs border-collapse my-1.5">{children}</table>,
          th: ({ children }) => <th className="text-left py-1 px-2 border-b border-[#1e2d45] text-slate-400 font-medium">{children}</th>,
          td: ({ children }) => <td className="py-1 px-2 border-b border-[#1e2d45]/50 text-slate-300">{children}</td>,
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}

function AgentSectionCard({ sections, showToolResults = false }: { sections: AgentSection[] | null | undefined; showToolResults?: boolean }) {
  const summary = getAgentSummary(sections);
  const status = getAgentStatus(sections);

  if (status === 'no_output') {
    return <p className="text-slate-500 text-sm italic">No output this cycle.</p>;
  }

  return (
    <div className="space-y-2">
      {status === 'error' && (
        <div className="flex items-center gap-1.5 text-xs text-red-400">
          <AlertTriangle size={12} /> Errors occurred during this agent's run
        </div>
      )}
      {summary && <MdContent text={summary} />}
      {showToolResults && sections?.map((s, i) =>
        s.toolResults.length > 0 && (
          <div key={i} className="mt-2 space-y-1">
            {s.toolResults.map((tr, j) => (
              <details key={j} className="text-xs">
                <summary className="text-slate-500 cursor-pointer hover:text-slate-300">
                  Tool: {tr.tool}
                </summary>
                <pre className="mt-1 p-2 bg-[#0a1020] rounded text-slate-400 overflow-x-auto text-[11px]">
                  {tr.result.slice(0, 500)}
                </pre>
              </details>
            ))}
          </div>
        )
      )}
    </div>
  );
}

function WatchlistCard({ items }: { items: WatchlistItem[] | undefined }) {
  if (!items || items.length === 0) return <p className="text-slate-500 text-sm italic">No watchlist entries.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-slate-500 border-b border-[#1e2d45]">
            <th className="text-left py-1.5 pr-3">Symbol</th>
            <th className="text-left py-1.5 pr-3">Trigger</th>
            <th className="text-right py-1.5 pr-3">Entry</th>
            <th className="text-right py-1.5 pr-3">Stop</th>
            <th className="text-right py-1.5 pr-3">Target</th>
            <th className="text-left py-1.5">Priority</th>
          </tr>
        </thead>
        <tbody>
          {items.slice(0, 10).map((w, i) => (
            <tr key={i} className="border-b border-[#1e2d45]/50 text-slate-300">
              <td className="py-1.5 pr-3 font-mono font-medium text-slate-200">{w.symbol}</td>
              <td className="py-1.5 pr-3">{w.entryTrigger}</td>
              <td className="py-1.5 pr-3 text-right font-mono">{w.entryPrice?.toFixed(2) ?? '—'}</td>
              <td className="py-1.5 pr-3 text-right font-mono text-red-400">{w.stopPrice?.toFixed(2) ?? '—'}</td>
              <td className="py-1.5 pr-3 text-right font-mono text-emerald-400">{w.targetPrice?.toFixed(2) ?? '—'}</td>
              <td className={clsx('py-1.5', w.priority === 'HIGH' ? 'text-amber-400' : 'text-slate-500')}>{w.priority}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function GoalsCard({ data }: { data: { agents: AgentSection[]; activeGoals: GoalItem[] } | null }) {
  if (!data) return <p className="text-slate-500 text-sm italic">No goal activity this cycle.</p>;
  return (
    <div className="space-y-3">
      <AgentSectionCard sections={data.agents} />
      {data.activeGoals.length > 0 && (
        <div className="space-y-2 mt-2">
          <p className="text-xs text-slate-500 uppercase tracking-wider">Active Goals</p>
          {data.activeGoals.map(g => (
            <div key={g.id} className="p-2 rounded bg-[#0a1020] text-sm">
              <div className="flex items-center gap-2">
                <span className={clsx('px-1.5 py-0.5 rounded text-[10px] font-medium',
                  g.status === 'ACTIVE' ? 'bg-emerald-500/20 text-emerald-400' :
                  g.status === 'PROPOSED' ? 'bg-amber-500/20 text-amber-400' :
                  'bg-slate-500/20 text-slate-400'
                )}>{g.status}</span>
                <span className="font-mono text-xs text-sky-400">{g.symbols.join(', ')}</span>
              </div>
              <div className="mt-1"><MdContent text={g.description ?? ''} /></div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function LearningCard({ data }: { data: { agents: AgentSection[]; lessonsThisCycle: LessonItem[] } | null }) {
  if (!data) return <p className="text-slate-500 text-sm italic">No learning activity this cycle.</p>;
  return (
    <div className="space-y-3">
      <AgentSectionCard sections={data.agents} />
      {data.lessonsThisCycle.length > 0 && (
        <div className="space-y-2 mt-2">
          <p className="text-xs text-slate-500 uppercase tracking-wider">Lessons</p>
          {data.lessonsThisCycle.map((l, i) => (
            <div key={i} className="p-2 rounded bg-[#0a1020] text-sm flex gap-3">
              <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-violet-500/20 text-violet-400 self-start">
                {l.category}
              </span>
              <div className="flex-1"><MdContent text={l.lesson} /></div>
              <span className="text-xs text-slate-500 self-start">{(l.confidence * 100).toFixed(0)}%</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function DeskSection({ desk, detail }: { desk: typeof DESKS[number]; detail: DebriefDetail }) {
  const [expanded, setExpanded] = useState(desk.key === 'gameplan');
  const data = detail[desk.key as keyof DebriefDetail];

  const status = desk.key === 'gameplan'
    ? (data ? 'ran' : 'no_output')
    : desk.key === 'monitoringView' || desk.key === 'goalProposals' || desk.key === 'learningView'
      ? getAgentStatus((data as { agents?: AgentSection[] })?.agents ?? null)
      : getAgentStatus(data as AgentSection[] | null);

  return (
    <div className="border border-[#1e2d45] rounded-lg overflow-hidden">
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center gap-3 px-4 py-3 hover:bg-white/[0.02] transition-colors"
      >
        <desk.icon size={16} className={`text-${desk.color}-400`} />
        <div className="flex-1 text-left">
          <span className="text-sm font-medium text-slate-200">{desk.label}</span>
          <span className="text-xs text-slate-500 ml-2">{desk.subtitle}</span>
        </div>
        <span className={clsx('px-1.5 py-0.5 rounded text-[10px] font-medium',
          status === 'ran' ? 'bg-emerald-500/20 text-emerald-400' :
          status === 'error' ? 'bg-red-500/20 text-red-400' :
          'bg-slate-500/20 text-slate-500'
        )}>
          {status === 'ran' ? 'Active' : status === 'error' ? 'Error' : 'Idle'}
        </span>
        <ChevronRight size={14} className={clsx('text-slate-500 transition-transform', expanded && 'rotate-90')} />
      </button>

      {expanded && (
        <div className="px-4 pb-4 border-t border-[#1e2d45]">
          <div className="pt-3">
            {desk.key === 'gameplan' && <GameplanCard data={data as Record<string, unknown> | null} />}
            {desk.key === 'monitoringView' && (
              <div className="space-y-3">
                <WatchlistCard items={(data as { watchlist?: WatchlistItem[] })?.watchlist} />
              </div>
            )}
            {desk.key === 'goalProposals' && <GoalsCard data={data as { agents: AgentSection[]; activeGoals: GoalItem[] } | null} />}
            {desk.key === 'learningView' && <LearningCard data={data as { agents: AgentSection[]; lessonsThisCycle: LessonItem[] } | null} />}
            {desk.key === 'technicalView' && <AgentSectionCard sections={data as AgentSection[] | null} showToolResults />}
            {!['gameplan', 'monitoringView', 'goalProposals', 'learningView', 'technicalView'].includes(desk.key) && (
              <AgentSectionCard sections={data as AgentSection[] | null} />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Main Page ────────────────────────────────────────────────────────────────

export default function DebriefPage() {
  const [debriefs, setDebriefs] = useState<DebriefSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DebriefDetail | null>(null);
  const [loading, setLoading] = useState(true);

  // Fetch debrief list
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const data = await gql<{ cycleDebriefs: DebriefSummary[] }>(CYCLE_DEBRIEFS_QUERY, { limit: 50 });
        if (active) {
          setDebriefs(data.cycleDebriefs);
          if (data.cycleDebriefs.length > 0 && !selectedId) {
            setSelectedId(data.cycleDebriefs[0]!.id);
          }
        }
      } catch (err) {
        console.error('Failed to load debriefs:', err);
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    const timer = setInterval(load, 10_000);
    return () => { active = false; clearInterval(timer); };
  }, []);

  // Fetch selected detail
  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    let active = true;
    async function load() {
      try {
        const data = await gql<{ cycleDebrief: DebriefDetail }>(CYCLE_DEBRIEF_DETAIL_QUERY, { id: selectedId });
        if (active) setDetail(data.cycleDebrief);
      } catch (err) {
        console.error('Failed to load debrief detail:', err);
      }
    }
    load();
    return () => { active = false; };
  }, [selectedId]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64 text-slate-500">
        <Cpu size={20} className="animate-spin mr-2" /> Loading debriefs...
      </div>
    );
  }

  if (debriefs.length === 0) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-100">Trading Team Debrief</h1>
        <div className="flex flex-col items-center justify-center h-64 text-slate-500 border border-dashed border-[#1e2d45] rounded-lg">
          <BookOpen size={32} className="mb-3 text-slate-600" />
          <p>No cycle debriefs yet.</p>
          <p className="text-xs mt-1">Debriefs are auto-generated after each agent cycle completes.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-100">Trading Team Debrief</h1>

      <div className="grid grid-cols-1 xl:grid-cols-4 gap-4">
        {/* Cycle timeline (sidebar) */}
        <div className="xl:col-span-1 space-y-1 max-h-[calc(100vh-10rem)] overflow-y-auto pr-1">
          {debriefs.map(d => (
            <button
              key={d.id}
              onClick={() => setSelectedId(d.id)}
              className={clsx(
                'w-full text-left px-3 py-2.5 rounded-lg border transition-colors',
                selectedId === d.id
                  ? 'border-sky-500/40 bg-sky-500/5'
                  : 'border-[#1e2d45] hover:border-[#2a3d55] hover:bg-white/[0.02]'
              )}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-mono text-slate-300">Cycle #{d.cycleNumber}</span>
                <span className={clsx('px-1.5 py-0.5 rounded text-[10px] font-medium', PHASE_COLORS[d.marketPhase] ?? 'text-slate-400 bg-slate-400/10')}>
                  {d.marketPhase.replace(/_/g, ' ')}
                </span>
              </div>
              <div className="flex items-center gap-2 mt-1 text-[11px] text-slate-500">
                <Clock size={10} />
                {formatTime(d.startedAt)}
                <span className="text-slate-600">({formatDuration(d.durationMs)})</span>
              </div>
              <div className="flex gap-3 mt-1 text-[10px] text-slate-600">
                <span>{d.agentsActive} agents</span>
                <span>{d.llmCallCount} LLM</span>
                <span>{d.toolCallCount} tools</span>
                {d.errorsCount > 0 && <span className="text-red-500">{d.errorsCount} err</span>}
              </div>
            </button>
          ))}
        </div>

        {/* Debrief detail */}
        <div className="xl:col-span-3 space-y-3">
          {detail ? (
            <>
              {/* Header stats */}
              <div className="flex flex-wrap items-center gap-4 px-4 py-3 rounded-lg bg-[#0f1929] border border-[#1e2d45]">
                <span className="text-sm font-medium text-slate-200">
                  Cycle #{detail.cycleNumber}
                </span>
                <span className={clsx('px-2 py-0.5 rounded text-xs font-medium', PHASE_COLORS[detail.marketPhase] ?? '')}>
                  {detail.marketPhase.replace(/_/g, ' ')}
                </span>
                <span className="text-xs text-slate-500">
                  {formatTime(detail.startedAt)} — {formatTime(detail.completedAt)}
                </span>
                <div className="flex-1" />
                <StatBadge icon={Cpu} value={detail.agentsActive} label="agents" />
                <StatBadge icon={Zap} value={detail.llmCallCount} label="LLM calls" />
                <StatBadge icon={Eye} value={detail.toolCallCount} label="tools" />
                <StatBadge icon={BarChart3} value={detail.totalTokens} label="tokens" />
                {detail.errorsCount > 0 && (
                  <div className="flex items-center gap-1.5 text-xs text-red-400">
                    <AlertTriangle size={12} />
                    <span className="font-mono">{detail.errorsCount}</span>
                    <span>errors</span>
                  </div>
                )}
              </div>

              {/* Desk sections */}
              <div className="space-y-2">
                {DESKS.map(desk => (
                  <DeskSection key={desk.key} desk={desk} detail={detail} />
                ))}
              </div>
            </>
          ) : (
            <div className="flex items-center justify-center h-32 text-slate-500">
              Select a cycle to view the debrief
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
