'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { request, gql } from 'graphql-request';
import { clsx } from 'clsx';
import { AlertTriangle, Info, X } from 'lucide-react';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:4000/graphql';

const ALERTS_QUERY = gql`
  query Alerts { alerts(unreadOnly: true) { id severity title message symbol createdAt } }
`;
const MARK_READ = gql`mutation MarkRead($id: ID!) { markAlertRead(id: $id) { id } }`;

interface AlertItem { id: string; severity: string; title: string; message: string; symbol?: string }

export function AlertBanner() {
  const qc = useQueryClient();
  const { data } = useQuery<{ alerts: AlertItem[] }>({
    queryKey: ['alerts'],
    queryFn:  () => request(API, ALERTS_QUERY),
    refetchInterval: 10_000,
  });
  const dismiss = useMutation({
    mutationFn: (id: string) => request(API, MARK_READ, { id }),
    onSuccess:  () => void qc.invalidateQueries({ queryKey: ['alerts'] }),
  });

  const alerts = (data?.alerts ?? []).filter(a => a.severity === 'CRITICAL' || a.severity === 'WARNING');
  if (!alerts.length) return null;

  return (
    <div className="space-y-2">
      {alerts.slice(0, 3).map(a => (
        <div key={a.id} className={clsx(
          'flex items-start gap-3 px-4 py-3 rounded-lg border text-sm',
          a.severity === 'CRITICAL'
            ? 'bg-red-950/50 border-red-500/30 text-red-200'
            : 'bg-amber-950/50 border-amber-500/30 text-amber-200'
        )}>
          {a.severity === 'CRITICAL' ? <AlertTriangle size={16} className="shrink-0 mt-0.5" /> : <Info size={16} className="shrink-0 mt-0.5" />}
          <div className="flex-1 min-w-0">
            <span className="font-medium">{a.title}</span>
            {a.symbol && <span className="ml-2 text-sky-400 text-xs">{a.symbol}</span>}
            <p className="text-xs opacity-70 mt-0.5">{a.message}</p>
          </div>
          <button onClick={() => dismiss.mutate(a.id)} className="shrink-0 opacity-50 hover:opacity-100">
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
