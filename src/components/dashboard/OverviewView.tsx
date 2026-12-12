import { ArrowUpRight, KeyRound, Layers, Link2, Music2, RefreshCw, Send, Smartphone } from 'lucide-react';
import React from 'react';
import type { DashboardPage, DashboardStateResponse } from '../../types/dashboard';

interface OverviewViewProps {
  data: DashboardStateResponse;
  onNavigate: (page: DashboardPage) => void;
  onRefresh: () => Promise<void>;
}

function formatDurationSec(totalSec: number): string {
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const OverviewView: React.FC<OverviewViewProps> = ({ data, onNavigate, onRefresh }) => {
  const { session, stats, history, system } = data;
  const successRate =
    stats.totalUploads > 0
      ? Math.round((stats.successUploads / stats.totalUploads) * 100)
      : 0;

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-zinc-400">
            BAXDEV Operations · Single-Host AI Studio &amp; Cloud Run Architecture
          </p>
          <h2 className="text-2xl md:text-3xl font-semibold tracking-tight text-white">
            WhatsApp &amp; Telegram Bot Command Center
          </h2>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => void onRefresh()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-white/10 bg-white/5 text-sm font-medium text-white hover:bg-white/10 transition-colors whitespace-nowrap"
          >
            <RefreshCw className="w-4 h-4" />
            Refresh State
          </button>
          <button
            type="button"
            onClick={() => onNavigate('telegram')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-white/15 bg-white/5 text-sm font-medium text-white hover:bg-white/10 transition-colors whitespace-nowrap"
          >
            <Send className="w-4 h-4 text-[#8cfe00]" />
            Telegram Bot
          </button>
          <button
            type="button"
            onClick={() => onNavigate('pairing')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#8cfe00] text-black text-sm font-semibold hover:bg-[#a0ff33] transition-colors whitespace-nowrap"
          >
            <KeyRound className="w-4 h-4" />
            Pair WhatsApp
          </button>
        </div>
      </div>

      {/* Primary KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="liquid-glass rounded-xl p-5 space-y-2">
          <span className="text-xs text-zinc-400">WA &amp; Telegram Bots</span>
          <div className="text-lg font-semibold font-mono tabular-nums text-white">
            {session.status}
          </div>
          <div className="text-xs text-zinc-500 font-mono tabular-nums truncate">
            {session.phoneNumber ? `+${session.phoneNumber}` : 'WA Unpaired'} · TG{' '}
            {data.telegram?.botUsername ? `@${data.telegram.botUsername}` : data.telegram?.status || 'OFF'}
          </div>
        </div>

        <div className="liquid-glass rounded-xl p-5 space-y-2">
          <span className="text-xs text-zinc-400">Linked Users</span>
          <div className="text-2xl font-semibold font-mono tabular-nums text-white">
            {stats.totalUsers}
          </div>
          <div className="text-xs text-zinc-500">Isolated Roblox keys</div>
        </div>

        <div className="liquid-glass rounded-xl p-5 space-y-2">
          <span className="text-xs text-zinc-400">Active Queue</span>
          <div className="text-2xl font-semibold font-mono tabular-nums text-[#8cfe00]">
            {stats.activeQueueCount}
          </div>
          <div className="text-xs text-zinc-500">
            Max {data.settings.maxLinksPerBatch || 20} · VIP 100 links
          </div>
        </div>

        <div className="liquid-glass rounded-xl p-5 space-y-2">
          <span className="text-xs text-zinc-400">Total Uploads</span>
          <div className="text-2xl font-semibold font-mono tabular-nums text-white">
            {stats.totalUploads}
          </div>
          <div className="text-xs text-zinc-500 font-mono tabular-nums">
            {successRate}% success · {stats.libraryCount} saved
          </div>
        </div>

        <div className="liquid-glass rounded-xl p-5 space-y-2 col-span-2 lg:col-span-1">
          <span className="text-xs text-zinc-400">Server Uptime</span>
          <div className="text-2xl font-semibold font-mono tabular-nums text-white">
            {formatDurationSec(system?.uptimeSec || 0)}
          </div>
          <div className="text-xs text-zinc-500">
            FFmpeg {system?.ffmpeg.available ? 'Ready' : 'Missing'}
          </div>
        </div>
      </div>

      {/* Main Split: Session & Quick Workflow Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="liquid-glass rounded-2xl p-6 space-y-5 lg:col-span-2">
          <div className="flex items-center justify-between border-b border-white/10 pb-4">
            <div>
              <h3 className="text-base font-semibold text-white">Recent Upload Activity</h3>
              <p className="text-xs text-zinc-400 mt-0.5">
                Verified Roblox Open Cloud audio operations
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#8cfe00] hover:underline whitespace-nowrap"
            >
              View All History
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {history.length === 0 ? (
            <div className="py-10 text-center space-y-3">
              <Music2 className="w-8 h-8 text-zinc-600 mx-auto" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-zinc-300">No uploads processed yet</p>
                <p className="text-xs text-zinc-500 max-w-md mx-auto">
                  Link a WhatsApp user with a Roblox Open Cloud key and send .upload or launch a batch directly from the Queue console.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('queue')}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#8cfe00] text-black text-xs font-semibold hover:bg-[#a0ff33] transition-colors"
              >
                Open Upload Queue
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-white/10 text-xs text-zinc-400">
                    <th className="py-2.5 pr-4 font-medium">Track</th>
                    <th className="py-2.5 px-3 font-medium">Platform</th>
                    <th className="py-2.5 px-3 font-medium">Speed</th>
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 pl-3 font-medium text-right">Asset ID</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 text-sm">
                  {history.slice(0, 6).map((item) => (
                    <tr key={item.id} className="hover:bg-white/[0.02] transition-colors">
                      <td className="py-3 pr-4 font-medium text-white max-w-[220px] truncate">
                        {item.title}
                      </td>
                      <td className="py-3 px-3 text-xs text-zinc-400 uppercase font-mono">
                        {item.platform}
                      </td>
                      <td className="py-3 px-3 text-xs font-mono tabular-nums text-zinc-300">
                        {item.speed}
                      </td>
                      <td className="py-3 px-3 text-xs font-medium">
                        <span
                          className={
                            item.status === 'SUCCESS' ? 'text-[#8cfe00]' : 'text-red-400'
                          }
                        >
                          {item.status}
                        </span>
                      </td>
                      <td className="py-3 pl-3 text-right font-mono tabular-nums text-xs">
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
                          <span className="text-zinc-500">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="liquid-glass rounded-2xl p-6 space-y-5">
          <h3 className="text-base font-semibold text-white">Operator Shortcuts</h3>
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => onNavigate('pairing')}
              className="w-full flex items-center justify-between p-3.5 rounded-xl bg-white/[0.03] border border-white/10 hover:border-[#8cfe00]/40 transition-colors text-left"
            >
              <div className="flex items-center gap-3">
                <Smartphone className="w-4 h-4 text-[#8cfe00] shrink-0" />
                <div>
                  <div className="text-sm font-medium text-white">8-Digit Pairing Code</div>
                  <div className="text-xs text-zinc-400">Linked Devices without QR</div>
                </div>
              </div>
              <ArrowUpRight className="w-4 h-4 text-zinc-500" />
            </button>

            <button
              type="button"
              onClick={() => onNavigate('telegram')}
              className="w-full flex items-center justify-between p-3.5 rounded-xl bg-white/[0.03] border border-white/10 hover:border-[#8cfe00]/40 transition-colors text-left"
            >
              <div className="flex items-center gap-3">
                <Send className="w-4 h-4 text-[#8cfe00] shrink-0" />
                <div>
                  <div className="text-sm font-medium text-white">Connect Telegram Bot</div>
                  <div className="text-xs text-zinc-400">
                    {data.telegram?.botUsername
                      ? `@${data.telegram.botUsername} · ${data.telegram.status}`
                      : 'Full feature parity via BotFather token'}
                  </div>
                </div>
              </div>
              <ArrowUpRight className="w-4 h-4 text-zinc-500" />
            </button>

            <button
              type="button"
              onClick={() => onNavigate('users')}
              className="w-full flex items-center justify-between p-3.5 rounded-xl bg-white/[0.03] border border-white/10 hover:border-[#8cfe00]/40 transition-colors text-left"
            >
              <div className="flex items-center gap-3">
                <Link2 className="w-4 h-4 text-[#8cfe00] shrink-0" />
                <div>
                  <div className="text-sm font-medium text-white">Link Roblox Account</div>
                  <div className="text-xs text-zinc-400">Validate Open Cloud API Key</div>
                </div>
              </div>
              <ArrowUpRight className="w-4 h-4 text-zinc-500" />
            </button>

            <button
              type="button"
              onClick={() => onNavigate('queue')}
              className="w-full flex items-center justify-between p-3.5 rounded-xl bg-white/[0.03] border border-white/10 hover:border-[#8cfe00]/40 transition-colors text-left"
            >
              <div className="flex items-center gap-3">
                <Layers className="w-4 h-4 text-[#8cfe00] shrink-0" />
                <div>
                  <div className="text-sm font-medium text-white">Multi-Link Batch Upload</div>
                  <div className="text-xs text-zinc-400">YouTube &amp; TikTok · 1x to 4x speed</div>
                </div>
              </div>
              <ArrowUpRight className="w-4 h-4 text-zinc-500" />
            </button>
          </div>

          <div className="pt-3 border-t border-white/10 space-y-1.5 text-xs text-zinc-400">
            <div className="font-medium text-zinc-200">AI Studio &amp; Cloud Run Runtime Notice</div>
            <p className="leading-relaxed">
              Baileys runs inside this unified Express backend. Serverless containers can pause or restart when idle; configure Cloud Run with minimum instances 1 and maximum instances 1 for uninterrupted WebSocket uptime.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
