import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  MessageSquare,
  Search,
  User,
  X,
} from 'lucide-react';
import type {
  ApiKeySummary,
  ApiRequestDetail,
  ConversationDetail,
  ConversationSummary,
  PaginatedResponse,
} from '@chatbot/shared';
import { api, ApiError } from '../api/client';
import {
  cn,
  copyToClipboard,
  formatCompact,
  formatDateTime,
  formatLatency,
  formatNumber,
  formatRelativeTime,
} from '../utils/format';
import { HttpStatusPill } from '../components/StatusBadge';
import { extractInputText, extractOutputText } from '../components/LogInspectorDrawer';
import { useToast } from '../components/Toast';

interface ConversationsPageProps {
  initialConversationId?: string | null;
  initialEndUserId?: string;
  initialEndUserLabel?: string;
  initialApiKeyId?: string;
  onInspectLog: (log: ApiRequestDetail) => void;
}

export function ConversationsPage({
  initialConversationId,
  initialEndUserId = '',
  initialEndUserLabel = '',
  initialApiKeyId = '',
  onInspectLog,
}: ConversationsPageProps) {
  const toast = useToast();
  const [keys, setKeys] = useState<ApiKeySummary[]>([]);
  const [apiKeyId, setApiKeyId] = useState(initialApiKeyId);
  const [endUserId, setEndUserId] = useState(initialEndUserId);
  const [endUserLabel, setEndUserLabel] = useState(initialEndUserLabel);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 25;

  const [listData, setListData] = useState<PaginatedResponse<ConversationSummary> | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(initialConversationId ?? null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  useEffect(() => {
    if (initialConversationId !== undefined) {
      setSelectedId(initialConversationId);
    }
  }, [initialConversationId]);

  useEffect(() => {
    setEndUserId(initialEndUserId);
    setEndUserLabel(initialEndUserLabel);
    setPage(1);
  }, [initialEndUserId, initialEndUserLabel]);

  useEffect(() => {
    if (initialApiKeyId !== undefined) {
      setApiKeyId(initialApiKeyId);
      setPage(1);
    }
  }, [initialApiKeyId]);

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

  const loadList = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    try {
      const res = await api.listConversations({
        page,
        pageSize,
        apiKeyId: apiKeyId || undefined,
        endUserId: endUserId || undefined,
        search: search || undefined,
      });
      setListData(res);
      setSelectedId((prev) => {
        if (prev) return prev;
        return res.items[0]?.id ?? null;
      });
    } catch (err) {
      setListError(err instanceof ApiError ? err.message : 'Failed to load conversations');
    } finally {
      setListLoading(false);
    }
  }, [page, apiKeyId, endUserId, search]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setDetailError(null);
      return;
    }

    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    api
      .getConversation(selectedId)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setDetailError(err instanceof ApiError ? err.message : 'Failed to load transcript');
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  const total = listData?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  async function handleCopyId(id: string) {
    const ok = await copyToClipboard(id);
    if (ok) toast.success('Copied conversation ID');
    else toast.error('Failed to copy ID');
  }

  return (
    <div className="flex h-full min-h-[540px] flex-col lg:flex-row">
      {/* Left list pane */}
      <div className="flex w-full shrink-0 flex-col border-b border-zinc-800/90 bg-[#0b0b0e] lg:w-[340px] lg:border-r lg:border-b-0 xl:w-[380px]">
        <div className="space-y-2 border-b border-zinc-800/80 p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search title, session, user…"
              className="w-full rounded-md border border-zinc-800 bg-zinc-950 py-1.5 pr-3 pl-8 text-xs text-zinc-100 placeholder-zinc-500 focus:border-zinc-600 focus:outline-none"
            />
          </div>
          <select
            aria-label="Filter conversations by API key"
            value={apiKeyId}
            onChange={(e) => {
              setApiKeyId(e.target.value);
              setPage(1);
            }}
            className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-zinc-600 focus:outline-none"
          >
            <option value="">All API keys</option>
            {keys.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </select>

          {endUserId && (
            <div className="flex items-center justify-between gap-2 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-300">
              <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                <User className="h-3 w-3 shrink-0" />
                <span className="truncate">
                  User: {endUserLabel || endUserId.slice(0, 8)}
                </span>
              </span>
              <button
                type="button"
                onClick={() => {
                  setEndUserId('');
                  setEndUserLabel('');
                  setPage(1);
                }}
                aria-label="Clear user filter"
                className="shrink-0 text-emerald-400 hover:text-emerald-200"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {listLoading && !listData ? (
            <div className="space-y-1.5 p-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="h-16 animate-pulse rounded-md bg-zinc-900" />
              ))}
            </div>
          ) : listError ? (
            <div className="p-4 text-xs text-rose-300">{listError}</div>
          ) : !listData || listData.items.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
              <MessageSquare className="mb-2 h-6 w-6 text-zinc-700" />
              <p className="text-xs font-medium text-zinc-400">No conversations found</p>
              <p className="mt-1 text-[11px] text-zinc-600">
                Pass <code className="font-mono">x-session-id</code> or use{' '}
                <code className="font-mono">/v1/chat</code> to group turns.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-zinc-800/60">
              {listData.items.map((conv) => {
                const active = conv.id === selectedId;
                const totalTok = conv.totalInputTokens + conv.totalOutputTokens;
                return (
                  <li key={conv.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(conv.id)}
                      className={cn(
                        'flex w-full flex-col gap-1.5 px-3.5 py-3 text-left transition-colors',
                        active
                          ? 'bg-zinc-900/95 ring-1 ring-inset ring-zinc-700/70'
                          : 'hover:bg-zinc-900/50'
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span
                          className={cn(
                            'line-clamp-1 text-xs font-medium',
                            active ? 'text-zinc-50' : 'text-zinc-200'
                          )}
                        >
                          {conv.title || 'Untitled conversation'}
                        </span>
                        <span className="font-mono-num shrink-0 text-[10px] text-zinc-500">
                          {formatRelativeTime(conv.updatedAt)}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                        <span className="rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 text-zinc-400">
                          {conv.apiKeyName}
                        </span>
                        {(conv.endUserName || conv.endUserExternalId) && (
                          <span className="font-mono max-w-[140px] truncate text-zinc-500">
                            {conv.endUserName || conv.endUserExternalId}
                          </span>
                        )}
                      </div>
                      <div className="font-mono-num flex items-center gap-3 text-[10px] text-zinc-500">
                        <span>{formatNumber(conv.messageCount)} turns</span>
                        <span>{formatCompact(totalTok)} tok</span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-zinc-800/80 px-3 py-2 text-[11px] text-zinc-500">
          <span className="font-mono-num">{formatNumber(total)} total</span>
          <div className="flex items-center gap-2">
            <span className="font-mono-num">
              {page}/{totalPages}
            </span>
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded border border-zinc-800 bg-zinc-900 p-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
              aria-label="Previous conversations page"
            >
              <ChevronLeft className="h-3 w-3" />
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="rounded border border-zinc-800 bg-zinc-900 p-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
              aria-label="Next conversations page"
            >
              <ChevronRight className="h-3 w-3" />
            </button>
          </div>
        </div>
      </div>

      {/* Right transcript pane */}
      <div className="flex min-w-0 flex-1 flex-col bg-zinc-950">
        {!selectedId ? (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
            <MessageSquare className="mb-2.5 h-8 w-8 text-zinc-800" />
            <p className="text-sm font-medium text-zinc-400">Select a conversation</p>
            <p className="mt-1 text-xs text-zinc-600">
              Choose a thread from the left list to read its full transcript and inspect payloads.
            </p>
          </div>
        ) : detailLoading ? (
          <div className="space-y-4 p-6">
            <div className="h-16 animate-pulse rounded-lg bg-zinc-900" />
            <div className="h-28 animate-pulse rounded-lg bg-zinc-900" />
            <div className="h-28 animate-pulse rounded-lg bg-zinc-900" />
          </div>
        ) : detailError || !detail ? (
          <div className="p-6">
            <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{detailError ?? 'Conversation not found.'}</span>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800/90 bg-[#0d0d10] px-5 py-3.5">
              <div className="min-w-0">
                <h2 className="truncate text-sm font-semibold text-zinc-100">
                  {detail.conversation.title || 'Untitled conversation'}
                </h2>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-400">
                  <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-zinc-300">
                    {detail.conversation.apiKeyName}
                  </span>
                  {(detail.conversation.endUserName || detail.conversation.endUserExternalId) && (
                    <span className="inline-flex items-center gap-1 text-zinc-300">
                      <User className="h-3 w-3 text-zinc-500" />
                      {detail.conversation.endUserName || detail.conversation.endUserExternalId}
                    </span>
                  )}
                  {detail.conversation.externalSessionId && (
                    <span className="font-mono text-zinc-500">
                      session: {detail.conversation.externalSessionId}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCopyId(detail.conversation.id)}
                    className="font-mono inline-flex items-center gap-1 text-zinc-500 transition-colors hover:text-zinc-200"
                    title="Copy conversation ID"
                  >
                    {detail.conversation.id.slice(0, 8)}…
                    <Copy className="h-3 w-3" />
                  </button>
                </div>
              </div>
              <div className="font-mono-num flex items-center gap-3 text-[11px] text-zinc-400">
                <div>
                  <span className="text-zinc-500">turns </span>
                  <span className="text-zinc-200">
                    {formatNumber(detail.conversation.messageCount)}
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500">in </span>
                  <span className="text-zinc-200">
                    {formatCompact(detail.conversation.totalInputTokens)}
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500">out </span>
                  <span className="text-zinc-200">
                    {formatCompact(detail.conversation.totalOutputTokens)}
                  </span>
                </div>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
              {detail.requests.length === 0 ? (
                <div className="py-12 text-center text-xs text-zinc-500">
                  No logged request turns attached to this conversation yet.
                </div>
              ) : (
                <div className="mx-auto max-w-3xl space-y-6">
                  {detail.requests.map((req, idx) => {
                    const userText = extractInputText(req.requestPayload, req.inputTextPreview);
                    const assistantText = extractOutputText(
                      req.responsePayload,
                      req.outputTextPreview
                    );

                    return (
                      <div key={req.id} className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-900 pb-1.5">
                          <div className="flex flex-wrap items-center gap-2 text-[10px]">
                            <span className="font-mono font-medium uppercase tracking-wider text-zinc-500">
                              Turn {idx + 1}
                            </span>
                            <HttpStatusPill code={req.statusCode} />
                            <span className="font-mono text-zinc-500">{req.model}</span>
                            {req.stream && (
                              <span className="font-mono rounded border border-zinc-800 bg-zinc-900 px-1 py-0.5 text-[9px] uppercase text-zinc-400">
                                sse
                              </span>
                            )}
                            <span
                              className="font-mono-num text-zinc-500"
                              title={formatDateTime(req.createdAt)}
                            >
                              {formatDateTime(req.createdAt)}
                            </span>
                          </div>
                          <div className="flex items-center gap-3">
                            <span className="font-mono-num text-[10px] text-zinc-500">
                              {formatNumber(req.inputTokens)} in · {formatNumber(req.outputTokens)}{' '}
                              out · {formatLatency(req.latencyMs)}
                            </span>
                            <button
                              type="button"
                              onClick={() => onInspectLog(req)}
                              className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[10px] font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100"
                            >
                              <Code2 className="h-3 w-3" />
                              Inspect raw JSON
                            </button>
                          </div>
                        </div>

                        {userText && (
                          <div className="flex justify-end">
                            <div className="max-w-[85%] rounded-xl rounded-tr-sm border border-zinc-700/80 bg-zinc-900 px-4 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap break-words text-zinc-100">
                              <div className="font-mono mb-1 text-[10px] uppercase tracking-wider text-zinc-500">
                                User
                              </div>
                              {userText}
                            </div>
                          </div>
                        )}

                        {req.errorMessage ? (
                          <div className="flex justify-start">
                            <div className="flex max-w-[85%] items-start gap-2 rounded-xl rounded-tl-sm border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                              <span className="font-mono break-words">{req.errorMessage}</span>
                            </div>
                          </div>
                        ) : assistantText ? (
                          <div className="flex justify-start">
                            <div className="max-w-[88%] rounded-xl rounded-tl-sm border border-zinc-800 bg-[#111114] px-4 py-3 text-[13px] leading-relaxed whitespace-pre-wrap break-words text-zinc-200">
                              <div className="font-mono mb-1 text-[10px] uppercase tracking-wider text-emerald-400/90">
                                Assistant
                              </div>
                              {assistantText}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
