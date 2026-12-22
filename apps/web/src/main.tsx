import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity } from 'lucide-react';
import type { ApiRequestDetail } from '@chatbot/shared';
import { ADMIN_BASE_PATH } from '@chatbot/shared';
import './index.css';
import { api, setUnauthorizedHandler } from './api/client';
import { ToastProvider } from './components/Toast';
import { AppShell, type NavTab } from './components/AppShell';
import { LogInspectorDrawer } from './components/LogInspectorDrawer';
import { RealtimeProvider } from './realtime';
import { installPointerTracking } from './utils/motion';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';
import { ApiKeysPage } from './pages/ApiKeysPage';
import { RequestsLogPage } from './pages/RequestsLogPage';
import { SettingsPage } from './pages/SettingsPage';

const ADMIN_PAGES: NavTab[] = ['overview', 'keys', 'logs', 'settings'];

function currentPage(): NavTab {
  const raw = document.body.dataset.page;
  return ADMIN_PAGES.includes(raw as NavTab) ? (raw as NavTab) : 'overview';
}

function loginRedirectTarget(): string {
  const next = new URLSearchParams(window.location.search).get('next');
  if (next && next.startsWith('/') && !next.startsWith('//')) {
    return next;
  }
  return `${ADMIN_BASE_PATH}/overview`;
}

function LoginEntry() {
  return <LoginPage onLogin={() => window.location.assign(loginRedirectTarget())} />;
}

function ConsolePage({ page }: { page: NavTab }) {
  const [authed, setAuthed] = useState(false);
  const [authChecking, setAuthChecking] = useState(true);
  const [inspector, setInspector] = useState<{
    logId: string | null;
    initialLog?: ApiRequestDetail | null;
  }>({ logId: null });

  useEffect(() => {
    setUnauthorizedHandler(() => {
      const next = encodeURIComponent(window.location.pathname + window.location.search);
      window.location.assign(`${ADMIN_BASE_PATH}/login?next=${next}`);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .me()
      .then(() => {
        if (!cancelled) setAuthed(true);
      })
      .catch(() => {
        if (!cancelled) {
          const next = encodeURIComponent(window.location.pathname + window.location.search);
          window.location.replace(`${ADMIN_BASE_PATH}/login?next=${next}`);
        }
      })
      .finally(() => {
        if (!cancelled) setAuthChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Clear local session regardless
    }
    window.location.assign(`${ADMIN_BASE_PATH}/login`);
  }, []);

  const navigateLogs = useCallback((apiKeyId?: string) => {
    window.location.assign(apiKeyId ? `${ADMIN_BASE_PATH}/logs?apiKeyId=${encodeURIComponent(apiKeyId)}` : `${ADMIN_BASE_PATH}/logs`);
  }, []);

  const navigateKeys = useCallback(() => {
    window.location.assign(`${ADMIN_BASE_PATH}/keys`);
  }, []);

  const openLogById = useCallback((logId: string) => {
    setInspector({ logId, initialLog: null });
  }, []);

  if (authChecking) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-950 text-zinc-400">
        <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-800 bg-[#111114]">
          <Activity className="h-4 w-4 animate-pulse text-emerald-400" />
        </div>
        <span className="text-xs text-zinc-500">Connecting to Gateway CRM…</span>
      </div>
    );
  }

  if (!authed) {
    return null;
  }

  const initialApiKeyId = new URLSearchParams(window.location.search).get('apiKeyId') ?? '';

  return (
    <>
      <AppShell page={page} onLogout={() => void handleLogout()}>
        {page === 'overview' && (
          <OverviewPage
            onOpenLog={openLogById}
            onNavigateLogs={navigateLogs}
            onNavigateKeys={navigateKeys}
          />
        )}
        {page === 'keys' && <ApiKeysPage onNavigateLogs={navigateLogs} />}
        {page === 'logs' && (
          <RequestsLogPage initialApiKeyId={initialApiKeyId} onOpenLog={openLogById} />
        )}
        {page === 'settings' && <SettingsPage />}
      </AppShell>
      <LogInspectorDrawer
        logId={inspector.logId}
        initialLog={inspector.initialLog}
        onClose={() => setInspector({ logId: null })}
      />
    </>
  );
}

function Root() {
  if (document.body.dataset.page === 'login') {
    return <LoginEntry />;
  }
  return (
    <ToastProvider>
      <RealtimeProvider>
        <ConsolePage page={currentPage()} />
      </RealtimeProvider>
    </ToastProvider>
  );
}

installPointerTracking();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>
);
