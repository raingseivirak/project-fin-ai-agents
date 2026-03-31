'use client';

import { useEffect, useState } from 'react';
import { gql } from '../../lib/graphql';
import { WATCHLIST_QUERY } from '../../lib/queries';
import {
  Eye, TrendingUp, TrendingDown, Shield, Target,
  Clock, Newspaper, Zap, ArrowUpRight, ArrowDownRight,
} from 'lucide-react';
import { clsx } from 'clsx';

interface WatchlistItem {
  id: string;
  symbol: string;
  exchange: string;
  thesis: string;
  entryTrigger: string;
  entryPrice: number | null;
  stopPrice: number | null;
  targetPrice: number | null;
  priority: string;
  active: boolean;
  addedAt: string;
  goalId: string | null;
}

const TRIGGER_CONFIG: Record<string, { icon: typeof Zap; label: string; color: string }> = {
  BREAKOUT:      { icon: ArrowUpRight,   label: 'Breakout',     color: 'text-emerald-400 bg-emerald-400/10' },
  MOMENTUM:      { icon: TrendingUp,     label: 'Momentum',     color: 'text-sky-400 bg-sky-400/10' },
  NEWS_CATALYST: { icon: Newspaper,      label: 'News Catalyst', color: 'text-amber-400 bg-amber-400/10' },
  MEAN_REVERSION:{ icon: ArrowDownRight, label: 'Mean Revert',  color: 'text-violet-400 bg-violet-400/10' },
  EARNINGS:      { icon: Zap,            label: 'Earnings',     color: 'text-orange-400 bg-orange-400/10' },
};

const PRIORITY_STYLE: Record<string, string> = {
  HIGH:   'text-amber-400 bg-amber-400/10 border-amber-400/20',
  MEDIUM: 'text-slate-300 bg-slate-400/10 border-slate-400/20',
  LOW:    'text-slate-500 bg-slate-500/10 border-slate-500/20',
};

