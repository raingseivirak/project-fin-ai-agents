'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { gql } from '@/lib/graphql';
import {
  SYSTEM_CONFIG_QUERY,
  MONTROSE_SESSION_STATUS_QUERY,
  UPDATE_MONTROSE_CREDENTIALS_MUTATION,
  TEST_MONTROSE_CONNECTION_MUTATION,
  REFRESH_MONTROSE_SESSION_MUTATION,
  LLM_CACHE_STATS_QUERY,
  FLUSH_LLM_CACHE_MUTATION,
  NORDNET_REFRESH_STATUS_QUERY,
  REFRESH_NORDNET_DATA_MUTATION,
} from '@/lib/queries';
import { clsx } from 'clsx';
import { useState } from 'react';

// ── Interfaces ──────────────────────────────────────────────────────────────

interface LLMFallback { provider: string; model: string; }
interface LLMRouteEntry { taskType: string; provider: string; model: string; fallbacks: LLMFallback[]; }
interface ExchangeMapping { exchange: string; adapter: string; }

interface SystemConfig {
  brokerAdapter: string;
  exchangeMappings: ExchangeMapping[];
  llmRouting: LLMRouteEntry[];
  marketDataProvider: string;
  paperTradingMode: boolean;
  initialCash: number;
  currency: string;
  activeExchanges: string[];
  orchestratorMode: string;
  cycleIntervalMs: number;
  priceWatcherIntervalMs: number;
}

interface MontroseSessionStatus {
  connected: boolean;
  expired: boolean;
  lastRefreshAt: string | null;
  refreshCount: number;
  cookiePreview: string | null;
}

interface LLMCacheStats {
  hits: number;
  misses: number;
  hitRate: number;
  enabled: boolean;
}

// ── Shared Components ───────────────────────────────────────────────────────

function ConfigCard({ title, children, badge }: { title: string; children: React.ReactNode; badge?: React.ReactNode }) {
  return (
    <div className="bg-slate-900/50 border border-slate-800 rounded-lg p-5">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-sm font-semibold text-slate-100">{title}</h2>
        {badge}
      </div>
      {children}
    </div>
  );
}

function ConfigRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex justify-between items-center py-2 border-b border-slate-800/50 last:border-0">
      <span className="text-xs text-slate-400">{label}</span>
      <span className={clsx('text-xs text-slate-200', mono && 'font-mono')}>{value}</span>
    </div>
  );
}

function Badge({ text, variant = 'default' }: { text: string; variant?: 'default' | 'green' | 'yellow' | 'blue' | 'red' }) {
  const styles = {
    default: 'bg-slate-500/20 text-slate-300 border-slate-500/30',
    green: 'bg-green-500/20 text-green-400 border-green-500/30',
    yellow: 'bg-yellow-500/20 text-yellow-400 border-yellow-500/30',
    blue: 'bg-blue-500/20 text-blue-400 border-blue-500/30',
    red: 'bg-red-500/20 text-red-400 border-red-500/30',
  };
  return (
    <span className={clsx('text-xs px-2 py-0.5 rounded-full border', styles[variant])}>{text}</span>
  );
}

function SmallButton({ children, onClick, disabled, variant = 'default' }: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  variant?: 'default' | 'primary' | 'danger';
}) {
  const base = 'text-xs px-3 py-1.5 rounded border transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
  const styles = {
    default: 'border-slate-700 text-slate-300 hover:bg-slate-800',
    primary: 'border-blue-600 bg-blue-600/20 text-blue-300 hover:bg-blue-600/30',
    danger:  'border-red-700 bg-red-600/10 text-red-400 hover:bg-red-600/20',
  };
  return (
    <button className={clsx(base, styles[variant])} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

const formatCurrency = (v: number, curr = 'USD') =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: curr, maximumFractionDigits: 0 }).format(v);

// ── Montrose Credentials Card ───────────────────────────────────────────────

