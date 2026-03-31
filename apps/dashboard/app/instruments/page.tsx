'use client';

import { useQuery } from '@tanstack/react-query';
import { gql } from '@/lib/graphql';
import {
  INSTRUMENT_FUNDAMENTALS_QUERY,
  NORDNET_REFRESH_STATUS_QUERY,
  SHAREVILLE_PULSE_QUERY,
  SHAREVILLE_POSTS_QUERY,
  INSTRUMENT_LIVE_DATA_QUERY,
} from '@/lib/queries';
import { clsx } from 'clsx';
import { useState, useMemo, useCallback } from 'react';
import { formatDistanceToNow } from 'date-fns';
import {
  Search, ChevronUp, ChevronDown, ChevronRight, ArrowUpDown, X,
  TrendingUp, TrendingDown, Minus, MessageCircle, Users, Heart, Zap,
  Newspaper, ExternalLink, BarChart3, Info, Calendar, Sparkles,
} from 'lucide-react';

interface Instrument {
  id: string;
  symbol: string;
  name: string | null;
  longName: string | null;
  isin: string | null;
  currency: string | null;
  exchange: string | null;
  sector: string | null;
  instrumentType: string | null;
  iconUrl: string | null;
  isTradable: boolean | null;
  isShortable: boolean | null;
  pe: number | null;
  ps: number | null;
  eps: number | null;
  pb: number | null;
  dividendYield: number | null;
  dividendPerShare: number | null;
  marketCap: number | null;
  reportDate: string | null;
  reportType: string | null;
  reportDescription: string | null;
  numberOfOwners: number | null;
  return1d: number | null;
  return1w: number | null;
  return1m: number | null;
  return3m: number | null;
  returnYtd: number | null;
  return1y: number | null;
  return3y: number | null;
  return5y: number | null;
  priceLast: number | null;
  priceHigh: number | null;
  priceLow: number | null;
  priceBid: number | null;
  priceAsk: number | null;
  volume: number | null;
  turnover: number | null;
  tradingStatus: string | null;
  nordnetInstrId: number | null;
  updatedAt: string;
  priceUpdatedAt: string | null;
  fundamentalsUpdatedAt: string | null;
}

interface NordnetRefreshStatus {
  running: boolean;
  instrumentsCached: number;
  lastFundamentals: string | null;
  lastPriceRefresh: string | null;
  isMarketHours: boolean;
}

type SortField = 'symbol' | 'name' | 'priceLast' | 'return1d' | 'returnYtd' | 'pe' | 'dividendYield' | 'marketCap' | 'volume' | 'numberOfOwners';
type SortDir = 'asc' | 'desc';

const EXCHANGES = ['XSTO', 'FNSE', 'NGM', 'XCSE', 'XHEL', 'XOSL', 'NYSE', 'NASDAQ'];

function formatNum(v: number | null, decimals = 2): string {
  if (v == null) return '—';
  return v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function formatPct(v: number | null): string {
  if (v == null) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
}

function formatMarketCap(v: number | null): string {
  if (v == null) return '—';
  if (v >= 1e12) return `${(v / 1e12).toFixed(1)}T`;
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(0)}M`;
  return v.toLocaleString();
}

function formatVolume(v: number | null): string {
  if (v == null) return '—';
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(0)}K`;
  return v.toLocaleString();
}

function ReturnCell({ value }: { value: number | null }) {
  if (value == null) return <span className="text-slate-600">—</span>;
  const isPositive = value > 0;
  const isNegative = value < 0;
  return (
    <span className={clsx(
      'flex items-center gap-0.5',
      isPositive && 'text-green-400',
      isNegative && 'text-red-400',
      !isPositive && !isNegative && 'text-slate-400',
    )}>
      {isPositive ? <TrendingUp size={12} /> : isNegative ? <TrendingDown size={12} /> : <Minus size={12} />}
      {formatPct(value)}
    </span>
  );
}

function SortHeader({ label, field, current, dir, onSort }: {
  label: string;
  field: SortField;
  current: SortField;
  dir: SortDir;
  onSort: (f: SortField) => void;
}) {
  const isActive = current === field;
  return (
    <th
      className="text-left py-2.5 px-3 text-slate-400 font-medium text-xs cursor-pointer select-none hover:text-slate-200 transition-colors whitespace-nowrap"
      onClick={() => onSort(field)}
    >
      <span className="flex items-center gap-1">
        {label}
        {isActive
          ? dir === 'asc' ? <ChevronUp size={12} /> : <ChevronDown size={12} />
          : <ArrowUpDown size={10} className="opacity-30" />
        }
      </span>
    </th>
  );
}

