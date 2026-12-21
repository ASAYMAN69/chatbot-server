import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  Copy,
  MessageSquare,
  X,
} from 'lucide-react';
import type { ApiRequestDetail } from '@chatbot/shared';
import { api, ApiError } from '../api/client';
import {
  cn,
  copyToClipboard,
  formatDateTime,
  formatLatency,
  formatNumber,
} from '../utils/format';
import { EndpointPill, HttpStatusPill } from './StatusBadge';
import { JsonBlock } from './JsonBlock';
import { useToast } from './Toast';

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (typeof block === 'string') {
        parts.push(block);
      } else if (block && typeof block === 'object') {
        const obj = block as Record<string, unknown>;
        if (typeof obj.text === 'string') {
          parts.push(obj.text);
        } else if (typeof obj.type === 'string') {
          parts.push(`[${obj.type}]`);
        }
      }
    }
    return parts.join('\n').trim();
  }
  return '';
}

export function extractInputText(
  payload: Record<string, unknown> | undefined,
  fallback: string
): string {
  if (!payload) return fallback;
  if (typeof payload.message === 'string' && payload.message.trim()) {
    return payload.message;
  }
  if (Array.isArray(payload.messages)) {
    for (let i = payload.messages.length - 1; i >= 0; i--) {
      const msg = payload.messages[i];
      if (msg && typeof msg === 'object') {
        const obj = msg as Record<string, unknown>;
        if (obj.role === 'user') {
          const text = contentToText(obj.content);
          if (text) return text;
        }
      }
    }
  }
  return fallback;
}

export function extractOutputText(
  payload: Record<string, unknown> | undefined,
  fallback: string
): string {
  if (!payload) return fallback;
  if (typeof payload.reply === 'string' && payload.reply.trim()) {
    return payload.reply;
  }
  if (typeof payload.response === 'string' && payload.response.trim()) {
    return payload.response;
  }
  if (typeof payload.text === 'string' && payload.text.trim()) {
    return payload.text;
  }
  if (typeof payload.content === 'string' && payload.content.trim()) {
    return payload.content;
  }
  if (Array.isArray(payload.content)) {
    const text = contentToText(payload.content);
    if (text) return text;
  }
  return fallback;
}

interface LogMessageTurn {
  role: string;
  text: string;
}

function extractAllInputMessages(
  payload: Record<string, unknown> | undefined,
  fallback: string
): LogMessageTurn[] {
  if (!payload) return fallback ? [{ role: 'user', text: fallback }] : [];
  const turns: LogMessageTurn[] = [];
  if (payload.system !== undefined && payload.system !== null) {
    const sysText = contentToText(payload.system);
    if (sysText) {
      turns.push({ role: 'system', text: sysText });
    }
  }
  if (Array.isArray(payload.messages)) {
    for (const msg of payload.messages) {
      if (msg && typeof msg === 'object') {
        const obj = msg as Record<string, unknown>;
        const role = typeof obj.role === 'string' ? obj.role : 'user';
        const text = contentToText(obj.content);
        if (text) turns.push({ role, text });
      }
    }
  } else if (typeof payload.message === 'string' && payload.message.trim()) {
    turns.push({ role: 'user', text: payload.message });
  }
  if (turns.length === 0 && fallback) {
    turns.push({ role: 'user', text: fallback });
  }
  return turns;
}

interface LogInspectorDrawerProps {
  logId: string | null;
  initialLog?: ApiRequestDetail | null;
  onClose: () => void;
  onOpenConversation?: (conversationId: string) => void;
}

type TabKey = 'transcript' | 'request' | 'response';

