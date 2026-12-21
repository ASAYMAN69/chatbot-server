import { useState } from 'react';
import {
  Activity,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  ScrollText,
  Users,
  X,
} from 'lucide-react';
import type { AdminUser } from '@chatbot/shared';
import { cn } from '../utils/format';

export type NavTab = 'overview' | 'keys' | 'logs' | 'conversations' | 'users';

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'overview',
    label: 'Overview',
    description: 'Traffic, token usage, latency & top keys',
    icon: LayoutDashboard,
  },
  {
    id: 'keys',
    label: 'API Keys',
    description: 'Issue keys, limits, model access & snippets',
    icon: KeyRound,
  },
  {
    id: 'logs',
    label: 'API Logs',
    description: 'Inspect gateway calls, payloads & errors',
    icon: ScrollText,
  },
  {
    id: 'conversations',
    label: 'Conversations',
    description: 'Multi-turn customer chat transcripts',
    icon: MessageSquare,
  },
  {
    id: 'users',
    label: 'End Users',
    description: 'Customer directory & usage rollups',
    icon: Users,
  },
];

interface AppShellProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  admin: AdminUser;
  onLogout: () => void;
  children: React.ReactNode;
}

export function AppShell({
  activeTab,
  onSelectTab,
  admin,
  onLogout,
  children,
}: AppShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const current = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];
  const host = typeof window !== 'undefined' ? window.location.host : 'localhost';

  function handleNav(tab: NavTab) {
    onSelectTab(tab);
    setMobileOpen(false);
  }

  const sidebarContent = (
    <div className="flex h-full flex-col">
      <div className="flex h-14 items-center gap-2.5 border-b border-zinc-800/90 px-4">
        <div className="flex h-7 w-7 items-center justify-center rounded-md border border-zinc-700 bg-zinc-900">
          <Activity className="h-3.5 w-3.5 text-emerald-400" />
        </div>
        <div className="min-w-0 leading-tight">
          <div className="truncate text-[13px] font-semibold tracking-tight text-zinc-100">
            Gateway CRM
          </div>
          <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
            Admin Console
          </div>
        </div>
      </div>

      <nav className="flex-1 space-y-0.5 px-2.5 py-3" aria-label="Primary navigation">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = item.id === activeTab;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNav(item.id)}
              className={cn(
                'flex w-full items-center gap-2.5 rounded-md border px-2.5 py-2 text-left text-xs font-medium transition-colors',
                active
                  ? 'border-zinc-800 bg-zinc-900 text-zinc-100'
                  : 'border-transparent text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200'
              )}
            >
              <Icon
                className={cn('h-4 w-4 shrink-0', active ? 'text-emerald-400' : 'text-zinc-500')}
              />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="border-t border-zinc-800/90 px-4 py-3">
        <div className="flex items-center gap-2 text-[11px] text-zinc-400">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
          <span className="truncate">Single-origin gateway</span>
        </div>
        <div className="font-mono mt-1 truncate text-[10px] text-zinc-500">{host}</div>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen overflow-hidden bg-zinc-950 text-zinc-100">
      {/* Desktop sidebar */}
      <aside className="hidden w-56 shrink-0 border-r border-zinc-800/90 bg-[#0b0b0e] md:flex md:flex-col">
        {sidebarContent}
      </aside>

      {/* Mobile slide-over sidebar */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div
            className="animate-fade-in fixed inset-0 bg-black/70 backdrop-blur-[2px]"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 flex w-60 flex-col border-r border-zinc-800 bg-[#0b0b0e] shadow-2xl">
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="Close navigation menu"
              className="absolute top-3.5 right-3 rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-zinc-800/90 bg-[#0b0b0e]/90 px-4 backdrop-blur-sm sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 md:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold tracking-tight text-zinc-100">
                {current.label}
              </h1>
              <p className="hidden truncate text-[11px] text-zinc-500 sm:block">
                {current.description}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <span className="font-mono hidden items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/70 px-2.5 py-1 text-[11px] text-zinc-400 lg:inline-flex">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400/90" />
              {host}
            </span>
            <span className="inline-flex items-center rounded-md border border-zinc-800 bg-zinc-900/70 px-2.5 py-1 text-[11px] font-medium text-zinc-200">
              {admin.username}
            </span>
            <button
              type="button"
              onClick={onLogout}
              title="Sign out"
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-400 transition-colors hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Logout</span>
            </button>
          </div>
        </header>

        <main className="min-h-0 flex-1 overflow-y-auto">{children}</main>
      </div>
    </div>
  );
}
