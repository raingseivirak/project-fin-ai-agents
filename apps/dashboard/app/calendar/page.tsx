'use client';

import { useQuery } from '@tanstack/react-query';
import { gql } from '@/lib/graphql';
import { CALENDAR_EVENTS_QUERY } from '@/lib/queries';
import { useState, useMemo, useRef, useEffect } from 'react';
import { clsx } from 'clsx';
import {
  eachDayOfInterval, format, isToday as dfIsToday, isSameDay,
  differenceInCalendarDays, addDays, isWeekend,
} from 'date-fns';
import {
  Calendar, ChevronLeft, ChevronRight, BarChart3,
  TrendingUp, Landmark, X, Clock,
} from 'lucide-react';

// ── Types ────────────────────────────────────────────────────────────────────

interface EventDetails {
  timing?: string;
  estimatedEPS?: number;
  fiscalQuarter?: string;
  reportType?: string;
  companyName?: string;
  iconUrl?: string;
  amount?: number;
  currency?: string;
  excludingDate?: string;
  country?: string;
  importance?: string;
  category?: string;
}

interface CalendarEvent {
  id: string;
  symbol: string | null;
  eventType: 'EARNINGS' | 'DIVIDEND' | 'MACRO' | 'CORPORATE';
  title: string;
  date: string;
  details: EventDetails | null;
}

type EventType = CalendarEvent['eventType'];

// ── Constants ────────────────────────────────────────────────────────────────

const EVENT_COLORS: Record<EventType, { bg: string; text: string; border: string; dot: string; activeBg: string }> = {
  EARNINGS:  { bg: 'bg-yellow-500/10', text: 'text-yellow-400', border: 'border-yellow-500/30', dot: 'bg-yellow-400', activeBg: 'bg-yellow-500/20' },
  DIVIDEND:  { bg: 'bg-green-500/10',  text: 'text-green-400',  border: 'border-green-500/30',  dot: 'bg-green-400',  activeBg: 'bg-green-500/20' },
  MACRO:     { bg: 'bg-blue-500/10',   text: 'text-blue-400',   border: 'border-blue-500/30',   dot: 'bg-blue-400',   activeBg: 'bg-blue-500/20' },
  CORPORATE: { bg: 'bg-purple-500/10', text: 'text-purple-400', border: 'border-purple-500/30', dot: 'bg-purple-400', activeBg: 'bg-purple-500/20' },
};

const EVENT_ICONS: Record<EventType, typeof BarChart3> = {
  EARNINGS: BarChart3,
  DIVIDEND: TrendingUp,
  MACRO: Landmark,
  CORPORATE: Calendar,
};

const IMPORTANCE_STYLES: Record<string, string> = {
  HIGH:   'bg-red-500/20 text-red-400 border-red-500/30',
  MEDIUM: 'bg-orange-500/20 text-orange-400 border-orange-500/30',
  LOW:    'bg-slate-500/20 text-slate-400 border-slate-500/30',
};

const DAYS_OPTIONS = [
  { value: 7,  label: '7d' },
  { value: 14, label: '14d' },
  { value: 30, label: '30d' },
  { value: 60, label: '60d' },
  { value: 90, label: '90d' },
];

const ALL_EVENT_TYPES: EventType[] = ['EARNINGS', 'DIVIDEND', 'MACRO', 'CORPORATE'];

// ── Helpers ──────────────────────────────────────────────────────────────────

function toDateKey(d: Date): string {
  return format(d, 'yyyy-MM-dd');
}

function countdownLabel(dateStr: string): string {
  const days = differenceInCalendarDays(new Date(dateStr), new Date());
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days < 0) return `${Math.abs(days)}d ago`;
  return `in ${days}d`;
}

function groupByDate(events: CalendarEvent[]): Map<string, CalendarEvent[]> {
  const map = new Map<string, CalendarEvent[]>();
  for (const event of events) {
    const key = new Date(event.date).toISOString().slice(0, 10);
    const arr = map.get(key) ?? [];
    arr.push(event);
    map.set(key, arr);
  }
  return map;
}

// ── WeekStrip ────────────────────────────────────────────────────────────────

