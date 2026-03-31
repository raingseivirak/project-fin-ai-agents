'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { gql } from '@/lib/graphql';
import { GOALS_QUERY, APPROVE_GOAL_MUTATION, ABANDON_GOAL_MUTATION } from '@/lib/queries';
import { useState } from 'react';
import { clsx } from 'clsx';
import { CheckCircle, XCircle } from 'lucide-react';

interface Goal {
  id: string;
  description: string;
  thesis: string;
  targetSymbols: string[];
  horizon: string;
  status: 'PROPOSED' | 'ACTIVE' | 'COMPLETED' | 'ABANDONED';
  pnl?: number;
  pnlPct?: number;
  activatedAt?: string;
  closedAt?: string;
  createdAt: string;
}

const formatPct = (v: number) => (v >= 0 ? '+' : '') + (v * 100).toFixed(2) + '%';
const formatUSD = (v: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(v);

function StatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    PROPOSED: 'bg-yellow-500/20 text-yellow-400 border border-yellow-500/30',
    ACTIVE: 'bg-green-500/20 text-green-400 border border-green-500/30',
    COMPLETED: 'bg-blue-500/20 text-blue-400 border border-blue-500/30',
    ABANDONED: 'bg-slate-500/20 text-slate-400 border border-slate-500/30',
  };
  return (
    <span className={clsx('text-xs font-medium px-2.5 py-1 rounded-full', colors[status] || colors.PROPOSED)}>
      {status}
    </span>
  );
}

export default function GoalsPage() {
  const [filter, setFilter] = useState<'ALL' | 'ACTIVE' | 'PROPOSED' | 'COMPLETED'>('ALL');
  const qc = useQueryClient();

  const { data, isLoading, error } = useQuery({
    queryKey: ['goals'],
    queryFn: () => gql<{ goals: Goal[] }>(GOALS_QUERY),
    refetchInterval: 5000,
  });

  const approveMutation = useMutation({
    mutationFn: (id: string) => gql(APPROVE_GOAL_MUTATION, { id }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['goals'] }),
  });

  const abandonMutation = useMutation({
    mutationFn: (id: string) => gql(ABANDON_GOAL_MUTATION, { id, reason: 'Abandoned by user' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['goals'] }),
  });

  const goals = data?.goals ?? [];

  const filteredGoals = filter === 'ALL'
    ? goals
    : goals.filter(g => g.status === (filter === 'PROPOSED' ? 'PROPOSED' : filter === 'ACTIVE' ? 'ACTIVE' : filter === 'COMPLETED' ? 'COMPLETED' : undefined));

  if (isLoading) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-100">Goals</h1>
        <div className="text-center py-8 text-slate-400">Loading goals...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-100">Goals</h1>
        <div className="text-center py-8 text-red-400">Failed to load goals</div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-slate-100">Goals</h1>

      {/* Filter tabs */}
      <div className="flex gap-2 border-b border-slate-800 pb-4">
        {['ALL', 'ACTIVE', 'PROPOSED', 'COMPLETED'].map(tab => (
          <button
            key={tab}
            onClick={() => setFilter(tab as any)}
            className={clsx(
              'px-3 py-1.5 text-sm font-medium transition-colors',
              filter === tab
                ? 'text-sky-400 border-b-2 border-sky-400'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            {tab}
          </button>
        ))}
      </div>

      {/* Goals grid */}
      {filteredGoals.length === 0 ? (
        <div className="text-center py-12 text-slate-400">
          No {filter !== 'ALL' ? filter.toLowerCase() : ''} goals
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredGoals.map(goal => (
            <div key={goal.id} className="bg-slate-900/50 border border-slate-800 rounded-lg p-5 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-slate-100 leading-snug">{goal.description}</p>
                  <p className="text-xs text-slate-400 mt-2 line-clamp-2">{goal.thesis}</p>
                </div>
                <StatusBadge status={goal.status} />
              </div>

              {/* Horizon badge */}
              <div className="flex gap-2 flex-wrap">
                <span className="text-xs bg-slate-800/50 text-slate-300 px-2.5 py-1 rounded-full">
                  {goal.horizon}
                </span>

                {/* Target symbols as badges */}
                {goal.targetSymbols.length > 0 && (
                  goal.targetSymbols.slice(0, 3).map(sym => (
                    <span key={sym} className="text-xs bg-sky-500/20 text-sky-300 px-2.5 py-1 rounded-full">
                      {sym}
                    </span>
                  ))
                )}
                {goal.targetSymbols.length > 3 && (
                  <span className="text-xs bg-slate-800/50 text-slate-300 px-2.5 py-1 rounded-full">
                    +{goal.targetSymbols.length - 3} more
                  </span>
                )}
              </div>

              {/* P&L if available */}
              {goal.pnl !== undefined && goal.pnl !== null && (
                <div className={clsx('text-sm font-mono font-medium',
                  goal.pnl >= 0 ? 'text-green-400' : 'text-red-400'
                )}>
                  {formatUSD(goal.pnl)} ({formatPct(goal.pnlPct ?? 0)})
                </div>
              )}

              {/* Action buttons for PROPOSED goals */}
              {goal.status === 'PROPOSED' && (
                <div className="flex gap-2 pt-2">
                  <button
                    onClick={() => approveMutation.mutate(goal.id)}
                    disabled={approveMutation.isPending}
                    className="flex-1 flex items-center justify-center gap-1 text-xs px-3 py-2 rounded-lg bg-green-500/10 text-green-400 hover:bg-green-500/20 transition-colors disabled:opacity-50"
                  >
                    <CheckCircle size={14} /> Approve
                  </button>
                  <button
                    onClick={() => abandonMutation.mutate(goal.id)}
                    disabled={abandonMutation.isPending}
                    className="flex-1 flex items-center justify-center gap-1 text-xs px-3 py-2 rounded-lg bg-red-500/10 text-red-400 hover:bg-red-500/20 transition-colors disabled:opacity-50"
                  >
                    <XCircle size={14} /> Abandon
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
