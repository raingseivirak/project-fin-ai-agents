'use client';

// ─────────────────────────────────────────────────────────────────────────────
// PendingActions — the transparency/control layer
//
// Shows every agent-proposed action with:
//   - What the agent wants to do
//   - Why (rationale)
//   - Auto-execute countdown timer
//   - Approve / Reject buttons
// ─────────────────────────────────────────────────────────────────────────────

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { request, gql } from 'graphql-request';
import { useEffect, useState } from 'react';
import { clsx } from 'clsx';
import { CheckCircle, XCircle, Clock, Zap, TrendingDown, TrendingUp } from 'lucide-react';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:4000/graphql';

const PENDING_QUERY = gql`
  query PendingActions {
    pendingActions {
      id actionType status description rationale
      proposedBy symbol autoExecuteWindowMs autoExecuteAt goalId createdAt
    }
  }
`;

const APPROVE = gql`mutation Approve($id: ID!) { approveAction(id: $id) { id status } }`;
const REJECT  = gql`mutation Reject($id: ID!, $reason: String)  { rejectAction(id: $id, reason: $reason) { id status } }`;

const ACTION_ICONS: Record<string, React.FC<{size?: number}>> = {
  STOP_HIT:           TrendingDown,
  TRAILING_STOP_HIT:  TrendingDown,
  TARGET_HIT:         TrendingUp,
  NEW_ENTRY:          Zap,
  SCANNER_ENTRY:      Zap,
};

const URGENCY_COLORS: Record<string, string> = {
  STOP_HIT:           'border-red-500/40 bg-red-500/5',
  TRAILING_STOP_HIT:  'border-red-500/40 bg-red-500/5',
  TARGET_HIT:         'border-green-500/40 bg-green-500/5',
  NEW_ENTRY:          'border-sky-500/40 bg-sky-500/5',
  SCANNER_ENTRY:      'border-sky-500/40 bg-sky-500/5',
  ROUTINE_EXIT:       'border-amber-500/40 bg-amber-500/5',
};

interface PendingAction {
  id:                  string;
  actionType:          string;
  status:              string;
  description:         string;
  rationale:           string;
  proposedBy:          string;
  symbol?:             string;
  autoExecuteWindowMs: number;
  autoExecuteAt?:      string;
  goalId?:             string;
  createdAt:           string;
}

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
  if (remaining === 0) return <span className="text-xs text-amber-400 font-mono">Auto-executing…</span>;

  const secs = Math.floor(remaining / 1000);
  const mins = Math.floor(secs / 60);
  const s    = secs % 60;

  return (
    <span className="flex items-center gap-1 text-xs text-slate-400 font-mono">
      <Clock size={12} />
      Auto-executes in {mins > 0 ? `${mins}m ` : ''}{s}s
    </span>
  );
}

export function PendingActions() {
  const qc = useQueryClient();
  const { data } = useQuery<{ pendingActions: PendingAction[] }>({
    queryKey: ['pendingActions'],
    queryFn:  () => request(API, PENDING_QUERY),
    refetchInterval: 5000,
  });

  const approveMut = useMutation({
    mutationFn: (id: string) => request(API, APPROVE, { id }),
    onSuccess:  () => void qc.invalidateQueries({ queryKey: ['pendingActions'] }),
  });
  const rejectMut = useMutation({
    mutationFn: (id: string) => request(API, REJECT, { id }),
    onSuccess:  () => void qc.invalidateQueries({ queryKey: ['pendingActions'] }),
  });

  const actions = data?.pendingActions ?? [];

  return (
    <div className="bg-[#0f1929] border border-[#1e2d45] rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-[#1e2d45] flex items-center justify-between">
        <h2 className="text-sm font-semibold text-white">Pending Actions</h2>
        {actions.length > 0 && (
          <span className="text-xs bg-amber-500/20 text-amber-400 px-2 py-0.5 rounded-full">
            {actions.length} awaiting
          </span>
        )}
      </div>

      {actions.length === 0 ? (
        <div className="px-5 py-8 text-center text-sm text-slate-500">
          No pending actions — agents are monitoring
        </div>
      ) : (
        <div className="divide-y divide-[#1e2d45]">
          {actions.map(action => {
            const Icon   = ACTION_ICONS[action.actionType] ?? Zap;
            const color  = URGENCY_COLORS[action.actionType] ?? 'border-slate-700/40 bg-slate-700/5';

            return (
              <div key={action.id} className={clsx('px-5 py-4 border-l-2', color)}>
                {/* Header */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <Icon size={14} className="shrink-0 text-slate-400" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-white truncate">{action.description}</p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {action.proposedBy}
                        {action.symbol && <span className="ml-1 text-sky-400">{action.symbol}</span>}
                        {action.goalId  && <span className="ml-1 text-slate-600">goal:{action.goalId.slice(0, 8)}</span>}
                      </p>
                    </div>
                  </div>

                  {/* Action buttons */}
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => approveMut.mutate(action.id)}
                      disabled={approveMut.isPending}
                      className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg bg-green-500/10 text-green-400 hover:bg-green-500/20 transition-colors"
                    >
                      <CheckCircle size={12} /> Approve
                    </button>
                    <button
                      onClick={() => rejectMut.mutate(action.id)}
                      disabled={rejectMut.isPending}
                      className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg bg-red-500/10 text-red-400 hover:bg-red-500/20 transition-colors"
                    >
                      <XCircle size={12} /> Reject
                    </button>
                  </div>
                </div>

                {/* Rationale */}
                <p className="text-xs text-slate-500 mt-2 leading-relaxed">{action.rationale}</p>

                {/* Countdown */}
                <div className="mt-2">
                  <CountdownTimer autoExecuteAt={action.autoExecuteAt ?? undefined} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
