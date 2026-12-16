import { Download, HardDrive, RefreshCw, Save, Trash2, Upload } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../lib/api';
import type {
  AntiSpamConfig,
  AppSettings,
  BotLogEntry,
  DashboardStateResponse,
  PlaybackSpeed,
  ServerStorageStatus,
} from '../../types/dashboard';

interface SettingsViewProps {
  settings: AppSettings;
  antiSpam?: AntiSpamConfig;
  system?: DashboardStateResponse['system'];
  onUpdated: (settings: AppSettings) => void;
  onAntiSpamUpdated?: (antiSpam: AntiSpamConfig) => void;
  onRefresh: () => Promise<void>;
}

const DEFAULT_ANTI_SPAM_UI: AntiSpamConfig = {
  enabled: true,
  maxCommands: 3,
  windowSec: 8,
  cooldownSec: 15,
  delayMs: 1800,
};

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  antiSpam,
  system,
  onUpdated,
  onAntiSpamUpdated,
  onRefresh,
}) => {
  const [form, setForm] = useState<AppSettings>(settings);
  const [antiSpamForm, setAntiSpamForm] = useState<AntiSpamConfig>(antiSpam || DEFAULT_ANTI_SPAM_UI);
  const [theresavApiKey, setTheresavApiKey] = useState('');
  const [ytBackendSecret, setYtBackendSecret] = useState('');
  const [defaultRobloxApiKey, setDefaultRobloxApiKey] = useState('');
  const [defaultRobloxUsername, setDefaultRobloxUsername] = useState(
    settings.defaultRobloxUsername || '',
  );
  const [ucCloudCookie, setUcCloudCookie] = useState('');
  const [telegramBotToken, setTelegramBotToken] = useState('');
  const [prayerCityQuery, setPrayerCityQuery] = useState('');
  const [prayerCityOptions, setPrayerCityOptions] = useState<Array<{ id: string; lokasi: string }>>([]);
  const [searchingCity, setSearchingCity] = useState(false);
  const [testingPrayer, setTestingPrayer] = useState(false);
  const [saving, setSaving] = useState(false);
  const [storageBusy, setStorageBusy] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [localStorageStatus, setLocalStorageStatus] = useState<ServerStorageStatus | undefined>(
    system?.storage,
  );
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setForm(settings);
    setDefaultRobloxUsername(settings.defaultRobloxUsername || '');
  }, [settings]);

  useEffect(() => {
    if (antiSpam) {
      setAntiSpamForm(antiSpam);
    }
  }, [antiSpam]);

  useEffect(() => {
    if (system?.storage) {
      setLocalStorageStatus(system.storage);
    }
  }, [system?.storage]);

  const storageStatus = localStorageStatus || system?.storage;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedMsg(null);
    try {
      const resp = await apiRequest<{
        ok: boolean;
        settings: AppSettings;
        storage?: ServerStorageStatus;
      }>('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          ...form,
          ...(theresavApiKey.trim() ? { theresavApiKey: theresavApiKey.trim() } : {}),
          ...(ytBackendSecret.trim() ? { ytBackendSecret: ytBackendSecret.trim() } : {}),
          ...(defaultRobloxApiKey.trim()
            ? {
                defaultRobloxApiKey: defaultRobloxApiKey.trim(),
                defaultRobloxUsername: defaultRobloxUsername.trim(),
              }
            : {}),
          ...(ucCloudCookie.trim() ? { ucCloudCookie: ucCloudCookie.trim() } : {}),
          ...(telegramBotToken.trim() ? { telegramBotToken: telegramBotToken.trim() } : {}),
        }),
      });
      onUpdated(resp.settings);
      const antiResp = await apiRequest<{ ok: boolean; antiSpam: AntiSpamConfig }>('/api/antispam', {
        method: 'PATCH',
        body: JSON.stringify(antiSpamForm),
      });
      onAntiSpamUpdated?.(antiResp.antiSpam);
      if (resp.storage) setLocalStorageStatus(resp.storage);
      setTheresavApiKey('');
      setYtBackendSecret('');
      setDefaultRobloxApiKey('');
      setUcCloudCookie('');
      setTelegramBotToken('');
      setSavedMsg('Semua pengaturan & API Key berhasil disimpan ke server hosting.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleClearSecret = async (
    field:
      | 'clearTheresavApiKey'
      | 'clearYtBackendSecret'
      | 'clearDefaultRobloxApiKey'
      | 'clearUcCloudCookie'
      | 'clearTelegramBotToken',
    label: string,
  ) => {
    setSaving(true);
    setError(null);
    setSavedMsg(null);
    try {
      const resp = await apiRequest<{
        ok: boolean;
        settings: AppSettings;
        storage?: ServerStorageStatus;
      }>('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({ ...form, [field]: true }),
      });
      onUpdated(resp.settings);
      if (resp.storage) setLocalStorageStatus(resp.storage);
      setSavedMsg(`${label} dihapus dari vault server hosting.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear secret');
    } finally {
      setSaving(false);
    }
  };

  const handleFlushServerStorage = async () => {
    setStorageBusy(true);
    setError(null);
    setSavedMsg(null);
    try {
      const resp = await apiRequest<{ ok: boolean; storage: ServerStorageStatus }>(
        '/api/storage/flush',
        { method: 'POST' },
      );
      setLocalStorageStatus(resp.storage);
      await onRefresh();
      setSavedMsg(
        `Semua data & API Key berhasil disimpan ke disk server (${resp.storage.vaultSizeBytes} bytes + backup .bak).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Flush gagal');
    } finally {
      setStorageBusy(false);
    }
  };

  const handleDownloadEncryptedBackup = async () => {
    setStorageBusy(true);
    setError(null);
    try {
      const snap = await apiRequest<{
        ok: boolean;
        isEmpty: boolean;
        encryptedSnapshot: string;
        updatedAt: string;
      }>('/api/state/snapshot-encrypted');
      const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `baxdev-server-backup-${new Date().toISOString().slice(0, 10)}.baxdev.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setSavedMsg('File backup terenkripsi (termasuk semua API Key & sesi WA) berhasil diunduh.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download backup gagal');
    } finally {
      setStorageBusy(false);
    }
  };

  const handleRestoreBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setStorageBusy(true);
    setError(null);
    setSavedMsg(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { encryptedSnapshot?: string };
      if (!parsed.encryptedSnapshot) {
        throw new Error('File backup tidak valid (encryptedSnapshot tidak ditemukan)');
      }
      const resp = await apiRequest<{ ok: boolean; restored: number }>(
        '/api/state/restore-encrypted',
        {
          method: 'POST',
          body: JSON.stringify({ encryptedSnapshot: parsed.encryptedSnapshot }),
        },
      );
      await onRefresh();
      setSavedMsg(`Restore selesai (${resp.restored} data/API Key dipulihkan ke server hosting).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restore backup gagal');
    } finally {
      setStorageBusy(false);
    }
  };

  const handleSearchPrayerCity = async () => {
    const q = prayerCityQuery.trim();
    if (!q) return;
    setSearchingCity(true);
    setError(null);
    try {
      const resp = await apiRequest<{ ok: boolean; cities: Array<{ id: string; lokasi: string }> }>(
        `/api/prayer/cities?q=${encodeURIComponent(q)}`,
      );
      setPrayerCityOptions(resp.cities || []);
      if (resp.cities?.[0]) {
        setForm((prev) => ({
          ...prev,
          prayerCityId: resp.cities[0].id,
          prayerCityName: resp.cities[0].lokasi,
        }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mencari kota');
    } finally {
      setSearchingCity(false);
    }
  };

  const handleTestPrayerSend = async () => {
    setTestingPrayer(true);
    setError(null);
    setSavedMsg(null);
    try {
      const resp = await apiRequest<{
        ok: boolean;
        result: { sent: number; failed: number; prayer: string; time: string; city: string };
      }>('/api/prayer/test', { method: 'POST' });
      setSavedMsg(
        `Test pengumuman sholat (${resp.result.prayer} · ${resp.result.time}) terkirim ke ${resp.result.sent} chat (${resp.result.city}).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengirim test pengumuman sholat');
    } finally {
      setTestingPrayer(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-xs text-zinc-400">
          Penyimpanan Server Hosting (AES-256-GCM) · Semua Data, Sesi WA &amp; API Key Tersimpan Otomatis
        </p>
        <h2 className="text-2xl font-semibold text-white">Settings &amp; Server Storage</h2>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}
      {savedMsg && (
        <div className="rounded-xl border border-[#8cfe00]/30 bg-[#071503] px-4 py-3 text-sm text-[#8cfe00]">
          {savedMsg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <form onSubmit={(e) => void handleSave(e)} className="liquid-glass rounded-2xl p-6 space-y-4 lg:col-span-2">
          <h3 className="text-base font-semibold text-white">Audio, Queue &amp; Saved API Keys</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400">Max Links Per Batch (Free 1-100 · VIP/Owner 100)</label>
              <input
                type="number"
                min={1}
                max={100}
                value={form.maxLinksPerBatch}
                onChange={(e) => setForm({ ...form, maxLinksPerBatch: Number(e.target.value) })}
                className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400">Concurrent FFmpeg Conversions (1-4)</label>
              <input
                type="number"
                min={1}
                max={4}
                value={form.maxConcurrentConversions}
                onChange={(e) =>
                  setForm({ ...form, maxConcurrentConversions: Number(e.target.value) })
                }
                className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400">Max Audio Duration (Seconds)</label>
              <input
                type="number"
                min={30}
                max={1200}
                value={form.maxAudioDurationSec}
                onChange={(e) => setForm({ ...form, maxAudioDurationSec: Number(e.target.value) })}
                className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400">Max File Size (MB)</label>
              <input
                type="number"
                min={1}
                max={50}
                value={form.maxFileSizeMb}
                onChange={(e) => setForm({ ...form, maxFileSizeMb: Number(e.target.value) })}
                className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400">Default Playback Speed</label>
              <select
                value={form.defaultSpeed}
                onChange={(e) => setForm({ ...form, defaultSpeed: e.target.value as PlaybackSpeed })}
                className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
              >
                {(['1x', '1.25x', '1.5x', '2x', '3x', '4x'] as const).map((sp) => (
                  <option key={sp} value={sp}>
                    {sp}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400">Roblox Asset Description</label>
              <input
                type="text"
                maxLength={256}
                value={form.robloxDescription}
                onChange={(e) => setForm({ ...form, robloxDescription: e.target.value })}
                className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm text-white focus:outline-none focus:border-[#8cfe00]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400">XyloAPI Servers</label>
              <input
                type="text"
                value={form.xyloServers || 'server1,server2,server3'}
                onChange={(e) => setForm({ ...form, xyloServers: e.target.value })}
                className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs text-zinc-400">
                  Theresav API Key ({settings.theresavKeyMasked || 'Default'})
                </label>
                {settings.hasTheresavApiKey && (
                  <button
                    type="button"
                    onClick={() => void handleClearSecret('clearTheresavApiKey', 'Theresav API Key')}
                    className="text-[11px] text-red-400 hover:underline"
                  >
                    Hapus Key
                  </button>
                )}
              </div>
              <input
                type="password"
                value={theresavApiKey}
                onChange={(e) => setTheresavApiKey(e.target.value)}
                placeholder={
                  settings.hasTheresavApiKey
                    ? `Tersimpan (${settings.theresavKeyMasked}) — isi untuk ganti`
                    : 'Opsional — keyless fallback aktif'
                }
                className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400">Custom YT Backend URL (Optional)</label>
              <input
                type="text"
                value={form.ytBackendUrl || ''}
                onChange={(e) => setForm({ ...form, ytBackendUrl: e.target.value })}
                placeholder="https://..."
                className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs text-zinc-400">
                  Custom YT Backend Secret
                </label>
                {settings.hasYtBackendSecret && (
                  <button
                    type="button"
                    onClick={() => void handleClearSecret('clearYtBackendSecret', 'YT Backend Secret')}
                    className="text-[11px] text-red-400 hover:underline"
                  >
                    Hapus Key
                  </button>
                )}
              </div>
              <input
                type="password"
                value={ytBackendSecret}
                onChange={(e) => setYtBackendSecret(e.target.value)}
                placeholder={
                  settings.hasYtBackendSecret
                    ? `Tersimpan (${settings.ytBackendSecretMasked || 'encrypted'}) — isi untuk ganti`
                    : 'Opsional'
                }
                className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs text-zinc-400">
                  Default Roblox Open Cloud API Key
                </label>
                {settings.hasDefaultRobloxApiKey && (
                  <button
                    type="button"
                    onClick={() =>
                      void handleClearSecret('clearDefaultRobloxApiKey', 'Default Roblox API Key')
                    }
                    className="text-[11px] text-red-400 hover:underline"
                  >
                    Hapus Key
                  </button>
                )}
              </div>
              <input
                type="password"
                value={defaultRobloxApiKey}
                onChange={(e) => setDefaultRobloxApiKey(e.target.value)}
                placeholder={
                  settings.hasDefaultRobloxApiKey
                    ? `Tersimpan (${settings.defaultRobloxKeyMasked || 'encrypted'}) — isi untuk ganti`
                    : 'Tempel Roblox Open Cloud API Key untuk disimpan di server'
                }
                className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400">Default Roblox Username / ID</label>
              <input
                type="text"
                value={defaultRobloxUsername}
                onChange={(e) => setDefaultRobloxUsername(e.target.value)}
                placeholder="BamaWardhana"
                className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm text-white focus:outline-none focus:border-[#8cfe00]"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs text-zinc-400">UC Cloud Cookie (Optional)</label>
                {settings.hasUcCloudCookie && (
                  <button
                    type="button"
                    onClick={() => void handleClearSecret('clearUcCloudCookie', 'UC Cloud Cookie')}
                    className="text-[11px] text-red-400 hover:underline"
                  >
                    Hapus Cookie
                  </button>
                )}
              </div>
              <input
                type="password"
                value={ucCloudCookie}
                onChange={(e) => setUcCloudCookie(e.target.value)}
                placeholder={
                  settings.hasUcCloudCookie
                    ? `Tersimpan (${settings.ucCloudCookieMasked || 'encrypted'}) — isi untuk ganti`
                    : 'Cookie __pus / UC Drive untuk fallback download akun'
                }
                className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400">UC Cloud Resolver API URL (Optional)</label>
              <input
                type="text"
                value={form.ucCloudUrl || ''}
                onChange={(e) => setForm({ ...form, ucCloudUrl: e.target.value })}
                placeholder="https://... (opsional override resolver UC Cloud)"
                className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
              />
            </div>

            <div className="sm:col-span-2 pt-3 border-t border-white/10 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-semibold text-white">Telegram Bot (24/7 Dual Platform)</h4>
                  <p className="text-xs text-zinc-400">
                    Semua fitur bot WA jalan otomatis di Telegram (/cmd &amp; .cmd) dengan auto-reconnect 30 menit.
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.telegramAutoStart !== false}
                    onChange={(e) => setForm({ ...form, telegramAutoStart: e.target.checked })}
                    className="accent-[#8cfe00] w-4 h-4"
                  />
                  <span>Auto-start saat server boot</span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs text-zinc-400">
                      Telegram Bot Token {settings.telegramBotUsername ? `(@${settings.telegramBotUsername})` : ''}
                    </label>
                    {settings.hasTelegramBotToken && (
                      <button
                        type="button"
                        onClick={() => void handleClearSecret('clearTelegramBotToken', 'Telegram Bot Token')}
                        className="text-[11px] text-red-400 hover:underline"
                      >
                        Hapus Token
                      </button>
                    )}
                  </div>
                  <input
                    type="password"
                    value={telegramBotToken}
                    onChange={(e) => setTelegramBotToken(e.target.value)}
                    placeholder={
                      settings.hasTelegramBotToken
                        ? `Tersimpan (${settings.telegramBotTokenMasked || 'encrypted'}) — isi untuk ganti`
                        : 'Token dari @BotFather (123456:ABC...)'
                    }
                    className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs text-zinc-400">Telegram Owner IDs (Koma)</label>
                  <input
                    type="text"
                    value={form.telegramOwnerIds || ''}
                    onChange={(e) => setForm({ ...form, telegramOwnerIds: e.target.value })}
                    placeholder="123456789, 987654321 (cek via /id)"
                    className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
                  />
                </div>
              </div>
            </div>

            <div className="sm:col-span-2 pt-3 border-t border-white/10 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-semibold text-white">Auto Pengumuman Sholat Tiap Waktu</h4>
                  <p className="text-xs text-zinc-400">
                    Kirim pengingat otomatis masuk waktu Subuh, Dzuhur, Ashar, Maghrib &amp; Isya (Kemenag RI).
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.prayerEnabled !== false}
                    onChange={(e) => setForm({ ...form, prayerEnabled: e.target.checked })}
                    className="accent-[#8cfe00] w-4 h-4"
                  />
                  <span>{form.prayerEnabled !== false ? 'Aktif' : 'Nonaktif'}</span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-xs text-zinc-400">
                    Wilayah Jadwal Sholat ({form.prayerCityName || 'KOTA JAKARTA'} · ID {form.prayerCityId || '1301'})
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={prayerCityQuery}
                      onChange={(e) => setPrayerCityQuery(e.target.value)}
                      placeholder="Cari kota (misal: Bandung, Surabaya)..."
                      className="flex-1 rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-xs text-white focus:outline-none focus:border-[#8cfe00]"
                    />
                    <button
                      type="button"
                      disabled={searchingCity}
                      onClick={() => void handleSearchPrayerCity()}
                      className="px-3 py-2 rounded-lg border border-white/15 bg-white/5 text-xs text-white hover:bg-white/10 disabled:opacity-50"
                    >
                      {searchingCity ? 'Cari...' : 'Cari Kota'}
                    </button>
                  </div>
                  {prayerCityOptions.length > 0 && (
                    <select
                      value={form.prayerCityId || '1301'}
                      onChange={(e) => {
                        const found = prayerCityOptions.find((c) => c.id === e.target.value);
                        if (found) {
                          setForm({ ...form, prayerCityId: found.id, prayerCityName: found.lokasi });
                        }
                      }}
                      className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-xs text-white focus:outline-none focus:border-[#8cfe00]"
                    >
                      {prayerCityOptions.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.lokasi} (ID {c.id})
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1.5">
                    <label className="text-xs text-zinc-400">Zona Waktu</label>
                    <select
                      value={form.prayerTimezone || 'Asia/Jakarta'}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          prayerTimezone: e.target.value as AppSettings['prayerTimezone'],
                        })
                      }
                      className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#8cfe00]"
                    >
                      <option value="Asia/Jakarta">WIB (Jakarta)</option>
                      <option value="Asia/Makassar">WITA (Makassar)</option>
                      <option value="Asia/Jayapura">WIT (Jayapura)</option>
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs text-zinc-400">Target Kirim</label>
                    <select
                      value={form.prayerTarget || 'groups'}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          prayerTarget: e.target.value as AppSettings['prayerTarget'],
                        })
                      }
                      className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-xs text-white focus:outline-none focus:border-[#8cfe00]"
                    >
                      <option value="groups">Semua Grup</option>
                      <option value="all">Grup + User Tertaut</option>
                    </select>
                  </div>
                  <div className="col-span-2">
                    <button
                      type="button"
                      disabled={testingPrayer}
                      onClick={() => void handleTestPrayerSend()}
                      className="w-full px-3 py-1.5 rounded-lg border border-[#8cfe00]/30 bg-[#071503] text-xs font-medium text-[#8cfe00] hover:bg-[#0e2606] disabled:opacity-50"
                    >
                      {testingPrayer ? 'Mengirim Test...' : 'Test Kirim Pengumuman Sholat Sekarang'}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div className="sm:col-span-2 pt-3 border-t border-white/10 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-semibold text-white">Anti-Spam Perintah (.antispam)</h4>
                  <p className="text-xs text-zinc-400">
                    Jika 1 akun mengirim terlalu banyak perintah beruntun, balasan akan ditunda &amp; dikenakan cooldown.
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={antiSpamForm.enabled}
                    onChange={(e) => setAntiSpamForm({ ...antiSpamForm, enabled: e.target.checked })}
                    className="accent-[#8cfe00] w-4 h-4"
                  />
                  <span>{antiSpamForm.enabled ? 'Aktif' : 'Nonaktif'}</span>
                </label>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <label className="text-xs text-zinc-400">Maks Perintah</label>
                  <input
                    type="number"
                    min={2}
                    max={20}
                    value={antiSpamForm.maxCommands}
                    onChange={(e) =>
                      setAntiSpamForm({ ...antiSpamForm, maxCommands: Number(e.target.value) || 3 })
                    }
                    className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#8cfe00]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-zinc-400">Jendela (detik)</label>
                  <input
                    type="number"
                    min={3}
                    max={60}
                    value={antiSpamForm.windowSec}
                    onChange={(e) =>
                      setAntiSpamForm({ ...antiSpamForm, windowSec: Number(e.target.value) || 8 })
                    }
                    className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#8cfe00]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-zinc-400">Cooldown (detik)</label>
                  <input
                    type="number"
                    min={5}
                    max={300}
                    value={antiSpamForm.cooldownSec}
                    onChange={(e) =>
                      setAntiSpamForm({ ...antiSpamForm, cooldownSec: Number(e.target.value) || 15 })
                    }
                    className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#8cfe00]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-zinc-400">Tunda Balasan (ms)</label>
                  <input
                    type="number"
                    min={300}
                    max={10000}
                    step={100}
                    value={antiSpamForm.delayMs}
                    onChange={(e) =>
                      setAntiSpamForm({ ...antiSpamForm, delayMs: Number(e.target.value) || 1800 })
                    }
                    className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#8cfe00]"
                  />
                </div>
              </div>
            </div>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#8cfe00] text-black text-sm font-semibold hover:bg-[#a0ff33] disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Menyimpan...' : 'Simpan Pengaturan & API Key'}
          </button>
        </form>

        <div className="space-y-6">
          {/* Hosting Server Storage Vault Status */}
          <div className="liquid-glass rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-[#8cfe00]" />
                <h3 className="text-base font-semibold text-white">Hosting Server Storage</h3>
              </div>
              <span className="text-[11px] font-mono text-[#8cfe00]">
                {storageStatus?.vaultFileExists ? 'ACTIVE DISK' : 'INITIALIZING'}
              </span>
            </div>

            <div className="divide-y divide-white/10 text-xs">
              <div className="py-2.5 flex justify-between gap-2">
                <span className="text-zinc-400">Primary + Backup Vault</span>
                <span className="text-[#8cfe00] font-mono">
                  {storageStatus?.vaultFileExists
                    ? `${storageStatus.vaultSizeBytes} B ${storageStatus.backupFileExists ? '(+BAK)' : ''}`
                    : '—'}
                </span>
              </div>
              <div className="py-2.5 flex justify-between gap-2">
                <span className="text-zinc-400">User + Roblox API Keys</span>
                <span className="text-white font-mono">
                  {storageStatus?.counts.usersWithApiKey ?? 0} keys
                </span>
              </div>
              <div className="py-2.5 flex justify-between gap-2">
                <span className="text-zinc-400">Server API Keys</span>
                <span className="text-white font-mono">
                  {storageStatus?.counts.providerKeysSaved.length ?? 0} saved
                </span>
              </div>
              <div className="py-2.5 flex justify-between gap-2">
                <span className="text-zinc-400">Sesi WhatsApp (Baileys)</span>
                <span
                  className={
                    storageStatus?.counts.baileysCredsSaved
                      ? 'text-[#8cfe00] font-mono'
                      : 'text-zinc-400 font-mono'
                  }
                >
                  {storageStatus?.counts.baileysCredsSaved
                    ? `SAVED (${storageStatus.counts.baileysAuthKeys} keys)`
                    : 'NOT PAIRED'}
                </span>
              </div>
              <div className="py-2.5 flex justify-between gap-2">
                <span className="text-zinc-400">Sesi Telegram Bot</span>
                <span
                  className={
                    storageStatus?.counts.telegramCredsSaved
                      ? 'text-[#8cfe00] font-mono'
                      : 'text-zinc-400 font-mono'
                  }
                >
                  {storageStatus?.counts.telegramCredsSaved
                    ? `${settings.telegramBotUsername ? `@${settings.telegramBotUsername}` : 'TOKEN SAVED'} (${storageStatus.counts.telegramGroups ?? 0} gc / ${storageStatus.counts.telegramUsers ?? 0} usr)`
                    : 'NOT CONFIGURED'}
                </span>
              </div>
              <div className="py-2.5 flex justify-between gap-2">
                <span className="text-zinc-400">VIP / Banned / Quotas</span>
                <span className="text-white font-mono">
                  {storageStatus?.counts.vipUsers ?? 0} / {storageStatus?.counts.bannedPhones ?? 0} /{' '}
                  {storageStatus?.counts.dailyUsageRecords ?? 0}
                </span>
              </div>
              <div className="py-2.5 flex justify-between gap-2">
                <span className="text-zinc-400">History / Library / Logs</span>
                <span className="text-white font-mono">
                  {storageStatus?.counts.history ?? 0} / {storageStatus?.counts.library ?? 0} /{' '}
                  {storageStatus?.counts.logs ?? 0}
                </span>
              </div>
              <div className="py-2.5 flex justify-between gap-2">
                <span className="text-zinc-400">Terakhir Disimpan</span>
                <span className="text-zinc-300 font-mono">
                  {storageStatus?.lastSavedAt
                    ? new Date(storageStatus.lastSavedAt).toLocaleTimeString()
                    : '—'}
                </span>
              </div>
            </div>

            <div className="space-y-2 pt-1">
              <button
                type="button"
                disabled={storageBusy}
                onClick={() => void handleFlushServerStorage()}
                className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-[#8cfe00] text-black text-xs font-semibold hover:bg-[#a0ff33] disabled:opacity-50"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                {storageBusy ? 'Memproses...' : 'Simpan Semua ke Server Sekarang'}
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={storageBusy}
                  onClick={() => void handleDownloadEncryptedBackup()}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-white/15 bg-white/5 text-xs font-medium text-white hover:bg-white/10 disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5 text-[#8cfe00]" />
                  Export Vault
                </button>
                <button
                  type="button"
                  disabled={storageBusy}
                  onClick={() => restoreInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-white/15 bg-white/5 text-xs font-medium text-white hover:bg-white/10 disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5 text-[#8cfe00]" />
                  Import Vault
                </button>
              </div>
              <input
                ref={restoreInputRef}
                type="file"
                accept=".json,.baxdev"
                onChange={(e) => void handleRestoreBackupFile(e)}
                className="hidden"
              />
            </div>
          </div>

          <div className="liquid-glass rounded-2xl p-6 space-y-4">
            <h3 className="text-base font-semibold text-white">Runtime Readiness</h3>
            <div className="divide-y divide-white/10 text-xs">
              <div className="py-2.5 flex justify-between">
                <span className="text-zinc-400">FFmpeg Binary</span>
                <span className={system?.ffmpeg.available ? 'text-[#8cfe00] font-mono' : 'text-red-400 font-mono'}>
                  {system?.ffmpeg.available ? 'INSTALLED' : 'MISSING'}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-zinc-400">TikTok Downloader</span>
                <span className="text-[#8cfe00] font-mono">
                  {system?.envConfigured.theresavApiKey || settings.hasTheresavApiKey
                    ? 'THERESAV + FALLBACK'
                    : 'KEYLESS FALLBACK'}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-zinc-400">Vault Encryption</span>
                <span className="text-[#8cfe00] font-mono">
                  {system?.envConfigured.sessionEncryptionKey ? 'PERSISTENT AES-256' : 'AUTO-KEY'}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-zinc-400">YouTube Providers</span>
                <span className="text-[#8cfe00] font-mono">XYLO + NEXRAY</span>
              </div>
            </div>
            <p className="text-xs text-zinc-500 leading-relaxed">
              Semua data (User, Roblox API Key, Theresav/YT Key, Sesi WhatsApp, VIP, Quota, History &amp; Logs) otomatis disimpan terenkripsi di disk server hosting dengan salinan cadangan (.bak).
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

export const LogsView: React.FC<{ logs: BotLogEntry[]; onClear: () => Promise<void> }> = ({
  logs,
  onClear,
}) => {
  const [level, setLevel] = useState<'ALL' | 'INFO' | 'WARN' | 'ERROR'>('ALL');
  const filtered = logs.filter((l) => level === 'ALL' || l.level === level);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs text-zinc-400">Sanitized Runtime &amp; Error Events (Tokens Redacted)</p>
          <h2 className="text-2xl font-semibold text-white">System Logs</h2>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1 p-1 rounded-lg bg-black/60 border border-white/10">
            {(['ALL', 'INFO', 'WARN', 'ERROR'] as const).map((lv) => (
              <button
                key={lv}
                type="button"
                onClick={() => setLevel(lv)}
                className={`px-2.5 py-1 rounded text-xs font-mono transition-colors ${
                  level === lv ? 'bg-[#8cfe00] text-black font-semibold' : 'text-zinc-400 hover:text-white'
                }`}
              >
                {lv}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void onClear()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-white/5 text-xs font-medium text-zinc-300 hover:bg-white/10"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear Logs
          </button>
        </div>
      </div>

      <div className="liquid-glass rounded-2xl p-5">
        {filtered.length === 0 ? (
          <p className="text-sm text-zinc-500 py-8 text-center">No logs recorded yet.</p>
        ) : (
          <div className="divide-y divide-white/5 font-mono text-xs">
            {filtered.map((entry) => (
              <div key={entry.id} className="py-2.5 flex flex-col sm:flex-row sm:items-baseline gap-2">
                <span className="text-zinc-500 tabular-nums shrink-0">
                  {new Date(entry.createdAt).toLocaleTimeString()}
                </span>
                <span
                  className={`font-semibold shrink-0 w-14 ${
                    entry.level === 'ERROR'
                      ? 'text-red-400'
                      : entry.level === 'WARN'
                        ? 'text-amber-300'
                        : 'text-[#8cfe00]'
                  }`}
                >
                  {entry.level}
                </span>
                <span className="text-zinc-400 shrink-0 w-36 truncate">{entry.category}</span>
                <span className="text-zinc-200 break-all">{entry.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
