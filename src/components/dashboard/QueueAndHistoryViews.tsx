import { Ban, ExternalLink, Play, Search, Sparkles } from 'lucide-react';
import React, { useState } from 'react';
import { apiRequest } from '../../lib/api';
import type {
  PlaybackSpeed,
  UploadHistoryItem,
  UploadQueueItem,
  WhatsappUserRecord,
} from '../../types/dashboard';

const SPEEDS: PlaybackSpeed[] = ['1x', '1.25x', '1.5x', '2x', '3x', '4x'];

interface QueueViewProps {
  users: WhatsappUserRecord[];
  queues: UploadQueueItem[];
  onRefresh: () => Promise<void>;
}

interface ResolvedDraft {
  index: number;
  sourceUrl: string;
  platform?: 'youtube' | 'tiktok';
  title?: string;
  speed: PlaybackSpeed;
  valid: boolean;
  error?: string;
  warning?: string;
}

export const UploadQueueView: React.FC<QueueViewProps> = ({ users, queues, onRefresh }) => {
  const [selectedPhone, setSelectedPhone] = useState(users[0]?.waPhone || '');
  const [linksRaw, setLinksRaw] = useState('');
  const [drafts, setDrafts] = useState<ResolvedDraft[]>([]);
  const [globalSpeed, setGlobalSpeed] = useState<PlaybackSpeed>('1x');
  const [resolving, setResolving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activePhone = selectedPhone || users[0]?.waPhone || '';

  const handleResolveLinks = async () => {
    setError(null);
    const urls = Array.from(
      new Set(
        linksRaw
          .split(/[\s\n]+/)
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ).slice(0, 100);

    if (urls.length === 0) {
      setError('Paste 1 to 100 YouTube or TikTok URLs first.');
      return;
    }

    setResolving(true);
    try {
      const resp = await apiRequest<{ ok: boolean; tracks: Array<Omit<ResolvedDraft, 'speed'>> }>(
        '/api/upload/resolve-preview',
        {
          method: 'POST',
          body: JSON.stringify({ urls }),
        },
      );
      setDrafts(resp.tracks.map((t) => ({ ...t, speed: globalSpeed })));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve links');
    } finally {
      setResolving(false);
    }
  };

  const applySpeedToAll = (sp: PlaybackSpeed) => {
    setGlobalSpeed(sp);
    setDrafts((prev) => prev.map((d) => ({ ...d, speed: sp })));
  };

  const handleConfirmBatch = async () => {
    setError(null);
    const validTracks = drafts.filter((d) => d.valid);
    if (!activePhone) {
      setError('Link a WhatsApp user with a Roblox account before uploading.');
      return;
    }
    if (validTracks.length === 0) {
      setError('No valid tracks to upload.');
      return;
    }

    setSubmitting(true);
    try {
      await apiRequest('/api/upload/batch', {
        method: 'POST',
        body: JSON.stringify({
          waPhone: activePhone,
          tracks: validTracks.map((t) => ({
            sourceUrl: t.sourceUrl,
            title: t.title || 'Audio Track',
            speed: t.speed,
          })),
        }),
      });
      setDrafts([]);
      setLinksRaw('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start batch');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelActive = async (waPhone: string) => {
    try {
      await apiRequest('/api/upload/cancel', {
        method: 'POST',
        body: JSON.stringify({ waPhone }),
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel queue');
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-xs text-zinc-400">
          Multi-Link Batch Processing · FFmpeg Atempo Speed · Roblox Open Cloud Upload
        </p>
        <h2 className="text-2xl font-semibold text-white">Upload Queue &amp; Batch Launcher</h2>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {/* Batch Composer */}
      <div className="liquid-glass rounded-2xl p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <h3 className="text-base font-semibold text-white">New Multi-Link Upload Batch</h3>
          <div className="flex items-center gap-3">
            <label htmlFor="batch-user" className="text-xs text-zinc-400 whitespace-nowrap">
              Target User:
            </label>
            <select
              id="batch-user"
              value={activePhone}
              onChange={(e) => setSelectedPhone(e.target.value)}
              className="rounded-lg bg-black/70 border border-white/15 px-3 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-[#8cfe00]"
            >
              {users.length === 0 ? (
                <option value="">No linked users</option>
              ) : (
                users.map((u) => (
                  <option key={u.waPhone} value={u.waPhone}>
                    +{u.waPhone} ({u.robloxUsername})
                  </option>
                ))
              )}
            </select>
          </div>
        </div>

        <textarea
          rows={4}
          value={linksRaw}
          onChange={(e) => setLinksRaw(e.target.value)}
          placeholder="Paste YouTube or TikTok URLs separated by spaces or new lines (max 100 links)..."
          className="w-full rounded-xl bg-black/70 border border-white/15 p-4 text-sm font-mono text-white placeholder:text-zinc-600 focus:outline-none focus:border-[#8cfe00]"
        />

        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-zinc-400 mr-1">Global Speed:</span>
            {SPEEDS.map((sp) => (
              <button
                key={sp}
                type="button"
                onClick={() => applySpeedToAll(sp)}
                className={`px-3 py-1.5 rounded-lg text-xs font-mono font-medium transition-colors ${
                  globalSpeed === sp
                    ? 'bg-[#8cfe00] text-black'
                    : 'bg-white/5 text-zinc-300 hover:bg-white/10 border border-white/10'
                }`}
              >
                {sp}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={resolving}
            onClick={() => void handleResolveLinks()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-white/15 bg-white/5 text-sm font-medium text-white hover:bg-white/10 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <Sparkles className="w-4 h-4 text-[#8cfe00]" />
            {resolving ? 'Resolving Titles...' : 'Preview & Set Speeds'}
          </button>
        </div>

        {drafts.length > 0 && (
          <div className="pt-4 border-t border-white/10 space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-white">
                Per-Track Playback Speed Configuration ({drafts.filter((d) => d.valid).length} valid)
              </span>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleConfirmBatch()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#8cfe00] text-black text-sm font-semibold hover:bg-[#a0ff33] disabled:opacity-50 transition-colors"
              >
                <Play className="w-4 h-4" />
                {submitting ? 'Starting...' : 'Confirm & Start Upload'}
              </button>
            </div>

            <div className="divide-y divide-white/10">
              {drafts.map((track, idx) => (
                <div
                  key={track.sourceUrl}
                  className="py-3 flex flex-col md:flex-row md:items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-white truncate">
                      {idx + 1}. {track.title || track.sourceUrl}
                    </div>
                    <div className="text-xs text-zinc-500 font-mono truncate">
                      {track.valid ? `${track.platform?.toUpperCase()} · ${track.sourceUrl}` : track.error}
                    </div>
                  </div>
                  {track.valid && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      {SPEEDS.map((sp) => (
                        <button
                          key={sp}
                          type="button"
                          onClick={() =>
                            setDrafts((prev) =>
                              prev.map((d, i) => (i === idx ? { ...d, speed: sp } : d)),
                            )
                          }
                          className={`px-2.5 py-1 rounded text-xs font-mono transition-colors ${
                            track.speed === sp
                              ? 'bg-[#8cfe00] text-black font-semibold'
                              : 'bg-white/5 text-zinc-400 hover:text-white'
                          }`}
                        >
                          {sp}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Live Queue Table */}
      <div className="liquid-glass rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold text-white">Live &amp; Recent Queue Jobs</h3>
          {queues.some((q) => q.status !== 'SUCCESS' && q.status !== 'FAILED') && activePhone && (
            <button
              type="button"
              onClick={() => void handleCancelActive(activePhone)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/30 bg-red-950/30 text-xs font-medium text-red-300 hover:bg-red-950/50"
            >
              <Ban className="w-3.5 h-3.5" />
              Cancel Active Batch
            </button>
          )}
        </div>

        {queues.length === 0 ? (
          <p className="text-sm text-zinc-500 py-6 text-center">
            Queue is empty. Jobs launched via WhatsApp .upload or the composer above will appear here in real time.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-white/10 text-xs text-zinc-400">
                  <th className="py-2.5 pr-4 font-medium">Title</th>
                  <th className="py-2.5 px-3 font-medium">WA User</th>
                  <th className="py-2.5 px-3 font-medium">Speed</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 pl-3 font-medium text-right">Asset / Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 text-sm">
                {queues.map((item) => (
                  <tr key={item.id}>
                    <td className="py-3 pr-4">
                      <div className="font-medium text-white max-w-[260px] truncate">{item.title}</div>
                      <div className="text-xs text-zinc-500 font-mono truncate max-w-[260px]">
                        {item.platform.toUpperCase()} · {item.id}
                      </div>
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums text-xs text-zinc-300">
                      +{item.waPhone}
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums text-xs text-zinc-200">
                      {item.speed}
                    </td>
                    <td className="py-3 px-3 text-xs font-mono font-semibold">
                      <span
                        className={
                          item.status === 'SUCCESS'
                            ? 'text-[#8cfe00]'
                            : item.status === 'FAILED'
                              ? 'text-red-400'
                              : 'text-amber-300'
                        }
                      >
                        {item.status}
                      </span>
                    </td>
                    <td className="py-3 pl-3 text-right text-xs font-mono">
                      {item.assetId ? (
                        <a
                          href={`https://create.roblox.com/store/asset/${item.assetId}`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[#8cfe00] hover:underline inline-flex items-center gap-1"
                        >
                          {item.assetId}
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      ) : item.error ? (
                        <span className="text-red-400 max-w-[220px] inline-block truncate">
                          {item.error}
                        </span>
                      ) : (
                        <span className="text-zinc-500">{item.operationPath ? 'Polling...' : '—'}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export const UploadHistoryView: React.FC<{ history: UploadHistoryItem[] }> = ({ history }) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'SUCCESS' | 'FAILED'>('ALL');

  const filtered = history.filter((item) => {
    if (statusFilter !== 'ALL' && item.status !== statusFilter) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      item.title.toLowerCase().includes(q) ||
      item.waPhone.includes(q) ||
      (item.assetId || '').includes(q)
    );
  });

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-xs text-zinc-400">Audit Trail · Roblox Audio Asset IDs &amp; Errors</p>
        <h2 className="text-2xl font-semibold text-white">Upload History</h2>
      </div>

      <div className="liquid-glass rounded-2xl p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by title, Asset ID, or WhatsApp phone..."
              className="w-full rounded-lg bg-black/70 border border-white/15 pl-10 pr-4 py-2 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-[#8cfe00]"
            />
          </div>

          <div className="flex items-center gap-1 p-1 rounded-lg bg-black/60 border border-white/10">
            {(['ALL', 'SUCCESS', 'FAILED'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                  statusFilter === st
                    ? 'bg-[#8cfe00] text-black font-semibold'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        {filtered.length === 0 ? (
          <p className="text-sm text-zinc-500 py-8 text-center">No matching upload history entries.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-white/10 text-xs text-zinc-400">
                  <th className="py-2.5 pr-4 font-medium">Title</th>
                  <th className="py-2.5 px-3 font-medium">WA Phone</th>
                  <th className="py-2.5 px-3 font-medium">Platform</th>
                  <th className="py-2.5 px-3 font-medium">Speed</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium">Asset / Error</th>
                  <th className="py-2.5 pl-3 font-medium text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 text-sm">
                {filtered.map((item) => (
                  <tr key={item.id}>
                    <td className="py-3 pr-4 font-medium text-white max-w-[220px] truncate">
                      {item.title}
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums text-xs text-zinc-300">
                      +{item.waPhone}
                    </td>
                    <td className="py-3 px-3 font-mono text-xs uppercase text-zinc-400">
                      {item.platform}
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums text-xs text-zinc-300">
                      {item.speed}
                    </td>
                    <td className="py-3 px-3 font-mono text-xs font-semibold">
                      <span className={item.status === 'SUCCESS' ? 'text-[#8cfe00]' : 'text-red-400'}>
                        {item.status}
                      </span>
                    </td>
                    <td className="py-3 px-3 font-mono text-xs">
                      {item.assetId ? (
                        <a
                          href={`https://create.roblox.com/store/asset/${item.assetId}`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[#8cfe00] hover:underline"
                        >
                          {item.assetId}
                        </a>
                      ) : (
                        <span className="text-red-400 max-w-[200px] inline-block truncate">
                          {item.error || 'Failed'}
                        </span>
                      )}
                    </td>
                    <td className="py-3 pl-3 text-right font-mono tabular-nums text-xs text-zinc-500">
                      {new Date(item.updatedAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
