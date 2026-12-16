import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Activity,
  Cloud,
  CloudOff,
  History,
  KeyRound,
  LayoutDashboard,
  ListOrdered,
  Lock,
  LogOut,
  Menu,
  Radio,
  ScrollText,
  Send,
  Settings,
  Shield,
  Users,
  X,
} from 'lucide-react';
import { MotionConfig } from 'motion/react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OverviewView } from './components/dashboard/OverviewView';
import { UploadHistoryView, UploadQueueView } from './components/dashboard/QueueAndHistoryViews';
import { LogsView, SettingsView } from './components/dashboard/SettingsAndLogsViews';
import { TelegramView } from './components/dashboard/TelegramView';
import { RobloxApiView, UsersView } from './components/dashboard/UsersAndRobloxViews';
import { WhatsappViews } from './components/dashboard/WhatsappViews';
import { auth, logOutFirebase, signInWithGoogle } from './firebase';
import {
  apiRequest,
  clearOperatorSession,
  PasscodeRequiredError,
  subscribeDashboardEvents,
  unlockOperatorWithPasscode,
} from './lib/api';
import {
  loadFullFirestoreBackup,
  syncBannedUsersToFirestore,
  syncHistoryItemToFirestore,
  syncLibraryItemToFirestore,
  syncSessionToFirestore,
  syncSettingsToFirestore,
  syncVaultChunksToFirestore,
  syncVipUsersToFirestore,
  syncWhatsappUsersToFirestore,
} from './lib/firestoreSync';
import {
  loadEncryptedBrowserBackup,
  saveEncryptedBrowserBackup,
} from './lib/localBackup';
import type {
  AppSettings,
  BotLogEntry,
  DashboardPage,
  DashboardStateResponse,
  MusicLibraryItem,
  TelegramSessionInfo,
  UploadHistoryItem,
  UploadQueueItem,
  WhatsappSessionInfo,
  WhatsappUserRecord,
} from './types/dashboard';

const NAV_ITEMS: Array<{ id: DashboardPage; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'connection', label: 'WhatsApp Connection', icon: Radio },
  { id: 'pairing', label: 'Pairing Code', icon: KeyRound },
  { id: 'telegram', label: 'Telegram Bot', icon: Send },
  { id: 'queue', label: 'Upload Queue', icon: ListOrdered },
  { id: 'history', label: 'Upload History', icon: History },
  { id: 'users', label: 'User Management', icon: Users },
  { id: 'roblox', label: 'Roblox API', icon: Shield },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'logs', label: 'Logs', icon: ScrollText },
];

