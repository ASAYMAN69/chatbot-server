import { useCallback, useEffect, useState } from 'react';
import { Activity } from 'lucide-react';
import type { AdminUser, ApiRequestDetail } from '@chatbot/shared';
import { api, setUnauthorizedHandler } from './api/client';
import { ToastProvider, useToast } from './components/Toast';
import { AppShell, type NavTab } from './components/AppShell';
import { LogInspectorDrawer } from './components/LogInspectorDrawer';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';
import { ApiKeysPage } from './pages/ApiKeysPage';
import { RequestsLogPage } from './pages/RequestsLogPage';
import { ConversationsPage } from './pages/ConversationsPage';
import { EndUsersPage } from './pages/EndUsersPage';
import { SettingsPage } from './pages/SettingsPage';

interface InspectorState {
  logId: string | null;
  initialLog?: ApiRequestDetail | null;
}

function ConsoleApp() {
  const toast = useToast();
  const [admin, setAdmin] = useState<AdminUser | null>(null);
  const [authChecking, setAuthChecking] = useState(true);

  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [logsApiKeyFilter, setLogsApiKeyFilter] = useState('');
  const [convFilter, setConvFilter] = useState<{
    conversationId?: string | null;
    endUserId?: string;
    endUserLabel?: string;
    apiKeyId?: string;
  }>({});
  const [inspector, setInspector] = useState<InspectorState>({ logId: null });

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAdmin(null);
      setInspector({ logId: null });
      toast.info('Session expired. Please sign in again.');
    });
    return () => setUnauthorizedHandler(null);
  }, [toast]);

  useEffect(() => {
    let cancelled = false;
    api
      .me()
      .then((res) => {
        if (!cancelled) setAdmin(res.admin);
      })
      .catch(() => {
        if (!cancelled) setAdmin(null);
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
    setAdmin(null);
    setInspector({ logId: null });
    setActiveTab('overview');
    toast.success('Signed out');
  }, [toast]);

  const navigateLogs = useCallback((apiKeyId?: string) => {
    setLogsApiKeyFilter(apiKeyId ?? '');
    setActiveTab('logs');
  }, []);

  const navigateConversation = useCallback((conversationId: string) => {
    setInspector({ logId: null });
    setConvFilter({ conversationId });
    setActiveTab('conversations');
  }, []);

  const navigateUserConversations = useCallback(
    (user: { id: string; label: string; apiKeyId: string }) => {
      setConvFilter({
        conversationId: null,
        endUserId: user.id,
        endUserLabel: user.label,
        apiKeyId: user.apiKeyId,
      });
      setActiveTab('conversations');
    },
    []
  );

  const openLogById = useCallback((logId: string) => {
    setInspector({ logId, initialLog: null });
  }, []);

  const openLogDetail = useCallback((log: ApiRequestDetail) => {
    setInspector({ logId: log.id, initialLog: log });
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

  if (!admin) {
    return <LoginPage onLogin={(user) => setAdmin(user)} />;
  }

  return (
    <>
      <AppShell
        activeTab={activeTab}
        onSelectTab={(tab) => {
          setActiveTab(tab);
          if (tab === 'logs' && activeTab !== 'logs') {
            setLogsApiKeyFilter('');
          }
          if (tab === 'conversations' && activeTab !== 'conversations') {
            setConvFilter({});
          }
        }}
        admin={admin}
        onLogout={() => void handleLogout()}
      >
        {activeTab === 'overview' && (
          <OverviewPage
            onOpenLog={openLogById}
            onNavigateLogs={navigateLogs}
            onNavigateKeys={() => setActiveTab('keys')}
            onNavigateConversations={() => {
              setConvFilter({});
              setActiveTab('conversations');
            }}
            onNavigateUsers={() => setActiveTab('users')}
          />
        )}

        {activeTab === 'keys' && <ApiKeysPage onNavigateLogs={navigateLogs} />}

        {activeTab === 'logs' && (
          <RequestsLogPage initialApiKeyId={logsApiKeyFilter} onOpenLog={openLogById} />
        )}

        {activeTab === 'conversations' && (
          <ConversationsPage
            initialConversationId={convFilter.conversationId}
            initialEndUserId={convFilter.endUserId}
            initialEndUserLabel={convFilter.endUserLabel}
            initialApiKeyId={convFilter.apiKeyId}
            onInspectLog={openLogDetail}
          />
        )}

        {activeTab === 'users' && (
          <EndUsersPage onViewConversations={navigateUserConversations} />
        )}

        {activeTab === 'settings' && <SettingsPage />}
      </AppShell>

      <LogInspectorDrawer
        logId={inspector.logId}
        initialLog={inspector.initialLog}
        onClose={() => setInspector({ logId: null })}
        onOpenConversation={navigateConversation}
      />
    </>
  );
}

export function App() {
  return (
    <ToastProvider>
      <ConsoleApp />
    </ToastProvider>
  );
}
