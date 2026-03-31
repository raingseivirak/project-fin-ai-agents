'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { gql } from '@/lib/graphql';
import { PENDING_ACTIONS_QUERY, APPROVE_ACTION_MUTATION, REJECT_ACTION_MUTATION } from '@/lib/queries';
import { useEffect, useState } from 'react';
import { clsx } from 'clsx';
import { CheckCircle, XCircle, Clock, Zap, TrendingDown, TrendingUp } from 'lucide-react';

interface PendingAction {
  id: string;
  actionType: string;
  status: string;
  description: string;
  rationale: string;
  proposedBy: string;
  symbol?: string;
  goalId?: string;
  autoExecuteWindowMs: number;
  autoExecuteAt?: string;
  createdAt: string;
}

const ACTION_ICONS: Record<string, React.FC<{ size?: number }>> = {
  STOP_HIT: TrendingDown,
  TRAILING_STOP_HIT: TrendingDown,
  TARGET_HIT: TrendingUp,
  NEW_ENTRY: Zap,
  SCANNER_ENTRY: Zap,
};

const URGENCY_COLORS: Record<string, string> = {
  STOP_HIT: 'border-l-red-500 bg-red-500/5',
  TRAILING_STOP_HIT: 'border-l-red-500 bg-red-500/5',
  TARGET_HIT: 'border-l-green-500 bg-green-500/5',
  NEW_ENTRY: 'border-l-sky-500 bg-sky-500/5',
  SCANNER_ENTRY: 'border-l-sky-500 bg-sky-500/5',
  ROUTINE_EXIT: 'border-l-amber-500 bg-amber-500/5',
};

function CountdownTimer({ autoExecuteAt }: { autoExecuteAt?: string }) {
  const [remaining, setRemaining] = useState<number | null>(null);

  useEffect(() => {
    if (!autoExecuteAt) return;
    const tick = () => {
      const ms = new Date(autoExecuteAt).getTime() - Date.now();
      setRemaining(Math.max(0, ms));
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [autoExecuteAt]);

  if (remaining === null) return null;
  if (remaining === 0) {
    return <span className="text-xs text-amber-400 font-mono">Auto-executing…</span>;
  }

  const secs = Math.floor(remaining / 1000);
  const mins = Math.floor(secs / 60);
  const s = secs % 60;

  return (
    <span className="flex items-center gap-1 text-xs text-slate-400 font-mono">
      <Clock size={12} />
      {mins > 0 ? `${mins}m ` : ''}{s}s remaining
    </span>
  );
}

export default function ActionsPage() {
  const qc = useQueryClient();

  const { data, isLoading, error } = useQuery({
    queryKey: ['pending-actions'],
    queryFn: () => gql<{ pendingActions: PendingAction[] }>(PENDING_ACTIONS_QUERY),
    refetchInterval: 5000,
  });

  const approveMutation = useMutation({
    mutationFn: (id: string) => gql(APPROVE_ACTION_MUTATION, { id }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['pending-actions'] }),
  });

  const rejectMutation = useMutation({
    mutationFn: (id: string) => gql(REJECT_ACTION_MUTATION, { id }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['pending-actions'] }),
  });

  const actions = data?.pendingActions ?? [];

  if (isLoading) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-100">Pending Actions</h1>
        <div className="text-center py-8 text-slate-400">Loading pending actions...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-100">Pending Actions</h1>
        <div className="text-center py-8 text-red-400">Failed to load pending actions</div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-slate-100">Pending Actions</h1>

      {actions.length === 0 ? (
        <div className="bg-slate-900/50 border border-slate-800 rounded-lg p-8 text-center">
          <p className="text-slate-400">No pending actions — all systems monitoring</p>
        </div>
      ) : (
        <div className="space-y-3">
          {actions.map(action => {
            const Icon = ACTION_ICONS[action.actionType] ?? Zap;
            const colorClass = URGENCY_COLORS[action.actionType] ?? 'border-l-slate-700 bg-slate-700/5';

            return (
              <div
                key={action.id}
                className={clsx(
                  'bg-slate-900/50 border-l-4 border-r border-t border-b border-slate-800 rounded-lg p-4 space-y-2',
                  colorClass
                )}
              >
                {/* Header */}
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-start gap-3 flex-1 min-w-0">
                    <Icon size={16} className="text-slate-400 mt-0.5 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-semibold bg-slate-800/60 text-slate-300 px-2.5 py-1 rounded-full whitespace-nowrap">
                          {action.actionType}
                        </span>
                        {action.symbol && (
                          <span className="text-sm font-mono font-semibold text-sky-400">
                            {action.symbol}
                          </span>
                        )}
                        <span className="text-xs text-slate-500">
                          by {action.proposedBy}
                        </span>
                      </div>
                      <p className="text-sm font-medium text-slate-100 mt-1">{action.description}</p>
                    </div>
                  </div>

                  {/* Action buttons */}
                  <div className="flex gap-2 shrink-0">
                    <button
                      onClick={() => approveMutation.mutate(action.id)}
                      disabled={approveMutation.isPending}
                      className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg bg-green-500/10 text-green-400 hover:bg-green-500/20 transition-colors disabled:opacity-50"
                    >
                      <CheckCircle size={12} /> Approve
                    </button>
                    <button
                      onClick={() => rejectMutation.mutate(action.id)}
                      disabled={rejectMutation.isPending}
                      className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg bg-red-500/10 text-red-400 hover:bg-red-500/20 transition-colors disabled:opacity-50"
                    >
                      <XCircle size={12} /> Reject
                    </button>
                  </div>
                </div>

                {/* Rationale */}
                <p className="text-xs text-slate-400 leading-relaxed">{action.rationale}</p>

                {/* Countdown timer */}
                <div className="pt-1">
                  <CountdownTimer autoExecuteAt={action.autoExecuteAt} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
