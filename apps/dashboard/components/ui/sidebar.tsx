'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { clsx } from 'clsx';
import {
  LayoutDashboard, Target, TrendingUp, ShieldAlert,
  Bell, Bot, BookOpen, Activity, CalendarDays, Settings,
  Eye, BarChart3, Newspaper,
} from 'lucide-react';

const NAV = [
  { href: '/',          label: 'Dashboard',    icon: LayoutDashboard },
  { href: '/portfolio', label: 'Portfolio',    icon: TrendingUp },
  { href: '/goals',     label: 'Goals',        icon: Target },
  { href: '/watchlist', label: 'Watchlist',    icon: Eye },
  { href: '/actions',   label: 'Actions',      icon: ShieldAlert },
  { href: '/alerts',    label: 'Alerts',       icon: Bell },
  { href: '/agents',    label: 'Agents',       icon: Bot },
  { href: '/debrief',   label: 'Debrief',      icon: BookOpen },
  { href: '/trace',     label: 'Trace',        icon: Activity },
  { href: '/instruments', label: 'Instruments', icon: BarChart3 },
  { href: '/calendar',  label: 'Calendar',     icon: CalendarDays },
  { href: '/news',      label: 'News',         icon: Newspaper },
  { href: '/settings',  label: 'Settings',     icon: Settings },
];

export function Sidebar() {
  const pathname = usePathname();
  return (
    <aside className="w-56 flex-shrink-0 bg-[#0f1929] border-r border-[#1e2d45] flex flex-col">
      {/* Logo */}
      <div className="px-5 py-5 border-b border-[#1e2d45]">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded bg-sky-500 flex items-center justify-center text-white font-bold text-sm">F</div>
          <span className="text-white font-semibold tracking-tight">FinAI</span>
        </div>
        <p className="text-xs text-slate-500 mt-1">Paper trading</p>
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-3 py-4 space-y-1">
        {NAV.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            className={clsx(
              'flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors',
              pathname === href
                ? 'bg-sky-500/10 text-sky-400 font-medium'
                : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
            )}
          >
            <Icon size={16} />
            {label}
          </Link>
        ))}
      </nav>

      {/* Bottom */}
      <div className="px-5 py-4 border-t border-[#1e2d45]">
        <p className="text-xs text-slate-600">v2.0.0 — © 2026</p>
      </div>
    </aside>
  );
}
