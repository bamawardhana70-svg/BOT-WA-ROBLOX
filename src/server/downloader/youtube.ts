import { store } from '../database/store.js';
import { validateExternalDownloadUrl, validatePlatformMediaUrl } from '../security/authMiddleware.js';

export interface ResolvedAudioTrack {
  title: string;
  audioUrl: string;
  provider: string;
}

export interface YoutubeTrackMetadata {
  videoId: string;
  title: string;
  channel: string;
  durationText: string;
  viewsText: string;
  youtubeUrl: string;
  shortUrl: string;
  thumbnailUrl: string;
  metadataSource: string;
}

const PROVIDER_TIMEOUT_MS = 18_000;

export function extractYoutubeVideoId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    if (host === 'youtu.be') {
      const id = parsed.pathname.replace(/^\/+/, '').split('/')[0] || '';
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (
      host === 'youtube.com' ||
      host === 'www.youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'music.youtube.com'
    ) {
      const vParam = parsed.searchParams.get('v') || '';
      if (/^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (
        parts.length >= 2 &&
        (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') &&
        /^[a-zA-Z0-9_-]{11}$/.test(parts[1])
      ) {
        return parts[1];
      }
    }
  } catch {
    return null;
  }
  return null;
}

function normalizeDurationText(raw?: string | null): string {
  const cleaned = (raw || '').trim();
  if (!cleaned) return 'Tidak diketahui';
  // InnerTube Indonesia locale sometimes uses '.' like '3.34' instead of '3:34'
  if (/^\d+(\.\d{2}){1,2}$/.test(cleaned)) {
    return cleaned.replace(/\./g, ':');
  }
  return cleaned;
}

function formatIsoDuration(iso?: string): string {
  if (!iso) return 'Tidak diketahui';
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!m) return 'Tidak diketahui';
  const h = Number(m[1] || 0);
  const min = Number(m[2] || 0);
  const sec = Number(m[3] || 0);
  const mm = h > 0 ? String(min).padStart(2, '0') : String(min);
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

async function fetchYoutubeOEmbed(youtubeUrl: string): Promise<{
  title?: string;
  author_name?: string;
  thumbnail_url?: string;
} | null> {
  try {
    const endpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(youtubeUrl)}&format=json`;
    const data = (await fetchJsonWithTimeout(endpoint)) as {
      title?: string;
      author_name?: string;
      thumbnail_url?: string;
    };
    return data;
  } catch {
    return null;
  }
}

async function searchYoutubeViaDataApi(query: string): Promise<YoutubeTrackMetadata | null> {
  const apiKey = process.env.YOUTUBE_API_KEY?.trim();
  if (!apiKey) return null;

  const searchUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=1&q=${encodeURIComponent(query)}&key=${encodeURIComponent(apiKey)}`;
  const searchRes = (await fetchJsonWithTimeout(searchUrl)) as {
    items?: Array<{
      id?: { videoId?: string };
      snippet?: {
        title?: string;
        channelTitle?: string;
        thumbnails?: { high?: { url?: string }; medium?: { url?: string } };
      };
    }>;
  };
  const first = searchRes.items?.[0];
  const videoId = first?.id?.videoId;
  if (!videoId) return null;

  let durationText = 'Tidak diketahui';
  let viewsText = '-';
  try {
    const detailsUrl = `https://www.googleapis.com/youtube/v3/videos?part=contentDetails,statistics&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(apiKey)}`;
    const details = (await fetchJsonWithTimeout(detailsUrl)) as {
      items?: Array<{
        contentDetails?: { duration?: string };
        statistics?: { viewCount?: string };
      }>;
    };
    const item = details.items?.[0];
    if (item?.contentDetails?.duration) {
      durationText = formatIsoDuration(item.contentDetails.duration);
    }
    if (item?.statistics?.viewCount) {
      viewsText = `${Number(item.statistics.viewCount).toLocaleString('id-ID')} views`;
    }
  } catch {
    // non-fatal
  }

  return {
    videoId,
    title: first.snippet?.title?.trim() || 'YouTube Music',
    channel: first.snippet?.channelTitle?.trim() || 'YouTube Channel',
    durationText,
    viewsText,
    youtubeUrl: `https://www.youtube.com/watch?v=${videoId}`,
    shortUrl: `https://youtu.be/${videoId}`,
    thumbnailUrl:
      first.snippet?.thumbnails?.high?.url ||
      first.snippet?.thumbnails?.medium?.url ||
      `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    metadataSource: 'YouTube Data API v3',
  };
}

function parseDurationToSeconds(raw?: string | null): number | null {
  const norm = normalizeDurationText(raw);
  if (!norm || norm === 'Tidak diketahui') return null;
  if (!/^\d+(?::\d{1,2}){1,2}$/.test(norm)) return null;
  const parts = norm.split(':').map((n) => Number(n));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return null;
}

function parseIsoDurationSeconds(iso?: string): number | null {
  if (!iso) return null;
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!m) return null;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
}

function collectVideoRenderersDeep(root: unknown, limit = 25): Array<Record<string, unknown>> {
  const queue: unknown[] = [root];
  const seen = new Set<unknown>();
  const collected: Array<Record<string, unknown>> = [];
  const seenIds = new Set<string>();

  while (queue.length > 0 && collected.length < limit) {
    const cur = queue.shift();
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
    seen.add(cur);

    if (Array.isArray(cur)) {
      for (const item of cur) queue.push(item);
      continue;
    }

    const rec = cur as Record<string, unknown>;
    const vr = rec.videoRenderer as Record<string, unknown> | undefined;
    if (vr && typeof vr.videoId === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(vr.videoId)) {
      if (!seenIds.has(vr.videoId)) {
        seenIds.add(vr.videoId);
        collected.push(vr);
      }
      continue;
    }

    for (const val of Object.values(rec)) {
      if (val && typeof val === 'object') {
        queue.push(val);
      }
    }
  }

  return collected;
}

function mapVideoRendererToMetadata(vr: Record<string, unknown>): YoutubeTrackMetadata {
  const videoId = String(vr.videoId || '');
  const titleObj = vr.title as { runs?: Array<{ text?: string }>; simpleText?: string } | undefined;
  const ownerObj = vr.ownerText as { runs?: Array<{ text?: string }> } | undefined;
  const lengthObj = vr.lengthText as { simpleText?: string } | undefined;
  const viewObj = vr.shortViewCountText as { simpleText?: string } | undefined;
  const thumbObj = vr.thumbnail as { thumbnails?: Array<{ url?: string }> } | undefined;

  const title =
    titleObj?.runs?.map((r) => r.text || '').join('').trim() ||
    titleObj?.simpleText?.trim() ||
    'YouTube Music';
  const channel = ownerObj?.runs?.[0]?.text?.trim() || 'YouTube Channel';
  const durationText = normalizeDurationText(lengthObj?.simpleText);
  const viewsText = viewObj?.simpleText?.trim() || '-';
  const thumbs = thumbObj?.thumbnails || [];
  const bestThumb =
    thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  return {
    videoId,
    title,
    channel,
    durationText,
    viewsText,
    youtubeUrl: `https://www.youtube.com/watch?v=${videoId}`,
    shortUrl: `https://youtu.be/${videoId}`,
    thumbnailUrl: bestThumb,
    metadataSource: 'YouTube InnerTube API',
  };
}

function findVideoRendererDeep(root: unknown, preferredId?: string): Record<string, unknown> | null {
  const list = collectVideoRenderersDeep(root, 20);
  if (preferredId) {
    const exact = list.find((vr) => vr.videoId === preferredId);
    if (exact) return exact;
  }
  return list[0] || null;
}

async function fetchInnerTubeSearchRaw(query: string): Promise<unknown> {
  const endpoint = 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false';
  return fetchJsonWithTimeout(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    },
    body: JSON.stringify({
      context: {
        client: {
          clientName: 'WEB',
          clientVersion: '2.20241120.01.00',
          hl: 'id',
          gl: 'ID',
        },
      },
      query,
    }),
  });
}

