import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  MessageSquare,
  RefreshCw,
  Search,
  Users,
  X,
} from 'lucide-react';
import type {
  ApiKeySummary,
  EndUserDetail,
  EndUserSummary,
  PaginatedResponse,
} from '@chatbot/shared';
import { api, ApiError } from '../api/client';
import {
  cn,
  formatCompact,
  formatDateTime,
  formatNumber,
  formatRelativeTime,
  formatUsd,
} from '../utils/format';
import { JsonBlock } from '../components/JsonBlock';

interface EndUsersPageProps {
  onViewConversations: (user: { id: string; label: string; apiKeyId: string }) => void;
}

export function EndUsersPage({ onViewConversations }: EndUsersPageProps) {
  const [keys, setKeys] = useState<ApiKeySummary[]>([]);
  const [apiKeyId, setApiKeyId] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 25;

  const [data, setData] = useState<PaginatedResponse<EndUserSummary> | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [detailUserId, setDetailUserId] = useState<string | null>(null);
  const [detail, setDetail] = useState<EndUserDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  useEffect(() => {
    api
      .listKeys()
      .then((res) => setKeys(res.items))
      .catch(() => {
        // Non-fatal
      });
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 280);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const loadUsers = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await api.listUsers({
          page,
          pageSize,
          apiKeyId: apiKeyId || undefined,
          search: search || undefined,
        });
        setData(res);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Failed to load end users');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [page, apiKeyId, search]
  );

  useEffect(() => {
    void loadUsers(false);
  }, [loadUsers]);

  useEffect(() => {
    if (!detailUserId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    api
      .getUser(detailUserId)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch(() => {
        if (!cancelled) setDetail(null);
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [detailUserId]);

  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="mx-auto max-w-[1440px] space-y-4 p-4 sm:p-6">
      <div className="console-panel flex flex-wrap items-center justify-between gap-3 rounded-xl p-3">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search user ID, name, or email…"
              className="w-full rounded-md border border-zinc-800 bg-zinc-950 py-1.5 pr-3 pl-8 text-xs text-zinc-100 placeholder-zinc-500 focus:border-zinc-600 focus:outline-none"
            />
          </div>
          <select
            aria-label="Filter users by API key"
            value={apiKeyId}
            onChange={(e) => {
              setApiKeyId(e.target.value);
              setPage(1);
            }}
            className="rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-zinc-600 focus:outline-none"
          >
            <option value="">All API keys</option>
            {keys.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <span className="font-mono-num text-[11px] text-zinc-500">
            {formatNumber(total)} {total === 1 ? 'user' : 'users'}
          </span>
          <button
            type="button"
            onClick={() => void loadUsers(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50"
          >
            <RefreshCw className={cn('h-3 w-3', refreshing && 'animate-spin')} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      <div className="console-panel overflow-hidden rounded-xl">
        {loading && !data ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-12 animate-pulse rounded-md bg-zinc-900" />
            ))}
          </div>
        ) : !data || data.items.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <Users className="mb-2.5 h-7 w-7 text-zinc-700" />
            <p className="text-sm font-medium text-zinc-300">No users yet</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800/80 bg-zinc-950/60 text-[10px] uppercase tracking-wider text-zinc-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">User ID</th>
                  <th className="px-3 py-2.5 font-medium">Name / Email</th>
                  <th className="px-3 py-2.5 font-medium">API Key</th>
                  <th className="px-3 py-2.5 text-right font-medium">Threads</th>
                  <th className="px-3 py-2.5 text-right font-medium">Requests</th>
                  <th className="px-3 py-2.5 text-right font-medium">Tokens</th>
                  <th className="px-3 py-2.5 text-right font-medium">Spend</th>
                  <th className="px-3 py-2.5 text-right font-medium">First / Last Seen</th>
                  <th className="px-4 py-2.5 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {data.items.map((user) => (
                  <tr
                    key={user.id}
                    onClick={() => setDetailUserId(user.id)}
                    className="cursor-pointer transition-colors hover:bg-zinc-900/50"
                  >
                    <td className="px-4 py-3 align-top">
                      <code className="font-mono rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 text-[11px] text-zinc-200">
                        {user.externalUserId}
                      </code>
                    </td>
                    <td className="px-3 py-3 align-top">
                      <div className="font-medium text-zinc-200">
                        {user.displayName || <span className="text-zinc-500">—</span>}
                      </div>
                      {user.email && (
                        <div className="mt-0.5 text-[11px] text-zinc-500">{user.email}</div>
                      )}
                    </td>
                    <td className="px-3 py-3 align-top">
                      <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[11px] text-zinc-300">
                        {user.apiKeyName}
                      </span>
                    </td>
                    <td className="font-mono-num px-3 py-3 text-right align-top text-zinc-200">
                      {formatNumber(user.conversationCount)}
                    </td>
                    <td className="font-mono-num px-3 py-3 text-right align-top text-zinc-300">
                      {formatNumber(user.requestCount)}
                    </td>
                    <td className="font-mono-num px-3 py-3 text-right align-top text-zinc-300">
                      {formatCompact(user.totalTokens)}
                    </td>
                    <td className="font-mono-num px-3 py-3 text-right align-top whitespace-nowrap text-zinc-200">
                      {formatUsd(user.totalCostUsd)}
                    </td>
                    <td className="font-mono-num px-3 py-3 text-right align-top whitespace-nowrap text-[11px]">
                      <div
                        className="text-zinc-300"
                        title={formatDateTime(user.lastSeenAt)}
                      >
                        {formatRelativeTime(user.lastSeenAt)}
                      </div>
                      <div
                        className="text-[10px] text-zinc-500"
                        title={formatDateTime(user.firstSeenAt)}
                      >
                        first {formatRelativeTime(user.firstSeenAt)}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right align-top">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onViewConversations({
                            id: user.id,
                            label: user.displayName || user.externalUserId,
                            apiKeyId: user.apiKeyId,
                          });
                        }}
                        className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition-colors hover:border-zinc-600 hover:bg-zinc-800 hover:text-white"
                      >
                        <MessageSquare className="h-3 w-3 text-emerald-400" />
                        View conversations
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex items-center justify-between border-t border-zinc-800/80 bg-zinc-950/40 px-4 py-2.5 text-[11px] text-zinc-400">
          <span className="font-mono-num">{formatNumber(total)} total users</span>
          <div className="flex items-center gap-3">
            <span className="font-mono-num">
              Page {page} of {totalPages}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                aria-label="Previous page"
                className="rounded border border-zinc-800 bg-zinc-900 p-1 text-zinc-300 transition-colors hover:bg-zinc-800 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                aria-label="Next page"
                className="rounded border border-zinc-800 bg-zinc-900 p-1 text-zinc-300 transition-colors hover:bg-zinc-800 disabled:opacity-40"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Quick user detail drawer */}
      {detailUserId && (
        <div className="fixed inset-0 z-40 flex justify-end">
          <div
            className="animate-fade-in fixed inset-0 bg-black/60 backdrop-blur-[2px]"
            onClick={() => setDetailUserId(null)}
          />
          <aside className="animate-slide-in-right relative z-10 flex h-full w-full max-w-md flex-col border-l border-zinc-800 bg-[#0d0d10] shadow-2xl">
            <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
              <div>
                <h2 className="text-sm font-semibold text-zinc-100">End User Profile</h2>
                {detail && (
                  <p className="font-mono mt-0.5 text-[11px] text-zinc-400">
                    {detail.user.externalUserId}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setDetailUserId(null)}
                aria-label="Close user profile"
                className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto p-5">
              {detailLoading || !detail ? (
                <div className="space-y-3">
                  <div className="h-24 animate-pulse rounded-lg bg-zinc-900" />
                  <div className="h-32 animate-pulse rounded-lg bg-zinc-900" />
                </div>
              ) : (
                <>
                  <dl className="grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <dt className="text-[11px] text-zinc-500">Display Name</dt>
                      <dd className="mt-0.5 text-zinc-200">{detail.user.displayName || '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-zinc-500">Email</dt>
                      <dd className="mt-0.5 truncate text-zinc-200">{detail.user.email || '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-zinc-500">API Key</dt>
                      <dd className="mt-0.5 text-zinc-200">{detail.user.apiKeyName}</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-zinc-500">Total Tokens</dt>
                      <dd className="font-mono-num mt-0.5 text-zinc-200">
                        {formatNumber(detail.user.totalTokens)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-zinc-500">Total Spend</dt>
                      <dd className="font-mono-num mt-0.5 text-zinc-200">
                        {formatUsd(detail.user.totalCostUsd)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-zinc-500">First Seen</dt>
                      <dd className="font-mono-num mt-0.5 text-[11px] text-zinc-300">
                        {formatDateTime(detail.user.firstSeenAt)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-zinc-500">Last Seen</dt>
                      <dd className="font-mono-num mt-0.5 text-[11px] text-zinc-300">
                        {formatDateTime(detail.user.lastSeenAt)}
                      </dd>
                    </div>
                  </dl>

                  {Object.keys(detail.user.metadata ?? {}).length > 0 && (
                    <JsonBlock
                      data={detail.user.metadata}
                      title="metadata"
                      maxHeightClass="max-h-48"
                    />
                  )}

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                        Conversations ({detail.conversations.length})
                      </h3>
                      <button
                        type="button"
                        onClick={() => {
                          onViewConversations({
                            id: detail.user.id,
                            label: detail.user.displayName || detail.user.externalUserId,
                            apiKeyId: detail.user.apiKeyId,
                          });
                          setDetailUserId(null);
                        }}
                        className="text-[11px] text-emerald-400 hover:text-emerald-300"
                      >
                        Open all →
                      </button>
                    </div>
                    {detail.conversations.length === 0 ? (
                      <p className="text-xs text-zinc-500">No conversations yet.</p>
                    ) : (
                      <div className="divide-y divide-zinc-800/70 rounded-lg border border-zinc-800 bg-zinc-950/60">
                        {detail.conversations.map((c) => (
                          <div key={c.id} className="px-3 py-2.5 text-xs">
                            <div className="truncate font-medium text-zinc-200">
                              {c.title || 'Untitled conversation'}
                            </div>
                            <div className="font-mono-num mt-0.5 text-[10px] text-zinc-500">
                              {formatNumber(c.messageCount)} turns ·{' '}
                              {formatCompact(c.totalInputTokens + c.totalOutputTokens)} tok ·{' '}
                              {formatRelativeTime(c.updatedAt)}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