export default function InstrumentsPage() {
  const [search, setSearch] = useState('');
  const [exchangeFilter, setExchangeFilter] = useState<string>('');
  const [sectorFilter, setSectorFilter] = useState('');
  const [sortField, setSortField] = useState<SortField>('marketCap');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [selectedInstrument, setSelectedInstrument] = useState<Instrument | null>(null);
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 50;

  const { data: statusData } = useQuery({
    queryKey: ['nordnet-refresh-status'],
    queryFn: () => gql<{ nordnetRefreshStatus: NordnetRefreshStatus }>(NORDNET_REFRESH_STATUS_QUERY),
    refetchInterval: 30_000,
  });

  const { data, isLoading, error } = useQuery({
    queryKey: ['instrument-fundamentals', exchangeFilter],
    queryFn: () => gql<{ instrumentFundamentals: Instrument[] }>(INSTRUMENT_FUNDAMENTALS_QUERY, {
      exchange: exchangeFilter || undefined,
      limit: 5000,
    }),
    refetchInterval: 60_000,
  });

  const instruments = data?.instrumentFundamentals ?? [];
  const status = statusData?.nordnetRefreshStatus;

  const sectors = useMemo(() => {
    const set = new Set<string>();
    for (const inst of instruments) {
      if (inst.sector) set.add(inst.sector);
    }
    return Array.from(set).sort();
  }, [instruments]);

  const filtered = useMemo(() => {
    let list = instruments;

    if (sectorFilter) {
      list = list.filter(i => i.sector === sectorFilter);
    }

    if (search) {
      const q = search.toUpperCase().trim();
      const matches = list.filter(i =>
        i.symbol.toUpperCase().includes(q) ||
        (i.name?.toUpperCase().includes(q)) ||
        (i.isin?.toUpperCase().includes(q))
      );

      // Sort: exact symbol match first, then symbol-starts-with, then the rest
      matches.sort((a, b) => {
        const aExact = a.symbol.toUpperCase() === q ? 0 : a.symbol.toUpperCase().startsWith(q) ? 1 : 2;
        const bExact = b.symbol.toUpperCase() === q ? 0 : b.symbol.toUpperCase().startsWith(q) ? 1 : 2;
        if (aExact !== bExact) return aExact - bExact;
        // Within same tier, use the selected sort
        const av = a[sortField];
        const bv = b[sortField];
        if (av == null && bv == null) return 0;
        if (av == null) return 1;
        if (bv == null) return -1;
        if (typeof av === 'string' && typeof bv === 'string') {
          return sortDir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av);
        }
        return sortDir === 'asc' ? (av as number) - (bv as number) : (bv as number) - (av as number);
      });

      return matches;
    }

    list = [...list].sort((a, b) => {
      const av = a[sortField];
      const bv = b[sortField];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === 'string' && typeof bv === 'string') {
        return sortDir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av);
      }
      return sortDir === 'asc' ? (av as number) - (bv as number) : (bv as number) - (av as number);
    });

    return list;
  }, [instruments, search, sectorFilter, sortField, sortDir]);

  const paged = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);

  const handleSort = (field: SortField) => {
    if (field === sortField) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDir('desc');
    }
    setPage(0);
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-100">Instruments</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {status
              ? `${status.instrumentsCached.toLocaleString()} instruments cached`
              : 'Loading...'
            }
            {status?.lastFundamentals && ` — last updated ${new Date(status.lastFundamentals).toLocaleTimeString()}`}
          </p>
        </div>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 max-w-xs">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(0); }}
            placeholder="Search symbol, name, or ISIN..."
            className="w-full bg-[#0a1520] border border-slate-700 rounded-lg pl-9 pr-8 py-2 text-sm text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-blue-600 transition-colors"
          />
          {search && (
            <button onClick={() => setSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300">
              <X size={14} />
            </button>
          )}
        </div>

        <select
          value={exchangeFilter}
          onChange={(e) => { setExchangeFilter(e.target.value); setPage(0); }}
          className="bg-[#0a1520] border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-blue-600"
        >
          <option value="">All Exchanges</option>
          {EXCHANGES.map(ex => <option key={ex} value={ex}>{ex}</option>)}
        </select>

        <select
          value={sectorFilter}
          onChange={(e) => { setSectorFilter(e.target.value); setPage(0); }}
          className="bg-[#0a1520] border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-blue-600 max-w-[200px]"
        >
          <option value="">All Sectors</option>
          {sectors.map(s => <option key={s} value={s}>{s}</option>)}
        </select>

        <span className="text-xs text-slate-500 ml-auto">
          {filtered.length.toLocaleString()} results
        </span>
      </div>

      {/* Table */}
      {isLoading ? (
        <div className="text-center py-16 text-slate-400">Loading instruments...</div>
      ) : error ? (
        <div className="text-center py-16 text-red-400">Failed to load instruments</div>
      ) : (
        <div className="bg-slate-900/50 border border-slate-800 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-900/80">
                  <SortHeader label="Symbol" field="symbol" current={sortField} dir={sortDir} onSort={handleSort} />
                  <SortHeader label="Name" field="name" current={sortField} dir={sortDir} onSort={handleSort} />
                  <SortHeader label="Price" field="priceLast" current={sortField} dir={sortDir} onSort={handleSort} />
                  <SortHeader label="1D" field="return1d" current={sortField} dir={sortDir} onSort={handleSort} />
                  <SortHeader label="YTD" field="returnYtd" current={sortField} dir={sortDir} onSort={handleSort} />
                  <SortHeader label="P/E" field="pe" current={sortField} dir={sortDir} onSort={handleSort} />
                  <SortHeader label="Div Yield" field="dividendYield" current={sortField} dir={sortDir} onSort={handleSort} />
                  <SortHeader label="Market Cap" field="marketCap" current={sortField} dir={sortDir} onSort={handleSort} />
                  <SortHeader label="Volume" field="volume" current={sortField} dir={sortDir} onSort={handleSort} />
                  <SortHeader label="Owners" field="numberOfOwners" current={sortField} dir={sortDir} onSort={handleSort} />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50">
                {paged.map((inst) => (
                  <tr
                    key={inst.id}
                    className="hover:bg-slate-800/30 transition-colors cursor-pointer"
                    onClick={() => setSelectedInstrument(inst)}
                  >
                    <td className="py-2 px-3">
                      <div className="flex items-center gap-2">
                        {inst.iconUrl ? (
                          <img src={inst.iconUrl} alt="" className="w-5 h-5 rounded-full object-cover bg-slate-800 shrink-0" />
                        ) : (
                          <div className="w-5 h-5 rounded-full bg-slate-700 shrink-0 flex items-center justify-center text-[8px] text-slate-400 font-bold">
                            {inst.symbol.charAt(0)}
                          </div>
                        )}
                        <span className="font-mono text-xs font-medium text-slate-100">{inst.symbol}</span>
                        {inst.exchange && (
                          <span className="text-[10px] text-slate-500 bg-slate-800 px-1.5 py-0.5 rounded">{inst.exchange}</span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 px-3 text-xs text-slate-300 max-w-[200px] truncate">{inst.name ?? '—'}</td>
                    <td className="py-2 px-3 text-xs text-slate-200 font-mono text-right">
                      {inst.priceLast != null ? formatNum(inst.priceLast) : '—'}
                      {inst.currency && <span className="text-slate-500 ml-1">{inst.currency}</span>}
                    </td>
                    <td className="py-2 px-3 text-xs text-right"><ReturnCell value={inst.return1d} /></td>
                    <td className="py-2 px-3 text-xs text-right"><ReturnCell value={inst.returnYtd} /></td>
                    <td className="py-2 px-3 text-xs text-slate-300 font-mono text-right">{formatNum(inst.pe, 1)}</td>
                    <td className="py-2 px-3 text-xs text-slate-300 font-mono text-right">
                      {inst.dividendYield != null ? `${inst.dividendYield.toFixed(1)}%` : '—'}
                    </td>
                    <td className="py-2 px-3 text-xs text-slate-300 font-mono text-right">{formatMarketCap(inst.marketCap)}</td>
                    <td className="py-2 px-3 text-xs text-slate-400 font-mono text-right">{formatVolume(inst.volume)}</td>
                    <td className="py-2 px-3 text-xs text-slate-400 font-mono text-right">
                      {inst.numberOfOwners != null ? inst.numberOfOwners.toLocaleString() : '—'}
                    </td>
                  </tr>
                ))}
                {paged.length === 0 && (
                  <tr>
                    <td colSpan={10} className="py-12 text-center text-slate-500 text-sm">
                      {instruments.length === 0
                        ? 'No instrument data available. Run a Nordnet data refresh from Settings.'
                        : 'No instruments match your search.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between px-4 py-3 border-t border-slate-800">
              <span className="text-xs text-slate-500">
                Page {page + 1} of {totalPages}
              </span>
              <div className="flex gap-2">
                <button
                  onClick={() => setPage(p => Math.max(0, p - 1))}
                  disabled={page === 0}
                  className="text-xs px-3 py-1 rounded border border-slate-700 text-slate-400 hover:bg-slate-800 disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  Previous
                </button>
                <button
                  onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                  disabled={page >= totalPages - 1}
                  className="text-xs px-3 py-1 rounded border border-slate-700 text-slate-400 hover:bg-slate-800 disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Detail Panel (slide-over) */}
      {selectedInstrument && (
        <InstrumentDetail instrument={selectedInstrument} onClose={() => setSelectedInstrument(null)} />
      )}
    </div>
  );
}

interface PulseData {
  date: string;
  threadCount: number;
  replyCount: number;
  uniqueCommenters: number;
  totalLikes: number;
  maxLikes: number;
  highFollowerPosts: number;
  velocityRatio: number | null;
}

interface PostData {
  id: string;
  username: string;
  followerCount: number;
  message: string;
  likes: number;
  replies: number;
  publishedAt: string;
}

interface LiveNewsPreview {
  id: string;
  headline: string;
  agencyName: string | null;
  agencyLogoUrl: string | null;
  newsType: string | null;
  publishedAt: string;
  symbols: string[];
  originalLink: string | null;
}

interface LiveSharevilleThread {
  id: string;
  message: string;
  username: string;
  avatarUrl: string | null;
  likes: number;
  replies: number;
  publishedAt: string;
}

interface LiveData {
  newsPreviews: LiveNewsPreview[];
  sharevilleThreads: LiveSharevilleThread[];
  newsTotal: number;
  companySummary: string | null;
  companyDescription: string | null;
}

type DetailTab = 'overview' | 'news' | 'social';

const INITIAL_NEWS_COUNT    = 5;
const INITIAL_THREAD_COUNT  = 3;
const NEWS_EXPAND_STEP      = 10;
const THREAD_EXPAND_STEP    = 5;

function InstrumentDetail({ instrument: inst, onClose }: { instrument: Instrument; onClose: () => void }) {
  const [activeTab, setActiveTab] = useState<DetailTab>('overview');
  const [newsLimit, setNewsLimit] = useState(INITIAL_NEWS_COUNT);
  const [threadLimit, setThreadLimit] = useState(INITIAL_THREAD_COUNT);
  const [aboutExpanded, setAboutExpanded] = useState(false);

  const { data: pulseData } = useQuery<{ sharevillePulse: PulseData[] }>({
    queryKey: ['sharevillePulse', inst.symbol],
    queryFn:  () => gql<{ sharevillePulse: PulseData[] }>(SHAREVILLE_PULSE_QUERY, { symbol: inst.symbol, days: 7 }),
  });

  const { data: postsData } = useQuery<{ sharevillePosts: PostData[] }>({
    queryKey: ['sharevillePosts', inst.symbol],
    queryFn:  () => gql<{ sharevillePosts: PostData[] }>(SHAREVILLE_POSTS_QUERY, { symbol: inst.symbol, limit: 5 }),
  });

  const { data: liveData, isLoading: liveLoading } = useQuery<{ instrumentLiveData: LiveData }>({
    queryKey: ['instrumentLiveData', inst.nordnetInstrId],
    queryFn:  () => gql<{ instrumentLiveData: LiveData }>(INSTRUMENT_LIVE_DATA_QUERY, {
      nordnetInstrId: inst.nordnetInstrId ?? 0,
      name: inst.longName ?? inst.name ?? '',
      symbol: inst.symbol,
      exchange: inst.exchange ?? '',
    }),
    enabled: !!inst.nordnetInstrId,
    staleTime: 5 * 60 * 1000,
  });

  const pulses  = pulseData?.sharevillePulse ?? [];
  const posts   = postsData?.sharevillePosts ?? [];
  const live    = liveData?.instrumentLiveData;
  const news    = live?.newsPreviews ?? [];
  const threads = live?.sharevilleThreads ?? [];
  const latestPulse = pulses[0] ?? null;

  const newsCount   = news.length + (live?.newsTotal ? Math.max(0, live.newsTotal - news.length) : 0);
  const socialCount = threads.length + posts.length;

  const resetLimits = useCallback(() => {
    setNewsLimit(INITIAL_NEWS_COUNT);
    setThreadLimit(INITIAL_THREAD_COUNT);
  }, []);

  const handleTabChange = useCallback((tab: DetailTab) => {
    setActiveTab(tab);
    resetLimits();
  }, [resetLimits]);

  const tabs: { key: DetailTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { key: 'overview', label: 'Overview', icon: <BarChart3 size={13} /> },
    { key: 'news',     label: 'News',     icon: <Newspaper size={13} />, badge: newsCount || undefined },
    { key: 'social',   label: 'Social',   icon: <Users size={13} />,     badge: socialCount || undefined },
  ];

  return (
    <div className="fixed inset-0 z-50 flex justify-end" onClick={onClose}>
      <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" />
      <div
        className="relative w-full max-w-md bg-[#0f1929] border-l border-slate-800 h-full flex flex-col shadow-2xl animate-in slide-in-from-right duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header — always visible, not scrollable */}
        <div className="shrink-0 px-5 pt-5 pb-0">
          <div className="flex items-start justify-between mb-4">
            <div className="flex items-start gap-3">
              {inst.iconUrl ? (
                <img src={inst.iconUrl} alt="" className="w-10 h-10 rounded-lg object-cover bg-slate-800 shrink-0 mt-0.5" />
              ) : (
                <div className="w-10 h-10 rounded-lg bg-slate-700 shrink-0 flex items-center justify-center text-sm text-slate-400 font-bold mt-0.5">
                  {inst.symbol.charAt(0)}
                </div>
              )}
              <div>
                <h2 className="text-lg font-bold text-slate-100">{inst.symbol}</h2>
                <p className="text-sm text-slate-400 line-clamp-1">{inst.longName ?? inst.name}</p>
                <div className="flex gap-1.5 mt-1.5 flex-wrap">
                  {inst.exchange && <span className="text-[10px] bg-blue-500/20 text-blue-400 px-2 py-0.5 rounded-full border border-blue-500/30">{inst.exchange}</span>}
                  {inst.sector && <span className="text-[10px] bg-slate-500/20 text-slate-400 px-2 py-0.5 rounded-full border border-slate-500/30 max-w-[120px] truncate">{inst.sector}</span>}
                </div>
              </div>
            </div>
            <button onClick={onClose} className="text-slate-500 hover:text-slate-300 transition-colors p-1 -mr-1">
              <X size={18} />
            </button>
          </div>

          {/* Price ribbon — compact, always visible */}
          <div className="flex items-baseline gap-3 mb-3">
            <span className="text-2xl font-bold text-slate-100 tabular-nums">
              {formatNum(inst.priceLast)}
            </span>
            <span className="text-sm text-slate-500">{inst.currency}</span>
            <ReturnCell value={inst.return1d} />
            {inst.tradingStatus && (
              <span className="text-[10px] bg-yellow-500/15 text-yellow-400 px-1.5 py-0.5 rounded border border-yellow-500/20 ml-auto">
                {inst.tradingStatus}
              </span>
            )}
          </div>

          {/* Tabs */}
          <div className="flex gap-0 border-b border-slate-800 -mx-5 px-5">
            {tabs.map(tab => (
              <button
                key={tab.key}
                onClick={() => handleTabChange(tab.key)}
                className={clsx(
                  'flex items-center gap-1.5 px-3 py-2 text-xs font-medium transition-colors border-b-2 -mb-px',
                  activeTab === tab.key
                    ? 'text-sky-400 border-sky-400'
                    : 'text-slate-500 border-transparent hover:text-slate-300',
                )}
              >
                {tab.icon}
                {tab.label}
                {tab.badge != null && tab.badge > 0 && (
                  <span className={clsx(
                    'text-[9px] px-1.5 py-0.5 rounded-full font-semibold tabular-nums',
                    activeTab === tab.key
                      ? 'bg-sky-500/20 text-sky-400'
                      : 'bg-slate-700 text-slate-400',
                  )}>
                    {tab.badge > 99 ? '99+' : tab.badge}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        {/* Scrollable content area */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {activeTab === 'overview' && (
            <OverviewTab
              inst={inst}
              live={live}
              liveLoading={liveLoading}
              latestPulse={latestPulse}
              pulses={pulses}
              aboutExpanded={aboutExpanded}
              setAboutExpanded={setAboutExpanded}
            />
          )}

          {activeTab === 'news' && (
            <NewsTab
              news={news}
              live={live}
              liveLoading={liveLoading}
              newsLimit={newsLimit}
              setNewsLimit={setNewsLimit}
              symbol={inst.symbol}
            />
          )}

          {activeTab === 'social' && (
            <SocialTab
              threads={threads}
              posts={posts}
              latestPulse={latestPulse}
              pulses={pulses}
              liveLoading={liveLoading}
              threadLimit={threadLimit}
              setThreadLimit={setThreadLimit}
              symbol={inst.symbol}
            />
          )}
        </div>

        {/* Footer */}
        <div className="shrink-0 px-5 py-2.5 border-t border-slate-800 bg-[#0c1422]">
          <p className="text-[10px] text-slate-600">
            Price: {inst.priceUpdatedAt ? new Date(inst.priceUpdatedAt).toLocaleString() : 'never'}
            {' · '}
            Fundamentals: {inst.fundamentalsUpdatedAt ? new Date(inst.fundamentalsUpdatedAt).toLocaleString() : 'never'}
          </p>
        </div>
      </div>
    </div>
  );
}

/* ── Tab: Overview ────────────────────────────────────────────────────────── */

function OverviewTab({ inst, live, liveLoading, latestPulse, pulses, aboutExpanded, setAboutExpanded }: {
  inst: Instrument;
  live: LiveData | undefined;
  liveLoading: boolean;
  latestPulse: PulseData | null;
  pulses: PulseData[];
  aboutExpanded: boolean;
  setAboutExpanded: (v: boolean) => void;
}) {
  return (
    <div className="space-y-0">
      {/* AI Summary — highlighted at top if available */}
      {live?.companySummary && (
        <div className="mb-4 p-3 rounded-lg bg-gradient-to-r from-sky-500/5 to-violet-500/5 border border-sky-500/20">
          <div className="flex items-center gap-1.5 mb-1.5">
            <Sparkles size={11} className="text-sky-400" />
            <span className="text-[10px] font-semibold text-sky-400 uppercase tracking-wide">AI Summary</span>
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">{live.companySummary}</p>
        </div>
      )}

      {/* Price detail */}
      <Section title="Price & Trading">
        <div className="grid grid-cols-3 gap-x-4 gap-y-1">
          <DetailRow label="Bid" value={formatNum(inst.priceBid)} />
          <DetailRow label="Ask" value={formatNum(inst.priceAsk)} />
          <DetailRow label="Volume" value={formatVolume(inst.volume)} />
          <DetailRow label="High" value={formatNum(inst.priceHigh)} />
          <DetailRow label="Low" value={formatNum(inst.priceLow)} />
          <DetailRow label="Turnover" value={inst.turnover != null ? formatMarketCap(inst.turnover) : '—'} />
        </div>
      </Section>

      {/* Returns — compact horizontal bar */}
      <Section title="Returns">
        <div className="flex gap-2 flex-wrap">
          {[
            { label: '1D', v: inst.return1d },
            { label: '1W', v: inst.return1w },
            { label: '1M', v: inst.return1m },
            { label: '3M', v: inst.return3m },
            { label: 'YTD', v: inst.returnYtd },
            { label: '1Y', v: inst.return1y },
            { label: '3Y', v: inst.return3y },
            { label: '5Y', v: inst.return5y },
          ].map(r => (
            <div key={r.label} className="text-center px-2 py-1.5 bg-slate-800/40 rounded-lg border border-slate-800/50 min-w-[52px]">
              <div className="text-[10px] text-slate-500 mb-0.5">{r.label}</div>
              <div className="text-xs"><ReturnCell value={r.v} /></div>
            </div>
          ))}
        </div>
      </Section>

      {/* Key Ratios */}
      <Section title="Key Ratios">
        <div className="grid grid-cols-2 gap-x-6 gap-y-1">
          <DetailRow label="P/E" value={formatNum(inst.pe, 1)} />
          <DetailRow label="P/S" value={formatNum(inst.ps, 1)} />
          <DetailRow label="P/B" value={formatNum(inst.pb, 1)} />
          <DetailRow label="EPS" value={formatNum(inst.eps)} />
          <DetailRow label="Div Yield" value={inst.dividendYield != null ? `${inst.dividendYield.toFixed(2)}%` : '—'} />
          <DetailRow label="Div/Share" value={formatNum(inst.dividendPerShare)} />
          <DetailRow label="Market Cap" value={formatMarketCap(inst.marketCap)} />
          <DetailRow label="Owners" value={inst.numberOfOwners?.toLocaleString() ?? '—'} />
        </div>
      </Section>

      {/* Upcoming Event */}
      {inst.reportDate && (
        <Section title="Upcoming">
          <div className="flex items-center gap-2.5 p-2.5 bg-slate-800/40 rounded-lg border border-slate-800/50">
            <Calendar size={14} className="text-sky-400 shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-xs font-medium text-slate-200 truncate">
                {inst.reportDescription ?? inst.reportType ?? 'Earnings Report'}
              </p>
              <p className="text-[10px] text-slate-500 mt-0.5">{new Date(inst.reportDate).toLocaleDateString()}</p>
            </div>
          </div>
        </Section>
      )}

      {/* Social Pulse quickglance */}
      {latestPulse && (
        <Section title="Social Pulse">
          <div className="flex items-center gap-3">
            {latestPulse.velocityRatio != null && (
              <div className={clsx(
                'flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-sm font-semibold',
                latestPulse.velocityRatio > 2
                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-400'
                  : 'bg-slate-800/50 border-slate-700 text-slate-300',
              )}>
                <Zap size={12} />
                {latestPulse.velocityRatio.toFixed(1)}x
              </div>
            )}
            <div className="flex gap-3 text-xs text-slate-400">
              <span className="flex items-center gap-1"><MessageCircle size={10} /> {latestPulse.threadCount}</span>
              <span className="flex items-center gap-1"><Heart size={10} /> {latestPulse.totalLikes}</span>
              <span className="flex items-center gap-1"><Users size={10} /> {latestPulse.uniqueCommenters}</span>
            </div>
            {latestPulse.velocityRatio != null && latestPulse.velocityRatio > 2 && (
              <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-400 border border-amber-500/30 ml-auto">
                Anomalous
              </span>
            )}
          </div>
        </Section>
      )}

      {/* About — collapsed by default */}
      {live?.companyDescription && (
        <Section title="About">
          <p className={clsx(
            'text-xs text-slate-400 leading-relaxed transition-all',
            !aboutExpanded && 'line-clamp-3',
          )}>
            {live.companyDescription}
          </p>
          {live.companyDescription.length > 150 && (
            <button
              onClick={() => setAboutExpanded(!aboutExpanded)}
              className="text-[10px] text-sky-400 hover:text-sky-300 mt-1"
            >
              {aboutExpanded ? 'Show less' : 'Read more'}
            </button>
          )}
        </Section>
      )}

      {/* Instrument Info */}
      <CollapsibleSection title="Instrument Info" icon={<Info size={11} />} defaultOpen={false}>
        <div className="grid grid-cols-2 gap-x-6 gap-y-1">
          <DetailRow label="ISIN" value={inst.isin ?? '—'} />
          <DetailRow label="Type" value={inst.instrumentType ?? '—'} />
          <DetailRow label="Tradable" value={inst.isTradable ? 'Yes' : inst.isTradable === false ? 'No' : '—'} />
          <DetailRow label="Shortable" value={inst.isShortable ? 'Yes' : inst.isShortable === false ? 'No' : '—'} />
          <DetailRow label="Nordnet ID" value={inst.nordnetInstrId?.toString() ?? '—'} />
        </div>
      </CollapsibleSection>
    </div>
  );
}

/* ── Tab: News ────────────────────────────────────────────────────────────── */

function NewsTab({ news, live, liveLoading, newsLimit, setNewsLimit, symbol }: {
  news: LiveNewsPreview[];
  live: LiveData | undefined;
  liveLoading: boolean;
  newsLimit: number;
  setNewsLimit: (v: number) => void;
  symbol: string;
}) {
  const visibleNews = news.slice(0, newsLimit);
  const hasMore = news.length > newsLimit;

  return (
    <div className="space-y-3">
      {/* Header stats */}
      {!liveLoading && news.length > 0 && (
        <div className="flex items-center gap-2 text-[10px] text-slate-500 pb-2 border-b border-slate-800/50">
          <Newspaper size={11} />
          <span>{news.length} articles{live?.newsTotal && live.newsTotal > news.length ? ` (${live.newsTotal} total)` : ''}</span>
        </div>
      )}

      {liveLoading ? (
        <div className="space-y-2">
          {[0, 1, 2].map(i => (
            <div key={i} className="p-3 bg-slate-800/20 rounded-lg animate-pulse h-16" />
          ))}
        </div>
      ) : visibleNews.length > 0 ? (
        <>
          <div className="space-y-1.5">
            {visibleNews.map(article => (
              <NewsCard key={article.id} article={article} />
            ))}
          </div>

          {hasMore && (
            <button
              onClick={() => setNewsLimit(newsLimit + NEWS_EXPAND_STEP)}
              className="w-full py-2 text-xs text-sky-400 hover:text-sky-300 hover:bg-sky-500/5 rounded-lg border border-dashed border-slate-700 transition-colors"
            >
              Show {Math.min(NEWS_EXPAND_STEP, news.length - newsLimit)} more articles
            </button>
          )}
        </>
      ) : (
        <div className="text-center py-10">
          <Newspaper size={24} className="text-slate-700 mx-auto mb-2" />
          <p className="text-xs text-slate-500">No recent news for {symbol}</p>
        </div>
      )}
    </div>
  );
}

function NewsCard({ article }: { article: LiveNewsPreview }) {
  return (
    <div className="group p-2.5 bg-slate-800/20 hover:bg-slate-800/40 rounded-lg border border-slate-800/40 transition-colors">
      <div className="flex items-start gap-2">
        {article.agencyLogoUrl ? (
          <img src={article.agencyLogoUrl} alt="" className="w-4 h-4 rounded object-contain bg-white/10 shrink-0 mt-0.5" />
        ) : (
          <Newspaper size={12} className="text-slate-600 shrink-0 mt-1" />
        )}
        <div className="flex-1 min-w-0">
          <p className="text-xs text-slate-200 leading-snug line-clamp-2 group-hover:text-slate-100 transition-colors">{article.headline}</p>
          <div className="flex items-center gap-2 mt-1.5 text-[10px] text-slate-600">
            {article.agencyName && <span className="font-medium">{article.agencyName}</span>}
            <span>{formatDistanceToNow(new Date(article.publishedAt), { addSuffix: true })}</span>
            {article.newsType === 'PRESS_RELEASE' && (
              <span className="text-violet-400 bg-violet-500/10 px-1.5 py-0.5 rounded border border-violet-500/20">PR</span>
            )}
            {article.symbols.length > 0 && (
              <span className="text-slate-600 font-mono">{article.symbols.slice(0, 2).join(', ')}{article.symbols.length > 2 ? ` +${article.symbols.length - 2}` : ''}</span>
            )}
            {article.originalLink && (
              <a
                href={article.originalLink}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sky-400 hover:text-sky-300 ml-auto opacity-0 group-hover:opacity-100 transition-opacity"
                onClick={e => e.stopPropagation()}
              >
                <ExternalLink size={10} />
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Tab: Social ──────────────────────────────────────────────────────────── */

function SocialTab({ threads, posts, latestPulse, pulses, liveLoading, threadLimit, setThreadLimit, symbol }: {
  threads: LiveSharevilleThread[];
  posts: PostData[];
  latestPulse: PulseData | null;
  pulses: PulseData[];
  liveLoading: boolean;
  threadLimit: number;
  setThreadLimit: (v: number) => void;
  symbol: string;
}) {
  const visibleThreads = threads.slice(0, threadLimit);
  const hasMoreThreads = threads.length > threadLimit;

  return (
    <div className="space-y-4">
      {/* Pulse overview card */}
      {latestPulse && (
        <div className="p-3 bg-slate-800/30 rounded-lg border border-slate-800/50">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">24h Pulse</span>
            {latestPulse.velocityRatio != null && (
              <span className={clsx(
                'text-xs font-bold flex items-center gap-1',
                latestPulse.velocityRatio > 3 ? 'text-amber-400' : latestPulse.velocityRatio > 2 ? 'text-yellow-400' : 'text-slate-300',
              )}>
                <Zap size={11} />
                {latestPulse.velocityRatio.toFixed(1)}x
                {latestPulse.velocityRatio > 2 && (
                  <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-400 border border-amber-500/30 ml-1 font-medium">
                    Anomalous
                  </span>
                )}
              </span>
            )}
          </div>
          <div className="grid grid-cols-4 gap-2">
            <PulseMetric icon={<MessageCircle size={10} />} label="Threads" value={latestPulse.threadCount} />
            <PulseMetric icon={<MessageCircle size={10} />} label="Replies" value={latestPulse.replyCount} />
            <PulseMetric icon={<Heart size={10} />} label="Likes" value={latestPulse.totalLikes} />
            <PulseMetric icon={<Users size={10} />} label="Users" value={latestPulse.uniqueCommenters} />
          </div>

          {pulses.length > 1 && (
            <div className="mt-3 flex items-end gap-0.5 h-8">
              {[...pulses].reverse().map((p, i) => {
                const maxThreads = Math.max(...pulses.map(d => d.threadCount), 1);
                const height = Math.max(2, (p.threadCount / maxThreads) * 32);
                return (
                  <div
                    key={i}
                    className={clsx(
                      'flex-1 rounded-t-sm transition-all',
                      p.velocityRatio != null && p.velocityRatio > 2 ? 'bg-amber-400/60' : 'bg-sky-400/40',
                    )}
                    style={{ height: `${height}px` }}
                    title={`${new Date(p.date).toLocaleDateString()}: ${p.threadCount} threads`}
                  />
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Live discussions */}
      <div>
        <div className="flex items-center gap-2 text-[10px] text-slate-500 pb-2 border-b border-slate-800/50 mb-2">
          <MessageCircle size={11} />
          <span>Shareville Discussions{threads.length > 0 ? ` (${threads.length})` : ''}</span>
        </div>

        {liveLoading ? (
          <div className="space-y-2">
            {[0, 1, 2].map(i => (
              <div key={i} className="p-3 bg-slate-800/20 rounded-lg animate-pulse h-20" />
            ))}
          </div>
        ) : visibleThreads.length > 0 ? (
          <>
            <div className="space-y-1.5">
              {visibleThreads.map(thread => (
                <ThreadCard key={thread.id} thread={thread} />
              ))}
            </div>

            {hasMoreThreads && (
              <button
                onClick={() => setThreadLimit(threadLimit + THREAD_EXPAND_STEP)}
                className="w-full mt-2 py-2 text-xs text-sky-400 hover:text-sky-300 hover:bg-sky-500/5 rounded-lg border border-dashed border-slate-700 transition-colors"
              >
                Show {Math.min(THREAD_EXPAND_STEP, threads.length - threadLimit)} more discussions
              </button>
            )}
          </>
        ) : (
          <p className="text-xs text-slate-600 italic py-4 text-center">No Shareville discussions found</p>
        )}
      </div>

      {/* Notable posts (from DB — tracked over time) */}
      {posts.length > 0 && (
        <div>
          <div className="flex items-center gap-2 text-[10px] text-slate-500 pb-2 border-b border-slate-800/50 mb-2">
            <Zap size={11} />
            <span>Notable Posts ({posts.length})</span>
          </div>
          <div className="space-y-1.5">
            {posts.map(post => (
              <div key={post.id} className="p-2.5 bg-slate-800/20 hover:bg-slate-800/40 rounded-lg border border-slate-800/40 transition-colors">
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-xs font-medium text-slate-300">{post.username}</span>
                  {post.followerCount > 0 && (
                    <span className="text-[10px] text-slate-600 flex items-center gap-0.5"><Users size={8} /> {post.followerCount}</span>
                  )}
                  <span className="text-[10px] text-slate-600 ml-auto">
                    {formatDistanceToNow(new Date(post.publishedAt), { addSuffix: true })}
                  </span>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed line-clamp-2">{post.message}</p>
                <div className="flex items-center gap-3 mt-1.5 text-[10px] text-slate-600">
                  <span className="flex items-center gap-0.5"><Heart size={9} /> {post.likes}</span>
                  <span className="flex items-center gap-0.5"><MessageCircle size={9} /> {post.replies}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {!latestPulse && threads.length === 0 && posts.length === 0 && !liveLoading && (
        <div className="text-center py-10">
          <Users size={24} className="text-slate-700 mx-auto mb-2" />
          <p className="text-xs text-slate-500">No social data yet for {symbol}</p>
          <p className="text-[10px] text-slate-600 mt-1">Add to your watchlist to start tracking.</p>
        </div>
      )}
    </div>
  );
}

function ThreadCard({ thread }: { thread: LiveSharevilleThread }) {
  return (
    <div className="p-2.5 bg-slate-800/20 hover:bg-slate-800/40 rounded-lg border border-slate-800/40 transition-colors">
      <div className="flex items-center gap-2 mb-1.5">
        {thread.avatarUrl ? (
          <img src={thread.avatarUrl} alt="" className="w-5 h-5 rounded-full object-cover bg-slate-700 shrink-0" />
        ) : (
          <div className="w-5 h-5 rounded-full bg-slate-700 shrink-0 flex items-center justify-center text-[8px] text-slate-400 font-bold">
            {thread.username.charAt(0).toUpperCase()}
          </div>
        )}
        <span className="text-xs font-medium text-slate-300">{thread.username}</span>
        <span className="text-[10px] text-slate-600 ml-auto">
          {formatDistanceToNow(new Date(thread.publishedAt), { addSuffix: true })}
        </span>
      </div>
      <p className="text-xs text-slate-400 leading-relaxed line-clamp-2">{thread.message}</p>
      <div className="flex items-center gap-3 mt-1.5 text-[10px] text-slate-600">
        <span className="flex items-center gap-0.5"><Heart size={9} /> {thread.likes}</span>
        <span className="flex items-center gap-0.5"><MessageCircle size={9} /> {thread.replies}</span>
      </div>
    </div>
  );
}

function PulseMetric({ icon, label, value }: { icon: React.ReactNode; label: string; value: number }) {
  return (
    <div className="text-center">
      <div className="flex items-center justify-center gap-0.5 text-slate-500 mb-0.5">{icon}</div>
      <div className="text-sm font-semibold text-slate-200 tabular-nums">{value}</div>
      <div className="text-[9px] text-slate-600">{label}</div>
    </div>
  );
}

/* ── Shared components ────────────────────────────────────────────────────── */

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-4">
      <h3 className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider mb-2">{title}</h3>
      {children}
    </div>
  );
}

function CollapsibleSection({ title, icon, defaultOpen = true, children }: {
  title: string;
  icon?: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="mb-4">
      <button
        onClick={() => setOpen(v => !v)}
        className="flex items-center gap-1.5 w-full text-left group"
      >
        <ChevronRight
          size={12}
          className={clsx(
            'text-slate-600 transition-transform',
            open && 'rotate-90',
          )}
        />
        {icon && <span className="text-slate-600">{icon}</span>}
        <h3 className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider group-hover:text-slate-400 transition-colors">{title}</h3>
      </button>
      {open && <div className="mt-2">{children}</div>}
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between items-center py-0.5">
      <span className="text-[11px] text-slate-500">{label}</span>
      <span className="text-[11px] text-slate-200 font-mono">{value}</span>
    </div>
  );
}
