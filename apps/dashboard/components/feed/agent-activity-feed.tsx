'use client';

import { useEffect, useRef, useState } from 'react';
import { clsx } from 'clsx';
import { Brain, Wrench, AlertTriangle, TrendingUp, DollarSign, Activity, ArrowRight, Zap, Wifi } from 'lucide-react';
import Link from 'next/link';
import { getWsClient } from '@/lib/graphql';

// ── Subscription ──────────────────────────────────────────────────────────────

const AGENT_LOG_SUB = `
  subscription AgentLog {
    agentLog { id agentName level message createdAt }
  }
`;

// ── Types ─────────────────────────────────────────────────────────────────────

interface FeedRow {
  id: string;
  time: Date;
  icon: React.FC<{ className?: string }>;
  iconColor: string;
  agent: string;
  agentColor: string;
  summary: string;
  summaryColor: string;
  isNew?: boolean;
}

// ── Colors ────────────────────────────────────────────────────────────────────

const AC: Record<string, string> = {
  overnight_intelligence:'text-teal-400', morning_briefing:'text-cyan-400',
  goal_proposer:'text-blue-400',          risk_budget_manager:'text-amber-400',
  macro_analyst:'text-fuchsia-400',       sector_rotation:'text-pink-400',
  fx_monitor:'text-cyan-300',             scanner:'text-sky-300',
  fundamental_analyst:'text-green-300',   news_analyst:'text-lime-400',
  social_intelligence:'text-blue-300',    earnings_tracker:'text-yellow-300',
  technical_analyst:'text-rose-400',      multi_timeframe:'text-red-300',
  signal_aggregator:'text-indigo-400',    position_sizer:'text-amber-300',
  portfolio_risk:'text-red-400',          correlation_guard:'text-purple-300',
  execution:'text-green-400',             order_router:'text-emerald-400',
  slippage_monitor:'text-yellow-400',     price_watcher:'text-sky-400',
  watchlist_monitor:'text-blue-400',      trailing_stop:'text-orange-400',
  thesis_validator:'text-violet-400',     bad_day_protocol:'text-red-400',
  circuit_breaker:'text-red-300',         short_interest_monitor:'text-orange-300',
  trade_evaluator:'text-purple-400',      pattern_learner:'text-indigo-300',
  lesson_synthesizer:'text-emerald-300',  session_review:'text-teal-300',
};
const ac = (n: string) => AC[n] ?? AC[n.replace(/-/g,'_')] ?? 'text-slate-400';

// ── Row builder from a log entry ──────────────────────────────────────────────

function logToRow(log: { id: string; agentName: string; level: string; message: string; createdAt: string }, isNew = false): FeedRow | null {
  if (log.level === 'DEBUG') return null;

  let icon: FeedRow['icon'] = Activity;
  let iconColor = 'text-slate-500';
  let summaryColor = 'text-slate-400';

  if (log.level === 'ERROR') { icon = AlertTriangle; iconColor = 'text-red-400'; summaryColor = 'text-red-300'; }
  else if (log.level === 'WARN') { icon = Zap; iconColor = 'text-amber-400'; summaryColor = 'text-amber-300'; }

  // Detect special message patterns for richer display
  const msg = log.message;
  if (msg.includes('LLM call')) { icon = Brain; iconColor = 'text-purple-400'; summaryColor = 'text-slate-400'; }
  else if (msg.includes('Tool executed')) { icon = Wrench; iconColor = 'text-blue-400'; summaryColor = 'text-slate-400'; }
  else if (msg.toLowerCase().includes('signal')) { icon = TrendingUp; iconColor = 'text-indigo-400'; summaryColor = 'text-indigo-300'; }
  else if (msg.toLowerCase().includes('order') || msg.toLowerCase().includes('position')) { icon = DollarSign; iconColor = 'text-green-400'; summaryColor = 'text-green-300'; }

  return {
    id: log.id,
    time: new Date(log.createdAt),
    icon, iconColor,
    agent: log.agentName,
    agentColor: ac(log.agentName),
    summary: msg.length > 70 ? msg.slice(0, 70) + '…' : msg,
    summaryColor,
    isNew,
  };
}

