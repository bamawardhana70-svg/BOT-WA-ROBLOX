import { Crown, Download, Gauge, KeyRound, Search, Shield, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import React, { useState } from 'react';
import { apiRequest, downloadAuthorizedText } from '../../lib/api';
import type {
  BonusLimitRecord,
  BotAdminRecord,
  MusicLibraryItem,
  VipUserRecord,
  WhatsappUserRecord,
} from '../../types/dashboard';

interface UsersViewProps {
  users: WhatsappUserRecord[];
  vipUsers: VipUserRecord[];
  adminUsers?: BotAdminRecord[];
  bonusLimits?: BonusLimitRecord[];
  library: MusicLibraryItem[];
  onRefresh: () => Promise<void>;
}

export const UsersView: React.FC<UsersViewProps> = ({
  users,
  vipUsers,
  adminUsers = [],
  bonusLimits = [],
  library,
  onRefresh,
}) => {
  const [waPhone, setWaPhone] = useState('');
  const [usernameOrId, setUsernameOrId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [vipPhone, setVipPhone] = useState('');
  const [vipDays, setVipDays] = useState('0');
  const [adminPhone, setAdminPhone] = useState('');
  const [limitPhones, setLimitPhones] = useState('');
  const [limitAmount, setLimitAmount] = useState('10');
  const [submitting, setSubmitting] = useState(false);
  const [vipSubmitting, setVipSubmitting] = useState(false);
  const [adminSubmitting, setAdminSubmitting] = useState(false);
  const [limitSubmitting, setLimitSubmitting] = useState(false);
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

  const parsedVipTokens = vipPhone
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const handleAddVip = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setVipSubmitting(true);
    try {
      const daysNum = Number.parseInt(vipDays || '0', 10) || 0;
      const resp = await apiRequest<{
        ok: boolean;
        added: VipUserRecord[];
        invalid: string[];
        skippedOverflow: number;
      }>('/api/vip/batch', {
        method: 'POST',
        body: JSON.stringify({ phones: parsedVipTokens, days: daysNum }),
      });
      const extraNote = [
        resp.skippedOverflow > 0 ? `${resp.skippedOverflow} skipped (max 100/batch)` : '',
        resp.invalid.length > 0 ? `${resp.invalid.length} invalid skipped` : '',
      ]
        .filter(Boolean)
        .join(', ');
      setMessage(
        `Saved ${resp.added.length} VIP member(s) (${daysNum > 0 ? `${daysNum} days` : 'Permanent'})${extraNote ? ` · ${extraNote}` : ''}.`,
      );
      setVipPhone('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add VIP');
    } finally {
      setVipSubmitting(false);
    }
  };

  const parsedAdminTokens = adminPhone
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const handleAddAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setAdminSubmitting(true);
    try {
      const resp = await apiRequest<{
        ok: boolean;
        added: BotAdminRecord[];
        invalid: string[];
        skippedOverflow: number;
      }>('/api/admins/batch', {
        method: 'POST',
        body: JSON.stringify({ phones: parsedAdminTokens }),
      });
      setMessage(`Added ${resp.added.length} Music Menu Admin(s).`);
      setAdminPhone('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add Admin');
    } finally {
      setAdminSubmitting(false);
    }
  };

  const handleRemoveAdmin = async (phone: string) => {
    setError(null);
    try {
      await apiRequest(`/api/admins/${encodeURIComponent(phone)}`, { method: 'DELETE' });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove Admin');
    }
  };

  const handleRemoveVip = async (phone: string) => {
    setError(null);
    try {
      await apiRequest(`/api/vip/${encodeURIComponent(phone)}`, { method: 'DELETE' });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove VIP');
    }
  };

  const parsedLimitTokens = limitPhones
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const handleAddBonusLimit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setLimitSubmitting(true);
    try {
      const amount = Math.max(1, Number.parseInt(limitAmount || '10', 10) || 10);
      const resp = await apiRequest<{
        ok: boolean;
        updated: Array<{ waPhone: string; added: number; totalBonus: number }>;
      }>('/api/limits/add', {
        method: 'POST',
        body: JSON.stringify({ phones: parsedLimitTokens, amount }),
      });
      setMessage(`Added +${amount} bonus limit to ${resp.updated.length} user(s).`);
      setLimitPhones('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add bonus limit');
    } finally {
      setLimitSubmitting(false);
    }
  };

  const handleClearBonusLimit = async (phone: string) => {
    setError(null);
    try {
      await apiRequest(`/api/limits/${encodeURIComponent(phone)}`, { method: 'DELETE' });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear bonus limit');
    }
  };

  const handleExportTxt = async (phone: string) => {
    try {
      await downloadAuthorizedText(
        `/api/library/${encodeURIComponent(phone)}/export`,
        `baxdev-library-${phone}.txt`,
      );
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

      {/* VIP Access Manager (Persisted to Vault & Firebase) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <form onSubmit={(e) => void handleAddVip(e)} className="liquid-glass rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Crown className="w-4 h-4 text-[#8cfe00]" />
              <h3 className="text-base font-semibold text-white">Add VIP Access (Batch s/d 100)</h3>
            </div>
            <span className="text-[11px] font-mono text-zinc-400">
              {Math.min(100, parsedVipTokens.length)}/100
            </span>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400">
              WhatsApp Numbers (1 or up to 100 numbers, separated by newline, comma, or space)
            </label>
            <textarea
              rows={3}
              required
              value={vipPhone}
              onChange={(e) => setVipPhone(e.target.value)}
              placeholder={'6281234567890\n6289876543210\n...'}
              className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white placeholder:text-zinc-600 focus:outline-none focus:border-[#8cfe00]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400">Duration in Days (0 = Permanent)</label>
            <input
              type="number"
              min={0}
              max={3650}
              value={vipDays}
              onChange={(e) => setVipDays(e.target.value)}
              className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
            />
          </div>

          <button
            type="submit"
            disabled={vipSubmitting || parsedVipTokens.length === 0}
            className="w-full py-2.5 rounded-lg bg-[#8cfe00] text-black text-sm font-semibold hover:bg-[#a0ff33] disabled:opacity-50 transition-colors"
          >
            {vipSubmitting
              ? 'Saving VIPs...'
              : parsedVipTokens.length > 1
                ? `Save ${Math.min(100, parsedVipTokens.length)} VIPs to Firebase`
                : 'Save VIP to Firebase'}
          </button>
        </form>

        <div className="liquid-glass rounded-2xl p-6 space-y-4 lg:col-span-2">
          <h3 className="text-base font-semibold text-white">Active VIP Members ({vipUsers.length})</h3>
          {vipUsers.length === 0 ? (
            <p className="text-sm text-zinc-500 py-8 text-center">
              No VIP users yet. Add a VIP here or send .addvip &lt;number&gt; [days] in WhatsApp.
            </p>
          ) : (
            <div className="divide-y divide-white/10">
              {vipUsers.map((v) => (
                <div
                  key={v.waPhone}
                  className="py-3.5 flex items-center justify-between gap-4"
                >
                  <div>
                    <div className="text-sm font-mono font-semibold text-[#8cfe00]">+{v.waPhone}</div>
                    <div className="text-xs text-zinc-400">
                      {v.expiresAt
                        ? `Expires ${new Date(v.expiresAt).toLocaleString()}`
                        : 'Permanent VIP Unlimited'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRemoveVip(v.waPhone)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/30 bg-red-950/30 text-xs font-medium text-red-300 hover:bg-red-950/50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Revoke VIP
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Music Menu Admins Manager */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <form onSubmit={(e) => void handleAddAdmin(e)} className="liquid-glass rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-[#8cfe00]" />
              <h3 className="text-base font-semibold text-white">Add Admin (Menu Musik)</h3>
            </div>
            <span className="text-[11px] font-mono text-zinc-400">
              {Math.min(100, parsedAdminTokens.length)}/100
            </span>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400">
              WhatsApp Numbers (izin akses .music, .musicgc, .addmusic, .skip, .stopmusic)
            </label>
            <textarea
              rows={3}
              required
              value={adminPhone}
              onChange={(e) => setAdminPhone(e.target.value)}
              placeholder={'6281234567890\n6289876543210'}
              className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white placeholder:text-zinc-600 focus:outline-none focus:border-[#8cfe00]"
            />
          </div>

          <button
            type="submit"
            disabled={adminSubmitting || parsedAdminTokens.length === 0}
            className="w-full py-2.5 rounded-lg bg-[#8cfe00] text-black text-sm font-semibold hover:bg-[#a0ff33] disabled:opacity-50 transition-colors"
          >
            {adminSubmitting ? 'Saving Admin...' : 'Add Music Admin'}
          </button>
        </form>

        <div className="liquid-glass rounded-2xl p-6 space-y-4 lg:col-span-2">
          <h3 className="text-base font-semibold text-white">Music Menu Admins ({adminUsers.length})</h3>
          {adminUsers.length === 0 ? (
            <p className="text-sm text-zinc-500 py-8 text-center">
              Only Owner can use Menu Musik right now. Add an admin here or send .addadmin &lt;number&gt; in WhatsApp.
            </p>
          ) : (
            <div className="divide-y divide-white/10">
              {adminUsers.map((a) => (
                <div
                  key={a.waPhone}
                  className="py-3.5 flex items-center justify-between gap-4"
                >
                  <div>
                    <div className="text-sm font-mono font-semibold text-[#8cfe00]">+{a.waPhone}</div>
                    <div className="text-xs text-zinc-400">
                      Added {new Date(a.createdAt).toLocaleString()} · Music Menu Access
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRemoveAdmin(a.waPhone)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/30 bg-red-950/30 text-xs font-medium text-red-300 hover:bg-red-950/50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Revoke Admin
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Bonus Upload Limit Manager */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <form onSubmit={(e) => void handleAddBonusLimit(e)} className="liquid-glass rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Gauge className="w-4 h-4 text-[#8cfe00]" />
              <h3 className="text-base font-semibold text-white">Add Bonus Limit (.addlimit)</h3>
            </div>
            <span className="text-[11px] font-mono text-zinc-400">
              {Math.min(100, parsedLimitTokens.length)}/100
            </span>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400">
              Target Phone / User IDs (tidak hangus saat reset harian)
            </label>
            <textarea
              rows={3}
              required
              value={limitPhones}
              onChange={(e) => setLimitPhones(e.target.value)}
              placeholder={'6281234567890\n6289876543210'}
              className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white placeholder:text-zinc-600 focus:outline-none focus:border-[#8cfe00]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400">Bonus Limit Amount (1 - 10000)</label>
            <input
              type="number"
              min={1}
              max={10000}
              required
              value={limitAmount}
              onChange={(e) => setLimitAmount(e.target.value)}
              className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
            />
          </div>

          <button
            type="submit"
            disabled={limitSubmitting || parsedLimitTokens.length === 0}
            className="w-full py-2.5 rounded-lg bg-[#8cfe00] text-black text-sm font-semibold hover:bg-[#a0ff33] disabled:opacity-50 transition-colors"
          >
            {limitSubmitting ? 'Adding Limit...' : 'Add Bonus Limit'}
          </button>
        </form>

        <div className="liquid-glass rounded-2xl p-6 space-y-4 lg:col-span-2">
          <h3 className="text-base font-semibold text-white">Users with Bonus Limit ({bonusLimits.length})</h3>
          {bonusLimits.length === 0 ? (
            <p className="text-sm text-zinc-500 py-8 text-center">
              Belum ada user dengan bonus limit tambahan. Gunakan form ini atau kirim .addlimit &lt;nomor&gt; &lt;jumlah&gt; di bot.
            </p>
          ) : (
            <div className="divide-y divide-white/10">
              {bonusLimits.map((entry) => (
                <div
                  key={entry.waPhone}
                  className="py-3.5 flex items-center justify-between gap-4"
                >
                  <div>
                    <div className="text-sm font-mono font-semibold text-[#8cfe00]">+{entry.waPhone}</div>
                    <div className="text-xs text-zinc-400">
                      Sisa Bonus Limit: <span className="text-white font-mono">+{entry.bonus}</span> upload
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleClearBonusLimit(entry.waPhone)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/30 bg-red-950/30 text-xs font-medium text-red-300 hover:bg-red-950/50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Reset Bonus
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

interface RobloxApiViewProps {
  users: WhatsappUserRecord[];
  settings?: import('../../types/dashboard').AppSettings;
  onRefresh?: () => Promise<void>;
}

export const RobloxApiView: React.FC<RobloxApiViewProps> = ({ users, settings, onRefresh }) => {
  const [usernameOrId, setUsernameOrId] = useState(settings?.defaultRobloxUsername || '');
  const [apiKey, setApiKey] = useState('');
  const [saveToServer, setSaveToServer] = useState(true);
  const [verifyResult, setVerifyResult] = useState<Record<string, unknown> | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  const [selectedPhone, setSelectedPhone] = useState(
    users[0]?.waPhone || (settings?.hasDefaultRobloxApiKey ? '__server_default__' : ''),
  );
  const [assetId, setAssetId] = useState('');
  const [universeId, setUniverseId] = useState('');
  const [assetResult, setAssetResult] = useState<string | null>(null);

  const activePhone =
    selectedPhone ||
    users[0]?.waPhone ||
    (settings?.hasDefaultRobloxApiKey ? '__server_default__' : '');

  const handleTestKey = async (e: React.FormEvent, useSavedKey = false) => {
    e.preventDefault();
    setVerifyError(null);
    setVerifyResult(null);
    setTesting(true);
    try {
      const resp = await apiRequest<Record<string, unknown>>('/api/roblox/validate', {
        method: 'POST',
        body: JSON.stringify({
          usernameOrId: usernameOrId.trim() || settings?.defaultRobloxUsername || '',
          apiKey: useSavedKey ? '' : apiKey.trim(),
          useSavedKey,
          saveToServer: useSavedKey ? false : saveToServer,
        }),
      });
      setVerifyResult(resp);
      if (resp.savedOnServer && onRefresh) {
        await onRefresh();
      }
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
          Direct Roblox Open Cloud API · Introspect, Safe Probe, Asset Inspection &amp; Server Key Vault
        </p>
        <h2 className="text-2xl font-semibold text-white">Roblox Open Cloud Tools</h2>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form onSubmit={(e) => void handleTestKey(e, false)} className="liquid-glass rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[#8cfe00]" />
              <h3 className="text-base font-semibold text-white">Username &amp; API Key Probe</h3>
            </div>
            {settings?.hasDefaultRobloxApiKey && (
              <span className="text-[11px] font-mono text-[#8cfe00]">
                Saved: {settings.defaultRobloxKeyMasked || 'Encrypted'}
              </span>
            )}
          </div>

          <input
            type="text"
            required={!settings?.defaultRobloxUsername}
            value={usernameOrId}
            onChange={(e) => setUsernameOrId(e.target.value)}
            placeholder={settings?.defaultRobloxUsername || 'Roblox username or User ID'}
            className="w-full rounded-lg bg-black/70 border border-white/15 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[#8cfe00]"
          />

          <input
            type="password"
            required={!settings?.hasDefaultRobloxApiKey}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={
              settings?.hasDefaultRobloxApiKey
                ? `Tersimpan di server (${settings.defaultRobloxKeyMasked}) — isi untuk ganti`
                : 'Roblox Open Cloud API Key (akan disimpan terenkripsi)'
            }
            className="w-full rounded-lg bg-black/70 border border-white/15 px-3.5 py-2.5 text-sm font-mono text-white focus:outline-none focus:border-[#8cfe00]"
          />

          <label className="flex items-center gap-2 text-xs text-zinc-300 select-none cursor-pointer">
            <input
              type="checkbox"
              checked={saveToServer}
              onChange={(e) => setSaveToServer(e.target.checked)}
              className="rounded border-white/20 bg-black/70 accent-[#8cfe00]"
            />
            <span>Simpan Roblox API Key terenkripsi di server hosting</span>
          </label>

          <div className="flex flex-wrap gap-2.5">
            <button
              type="submit"
              disabled={testing || (!apiKey.trim() && !settings?.hasDefaultRobloxApiKey)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#8cfe00] text-black text-sm font-semibold hover:bg-[#a0ff33] disabled:opacity-50"
            >
              <ShieldCheck className="w-4 h-4" />
              {testing ? 'Probing Roblox API...' : saveToServer && apiKey.trim() ? 'Validasi & Simpan ke Server' : 'Run Live Validation'}
            </button>

            {settings?.hasDefaultRobloxApiKey && !apiKey.trim() && (
              <button
                type="button"
                disabled={testing}
                onClick={(e) => void handleTestKey(e, true)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-white/15 bg-white/5 text-white text-sm font-medium hover:bg-white/10 disabled:opacity-50"
              >
                <KeyRound className="w-4 h-4 text-[#8cfe00]" />
                Test Key Tersimpan
              </button>
            )}
          </div>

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
            {users.length === 0 && !settings?.hasDefaultRobloxApiKey ? (
              <option value="">No linked user or saved key available</option>
            ) : (
              <>
                {settings?.hasDefaultRobloxApiKey && (
                  <option value="__server_default__">
                    Server Default Key ({settings.defaultRobloxUsername || settings.defaultRobloxKeyMasked})
                  </option>
                )}
                {users.map((u) => (
                  <option key={u.waPhone} value={u.waPhone}>
                    +{u.waPhone} ({u.robloxUsername})
                  </option>
                ))}
              </>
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
