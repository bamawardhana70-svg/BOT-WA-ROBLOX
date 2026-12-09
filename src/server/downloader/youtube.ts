import { store } from '../database/store.js';
import { validateExternalDownloadUrl } from '../security/authMiddleware.js';

export interface ResolvedAudioTrack {
  title: string;
  audioUrl: string;
  provider: string;
}

const PROVIDER_TIMEOUT_MS = 18_000;

async function fetchJsonWithTimeout(url: string, init?: RequestInit): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const resp = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        accept: 'application/json',
        'user-agent': 'BAXDEV-WA-Uploader/1.0',
        ...(init?.headers || {}),
      },
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

function isLikelyAudioUrl(url: string, label?: string): boolean {
  const lowerUrl = url.toLowerCase();
  const lowerLabel = (label || '').toLowerCase();
  if (lowerUrl.includes('.mp4') && !lowerLabel.includes('audio') && !lowerLabel.includes('mp3')) {
    return false;
  }
  if (lowerLabel.includes('video') && !lowerLabel.includes('audio')) {
    return false;
  }
  return (
    lowerLabel.includes('audio') ||
    lowerLabel.includes('mp3') ||
    lowerLabel.includes('kbps') ||
    lowerUrl.includes('.mp3') ||
    lowerUrl.includes('.m4a') ||
    lowerUrl.includes('.ogg') ||
    lowerUrl.includes('.wav') ||
    lowerUrl.includes('mime=audio') ||
    lowerUrl.includes('audio') ||
    !lowerUrl.includes('.mp4')
  );
}

async function tryXyloServer(youtubeUrl: string, server: string): Promise<ResolvedAudioTrack> {
  const endpoint = `https://xyloapi.qzz.io/api/downloader/youtube?url=${encodeURIComponent(youtubeUrl)}&server=${encodeURIComponent(server)}`;
  const raw = (await fetchJsonWithTimeout(endpoint)) as Record<string, unknown>;

  const topSuccess = raw.success ?? (raw.data as Record<string, unknown> | undefined)?.success;
  if (topSuccess === false) {
    throw new Error(`XyloAPI ${server} returned success=false`);
  }

  const dataNode =
    (raw.data as Record<string, unknown>)?.data &&
    typeof (raw.data as Record<string, unknown>).data === 'object'
      ? ((raw.data as Record<string, unknown>).data as Record<string, unknown>)
      : ((raw.data as Record<string, unknown>) || raw);

  const title = String(dataNode.title || raw.title || 'YouTube Audio').trim();
  const links = (dataNode.links || raw.links || []) as Array<Record<string, unknown>>;

  let candidateUrl = '';
  if (Array.isArray(links)) {
    for (const item of links) {
      const label = String(item.label || item.quality || item.format || item.type || '');
      const u = String(item.url || item.link || item.download || '');
      if (u && isLikelyAudioUrl(u, label)) {
        if (label.toLowerCase().includes('mp3') || label.toLowerCase().includes('audio')) {
          candidateUrl = u;
          break;
        }
        if (!candidateUrl) candidateUrl = u;
      }
    }
  }

  if (!candidateUrl && typeof dataNode.audio === 'string') {
    candidateUrl = dataNode.audio;
  }
  if (!candidateUrl && typeof dataNode.mp3 === 'string') {
    candidateUrl = dataNode.mp3;
  }
  if (!candidateUrl && typeof dataNode.url === 'string' && isLikelyAudioUrl(dataNode.url, 'audio')) {
    candidateUrl = dataNode.url;
  }

  if (!candidateUrl) {
    throw new Error(`XyloAPI ${server} did not return a valid audio URL`);
  }

  return {
    title,
    audioUrl: validateExternalDownloadUrl(candidateUrl),
    provider: `XyloAPI (${server})`,
  };
}

async function tryNexRay(youtubeUrl: string): Promise<ResolvedAudioTrack> {
  const endpoint = `https://api.nexray.eu.cc/downloader/ytmp3?url=${encodeURIComponent(youtubeUrl)}`;
  const raw = (await fetchJsonWithTimeout(endpoint)) as {
    status?: boolean;
    result?: { title?: string; url?: string };
  };

  if (!raw.status || !raw.result?.url) {
    throw new Error('NexRay returned invalid or empty audio result');
  }

  return {
    title: (raw.result.title || 'YouTube Audio').trim(),
    audioUrl: validateExternalDownloadUrl(raw.result.url),
    provider: 'NexRay',
  };
}

async function tryCustomBackend(youtubeUrl: string): Promise<ResolvedAudioTrack> {
  const baseUrl = (process.env.YT_BACKEND_URL?.trim() || store.getSettings().ytBackendUrl?.trim() || '').replace(/\/+$/, '');
  const secret = store.getYtBackendSecret();
  if (!baseUrl) {
    throw new Error('YT_BACKEND_URL not configured');
  }

  try {
    await fetch(`${baseUrl}/warm`, { method: 'GET' });
  } catch {
    // non-fatal warm
  }

  const raw = (await fetchJsonWithTimeout(`${baseUrl}/convert`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-backend-secret': secret,
    },
    body: JSON.stringify({ url: youtubeUrl }),
  })) as { title?: string; url?: string; audioUrl?: string };

  const audioUrl = raw.url || raw.audioUrl;
  if (!audioUrl) {
    throw new Error('Custom YT backend did not return audio URL');
  }

  return {
    title: (raw.title || 'YouTube Audio').trim(),
    audioUrl: validateExternalDownloadUrl(audioUrl),
    provider: 'Custom YT Backend',
  };
}

export async function resolveYoutubeAudio(youtubeUrl: string): Promise<ResolvedAudioTrack> {
  const configuredServers = process.env.XYLO_SERVERS || store.getSettings().xyloServers || 'server1,server2,server3';
  const serversEnv = configuredServers
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const firstServer = serversEnv[0] || 'server1';
  const remainingServers = serversEnv.slice(1);

  const attempts: Array<{ name: string; fn: () => Promise<ResolvedAudioTrack> }> = [
    { name: `XyloAPI ${firstServer}`, fn: () => tryXyloServer(youtubeUrl, firstServer) },
    { name: 'NexRay', fn: () => tryNexRay(youtubeUrl) },
    ...remainingServers.map((srv) => ({
      name: `XyloAPI ${srv}`,
      fn: () => tryXyloServer(youtubeUrl, srv),
    })),
  ];

  if (process.env.YT_BACKEND_URL?.trim() || store.getSettings().ytBackendUrl?.trim()) {
    attempts.push({ name: 'Custom YT Backend', fn: () => tryCustomBackend(youtubeUrl) });
  }

  const errors: string[] = [];
  for (const attempt of attempts) {
    try {
      const resolved = await attempt.fn();
      store.addLog('INFO', 'YT_DOWNLOADER', `Resolved "${resolved.title}" via ${resolved.provider}`);
      return resolved;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown error';
      errors.push(`${attempt.name}: ${msg}`);
      store.addLog('WARN', 'YT_DOWNLOADER', `Fallback after ${attempt.name} failed: ${msg}`);
    }
  }

  throw new Error(`All YouTube providers failed (${errors.join(' | ')})`);
}
