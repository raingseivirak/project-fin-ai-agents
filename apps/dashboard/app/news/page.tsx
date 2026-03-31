'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { gql } from '@/lib/graphql';
import {
  NEWS_ARTICLES_QUERY,
  NEWS_ARTICLE_QUERY,
  NEWS_REFRESH_STATUS_QUERY,
  REFRESH_NEWS_MUTATION,
} from '@/lib/queries';
import { useState, useMemo, useRef } from 'react';
import { clsx } from 'clsx';
import {
  formatDistanceToNow, format, isToday as dfIsToday,
  isYesterday as dfIsYesterday, startOfDay, eachDayOfInterval,
  subDays, isSameDay,
} from 'date-fns';
import {
  Newspaper, RefreshCw, Search, ExternalLink,
  Eye, Tag, X, ChevronLeft, ChevronRight, Clock,
  FileText, Megaphone, Loader2,
} from 'lucide-react';

// ── Types ────────────────────────────────────────────────────────────────────

interface NewsInstrument {
  countryCode?:   string;
  iconUrl?:       string;
  name?:          string;
  symbol?:        string;
  development?:   number;
}

interface NewsArticle {
  id:             string;
  externalId:     string;
  headline:       string;
  intro:          string | null;
  body?:          string | null;
  agencyId:       string | null;
  agencyName:     string | null;
  agencyLogoUrl:  string | null;
  newsType:       string | null;
  language:       string | null;
  tags:           string[];
  symbols:        string[];
  instrumentData: NewsInstrument[] | null;
  originalLink:   string | null;
  publishedAt:    string;
  views:          number;
  bodyFetchedAt?: string | null;
  createdAt:      string;
}

interface NewsRefreshStatus {
  running:      boolean;
  lastRefresh:  string | null;
  articleCount: number;
}

// ── Constants ────────────────────────────────────────────────────────────────

const NEWS_TYPE_CONFIG: Record<string, { label: string; icon: typeof Newspaper; color: string }> = {
  PRESS_RELEASE: { label: 'Press Release', icon: Megaphone,  color: 'text-violet-400' },
  NEWS:          { label: 'News',          icon: FileText,   color: 'text-sky-400' },
};

const PAGE_SIZE = 50;

function dateLabel(d: Date): string {
  if (dfIsToday(d)) return 'Today';
  if (dfIsYesterday(d)) return 'Yesterday';
  return format(d, 'EEEE, MMM d');
}

function groupByDate(articles: NewsArticle[]): Map<string, NewsArticle[]> {
  const groups = new Map<string, NewsArticle[]>();
  for (const a of articles) {
    const key = startOfDay(new Date(a.publishedAt)).toISOString();
    const arr = groups.get(key) ?? [];
    arr.push(a);
    groups.set(key, arr);
  }
  return groups;
}

// ── Main Page ────────────────────────────────────────────────────────────────