async function searchYoutubeViaInnerTube(
  query: string,
  preferredVideoId?: string,
): Promise<YoutubeTrackMetadata | null> {
  const raw = await fetchInnerTubeSearchRaw(query);
  const vr = findVideoRendererDeep(raw, preferredVideoId);
  if (!vr || typeof vr.videoId !== 'string') return null;
  return mapVideoRendererToMetadata(vr);
}

export async function searchYoutubeMetadata(queryOrUrl: string): Promise<YoutubeTrackMetadata> {
  const trimmed = queryOrUrl.trim();
  if (!trimmed) {
    throw new Error('Masukkan judul lagu atau link YouTube.');
  }

  const looksLikeUrl = /^https?:\/\//i.test(trimmed);
  let directVideoId: string | null = null;
  if (looksLikeUrl) {
    const validated = validatePlatformMediaUrl(trimmed);
    if (!validated.valid || validated.platform !== 'youtube') {
      throw new Error('Sumber lagu hanya mendukung YouTube (judul lagu atau link youtube.com / youtu.be).');
    }
    directVideoId = extractYoutubeVideoId(validated.url);
    if (!directVideoId) {
      throw new Error('Link YouTube tidak berisi ID video yang valid.');
    }
  }

  const searchTerm = directVideoId ? `https://www.youtube.com/watch?v=${directVideoId}` : trimmed;

  if (!directVideoId) {
    try {
      const apiRes = await searchYoutubeViaDataApi(trimmed);
      if (apiRes) return apiRes;
    } catch {
      // fallback to InnerTube
    }
  }

  try {
    const innerRes = await searchYoutubeViaInnerTube(
      directVideoId || trimmed,
      directVideoId || undefined,
    );
    if (innerRes && (!directVideoId || innerRes.videoId === directVideoId)) {
      return innerRes;
    }
  } catch (err) {
    if (!directVideoId) {
      throw new Error(
        `Gagal mencari lagu di YouTube API: ${err instanceof Error ? err.message : 'kesalahan jaringan'}`,
      );
    }
  }

  if (directVideoId) {
    const canonicalUrl = `https://www.youtube.com/watch?v=${directVideoId}`;
    const oembed = await fetchYoutubeOEmbed(canonicalUrl);
    if (oembed?.title) {
      return {
        videoId: directVideoId,
        title: oembed.title.trim(),
        channel: oembed.author_name?.trim() || 'YouTube Channel',
        durationText: 'Tidak diketahui',
        viewsText: '-',
        youtubeUrl: canonicalUrl,
        shortUrl: `https://youtu.be/${directVideoId}`,
        thumbnailUrl: oembed.thumbnail_url || `https://i.ytimg.com/vi/${directVideoId}/hqdefault.jpg`,
        metadataSource: 'YouTube oEmbed API',
      };
    }

    // Try InnerTube with full URL if direct ID search missed
    const byUrl = await searchYoutubeViaInnerTube(searchTerm, directVideoId).catch(() => null);
    if (byUrl) return byUrl;
  }

  throw new Error(`Lagu YouTube tidak ditemukan untuk "${trimmed}".`);
}

