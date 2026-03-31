'use client';

import { useQuery } from '@tanstack/react-query';
import { gql } from '@/lib/graphql';
import { PORTFOLIO_QUERY } from '@/lib/queries';
import { clsx } from 'clsx';
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';
import { TrendingUp, TrendingDown } from 'lucide-react';

interface Position {
  symbol: string;
  quantity: number;
  avgEntryPrice: number;
  currentPrice: number;
  marketValue: number;
  unrealisedPnl: number;
  unrealisedPct: number;
  currency: string;
}

interface PortfolioSnapshot {
  timestamp: string;
  totalValue: number;
  cashBalance: number;
  investedValue: number;
  dailyPnl: number;
  dailyPnlPct: number;
  totalPnl: number;
  drawdownPct: number;
  peakValue: number;
  currency: string;
  positions: Position[];
}

const formatUSD = (v: number, curr = 'USD') =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: curr, maximumFractionDigits: 0 }).format(v);

const formatPct = (v: number) => (v >= 0 ? '+' : '') + (v * 100).toFixed(2) + '%';

function StatCard({ label, value, sub, positive }: { label: string; value: string; sub?: string; positive?: boolean }) {
  return (
    <div className="bg-slate-900/50 border border-slate-800 rounded-lg px-4 py-3">
      <p className="text-xs text-slate-400">{label}</p>
      <p className="text-lg font-semibold text-slate-100 mt-0.5">{value}</p>
      {sub && (
        <p className={clsx('text-xs mt-0.5',
          positive === true ? 'text-green-400' :
          positive === false ? 'text-red-400' :
          'text-slate-500'
        )}>
          {sub}
        </p>
      )}
    </div>
  );
}

export default function PortfolioPage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ['portfolio'],
    queryFn: () => gql<{ portfolio: PortfolioSnapshot }>(PORTFOLIO_QUERY),
    refetchInterval: 5000,
  });

  const p = data?.portfolio;

  if (isLoading) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-100">Portfolio</h1>
        <div className="text-center py-8 text-slate-400">Loading portfolio data...</div>
      </div>
    );
  }

  if (error || !p) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-100">Portfolio</h1>
        <div className="text-center py-8 text-red-400">Failed to load portfolio data</div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-slate-100">Portfolio</h1>

      {/* Stats Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <StatCard label="Total Value" value={formatUSD(p.totalValue, p.currency)} />
        <StatCard label="Cash Balance" value={formatUSD(p.cashBalance, p.currency)} />
        <StatCard label="Daily P&L" value={formatUSD(p.dailyPnl, p.currency)} sub={formatPct(p.dailyPnlPct)} positive={p.dailyPnl >= 0} />
        <StatCard label="Total P&L" value={formatUSD(p.totalPnl, p.currency)} sub={formatPct(p.totalPnl / (p.totalValue - p.totalPnl))} positive={p.totalPnl >= 0} />
        <StatCard label="Drawdown" value={formatPct(p.drawdownPct)} sub="from peak" positive={p.drawdownPct >= 0} />
      </div>

      {/* Equity Curve */}
      <div className="bg-slate-900/50 border border-slate-800 rounded-lg p-5">
        <h2 className="text-sm font-semibold text-slate-100 mb-4">Equity Curve</h2>
        <EquityCurveChart />
      </div>

      {/* Open Positions */}
      {p.positions.length > 0 && (
        <div className="bg-slate-900/50 border border-slate-800 rounded-lg p-5">
          <h2 className="text-sm font-semibold text-slate-100 mb-4">Open Positions</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-800">
                  <th className="text-left py-3 px-4 text-slate-400 font-medium">Symbol</th>
                  <th className="text-right py-3 px-4 text-slate-400 font-medium">Qty</th>
                  <th className="text-right py-3 px-4 text-slate-400 font-medium">Entry Price</th>
                  <th className="text-right py-3 px-4 text-slate-400 font-medium">Current Price</th>
                  <th className="text-right py-3 px-4 text-slate-400 font-medium">Market Value</th>
                  <th className="text-right py-3 px-4 text-slate-400 font-medium">Unrealised P&L</th>
                  <th className="text-right py-3 px-4 text-slate-400 font-medium">%</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {p.positions.map(pos => (
                  <tr key={pos.symbol} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-3 px-4 font-medium text-slate-100">{pos.symbol}</td>
                    <td className="text-right py-3 px-4 text-slate-300 font-mono">{pos.quantity}</td>
                    <td className="text-right py-3 px-4 text-slate-300 font-mono">${pos.avgEntryPrice.toFixed(2)}</td>
                    <td className="text-right py-3 px-4 text-slate-300 font-mono">${pos.currentPrice.toFixed(2)}</td>
                    <td className="text-right py-3 px-4 text-slate-300">{formatUSD(pos.marketValue, pos.currency)}</td>
                    <td className={clsx('text-right py-3 px-4 font-mono font-medium',
                      pos.unrealisedPnl >= 0 ? 'text-green-400' : 'text-red-400'
                    )}>
                      {formatUSD(pos.unrealisedPnl, pos.currency)}
                    </td>
                    <td className={clsx('text-right py-3 px-4 font-mono font-medium',
                      pos.unrealisedPct >= 0 ? 'text-green-400' : 'text-red-400'
                    )}>
                      {formatPct(pos.unrealisedPct)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function EquityCurveChart() {
  // Mock data - in production this would come from API
  const data = Array.from({ length: 30 }, (_, i) => ({
    date: new Date(Date.now() - (29 - i) * 86400000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    value: 100000 + Math.random() * 10000 - 5000 + i * 200,
  }));

  return (
    <ResponsiveContainer width="100%" height={300}>
      <AreaChart data={data}>
        <defs>
          <linearGradient id="colorValue" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#10b981" stopOpacity={0.3} />
            <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
          </linearGradient>
        </defs>
        <XAxis dataKey="date" stroke="#64748b" style={{ fontSize: '12px' }} />
        <YAxis stroke="#64748b" style={{ fontSize: '12px' }} width={60} />
        <Tooltip contentStyle={{ backgroundColor: '#1e293b', border: '1px solid #475569', borderRadius: '8px' }} />
        <Area type="monotone" dataKey="value" stroke="#10b981" strokeWidth={2} fillOpacity={1} fill="url(#colorValue)" />
      </AreaChart>
    </ResponsiveContainer>
  );
}