function DashboardShell() {
  const [passcodeNeeded, setPasscodeNeeded] = useState(false);
  const [passcode, setPasscode] = useState('');
  const [passcodeError, setPasscodeError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [passcodeConfigured, setPasscodeConfigured] = useState(false);

  const [cloudUser, setCloudUser] = useState<User | null>(auth.currentUser);
  const [cloudAuthBusy, setCloudAuthBusy] = useState(false);
  const [cloudAuthNotice, setCloudAuthNotice] = useState<string | null>(null);

  const [page, setPage] = useState<DashboardPage>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [state, setState] = useState<DashboardStateResponse | null>(null);
  const [loadingState, setLoadingState] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const restoredOnceRef = useRef(false);
  const browserRestoredOnceRef = useRef(false);
  const browserBackupTimerRef = useRef<number | null>(null);

  const scheduleBrowserBackupSave = useCallback(() => {
    if (browserBackupTimerRef.current !== null) {
      window.clearTimeout(browserBackupTimerRef.current);
    }
    browserBackupTimerRef.current = window.setTimeout(() => {
      browserBackupTimerRef.current = null;
      void apiRequest<{
        ok: boolean;
        isEmpty: boolean;
        encryptedSnapshot: string;
        updatedAt: string;
      }>('/api/state/snapshot-encrypted')
        .then((snap) => {
          if (!snap.isEmpty && snap.encryptedSnapshot) {
            return saveEncryptedBrowserBackup({
              encryptedSnapshot: snap.encryptedSnapshot,
              updatedAt: snap.updatedAt,
            });
          }
          return undefined;
        })
        .catch(() => {});
    }, 600);
  }, []);

  const syncSnapshotToFirestore = useCallback(async (snapshot: DashboardStateResponse) => {
    if (!auth.currentUser?.emailVerified) return;
    void syncSessionToFirestore(snapshot.session).catch(() => {});
    void syncSettingsToFirestore(snapshot.settings).catch(() => {});
    if (Array.isArray(snapshot.vipUsers)) {
      void syncVipUsersToFirestore(snapshot.vipUsers).catch(() => {});
    }
    if (Array.isArray(snapshot.bannedPhones)) {
      void syncBannedUsersToFirestore(snapshot.bannedPhones).catch(() => {});
    }
    for (const h of snapshot.history.slice(0, 15)) {
      void syncHistoryItemToFirestore(h).catch(() => {});
    }
    for (const l of snapshot.library.slice(0, 15)) {
      void syncLibraryItemToFirestore(l).catch(() => {});
    }
    try {
      const backup = await apiRequest<{
        isEmpty?: boolean;
        users: Array<WhatsappUserRecord & { encryptedApiKey?: string }>;
        encryptedVaultPayload?: string;
        vaultChecksum?: string;
      }>('/api/state/backup');
      if (Array.isArray(backup.users) && backup.users.length > 0) {
        void syncWhatsappUsersToFirestore(backup.users).catch(() => {});
      }
      if (!backup.isEmpty && backup.encryptedVaultPayload && backup.vaultChecksum) {
        void syncVaultChunksToFirestore(
          backup.encryptedVaultPayload,
          backup.vaultChecksum,
        ).catch(() => {});
      }
    } catch {
      // ignore backup fetch errors
    }
  }, []);

  const fetchState = useCallback(async () => {
    setLoadingState(true);
    setApiError(null);
    try {
      // 1) If signed in with Google/Firebase, ensure backend has Firebase token & restore Firestore backup
      if (!restoredOnceRef.current && auth.currentUser?.emailVerified) {
        restoredOnceRef.current = true;
        try {
          await apiRequest('/api/auth/firebase-sync', { method: 'POST' });
        } catch {
          // ignore
        }
        try {
          const fsBackup = await loadFullFirestoreBackup();
          if (
            fsBackup.vipUsers.length > 0 ||
            fsBackup.users.length > 0 ||
            fsBackup.history.length > 0 ||
            fsBackup.library.length > 0 ||
            fsBackup.bannedPhones.length > 0 ||
            Boolean(fsBackup.encryptedVaultPayload)
          ) {
            await apiRequest('/api/state/restore', {
              method: 'POST',
              body: JSON.stringify(fsBackup),
            });
          }
        } catch {
          // Non-fatal if Firestore is empty or unreachable on first boot
        }
      }

      let snapshot = await apiRequest<DashboardStateResponse>('/api/dashboard/state');

      // 2) Zero-login automatic browser IndexedDB/localStorage encrypted restore if container woke up empty
      if (!browserRestoredOnceRef.current && snapshot.system?.vaultEmpty) {
        browserRestoredOnceRef.current = true;
        try {
          const localSnap = await loadEncryptedBrowserBackup();
          if (localSnap?.encryptedSnapshot) {
            const restored = await apiRequest<{ ok: boolean; restored: number }>(
              '/api/state/restore-encrypted',
              {
                method: 'POST',
                body: JSON.stringify({ encryptedSnapshot: localSnap.encryptedSnapshot }),
              },
            );
            if (restored.restored > 0) {
              snapshot = await apiRequest<DashboardStateResponse>('/api/dashboard/state');
            }
          }
        } catch {
          // ignore browser backup restore failures (e.g. key rotation)
        }
      }

      setPasscodeNeeded(false);
      setState(snapshot);

      if (!snapshot.system?.vaultEmpty) {
        scheduleBrowserBackupSave();
      }
      await syncSnapshotToFirestore(snapshot);
    } catch (err) {
      if (err instanceof PasscodeRequiredError) {
        setPasscodeNeeded(true);
        setPasscodeConfigured(true);
      } else {
        setApiError(err instanceof Error ? err.message : 'Failed to load dashboard state');
      }
    } finally {
      setLoadingState(false);
    }
  }, [scheduleBrowserBackupSave, syncSnapshotToFirestore]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setCloudUser(user);
      if (user?.emailVerified) {
        restoredOnceRef.current = false;
        void apiRequest('/api/auth/firebase-sync', { method: 'POST' })
          .then(() => fetchState())
          .catch(() => {});
      }
    });
    return unsub;
  }, [fetchState]);

  useEffect(() => {
    if (!cloudUser?.emailVerified) return;
    const timer = window.setInterval(() => {
      void apiRequest('/api/auth/firebase-sync', { method: 'POST' }).catch(() => {});
    }, 30 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [cloudUser]);

  useEffect(() => {
    if (passcodeNeeded) return;
    void fetchState();

    let cleanupSse: (() => void) | undefined;
    void subscribeDashboardEvents({
      onState: (snapshot) => {
        const nextSnap = snapshot as DashboardStateResponse;
        setState((prev) => ({
          ...(prev || {}),
          ...nextSnap,
          system: prev?.system,
        }));
        scheduleBrowserBackupSave();
        void syncSnapshotToFirestore(nextSnap);
      },
      onSession: (session) => {
        const s = session as WhatsappSessionInfo;
        setState((prev) => {
          if (
            prev &&
            (s.status === 'DISCONNECTED' ||
              s.status === 'RECONNECTING' ||
              s.status === 'LOGGED_OUT' ||
              s.status === 'CONNECTED')
          ) {
            scheduleBrowserBackupSave();
            void syncSnapshotToFirestore({ ...prev, session: s });
          }
          return prev ? { ...prev, session: s } : prev;
        });
        void syncSessionToFirestore(s).catch(() => {});
      },
      onTelegram: (tg) => {
        const t = tg as TelegramSessionInfo;
        setState((prev) => (prev ? { ...prev, telegram: t } : prev));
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
        scheduleBrowserBackupSave();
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
        scheduleBrowserBackupSave();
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
        scheduleBrowserBackupSave();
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
  }, [passcodeNeeded, fetchState, scheduleBrowserBackupSave, syncSnapshotToFirestore]);

  const handleConnectGoogleCloudSave = async () => {
    setCloudAuthBusy(true);
    setCloudAuthNotice(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setCloudAuthNotice(
        err instanceof Error ? err.message : 'Gagal menghubungkan akun Google',
      );
    } finally {
      setCloudAuthBusy(false);
    }
  };

  const handleDisconnectGoogleCloudSave = async () => {
    setCloudAuthBusy(true);
    try {
      await logOutFirebase();
    } finally {
      setCloudAuthBusy(false);
    }
  };

  const handleUnlockPasscode = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasscodeError(null);
    setUnlocking(true);
    try {
      await unlockOperatorWithPasscode(passcode);
      setPasscode('');
      setPasscodeNeeded(false);
      await fetchState();
    } catch (err) {
      setPasscodeError(err instanceof Error ? err.message : 'Passcode invalid');
    } finally {
      setUnlocking(false);
    }
  };

  if (passcodeNeeded) {
    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center p-6">
        <form
          onSubmit={(e) => void handleUnlockPasscode(e)}
          className="liquid-glass max-w-md w-full rounded-2xl p-8 space-y-5"
        >
          <div className="space-y-2">
            <div className="text-xs font-mono text-[#8cfe00]">BAXDEV · ADMIN CONSOLE</div>
            <h1 className="text-2xl font-semibold text-white">BAXDEV WA MUSIC UPLOADER</h1>
            <p className="text-sm text-zinc-400">
              Enter your operator passcode to unlock the dashboard.
            </p>
          </div>

          {passcodeError && (
            <div className="rounded-lg border border-red-500/30 bg-red-950/30 px-3.5 py-2.5 text-xs text-red-200">
              {passcodeError}
            </div>
          )}

          <input
            type="password"
            required
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            placeholder="Admin passcode"
            className="w-full rounded-xl bg-black/70 border border-white/15 px-4 py-3 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
          />

          <button
            type="submit"
            disabled={unlocking}
            className="w-full py-3 px-4 rounded-xl bg-[#8cfe00] text-black text-sm font-semibold hover:bg-[#a0ff33] disabled:opacity-50 transition-colors"
          >
            {unlocking ? 'Unlocking...' : 'Unlock Console'}
          </button>
        </form>
      </div>
    );
  }

  const activeNavLabel = NAV_ITEMS.find((n) => n.id === page)?.label || 'Overview';
  const cloudSyncConnected = Boolean(cloudUser?.emailVerified);

  const renderCloudSyncSection = () => (
    <div className="space-y-2">
      {cloudSyncConnected ? (
        <div className="rounded-xl border border-[#8cfe00]/25 bg-[#071503] p-3 space-y-2">
          <div className="flex items-center gap-2 text-xs font-medium text-[#8cfe00]">
            <Cloud className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Cloud Save Aktif</span>
          </div>
          <div className="text-[11px] text-zinc-400 truncate">{cloudUser?.email}</div>
          <button
            type="button"
            disabled={cloudAuthBusy}
            onClick={() => void handleDisconnectGoogleCloudSave()}
            className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/10 bg-white/5 text-[11px] font-medium text-zinc-300 hover:bg-white/10 disabled:opacity-50"
          >
            <LogOut className="w-3 h-3" />
            Putus Google Sync
          </button>
        </div>
      ) : (
        <div className="rounded-xl border border-[#8cfe00]/20 bg-[#071503]/70 p-3 space-y-2">
          <div className="flex items-center gap-2 text-xs font-medium text-[#8cfe00]">
            <Cloud className="w-3.5 h-3.5 shrink-0" />
            <span>Server Hosting Storage Aktif</span>
          </div>
          <p className="text-[11px] text-zinc-400 leading-relaxed">
            Semua data, sesi WA &amp; API Key tersimpan otomatis di disk server hosting + browser. Opsional: hubungkan Google untuk cadangan cloud.
          </p>
          <button
            type="button"
            disabled={cloudAuthBusy}
            onClick={() => void handleConnectGoogleCloudSave()}
            className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#8cfe00] text-black text-xs font-semibold hover:bg-[#a0ff33] disabled:opacity-50 transition-colors"
          >
            <Cloud className="w-3.5 h-3.5" />
            {cloudAuthBusy ? 'Menghubungkan...' : 'Opsional: Backup Google'}
          </button>
        </div>
      )}
      {cloudAuthNotice && (
        <div className="text-[11px] text-red-300 px-1">{cloudAuthNotice}</div>
      )}
    </div>
  );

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
          {renderCloudSyncSection()}
          {passcodeConfigured && (
            <button
              type="button"
              onClick={() => {
                clearOperatorSession();
                setPasscodeNeeded(true);
              }}
              className="w-full flex items-center gap-2 px-3.5 py-2 rounded-lg border border-white/10 bg-white/5 text-xs font-medium text-zinc-300 hover:bg-white/10 transition-colors"
            >
              <Lock className="w-3.5 h-3.5" />
              Lock Console
            </button>
          )}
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
            <div className="p-4 border-t border-white/10 space-y-3">
              {renderCloudSyncSection()}
              {passcodeConfigured && (
                <button
                  type="button"
                  onClick={() => {
                    clearOperatorSession();
                    setPasscodeNeeded(true);
                    setMobileMenuOpen(false);
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-xs text-zinc-300"
                >
                  <Lock className="w-3.5 h-3.5" />
                  Lock Console
                </button>
              )}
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

          <div className="flex items-center gap-3 shrink-0">
            {!cloudSyncConnected && (
              <button
                type="button"
                disabled={cloudAuthBusy}
                onClick={() => void handleConnectGoogleCloudSave()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#8cfe00]/15 border border-[#8cfe00]/40 text-[#8cfe00] text-xs font-medium hover:bg-[#8cfe00]/25 transition-colors whitespace-nowrap"
              >
                <Cloud className="w-3.5 h-3.5" />
                {cloudAuthBusy ? 'Menghubungkan...' : 'Cloud Save (Google)'}
              </button>
            )}
            <div className="hidden sm:flex items-center gap-3 text-xs font-mono text-zinc-300">
              <div className="flex items-center gap-1.5">
                <Activity
                  className={`w-3.5 h-3.5 ${
                    state?.session.status === 'CONNECTED' ? 'text-[#8cfe00]' : 'text-zinc-500'
                  }`}
                />
                <span>WA: {state?.session.status || 'LOADING'}</span>
              </div>
              <span className="text-zinc-700">|</span>
              <div className="flex items-center gap-1.5">
                <Send
                  className={`w-3.5 h-3.5 ${
                    state?.telegram?.status === 'CONNECTED' ? 'text-[#8cfe00]' : 'text-zinc-500'
                  }`}
                />
                <span>TG: {state?.telegram?.status || 'DISCONNECTED'}</span>
              </div>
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
                  onSessionUpdated={(session) => {
                    scheduleBrowserBackupSave();
                    setState((prev) => (prev ? { ...prev, session } : prev));
                  }}
                />
              )}
              {page === 'telegram' && (
                <TelegramView
                  telegram={state.telegram}
                  settings={state.settings}
                  onUpdated={({ telegram, settings }) => {
                    scheduleBrowserBackupSave();
                    setState((prev) =>
                      prev
                        ? {
                            ...prev,
                            telegram,
                            ...(settings ? { settings } : {}),
                          }
                        : prev,
                    );
                  }}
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
                <UsersView
                  users={state.users}
                  vipUsers={state.vipUsers || []}
                  adminUsers={state.adminUsers || []}
                  bonusLimits={state.bonusLimits || []}
                  library={state.library}
                  onRefresh={fetchState}
                />
              )}
              {page === 'roblox' && (
                <RobloxApiView
                  users={state.users}
                  settings={state.settings}
                  onRefresh={fetchState}
                />
              )}
              {page === 'settings' && (
                <SettingsView
                  settings={state.settings}
                  antiSpam={state.antiSpam}
                  system={state.system}
                  onRefresh={fetchState}
                  onUpdated={(settings) => {
                    scheduleBrowserBackupSave();
                    setState((prev) => (prev ? { ...prev, settings } : prev));
                  }}
                  onAntiSpamUpdated={(antiSpam) => {
                    scheduleBrowserBackupSave();
                    setState((prev) => (prev ? { ...prev, antiSpam } : prev));
                  }}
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
                Could not load backend state. Click retry to reconnect to the BAXDEV backend.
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