function WeekStrip({
  days,
  eventsByDate,
  selectedDate,
  onSelectDate,
}: {
  days: Date[];
  eventsByDate: Map<string, CalendarEvent[]>;
  selectedDate: string | null;
  onSelectDate: (dateKey: string | null) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!scrollRef.current) return;
    const todayEl = scrollRef.current.querySelector('[data-today="true"]');
    if (todayEl) {
      todayEl.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'instant' });
    }
  }, [days.length]);

  const scroll = (dir: 'left' | 'right') => {
    scrollRef.current?.scrollBy({ left: dir === 'left' ? -300 : 300, behavior: 'smooth' });
  };

  return (
    <div className="relative group">
      <button
        onClick={() => scroll('left')}
        className="absolute left-0 top-0 bottom-0 z-10 w-8 flex items-center justify-center bg-gradient-to-r from-[#0b1221] to-transparent opacity-0 group-hover:opacity-100 transition-opacity"
      >
        <ChevronLeft size={16} className="text-slate-400" />
      </button>
      <button
        onClick={() => scroll('right')}
        className="absolute right-0 top-0 bottom-0 z-10 w-8 flex items-center justify-center bg-gradient-to-l from-[#0b1221] to-transparent opacity-0 group-hover:opacity-100 transition-opacity"
      >
        <ChevronRight size={16} className="text-slate-400" />
      </button>

      <div
        ref={scrollRef}
        className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-hide"
        style={{ scrollbarWidth: 'none' }}
      >
        {days.map((day) => {
          const key = toDateKey(day);
          const events = eventsByDate.get(key) ?? [];
          const today = dfIsToday(day);
          const weekend = isWeekend(day);
          const isSelected = selectedDate === key;
          const hasEvents = events.length > 0;

          const typeSet = new Set(events.map(e => e.eventType));

          return (
            <button
              key={key}
              data-today={today ? 'true' : undefined}
              onClick={() => onSelectDate(isSelected ? null : key)}
              className={clsx(
                'flex-shrink-0 w-14 rounded-lg px-1 py-2 flex flex-col items-center gap-1 transition-all border',
                today && !isSelected && 'border-sky-500/50 bg-sky-500/5',
                isSelected && 'border-sky-400 bg-sky-500/15',
                !today && !isSelected && 'border-transparent hover:border-slate-700 hover:bg-slate-800/30',
                weekend && !today && !isSelected && 'opacity-60',
              )}
            >
              <span className={clsx(
                'text-[10px] uppercase tracking-wider',
                today ? 'text-sky-400 font-semibold' : 'text-slate-500',
              )}>
                {format(day, 'EEE')}
              </span>
              <span className={clsx(
                'text-sm font-medium',
                today ? 'text-sky-300' : 'text-slate-300',
              )}>
                {format(day, 'd')}
              </span>
              <span className="text-[9px] text-slate-600">
                {format(day, 'MMM')}
              </span>

              {hasEvents ? (
                <div className="flex gap-0.5 mt-0.5">
                  {ALL_EVENT_TYPES.filter(t => typeSet.has(t)).map(t => (
                    <span key={t} className={clsx('w-1.5 h-1.5 rounded-full', EVENT_COLORS[t].dot)} />
                  ))}
                </div>
              ) : (
                <div className="h-2" />
              )}

              {hasEvents && (
                <span className={clsx(
                  'text-[9px] font-medium',
                  events.length >= 5 ? 'text-amber-400' : 'text-slate-500',
                )}>
                  {events.length}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ── FilterPills ──────────────────────────────────────────────────────────────

function FilterPills({
  activeFilter,
  countByType,
  total,
  onFilter,
}: {
  activeFilter: EventType | null;
  countByType: Record<string, number>;
  total: number;
  onFilter: (type: EventType | null) => void;
}) {
  return (
    <div className="flex gap-2 flex-wrap">
      <button
        onClick={() => onFilter(null)}
        className={clsx(
          'text-xs px-3 py-1.5 rounded-full border transition-colors flex items-center gap-1.5',
          activeFilter === null
            ? 'bg-slate-100/10 text-slate-100 border-slate-400/40'
            : 'bg-transparent text-slate-400 border-slate-700 hover:border-slate-500',
        )}
      >
        All
        <span className="bg-slate-500/30 text-slate-300 text-[10px] px-1.5 py-0.5 rounded-full min-w-[20px] text-center">
          {total}
        </span>
      </button>
      {ALL_EVENT_TYPES.map((type) => {
        const c = EVENT_COLORS[type];
        const count = countByType[type] ?? 0;
        const active = activeFilter === type;
        const Icon = EVENT_ICONS[type];
        return (
          <button
            key={type}
            onClick={() => onFilter(active ? null : type)}
            className={clsx(
              'text-xs px-3 py-1.5 rounded-full border transition-colors flex items-center gap-1.5',
              active
                ? `${c.activeBg} ${c.text} ${c.border}`
                : `bg-transparent text-slate-400 border-slate-700 hover:${c.border} hover:${c.text}`,
            )}
          >
            <Icon size={12} />
            {type.charAt(0) + type.slice(1).toLowerCase()}
            <span className={clsx(
              'text-[10px] px-1.5 py-0.5 rounded-full min-w-[20px] text-center',
              active ? `${c.bg} ${c.text}` : 'bg-slate-700/50 text-slate-400',
            )}>
              {count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ── EventRow ─────────────────────────────────────────────────────────────────

function EventRow({
  event,
  isSelected,
  onSelect,
}: {
  event: CalendarEvent;
  isSelected: boolean;
  onSelect: () => void;
}) {
  const c = EVENT_COLORS[event.eventType];
  const Icon = EVENT_ICONS[event.eventType];
  const countdown = countdownLabel(event.date);

  return (
    <button
      onClick={onSelect}
      className={clsx(
        'w-full text-left px-3 py-2.5 flex items-center gap-3 transition-all border-l-2',
        isSelected
          ? `border-l-sky-400 ${c.bg}`
          : 'border-l-transparent hover:bg-slate-800/30',
      )}
    >
      {event.details?.iconUrl ? (
        <img
          src={event.details.iconUrl}
          alt={event.symbol ?? ''}
          className="w-7 h-7 rounded-md object-contain shrink-0 bg-white/10"
        />
      ) : (
        <div className={clsx('w-7 h-7 rounded-md flex items-center justify-center shrink-0', c.bg)}>
          <Icon size={14} className={c.text} />
        </div>
      )}

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          {event.symbol && (
            <span className="text-xs font-mono font-semibold text-slate-100">
              {event.symbol}
            </span>
          )}
          <span className="text-xs text-slate-400 truncate">{event.title}</span>
        </div>
        <div className="flex items-center gap-2 mt-0.5">
          <span className={clsx('text-[10px] font-medium px-1.5 py-0.5 rounded border', c.bg, c.text, c.border)}>
            {event.eventType}
          </span>
          {event.details?.importance && (
            <span className={clsx('text-[10px] px-1.5 py-0.5 rounded border', IMPORTANCE_STYLES[event.details.importance] ?? '')}>
              {event.details.importance}
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-col items-end shrink-0">
        <span className={clsx(
          'text-[10px] font-medium',
          countdown === 'Today' ? 'text-sky-400' : countdown === 'Tomorrow' ? 'text-amber-400' : 'text-slate-500',
        )}>
          {countdown}
        </span>
        <span className="text-[10px] text-slate-600 mt-0.5">
          {format(new Date(event.date), 'HH:mm') !== '00:00' ? format(new Date(event.date), 'HH:mm') : ''}
        </span>
      </div>
    </button>
  );
}

// ── DetailPanel ──────────────────────────────────────────────────────────────

function DetailPanel({ event, onClose }: { event: CalendarEvent | null; onClose: () => void }) {
  if (!event) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-slate-600 gap-3 py-20">
        <Calendar size={40} strokeWidth={1} />
        <p className="text-sm">Select an event to view details</p>
      </div>
    );
  }

  const c = EVENT_COLORS[event.eventType];
  const Icon = EVENT_ICONS[event.eventType];
  const d = event.details;
  const eventDate = new Date(event.date);

  return (
    <div className="h-full overflow-y-auto">
      {/* Header */}
      <div className={clsx('px-5 py-4 border-b border-slate-800', c.bg)}>
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-3">
            {event.details?.iconUrl ? (
              <img
                src={event.details.iconUrl}
                alt={event.symbol ?? ''}
                className="w-10 h-10 rounded-lg object-contain bg-white/10"
              />
            ) : (
              <div className={clsx('w-10 h-10 rounded-lg flex items-center justify-center', c.activeBg)}>
                <Icon size={18} className={c.text} />
              </div>
            )}
            <div>
              {event.symbol && (
                <p className="text-sm font-mono font-bold text-slate-100">{event.symbol}</p>
              )}
              <p className={clsx('text-[10px] font-medium', c.text)}>{event.eventType}</p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-500 hover:text-slate-300 p-1">
            <X size={16} />
          </button>
        </div>
        <p className="text-sm text-slate-300 mt-2">{event.title}</p>
      </div>

      {/* Date info */}
      <div className="px-5 py-3 border-b border-slate-800/50">
        <div className="flex items-center gap-2 text-sm">
          <Clock size={14} className="text-slate-500" />
          <span className="text-slate-300">{format(eventDate, 'EEEE, MMMM d, yyyy')}</span>
        </div>
        <p className={clsx(
          'text-xs mt-1 ml-[22px]',
          countdownLabel(event.date) === 'Today' ? 'text-sky-400' : 'text-slate-500',
        )}>
          {countdownLabel(event.date)}
        </p>
      </div>

      {/* Event-specific details */}
      <div className="px-5 py-4 space-y-4">
        {event.eventType === 'EARNINGS' && (
          <DetailSection title="Earnings Details">
            {d?.companyName && <DetailRow label="Company" value={d.companyName} />}
            {d?.reportType && <DetailRow label="Report" value={d.reportType} />}
            {d?.fiscalQuarter && <DetailRow label="Quarter" value={d.fiscalQuarter} />}
            {d?.timing && (
              <DetailRow
                label="Timing"
                value={
                  d.timing === 'BMO' ? 'Before Market Open' :
                  d.timing === 'AMC' ? 'After Market Close' : d.timing
                }
              />
            )}
            {d?.estimatedEPS != null && <DetailRow label="Est. EPS" value={d.estimatedEPS.toFixed(2)} />}
          </DetailSection>
        )}

        {event.eventType === 'DIVIDEND' && (
          <DetailSection title="Dividend Details">
            {d?.companyName && <DetailRow label="Company" value={d.companyName} />}
            {d?.amount != null && (
              <DetailRow
                label="Amount"
                value={`${d.amount.toFixed(2)} ${d.currency ?? ''}`}
                highlight
              />
            )}
            {d?.excludingDate && (
              <DetailRow
                label="Ex-Dividend Date"
                value={format(new Date(d.excludingDate), 'MMM d, yyyy')}
              />
            )}
          </DetailSection>
        )}

        {event.eventType === 'MACRO' && (
          <DetailSection title="Event Details">
            {d?.country && <DetailRow label="Country" value={d.country} />}
            {d?.category && <DetailRow label="Category" value={d.category.replace(/_/g, ' ')} />}
            {d?.importance && (
              <div className="flex justify-between items-center py-1.5">
                <span className="text-xs text-slate-500">Importance</span>
                <span className={clsx(
                  'text-xs px-2 py-0.5 rounded-full border',
                  IMPORTANCE_STYLES[d.importance] ?? '',
                )}>
                  {d.importance}
                </span>
              </div>
            )}
          </DetailSection>
        )}
      </div>
    </div>
  );
}

function DetailSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h4 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">{title}</h4>
      <div className="bg-slate-900/50 border border-slate-800 rounded-lg px-4 py-1 divide-y divide-slate-800/50">
        {children}
      </div>
    </div>
  );
}

function DetailRow({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="flex justify-between items-center py-2">
      <span className="text-xs text-slate-500">{label}</span>
      <span className={clsx('text-xs font-mono', highlight ? 'text-green-400 font-semibold' : 'text-slate-200')}>
        {value}
      </span>
    </div>
  );
}

// ── Main Page ────────────────────────────────────────────────────────────────

export default function CalendarPage() {
  const [withinDays, setWithinDays] = useState(30);
  const [filterType, setFilterType] = useState<EventType | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['calendar-events', withinDays],
    queryFn: () =>
      gql<{ calendarEvents: CalendarEvent[] }>(CALENDAR_EVENTS_QUERY, { withinDays }),
    refetchInterval: 60_000,
  });

  const allEvents = data?.calendarEvents ?? [];

  const countByType = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const e of allEvents) {
      counts[e.eventType] = (counts[e.eventType] ?? 0) + 1;
    }
    return counts;
  }, [allEvents]);

  const filteredEvents = useMemo(() => {
    let list = allEvents;
    if (filterType) list = list.filter(e => e.eventType === filterType);
    if (selectedDate) list = list.filter(e => new Date(e.date).toISOString().slice(0, 10) === selectedDate);
    return list;
  }, [allEvents, filterType, selectedDate]);

  const eventsByDate = useMemo(() => groupByDate(allEvents), [allEvents]);
  const filteredByDate = useMemo(() => groupByDate(filteredEvents), [filteredEvents]);
  const sortedDates = useMemo(() => Array.from(filteredByDate.keys()).sort(), [filteredByDate]);

  const days = useMemo(() => {
    const now = new Date();
    return eachDayOfInterval({ start: now, end: addDays(now, withinDays) });
  }, [withinDays]);

  const handleSelectDate = (key: string | null) => {
    setSelectedDate(key);
    setSelectedEvent(null);
  };

  return (
    <div className="space-y-4">
      {/* Header + Days Ahead toggle */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-bold text-slate-100">Calendar</h1>
          <span className="text-xs text-slate-500 bg-slate-800/50 px-2 py-1 rounded">
            {allEvents.length} events
          </span>
        </div>
        <div className="flex bg-slate-900/50 border border-slate-800 rounded-lg p-0.5">
          {DAYS_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              onClick={() => { setWithinDays(opt.value); setSelectedDate(null); setSelectedEvent(null); }}
              className={clsx(
                'text-xs px-3 py-1.5 rounded-md transition-colors',
                withinDays === opt.value
                  ? 'bg-slate-700 text-slate-100'
                  : 'text-slate-500 hover:text-slate-300',
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Week Strip */}
      <div className="bg-slate-900/50 border border-slate-800 rounded-lg p-3">
        <WeekStrip
          days={days}
          eventsByDate={eventsByDate}
          selectedDate={selectedDate}
          onSelectDate={handleSelectDate}
        />
      </div>

      {/* Filter pills */}
      <FilterPills
        activeFilter={filterType}
        countByType={countByType}
        total={allEvents.length}
        onFilter={setFilterType}
      />

      {/* Active filters indicator */}
      {(selectedDate || filterType) && (
        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-500">Filtered:</span>
          {selectedDate && (
            <button
              onClick={() => handleSelectDate(null)}
              className="text-xs px-2 py-1 rounded bg-sky-500/10 text-sky-400 border border-sky-500/30 flex items-center gap-1 hover:bg-sky-500/20"
            >
              {format(new Date(selectedDate + 'T00:00:00'), 'MMM d')}
              <X size={10} />
            </button>
          )}
          {filterType && (
            <button
              onClick={() => setFilterType(null)}
              className={clsx(
                'text-xs px-2 py-1 rounded flex items-center gap-1',
                EVENT_COLORS[filterType].bg, EVENT_COLORS[filterType].text, EVENT_COLORS[filterType].border,
                'border hover:opacity-80',
              )}
            >
              {filterType}
              <X size={10} />
            </button>
          )}
          <button
            onClick={() => { setSelectedDate(null); setFilterType(null); }}
            className="text-xs text-slate-500 hover:text-slate-300 ml-1"
          >
            Clear all
          </button>
        </div>
      )}

      {/* Split pane: Event List + Detail Panel */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4" style={{ minHeight: '500px' }}>
        {/* Left: Event List (3/5) */}
        <div className="lg:col-span-3 bg-slate-900/50 border border-slate-800 rounded-lg overflow-hidden">
          {isLoading ? (
            <div className="flex items-center justify-center py-20 text-slate-400">
              <div className="animate-pulse text-sm">Loading calendar events...</div>
            </div>
          ) : sortedDates.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-slate-500 gap-2">
              <Calendar size={32} strokeWidth={1} />
              <p className="text-sm">
                {allEvents.length === 0
                  ? 'No upcoming events found'
                  : 'No events match your filters'}
              </p>
            </div>
          ) : (
            <div className="overflow-y-auto" style={{ maxHeight: '600px' }}>
              {sortedDates.map((dateKey) => {
                const events = filteredByDate.get(dateKey) ?? [];
                const date = new Date(dateKey + 'T00:00:00');
                const today = dfIsToday(date);
                const daysUntil = differenceInCalendarDays(date, new Date());
                const isTomorrow = daysUntil === 1;

                return (
                  <div key={dateKey}>
                    {/* Sticky date header */}
                    <div className={clsx(
                      'sticky top-0 z-10 px-4 py-2 flex items-center gap-2 border-b border-slate-800/50 backdrop-blur-sm',
                      today ? 'bg-sky-950/80' : 'bg-[#0f1929]/90',
                    )}>
                      <span className={clsx(
                        'text-xs font-semibold',
                        today ? 'text-sky-400' : 'text-slate-400',
                      )}>
                        {format(date, 'EEE, MMM d')}
                      </span>
                      {today && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-400 border border-sky-500/30">
                          Today
                        </span>
                      )}
                      {isTomorrow && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 border border-amber-500/30">
                          Tomorrow
                        </span>
                      )}
                      <span className="text-[10px] text-slate-600 ml-auto">
                        {events.length} event{events.length !== 1 ? 's' : ''}
                      </span>
                    </div>

                    {/* Event rows */}
                    <div className="divide-y divide-slate-800/30">
                      {events.map((event) => (
                        <EventRow
                          key={event.id}
                          event={event}
                          isSelected={selectedEvent?.id === event.id}
                          onSelect={() => setSelectedEvent(
                            selectedEvent?.id === event.id ? null : event,
                          )}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Detail Panel (2/5) */}
        <div className="lg:col-span-2 bg-slate-900/50 border border-slate-800 rounded-lg overflow-hidden">
          <DetailPanel
            event={selectedEvent}
            onClose={() => setSelectedEvent(null)}
          />
        </div>
      </div>
    </div>
  );
}