// ── Pulse bar (EKG-style activity line) ───────────────────────────────────────

function PulseBar({ active }: { active: boolean }) {
  return (
    <div className="h-6 flex items-center gap-0.5 overflow-hidden">
      {Array.from({ length: 24 }).map((_, i) => (
        <div
          key={i}
          className={clsx(
            'w-0.5 rounded-full transition-all',
            active
              ? 'bg-green-500 animate-pulse'
              : 'bg-[#1e2d45]',
          )}
          style={{
            height: active
              ? `${8 + Math.sin((i + Date.now() / 200) * 0.8) * 8 + Math.random() * 4}px`
              : '3px',
            animationDelay: `${i * 40}ms`,
            animationDuration: `${600 + (i % 4) * 150}ms`,
          }}
        />
      ))}
    </div>
  );
}

// ── Component ─────────────────────────────────────────────────────────────────

const MAX_ROWS = 8;

export function AgentActivityFeed() {
  const [rows, setRows] = useState<FeedRow[]>([]);
  const [connected, setConnected] = useState(false);
  const [pulse, setPulse] = useState(false);
  const pulseTimer = useRef<NodeJS.Timeout | null>(null);

  // Trigger pulse for 1.2s whenever a new row arrives
  const triggerPulse = () => {
    setPulse(true);
    if (pulseTimer.current) clearTimeout(pulseTimer.current);
    pulseTimer.current = setTimeout(() => setPulse(false), 1200);
  };

  useEffect(() => {
    const client = getWsClient();
    if (!client) return;

    const unsub = client.subscribe<{ agentLog: { id: string; agentName: string; level: string; message: string; createdAt: string } }>(
      { query: AGENT_LOG_SUB },
      {
        next({ data }) {
          if (!data?.agentLog) return;
          const row = logToRow(data.agentLog, true);
          if (!row) return;
          setRows(prev => [row, ...prev].slice(0, MAX_ROWS));
          triggerPulse();
        },
        error() { setConnected(false); },
        complete() { setConnected(false); },
      },
    );

    setConnected(true);
    return () => {
      unsub();
      if (pulseTimer.current) clearTimeout(pulseTimer.current);
    };
  }, []);

  return (
    <div className="bg-[#0f1929] border border-[#1e2d45] rounded-xl overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-[#1e2d45] flex items-center gap-3">
        <div className="flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-white">Agent Activity</h2>
            <Wifi className={clsx('w-3 h-3', connected ? 'text-green-500' : 'text-slate-600')} />
          </div>
          <p className="text-xs text-slate-600 mt-0.5">{connected ? 'Live' : 'Connecting…'}</p>
        </div>
        {/* EKG pulse bar */}
        <PulseBar active={pulse} />
        <Link href="/agents" className="text-xs text-slate-500 hover:text-slate-300 flex items-center gap-1 transition-colors shrink-0">
          All <ArrowRight className="w-3 h-3" />
        </Link>
      </div>

      {/* Rows */}
      {rows.length === 0 ? (
        <div className="px-4 py-6 text-center text-xs text-slate-600">
          {connected ? 'Waiting for activity…' : 'Connecting to live feed…'}
        </div>
      ) : (
        <div className="divide-y divide-[#1e2d45]/40">
          {rows.map((row, i) => {
            const Icon = row.icon;
            return (
              <div
                key={row.id}
                className={clsx(
                  'px-4 py-2.5 flex items-center gap-2.5 transition-all duration-500',
                  i === 0 && row.isNew ? 'bg-white/[0.03]' : '',
                )}
              >
                <Icon className={clsx('w-3.5 h-3.5 shrink-0', row.iconColor)} />
                <span className={clsx('text-xs font-medium shrink-0 w-28 truncate', row.agentColor)}>
                  {row.agent.replace(/_/g, ' ')}
                </span>
                <span className={clsx('text-xs truncate flex-1', row.summaryColor)}>
                  {row.summary}
                </span>
                <span className="text-xs text-slate-700 shrink-0">
                  {row.time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
