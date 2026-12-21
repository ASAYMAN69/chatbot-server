import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import type { ApiKeyCreateResponse, ApiKeyDetail, ApiKeyStatus, ApiKeySummary } from '@chatbot/shared';
import { api, ApiError } from '../api/client';
import { cn, formatCompact, formatNumber, formatRelativeTime } from '../utils/format';
import { KeyStatusBadge } from '../components/StatusBadge';
import { KeyFormModal } from '../components/KeyFormModal';
import { KeySnippetModal } from '../components/KeySnippetModal';
import { useToast } from '../components/Toast';

interface ApiKeysPageProps {
  onNavigateLogs: (apiKeyId: string) => void;
}

interface SnippetState {
  keyId: string;
  keyName: string;
  secretKey?: string | null;
  defaultModel?: string | null;
  isNewlyCreated?: boolean;
}

function LimitSummary({ k }: { k: ApiKeySummary }) {
  const chips: string[] = [];
  if (k.rpmLimit) chips.push(`${formatNumber(k.rpmLimit)} RPM`);
  if (k.dailyRequestLimit) chips.push(`${formatCompact(k.dailyRequestLimit)}/d req`);
  if (k.dailyTokenLimit) chips.push(`${formatCompact(k.dailyTokenLimit)}/d tok`);
  if (k.monthlyTokenLimit) chips.push(`${formatCompact(k.monthlyTokenLimit)}/mo tok`);
  if (k.maxTokensPerRequest) chips.push(`max ${formatCompact(k.maxTokensPerRequest)} tok`);

  if (chips.length === 0) {
    return <span className="text-[11px] text-zinc-500">Unlimited</span>;
  }

  return (
    <div className="flex max-w-[230px] flex-wrap gap-1">
      {chips.map((chip) => (
        <span
          key={chip}
          className="font-mono-num rounded border border-zinc-800 bg-zinc-900/80 px-1.5 py-0.5 text-[10px] text-zinc-300"
        >
          {chip}
        </span>
      ))}
    </div>
  );
}

