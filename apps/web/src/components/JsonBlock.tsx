import { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { cn, copyToClipboard } from '../utils/format';
import { useToast } from './Toast';

interface JsonBlockProps {
  data: unknown;
  title?: string;
  maxHeightClass?: string;
  className?: string;
}

interface HighlightToken {
  type: 'key' | 'string' | 'number' | 'boolean' | 'null' | 'plain';
  text: string;
}

const TOKEN_RE =
  /("(?:\\u[\da-fA-F]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g;

function tokenizeJson(raw: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  TOKEN_RE.lastIndex = 0;

  while ((match = TOKEN_RE.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'plain', text: raw.slice(lastIndex, match.index) });
    }
    const text = match[0];
    if (text.startsWith('"')) {
      if (text.endsWith(':')) {
        tokens.push({ type: 'key', text: text.slice(0, -1) });
        tokens.push({ type: 'plain', text: ':' });
      } else {
        tokens.push({ type: 'string', text });
      }
    } else if (text === 'true' || text === 'false') {
      tokens.push({ type: 'boolean', text });
    } else if (text === 'null') {
      tokens.push({ type: 'null', text });
    } else {
      tokens.push({ type: 'number', text });
    }
    lastIndex = match.index + text.length;
  }

  if (lastIndex < raw.length) {
    tokens.push({ type: 'plain', text: raw.slice(lastIndex) });
  }
  return tokens;
}

export function JsonBlock({
  data,
  title,
  maxHeightClass = 'max-h-[480px]',
  className,
}: JsonBlockProps) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);

  const raw = useMemo(() => {
    try {
      return JSON.stringify(data, null, 2) ?? 'null';
    } catch {
      return String(data);
    }
  }, [data]);

  const tokens = useMemo(() => {
    if (raw.length > 60_000) {
      return null;
    }
    return tokenizeJson(raw);
  }, [raw]);

  async function handleCopy() {
    const ok = await copyToClipboard(raw);
    if (ok) {
      setCopied(true);
      toast.success('Copied JSON to clipboard');
      window.setTimeout(() => setCopied(false), 1600);
    } else {
      toast.error('Failed to copy JSON');
    }
  }

  return (
    <div className={cn('overflow-hidden rounded-lg border border-zinc-800 bg-[#0b0b0e]', className)}>
      <div className="flex items-center justify-between border-b border-zinc-800/90 bg-zinc-900/50 px-3 py-1.5">
        <span className="font-mono text-[11px] text-zinc-400">{title ?? 'JSON'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              <span className="text-emerald-400">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre
        className={cn(
          'font-mono overflow-auto p-3 text-[12px] leading-relaxed text-zinc-300',
          maxHeightClass
        )}
      >
        {tokens ? (
          tokens.map((tok, idx) => {
            if (tok.type === 'key') {
              return (
                <span key={idx} className="text-zinc-100">
                  {tok.text}
                </span>
              );
            }
            if (tok.type === 'string') {
              return (
                <span key={idx} className="text-emerald-300/90">
                  {tok.text}
                </span>
              );
            }
            if (tok.type === 'number') {
              return (
                <span key={idx} className="text-amber-300/90">
                  {tok.text}
                </span>
              );
            }
            if (tok.type === 'boolean') {
              return (
                <span key={idx} className="text-sky-300/90">
                  {tok.text}
                </span>
              );
            }
            if (tok.type === 'null') {
              return (
                <span key={idx} className="text-zinc-500">
                  {tok.text}
                </span>
              );
            }
            return <span key={idx}>{tok.text}</span>;
          })
        ) : (
          <span>{raw}</span>
        )}
      </pre>
    </div>
  );
}
