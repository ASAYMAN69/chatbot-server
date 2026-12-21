import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type { ApiKeySummary, ApiRequestSummary, PaginatedResponse } from '@chatbot/shared';
import { api, ApiError } from '../api/client';
import {
  cn,
  formatDateTime,
  formatLatency,
  formatNumber,
  formatRelativeTime,
} from '../utils/format';
import { EndpointPill, HttpStatusPill } from '../components/StatusBadge';

interface RequestsLogPageProps {
  initialApiKeyId?: string;
  onOpenLog: (logId: string) => void;
}

type StatusGroup = 'all' | '2xx' | '4xx' | '5xx';

const selectCls =
  'rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200 transition-colors focus:border-zinc-600 focus:outline-none';

export function RequestsLogPage({ initialApiKeyId = '', onOpenLog }: RequestsLogPageProps) {
  const [keys, setKeys] = useState<ApiKeySummary[]>([]);
  const [apiKeyId, setApiKeyId] = useState(initialApiKeyId);
  const [endpoint, setEndpoint] = useState('');
  const [statusGroup, setStatusGroup] = useState<StatusGroup>('all');
  const [modelInput, setModelInput] = useState('');
  const [model, setModel] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [autoRefresh, setAutoRefresh] = useState(false);

  const [data, setData] = useState<PaginatedResponse<ApiRequestSummary> | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    setApiKeyId(initialApiKeyId);
    setPage(1);
  }, [initialApiKeyId]);

  useEffect(() => {
    api
      .listKeys()
      .then((res) => setKeys(res.items))
      .catch(() => {
        // Non-fatal: filter dropdown can still show All Keys
      });
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 280);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setModel(modelInput.trim());
      setPage(1);
    }, 280);
    return () => window.clearTimeout(t);
  }, [modelInput]);

  const fetchLogs = useCallback(
    async (silent = false) => {
      if (silent && inFlightRef.current) return;
      inFlightRef.current = true;
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await api.listLogs({
          page,
          pageSize,
          apiKeyId: apiKeyId || undefined,
          endpoint: endpoint || undefined,
          statusGroup,
          model: model || undefined,
          search: search || undefined,
        });
        setData(res);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Failed to load API logs');
      } finally {
        inFlightRef.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    },
    [page, pageSize, apiKeyId, endpoint, statusGroup, model, search]
  );

  useEffect(() => {
    void fetchLogs(false);
  }, [fetchLogs]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(() => {
      if (!document.hidden && !inFlightRef.current) {
        void fetchLogs(true);
      }
    }, 5000);
    const onVisibilityChange = () => {
      if (!document.hidden && !inFlightRef.current) {
        void fetchLogs(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [autoRefresh, fetchLogs]);

  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const hasActiveFilters = Boolean(
    apiKeyId || endpoint || statusGroup !== 'all' || model || search
  );

  function resetFilters() {
    setApiKeyId('');
    setEndpoint('');
    setStatusGroup('all');
    setModelInput('');
    setModel('');
    setSearchInput('');
    setSearch('');
    setPage(1);
  }

  return (
    <div className="mx-auto max-w-[1440px] space-y-4 p-4 sm:p-6">
      {/* Filters toolbar */}
      <div className="console-panel flex flex-col gap-3 rounded-xl p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search input, output, error, user ID…"
              className="w-full rounded-md border border-zinc-800 bg-zinc-950 py-1.5 pr-3 pl-8 text-xs text-zinc-100 placeholder-zinc-500 focus:border-zinc-600 focus:outline-none"
            />
          </div>

          <select
            aria-label="Filter by API key"
            value={apiKeyId}
            onChange={(e) => {
              setApiKeyId(e.target.value);
              setPage(1);
            }}
            className={selectCls}
          >
            <option value="">All API keys</option>
            {keys.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by endpoint"
            value={endpoint}
            onChange={(e) => {
              setEndpoint(e.target.value);
              setPage(1);
            }}
            className={selectCls}
          >
            <option value="">All endpoints</option>
            <option value="/v1/messages">/v1/messages</option>
            <option value="/v1/chat">/v1/chat</option>
            <option value="/v1/models">/v1/models</option>
          </select>

          <input
            type="text"
            value={modelInput}
            onChange={(e) => setModelInput(e.target.value)}
            placeholder="Model filter…"
            className="font-mono w-40 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200 placeholder-zinc-600 focus:border-zinc-600 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/70 pt-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-950 p-0.5">
              {(['all', '2xx', '4xx', '5xx'] as const).map((group) => (
                <button
                  key={group}
                  type="button"
                  onClick={() => {
                    setStatusGroup(group);
                    setPage(1);
                  }}
                  className={cn(
                    'rounded px-2.5 py-1 text-[11px] font-medium transition-colors',
                    statusGroup === group
                      ? group === '2xx'
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : group === '4xx'
                          ? 'bg-amber-500/20 text-amber-300'
                          : group === '5xx'
                            ? 'bg-rose-500/20 text-rose-300'
                            : 'bg-zinc-800 text-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-300'
                  )}
                >
                  {group === 'all' ? 'All' : group}
                </button>
              ))}
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
              >
                <X className="h-3 w-3" />
                Clear filters
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="font-mono-num text-[11px] text-zinc-500">
              {formatNumber(total)} {total === 1 ? 'log' : 'logs'}
            </span>
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors',
                autoRefresh
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
              )}
            >
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  autoRefresh ? 'animate-pulse bg-emerald-400' : 'bg-zinc-600'
                )}
              />
              Auto 5s
            </button>
            <button
              type="button"
              onClick={() => void fetchLogs(true)}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50"
            >
              <RefreshCw className={cn('h-3 w-3', refreshing && 'animate-spin')} />
              Refresh
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Table */}
      <div className="console-panel overflow-hidden rounded-xl">
        {loading && !data ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="h-11 animate-pulse rounded-md bg-zinc-900" />
            ))}
          </div>
        ) : !data || data.items.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <p className="text-sm font-medium text-zinc-300">No matching requests</p>
            <p className="mt-1 text-xs text-zinc-500">
              {hasActiveFilters
                ? 'Try clearing or loosening your filters.'
                : 'Gateway requests will appear here as soon as clients call /v1/* endpoints.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800/80 bg-zinc-950/60 text-[10px] uppercase tracking-wider text-zinc-500">
                <tr>
                  <th className="px-3.5 py-2.5 font-medium">Time</th>
                  <th className="px-2.5 py-2.5 font-medium">Status</th>
                  <th className="px-2.5 py-2.5 font-medium">Endpoint</th>
                  <th className="px-2.5 py-2.5 font-medium">Key / Model</th>
                  <th className="px-2.5 py-2.5 font-medium">Input / Output Preview</th>
                  <th className="px-2.5 py-2.5 text-right font-medium">Tokens</th>
                  <th className="px-2.5 py-2.5 text-right font-medium">Latency</th>
                  <th className="px-3 py-2.5 text-right font-medium" aria-label="Inspect" />
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {data.items.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => onOpenLog(row.id)}
                    className="group cursor-pointer transition-colors hover:bg-zinc-900/60"
                  >
                    <td
                      className="font-mono-num px-3.5 py-2.5 align-top whitespace-nowrap text-[11px] text-zinc-400"
                      title={formatDateTime(row.createdAt)}
                    >
                      {formatRelativeTime(row.createdAt)}
                    </td>
                    <td className="px-2.5 py-2.5 align-top">
                      <HttpStatusPill code={row.statusCode} />
                    </td>
                    <td className="px-2.5 py-2.5 align-top">
                      <div className="flex items-center gap-1.5">
                        <EndpointPill endpoint={row.endpoint} />
                        {row.stream && (
                          <span className="font-mono rounded border border-zinc-800 bg-zinc-900 px-1 py-0.5 text-[9px] uppercase text-zinc-400">
                            sse
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-2.5 py-2.5 align-top">
                      <div className="max-w-[155px] truncate font-medium text-zinc-200">
                        {row.apiKeyName || 'Unknown'}
                      </div>
                      <div className="font-mono mt-0.5 max-w-[155px] truncate text-[10px] text-zinc-500">
                        {row.model || '—'}
                      </div>
                    </td>
                    <td className="max-w-[340px] min-w-[200px] px-2.5 py-2.5 align-top">
                      {row.inputTextPreview ? (
                        <div className="truncate text-zinc-200">{row.inputTextPreview}</div>
                      ) : (
                        <div className="truncate text-zinc-600">—</div>
                      )}
                      {row.errorMessage ? (
                        <div className="mt-0.5 truncate text-[11px] text-rose-400">
                          {row.errorMessage}
                        </div>
                      ) : row.outputTextPreview ? (
                        <div className="mt-0.5 truncate text-[11px] text-zinc-500">
                          {row.outputTextPreview}
                        </div>
                      ) : null}
                    </td>
                    <td className="font-mono-num px-2.5 py-2.5 text-right align-top whitespace-nowrap">
                      <div className="text-zinc-200">{formatNumber(row.totalTokens)}</div>
                      <div className="text-[10px] text-zinc-500">
                        {formatNumber(row.inputTokens)}/{formatNumber(row.outputTokens)}
                      </div>
                    </td>
                    <td className="font-mono-num px-2.5 py-2.5 text-right align-top whitespace-nowrap text-zinc-300">
                      {formatLatency(row.latencyMs)}
                    </td>
                    <td className="px-3 py-2.5 text-right align-top text-zinc-600 group-hover:text-zinc-300">
                      <ChevronRight className="ml-auto h-4 w-4" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800/80 bg-zinc-950/40 px-4 py-2.5 text-[11px] text-zinc-400">
          <div className="flex items-center gap-2">
            <span>Rows per page</span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 text-[11px] text-zinc-200 focus:border-zinc-600 focus:outline-none"
            >
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </div>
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
    </div>
  );
}
