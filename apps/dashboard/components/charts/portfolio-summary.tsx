'use client';

import { useQuery } from '@tanstack/react-query';
import { request, gql } from 'graphql-request';
import { clsx } from 'clsx';
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';
import { TrendingUp, TrendingDown, DollarSign } from 'lucide-react';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:4000/graphql';

const PORTFOLIO_QUERY = gql`
  query Portfolio {
    portfolio {
      totalValue cashBalance investedValue
      dailyPnl dailyPnlPct totalPnl drawdownPct currency
      positions { symbol quantity avgEntryPrice currentPrice marketValue unrealisedPnl unrealisedPct currency }
    }
  }
`;

interface Portfolio {
  totalValue: number; cashBalance: number; investedValue: number;
  dailyPnl: number;  dailyPnlPct: number; totalPnl: number;
  drawdownPct: number; currency: string;
  positions: Array<{
    symbol: string; quantity: number; avgEntryPrice: number;
    currentPrice: number; marketValue: number; unrealisedPnl: number;
    unrealisedPct: number; currency: string;
  }>;
}

function fmt(n: number, currency = 'USD') {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(n);
}

function pct(n: number) {
  const sign = n >= 0 ? '+' : '';
  return `${sign}${n.toFixed(2)}%`;
}

export function PortfolioSummary() {
  const { data } = useQuery<{ portfolio: Portfolio | null }>({
    queryKey: ['portfolio'],
    queryFn:  () => request(API, PORTFOLIO_QUERY),
    refetchInterval: 15_000,
  });

  const p = data?.portfolio;

  const stat = (label: string, value: string, sub?: string, positive?: boolean) => (
    <div className="bg-[#0a1520] rounded-lg px-4 py-3">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="text-lg font-semibold text-white mt-0.5">{value}</p>
      {sub && (
        <p className={clsx('text-xs mt-0.5', positive === true ? 'text-green-400' : positive === false ? 'text-red-400' : 'text-slate-500')}>
          {sub}
        </p>
      )}
    </div>
  );

  return (
    <div className="bg-[#0f1929] border border-[#1e2d45] rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-[#1e2d45]">
        <h2 className="text-sm font-semibold text-white">Portfolio</h2>
      </div>

      {!p ? (
        <div className="px-5 py-8 text-center text-sm text-slate-500">Loading…</div>
      ) : (
        <div className="p-5 space-y-5">
          {/* Stats grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {stat('Total Value',   fmt(p.totalValue, p.currency))}
            {stat('Cash',          fmt(p.cashBalance, p.currency))}
            {stat('Daily P&L',     fmt(p.dailyPnl, p.currency), pct(p.dailyPnlPct), p.dailyPnl >= 0)}
            {stat('Drawdown',      pct(p.drawdownPct), 'from peak', p.drawdownPct <= 0)}
          </div>

          {/* Positions table */}
          {p.positions.length > 0 && (
            <div>
              <h3 className="text-xs font-medium text-slate-500 uppercase tracking-wide mb-2">Open Positions</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-slate-600">
                      <th className="text-left py-1.5 pr-4">Symbol</th>
                      <th className="text-right py-1.5 pr-4">Qty</th>
                      <th className="text-right py-1.5 pr-4">Avg Entry</th>
                      <th className="text-right py-1.5 pr-4">Current</th>
                      <th className="text-right py-1.5 pr-4">Value</th>
                      <th className="text-right py-1.5">P&L</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1e2d45]/50">
                    {p.positions.map(pos => (
                      <tr key={pos.symbol} className="text-slate-300">
                        <td className="py-2 pr-4 font-medium text-white">{pos.symbol}</td>
                        <td className="py-2 pr-4 text-right font-mono">{pos.quantity}</td>
                        <td className="py-2 pr-4 text-right font-mono">{pos.avgEntryPrice.toFixed(2)}</td>
                        <td className="py-2 pr-4 text-right font-mono">{pos.currentPrice.toFixed(2)}</td>
                        <td className="py-2 pr-4 text-right font-mono">{fmt(pos.marketValue, pos.currency)}</td>
                        <td className={clsx('py-2 text-right font-mono', pos.unrealisedPnl >= 0 ? 'text-green-400' : 'text-red-400')}>
                          {pct(pos.unrealisedPct)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
