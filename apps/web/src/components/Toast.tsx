import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';
import { cn } from '../utils/format';

type ToastVariant = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  message: string;
  variant: ToastVariant;
  leaving?: boolean;
}

interface ToastContextValue {
  push: (message: string, variant?: ToastVariant) => void;
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextIdRef = useRef(1);

  const remove = useCallback((id: number) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const dismiss = useCallback(
    (id: number) => {
      setToasts((prev) =>
        prev.map((item) => (item.id === id ? { ...item, leaving: true } : item)),
      );
      window.setTimeout(() => remove(id), 170);
    },
    [remove],
  );

  const push = useCallback(
    (message: string, variant: ToastVariant = 'info') => {
      const id = nextIdRef.current++;
      setToasts((prev) => [...prev.slice(-4), { id, message, variant }]);
      window.setTimeout(() => {
        dismiss(id);
      }, 3200);
    },
    [dismiss],
  );

  const value = useMemo<ToastContextValue>(
    () => ({
      push,
      success: (message) => push(message, 'success'),
      error: (message) => push(message, 'error'),
      info: (message) => push(message, 'info'),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-full max-w-xs flex-col gap-2"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            role="status"
            data-leaving={toast.leaving || undefined}
            className={cn(
              'toast-item pointer-events-auto flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-xs shadow-xl backdrop-blur-sm',
              toast.variant === 'success' && 'border-emerald-500/30 bg-zinc-950/95 text-emerald-200',
              toast.variant === 'error' && 'border-rose-500/35 bg-zinc-950/95 text-rose-200',
              toast.variant === 'info' && 'border-zinc-700 bg-zinc-950/95 text-zinc-200',
            )}
          >
            {toast.variant === 'success' && (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
            )}
            {toast.variant === 'error' && (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
            )}
            {toast.variant === 'info' && (
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400" />
            )}
            <span className="flex-1 leading-relaxed">{toast.message}</span>
            <button
              type="button"
              onClick={() => dismiss(toast.id)}
              aria-label="Dismiss notification"
              className="text-zinc-500 transition-colors hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return ctx;
}
