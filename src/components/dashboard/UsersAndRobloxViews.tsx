import { Download, KeyRound, Search, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import React, { useState } from 'react';
import { apiRequest } from '../../lib/api';
import { auth } from '../../firebase';
import type { MusicLibraryItem, WhatsappUserRecord } from '../../types/dashboard';

interface UsersViewProps {
  users: WhatsappUserRecord[];
  library: MusicLibraryItem[];
  onRefresh: () => Promise<void>;
}

export const UsersView: React.FC<UsersViewProps> = ({ users, library, onRefresh }) => {
  const [waPhone, setWaPhone] = useState('');
  const [usernameOrId, setUsernameOrId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleLinkUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setSubmitting(true);
    try {
      const resp = await apiRequest<{ ok: boolean; user: WhatsappUserRecord }>(
        '/api/roblox/link',
        {
          method: 'POST',
          body: JSON.stringify({ waPhone, usernameOrId, apiKey }),
        },
      );
      setMessage(
        `Linked +${resp.user.waPhone} to Roblox ${resp.user.robloxUsername} (${resp.user.robloxUserId})`,
      );
      setApiKey('');
      setUsernameOrId('');
      setWaPhone('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to link account');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteUser = async (phone: string) => {
    setError(null);
    try {
      await apiRequest(`/api/users/${encodeURIComponent(phone)}`, { method: 'DELETE' });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove user');
    }
  };

  const handleExportTxt = async (phone: string) => {
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) return;
      const resp = await fetch(`/api/library/${encodeURIComponent(phone)}/export`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!resp.ok) throw new Error('Export failed');
      const text = await resp.text();
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `baxdev-library-${phone}.txt`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export TXT');
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-xs text-zinc-400">
          Per-User Encrypted Credential Isolation · WhatsApp &harr; Roblox Open Cloud
        </p>
        <h2 className="text-2xl font-semibold text-white">User Management &amp; Libraries</h2>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}
      {message && (
        <div className="rounded-xl border border-[#8cfe00]/30 bg-[#071503] px-4 py-3 text-sm text-[#8cfe00]">
          {message}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <form onSubmit={(e) => void handleLinkUser(e)} className="liquid-glass rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-[#8cfe00]" />
            <h3 className="text-base font-semibold text-white">Link WhatsApp User</h3>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400">WhatsApp Phone (Digits)</label>
            <input
              type="text"
              required
              value={waPhone}
              onChange={(e) => setWaPhone(e.target.value.replace(/\D/g, ''))}
              placeholder="6281234567890"
              className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400">Roblox Username or User ID</label>
            <input
              type="text"
              required
              value={usernameOrId}
              onChange={(e) => setUsernameOrId(e.target.value)}
              placeholder="BamaWardhana"
              className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm text-white focus:outline-none focus:border-[#8cfe00]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400">User Roblox Open Cloud API Key</label>
            <input
              type="password"
              required
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="Encrypted before storage"
              className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 rounded-lg bg-[#8cfe00] text-black text-sm font-semibold hover:bg-[#a0ff33] disabled:opacity-50 transition-colors"
          >
            {submitting ? 'Validating & Encrypting...' : 'Validate & Link Account'}
          </button>
        </form>

        <div className="liquid-glass rounded-2xl p-6 space-y-4 lg:col-span-2">
          <h3 className="text-base font-semibold text-white">Linked Accounts ({users.length})</h3>
          {users.length === 0 ? (
            <p className="text-sm text-zinc-500 py-8 text-center">
              No users linked yet. Users can also self-link in WhatsApp via .roblox username API_KEY.
            </p>
          ) : (
            <div className="divide-y divide-white/10">
              {users.map((u) => {
                const userTracks = library.filter((l) => l.waPhone === u.waPhone);
                return (
                  <div
                    key={u.waPhone}
                    className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-10 h-10 rounded-full bg-white/10 overflow-hidden shrink-0 flex items-center justify-center">
                        {u.robloxAvatarUrl ? (
                          <img
                            src={u.robloxAvatarUrl}
                            alt={u.robloxUsername}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <span className="text-xs font-mono text-zinc-400">RBX</span>
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white truncate">
                          {u.robloxDisplayName} (@{u.robloxUsername})
                        </div>
                        <div className="text-xs text-zinc-400 font-mono tabular-nums truncate">
                          WA +{u.waPhone} · ID {u.robloxUserId} · Key {u.keyMasked}
                        </div>
                        <div className="text-xs text-zinc-500 truncate mt-0.5">
                          {userTracks.length} library tracks · {u.validationDetail}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleExportTxt(u.waPhone)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-white/5 text-xs font-medium text-white hover:bg-white/10"
                      >
                        <Download className="w-3.5 h-3.5 text-[#8cfe00]" />
                        Export TXT
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteUser(u.waPhone)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/30 bg-red-950/30 text-xs font-medium text-red-300 hover:bg-red-950/50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Remove
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export const RobloxApiView: React.FC<{ users: WhatsappUserRecord[] }> = ({ users }) => {
  const [usernameOrId, setUsernameOrId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [verifyResult, setVerifyResult] = useState<Record<string, unknown> | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  const [selectedPhone, setSelectedPhone] = useState(users[0]?.waPhone || '');
  const [assetId, setAssetId] = useState('');
  const [universeId, setUniverseId] = useState('');
  const [assetResult, setAssetResult] = useState<string | null>(null);

  const activePhone = selectedPhone || users[0]?.waPhone || '';

  const handleTestKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setVerifyError(null);
    setVerifyResult(null);
    setTesting(true);
    try {
      const resp = await apiRequest<Record<string, unknown>>('/api/roblox/validate', {
        method: 'POST',
        body: JSON.stringify({ usernameOrId, apiKey }),
      });
      setVerifyResult(resp);
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : 'Validation error');
    } finally {
      setTesting(false);
    }
  };

  const handleInspectAsset = async () => {
    setAssetResult(null);
    try {
      const resp = await apiRequest<{ asset: unknown }>('/api/roblox/inspect', {
        method: 'POST',
        body: JSON.stringify({ waPhone: activePhone, assetId }),
      });
      setAssetResult(JSON.stringify(resp.asset, null, 2));
    } catch (err) {
      setAssetResult(`Error: ${err instanceof Error ? err.message : 'failed'}`);
    }
  };

  const handleGrantPermission = async () => {
    setAssetResult(null);
    try {
      const resp = await apiRequest<{ result: unknown }>('/api/roblox/permissions', {
        method: 'PATCH',
        body: JSON.stringify({ waPhone: activePhone, assetId, universeId, action: 'Use' }),
      });
      setAssetResult(`Permission granted: ${JSON.stringify(resp.result, null, 2)}`);
    } catch (err) {
      setAssetResult(`Error: ${err instanceof Error ? err.message : 'failed'}`);
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-xs text-zinc-400">
          Direct Roblox Open Cloud API · Introspect, Safe Probe, Asset Inspection &amp; Experience Permissions
        </p>
        <h2 className="text-2xl font-semibold text-white">Roblox Open Cloud Tools</h2>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form onSubmit={(e) => void handleTestKey(e)} className="liquid-glass rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#8cfe00]" />
            <h3 className="text-base font-semibold text-white">Username &amp; API Key Probe</h3>
          </div>

          <input
            type="text"
            required
            value={usernameOrId}
            onChange={(e) => setUsernameOrId(e.target.value)}
            placeholder="Roblox username or User ID"
            className="w-full rounded-lg bg-black/70 border border-white/15 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[#8cfe00]"
          />

          <input
            type="password"
            required
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="Roblox Open Cloud API Key (not saved)"
            className="w-full rounded-lg bg-black/70 border border-white/15 px-3.5 py-2.5 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
          />

          <button
            type="submit"
            disabled={testing}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#8cfe00] text-black text-sm font-semibold hover:bg-[#a0ff33] disabled:opacity-50"
          >
            <ShieldCheck className="w-4 h-4" />
            {testing ? 'Probing Roblox API...' : 'Run Live Validation'}
          </button>

          {verifyError && (
            <div className="rounded-lg border border-red-500/30 bg-red-950/30 p-3 text-xs text-red-200">
              {verifyError}
            </div>
          )}
          {verifyResult && (
            <pre className="rounded-xl bg-black/80 border border-white/10 p-4 text-xs font-mono text-zinc-200 overflow-x-auto">
              {JSON.stringify(verifyResult, null, 2)}
            </pre>
          )}
        </form>

        <div className="liquid-glass rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <Search className="w-4 h-4 text-[#8cfe00]" />
            <h3 className="text-base font-semibold text-white">Asset Inspection &amp; Experience Access</h3>
          </div>

          <select
            value={activePhone}
            onChange={(e) => setSelectedPhone(e.target.value)}
            className="w-full rounded-lg bg-black/70 border border-white/15 px-3.5 py-2.5 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
          >
            {users.length === 0 ? (
              <option value="">No linked user available</option>
            ) : (
              users.map((u) => (
                <option key={u.waPhone} value={u.waPhone}>
                  +{u.waPhone} ({u.robloxUsername})
                </option>
              ))
            )}
          </select>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              value={assetId}
              onChange={(e) => setAssetId(e.target.value.replace(/\D/g, ''))}
              placeholder="Asset ID (e.g. 123456789)"
              className="rounded-lg bg-black/70 border border-white/15 px-3.5 py-2.5 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
            />
            <input
              type="text"
              value={universeId}
              onChange={(e) => setUniverseId(e.target.value.replace(/\D/g, ''))}
              placeholder="Universe ID (for permission)"
              className="rounded-lg bg-black/70 border border-white/15 px-3.5 py-2.5 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
            />
          </div>

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={!activePhone || !assetId}
              onClick={() => void handleInspectAsset()}
              className="px-4 py-2 rounded-lg border border-white/15 bg-white/5 text-sm font-medium text-white hover:bg-white/10 disabled:opacity-40"
            >
              Inspect Moderation
            </button>
            <button
              type="button"
              disabled={!activePhone || !assetId || !universeId}
              onClick={() => void handleGrantPermission()}
              className="px-4 py-2 rounded-lg bg-[#8cfe00] text-black text-sm font-semibold hover:bg-[#a0ff33] disabled:opacity-40"
            >
              Grant Experience Use
            </button>
          </div>

          {assetResult && (
            <pre className="rounded-xl bg-black/80 border border-white/10 p-4 text-xs font-mono text-zinc-200 overflow-x-auto">
              {assetResult}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
};
