'use client';

import { useQuery } from '@tanstack/react-query';
import { request, gql } from 'graphql-request';
import { clsx } from 'clsx';

const API    = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:4000/graphql';
const EXCH   = (process.env['NEXT_PUBLIC_EXCHANGES'] ?? 'XNYS').split(',');

const PHASE_QUERY = gql`
  query Phase($exchange: String!) {
    marketPhase(exchange: $exchange) {
      exchange phase isOpen localTime
    }
  }
`;

const PHASE_STYLE: Record<string, { color: string; label: string }> = {
  CLOSED:             { color: 'bg-slate-700  text-slate-400', label: 'Closed' },
  PRE_MARKET_PREP:    { color: 'bg-amber-900  text-amber-300', label: 'Pre-Market Prep' },
  MARKET_OPEN:        { color: 'bg-green-900  text-green-300', label: 'Market Open' },
  INTRADAY_NORMAL:    { color: 'bg-green-900  text-green-300', label: 'Intraday' },
  INTRADAY_VOLATILE:  { color: 'bg-amber-900  text-amber-300', label: 'Volatile' },
  MARKET_CRISIS:      { color: 'bg-red-900    text-red-300',   label: 'CRISIS' },
  POWER_HOUR:         { color: 'bg-sky-900    text-sky-300',   label: 'Power Hour' },
  MARKET_CLOSE:       { color: 'bg-slate-700  text-slate-400', label: 'Closing' },
  POST_MARKET:        { color: 'bg-slate-800  text-slate-500', label: 'After Hours' },
};

export function MarketPhaseBar() {
  const results = useQuery({
    queryKey: ['marketPhase'],
    queryFn:  () => Promise.all(EXCH.map(e => request(API, PHASE_QUERY, { exchange: e }))),
    refetchInterval: 30_000,
  });

  const phases = (results.data as Array<{ marketPhase: { exchange: string; phase: string; isOpen: boolean; localTime: string } }> | undefined) ?? [];

  return (
    <div className="flex items-center gap-3 flex-wrap">
      {phases.map(({ marketPhase: mp }) => {
        const style = PHASE_STYLE[mp.phase] ?? PHASE_STYLE['CLOSED']!;
        return (
          <div key={mp.exchange} className={clsx('flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium', style.color)}>
            <span className={clsx('w-1.5 h-1.5 rounded-full', mp.isOpen ? 'bg-green-400 animate-pulse' : 'bg-slate-500')} />
            <span className="text-slate-400 font-mono">{mp.exchange}</span>
            <span>{style.label}</span>
            <span className="font-mono opacity-60">{mp.localTime}</span>
          </div>
        );
      })}
    </div>
  );
}