export default function NewsPage() {
  const queryClient = useQueryClient();

  const [search, setSearch]               = useState('');
  const [selectedType, setSelectedType]   = useState<string | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [selectedDate, setSelectedDate]   = useState<string | null>(null);
  const [selectedArticle, setSelectedArticle] = useState<NewsArticle | null>(null);
  const [page, setPage]                   = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const { data, isLoading } = useQuery<{ newsArticles: NewsArticle[] }>({
    queryKey: ['newsArticles', selectedType, selectedSymbol, search, page],
    queryFn:  () =>
      gql<{ newsArticles: NewsArticle[] }>(NEWS_ARTICLES_QUERY, {
        newsType: selectedType,
        symbols:  selectedSymbol ? [selectedSymbol] : undefined,
        search:   search || undefined,
        limit:    PAGE_SIZE,
        offset:   page * PAGE_SIZE,
      }),
    refetchInterval: 60_000,
  });

  const { data: statusData } = useQuery<{ newsRefreshStatus: NewsRefreshStatus }>({
    queryKey: ['newsRefreshStatus'],
    queryFn:  () => gql<{ newsRefreshStatus: NewsRefreshStatus }>(NEWS_REFRESH_STATUS_QUERY),
    refetchInterval: 30_000,
  });

  const refreshMutation = useMutation({
    mutationFn: () => gql(REFRESH_NEWS_MUTATION),
    onSuccess:  () => {
      queryClient.invalidateQueries({ queryKey: ['newsArticles'] });
      queryClient.invalidateQueries({ queryKey: ['newsRefreshStatus'] });
    },
  });

  const articles = data?.newsArticles ?? [];
  const status   = statusData?.newsRefreshStatus;

  const allSymbols = useMemo(() => {
    const set = new Set<string>();
    for (const a of articles) {
      for (const s of a.symbols) set.add(s);
    }
    return Array.from(set).sort();
  }, [articles]);

  const typeCount = useMemo(() => {
    const map: Record<string, number> = {};
    for (const a of articles) {
      const t = a.newsType ?? 'OTHER';
      map[t] = (map[t] ?? 0) + 1;
    }
    return map;
  }, [articles]);

  const dateGroups = useMemo(() => groupByDate(articles), [articles]);

  const dateStrip = useMemo(() => {
    const today = startOfDay(new Date());
    const days = eachDayOfInterval({ start: subDays(today, 6), end: today }).reverse();
    return days.map(day => {
      const key = day.toISOString();
      const count = dateGroups.get(key)?.length ?? 0;
      return { date: day, key, count };
    });
  }, [dateGroups]);

  return (
    <div className="flex flex-col h-full">
      {/* Top Bar */}
      <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <Newspaper size={20} className="text-sky-400" />
          <h1 className="text-lg font-semibold text-slate-100">News</h1>
          {status && (
            <span className="text-xs text-slate-500">
              {status.articleCount} articles
              {status.lastRefresh && (
                <> &middot; updated {formatDistanceToNow(new Date(status.lastRefresh), { addSuffix: true })}</>
              )}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              placeholder="Search headlines..."
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(0); }}
              className="bg-slate-800/50 border border-slate-700 rounded-lg text-xs text-slate-200 pl-8 pr-3 py-1.5 w-56 focus:outline-none focus:border-sky-500/50 placeholder:text-slate-600"
            />
            {search && (
              <button onClick={() => setSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300">
                <X size={12} />
              </button>
            )}
          </div>
          <button
            onClick={() => refreshMutation.mutate()}
            disabled={refreshMutation.isPending}
            className={clsx(
              'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border transition-colors',
              refreshMutation.isPending
                ? 'border-slate-700 text-slate-500 cursor-wait'
                : 'border-sky-500/30 text-sky-400 hover:bg-sky-500/10',
            )}
          >
            <RefreshCw size={12} className={refreshMutation.isPending ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>
      </div>

      {/* Filter pills */}
      <div className="px-6 py-3 border-b border-slate-800/50 flex items-center gap-2 flex-wrap shrink-0">
        <button
          onClick={() => { setSelectedType(null); setSelectedSymbol(null); setSelectedDate(null); setSearch(''); setPage(0); }}
          className={clsx(
            'text-xs px-3 py-1.5 rounded-full border transition-colors',
            !selectedType && !selectedSymbol && !selectedDate && !search
              ? 'bg-sky-500/10 text-sky-400 border-sky-500/30'
              : 'bg-transparent text-slate-400 border-slate-700 hover:text-slate-200',
          )}
        >
          All
        </button>
        {(selectedType || selectedSymbol || selectedDate || search) && (
          <button
            onClick={() => { setSelectedType(null); setSelectedSymbol(null); setSelectedDate(null); setSearch(''); setPage(0); }}
            className="text-[10px] px-2 py-1 rounded border border-red-500/30 text-red-400 hover:bg-red-500/10 transition-colors flex items-center gap-1"
          >
            <X size={10} /> Clear filters
          </button>
        )}
        {Object.entries(NEWS_TYPE_CONFIG).map(([type, cfg]) => (
          <button
            key={type}
            onClick={() => { setSelectedType(selectedType === type ? null : type); setPage(0); }}
            className={clsx(
              'text-xs px-3 py-1.5 rounded-full border transition-colors flex items-center gap-1.5',
              selectedType === type
                ? 'bg-sky-500/10 text-sky-400 border-sky-500/30'
                : 'bg-transparent text-slate-400 border-slate-700 hover:text-slate-200',
            )}
          >
            <cfg.icon size={12} />
            {cfg.label}
            {typeCount[type] != null && (
              <span className="text-[10px] bg-slate-700/50 px-1.5 py-0.5 rounded-full">{typeCount[type]}</span>
            )}
          </button>
        ))}

        {allSymbols.length > 0 && (
          <>
            <div className="w-px h-5 bg-slate-700 mx-1" />
            {allSymbols.slice(0, 12).map((sym) => (
              <button
                key={sym}
                onClick={() => { setSelectedSymbol(selectedSymbol === sym ? null : sym); setPage(0); }}
                className={clsx(
                  'text-[10px] font-mono px-2 py-1 rounded border transition-colors',
                  selectedSymbol === sym
                    ? 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                    : 'bg-transparent text-slate-500 border-slate-700 hover:text-slate-300',
                )}
              >
                {sym}
              </button>
            ))}
            {allSymbols.length > 12 && (
              <span className="text-[10px] text-slate-600">+{allSymbols.length - 12} more</span>
            )}
          </>
        )}
      </div>

      {/* Date strip */}
      <div className="px-6 py-2.5 border-b border-slate-800/50 flex items-center gap-1.5 overflow-x-auto shrink-0">
        <Clock size={12} className="text-slate-600 shrink-0 mr-1" />
        {dateStrip.map(({ date, key, count }) => {
          const isActive = selectedDate === key;
          const today = dfIsToday(date);
          return (
            <button
              key={key}
              onClick={() => { setSelectedDate(isActive ? null : key); setPage(0); }}
              className={clsx(
                'flex flex-col items-center px-3 py-1.5 rounded-lg border text-[10px] transition-colors shrink-0 min-w-[52px]',
                isActive
                  ? 'bg-sky-500/10 text-sky-400 border-sky-500/30'
                  : today
                    ? 'bg-slate-800/30 text-slate-300 border-slate-700'
                    : 'bg-transparent text-slate-500 border-slate-800 hover:border-slate-700 hover:text-slate-300',
              )}
            >
              <span className="font-medium">{today ? 'Today' : format(date, 'EEE')}</span>
              <span className={clsx('text-[9px]', isActive ? 'text-sky-400/70' : 'text-slate-600')}>
                {format(date, 'MMM d')}
              </span>
              {count > 0 && (
                <span className={clsx(
                  'mt-0.5 px-1.5 py-0.5 rounded-full text-[9px] font-medium',
                  isActive ? 'bg-sky-500/20 text-sky-400' : count > 5 ? 'bg-amber-500/10 text-amber-400' : 'bg-slate-700/50 text-slate-400',
                )}>
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Content: split pane */}
      <div className="flex-1 grid lg:grid-cols-5 divide-x divide-slate-800 overflow-hidden">
        {/* Left: Article list */}
        <div className="lg:col-span-3 overflow-y-auto" ref={listRef}>
          {isLoading ? (
            <div className="flex items-center justify-center py-20 text-slate-500 gap-2">
              <Loader2 size={16} className="animate-spin" />
              Loading news...
            </div>
          ) : articles.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-slate-600 gap-3">
              <Newspaper size={40} strokeWidth={1} />
              <p className="text-sm">No news articles found</p>
              {search && <p className="text-xs text-slate-700">Try a different search term</p>}
            </div>
          ) : (
            <>
              {(() => {
                const filteredGroups = selectedDate
                  ? new Map([[selectedDate, dateGroups.get(selectedDate) ?? []]])
                  : dateGroups;
                const sortedKeys = [...filteredGroups.keys()].sort((a, b) => b.localeCompare(a));

                return sortedKeys.map(key => {
                  const dayArticles = filteredGroups.get(key) ?? [];
                  if (dayArticles.length === 0) return null;
                  const dayDate = new Date(key);
                  return (
                    <div key={key}>
                      <div className="sticky top-0 z-10 bg-[#0b1220]/95 backdrop-blur-sm px-4 py-2 border-b border-slate-800/50 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className={clsx(
                            'text-xs font-semibold',
                            dfIsToday(dayDate) ? 'text-sky-400' : 'text-slate-400',
                          )}>
                            {dateLabel(dayDate)}
                          </span>
                          {!dfIsToday(dayDate) && !dfIsYesterday(dayDate) && (
                            <span className="text-[10px] text-slate-600">{format(dayDate, 'yyyy')}</span>
                          )}
                        </div>
                        <span className="text-[10px] text-slate-600 bg-slate-800/50 px-2 py-0.5 rounded-full">
                          {dayArticles.length} {dayArticles.length === 1 ? 'article' : 'articles'}
                        </span>
                      </div>
                      <div className="divide-y divide-slate-800/50">
                        {dayArticles.map((article) => (
                          <ArticleRow
                            key={article.id}
                            article={article}
                            isSelected={selectedArticle?.id === article.id}
                            onSelect={() => setSelectedArticle(article)}
                          />
                        ))}
                      </div>
                    </div>
                  );
                });
              })()}

              {/* Pagination */}
              <div className="flex items-center justify-between px-4 py-3 border-t border-slate-800">
                <button
                  disabled={page === 0}
                  onClick={() => setPage(p => p - 1)}
                  className={clsx(
                    'flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg border',
                    page === 0
                      ? 'border-slate-800 text-slate-700 cursor-not-allowed'
                      : 'border-slate-700 text-slate-400 hover:text-slate-200',
                  )}
                >
                  <ChevronLeft size={12} /> Previous
                </button>
                <span className="text-xs text-slate-500">
                  Page {page + 1}
                </span>
                <button
                  disabled={articles.length < PAGE_SIZE}
                  onClick={() => setPage(p => p + 1)}
                  className={clsx(
                    'flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg border',
                    articles.length < PAGE_SIZE
                      ? 'border-slate-800 text-slate-700 cursor-not-allowed'
                      : 'border-slate-700 text-slate-400 hover:text-slate-200',
                  )}
                >
                  Next <ChevronRight size={12} />
                </button>
              </div>
            </>
          )}
        </div>

        {/* Right: Detail panel */}
        <div className="lg:col-span-2 overflow-y-auto">
          <ArticleDetail
            article={selectedArticle}
            onClose={() => setSelectedArticle(null)}
          />
        </div>
      </div>
    </div>
  );
}

// ── Article Row ──────────────────────────────────────────────────────────────

function ArticleRow({
  article,
  isSelected,
  onSelect,
}: {
  article:    NewsArticle;
  isSelected: boolean;
  onSelect:   () => void;
}) {
  const cfg = NEWS_TYPE_CONFIG[article.newsType ?? ''];
  const timeAgo = formatDistanceToNow(new Date(article.publishedAt), { addSuffix: true });
  const instruments = (article.instrumentData ?? []) as NewsInstrument[];

  return (
    <button
      onClick={onSelect}
      className={clsx(
        'w-full text-left px-4 py-3 transition-all border-l-2',
        isSelected
          ? 'border-l-sky-400 bg-sky-500/5'
          : 'border-l-transparent hover:bg-slate-800/30',
      )}
    >
      <div className="flex items-start gap-3">
        {/* Agency logo */}
        {article.agencyLogoUrl ? (
          <img
            src={article.agencyLogoUrl}
            alt={article.agencyName ?? ''}
            className="w-6 h-6 rounded object-contain bg-white/10 shrink-0 mt-0.5"
          />
        ) : (
          <div className="w-6 h-6 rounded bg-slate-700/50 flex items-center justify-center shrink-0 mt-0.5">
            <Newspaper size={12} className="text-slate-500" />
          </div>
        )}

        <div className="flex-1 min-w-0">
          {/* Headline */}
          <p className="text-sm text-slate-200 leading-snug line-clamp-2">
            {article.headline}
          </p>

          {/* Intro snippet */}
          {article.intro && (
            <p className="text-xs text-slate-500 mt-1 line-clamp-1">{article.intro}</p>
          )}

          {/* Meta row: type badge + symbols + time */}
          <div className="flex items-center gap-2 mt-2 flex-wrap">
            {cfg && (
              <span className={clsx('text-[10px] font-medium px-1.5 py-0.5 rounded border border-slate-700', cfg.color)}>
                {cfg.label}
              </span>
            )}

            {instruments.slice(0, 3).map((inst, i) => (
              <span key={i} className="flex items-center gap-1 text-[10px] text-slate-400">
                {inst.iconUrl && (
                  <img src={inst.iconUrl} alt="" className="w-3.5 h-3.5 rounded object-contain bg-white/10" />
                )}
                <span className="font-mono">{inst.symbol}</span>
              </span>
            ))}
            {instruments.length > 3 && (
              <span className="text-[10px] text-slate-600">+{instruments.length - 3}</span>
            )}

            <span className="text-[10px] text-slate-600 ml-auto shrink-0">{timeAgo}</span>

            {article.views > 0 && (
              <span className="flex items-center gap-0.5 text-[10px] text-slate-600 shrink-0">
                <Eye size={10} /> {article.views}
              </span>
            )}
          </div>
        </div>
      </div>
    </button>
  );
}

// ── Article Detail ───────────────────────────────────────────────────────────

function ArticleDetail({
  article,
  onClose,
}: {
  article: NewsArticle | null;
  onClose: () => void;
}) {
  const { data: detailData, isLoading } = useQuery<{ newsArticle: NewsArticle | null }>({
    queryKey: ['newsArticle', article?.id],
    queryFn:  () => gql<{ newsArticle: NewsArticle | null }>(NEWS_ARTICLE_QUERY, { id: article!.id }),
    enabled:  !!article,
  });

  if (!article) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-slate-600 gap-3 py-20">
        <Newspaper size={40} strokeWidth={1} />
        <p className="text-sm">Select an article to read</p>
      </div>
    );
  }

  const detail = detailData?.newsArticle ?? article;
  const instruments = (detail.instrumentData ?? []) as NewsInstrument[];
  const publishDate = new Date(detail.publishedAt);

  return (
    <div className="h-full overflow-y-auto">
      {/* Header */}
      <div className="px-5 py-4 border-b border-slate-800 bg-slate-900/50">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            {detail.agencyLogoUrl ? (
              <img src={detail.agencyLogoUrl} alt="" className="w-8 h-8 rounded object-contain bg-white/10" />
            ) : (
              <div className="w-8 h-8 rounded bg-slate-700/50 flex items-center justify-center">
                <Newspaper size={14} className="text-slate-500" />
              </div>
            )}
            <div>
              <p className="text-xs text-slate-400">{detail.agencyName ?? 'Unknown source'}</p>
              <p className="text-[10px] text-slate-600">
                {detail.newsType === 'PRESS_RELEASE' ? 'Press Release' : detail.newsType ?? 'News'}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-500 hover:text-slate-300 p-1">
            <X size={16} />
          </button>
        </div>

        <h2 className="text-base font-semibold text-slate-100 mt-3 leading-snug">
          {detail.headline}
        </h2>

        {/* Date + views */}
        <div className="flex items-center gap-3 mt-2 text-xs text-slate-500">
          <span className="flex items-center gap-1">
            <Clock size={12} />
            {format(publishDate, 'MMM d, yyyy HH:mm')}
          </span>
          <span>{formatDistanceToNow(publishDate, { addSuffix: true })}</span>
          {detail.views > 0 && (
            <span className="flex items-center gap-1">
              <Eye size={12} /> {detail.views}
            </span>
          )}
        </div>
      </div>

      {/* Linked instruments */}
      {instruments.length > 0 && (
        <div className="px-5 py-3 border-b border-slate-800/50">
          <p className="text-[10px] text-slate-600 uppercase tracking-wide mb-2">Related Instruments</p>
          <div className="flex flex-wrap gap-2">
            {instruments.map((inst, i) => (
              <div key={i} className="flex items-center gap-1.5 bg-slate-800/50 border border-slate-700 rounded-lg px-2.5 py-1.5">
                {inst.iconUrl && (
                  <img src={inst.iconUrl} alt="" className="w-5 h-5 rounded object-contain bg-white/10" />
                )}
                <div>
                  <span className="text-xs font-mono font-semibold text-slate-200">{inst.symbol}</span>
                  {inst.name && <span className="text-[10px] text-slate-500 ml-1.5">{inst.name}</span>}
                </div>
                {inst.development != null && (
                  <span className={clsx(
                    'text-[10px] font-medium ml-1',
                    inst.development >= 0 ? 'text-green-400' : 'text-red-400',
                  )}>
                    {inst.development >= 0 ? '+' : ''}{inst.development.toFixed(2)}%
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Article body */}
      <div className="px-5 py-4">
        {isLoading ? (
          <div className="flex items-center gap-2 text-sm text-slate-500 py-8 justify-center">
            <Loader2 size={14} className="animate-spin" /> Loading article...
          </div>
        ) : detail.body ? (
          <div className="prose prose-invert prose-sm max-w-none
            prose-headings:text-slate-200 prose-p:text-slate-300 prose-p:leading-relaxed
            prose-strong:text-slate-200 prose-a:text-sky-400 prose-a:no-underline hover:prose-a:underline
            prose-table:border-slate-700 prose-th:border-slate-700 prose-td:border-slate-700
            prose-th:text-slate-300 prose-td:text-slate-400 prose-th:px-3 prose-td:px-3
            prose-th:py-1.5 prose-td:py-1.5 prose-table:text-xs">
            <ArticleMarkdown content={detail.body} />
          </div>
        ) : detail.intro ? (
          <p className="text-sm text-slate-400 leading-relaxed">{detail.intro}</p>
        ) : (
          <p className="text-sm text-slate-600 italic">No article body available</p>
        )}
      </div>

      {/* Tags */}
      {detail.tags.length > 0 && (
        <div className="px-5 py-3 border-t border-slate-800/50">
          <p className="text-[10px] text-slate-600 uppercase tracking-wide mb-2">Tags</p>
          <div className="flex flex-wrap gap-1.5">
            {detail.tags.map((tag) => (
              <span key={tag} className="flex items-center gap-1 text-[10px] text-slate-500 bg-slate-800/50 border border-slate-700 rounded px-2 py-0.5">
                <Tag size={8} /> {tag}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Original link */}
      {detail.originalLink && (
        <div className="px-5 py-3 border-t border-slate-800/50">
          <a
            href={detail.originalLink}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1.5 text-xs text-sky-400 hover:text-sky-300 transition-colors"
          >
            <ExternalLink size={12} />
            View original article
          </a>
        </div>
      )}
    </div>
  );
}

// ── Markdown renderer ────────────────────────────────────────────────────────

function ArticleMarkdown({ content }: { content: string }) {
  const html = useMemo(() => {
    let md = content;
    md = md.replace(/^### (.+)$/gm, '<h3>$1</h3>');
    md = md.replace(/^## (.+)$/gm, '<h2>$1</h2>');
    md = md.replace(/^# (.+)$/gm, '<h1>$1</h1>');
    md = md.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    md = md.replace(/\*(.+?)\*/g, '<em>$1</em>');
    md = md.replace(/\[(.+?)\]\((.+?)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

    // Simple table support
    const lines = md.split('\n');
    const result: string[] = [];
    let inTable = false;
    let headerDone = false;

    for (const line of lines) {
      if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
        const cells = line.split('|').slice(1, -1).map(c => c.trim());
        if (cells.every(c => /^[-:]+$/.test(c))) {
          headerDone = true;
          continue;
        }
        if (!inTable) {
          result.push('<table>');
          inTable = true;
        }
        const tag = !headerDone ? 'th' : 'td';
        result.push('<tr>' + cells.map(c => `<${tag}>${c}</${tag}>`).join('') + '</tr>');
        if (!headerDone) headerDone = false;
      } else {
        if (inTable) {
          result.push('</table>');
          inTable = false;
          headerDone = false;
        }
        if (line.trim() === '') {
          result.push('<br/>');
        } else {
          result.push(`<p>${line}</p>`);
        }
      }
    }
    if (inTable) result.push('</table>');

    return result.join('\n');
  }, [content]);

  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}