function MontroseCard() {
  const qc = useQueryClient();

  const { data: statusData } = useQuery({
    queryKey: ['montrose-session-status'],
    queryFn: () => gql<{ montroseSessionStatus: MontroseSessionStatus }>(MONTROSE_SESSION_STATUS_QUERY),
    refetchInterval: 15_000,
  });
  const status = statusData?.montroseSessionStatus;

  const [atCookie, setAtCookie] = useState('');
  const [authCookie, setAuthCookie] = useState('');
  const [csrfCookie, setCsrfCookie] = useState('');
  const [sessionCookie, setSessionCookie] = useState('');
  const [showValues, setShowValues] = useState(false);
  const [testResult, setTestResult] = useState<boolean | null>(null);

  const saveMutation = useMutation({
    mutationFn: () => gql(UPDATE_MONTROSE_CREDENTIALS_MUTATION, {
      atCookie, authCookie: authCookie || undefined,
      csrfCookie: csrfCookie || undefined, sessionCookie: sessionCookie || undefined,
    }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['montrose-session-status'] });
      setAtCookie(''); setAuthCookie(''); setCsrfCookie(''); setSessionCookie('');
    },
  });

  const testMutation = useMutation({
    mutationFn: () => gql<{ testMontroseConnection: boolean }>(TEST_MONTROSE_CONNECTION_MUTATION),
    onSuccess: (d) => { setTestResult(d.testMontroseConnection); setTimeout(() => setTestResult(null), 5000); },
  });

  const refreshMutation = useMutation({
    mutationFn: () => gql(REFRESH_MONTROSE_SESSION_MUTATION),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['montrose-session-status'] }),
  });

  const statusBadge = status
    ? status.connected
      ? <Badge text="Connected" variant="green" />
      : <Badge text="Expired" variant="red" />
    : <Badge text="Unknown" variant="yellow" />;

  return (
    <ConfigCard title="Montrose Session" badge={statusBadge}>
      {/* Status row */}
      {status && (
        <div className="space-y-1 mb-4">
          <ConfigRow label="Refresh Count" value={String(status.refreshCount)} />
          {status.lastRefreshAt && (
            <ConfigRow label="Last Refresh" value={new Date(status.lastRefreshAt).toLocaleTimeString()} />
          )}
          {status.cookiePreview && (
            <ConfigRow label="Cookie" value={status.cookiePreview} mono />
          )}
        </div>
      )}

      {/* Cookie inputs */}
      <div className="space-y-2 mb-4">
        <CookieInput label="montrose-at (required)" value={atCookie} onChange={setAtCookie} show={showValues} />
        <CookieInput label="montrose-auth (for auto-refresh)" value={authCookie} onChange={setAuthCookie} show={showValues} />
        <CookieInput label="montrose-csrf" value={csrfCookie} onChange={setCsrfCookie} show={showValues} />
        <CookieInput label="__session" value={sessionCookie} onChange={setSessionCookie} show={showValues} />
        <button
          className="text-xs text-slate-500 hover:text-slate-300 transition-colors"
          onClick={() => setShowValues(!showValues)}
        >
          {showValues ? 'Hide values' : 'Show values'}
        </button>
      </div>

      {/* Test result */}
      {testResult !== null && (
        <div className={clsx('text-xs mb-3 px-3 py-1.5 rounded border',
          testResult ? 'border-green-600/30 bg-green-500/10 text-green-400' : 'border-red-600/30 bg-red-500/10 text-red-400'
        )}>
          {testResult ? 'Connection successful' : 'Connection failed'}
        </div>
      )}

      {/* Action buttons */}
      <div className="flex gap-2 flex-wrap">
        <SmallButton variant="primary" onClick={() => saveMutation.mutate()} disabled={!atCookie || saveMutation.isPending}>
          {saveMutation.isPending ? 'Saving...' : 'Save Credentials'}
        </SmallButton>
        <SmallButton onClick={() => testMutation.mutate()} disabled={testMutation.isPending}>
          {testMutation.isPending ? 'Testing...' : 'Test Connection'}
        </SmallButton>
        <SmallButton onClick={() => refreshMutation.mutate()} disabled={refreshMutation.isPending}>
          {refreshMutation.isPending ? 'Refreshing...' : 'Force Refresh'}
        </SmallButton>
      </div>
    </ConfigCard>
  );
}

