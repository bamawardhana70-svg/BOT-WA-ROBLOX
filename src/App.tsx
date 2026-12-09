import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Activity,
  History,
  KeyRound,
  LayoutDashboard,
  ListOrdered,
  LogOut,
  Menu,
  Radio,
  ScrollText,
  Settings,
  Shield,
  Users,
  X,
} from 'lucide-react';
import { MotionConfig } from 'motion/react';
import React, { useCallback, useEffect, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OverviewView } from './components/dashboard/OverviewView';
import { UploadHistoryView, UploadQueueView } from './components/dashboard/QueueAndHistoryViews';
import { LogsView, SettingsView } from './components/dashboard/SettingsAndLogsViews';
import { RobloxApiView, UsersView } from './components/dashboard/UsersAndRobloxViews';
import { WhatsappViews } from './components/dashboard/WhatsappViews';
import { auth, logOutFirebase, signInWithGoogle } from './firebase';
import { apiRequest, subscribeDashboardEvents } from './lib/api';
import {
  syncHistoryItemToFirestore,
  syncLibraryItemToFirestore,
  syncSessionToFirestore,
  syncSettingsToFirestore,
} from './lib/firestoreSync';
import type {
  AppSettings,
  BotLogEntry,
  DashboardPage,
  DashboardStateResponse,
  MusicLibraryItem,
  UploadHistoryItem,
  UploadQueueItem,
  WhatsappSessionInfo,
} from './types/dashboard';

const NAV_ITEMS: Array<{ id: DashboardPage; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'connection', label: 'WhatsApp Connection', icon: Radio },
  { id: 'pairing', label: 'Pairing Code', icon: KeyRound },
  { id: 'queue', label: 'Upload Queue', icon: ListOrdered },
  { id: 'history', label: 'Upload History', icon: History },
  { id: 'users', label: 'User Management', icon: Users },
  { id: 'roblox', label: 'Roblox API', icon: Shield },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'logs', label: 'Logs', icon: ScrollText },
];

