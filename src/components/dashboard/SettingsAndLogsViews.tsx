import { Save, Trash2 } from 'lucide-react';
import React, { useState } from 'react';
import { apiRequest } from '../../lib/api';
import type { AppSettings, BotLogEntry, DashboardStateResponse, PlaybackSpeed } from '../../types/dashboard';

interface SettingsViewProps {
  settings: AppSettings;
  system?: DashboardStateResponse['system'];
  onUpdated: (settings: AppSettings) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ settings, system, onUpdated }) => {
  const [form, setForm] = useState<AppSettings>(settings);
  const [theresavApiKey, setTheresavApiKey] = useState('');
  const [ytBackendSecret, setYtBackendSecret] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedMsg(null);
    try {
      const resp = await apiRequest<{ ok: boolean; settings: AppSettings }>('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          ...form,
          ...(theresavApiKey.trim() ? { theresavApiKey: theresavApiKey.trim() } : {}),
          ...(ytBackendSecret.trim() ? { ytBackendSecret: ytBackendSecret.trim() } : {}),
        }),
      });
      onUpdated(resp.settings);
      setTheresavApiKey('');
      setYtBackendSecret('');
      setSavedMsg('Operational settings updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-xs text-zinc-400">Concurrency Limits, Audio Guardrails &amp; Provider Configuration (Zero .env Required)</p>
        <h2 className="text-2xl font-semibold text-white">Settings</h2>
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
          <h3 className="text-base font-semibold text-white">Audio, Queue &amp; Provider Settings</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400">Max Links Per Batch (1-20)</label>
              <input
                type="number"
                min={1}
                max={20}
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
              <label className="text-xs text-zinc-400">
                Theresav API Key (Optional · Fallback Active)
              </label>
              <input
                type="password"
                value={theresavApiKey}
                onChange={(e) => setTheresavApiKey(e.target.value)}
                placeholder={settings.hasTheresavApiKey ? 'Saved (encrypted) — enter to replace' : 'Optional — keyless fallback active'}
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
              <label className="text-xs text-zinc-400">Custom YT Backend Secret (Optional)</label>
              <input
                type="password"
                value={ytBackendSecret}
                onChange={(e) => setYtBackendSecret(e.target.value)}
                placeholder={settings.hasYtBackendSecret ? 'Saved (encrypted) — enter to replace' : 'Optional'}
                className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#8cfe00] text-black text-sm font-semibold hover:bg-[#a0ff33] disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </form>

        <div className="liquid-glass rounded-2xl p-6 space-y-4">
          <h3 className="text-base font-semibold text-white">Runtime Readiness</h3>
          <div className="divide-y divide-white/10 text-xs">
            <div className="py-3 flex justify-between">
              <span className="text-zinc-400">FFmpeg Binary</span>
              <span className={system?.ffmpeg.available ? 'text-[#8cfe00] font-mono' : 'text-red-400 font-mono'}>
                {system?.ffmpeg.available ? 'INSTALLED' : 'MISSING'}
              </span>
            </div>
            <div className="py-3 flex justify-between">
              <span className="text-zinc-400">TikTok Downloader</span>
              <span className="text-[#8cfe00] font-mono">
                {system?.envConfigured.theresavApiKey || settings.hasTheresavApiKey ? 'THERESAV + FALLBACK' : 'KEYLESS FALLBACK'}
              </span>
            </div>
            <div className="py-3 flex justify-between">
              <span className="text-zinc-400">Vault Encryption</span>
              <span className="text-[#8cfe00] font-mono">
                {system?.envConfigured.sessionEncryptionKey ? 'PERSISTENT AES-256' : 'AUTO-KEY'}
              </span>
            </div>
            <div className="py-3 flex justify-between">
              <span className="text-zinc-400">YouTube Providers</span>
              <span className="text-[#8cfe00] font-mono">XYLO + NEXRAY</span>
            </div>
            <div className="py-3 flex justify-between">
              <span className="text-zinc-400">Bot Command Prefix</span>
              <span className="text-[#8cfe00] font-mono">.menu / .upload</span>
            </div>
          </div>
          <p className="text-xs text-zinc-500 leading-relaxed">
            No manual .env file is required. Optional provider keys entered here are encrypted with AES-256-GCM on the server and never returned to the browser.
          </p>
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
