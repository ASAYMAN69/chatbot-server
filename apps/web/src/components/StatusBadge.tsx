import type { ApiKeyStatus } from '@chatbot/shared';
import { cn } from '../utils/format';

export function KeyStatusBadge({ status }: { status: ApiKeyStatus | 'deleted' }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize',
        status === 'live' && 'border-emerald-500/25 bg-emerald-500/10 text-emerald-400',
        status === 'paused' && 'border-amber-500/25 bg-amber-500/10 text-amber-400',
        status === 'revoked' && 'border-rose-500/25 bg-rose-500/10 text-rose-400',
        status === 'deleted' && 'border-zinc-700 bg-zinc-800/70 text-zinc-400'
      )}
    >
      <span
        className={cn(
          'h-1.5 w-1.5 rounded-full',
          status === 'live' && 'bg-emerald-400',
          status === 'paused' && 'bg-amber-400',
          status === 'revoked' && 'bg-rose-400',
          status === 'deleted' && 'bg-zinc-500'
        )}
      />
      {status}
    </span>
  );
}

export function HttpStatusPill({ code }: { code: number }) {
  const is2xx = code >= 200 && code < 300;
  const is4xx = code >= 400 && code < 500;
  const is5xx = code >= 500;

  return (
    <span
      className={cn(
        'font-mono-num inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium',
        is2xx && 'border-emerald-500/25 bg-emerald-500/10 text-emerald-400',
        is4xx && 'border-amber-500/25 bg-amber-500/10 text-amber-400',
        is5xx && 'border-rose-500/30 bg-rose-500/10 text-rose-400',
        !is2xx && !is4xx && !is5xx && 'border-zinc-700 bg-zinc-800/70 text-zinc-300'
      )}
    >
      {code}
    </span>
  );
}

export function EndpointPill({ endpoint }: { endpoint: string }) {
  return (
    <span
      className={cn(
        'font-mono inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] whitespace-nowrap',
        endpoint.includes('/messages') && 'border-zinc-700/80 bg-zinc-900 text-zinc-200',
        endpoint.includes('/chat') && 'border-sky-500/25 bg-sky-500/10 text-sky-300',
        endpoint.includes('/models') && 'border-zinc-700/60 bg-zinc-900/70 text-zinc-400',
        !endpoint.includes('/messages') &&
          !endpoint.includes('/chat') &&
          !endpoint.includes('/models') &&
          'border-zinc-800 bg-zinc-900 text-zinc-300'
      )}
    >
      {endpoint}
    </span>
  );
}
