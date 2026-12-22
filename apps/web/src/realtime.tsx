import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ADMIN_BASE_PATH } from '@chatbot/shared';

export type RealtimeEvent = 'requests_updated' | 'keys_updated';
type InternalEvent = RealtimeEvent | 'sync';

export type RealtimeStatus = 'connecting' | 'live' | 'offline';

type Subscriber = (event: InternalEvent) => void;

interface RealtimeContextValue {
  status: RealtimeStatus;
  subscribe: (handler: Subscriber) => () => void;
}

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

function realtimeUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}${ADMIN_BASE_PATH}/ws`;
}

export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<RealtimeStatus>('connecting');
  const subscribersRef = useRef(new Set<Subscriber>());

  const emit = useCallback((event: InternalEvent) => {
    for (const handler of [...subscribersRef.current]) {
      try {
        handler(event);
      } catch {
        // A broken subscriber must not take down the socket loop.
      }
    }
  }, []);

  const subscribe = useCallback((handler: Subscriber) => {
    subscribersRef.current.add(handler);
    return () => {
      subscribersRef.current.delete(handler);
    };
  }, []);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let closed = false;
    let retry = 0;
    let reconnectTimer: number | undefined;
    let everConnected = false;

    const connect = () => {
      if (closed) return;
      reconnectTimer = undefined;
      setStatus((prev) => (prev === 'live' ? prev : 'connecting'));

      const ws = new WebSocket(realtimeUrl());
      socket = ws;

      ws.onopen = () => {
        if (socket !== ws) return;
        retry = 0;
        setStatus('live');
        if (everConnected) {
          emit('sync');
        }
        everConnected = true;
      };

      ws.onmessage = (message) => {
        if (socket !== ws) return;
        try {
          const payload = JSON.parse(String(message.data)) as { type?: string };
          if (payload.type === 'requests_updated' || payload.type === 'keys_updated') {
            emit(payload.type);
          }
        } catch {
          // Ignore malformed frames.
        }
      };

      ws.onclose = () => {
        if (closed || socket !== ws) return;
        setStatus('offline');
        const delay = Math.min(1000 * 2 ** Math.min(retry, 4), 15_000);
        retry += 1;
        reconnectTimer = window.setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      if (socket && socket.readyState === WebSocket.OPEN) {
        emit('sync');
      } else if (!closed && reconnectTimer === undefined) {
        connect();
      }
    };

    connect();
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      closed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (reconnectTimer !== undefined) {
        window.clearTimeout(reconnectTimer);
      }
      socket?.close();
      setStatus('offline');
    };
  }, [emit]);

  const value = useMemo<RealtimeContextValue>(
    () => ({ status, subscribe }),
    [status, subscribe],
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

function useRealtimeContext(): RealtimeContextValue {
  const ctx = useContext(RealtimeContext);
  if (!ctx) {
    throw new Error('Realtime hooks must be used within a RealtimeProvider');
  }
  return ctx;
}

export function useRealtimeStatus(): RealtimeStatus {
  return useRealtimeContext().status;
}

/**
 * Debounced refetch on realtime events. Falls back to a slow poll while the
 * websocket is not live so the console still stays fresh during reconnects.
 */
export function useLiveRefresh(
  callback: () => void,
  debounceMs = 350,
  fallbackMs = 15_000,
): void {
  const { status, subscribe } = useRealtimeContext();
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const unsubscribe = subscribe(() => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        callbackRef.current();
      }, debounceMs);
    });
    return () => {
      unsubscribe();
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, [subscribe, debounceMs]);

  useEffect(() => {
    if (status === 'live') return;
    const id = window.setInterval(() => {
      if (!document.hidden) {
        callbackRef.current();
      }
    }, fallbackMs);
    return () => window.clearInterval(id);
  }, [status, fallbackMs]);
}