function DashboardShell() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [page, setPage] = useState<DashboardPage>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [state, setState] = useState<DashboardStateResponse | null>(null);
  const [loadingState, setLoadingState] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const fetchState = useCallback(async () => {
    if (!auth.currentUser) return;
    setLoadingState(true);
    setApiError(null);
    try {
      const snapshot = await apiRequest<DashboardStateResponse>('/api/dashboard/state');
      setState(snapshot);

      // Sync persisted entities into Firestore via authenticated Web Modular SDK
      void syncSessionToFirestore(snapshot.session).catch(() => {});
      void syncSettingsToFirestore(snapshot.settings).catch(() => {});
      for (const h of snapshot.history.slice(0, 15)) {
        void syncHistoryItemToFirestore(h).catch(() => {});
      }
      for (const l of snapshot.library.slice(0, 15)) {
        void syncLibraryItemToFirestore(l).catch(() => {});
      }
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Failed to load dashboard state');
    } finally {
      setLoadingState(false);
    }
  }, []);

  useEffect(() => {
    if (!authReady || !user) return;
    void fetchState();

    let cleanupSse: (() => void) | undefined;
    void subscribeDashboardEvents({
      onState: (snapshot) => {
        setState((prev) => ({
          ...(prev || {}),
          ...(snapshot as DashboardStateResponse),
          system: prev?.system,
        }));
      },
      onSession: (session) => {
        const s = session as WhatsappSessionInfo;
        setState((prev) => (prev ? { ...prev, session: s } : prev));
        void syncSessionToFirestore(s).catch(() => {});
      },
      onQueue: (item) => {
        const q = item as UploadQueueItem;
        setState((prev) => {
          if (!prev) return prev;
          const idx = prev.queues.findIndex((x) => x.id === q.id);
          const nextQueues =
            idx >= 0
              ? prev.queues.map((x) => (x.id === q.id ? q : x))
              : [q, ...prev.queues].slice(0, 100);
          return {
            ...prev,
            queues: nextQueues,
            stats: {
              ...prev.stats,
              activeQueueCount: nextQueues.filter(
                (x) => x.status !== 'SUCCESS' && x.status !== 'FAILED',
              ).length,
            },
          };
        });
      },
      onHistory: (item) => {
        const h = item as UploadHistoryItem;
        void syncHistoryItemToFirestore(h).catch(() => {});
        setState((prev) => {
          if (!prev) return prev;
          const exists = prev.history.some((x) => x.id === h.id);
          const nextHistory = exists
            ? prev.history.map((x) => (x.id === h.id ? h : x))
            : [h, ...prev.history].slice(0, 100);
          return {
            ...prev,
            history: nextHistory,
            stats: {
              ...prev.stats,
              totalUploads: nextHistory.length,
              successUploads: nextHistory.filter((x) => x.status === 'SUCCESS').length,
              failedUploads: nextHistory.filter((x) => x.status === 'FAILED').length,
            },
          };
        });
      },
      onLibrary: (item) => {
        const lib = item as MusicLibraryItem;
        void syncLibraryItemToFirestore(lib).catch(() => {});
        setState((prev) => {
          if (!prev) return prev;
          const exists = prev.library.some((x) => x.id === lib.id);
          const nextLibrary = exists ? prev.library : [lib, ...prev.library];
          return {
            ...prev,
            library: nextLibrary,
            stats: { ...prev.stats, libraryCount: nextLibrary.length },
          };
        });
      },
      onSettings: (settings) => {
        const s = settings as AppSettings;
        void syncSettingsToFirestore(s).catch(() => {});
        setState((prev) => (prev ? { ...prev, settings: s } : prev));
      },
      onLog: (entry) => {
        const l = entry as BotLogEntry;
        setState((prev) =>
          prev ? { ...prev, logs: [l, ...prev.logs].slice(0, 120) } : prev,
        );
      },
    })
      .then((unsub) => {
        cleanupSse = unsub;
      })
      .catch(() => {
        // SSE subscription skipped if unauthorized
      });

    return () => {
      if (cleanupSse) cleanupSse();
    };
  }, [authReady, user, fetchState]);

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google Sign-In failed');
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center">
        <div className="text-sm font-mono text-zinc-400">Initializing BAXDEV Workspace...</div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center p-6">
        <div className="liquid-glass max-w-md w-full rounded-2xl p-8 space-y-6">
          <div className="space-y-2">
            <div className="text-xs font-mono text-[#8cfe00]">BAXDEV · ADMIN CONSOLE</div>
            <h1 className="text-2xl font-semibold text-white">BAXDEV WA MUSIC UPLOADER</h1>
            <p className="text-sm text-zinc-400 leading-relaxed">
              Sign in with your verified Google Admin account to manage WhatsApp Linked Devices (8-digit pairing code), Roblox Open Cloud keys, and multi-link upload queues.
            </p>
          </div>

          {authError && (
            <div className="rounded-lg border border-red-500/30 bg-red-950/30 px-3.5 py-2.5 text-xs text-red-200">
              {authError}
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleSignIn()}
            className="w-full py-3 px-4 rounded-xl bg-[#8cfe00] text-black text-sm font-semibold hover:bg-[#a0ff33] transition-colors"
          >
            Sign in with Google
          </button>

          <p className="text-xs text-zinc-500 text-center">
            Protected by Firebase Authentication &amp; Firestore Security Rules.
          </p>
        </div>
      </div>
    );
  }

  const activeNavLabel = NAV_ITEMS.find((n) => n.id === page)?.label || 'Overview';

  return (
    <div className="min-h-screen bg-black text-white flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex w-[260px] shrink-0 flex-col border-r border-white/10 bg-zinc-950/70 backdrop-blur-xl">
        <div className="h-16 px-6 flex items-center border-b border-white/10">
          <span className="text-base font-bold tracking-tight text-white whitespace-nowrap">
            BAXDEV <span className="text-[#8cfe00]">UPLOADER</span>
          </span>
        </div>

        <nav className="flex-1 p-4 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = page === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setPage(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#8cfe00] text-black font-semibold'
                    : 'text-zinc-400 hover:text-white hover:bg-white/5'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-white/10 space-y-3">
          <div className="px-2 space-y-0.5">
            <div className="text-xs font-medium text-white truncate">{user.displayName || 'Admin'}</div>
            <div className="text-xs text-zinc-500 truncate">{user.email}</div>
          </div>
          <button
            type="button"
            onClick={() => void logOutFirebase()}
            className="w-full flex items-center gap-2 px-3.5 py-2 rounded-lg border border-white/10 bg-white/5 text-xs font-medium text-zinc-300 hover:bg-white/10 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/80"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-64 bg-zinc-950 border-r border-white/10 flex flex-col">
            <div className="h-16 px-5 flex items-center justify-between border-b border-white/10">
              <span className="text-sm font-bold text-white">
                BAXDEV <span className="text-[#8cfe00]">UPLOADER</span>
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-zinc-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = page === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setPage(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium ${
                      active
                        ? 'bg-[#8cfe00] text-black font-semibold'
                        : 'text-zinc-400 hover:text-white hover:bg-white/5'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-white/10">
              <button
                type="button"
                onClick={() => void logOutFirebase()}
                className="w-full flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-xs text-zinc-300"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 px-4 md:px-8 border-b border-white/10 flex items-center justify-between gap-4 bg-black/60 backdrop-blur-md sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-white/10 text-zinc-300 hover:text-white"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-zinc-500">BAXDEV</span>
              <span className="text-zinc-600">/</span>
              <span className="font-medium text-white truncate">{activeNavLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <div className="hidden sm:flex items-center gap-2 text-xs font-mono text-zinc-300">
              <Activity
                className={`w-3.5 h-3.5 ${
                  state?.session.status === 'CONNECTED' ? 'text-[#8cfe00]' : 'text-zinc-500'
                }`}
              />
              <span>WA: {state?.session.status || 'LOADING'}</span>
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 md:p-8 max-w-7xl w-full mx-auto">
          {apiError && (
            <div className="mb-6 rounded-xl border border-red-500/30 bg-red-950/30 px-4 py-3 text-sm text-red-200 flex items-center justify-between gap-4">
              <span>{apiError}</span>
              <button
                type="button"
                onClick={() => void fetchState()}
                className="px-3 py-1 rounded bg-white/10 text-xs font-medium text-white hover:bg-white/20 shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          {!state && loadingState ? (
            <div className="space-y-4">
              <div className="h-24 rounded-2xl bg-white/5 animate-pulse" />
              <div className="h-64 rounded-2xl bg-white/5 animate-pulse" />
            </div>
          ) : state ? (
            <>
              {page === 'overview' && (
                <OverviewView data={state} onNavigate={setPage} onRefresh={fetchState} />
              )}
              {(page === 'connection' || page === 'pairing') && (
                <WhatsappViews
                  mode={page}
                  session={state.session}
                  onSessionUpdated={(session) =>
                    setState((prev) => (prev ? { ...prev, session } : prev))
                  }
                />
              )}
              {page === 'queue' && (
                <UploadQueueView
                  users={state.users}
                  queues={state.queues}
                  onRefresh={fetchState}
                />
              )}
              {page === 'history' && <UploadHistoryView history={state.history} />}
              {page === 'users' && (
                <UsersView users={state.users} library={state.library} onRefresh={fetchState} />
              )}
              {page === 'roblox' && <RobloxApiView users={state.users} />}
              {page === 'settings' && (
                <SettingsView
                  settings={state.settings}
                  system={state.system}
                  onUpdated={(settings) =>
                    setState((prev) => (prev ? { ...prev, settings } : prev))
                  }
                />
              )}
              {page === 'logs' && (
                <LogsView
                  logs={state.logs}
                  onClear={async () => {
                    await apiRequest('/api/logs', { method: 'DELETE' });
                    await fetchState();
                  }}
                />
              )}
            </>
          ) : (
            <div className="liquid-glass rounded-2xl p-8 text-center space-y-3">
              <p className="text-sm text-zinc-400">
                Could not load backend state. Ensure you signed in with the configured admin account.
              </p>
              <button
                type="button"
                onClick={() => void fetchState()}
                className="px-4 py-2 rounded-lg bg-[#8cfe00] text-black text-sm font-semibold"
              >
                Retry Connection
              </button>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <MotionConfig reducedMotion="user">
        <DashboardShell />
      </MotionConfig>
    </ErrorBoundary>
  );
}
