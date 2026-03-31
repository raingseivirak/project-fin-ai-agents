'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { gql } from '@/lib/graphql';
import { ALERTS_QUERY, MARK_ALERT_READ_MUTATION, MARK_ALL_ALERTS_READ_MUTATION } from '@/lib/queries';
import { clsx } from 'clsx';
import { formatDistanceToNow } from 'date-fns';
import { AlertCircle, AlertTriangle, AlertOctagon, Check } from 'lucide-react';

interface Alert {
  id: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  title: string;
  message: string;
  symbol?: string;
  source: string;
  readAt?: string;
  createdAt: string;
}

const SEVERITY_COLORS: Record<string, { bg: string; text: string; icon: React.FC<{ size?: number; className?: string }> }> = {
  INFO: {
    bg: 'bg-blue-500/20',
    text: 'text-blue-400',
    icon: AlertCircle,
  },
  WARNING: {
    bg: 'bg-yellow-500/20',
    text: 'text-yellow-400',
    icon: AlertTriangle,
  },
  CRITICAL: {
    bg: 'bg-red-500/20',
    text: 'text-red-400',
    icon: AlertOctagon,
  },
};

export default function AlertsPage() {
  const qc = useQueryClient();

  const { data, isLoading, error } = useQuery({
    queryKey: ['alerts'],
    queryFn: () => gql<{ alerts: Alert[] }>(ALERTS_QUERY, { unreadOnly: false, limit: 50 }),
    refetchInterval: 5000,
  });

  const markReadMutation = useMutation({
    mutationFn: (id: string) => gql(MARK_ALERT_READ_MUTATION, { id }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['alerts'] }),
  });

  const markAllReadMutation = useMutation({
    mutationFn: () => gql(MARK_ALL_ALERTS_READ_MUTATION),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['alerts'] }),
  });

  const alerts = data?.alerts ?? [];
  const unreadCount = alerts.filter(a => !a.readAt).length;

  if (isLoading) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-100">Alerts</h1>
        <div className="text-center py-8 text-slate-400">Loading alerts...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-100">Alerts</h1>
        <div className="text-center py-8 text-red-400">Failed to load alerts</div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-slate-100">Alerts</h1>
        {unreadCount > 0 && (
          <button
            onClick={() => markAllReadMutation.mutate()}
            disabled={markAllReadMutation.isPending}
            className="text-sm px-4 py-2 rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700 transition-colors disabled:opacity-50"
          >
            Mark all read
          </button>
        )}
      </div>

      {alerts.length === 0 ? (
        <div className="bg-slate-900/50 border border-slate-800 rounded-lg p-8 text-center">
          <p className="text-slate-400">No alerts</p>
        </div>
      ) : (
        <div className="space-y-2">
          {alerts.map(alert => {
            const config = (SEVERITY_COLORS[alert.severity] ?? SEVERITY_COLORS['INFO'])!;
            const IconComponent = config.icon;
            const isUnread = !alert.readAt;

            return (
              <div
                key={alert.id}
                className={clsx(
                  'bg-slate-900/50 border-l-4 border-r border-t border-b border-slate-800 rounded-lg p-4 transition-colors',
                  isUnread ? 'border-l-sky-500 bg-sky-500/5' : 'border-l-slate-700 bg-slate-800/20'
                )}
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-start gap-3 flex-1 min-w-0">
                    <IconComponent size={18} className={clsx('mt-0.5 shrink-0', config.text)} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={clsx('text-xs font-semibold px-2.5 py-1 rounded-full', config.bg, config.text)}>
                          {alert.severity}
                        </span>
                        {alert.symbol && (
                          <span className="text-sm font-mono font-semibold text-sky-400">
                            {alert.symbol}
                          </span>
                        )}
                      </div>
                      <h3 className="text-sm font-medium text-slate-100 mt-1">{alert.title}</h3>
                      <p className="text-xs text-slate-400 mt-1">{alert.message}</p>
                      <div className="flex items-center gap-3 mt-2 flex-wrap">
                        <span className="text-xs text-slate-600">{alert.source}</span>
                        <span className="text-xs text-slate-600">
                          {formatDistanceToNow(new Date(alert.createdAt), { addSuffix: true })}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Mark read button */}
                  {isUnread && (
                    <button
                      onClick={() => markReadMutation.mutate(alert.id)}
                      disabled={markReadMutation.isPending}
                      className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700 transition-colors disabled:opacity-50 shrink-0"
                    >
                      <Check size={12} /> Mark read
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