export function LogInspectorDrawer({
  logId,
  initialLog,
  onClose,
  onOpenConversation,
}: LogInspectorDrawerProps) {
  const toast = useToast();
  const [log, setLog] = useState<ApiRequestDetail | null>(initialLog ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>('transcript');
  const [copiedId, setCopiedId] = useState(false);

  const isOpen = Boolean(logId);

  useEffect(() => {
    if (!logId) {
      setLog(null);
      setError(null);
      return;
    }

    setTab('transcript');
    if (initialLog && initialLog.id === logId) {
      setLog(initialLog);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getLog(logId)
      .then((res) => {
        if (!cancelled) {
          setLog(res.log);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : 'Failed to load request log');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [logId, initialLog]);

  useEffect(() => {
    if (!isOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  async function handleCopyText(text: string, label: string) {
    const ok = await copyToClipboard(text);
    if (ok) toast.success(`Copied ${label}`);
    else toast.error(`Failed to copy ${label}`);
  }

  async function handleCopyId() {
    if (!log) return;
    const ok = await copyToClipboard(log.id);
    if (ok) {
      setCopiedId(true);
      toast.success('Copied request ID');
      window.setTimeout(() => setCopiedId(false), 1400);
    }
  }

  const inputMessages = log
    ? extractAllInputMessages(log.requestPayload, log.inputTextPreview)
    : [];
  const outputText = log
    ? extractOutputText(log.responsePayload, log.outputTextPreview)
    : '';

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div
        className="animate-fade-in fixed inset-0 bg-black/65 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Request Log Inspector"
        className="animate-slide-in-right relative z-10 flex h-full w-full max-w-2xl flex-col border-l border-zinc-800 bg-[#0d0d10] shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-zinc-800 px-5 py-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-zinc-100">Request Inspector</h2>
              {log && <HttpStatusPill code={log.statusCode} />}
              {log && <EndpointPill endpoint={log.endpoint} />}
              {log?.stream && (
                <span className="font-mono rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-zinc-300">
                  SSE
                </span>
              )}
            </div>
            {log && (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-400">
                <button
                  type="button"
                  onClick={handleCopyId}
                  className="font-mono inline-flex items-center gap-1 text-zinc-400 transition-colors hover:text-zinc-200"
                  title="Copy Request ID"
                >
                  {log.id}
                  {copiedId ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                </button>
                <span className="font-mono-num text-zinc-500">{formatDateTime(log.createdAt)}</span>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector"
            className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {loading && (
          <div className="space-y-4 p-5">
            <div className="grid grid-cols-3 gap-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="h-14 animate-pulse rounded-md bg-zinc-900" />
              ))}
            </div>
            <div className="h-36 animate-pulse rounded-md bg-zinc-900" />
            <div className="h-48 animate-pulse rounded-md bg-zinc-900" />
          </div>
        )}

        {!loading && error && (
          <div className="p-5">
            <div className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <div>
                <p className="font-medium">Unable to load log details</p>
                <p className="mt-1 text-rose-300/80">{error}</p>
              </div>
            </div>
          </div>
        )}

        {!loading && !error && log && (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="border-b border-zinc-800 px-5 py-3.5">
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs sm:grid-cols-3">
                <div>
                  <dt className="text-[11px] text-zinc-500">API Key</dt>
                  <dd className="mt-0.5 truncate font-medium text-zinc-200">
                    {log.apiKeyName || 'Unknown'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-zinc-500">Model</dt>
                  <dd className="font-mono mt-0.5 truncate text-zinc-200">{log.model || '—'}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-zinc-500">Latency</dt>
                  <dd className="font-mono-num mt-0.5 text-zinc-200">
                    {formatLatency(log.latencyMs)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-zinc-500">Tokens (in / out / total)</dt>
                  <dd className="font-mono-num mt-0.5 text-zinc-200">
                    {formatNumber(log.inputTokens)} / {formatNumber(log.outputTokens)} /{' '}
                    <span className="text-zinc-100">{formatNumber(log.totalTokens)}</span>
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-zinc-500">Client IP</dt>
                  <dd className="font-mono-num mt-0.5 truncate text-zinc-300">
                    {log.clientIp || '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-zinc-500">Origin</dt>
                  <dd className="font-mono mt-0.5 truncate text-zinc-300" title={log.origin || ''}>
                    {log.origin || '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-zinc-500">End User</dt>
                  <dd className="font-mono mt-0.5 truncate text-zinc-300">
                    {log.endUserExternalId || '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-zinc-500">Stream</dt>
                  <dd className="mt-0.5 text-zinc-300">{log.stream ? 'Yes (SSE)' : 'No'}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-zinc-500">Conversation</dt>
                  <dd className="mt-0.5">
                    {log.conversationId && onOpenConversation ? (
                      <button
                        type="button"
                        onClick={() => onOpenConversation(log.conversationId!)}
                        className="inline-flex items-center gap-1 text-emerald-400 transition-colors hover:text-emerald-300"
                      >
                        <MessageSquare className="h-3 w-3" />
                        <span>Open thread</span>
                        <ArrowUpRight className="h-3 w-3" />
                      </button>
                    ) : log.conversationId ? (
                      <span className="font-mono text-zinc-400">
                        {log.conversationId.slice(0, 8)}
                      </span>
                    ) : (
                      <span className="text-zinc-500">—</span>
                    )}
                  </dd>
                </div>
              </dl>

              {log.errorMessage && (
                <div className="mt-3 flex items-start gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                  <span className="font-mono break-words">{log.errorMessage}</span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-1 border-b border-zinc-800 px-5 pt-2">
              {(
                [
                  { id: 'transcript', label: 'Input / Output' },
                  { id: 'request', label: 'Request Payload' },
                  { id: 'response', label: 'Response Payload' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={cn(
                    'border-b-2 px-3 py-2 text-xs font-medium transition-colors',
                    tab === item.id
                      ? 'border-zinc-100 text-zinc-100'
                      : 'border-transparent text-zinc-500 hover:text-zinc-300'
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              {tab === 'transcript' && (
                <div className="space-y-4">
                  <section>
                    <div className="mb-2 flex items-center justify-between">
                      <h3 className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                        Input Messages ({inputMessages.length})
                      </h3>
                      {inputMessages.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyText(
                              inputMessages.map((m) => `[${m.role}]\n${m.text}`).join('\n\n'),
                              'input messages'
                            )
                          }
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                        >
                          <Copy className="h-3 w-3" />
                          Copy
                        </button>
                      )}
                    </div>
                    {inputMessages.length === 0 ? (
                      <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs text-zinc-500">
                        No text input captured for this endpoint.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {inputMessages.map((msg, i) => (
                          <div
                            key={i}
                            className={cn(
                              'rounded-lg border p-3 text-[13px] leading-relaxed',
                              msg.role === 'system'
                                ? 'border-zinc-800/80 bg-zinc-900/30 text-zinc-300'
                                : msg.role === 'assistant'
                                  ? 'border-zinc-800 bg-zinc-900/50 text-zinc-200'
                                  : 'border-zinc-700/80 bg-zinc-900/90 text-zinc-100'
                            )}
                          >
                            <div className="mb-1 flex items-center justify-between">
                              <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                                {msg.role}
                              </span>
                            </div>
                            <div className="whitespace-pre-wrap break-words">{msg.text}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  <section>
                    <div className="mb-2 flex items-center justify-between">
                      <h3 className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                        Output Response
                      </h3>
                      {outputText && (
                        <button
                          type="button"
                          onClick={() => handleCopyText(outputText, 'output response')}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                        >
                          <Copy className="h-3 w-3" />
                          Copy
                        </button>
                      )}
                    </div>
                    {outputText ? (
                      <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/[0.04] p-3.5 text-[13px] leading-relaxed whitespace-pre-wrap break-words text-zinc-100">
                        {outputText}
                      </div>
                    ) : (
                      <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs text-zinc-500">
                        {log.errorMessage
                          ? 'No output generated due to error.'
                          : 'No text output captured. Inspect Response Payload JSON for details.'}
                      </div>
                    )}
                  </section>
                </div>
              )}

              {tab === 'request' && (
                <JsonBlock
                  data={log.requestPayload}
                  title="requestPayload"
                  maxHeightClass="max-h-none"
                />
              )}

              {tab === 'response' && (
                <JsonBlock
                  data={log.responsePayload}
                  title="responsePayload"
                  maxHeightClass="max-h-none"
                />
              )}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
