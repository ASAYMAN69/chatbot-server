import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Eye, EyeOff, KeyRound, Loader2, X } from 'lucide-react';
import { api, ApiError } from '../api/client';
import { cn, copyToClipboard } from '../utils/format';
import { useOriginAware } from '../utils/motion';
import { useToast } from './Toast';

interface KeySnippetModalProps {
  keyId: string;
  keyName: string;
  initialSecretKey?: string | null;
  defaultModel?: string | null;
  isNewlyCreated?: boolean;
  onClose: () => void;
}

type SnippetTab = 'messages' | 'chat' | 'usage';

export function KeySnippetModal({
  keyId,
  keyName,
  initialSecretKey,
  defaultModel,
  isNewlyCreated = false,
  onClose,
}: KeySnippetModalProps) {
  const toast = useToast();
  const dialogRef = useRef<HTMLDivElement>(null);
  useOriginAware(dialogRef);
  const [secretKey, setSecretKey] = useState<string | null>(initialSecretKey ?? null);
  const [loading, setLoading] = useState(!initialSecretKey);
  const [error, setError] = useState<string | null>(null);
  const [visible, setVisible] = useState(Boolean(isNewlyCreated));
  const [activeTab, setActiveTab] = useState<SnippetTab>('messages');
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const displayKey = secretKey ?? 'pk_live_YOUR_API_KEY';
  const modelName = defaultModel || 'claude-sonnet-4-20250514';

  useEffect(() => {
    if (initialSecretKey) {
      setSecretKey(initialSecretKey);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .revealKey(keyId)
      .then((res) => {
        if (!cancelled) {
          setSecretKey(res.secretKey);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : 'Failed to reveal secret key');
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
  }, [keyId, initialSecretKey]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const snippets: Record<SnippetTab, { label: string; code: string }> = {
    messages: {
      label: 'Messages',
      code: `curl -sS ${origin}/v1/messages \\
  -H "content-type: application/json" \\
  -H "anthropic-version: 2023-06-01" \\
  -H "x-api-key: ${displayKey}" \\
  -d '{
    "model": "${modelName}",
    "max_tokens": 512,
    "messages": [
      { "role": "user", "content": "Hello!" }
    ]
  }'`,
    },
    chat: {
      label: 'Chat',
      code: `curl -sS ${origin}/v1/chat \\
  -H "content-type: application/json" \\
  -H "x-api-key: ${displayKey}" \\
  -d '{
    "message": "Hello!",
    "model": "${modelName}"
  }'`,
    },
    usage: {
      label: 'Usage',
      code: `curl -sS ${origin}/v1/me \\
  -H "x-api-key: ${displayKey}"

curl -sS "${origin}/v1/usage?days=30" \\
  -H "x-api-key: ${displayKey}"`,
    },
  };

  async function handleCopyKey() {
    if (!secretKey) return;
    const ok = await copyToClipboard(secretKey);
    if (ok) {
      setCopiedKey(true);
      toast.success('Copied secret API key');
      window.setTimeout(() => setCopiedKey(false), 1600);
    } else {
      toast.error('Failed to copy key');
    }
  }

  async function handleCopySnippet() {
    const ok = await copyToClipboard(snippets[activeTab].code);
    if (ok) {
      setCopiedSnippet(true);
      toast.success('Copied cURL snippet');
      window.setTimeout(() => setCopiedSnippet(false), 1600);
    } else {
      toast.error('Failed to copy snippet');
    }
  }

  const maskedKey = secretKey
    ? `${secretKey.slice(0, 12)}${'•'.repeat(Math.max(12, Math.min(28, secretKey.length - 16)))}${secretKey.slice(-4)}`
    : '';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="animate-fade-in fixed inset-0 bg-black/70 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="API Key & Integration Snippets"
        className="origin-aware animate-scale-in relative z-10 flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-[#111114] shadow-2xl"
      >
        <div className="flex items-start justify-between border-b border-zinc-800 px-5 py-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-700 bg-zinc-900">
              <KeyRound className="h-4 w-4 text-emerald-400" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                {isNewlyCreated ? 'API Key Created' : 'Key Secret & Integration'}
              </h2>
              <p className="mt-0.5 text-xs text-zinc-400">{keyName}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
              Secret API Key
            </label>
            {loading ? (
              <div className="flex h-10 items-center gap-2 rounded-md border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Decrypting secret key…
              </div>
            ) : error ? (
              <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {error}
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <div className="font-mono flex min-w-0 flex-1 items-center overflow-x-auto rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100">
                  <span className="whitespace-nowrap">
                    {visible ? secretKey : maskedKey}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setVisible((v) => !v)}
                  title={visible ? 'Hide key' : 'Show key'}
                  className="rounded-md border border-zinc-800 bg-zinc-900 p-2 text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                >
                  {visible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={handleCopyKey}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-zinc-100 px-3 py-2 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white"
                >
                  {copiedKey ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copy Key
                    </>
                  )}
                </button>
              </div>
            )}
          </div>

          <div className="space-y-2.5 border-t border-zinc-800/80 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-zinc-300">
                cURL
              </span>
            </div>

            <div className="flex flex-wrap gap-1 rounded-lg border border-zinc-800 bg-zinc-950 p-1">
              {(Object.keys(snippets) as SnippetTab[]).map((tabKey) => (
                <button
                  key={tabKey}
                  type="button"
                  onClick={() => {
                    setActiveTab(tabKey);
                    setCopiedSnippet(false);
                  }}
                  className={cn(
                    'rounded-md px-2.5 py-1.5 text-[11px] font-medium transition-colors',
                    activeTab === tabKey
                      ? 'bg-zinc-800 text-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-300'
                  )}
                >
                  {snippets[tabKey].label}
                </button>
              ))}
            </div>

            <div className="overflow-hidden rounded-lg border border-zinc-800 bg-[#09090b]">
              <div className="flex items-center justify-between border-b border-zinc-800/80 bg-zinc-900/50 px-3 py-1.5">
                <span className="font-mono text-[11px] text-zinc-400">bash</span>
                <button
                  type="button"
                  onClick={handleCopySnippet}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                >
                  {copiedSnippet ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      <span className="text-emerald-400">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      Copy snippet
                    </>
                  )}
                </button>
              </div>
              <pre
                key={activeTab}
                className="animate-tab-in font-mono overflow-x-auto p-3.5 text-[11.5px] leading-relaxed text-zinc-200"
              >
                {snippets[activeTab].code}
              </pre>
            </div>
          </div>
        </div>

        <div className="flex justify-end border-t border-zinc-800 bg-zinc-950/60 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-zinc-700 bg-zinc-900 px-4 py-1.5 text-xs font-medium text-zinc-100 transition-colors hover:bg-zinc-800"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
