import { Check, Copy, KeyRound, Power, RefreshCw, RotateCw, ShieldCheck, Smartphone, Unplug } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';
import type { WhatsappSessionInfo } from '../../types/dashboard';

interface WhatsappViewsProps {
  mode: 'connection' | 'pairing';
  session: WhatsappSessionInfo;
  onSessionUpdated: (session: WhatsappSessionInfo) => void;
}

function normalizePhoneInput(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.startsWith('08')) {
    return `62${digits.slice(1)}`;
  }
  return digits;
}

export const WhatsappViews: React.FC<WhatsappViewsProps> = ({
  mode,
  session,
  onSessionUpdated,
}) => {
  const [phoneInput, setPhoneInput] = useState(session.phoneNumber || '628');
  const [loadingAction, setLoadingAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (session.phoneNumber && (phoneInput === '' || phoneInput === '628')) {
      setPhoneInput(session.phoneNumber);
    }
  }, [session.phoneNumber, phoneInput]);

  useEffect(() => {
    if (!session.pairingExpiresAt || session.status !== 'PAIRING_PENDING') return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [session.pairingExpiresAt, session.status]);

  const remainingSec =
    session.pairingExpiresAt && session.status === 'PAIRING_PENDING'
      ? Math.max(0, Math.floor((new Date(session.pairingExpiresAt).getTime() - nowMs) / 1000))
      : null;

  const normalizedPreview = normalizePhoneInput(phoneInput);

  const handleConnect = async (forceFreshPairing: boolean) => {
    setError(null);
    const cleaned = normalizePhoneInput(phoneInput);
    if (!cleaned || cleaned.length < 8 || cleaned.length > 15) {
      setError('Nomor WhatsApp tidak valid. Contoh: 6281234567890 atau 081234567890');
      return;
    }
    if (cleaned !== phoneInput) {
      setPhoneInput(cleaned);
    }
    setLoadingAction(forceFreshPairing ? 'pair' : 'connect');
    try {
      const resp = await apiRequest<{ ok: boolean; session: WhatsappSessionInfo }>(
        '/api/whatsapp/connect',
        {
          method: 'POST',
          body: JSON.stringify({
            phoneNumber: cleaned,
            forceFreshPairing,
          }),
        },
      );
      onSessionUpdated(resp.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect WhatsApp');
    } finally {
      setLoadingAction(null);
    }
  };

  const handleDisconnect = async (logout: boolean) => {
    setError(null);
    setLoadingAction(logout ? 'logout' : 'disconnect');
    try {
      const resp = await apiRequest<{ ok: boolean; session: WhatsappSessionInfo }>(
        '/api/whatsapp/disconnect',
        {
          method: 'POST',
          body: JSON.stringify({ logout }),
        },
      );
      onSessionUpdated(resp.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Disconnect failed');
    } finally {
      setLoadingAction(null);
    }
  };

  const handleSimpleAction = async (endpoint: string, actionKey: string) => {
    setError(null);
    setLoadingAction(actionKey);
    try {
      const resp = await apiRequest<{ ok: boolean; session: WhatsappSessionInfo }>(endpoint, {
        method: 'POST',
      });
      onSessionUpdated(resp.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setLoadingAction(null);
    }
  };

  const handleCopyCode = async () => {
    if (!session.pairingCode) return;
    await navigator.clipboard.writeText(session.pairingCode.replace(/-/g, ''));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-xs text-zinc-400">
          Baileys Multi-Device · Linked Devices Phone Number Pairing Only (No QR Code)
        </p>
        <h2 className="text-2xl font-semibold text-white">
          {mode === 'pairing' ? '8-Digit Pairing Code' : 'WhatsApp Connection'}
        </h2>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left: Pairing / Connect Form */}
        <div className="liquid-glass rounded-2xl p-6 space-y-6">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-white">Connect via Phone Number</h3>
            <span
              className={`text-xs font-mono font-semibold ${
                session.status === 'CONNECTED'
                  ? 'text-[#8cfe00]'
                  : session.status === 'PAIRING_PENDING'
                    ? 'text-amber-300'
                    : 'text-zinc-400'
              }`}
            >
              {session.status}
            </span>
          </div>

          <div className="space-y-2">
            <label htmlFor="wa-phone-input" className="block text-xs font-medium text-zinc-300">
              WhatsApp Number (Country Code + Digits, e.g. 6281234567890)
            </label>
            <input
              id="wa-phone-input"
              type="text"
              inputMode="numeric"
              value={phoneInput}
              onChange={(e) => setPhoneInput(e.target.value.replace(/[^\d]/g, ''))}
              placeholder="6281234567890"
              className="w-full rounded-xl bg-black/70 border border-white/15 px-4 py-3 text-sm font-mono tabular-nums text-white placeholder:text-zinc-600 focus:outline-none focus:border-[#8cfe00]"
            />
            {phoneInput.startsWith('08') && normalizedPreview !== phoneInput && (
              <p className="text-[11px] font-mono text-[#8cfe00]">
                Format otomatis ke E.164: {normalizedPreview}
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={loadingAction !== null}
              onClick={() => void handleConnect(false)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#8cfe00] text-black text-sm font-semibold hover:bg-[#a0ff33] disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Smartphone className="w-4 h-4" />
              {loadingAction === 'connect' ? 'Connecting...' : 'Connect WhatsApp'}
            </button>

            <button
              type="button"
              disabled={loadingAction !== null}
              onClick={() => void handleConnect(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-white/15 bg-white/5 text-white text-sm font-medium hover:bg-white/10 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <KeyRound className="w-4 h-4 text-[#8cfe00]" />
              {loadingAction === 'pair' ? 'Requesting Code...' : 'Generate New Pairing Code'}
            </button>
          </div>

          {/* Real 8-digit Pairing Code Box */}
          <div className="rounded-xl bg-[#071503] border border-[#8cfe00]/25 p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-zinc-300">
                Official WhatsApp 8-Digit Pairing Code
              </span>
              <div className="flex items-center gap-3">
                {remainingSec !== null && (
                  <span className="text-[11px] font-mono tabular-nums text-amber-300">
                    {remainingSec > 0 ? `Exp ${remainingSec}s` : 'Expired'}
                  </span>
                )}
                {session.pairingCode && (
                  <button
                    type="button"
                    onClick={() => void handleCopyCode()}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#8cfe00] hover:underline"
                  >
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copied ? 'Copied' : 'Copy Pairing Code'}
                  </button>
                )}
              </div>
            </div>

            <div className="py-3 text-center rounded-lg bg-black/70 border border-white/10">
              {session.pairingCode ? (
                <span className="text-3xl md:text-4xl font-mono font-bold tracking-[0.22em] tabular-nums text-[#8cfe00]">
                  {session.pairingCode}
                </span>
              ) : (
                <span className="text-sm font-mono text-zinc-500">
                  {session.status === 'CONNECTED'
                    ? 'Session already linked & active'
                    : loadingAction !== null || session.status === 'CONNECTING'
                      ? 'Menghubungkan ke server WhatsApp & menyiapkan kode...'
                      : 'Click Connect WhatsApp to request code from WhatsApp servers'}
                </span>
              )}
            </div>

            <ol className="text-xs text-zinc-400 space-y-1 list-decimal list-inside">
              <li>Buka aplikasi WhatsApp di ponsel Anda.</li>
              <li>Masuk ke Pengaturan &rarr; Perangkat Tertaut.</li>
              <li>Pilih Tautkan Perangkat &rarr; Tautkan dengan Nomor Telepon.</li>
              <li>Masukkan kode 8 digit yang tampil di atas (tanpa QR Code).</li>
            </ol>
          </div>
        </div>

        {/* Right: Connection Controls & Worker Lock Telemetry */}
        <div className="liquid-glass rounded-2xl p-6 space-y-6">
          <h3 className="text-base font-semibold text-white">Session Lifecycle &amp; Controls</h3>

          <div className="divide-y divide-white/10 text-sm">
            <div className="py-3 flex items-center justify-between">
              <span className="text-zinc-400">Connection State</span>
              <span className="font-mono font-semibold text-white">{session.status}</span>
            </div>
            <div className="py-3 flex items-center justify-between">
              <span className="text-zinc-400">Linked JID</span>
              <span className="font-mono text-xs text-zinc-200 truncate max-w-[240px]">
                {session.connectedJid || '—'}
              </span>
            </div>
            <div className="py-3 flex items-center justify-between">
              <span className="text-zinc-400">Device Profile</span>
              <span className="text-zinc-200">{session.connectedName || '—'}</span>
            </div>
            <div className="py-3 flex items-center justify-between">
              <span className="text-zinc-400">Worker Lock ID</span>
              <span className="font-mono text-xs text-zinc-300">{session.workerLockId}</span>
            </div>
            <div className="py-3 flex items-center justify-between">
              <span className="text-zinc-400">Last Heartbeat</span>
              <span className="font-mono tabular-nums text-xs text-zinc-300">
                {new Date(session.lastHeartbeat).toLocaleTimeString()}
              </span>
            </div>
            <div className="py-3 flex items-center justify-between">
              <span className="text-zinc-400">24/7 Auto-Reconnect</span>
              <span className="font-mono tabular-nums text-xs text-[#8cfe00]">
                {session.nextReconnectAt
                  ? `Every 30m · Next ${new Date(session.nextReconnectAt).toLocaleTimeString()}`
                  : 'Every 30m (Active)'}
              </span>
            </div>
            {session.lastAutoReconnectAt && (
              <div className="py-3 flex items-center justify-between">
                <span className="text-zinc-400">Last Auto-Reconnect</span>
                <span className="font-mono tabular-nums text-xs text-zinc-300">
                  {new Date(session.lastAutoReconnectAt).toLocaleTimeString()}
                </span>
              </div>
            )}
            {session.lastDisconnectReason && (
              <div className="py-3 flex items-center justify-between gap-4">
                <span className="text-zinc-400">Last Disconnect</span>
                <span className="text-xs text-amber-300 text-right">
                  {session.lastDisconnectReason}
                </span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3 pt-2">
            <button
              type="button"
              disabled={loadingAction !== null}
              onClick={() => void handleSimpleAction('/api/whatsapp/reconnect', 'reconnect')}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-white/15 bg-white/5 text-sm font-medium text-white hover:bg-white/10 disabled:opacity-50 transition-colors"
            >
              <RefreshCw className="w-4 h-4 text-[#8cfe00]" />
              {loadingAction === 'reconnect' ? 'Reconnecting...' : 'Reconnect'}
            </button>

            <button
              type="button"
              disabled={loadingAction !== null}
              onClick={() => void handleSimpleAction('/api/whatsapp/restart', 'restart')}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-white/15 bg-white/5 text-sm font-medium text-white hover:bg-white/10 disabled:opacity-50 transition-colors"
            >
              <RotateCw className="w-4 h-4 text-zinc-300" />
              {loadingAction === 'restart' ? 'Restarting...' : 'Restart Bot'}
            </button>

            <button
              type="button"
              disabled={loadingAction !== null}
              onClick={() => void handleDisconnect(false)}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-white/15 bg-white/5 text-sm font-medium text-zinc-200 hover:bg-white/10 disabled:opacity-50 transition-colors"
            >
              <Unplug className="w-4 h-4" />
              Disconnect
            </button>

            <button
              type="button"
              disabled={loadingAction !== null}
              onClick={() => void handleDisconnect(true)}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-red-500/30 bg-red-950/30 text-sm font-medium text-red-300 hover:bg-red-950/50 disabled:opacity-50 transition-colors"
            >
              <Power className="w-4 h-4" />
              Logout Session
            </button>
          </div>

          <div className="flex items-start gap-2.5 text-xs text-zinc-400 pt-2">
            <ShieldCheck className="w-4 h-4 text-[#8cfe00] shrink-0 mt-0.5" />
            <span>
              Authentication state is encrypted with AES-256-GCM and synchronized to your session record. Existing valid sessions reconnect automatically without requesting a new pairing code.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