function CookieInput({ label, value, onChange, show }: {
  label: string; value: string; onChange: (v: string) => void; show: boolean;
}) {
  return (
    <div>
      <label className="text-xs text-slate-500 block mb-0.5">{label}</label>
      <input
        type={show ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Paste cookie value..."
        className="w-full bg-[#0a1520] border border-slate-700 rounded px-3 py-1.5 text-xs text-slate-200 font-mono placeholder:text-slate-600 focus:outline-none focus:border-blue-600 transition-colors"
      />
    </div>
  );
}

// ── LLM Cache Card ──────────────────────────────────────────────────────────

function LLMCacheCard() {
  const qc = useQueryClient();

  const { data: cacheData } = useQuery({
    queryKey: ['llm-cache-stats'],
    queryFn: () => gql<{ llmCacheStats: LLMCacheStats }>(LLM_CACHE_STATS_QUERY),
    refetchInterval: 10_000,
  });
  const stats = cacheData?.llmCacheStats;

  const flushMutation = useMutation({
    mutationFn: () => gql<{ flushLlmCache: number }>(FLUSH_LLM_CACHE_MUTATION),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['llm-cache-stats'] }),
  });

  const enabledBadge = stats
    ? stats.enabled
      ? <Badge text="Enabled" variant="green" />
      : <Badge text="Disabled" variant="yellow" />
    : null;

  return (
    <ConfigCard title="LLM Response Cache" badge={enabledBadge}>
      {stats ? (
        <>
          <div className="grid grid-cols-3 gap-4 mb-4">
            <div className="text-center">
              <p className="text-lg font-bold text-green-400">{stats.hits}</p>
              <p className="text-xs text-slate-500">Cache Hits</p>
            </div>
            <div className="text-center">
              <p className="text-lg font-bold text-slate-300">{stats.misses}</p>
              <p className="text-xs text-slate-500">Misses</p>
            </div>
            <div className="text-center">
              <p className="text-lg font-bold text-blue-400">{(stats.hitRate * 100).toFixed(1)}%</p>
              <p className="text-xs text-slate-500">Hit Rate</p>
            </div>
          </div>
          <div className="flex gap-2">
            <SmallButton variant="danger" onClick={() => flushMutation.mutate()} disabled={flushMutation.isPending}>
              {flushMutation.isPending ? 'Flushing...' : 'Flush Cache'}
            </SmallButton>
          </div>
        </>
      ) : (
        <p className="text-xs text-slate-400">Loading cache stats...</p>
      )}
    </ConfigCard>
  );
}

// ── Nordnet Data Card ────────────────────────────────────────────────────────

interface NordnetRefreshStatus {
  running: boolean;
  lastFullBootstrap: string | null;
  lastFundamentals: string | null;
  lastPriceRefresh: string | null;
  instrumentsCached: number;
  isMarketHours: boolean;
}