export function ApiKeysPage({ onNavigateLogs }: ApiKeysPageProps) {
  const toast = useToast();
  const [keys, setKeys] = useState<ApiKeySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [editingKey, setEditingKey] = useState<ApiKeyDetail | null>(null);
  const [loadingEditId, setLoadingEditId] = useState<string | null>(null);
  const [snippetModal, setSnippetModal] = useState<SnippetState | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [copyingId, setCopyingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ApiKeyStatus>('all');

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await api.listKeys();
      setKeys(res.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load API keys');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  async function handleToggleStatus(key: ApiKeySummary) {
    if (key.status === 'revoked') return;
    const nextStatus = key.status === 'live' ? 'paused' : 'live';
    setTogglingId(key.id);
    try {
      await api.updateKey(key.id, { status: nextStatus });
      setKeys((prev) =>
        prev.map((item) => (item.id === key.id ? { ...item, status: nextStatus } : item))
      );
      toast.success(
        nextStatus === 'live' ? `Resumed "${key.name}"` : `Paused "${key.name}"`
      );
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to update status');
    } finally {
      setTogglingId(null);
    }
  }

  async function handleOpenEdit(id: string) {
    setLoadingEditId(id);
    try {
      const res = await api.getKey(id);
      setEditingKey(res.key);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to load key details');
    } finally {
      setLoadingEditId(null);
    }
  }

  async function handleDelete(key: ApiKeySummary) {
    setDeletingId(key.id);
    try {
      await api.deleteKey(key.id);
      setKeys((prev) => prev.filter((item) => item.id !== key.id));
      setConfirmDeleteId(null);
      toast.success(`Deleted API key "${key.name}"`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to delete key');
    } finally {
      setDeletingId(null);
    }
  }

  async function handleCopyKey(key: ApiKeySummary) {
    setCopyingId(key.id);
    try {
      const res = await api.revealKey(key.id);
      await navigator.clipboard.writeText(res.secretKey);
      setCopiedId(key.id);
      toast.success(`Copied key for "${key.name}"`);
      window.setTimeout(() => {
        setCopiedId((current) => (current === key.id ? null : current));
      }, 1800);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to copy API key');
    } finally {
      setCopyingId(null);
    }
  }

  function handleCreated(res: ApiKeyCreateResponse) {
    void load(true);
    setSnippetModal({
      keyId: res.key.id,
      keyName: res.key.name,
      secretKey: res.secretKey,
      defaultModel: res.key.defaultModel,
      isNewlyCreated: true,
    });
  }

  const filteredKeys = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return keys.filter((k) => {
      if (statusFilter !== 'all' && k.status !== statusFilter) return false;
      if (!q) return true;
      return (
        k.name.toLowerCase().includes(q) ||
        k.customerName.toLowerCase().includes(q) ||
        k.keyPrefix.toLowerCase().includes(q) ||
        (k.defaultModel?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [keys, searchQuery, statusFilter]);

  const liveCount = keys.filter((k) => k.status === 'live').length;
  const pausedCount = keys.filter((k) => k.status === 'paused').length;
  const requests24h = keys.reduce((sum, k) => sum + k.requests24h, 0);

  return (
    <div className="mx-auto max-w-[1440px] space-y-5 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="console-panel flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs">
            <span className="text-zinc-500">Total</span>
            <span className="font-mono-num font-semibold text-zinc-100">{keys.length}</span>
          </div>
          <div className="console-panel flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            <span className="text-zinc-500">Live</span>
            <span className="font-mono-num font-semibold text-zinc-100">{liveCount}</span>
          </div>
          <div className="console-panel flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
            <span className="text-zinc-500">Paused</span>
            <span className="font-mono-num font-semibold text-zinc-100">{pausedCount}</span>
          </div>
          <div className="console-panel flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs">
            <span className="text-zinc-500">24h Requests</span>
            <span className="font-mono-num font-semibold text-zinc-100">
              {formatCompact(requests24h)}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void load(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white"
          >
            <Plus className="h-3.5 w-3.5" />
            Create API Key
          </button>
        </div>
      </div>

      {keys.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative min-w-[220px] max-w-sm flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search keys by name, customer, prefix…"
              className="w-full rounded-md border border-zinc-800 bg-zinc-950 py-1.5 pr-3 pl-8 text-xs text-zinc-100 placeholder-zinc-500 focus:border-zinc-600 focus:outline-none"
            />
          </div>
          <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-950 p-0.5">
            {(['all', 'live', 'paused', 'revoked'] as const).map((statusOption) => (
              <button
                key={statusOption}
                type="button"
                onClick={() => setStatusFilter(statusOption)}
                className={cn(
                  'rounded px-2.5 py-1 text-[11px] font-medium capitalize transition-colors',
                  statusFilter === statusOption
                    ? 'bg-zinc-800 text-zinc-100'
                    : 'text-zinc-500 hover:text-zinc-300'
                )}
              >
                {statusOption}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      <div className="console-panel overflow-hidden rounded-xl">
        {loading ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-14 animate-pulse rounded-md bg-zinc-900" />
            ))}
          </div>
        ) : keys.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-400">
              <Code2 className="h-5 w-5" />
            </div>
            <h3 className="text-sm font-medium text-zinc-200">No API keys yet</h3>
            <p className="mt-1 max-w-sm text-xs text-zinc-500">
              Create your first tenant API key to enforce rate limits, track conversations, and start serving requests.
            </p>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
            >
              <Plus className="h-3.5 w-3.5" />
              Create API Key
            </button>
          </div>
        ) : filteredKeys.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
            <p className="text-sm font-medium text-zinc-300">No matching API keys</p>
            <p className="mt-1 text-xs text-zinc-500">
              Try adjusting your search or status filter.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800/80 bg-zinc-950/60 text-[10px] uppercase tracking-wider text-zinc-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Name / Customer</th>
                  <th className="px-3 py-2.5 font-medium">Prefix</th>
                  <th className="px-3 py-2.5 font-medium">Status</th>
                  <th className="px-3 py-2.5 font-medium">Limits</th>
                  <th className="px-3 py-2.5 text-right font-medium">Usage</th>
                  <th className="px-3 py-2.5 text-right font-medium">Last Used</th>
                  <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {filteredKeys.map((key) => {
                  const isToggling = togglingId === key.id;
                  const isConfirmingDelete = confirmDeleteId === key.id;
                  const isDeleting = deletingId === key.id;

                  return (
                    <tr key={key.id} className="transition-colors hover:bg-zinc-900/40">
                      <td className="px-4 py-3 align-top">
                        <button
                          type="button"
                          onClick={() => onNavigateLogs(key.id)}
                          className="text-left font-medium text-zinc-100 transition-colors hover:text-emerald-400"
                          title="View logs for this key"
                        >
                          {key.name}
                        </button>
                        {key.customerName && (
                          <div className="mt-0.5 text-[11px] text-zinc-500">
                            {key.customerName}
                          </div>
                        )}
                        {(key.defaultModel || key.enforceSystemPrompt) && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {key.defaultModel && (
                              <span className="font-mono rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 text-[10px] text-zinc-400">
                                {key.defaultModel}
                              </span>
                            )}
                            {key.enforceSystemPrompt && (
                              <span className="rounded border border-sky-500/20 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300">
                                enforced prompt
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-3 align-top">
                        <code className="font-mono rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 text-[11px] text-zinc-300">
                          {key.keyPrefix}…
                        </code>
                      </td>

                      <td className="px-3 py-3 align-top">
                        <div className="flex items-center gap-2">
                          <KeyStatusBadge status={key.status} />
                          {key.status !== 'revoked' && (
                            <button
                              type="button"
                              onClick={() => void handleToggleStatus(key)}
                              disabled={isToggling}
                              title={key.status === 'live' ? 'Pause key' : 'Resume key'}
                              className="rounded border border-zinc-800 bg-zinc-900 p-1 text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
                            >
                              {isToggling ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : key.status === 'live' ? (
                                <Pause className="h-3 w-3" />
                              ) : (
                                <Play className="h-3 w-3" />
                              )}
                            </button>
                          )}
                        </div>
                      </td>

                      <td className="px-3 py-3 align-top">
                        <LimitSummary k={key} />
                      </td>

                      <td className="font-mono-num px-3 py-3 text-right align-top">
                        <div className="text-zinc-100">
                          {formatCompact(key.requests24h)}{' '}
                          <span className="text-[10px] text-zinc-500">24h</span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-400">
                          {formatCompact(key.totalRequests)} req · {formatCompact(key.totalTokens)} tok
                        </div>
                      </td>

                      <td className="font-mono-num px-3 py-3 text-right align-top whitespace-nowrap text-[11px] text-zinc-400">
                        {formatRelativeTime(key.lastUsedAt)}
                      </td>

                      <td className="px-4 py-3 text-right align-top">
                        {isConfirmingDelete ? (
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              disabled={isDeleting}
                              className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDelete(key)}
                              disabled={isDeleting}
                              className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/20 px-2 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/30 disabled:opacity-60"
                            >
                              {isDeleting && <Loader2 className="h-3 w-3 animate-spin" />}
                              Delete
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => void handleCopyKey(key)}
                              disabled={copyingId === key.id}
                              title="Copy secret key"
                              className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50"
                            >
                              {copyingId === key.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : copiedId === key.id ? (
                                <Check className="h-3 w-3 text-emerald-400" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              <span className="hidden lg:inline">
                                {copiedId === key.id ? 'Copied' : 'Copy'}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setSnippetModal({
                                  keyId: key.id,
                                  keyName: key.name,
                                  defaultModel: key.defaultModel,
                                })
                              }
                              title="Reveal secret & copy snippets"
                              className="rounded border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 transition-colors hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100"
                            >
                              <Code2 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleOpenEdit(key.id)}
                              disabled={loadingEditId === key.id}
                              title="Edit key settings"
                              className="rounded border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 transition-colors hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50"
                            >
                              {loadingEditId === key.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Pencil className="h-3.5 w-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(key.id)}
                              title="Delete key"
                              className="rounded border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 transition-colors hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {createOpen && (
        <KeyFormModal
          mode="create"
          onClose={() => setCreateOpen(false)}
          onCreated={handleCreated}
        />
      )}

      {editingKey && (
        <KeyFormModal
          mode="edit"
          initialKey={editingKey}
          onClose={() => setEditingKey(null)}
          onUpdated={() => {
            void load(true);
          }}
        />
      )}

      {snippetModal && (
        <KeySnippetModal
          keyId={snippetModal.keyId}
          keyName={snippetModal.keyName}
          initialSecretKey={snippetModal.secretKey}
          defaultModel={snippetModal.defaultModel}
          isNewlyCreated={snippetModal.isNewlyCreated}
          onClose={() => setSnippetModal(null)}
        />
      )}
    </div>
  );
}