function formatTime(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffMin = Math.round(diffMs / 60_000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return `${diffH}h ago`;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function RiskReward({ entry, stop, target }: { entry: number | null; stop: number | null; target: number | null }) {
  if (!entry || !stop || !target) return <span className="text-slate-600">—</span>;
  const risk = Math.abs(entry - stop);
  const reward = Math.abs(target - entry);
  const rr = risk > 0 ? (reward / risk).toFixed(1) : '—';
  return (
    <span className={clsx('font-mono text-xs', Number(rr) >= 2 ? 'text-emerald-400' : Number(rr) >= 1 ? 'text-amber-400' : 'text-red-400')}>
      {rr}:1
    </span>
  );
}

export default function WatchlistPage() {
  const [items, setItems] = useState<WatchlistItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [showInactive, setShowInactive] = useState(false);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const data = await gql<{ watchlist: WatchlistItem[] }>(WATCHLIST_QUERY, { activeOnly: !showInactive });
        if (active) setItems(data.watchlist);
      } catch (err) {
        console.error('Failed to load watchlist:', err);
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    const timer = setInterval(load, 8_000);
    return () => { active = false; clearInterval(timer); };
  }, [showInactive]);

  const highPriority = items.filter(i => i.priority === 'HIGH');
  const mediumPriority = items.filter(i => i.priority === 'MEDIUM');
  const lowPriority = items.filter(i => i.priority === 'LOW');

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64 text-slate-500">
        <Eye size={20} className="animate-pulse mr-2" /> Loading watchlist...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Watchlist</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {items.length} symbols tracked by the scanner
          </p>
        </div>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-3 text-xs">
            <span className="flex items-center gap-1.5 px-2 py-1 rounded bg-amber-400/10 text-amber-400">
              <Target size={12} /> {highPriority.length} high
            </span>
            <span className="flex items-center gap-1.5 px-2 py-1 rounded bg-slate-400/10 text-slate-300">
              {mediumPriority.length} medium
            </span>
            {lowPriority.length > 0 && (
              <span className="flex items-center gap-1.5 px-2 py-1 rounded bg-slate-500/10 text-slate-500">
                {lowPriority.length} low
              </span>
            )}
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-500 cursor-pointer">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={e => setShowInactive(e.target.checked)}
              className="rounded border-slate-600"
            />
            Show removed
          </label>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-64 text-slate-500 border border-dashed border-[#1e2d45] rounded-lg">
          <Eye size={32} className="mb-3 text-slate-600" />
          <p>No symbols on the watchlist yet.</p>
          <p className="text-xs mt-1">The scanner will populate this when the market is open.</p>
        </div>
      ) : (
        <div className="border border-[#1e2d45] rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-slate-500 border-b border-[#1e2d45] bg-[#0a1020]">
                <th className="text-left py-2.5 px-4">Symbol</th>
                <th className="text-left py-2.5 px-3">Trigger</th>
                <th className="text-left py-2.5 px-3">Thesis</th>
                <th className="text-right py-2.5 px-3">Entry</th>
                <th className="text-right py-2.5 px-3">Stop</th>
                <th className="text-right py-2.5 px-3">Target</th>
                <th className="text-center py-2.5 px-3">R:R</th>
                <th className="text-center py-2.5 px-3">Priority</th>
                <th className="text-right py-2.5 px-4">Added</th>
              </tr>
            </thead>
            <tbody>
              {items.map(item => {
                const trigger = TRIGGER_CONFIG[item.entryTrigger];
                const TriggerIcon = trigger?.icon ?? Zap;
                return (
                  <tr
                    key={item.id}
                    className={clsx(
                      'border-b border-[#1e2d45]/50 hover:bg-white/[0.02] transition-colors',
                      !item.active && 'opacity-40'
                    )}
                  >
                    {/* Symbol */}
                    <td className="py-2.5 px-4">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-medium text-slate-100">{item.symbol}</span>
                        <span className="text-[10px] text-slate-600">{item.exchange}</span>
                      </div>
                    </td>

                    {/* Trigger */}
                    <td className="py-2.5 px-3">
                      <span className={clsx('inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium', trigger?.color ?? 'text-slate-400 bg-slate-400/10')}>
                        <TriggerIcon size={10} />
                        {trigger?.label ?? item.entryTrigger}
                      </span>
                    </td>

                    {/* Thesis */}
                    <td className="py-2.5 px-3 max-w-xs">
                      <p className="text-xs text-slate-400 truncate" title={item.thesis}>
                        {item.thesis}
                      </p>
                    </td>

                    {/* Entry */}
                    <td className="py-2.5 px-3 text-right font-mono text-xs text-slate-200">
                      {item.entryPrice?.toFixed(2) ?? <span className="text-slate-600">—</span>}
                    </td>

                    {/* Stop */}
                    <td className="py-2.5 px-3 text-right font-mono text-xs text-red-400">
                      {item.stopPrice?.toFixed(2) ?? <span className="text-slate-600">—</span>}
                    </td>

                    {/* Target */}
                    <td className="py-2.5 px-3 text-right font-mono text-xs text-emerald-400">
                      {item.targetPrice?.toFixed(2) ?? <span className="text-slate-600">—</span>}
                    </td>

                    {/* R:R */}
                    <td className="py-2.5 px-3 text-center">
                      <RiskReward entry={item.entryPrice} stop={item.stopPrice} target={item.targetPrice} />
                    </td>

                    {/* Priority */}
                    <td className="py-2.5 px-3 text-center">
                      <span className={clsx('px-1.5 py-0.5 rounded text-[10px] font-medium border', PRIORITY_STYLE[item.priority] ?? PRIORITY_STYLE['MEDIUM'])}>
                        {item.priority}
                      </span>
                    </td>

                    {/* Added */}
                    <td className="py-2.5 px-4 text-right">
                      <span className="flex items-center justify-end gap-1 text-[11px] text-slate-500">
                        <Clock size={10} />
                        {formatTime(item.addedAt)}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Legend */}
      <div className="flex flex-wrap gap-4 text-[11px] text-slate-600 pt-1">
        {Object.entries(TRIGGER_CONFIG).map(([key, cfg]) => (
          <span key={key} className="flex items-center gap-1">
            <cfg.icon size={10} className={cfg.color.split(' ')[0]} />
            {cfg.label}
          </span>
        ))}
      </div>
    </div>
  );
}