function NordnetCard() {
  const qc = useQueryClient();
  const [refreshResult, setRefreshResult] = useState<string | null>(null);

  const { data: statusData } = useQuery({
    queryKey: ['nordnet-refresh-status'],
    queryFn: () => gql<{ nordnetRefreshStatus: NordnetRefreshStatus }>(NORDNET_REFRESH_STATUS_QUERY),
    refetchInterval: 15_000,
  });
  const status = statusData?.nordnetRefreshStatus;

  const refreshMutation = useMutation({
    mutationFn: () => gql<{ refreshNordnetData: { total: number; errors: number; message: string } }>(REFRESH_NORDNET_DATA_MUTATION),
    onSuccess: (d) => {
      void qc.invalidateQueries({ queryKey: ['nordnet-refresh-status'] });
      setRefreshResult(d.refreshNordnetData.message);
      setTimeout(() => setRefreshResult(null), 8000);
    },
  });

  const statusBadge = status
    ? status.running
      ? <Badge text={`${status.instrumentsCached.toLocaleString()} instruments`} variant="green" />
      : <Badge text="Not Running" variant="yellow" />
    : <Badge text="Loading..." variant="default" />;

  const formatTime = (iso: string | null) => {
    if (!iso) return '—';
    return new Date(iso).toLocaleTimeString();
  };

  const formatAge = (iso: string | null) => {
    if (!iso) return '';
    const ms = Date.now() - new Date(iso).getTime();
    if (ms < 60_000) return `${Math.round(ms / 1000)}s ago`;
    if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m ago`;
    return `${(ms / 3_600_000).toFixed(1)}h ago`;
  };

  return (
    <ConfigCard title="Nordnet Market Data" badge={statusBadge}>
      {status ? (
        <>
          <div className="space-y-1 mb-4">
            <ConfigRow label="Market Hours" value={status.isMarketHours ? 'Open' : 'Closed'} />
            <ConfigRow
              label="Full Bootstrap"
              value={status.lastFullBootstrap ? `${formatTime(status.lastFullBootstrap)} (${formatAge(status.lastFullBootstrap)})` : 'Never'}
            />
            <ConfigRow
              label="Fundamentals Refresh"
              value={status.lastFundamentals ? `${formatTime(status.lastFundamentals)} (${formatAge(status.lastFundamentals)})` : 'Never'}
            />
            <ConfigRow
              label="Price Refresh"
              value={status.lastPriceRefresh ? `${formatTime(status.lastPriceRefresh)} (${formatAge(status.lastPriceRefresh)})` : 'Never'}
            />
          </div>

          {refreshResult && (
            <div className="text-xs mb-3 px-3 py-1.5 rounded border border-blue-600/30 bg-blue-500/10 text-blue-400">
              {refreshResult}
            </div>
          )}

          <div className="flex gap-2">
            <SmallButton variant="primary" onClick={() => refreshMutation.mutate()} disabled={refreshMutation.isPending}>
              {refreshMutation.isPending ? 'Refreshing...' : 'Force Refresh'}
            </SmallButton>
          </div>
        </>
      ) : (
        <p className="text-xs text-slate-400">Loading Nordnet status...</p>
      )}
    </ConfigCard>
  );
}

// ── Main Page ───────────────────────────────────────────────────────────────

export default function SettingsPage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ['system-config'],
    queryFn: () => gql<{ systemConfig: SystemConfig }>(SYSTEM_CONFIG_QUERY),
    refetchInterval: 30_000,
  });

  const config = data?.systemConfig;

  if (isLoading) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-100">Settings</h1>
        <div className="text-center py-8 text-slate-400">Loading configuration...</div>
      </div>
    );
  }

  if (error || !config) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-100">Settings</h1>
        <div className="text-center py-8 text-red-400">Failed to load configuration</div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-slate-100">Settings</h1>

      {/* Service cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <MontroseCard />
        <NordnetCard />
        <LLMCacheCard />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Broker Configuration */}
        <ConfigCard title="Broker">
          <ConfigRow label="Active Adapter" value={config.brokerAdapter} mono />
          <div className="mt-3">
            <p className="text-xs text-slate-500 mb-2">Exchange Mappings</p>
            <div className="space-y-1">
              {config.exchangeMappings.map((m) => (
                <div key={m.exchange} className="flex items-center gap-2">
                  <Badge text={m.exchange} variant="blue" />
                  <span className="text-xs text-slate-500">→</span>
                  <span className="text-xs text-slate-300 font-mono">{m.adapter}</span>
                </div>
              ))}
            </div>
          </div>
        </ConfigCard>

        {/* Trading Configuration */}
        <ConfigCard title="Trading">
          <ConfigRow
            label="Paper Trading"
            value={config.paperTradingMode ? 'Enabled' : 'Disabled'}
          />
          <ConfigRow
            label="Initial Cash"
            value={formatCurrency(config.initialCash, config.currency)}
          />
          <ConfigRow label="Currency" value={config.currency} mono />
          <ConfigRow
            label="Active Exchanges"
            value={config.activeExchanges.join(', ')}
            mono
          />
        </ConfigCard>

        {/* Market Data */}
        <ConfigCard title="Market Data">
          <ConfigRow label="Provider" value={config.marketDataProvider} mono />
        </ConfigCard>

        {/* Agent Runtime */}
        <ConfigCard title="Agent Runtime">
          <ConfigRow label="Orchestrator Mode" value={config.orchestratorMode} mono />
          <ConfigRow
            label="Cycle Interval"
            value={`${(config.cycleIntervalMs / 1000).toFixed(0)}s`}
          />
          <ConfigRow
            label="Price Watcher Interval"
            value={`${(config.priceWatcherIntervalMs / 1000).toFixed(0)}s`}
          />
        </ConfigCard>
      </div>

      {/* LLM Routing — full width */}
      <ConfigCard title="LLM Routing Table">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-800">
                <th className="text-left py-2 px-3 text-slate-400 font-medium text-xs">Task Type</th>
                <th className="text-left py-2 px-3 text-slate-400 font-medium text-xs">Provider</th>
                <th className="text-left py-2 px-3 text-slate-400 font-medium text-xs">Model</th>
                <th className="text-left py-2 px-3 text-slate-400 font-medium text-xs">Fallbacks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {config.llmRouting.map((route) => (
                <tr key={route.taskType} className="hover:bg-slate-800/30 transition-colors">
                  <td className="py-2 px-3 font-mono text-xs text-slate-100">
                    {route.taskType}
                  </td>
                  <td className="py-2 px-3">
                    <Badge text={route.provider} variant="blue" />
                  </td>
                  <td className="py-2 px-3 font-mono text-xs text-slate-300">
                    {route.model}
                  </td>
                  <td className="py-2 px-3">
                    <div className="flex gap-1 flex-wrap">
                      {route.fallbacks.map((fb, i) => (
                        <span
                          key={i}
                          className="text-xs text-slate-500 font-mono"
                        >
                          {fb.provider}/{fb.model.split('-').slice(-2).join('-')}
                          {i < route.fallbacks.length - 1 ? ' →' : ''}
                        </span>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </ConfigCard>
    </div>
  );
}
