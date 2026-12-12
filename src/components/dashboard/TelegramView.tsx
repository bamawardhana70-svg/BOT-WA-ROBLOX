import {
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Power,
  RefreshCw,
  Send,
  Shield,
  Trash2,
  Users,
} from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';
import type { AppSettings, TelegramSessionInfo } from '../../types/dashboard';

interface TelegramViewProps {
  telegram?: TelegramSessionInfo;
  settings: AppSettings;
  onUpdated: (payload: { telegram: TelegramSessionInfo; settings?: AppSettings }) => void;
}

const DEFAULT_TELEGRAM: TelegramSessionInfo = {
  status: 'DISCONNECTED',
  botId: null,
  botUsername: null,
  botFirstName: null,
  tokenMasked: null,
  hasToken: false,
  ownerIds: [],
  knownGroupsCount: 0,
  knownUsersCount: 0,
  lastHeartbeat: '',
  lastError: null,
  uptimeStartedAt: null,
  reconnectAttempts: 0,
  nextReconnectAt: null,
  lastAutoReconnectAt: null,
};

export const TelegramView: React.FC<TelegramViewProps> = ({
  telegram,
  settings,
  onUpdated,
}) => {
  const session = telegram || DEFAULT_TELEGRAM;
  const [tokenInput, setTokenInput] = useState('');
  const [ownerIdsInput, setOwnerIdsInput] = useState(
    settings.telegramOwnerIds ?? session.ownerIds.join(', '),
  );
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setOwnerIdsInput(settings.telegramOwnerIds ?? session.ownerIds.join(', '));
  }, [settings.telegramOwnerIds, session.ownerIds]);

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await apiRequest<{
        ok: boolean;
        telegram: TelegramSessionInfo;
        settings: AppSettings;
      }>('/api/telegram/connect', {
        method: 'POST',
        body: JSON.stringify({
          ...(tokenInput.trim() ? { token: tokenInput.trim() } : {}),
          ownerIds: ownerIdsInput.trim(),
        }),
      });
      onUpdated({ telegram: resp.telegram, settings: resp.settings });
      setTokenInput('');
      setNotice(
        resp.telegram.botUsername
          ? `Bot Telegram @${resp.telegram.botUsername} aktif 24/7 (Auto-Reconnect tiap 30 menit).`
          : 'Bot Telegram berhasil dihubungkan.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghubungkan bot Telegram');
    } finally {
      setBusy(false);
    }
  };

  const handleReconnect = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await apiRequest<{ ok: boolean; telegram: TelegramSessionInfo }>(
        '/api/telegram/reconnect',
        { method: 'POST' },
      );
      onUpdated({ telegram: resp.telegram });
      setNotice('Koneksi polling Telegram diperbarui & menu slash command disinkronkan.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal reconnect bot Telegram');
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async (clearToken = false) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await apiRequest<{
        ok: boolean;
        telegram: TelegramSessionInfo;
        settings: AppSettings;
      }>('/api/telegram/disconnect', {
        method: 'POST',
        body: JSON.stringify({ clearToken }),
      });
      onUpdated({ telegram: resp.telegram, settings: resp.settings });
      setNotice(
        clearToken
          ? 'Bot Telegram diputus & token dihapus dari vault terenkripsi.'
          : 'Bot Telegram diputus sementara (token tetap tersimpan aman).',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memutus bot Telegram');
    } finally {
      setBusy(false);
    }
  };

  const statusColor =
    session.status === 'CONNECTED'
      ? 'text-[#8cfe00]'
      : session.status === 'INVALID_TOKEN'
        ? 'text-red-400'
        : session.status === 'CONNECTING' || session.status === 'RECONNECTING'
          ? 'text-amber-300'
          : 'text-zinc-400';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs text-zinc-400">
            Dual-Platform Bot Engine · Long Polling 24/7 + Slash Commands + Inline Keyboard
          </p>
          <h2 className="text-2xl font-semibold text-white">Telegram Bot Integration</h2>
        </div>

        {session.botUsername && (
          <a
            href={`https://t.me/${session.botUsername}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[#8cfe00]/35 bg-[#071503] text-xs font-medium text-[#8cfe00] hover:bg-[#0e2606] transition-colors self-start sm:self-auto"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Open @{session.botUsername}</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-[#8cfe00]/30 bg-[#071503] px-4 py-3 text-sm text-[#8cfe00]">
          {notice}
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="liquid-glass rounded-xl p-5 space-y-1.5">
          <span className="text-xs text-zinc-400">Bot Status</span>
          <div className={`text-lg font-semibold font-mono ${statusColor}`}>{session.status}</div>
          <div className="text-xs text-zinc-500 truncate">
            {session.botUsername ? `@${session.botUsername}` : 'Belum terhubung'}
          </div>
        </div>

        <div className="liquid-glass rounded-xl p-5 space-y-1.5">
          <span className="text-xs text-zinc-400">Token Vault</span>
          <div className="text-lg font-semibold font-mono text-white">
            {session.hasToken ? 'SAVED' : 'EMPTY'}
          </div>
          <div className="text-xs text-zinc-500 font-mono truncate">
            {session.tokenMasked || 'Masukkan token @BotFather'}
          </div>
        </div>

        <div className="liquid-glass rounded-xl p-5 space-y-1.5">
          <span className="text-xs text-zinc-400">Grup &amp; User Telegram</span>
          <div className="text-lg font-semibold font-mono tabular-nums text-white">
            {session.knownGroupsCount} GC · {session.knownUsersCount} User
          </div>
          <div className="text-xs text-zinc-500">Cache untuk JPM, Sholat &amp; Push</div>
        </div>

        <div className="liquid-glass rounded-xl p-5 space-y-1.5">
          <span className="text-xs text-zinc-400">24/7 Health Check</span>
          <div className="text-lg font-semibold font-mono text-white">
            {session.status === 'CONNECTED' ? '30m AUTO' : 'STANDBY'}
          </div>
          <div className="text-xs text-zinc-500 font-mono truncate">
            {session.nextReconnectAt
              ? `Next: ${new Date(session.nextReconnectAt).toLocaleTimeString()}`
              : `Retries: ${session.reconnectAttempts}`}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Connection & Token Form */}
        <form
          onSubmit={(e) => void handleConnect(e)}
          className="liquid-glass rounded-2xl p-6 space-y-5 lg:col-span-2"
        >
          <div className="flex items-center justify-between border-b border-white/10 pb-4">
            <div className="flex items-center gap-2.5">
              <KeyRound className="w-4 h-4 text-[#8cfe00]" />
              <h3 className="text-base font-semibold text-white">Bot Token &amp; Owner Access</h3>
            </div>
            <span className="text-xs font-mono text-zinc-400">AES-256-GCM Encrypted</span>
          </div>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400">
                Telegram Bot Token dari @BotFather{' '}
                {session.hasToken ? `(Tersimpan: ${session.tokenMasked})` : ''}
              </label>
              <input
                type="password"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder={
                  session.hasToken
                    ? 'Token sudah tersimpan di vault — isi hanya jika ingin mengganti token'
                    : 'Contoh: 7123456789:AAHxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
                }
                className="w-full rounded-xl bg-black/70 border border-white/15 px-4 py-3 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400">
                Telegram Owner User IDs (pisahkan dengan koma, opsional)
              </label>
              <input
                type="text"
                value={ownerIdsInput}
                onChange={(e) => setOwnerIdsInput(e.target.value)}
                placeholder="Contoh: 123456789, 987654321"
                className="w-full rounded-xl bg-black/70 border border-white/15 px-4 py-3 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
              />
              <p className="text-xs text-zinc-500">
                Kirim <span className="font-mono text-zinc-300">/id</span> atau{' '}
                <span className="font-mono text-zinc-300">.myid</span> ke bot Telegram untuk melihat
                User ID Telegram kamu agar akses Owner Panel terbuka penuh.
              </p>
            </div>
          </div>

          {session.lastError && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 px-4 py-3 text-xs text-amber-200 font-mono break-all">
              Last Notice: {session.lastError}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="submit"
              disabled={busy || (!tokenInput.trim() && !session.hasToken)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#8cfe00] text-black text-sm font-semibold hover:bg-[#a0ff33] disabled:opacity-50 transition-colors"
            >
              <Send className="w-4 h-4" />
              {busy
                ? 'Menghubungkan...'
                : session.status === 'CONNECTED'
                  ? 'Simpan & Update Bot'
                  : 'Connect & Start Bot'}
            </button>

            <button
              type="button"
              disabled={busy || !session.hasToken}
              onClick={() => void handleReconnect()}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-white/15 bg-white/5 text-sm font-medium text-white hover:bg-white/10 disabled:opacity-50 transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
              Reconnect Now
            </button>

            <button
              type="button"
              disabled={busy || session.status === 'DISCONNECTED'}
              onClick={() => void handleDisconnect(false)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-white/15 bg-white/5 text-sm font-medium text-zinc-200 hover:bg-white/10 disabled:opacity-50 transition-colors"
            >
              <Power className="w-4 h-4" />
              Disconnect
            </button>

            {session.hasToken && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDisconnect(true)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-red-500/30 bg-red-950/30 text-sm font-medium text-red-300 hover:bg-red-950/50 disabled:opacity-50 transition-colors"
              >
                <Trash2 className="w-4 h-4" />
                Hapus Token
              </button>
            )}
          </div>
        </form>

        {/* Parity & Command Overview */}
        <div className="liquid-glass rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-2 border-b border-white/10 pb-3">
            <Shield className="w-4 h-4 text-[#8cfe00]" />
            <h3 className="text-base font-semibold text-white">Full Parity Features</h3>
          </div>

          <ul className="space-y-2.5 text-xs text-zinc-300">
            <li className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#8cfe00] shrink-0 mt-0.5" />
              <span>
                <strong className="text-white">Prefix Ganda (. &amp; /):</strong> Semua command jalan
                pakai <span className="font-mono text-[#8cfe00]">/upload</span> maupun{' '}
                <span className="font-mono text-[#8cfe00]">.upload</span> plus tombol inline speed
                1x–4x &amp; konfirmasi batch.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#8cfe00] shrink-0 mt-0.5" />
              <span>
                <strong className="text-white">Roblox &amp; Media:</strong>{' '}
                <span className="font-mono">/roblox</span>, <span className="font-mono">/upload</span>
                , <span className="font-mono">/ytmp3</span>, <span className="font-mono">/ytmeta</span>,{' '}
                <span className="font-mono">/ytterbaru</span>, <span className="font-mono">/tt</span>,{' '}
                <span className="font-mono">/uc</span>, <span className="font-mono">/hd</span>,{' '}
                <span className="font-mono">/s</span>, <span className="font-mono">/sa</span>,{' '}
                <span className="font-mono">/qc</span>, <span className="font-mono">/brat</span>.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#8cfe00] shrink-0 mt-0.5" />
              <span>
                <strong className="text-white">Grup &amp; Auto Sholat:</strong>{' '}
                <span className="font-mono">/tagall</span>, <span className="font-mono">/hidetag</span>
                , <span className="font-mono">/pushkontak pesan delay 1</span>,{' '}
                <span className="font-mono">/kick</span>, <span className="font-mono">/promote</span>,
                dan jadwal sholat otomatis ke WA + Telegram.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <Users className="w-4 h-4 text-[#8cfe00] shrink-0 mt-0.5" />
              <span>
                <strong className="text-white">Bot Grup Privacy:</strong> Untuk memakai command tanpa{' '}
                <span className="font-mono">/</span> di grup Telegram, matikan Group Privacy di{' '}
                <span className="font-mono">@BotFather → /setprivacy → Disable</span> atau jadikan
                bot sebagai admin grup.
              </span>
            </li>
          </ul>

          <div className="pt-3 border-t border-white/10 space-y-1 text-xs text-zinc-400 font-mono">
            <div>Bot ID: {session.botId || '—'}</div>
            <div>Name: {session.botFirstName || '—'}</div>
            <div>
              Uptime Start:{' '}
              {session.uptimeStartedAt
                ? new Date(session.uptimeStartedAt).toLocaleString()
                : '—'}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