export async function searchYoutubeUnderMaxDuration(
  query: string,
  maxSeconds = 420,
): Promise<YoutubeTrackMetadata & { durationSec: number }> {
  const trimmed = query.trim();
  if (!trimmed) {
    throw new Error('Masukkan judul lagu untuk dicari di YouTube.');
  }

  const apiKey = process.env.YOUTUBE_API_KEY?.trim();
  if (apiKey) {
    try {
      const searchUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=10&q=${encodeURIComponent(trimmed)}&key=${encodeURIComponent(apiKey)}`;
      const searchRes = (await fetchJsonWithTimeout(searchUrl)) as {
        items?: Array<{
          id?: { videoId?: string };
          snippet?: {
            title?: string;
            channelTitle?: string;
            thumbnails?: { high?: { url?: string }; medium?: { url?: string } };
          };
        }>;
      };
      const items = searchRes.items || [];
      const ids = items.map((i) => i.id?.videoId).filter((v): v is string => Boolean(v));
      if (ids.length > 0) {
        const detailsUrl = `https://www.googleapis.com/youtube/v3/videos?part=contentDetails,statistics&id=${encodeURIComponent(ids.join(','))}&key=${encodeURIComponent(apiKey)}`;
        const details = (await fetchJsonWithTimeout(detailsUrl)) as {
          items?: Array<{
            id?: string;
            contentDetails?: { duration?: string };
            statistics?: { viewCount?: string };
          }>;
        };
        const detailById = new Map((details.items || []).map((d) => [d.id || '', d]));
        for (const item of items) {
          const videoId = item.id?.videoId;
          if (!videoId) continue;
          const d = detailById.get(videoId);
          const sec = parseIsoDurationSeconds(d?.contentDetails?.duration);
          if (sec !== null && sec > 0 && sec < maxSeconds) {
            return {
              videoId,
              title: item.snippet?.title?.trim() || 'YouTube Music',
              channel: item.snippet?.channelTitle?.trim() || 'YouTube Channel',
              durationText: formatIsoDuration(d?.contentDetails?.duration),
              durationSec: sec,
              viewsText: d?.statistics?.viewCount
                ? `${Number(d.statistics.viewCount).toLocaleString('id-ID')} views`
                : '-',
              youtubeUrl: `https://www.youtube.com/watch?v=${videoId}`,
              shortUrl: `https://youtu.be/${videoId}`,
              thumbnailUrl:
                item.snippet?.thumbnails?.high?.url ||
                item.snippet?.thumbnails?.medium?.url ||
                `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
              metadataSource: 'YouTube Data API v3',
            };
          }
        }
      }
    } catch {
      // fall through to InnerTube
    }
  }

  const raw = await fetchInnerTubeSearchRaw(trimmed);
  const candidates = collectVideoRenderersDeep(raw, 25);
  for (const vr of candidates) {
    const meta = mapVideoRendererToMetadata(vr);
    const sec = parseDurationToSeconds(meta.durationText);
    if (sec !== null && sec > 0 && sec < maxSeconds) {
      return {
        ...meta,
        durationSec: sec,
      };
    }
  }

  throw new Error(
    `Tidak ditemukan video YouTube berdurasi di bawah ${Math.floor(maxSeconds / 60)} menit untuk "${trimmed}".`,
  );
}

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
