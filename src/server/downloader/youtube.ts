import { store } from '../database/store.js';
import { validateExternalDownloadUrl, validatePlatformMediaUrl } from '../security/authMiddleware.js';

export interface ResolvedAudioTrack {
  title: string;
  audioUrl: string;
  provider: string;
  durationSec?: number;
}

export interface YoutubeTrackMetadata {
  videoId: string;
  title: string;
  channel: string;
  durationText: string;
  durationSec?: number;
  viewsText: string;
  publishedText?: string;
  youtubeUrl: string;
  shortUrl: string;
  thumbnailUrl: string;
  metadataSource: string;
}

export interface VerifiedYoutubeLinksResult {
  meta: YoutubeTrackMetadata;
  watchOk: boolean;
  thumbnailOk: boolean;
  streamOk: boolean;
  streamUrl?: string;
  provider?: string;
  streamError?: string;
}

const PROVIDER_TIMEOUT_MS = 15_000;
const METADATA_CACHE_TTL_MS = 10 * 60_000;
const METADATA_CACHE_MAX_ENTRIES = 500;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const searchMetadataCache = new Map<string, CacheEntry<YoutubeTrackMetadata[]>>();
const inflightSearchMap = new Map<string, Promise<YoutubeTrackMetadata[]>>();
const underMaxDurationCache = new Map<
  string,
  CacheEntry<Array<YoutubeTrackMetadata & { durationSec: number }>>
>();
const inflightUnderMaxMap = new Map<
  string,
  Promise<Array<YoutubeTrackMetadata & { durationSec: number }>>
>();

function getLatestInnerTubeClientVersion(): string {
  // Clamp to a known-good WEB client version so future container clocks never send invalid clientVersion
  return '2.20250310.01.00';
}

function getCachedValue<T>(cache: Map<string, CacheEntry<T>>, key: string): T | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    cache.delete(key);
    return null;
  }
  // refresh LRU order
  cache.delete(key);
  cache.set(key, hit);
  return hit.value;
}

function setCachedValue<T>(cache: Map<string, CacheEntry<T>>, key: string, value: T): void {
  if (cache.size >= METADATA_CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  cache.set(key, {
    value,
    expiresAt: Date.now() + METADATA_CACHE_TTL_MS,
  });
}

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
        (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live' || parts[0] === 'v') &&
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

function extractRunsOrSimpleText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const rec = node as {
    simpleText?: string;
    content?: string;
    runs?: Array<{ text?: string }>;
  };
  if (typeof rec.simpleText === 'string' && rec.simpleText.trim()) return rec.simpleText.trim();
  if (typeof rec.content === 'string' && rec.content.trim()) return rec.content.trim();
  if (Array.isArray(rec.runs)) {
    return rec.runs.map((r) => r.text || '').join('').trim();
  }
  return '';
}

function mapLockupViewModelToMetadata(lockup: Record<string, unknown>): YoutubeTrackMetadata | null {
  const videoId = typeof lockup.contentId === 'string' ? lockup.contentId.trim() : '';
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return null;

  const metaRoot = (lockup.metadata as Record<string, unknown> | undefined)?.lockupMetadataViewModel as
    | Record<string, unknown>
    | undefined;
  const title = extractRunsOrSimpleText(metaRoot?.title) || 'YouTube Music';

  const contentMeta = (metaRoot?.metadata as Record<string, unknown> | undefined)
    ?.contentMetadataViewModel as Record<string, unknown> | undefined;
  const rows = Array.isArray(contentMeta?.metadataRows)
    ? (contentMeta.metadataRows as Array<Record<string, unknown>>)
    : [];

  let channel = 'YouTube Channel';
  let viewsText = '-';
  let publishedText: string | undefined;
  for (let i = 0; i < rows.length; i += 1) {
    const parts = Array.isArray(rows[i]?.metadataParts)
      ? (rows[i].metadataParts as Array<Record<string, unknown>>)
      : [];
    const textVals = parts
      .map((p) => extractRunsOrSimpleText(p.text))
      .filter((t) => Boolean(t));
    if (i === 0 && textVals[0]) {
      channel = textVals[0];
    }
    for (const tv of textVals) {
      if (/view|ditonton|x\s*ditonton/i.test(tv)) {
        viewsText = tv;
      } else if (/(lalu|ago|detik|menit|jam|hari|minggu|bulan|tahun|streamed|premiered)/i.test(tv)) {
        publishedText = tv;
      }
    }
  }

  let durationText = 'Tidak diketahui';
  const thumbVm = (lockup.contentImage as Record<string, unknown> | undefined)?.thumbnailViewModel as
    | Record<string, unknown>
    | undefined;
  const overlays = Array.isArray(thumbVm?.overlays)
    ? (thumbVm.overlays as Array<Record<string, unknown>>)
    : [];
  for (const ov of overlays) {
    const badgeOv = ov.thumbnailOverlayBadgeViewModel as Record<string, unknown> | undefined;
    const badges = Array.isArray(badgeOv?.thumbnailBadges)
      ? (badgeOv.thumbnailBadges as Array<Record<string, unknown>>)
      : [];
    for (const b of badges) {
      const badgeVm = b.thumbnailBadgeViewModel as Record<string, unknown> | undefined;
      const txt = typeof badgeVm?.text === 'string' ? badgeVm.text.trim() : '';
      if (txt && /^\d+(?:[:.]\d{2}){1,2}$/.test(txt)) {
        durationText = normalizeDurationText(txt);
        break;
      }
    }
    if (durationText !== 'Tidak diketahui') break;
  }

  const durationSec = parseDurationToSeconds(durationText) ?? undefined;
  const imageSources = ((thumbVm?.image as Record<string, unknown> | undefined)?.sources ||
    []) as Array<{ url?: string }>;
  const bestThumb =
    imageSources[imageSources.length - 1]?.url ||
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  return {
    videoId,
    title,
    channel,
    durationText,
    ...(durationSec ? { durationSec } : {}),
    viewsText,
    ...(publishedText ? { publishedText } : {}),
    youtubeUrl: `https://www.youtube.com/watch?v=${videoId}`,
    shortUrl: `https://youtu.be/${videoId}`,
    thumbnailUrl: bestThumb,
    metadataSource: 'YouTube InnerTube API',
  };
}

function collectSearchMetadataDeep(root: unknown, limit = 25): YoutubeTrackMetadata[] {
  const queue: unknown[] = [root];
  const seen = new Set<unknown>();
  const collected: YoutubeTrackMetadata[] = [];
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
        collected.push(mapVideoRendererToMetadata(vr));
      }
      continue;
    }

    const lockup = rec.lockupViewModel as Record<string, unknown> | undefined;
    if (lockup && typeof lockup.contentId === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(lockup.contentId)) {
      const mapped = mapLockupViewModelToMetadata(lockup);
      if (mapped && !seenIds.has(mapped.videoId)) {
        seenIds.add(mapped.videoId);
        collected.push(mapped);
      }
      continue;
    }

    const musicItem = rec.musicResponsiveListItemRenderer as Record<string, unknown> | undefined;
    if (musicItem) {
      const mapped = mapMusicResponsiveItemToMetadata(musicItem);
      if (mapped && !seenIds.has(mapped.videoId)) {
        seenIds.add(mapped.videoId);
        collected.push(mapped);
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

function mapMusicResponsiveItemToMetadata(item: Record<string, unknown>): YoutubeTrackMetadata | null {
  const flexCols = Array.isArray(item.flexColumns)
    ? (item.flexColumns as Array<Record<string, unknown>>)
    : [];
  const col0Text = flexCols[0]?.musicResponsiveListItemFlexColumnRenderer as Record<string, unknown> | undefined;
  const col1Text = flexCols[1]?.musicResponsiveListItemFlexColumnRenderer as Record<string, unknown> | undefined;

  const overlay = item.overlay as Record<string, unknown> | undefined;
  const playEndpoint = (
    (
      (overlay?.musicItemThumbnailOverlayRenderer as Record<string, unknown> | undefined)?.content as
        | Record<string, unknown>
        | undefined
    )?.musicPlayButtonRenderer as Record<string, unknown> | undefined
  )?.playNavigationEndpoint as Record<string, unknown> | undefined;
  const overlayVideoId = (playEndpoint?.watchEndpoint as Record<string, unknown> | undefined)?.videoId;

  const col0Runs = ((col0Text?.text as Record<string, unknown> | undefined)?.runs || []) as Array<
    Record<string, unknown>
  >;
  const runVideoId = (
    (col0Runs[0]?.navigationEndpoint as Record<string, unknown> | undefined)?.watchEndpoint as
      | Record<string, unknown>
      | undefined
  )?.videoId;

  const videoId = String(overlayVideoId || runVideoId || '').trim();
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return null;

  const title = extractRunsOrSimpleText(col0Text?.text) || 'YouTube Music';
  const col1Runs = ((col1Text?.text as Record<string, unknown> | undefined)?.runs || []) as Array<{
    text?: string;
  }>;

  let channel = 'YouTube Music';
  let durationText = 'Tidak diketahui';
  let viewsText = '-';
  for (const run of col1Runs) {
    const txt = (run.text || '').trim();
    if (!txt || txt === '•' || txt === '·') continue;
    if (/^\d+(?:[:.]\d{2}){1,2}$/.test(txt)) {
      durationText = normalizeDurationText(txt);
    } else if (/diputar|play|view|ditonton/i.test(txt)) {
      viewsText = txt;
    } else if (channel === 'YouTube Music' && !/^(lagu|song|video)$/i.test(txt)) {
      channel = txt;
    }
  }

  const durationSec = parseDurationToSeconds(durationText) ?? undefined;
  const thumbs = (
    (
      (item.thumbnail as Record<string, unknown> | undefined)?.musicThumbnailRenderer as
        | Record<string, unknown>
        | undefined
    )?.thumbnail as { thumbnails?: Array<{ url?: string }> } | undefined
  )?.thumbnails;
  const bestThumb =
    thumbs?.[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  return {
    videoId,
    title,
    channel,
    durationText,
    ...(durationSec ? { durationSec } : {}),
    viewsText,
    youtubeUrl: `https://www.youtube.com/watch?v=${videoId}`,
    shortUrl: `https://youtu.be/${videoId}`,
    thumbnailUrl: bestThumb,
    metadataSource: 'YouTube Music InnerTube API',
  };
}

function mapVideoRendererToMetadata(vr: Record<string, unknown>): YoutubeTrackMetadata {
  const videoId = String(vr.videoId || '');
  const title = extractRunsOrSimpleText(vr.title) || 'YouTube Music';
  const channel =
    extractRunsOrSimpleText(vr.ownerText) ||
    extractRunsOrSimpleText(vr.longBylineText) ||
    'YouTube Channel';

  let rawLength = extractRunsOrSimpleText(vr.lengthText);
  if (!rawLength && Array.isArray(vr.thumbnailOverlays)) {
    for (const ov of vr.thumbnailOverlays as Array<Record<string, unknown>>) {
      const timeRenderer = ov?.thumbnailOverlayTimeStatusRenderer as
        | Record<string, unknown>
        | undefined;
      const txt = extractRunsOrSimpleText(timeRenderer?.text);
      if (txt && /^\d+(?:[:.]\d{2}){1,2}$/.test(txt)) {
        rawLength = txt;
        break;
      }
    }
  }
  const durationText = normalizeDurationText(rawLength);
  const durationSec = parseDurationToSeconds(durationText) ?? undefined;
  const viewsText =
    extractRunsOrSimpleText(vr.shortViewCountText) ||
    extractRunsOrSimpleText(vr.viewCountText) ||
    '-';
  const publishedText = extractRunsOrSimpleText(vr.publishedTimeText) || undefined;

  const thumbObj = vr.thumbnail as { thumbnails?: Array<{ url?: string }> } | undefined;
  const thumbs = thumbObj?.thumbnails || [];
  const bestThumb =
    thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  return {
    videoId,
    title,
    channel,
    durationText,
    ...(durationSec ? { durationSec } : {}),
    viewsText,
    ...(publishedText ? { publishedText } : {}),
    youtubeUrl: `https://www.youtube.com/watch?v=${videoId}`,
    shortUrl: `https://youtu.be/${videoId}`,
    thumbnailUrl: bestThumb,
    metadataSource: 'YouTube InnerTube API',
  };
}

function extractBalancedJsonObject(source: string, startBraceIdx: number): string | null {
  if (startBraceIdx < 0 || source[startBraceIdx] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startBraceIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inString) {
      if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startBraceIdx, i + 1);
      }
    }
  }
  return null;
}

function formatReadableNetworkError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || 'kesalahan jaringan');
  if (/aborted|abort/i.test(msg)) {
    return 'Timeout menghubungi YouTube (jaringan sibuk)';
  }
  return msg;
}

async function fetchInnerTubeSearchRaw(
  query: string,
  videoOnly = true,
  sortByLatest = false,
  mode: 'WEB' | 'MWEB' | 'WEB_REMIX' = 'WEB',
): Promise<unknown> {
  const isMobile = mode === 'MWEB';
  const isMusic = mode === 'WEB_REMIX';
  const endpoint = isMusic
    ? 'https://music.youtube.com/youtubei/v1/search?prettyPrint=false'
    : isMobile
      ? 'https://m.youtube.com/youtubei/v1/search?prettyPrint=false'
      : 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false';
  const clientVersion = isMusic
    ? '1.20250310.01.00'
    : isMobile
      ? '2.20250310.01.00'
      : getLatestInnerTubeClientVersion();
  // CAISAhAB = sort by upload date (terbaru) + video filter; EgIQAQ== = relevance + video filter
  const searchParams = isMusic
    ? 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV'
    : sortByLatest
      ? 'CAISAhAB'
      : videoOnly
        ? 'EgIQAQ=='
        : undefined;
  return fetchJsonWithTimeout(endpoint, {
    method: 'POST',
    timeoutMs: 14_000,
    headers: {
      'content-type': 'application/json',
      'user-agent': BROWSER_UA,
      'accept-language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
      'x-youtube-client-name': isMusic ? '67' : isMobile ? '2' : '1',
      'x-youtube-client-version': clientVersion,
      origin: isMusic
        ? 'https://music.youtube.com'
        : isMobile
          ? 'https://m.youtube.com'
          : 'https://www.youtube.com',
      referer: isMusic
        ? 'https://music.youtube.com/'
        : isMobile
          ? 'https://m.youtube.com/'
          : 'https://www.youtube.com/',
    },
    body: JSON.stringify({
      context: {
        client: {
          clientName: mode,
          clientVersion,
          hl: 'id',
          gl: 'ID',
        },
      },
      query,
      ...(searchParams ? { params: searchParams } : {}),
    }),
  });
}

async function fetchYouTubeHtmlSearchRaw(
  query: string,
  videoOnly = true,
  sortByLatest = false,
): Promise<unknown> {
  const sp = sortByLatest ? 'CAISAhAB' : videoOnly ? 'EgIQAQ%3D%3D' : '';
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}${sp ? `&sp=${sp}` : ''}&hl=id&gl=ID`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 16_000);
  try {
    const resp = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': BROWSER_UA,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
      },
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const html = await resp.text();
    for (const marker of ['var ytInitialData = ', 'window["ytInitialData"] = ', 'ytInitialData = ']) {
      const idx = html.indexOf(marker);
      if (idx < 0) continue;
      const braceIdx = html.indexOf('{', idx + marker.length);
      const jsonText = extractBalancedJsonObject(html, braceIdx);
      if (jsonText) {
        return JSON.parse(jsonText) as unknown;
      }
    }
    throw new Error('ytInitialData tidak ditemukan di halaman YouTube');
  } finally {
    clearTimeout(timer);
  }
}

let ytSearchLimiterInstance: AsyncSlotLimiter | null = null;
function getYtSearchLimiter(): AsyncSlotLimiter {
  if (!ytSearchLimiterInstance) {
    ytSearchLimiterInstance = new AsyncSlotLimiter(5);
  }
  return ytSearchLimiterInstance;
}

async function fetchSearchMetadataResilient(
  query: string,
  videoOnly = true,
  sortByLatest = false,
  limit = 25,
): Promise<YoutubeTrackMetadata[]> {
  return getYtSearchLimiter().run(async () => {
    const errors: string[] = [];

    // Tier 1: InnerTube WEB (up to 2 attempts with jittered backoff on 403/429/timeout)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const raw = await fetchInnerTubeSearchRaw(query, videoOnly, sortByLatest, 'WEB');
        const items = collectSearchMetadataDeep(raw, limit);
        if (items.length > 0) {
          return items;
        }
      } catch (err) {
        const msg = formatReadableNetworkError(err);
        errors.push(`InnerTube WEB: ${msg}`);
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 350 + Math.floor(Math.random() * 250)));
        }
      }
    }

    // Tier 2: Direct YouTube HTML search (ytInitialData)
    try {
      const htmlRaw = await fetchYouTubeHtmlSearchRaw(query, videoOnly, sortByLatest);
      const items = collectSearchMetadataDeep(htmlRaw, limit);
      if (items.length > 0) {
        return items;
      }
    } catch (err) {
      errors.push(`HTML Search: ${formatReadableNetworkError(err)}`);
    }

    // Tier 3: InnerTube MWEB fallback
    try {
      const mwebRaw = await fetchInnerTubeSearchRaw(query, videoOnly, sortByLatest, 'MWEB');
      const items = collectSearchMetadataDeep(mwebRaw, limit);
      if (items.length > 0) {
        return items;
      }
    } catch (err) {
      errors.push(`InnerTube MWEB: ${formatReadableNetworkError(err)}`);
    }

    // Tier 4: YouTube Music (WEB_REMIX) fallback — bypasses WEB age-confirmation search filter on song titles
    if (!sortByLatest) {
      try {
        const musicRaw = await fetchInnerTubeSearchRaw(query, true, false, 'WEB_REMIX');
        const items = collectSearchMetadataDeep(musicRaw, limit);
        if (items.length > 0) {
          return items;
        }
      } catch (err) {
        errors.push(`YT Music Search: ${formatReadableNetworkError(err)}`);
      }
    }

    throw new Error(errors[0] || 'Gagal mencari metadata di YouTube');
  });
}

async function searchYoutubeViaInnerTube(
  query: string,
  preferredVideoId?: string,
): Promise<YoutubeTrackMetadata | null> {
  const list = await fetchSearchMetadataResilient(query, !preferredVideoId, false, 20);
  if (preferredVideoId) {
    return list.find((item) => item.videoId === preferredVideoId) || list[0] || null;
  }
  return list[0] || null;
}

export async function searchYoutubeMetadataCandidates(
  queryOrUrl: string,
  maxCandidates = 6,
  opts?: { fastDirectOnly?: boolean; sortByLatest?: boolean },
): Promise<YoutubeTrackMetadata[]> {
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

  const modeTag = opts?.fastDirectOnly ? 'fast' : opts?.sortByLatest ? 'latest' : 'full';
  const cacheKey = `${trimmed.toLowerCase()}::${maxCandidates}::${modeTag}`;
  const cached = getCachedValue(searchMetadataCache, cacheKey);
  if (cached) return cached;

  const existingInflight = inflightSearchMap.get(cacheKey);
  if (existingInflight) return existingInflight;

  const task = (async (): Promise<YoutubeTrackMetadata[]> => {
    const results: YoutubeTrackMetadata[] = [];
    const seenIds = new Set<string>();
    const pushUnique = (item: YoutubeTrackMetadata | null | undefined) => {
      if (!item || !item.videoId || seenIds.has(item.videoId)) return;
      seenIds.add(item.videoId);
      results.push(item);
    };

    if (directVideoId) {
      const canonicalUrl = `https://www.youtube.com/watch?v=${directVideoId}`;
      if (opts?.fastDirectOnly) {
        const oembed = await fetchYoutubeOEmbed(canonicalUrl);
        if (oembed?.title) {
          pushUnique({
            videoId: directVideoId,
            title: oembed.title.trim(),
            channel: oembed.author_name?.trim() || 'YouTube Channel',
            durationText: 'Tidak diketahui',
            viewsText: '-',
            youtubeUrl: canonicalUrl,
            shortUrl: `https://youtu.be/${directVideoId}`,
            thumbnailUrl: oembed.thumbnail_url || `https://i.ytimg.com/vi/${directVideoId}/hqdefault.jpg`,
            metadataSource: 'YouTube oEmbed API',
          });
        }
      } else {
        // Parallel lookup: oEmbed (exact title/author/thumb) + InnerTube resilient search (duration, views, publishedTime)
        const [oembed, innerItems] = await Promise.all([
          fetchYoutubeOEmbed(canonicalUrl),
          fetchSearchMetadataResilient(directVideoId, false, false, 10).catch(() => []),
        ]);
        const innerMatch = innerItems.find((item) => item.videoId === directVideoId);

        if (oembed?.title || innerMatch) {
          pushUnique({
            videoId: directVideoId,
            title: oembed?.title?.trim() || innerMatch?.title || 'YouTube Video',
            channel: oembed?.author_name?.trim() || innerMatch?.channel || 'YouTube Channel',
            durationText: innerMatch?.durationText || 'Tidak diketahui',
            ...(innerMatch?.durationSec ? { durationSec: innerMatch.durationSec } : {}),
            viewsText: innerMatch?.viewsText || '-',
            ...(innerMatch?.publishedText ? { publishedText: innerMatch.publishedText } : {}),
            youtubeUrl: canonicalUrl,
            shortUrl: `https://youtu.be/${directVideoId}`,
            thumbnailUrl:
              oembed?.thumbnail_url ||
              innerMatch?.thumbnailUrl ||
              `https://i.ytimg.com/vi/${directVideoId}/hqdefault.jpg`,
            metadataSource: innerMatch ? 'YouTube InnerTube + oEmbed' : 'YouTube oEmbed API',
          });
        }
      }

      if (results.length === 0) {
        const items = await fetchSearchMetadataResilient(directVideoId, false, false, 10).catch(() => []);
        const exact = items.find((item) => item.videoId === directVideoId);
        pushUnique(exact || items[0]);
      }

      if (results.length === 0) {
        const byUrl = await searchYoutubeViaInnerTube(canonicalUrl, directVideoId).catch(() => null);
        pushUnique(byUrl);
      }

      if (results.length === 0) {
        // Fallback to InnerTube player videoDetails metadata
        try {
          const player = await fetchInnerTubePlayerPayload(directVideoId, INNERTUBE_PLAYER_PROFILES[0]);
          const vd = player.videoDetails as
            | { title?: string; author?: string; lengthSeconds?: string; viewCount?: string }
            | undefined;
          if (vd?.title) {
            const lenSec = Number(vd.lengthSeconds || 0);
            const durText =
              Number.isFinite(lenSec) && lenSec > 0
                ? `${Math.floor(lenSec / 60)}:${String(Math.floor(lenSec % 60)).padStart(2, '0')}`
                : 'Tidak diketahui';
            pushUnique({
              videoId: directVideoId,
              title: vd.title.trim(),
              channel: vd.author?.trim() || 'YouTube Channel',
              durationText: durText,
              ...(Number.isFinite(lenSec) && lenSec > 0 ? { durationSec: Math.round(lenSec) } : {}),
              viewsText: vd.viewCount ? `${Number(vd.viewCount).toLocaleString('id-ID')} views` : '-',
              youtubeUrl: canonicalUrl,
              shortUrl: `https://youtu.be/${directVideoId}`,
              thumbnailUrl: `https://i.ytimg.com/vi/${directVideoId}/hqdefault.jpg`,
              metadataSource: 'YouTube InnerTube Player',
            });
          }
        } catch {
          // ignore
        }
      }

      if (results.length === 0) {
        throw new Error(`Lagu YouTube tidak ditemukan untuk "${trimmed}".`);
      }

      const finalDirect = results.slice(0, maxCandidates);
      setCachedValue(searchMetadataCache, cacheKey, finalDirect);
      return finalDirect;
    }

    if (process.env.YOUTUBE_API_KEY?.trim() && !opts?.sortByLatest) {
      try {
        const apiRes = await searchYoutubeViaDataApi(trimmed);
        pushUnique(apiRes);
      } catch {
        // fallback to InnerTube
      }
    }

    if (results.length < maxCandidates) {
      try {
        const items = await fetchSearchMetadataResilient(
          trimmed,
          true,
          Boolean(opts?.sortByLatest),
          Math.max(15, maxCandidates * 3),
        );
        for (const item of items) {
          pushUnique(item);
          if (results.length >= maxCandidates) break;
        }
      } catch (err) {
        if (results.length === 0) {
          throw new Error(formatReadableNetworkError(err));
        }
      }
    }

    if (results.length === 0) {
      throw new Error(`Lagu YouTube tidak ditemukan untuk "${trimmed}".`);
    }

    const finalResults = results.slice(0, maxCandidates);
    setCachedValue(searchMetadataCache, cacheKey, finalResults);
    return finalResults;
  })();

  inflightSearchMap.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inflightSearchMap.delete(cacheKey);
  }
}

export async function searchYoutubeMetadata(
  queryOrUrl: string,
  opts?: { fastDirectOnly?: boolean; sortByLatest?: boolean },
): Promise<YoutubeTrackMetadata> {
  const candidates = await searchYoutubeMetadataCandidates(queryOrUrl, 1, opts);
  return candidates[0];
}

export async function searchYoutubeCandidatesUnderMaxDuration(
  query: string,
  maxSeconds = 420,
  maxCandidates = 6,
): Promise<Array<YoutubeTrackMetadata & { durationSec: number }>> {
  const trimmed = query.trim();
  if (!trimmed) {
    throw new Error('Masukkan judul lagu untuk dicari di YouTube.');
  }

  const cacheKey = `${trimmed.toLowerCase()}::${maxSeconds}::${maxCandidates}`;
  const cached = getCachedValue(underMaxDurationCache, cacheKey);
  if (cached) return cached;

  const existingInflight = inflightUnderMaxMap.get(cacheKey);
  if (existingInflight) return existingInflight;

  const task = (async (): Promise<Array<YoutubeTrackMetadata & { durationSec: number }>> => {
    const collected: Array<YoutubeTrackMetadata & { durationSec: number }> = [];
    const seenIds = new Set<string>();
    const pushCandidate = (cand: YoutubeTrackMetadata & { durationSec: number }) => {
      if (!cand.videoId || seenIds.has(cand.videoId)) return;
      seenIds.add(cand.videoId);
      collected.push(cand);
    };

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
              pushCandidate({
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
              });
              if (collected.length >= maxCandidates) {
                setCachedValue(underMaxDurationCache, cacheKey, collected);
                return collected;
              }
            }
          }
        }
      } catch {
        // fall through to InnerTube
      }
    }

    try {
      const candidates = await fetchSearchMetadataResilient(trimmed, true, false, 25);
      for (const meta of candidates) {
        const sec = parseDurationToSeconds(meta.durationText);
        if (sec !== null && sec > 0 && sec < maxSeconds) {
          pushCandidate({
            ...meta,
            durationSec: sec,
          });
          if (collected.length >= maxCandidates) {
            setCachedValue(underMaxDurationCache, cacheKey, collected);
            return collected;
          }
        }
      }
    } catch (err) {
      if (collected.length === 0) {
        throw new Error(formatReadableNetworkError(err));
      }
    }

    if (collected.length > 0) {
      setCachedValue(underMaxDurationCache, cacheKey, collected);
      return collected;
    }

    throw new Error(
      `Tidak ditemukan video YouTube berdurasi di bawah ${Math.floor(maxSeconds / 60)} menit untuk "${trimmed}".`,
    );
  })();

  inflightUnderMaxMap.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inflightUnderMaxMap.delete(cacheKey);
  }
}

export async function searchYoutubeUnderMaxDuration(
  query: string,
  maxSeconds = 420,
): Promise<YoutubeTrackMetadata & { durationSec: number }> {
  const candidates = await searchYoutubeCandidatesUnderMaxDuration(query, maxSeconds, 1);
  return candidates[0];
}

const PROVIDER_TIMEOUT_MS_YTMP3 = 35_000;
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

class AsyncSlotLimiter {
  private active = 0;
  private queue: Array<() => void> = [];
  constructor(private readonly maxConcurrent: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active = Math.max(0, this.active - 1);
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

const theresavLimiter = new AsyncSlotLimiter(10);

async function fetchJsonWithTimeout(
  url: string,
  init?: RequestInit & { timeoutMs?: number },
): Promise<unknown> {
  const controller = new AbortController();
  const timeoutMs = init?.timeoutMs ?? PROVIDER_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        accept: 'application/json',
        'user-agent': BROWSER_UA,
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

const DEFAULT_THERESAV_API_KEY = 'U8LwW';
const YT_AUDIO_CACHE_TTL_MS = 10 * 60_000;
const ytAudioResolveCache = new Map<string, CacheEntry<ResolvedAudioTrack>>();

export interface ResolvedVideoTrack {
  title: string;
  videoUrl: string;
  provider: string;
  quality?: string;
  durationSec?: number;
  filesizeBytes?: number;
}

interface TheresavFormatItem {
  resolution?: string;
  quality?: string;
  ext?: string;
  filesize?: number;
  size?: number;
  download_url?: string;
  url?: string;
}

function getHeaderMediaTypeOk(ct: string): boolean {
  const clean = ct.toLowerCase();
  if (!clean) return true;
  if (
    clean.includes('text/html') ||
    clean.includes('text/plain') ||
    clean.includes('application/json') ||
    clean.includes('application/xml')
  ) {
    return false;
  }
  return true;
}

async function probeDownloadableMediaUrl(
  mediaUrl: string,
  apiKey: string,
  customUserAgent?: string,
): Promise<{ ok: boolean; status: number; reason?: string }> {
  let isTheresavHost = false;
  try {
    const host = new URL(mediaUrl).hostname.toLowerCase();
    isTheresavHost = host.endsWith('theresav.com') || host.endsWith('theresav.eu');
  } catch {
    isTheresavHost = false;
  }

  const baseHeaders: Record<string, string> = {
    'user-agent': customUserAgent || BROWSER_UA,
    accept: '*/*',
    ...(isTheresavHost && apiKey ? { 'x-api-key': apiKey, 'x-apikey': apiKey } : {}),
  };

  // Try HEAD first to avoid transferring full files on servers that ignore Range
  const headController = new AbortController();
  const headTimer = setTimeout(() => headController.abort(), 6_000);
  try {
    const headResp = await fetch(mediaUrl, {
      method: 'HEAD',
      redirect: 'follow',
      signal: headController.signal,
      headers: baseHeaders,
    });
    const headCt = headResp.headers.get('content-type') || '';
    if (!getHeaderMediaTypeOk(headCt)) {
      return {
        ok: false,
        status: headResp.status || 403,
        reason: `unexpected content-type ${headCt.split(';')[0]}`,
      };
    }
    if (headResp.status === 200 || headResp.status === 206) {
      return { ok: true, status: headResp.status };
    }
  } catch {
    // Fallback to ranged GET probe
  } finally {
    clearTimeout(headTimer);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const resp = await fetch(mediaUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        ...baseHeaders,
        range: 'bytes=0-63',
      },
    });

    try {
      await resp.body?.cancel();
    } catch {
      // ignore stream cancel error
    }

    const ct = resp.headers.get('content-type') || '';
    if (!getHeaderMediaTypeOk(ct)) {
      return {
        ok: false,
        status: resp.status || 403,
        reason: `unexpected content-type ${ct.split(';')[0]}`,
      };
    }

    if (resp.status === 200 || resp.status === 206 || resp.status === 416) {
      return { ok: true, status: resp.status };
    }

    return { ok: false, status: resp.status, reason: `HTTP ${resp.status}` };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      reason: err instanceof Error ? err.message : 'probe failed',
    };
  } finally {
    clearTimeout(timer);
  }
}

function extractFormatsArray(raw: Record<string, unknown>): TheresavFormatItem[] {
  const resultNode =
    raw.result && typeof raw.result === 'object' ? (raw.result as Record<string, unknown>) : undefined;
  const dataNode =
    raw.data && typeof raw.data === 'object' ? (raw.data as Record<string, unknown>) : undefined;

  const list = Array.isArray(raw.formats)
    ? raw.formats
    : Array.isArray(resultNode?.formats)
      ? resultNode.formats
      : Array.isArray(dataNode?.formats)
        ? dataNode.formats
        : [];

  return list.filter((item): item is TheresavFormatItem => Boolean(item && typeof item === 'object'));
}

function extractDurationSecFromPayload(raw: Record<string, unknown>): number | undefined {
  const resultNode =
    raw.result && typeof raw.result === 'object' ? (raw.result as Record<string, unknown>) : undefined;
  const dataNode =
    raw.data && typeof raw.data === 'object' ? (raw.data as Record<string, unknown>) : undefined;
  const cand = [
    raw.duration_sec,
    raw.durationSec,
    raw.duration,
    resultNode?.duration_sec,
    resultNode?.duration,
    dataNode?.duration_sec,
    dataNode?.duration,
  ].find((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
  return typeof cand === 'number' ? Math.round(cand) : undefined;
}

function extractAudioDownloadCandidate(raw: Record<string, unknown>): {
  downloadUrl: string;
  title: string;
  durationSec?: number;
} {
  const resultNode =
    raw.result && typeof raw.result === 'object' ? (raw.result as Record<string, unknown>) : undefined;
  const dataNode =
    raw.data && typeof raw.data === 'object' ? (raw.data as Record<string, unknown>) : undefined;

  const candidates = [
    raw.download_url,
    raw.downloadUrl,
    raw.download,
    raw.url,
    raw.audio,
    raw.mp3,
    resultNode?.download_url,
    resultNode?.downloadUrl,
    resultNode?.download,
    resultNode?.url,
    resultNode?.audio,
    resultNode?.mp3,
    dataNode?.download_url,
    dataNode?.downloadUrl,
    dataNode?.download,
    dataNode?.url,
    dataNode?.audio,
    dataNode?.mp3,
  ];

  let dl =
    candidates.find((v): v is string => typeof v === 'string' && /^https?:\/\//i.test(v.trim()))?.trim() || '';

  if (!dl) {
    const formats = extractFormatsArray(raw)
      .map((f) => ({
        url: (f.download_url || f.url || '').trim(),
        ext: (f.ext || '').toLowerCase(),
        filesize: typeof f.filesize === 'number' ? f.filesize : typeof f.size === 'number' ? f.size : Number.MAX_SAFE_INTEGER,
      }))
      .filter((f) => /^https?:\/\//i.test(f.url))
      .sort((a, b) => a.filesize - b.filesize);

    const mp3Fmt = formats.find((f) => f.ext === 'mp3' || f.ext === 'm4a' || f.ext === 'webm');
    dl = (mp3Fmt || formats[0])?.url || '';
  }

  const rawTitle =
    (typeof raw.title === 'string' && raw.title.trim()) ||
    (typeof resultNode?.title === 'string' && resultNode.title.trim()) ||
    (typeof dataNode?.title === 'string' && dataNode.title.trim()) ||
    'YouTube Audio';

  return {
    downloadUrl: dl,
    title: rawTitle,
    durationSec: extractDurationSecFromPayload(raw),
  };
}

async function resolveViaVarhadEndpoint(
  youtubeUrl: string,
  opts?: { skipProbe?: boolean },
): Promise<ResolvedAudioTrack> {
  const endpoint = `https://api.varhad.me/download/ytmp3?url=${encodeURIComponent(youtubeUrl)}`;
  const raw = (await fetchJsonWithTimeout(endpoint, {
    method: 'GET',
    timeoutMs: PROVIDER_TIMEOUT_MS_YTMP3,
    headers: {
      accept: 'application/json',
    },
  })) as Record<string, unknown>;

  if (raw.status === false || raw.success === false) {
    const errDetail =
      (typeof raw.error === 'string' && raw.error) ||
      (typeof raw.message === 'string' && raw.message) ||
      'status=false';
    throw new Error(`Varhad YTMP3 error: ${errDetail}`);
  }

  const { downloadUrl, title, durationSec } = extractAudioDownloadCandidate(raw);
  if (!downloadUrl) {
    throw new Error('Varhad YTMP3 tidak mengembalikan URL download yang valid.');
  }

  const safeUrl = validateExternalDownloadUrl(downloadUrl);
  if (!opts?.skipProbe) {
    const probe = await probeDownloadableMediaUrl(safeUrl, '');
    if (!probe.ok) {
      throw new Error(`Stream Varhad YTMP3 ditolak (${probe.reason || `HTTP ${probe.status}`})`);
    }
  }

  return {
    title,
    audioUrl: safeUrl,
    provider: 'Varhad YTMP3',
    ...(durationSec ? { durationSec } : {}),
  };
}

async function resolveViaTheresavEndpoint(
  endpointType: 'ytmp3' | 'ytmp4',
  youtubeUrl: string,
  apiKey: string,
  domain: 'api.theresav.com' | 'api.theresav.eu' = 'api.theresav.eu',
  opts?: { skipProbe?: boolean },
): Promise<ResolvedAudioTrack> {
  const endpoint = `https://${domain}/api/download/${endpointType}?url=${encodeURIComponent(youtubeUrl)}`;
  const raw = (await fetchJsonWithTimeout(endpoint, {
    method: 'GET',
    timeoutMs: PROVIDER_TIMEOUT_MS_YTMP3,
    headers: {
      accept: 'application/json',
      'x-api-key': apiKey,
      ...(domain === 'api.theresav.eu' ? { 'x-apikey': apiKey } : {}),
    },
  })) as Record<string, unknown>;

  if (raw.status === false || raw.success === false) {
    const errDetail =
      (typeof raw.error === 'string' && raw.error) ||
      (typeof raw.message === 'string' && raw.message) ||
      'status=false';
    throw new Error(`Theresav ${endpointType.toUpperCase()} error: ${errDetail}`);
  }

  const { downloadUrl, title, durationSec } = extractAudioDownloadCandidate(raw);
  if (!downloadUrl) {
    throw new Error(`Theresav ${endpointType.toUpperCase()} tidak mengembalikan download_url yang valid.`);
  }

  const safeUrl = validateExternalDownloadUrl(downloadUrl);
  if (!opts?.skipProbe) {
    const probe = await probeDownloadableMediaUrl(safeUrl, apiKey);
    if (!probe.ok) {
      throw new Error(`Stream ${endpointType.toUpperCase()} ditolak (${probe.reason || `HTTP ${probe.status}`})`);
    }
  }

  const domainTag = domain === 'api.theresav.eu' ? 'Theresav EU' : 'Theresav COM';
  return {
    title,
    audioUrl: safeUrl,
    provider: endpointType === 'ytmp3' ? `${domainTag} YTMP3` : `${domainTag} YTMP4 (MP3 Extract)`,
    ...(durationSec ? { durationSec } : {}),
  };
}

interface InnerTubePlayerProfile {
  label: 'ANDROID_VR' | 'IOS';
  client: Record<string, unknown>;
  userAgent: string;
}

const INNERTUBE_PLAYER_PROFILES: InnerTubePlayerProfile[] = [
  {
    label: 'ANDROID_VR',
    client: {
      clientName: 'ANDROID_VR',
      clientVersion: '1.60.19',
      deviceMake: 'Oculus',
      deviceModel: 'Quest 3',
      osName: 'Android',
      osVersion: '12L',
      androidSdkVersion: 32,
      hl: 'id',
      gl: 'ID',
    },
    userAgent:
      'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
  },
  {
    label: 'IOS',
    client: {
      clientName: 'IOS',
      clientVersion: '20.10.4',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82',
      hl: 'id',
      gl: 'ID',
    },
    userAgent: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
  },
];

interface InnerTubeFormatEntry {
  itag?: number;
  url?: string;
  mimeType?: string;
  bitrate?: number;
  qualityLabel?: string;
  contentLength?: string;
  audioChannels?: number;
}

interface InnerTubePlayerResponse {
  playabilityStatus?: {
    status?: string;
    reason?: string;
  };
  videoDetails?: {
    title?: string;
    lengthSeconds?: string;
  };
  streamingData?: {
    formats?: InnerTubeFormatEntry[];
    adaptiveFormats?: InnerTubeFormatEntry[];
  };
}

async function fetchInnerTubePlayerPayload(
  videoId: string,
  profile: InnerTubePlayerProfile,
): Promise<InnerTubePlayerResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const resp = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': profile.userAgent,
        origin: 'https://www.youtube.com',
        referer: `https://www.youtube.com/watch?v=${videoId}`,
      },
      body: JSON.stringify({
        context: {
          client: profile.client,
        },
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
      }),
    });
    if (!resp.ok) {
      throw new Error(`InnerTube ${profile.label} HTTP ${resp.status}`);
    }
    return (await resp.json()) as InnerTubePlayerResponse;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveViaInnerTubePlayerAudio(
  videoId: string,
  profile: InnerTubePlayerProfile,
  opts?: { skipProbe?: boolean },
): Promise<ResolvedAudioTrack> {
  const payload = await fetchInnerTubePlayerPayload(videoId, profile);
  const status = payload.playabilityStatus?.status || 'UNKNOWN';
  if (status !== 'OK') {
    throw new Error(
      `InnerTube ${profile.label} status=${status}${payload.playabilityStatus?.reason ? ` (${payload.playabilityStatus.reason})` : ''}`,
    );
  }

  const adaptiveAudio = (payload.streamingData?.adaptiveFormats || [])
    .filter((f) => typeof f.url === 'string' && f.url.startsWith('http') && (f.mimeType || '').startsWith('audio/'))
    .sort((a, b) => {
      // Prefer itag 140 (MP4 AAC 128k), then itag 251 (Opus 130k), then higher bitrate up to ~192k
      const score = (f: InnerTubeFormatEntry): number => {
        if (f.itag === 140) return 1_000_000;
        if (f.itag === 251) return 900_000;
        if (f.itag === 141) return 850_000;
        if (f.itag === 139) return 700_000;
        return f.bitrate || 0;
      };
      return score(b) - score(a);
    });

  const progressiveFallback = (payload.streamingData?.formats || []).filter(
    (f) => typeof f.url === 'string' && f.url.startsWith('http'),
  );

  const chosen = adaptiveAudio[0] || progressiveFallback[0];
  if (!chosen?.url) {
    throw new Error(`InnerTube ${profile.label} tidak memiliki audio stream langsung.`);
  }

  const safeUrl = validateExternalDownloadUrl(chosen.url);
  if (!opts?.skipProbe) {
    const probe = await probeDownloadableMediaUrl(safeUrl, '', profile.userAgent);
    if (!probe.ok) {
      throw new Error(`Stream InnerTube ${profile.label} ditolak (${probe.reason || `HTTP ${probe.status}`})`);
    }
  }

  const title = payload.videoDetails?.title?.trim() || 'YouTube Audio';
  const durationSecRaw = Number(payload.videoDetails?.lengthSeconds || 0);
  const durationSec = Number.isFinite(durationSecRaw) && durationSecRaw > 0 ? Math.round(durationSecRaw) : undefined;

  return {
    title,
    audioUrl: safeUrl,
    provider: `YouTube InnerTube (${profile.label})`,
    ...(durationSec ? { durationSec } : {}),
  };
}

export async function resolveYoutubeAudio(
  youtubeUrl: string,
  opts?: { skipProbe?: boolean; bypassCache?: boolean },
): Promise<ResolvedAudioTrack> {
  const apiKey = store.getTheresavApiKey().trim() || DEFAULT_THERESAV_API_KEY;
  const videoId = extractYoutubeVideoId(youtubeUrl);
  const cacheKey = videoId || youtubeUrl.trim();

  if (!opts?.bypassCache) {
    const cached = getCachedValue(ytAudioResolveCache, cacheKey);
    if (cached) {
      return cached;
    }
  } else {
    ytAudioResolveCache.delete(cacheKey);
  }

  const urlVariants = Array.from(
    new Set(
      videoId
        ? [`https://www.youtube.com/watch?v=${videoId}`, `https://youtu.be/${videoId}`, youtubeUrl.trim()]
        : [youtubeUrl.trim()],
    ),
  );

  const primaryWatchUrl = urlVariants[0];
  const androidVrProfile = INNERTUBE_PLAYER_PROFILES[0];
  const remainingProfiles = videoId ? INNERTUBE_PLAYER_PROFILES.slice(1) : [];

  const fastTierSteps: Array<{ label: string; run: () => Promise<ResolvedAudioTrack> }> = [
    {
      label: 'Theresav EU YTMP3',
      run: () => resolveViaTheresavEndpoint('ytmp3', primaryWatchUrl, apiKey, 'api.theresav.eu', opts),
    },
    ...(videoId && androidVrProfile
      ? [
          {
            label: `InnerTube ${androidVrProfile.label}`,
            run: () => resolveViaInnerTubePlayerAudio(videoId, androidVrProfile, opts),
          },
        ]
      : []),
  ];

  const fallbackPlan: Array<{ label: string; run: () => Promise<ResolvedAudioTrack> }> = [
    ...remainingProfiles.map((profile) => ({
      label: `InnerTube ${profile.label}`,
      run: () => resolveViaInnerTubePlayerAudio(videoId!, profile, opts),
    })),
    {
      label: 'Theresav COM YTMP3',
      run: () => resolveViaTheresavEndpoint('ytmp3', primaryWatchUrl, apiKey, 'api.theresav.com', opts),
    },
    {
      label: 'Varhad YTMP3',
      run: () => resolveViaVarhadEndpoint(primaryWatchUrl, opts),
    },
    {
      label: 'Theresav EU YTMP4 (MP3 Extract)',
      run: () => resolveViaTheresavEndpoint('ytmp4', primaryWatchUrl, apiKey, 'api.theresav.eu', opts),
    },
    {
      label: 'Theresav COM YTMP4 (MP3 Extract)',
      run: () => resolveViaTheresavEndpoint('ytmp4', primaryWatchUrl, apiKey, 'api.theresav.com', opts),
    },
  ];

  return theresavLimiter.run(async () => {
    const errors: string[] = [];

    try {
      const fastResolved = await Promise.any(
        fastTierSteps.map((step) =>
          step.run().catch((err) => {
            const msg = err instanceof Error ? err.message : 'unknown error';
            errors.push(`${step.label}: ${msg}`);
            store.addLog('WARN', 'YT_DOWNLOADER', `${step.label} (${primaryWatchUrl}) failed: ${msg}`);
            throw err;
          }),
        ),
      );
      ytAudioResolveCache.set(cacheKey, {
        value: fastResolved,
        expiresAt: Date.now() + YT_AUDIO_CACHE_TTL_MS,
      });
      store.addLog('INFO', 'YT_DOWNLOADER', `Resolved "${fastResolved.title}" via ${fastResolved.provider}`);
      return fastResolved;
    } catch {
      // Fall through to sequential fallback providers
    }

    for (let i = 0; i < fallbackPlan.length; i += 1) {
      const step = fallbackPlan[i];
      try {
        const resolved = await step.run();
        ytAudioResolveCache.set(cacheKey, {
          value: resolved,
          expiresAt: Date.now() + YT_AUDIO_CACHE_TTL_MS,
        });
        store.addLog('INFO', 'YT_DOWNLOADER', `Resolved "${resolved.title}" via ${resolved.provider}`);
        return resolved;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown error';
        errors.push(`${step.label}: ${msg}`);
        store.addLog('WARN', 'YT_DOWNLOADER', `${step.label} (${primaryWatchUrl}) failed: ${msg}`);
      }
    }

    throw new Error(`YouTube MP3 gagal (${errors[0] || errors[errors.length - 1] || 'semua provider gagal'})`);
  });
}

function parseQualityRank(raw?: string): number {
  const m = (raw || '').match(/(\d{3,4})p/i);
  return m ? Number.parseInt(m[1], 10) : 0;
}

async function resolveVideoViaTheresav(
  youtubeUrl: string,
  apiKey: string,
  domain: 'api.theresav.eu' | 'api.theresav.com',
  maxBytes: number,
  preferredQuality?: string,
  skipProbe?: boolean,
): Promise<ResolvedVideoTrack> {
  const endpoint = `https://${domain}/api/download/ytmp4?url=${encodeURIComponent(youtubeUrl)}`;
  const raw = (await fetchJsonWithTimeout(endpoint, {
    method: 'GET',
    timeoutMs: PROVIDER_TIMEOUT_MS_YTMP3,
    headers: {
      accept: 'application/json',
      'x-api-key': apiKey,
      ...(domain === 'api.theresav.eu' ? { 'x-apikey': apiKey } : {}),
    },
  })) as Record<string, unknown>;

  if (raw.status === false || raw.success === false) {
    const errDetail =
      (typeof raw.error === 'string' && raw.error) ||
      (typeof raw.message === 'string' && raw.message) ||
      'status=false';
    throw new Error(`${domain} YTMP4 error: ${errDetail}`);
  }

  const title =
    (typeof raw.title === 'string' && raw.title.trim()) ||
    'YouTube Video';
  const durationSec = extractDurationSecFromPayload(raw);
  const formats = extractFormatsArray(raw)
    .map((f) => ({
      url: (f.download_url || f.url || '').trim(),
      ext: (f.ext || 'mp4').toLowerCase(),
      quality: (f.resolution || f.quality || '').toUpperCase(),
      rank: parseQualityRank(f.resolution || f.quality || ''),
      filesize: typeof f.filesize === 'number' ? f.filesize : typeof f.size === 'number' ? f.size : 0,
    }))
    .filter((f) => /^https?:\/\//i.test(f.url) && f.ext === 'mp4');

  let picked: { url: string; quality: string; filesize: number } | null = null;
  if (formats.length > 0) {
    const underLimit = formats.filter((f) => !f.filesize || f.filesize <= maxBytes);
    const pool = underLimit.length > 0 ? underLimit : formats;
    const prefRank = parseQualityRank(preferredQuality);
    if (prefRank > 0) {
      const exact = pool.find((f) => f.rank === prefRank);
      if (exact) picked = exact;
    }
    if (!picked) {
      // Pick best quality <= 720p that fits under maxBytes (or smallest if all exceed)
      const sorted = [...pool].sort((a, b) => {
        const aScore = a.rank <= 720 ? a.rank : 720 - (a.rank - 720);
        const bScore = b.rank <= 720 ? b.rank : 720 - (b.rank - 720);
        return bScore - aScore;
      });
      picked = sorted[0];
    }
  } else {
    const single = extractAudioDownloadCandidate(raw);
    if (single.downloadUrl) {
      picked = { url: single.downloadUrl, quality: 'MP4', filesize: 0 };
    }
  }

  if (!picked?.url) {
    throw new Error(`${domain} YTMP4 tidak mengembalikan format video MP4 yang valid.`);
  }

  const safeUrl = validateExternalDownloadUrl(picked.url);
  if (!skipProbe) {
    const probe = await probeDownloadableMediaUrl(safeUrl, apiKey);
    if (!probe.ok) {
      throw new Error(`Stream video ${domain} ditolak (${probe.reason || `HTTP ${probe.status}`})`);
    }
  }

  return {
    title,
    videoUrl: safeUrl,
    provider: domain === 'api.theresav.eu' ? 'Theresav EU YTMP4' : 'Theresav COM YTMP4',
    quality: picked.quality || 'MP4',
    ...(durationSec ? { durationSec } : {}),
    ...(picked.filesize > 0 ? { filesizeBytes: picked.filesize } : {}),
  };
}

async function resolveVideoViaInnerTube(
  videoId: string,
  profile: InnerTubePlayerProfile,
  maxBytes: number,
  skipProbe?: boolean,
): Promise<ResolvedVideoTrack> {
  const payload = await fetchInnerTubePlayerPayload(videoId, profile);
  const status = payload.playabilityStatus?.status || 'UNKNOWN';
  if (status !== 'OK') {
    throw new Error(`InnerTube ${profile.label} status=${status}`);
  }

  const progressiveMp4 = (payload.streamingData?.formats || [])
    .filter((f) => typeof f.url === 'string' && f.url.startsWith('http') && (f.mimeType || '').includes('video/mp4'))
    .map((f) => ({
      url: f.url!,
      quality: f.qualityLabel || (f.itag === 22 ? '720p' : '360p'),
      rank: parseQualityRank(f.qualityLabel || (f.itag === 22 ? '720p' : '360p')),
      filesize: Number(f.contentLength || 0) || 0,
    }))
    .sort((a, b) => b.rank - a.rank);

  const fitting = progressiveMp4.filter((f) => !f.filesize || f.filesize <= maxBytes);
  const chosen = fitting[0] || progressiveMp4[progressiveMp4.length - 1];
  if (!chosen) {
    throw new Error(`InnerTube ${profile.label} tidak menyediakan stream MP4 gabungan.`);
  }

  const safeUrl = validateExternalDownloadUrl(chosen.url);
  if (!skipProbe) {
    const probe = await probeDownloadableMediaUrl(safeUrl, '', profile.userAgent);
    if (!probe.ok) {
      throw new Error(`Stream video InnerTube ${profile.label} ditolak (${probe.reason || `HTTP ${probe.status}`})`);
    }
  }

  const durationSecRaw = Number(payload.videoDetails?.lengthSeconds || 0);
  return {
    title: payload.videoDetails?.title?.trim() || 'YouTube Video',
    videoUrl: safeUrl,
    provider: `YouTube InnerTube (${profile.label})`,
    quality: chosen.quality,
    ...(Number.isFinite(durationSecRaw) && durationSecRaw > 0 ? { durationSec: Math.round(durationSecRaw) } : {}),
    ...(chosen.filesize > 0 ? { filesizeBytes: chosen.filesize } : {}),
  };
}

export async function resolveYoutubeVideo(
  youtubeUrl: string,
  opts?: { preferredQuality?: string; maxSizeMb?: number; skipProbe?: boolean },
): Promise<ResolvedVideoTrack> {
  const apiKey = store.getTheresavApiKey().trim() || DEFAULT_THERESAV_API_KEY;
  const videoId = extractYoutubeVideoId(youtubeUrl);
  const maxBytes = Math.max(15, opts?.maxSizeMb || 55) * 1024 * 1024;
  const primaryWatchUrl = videoId ? `https://www.youtube.com/watch?v=${videoId}` : youtubeUrl.trim();

  const plan: Array<{ label: string; run: () => Promise<ResolvedVideoTrack> }> = [
    {
      label: 'Theresav EU YTMP4',
      run: () => resolveVideoViaTheresav(primaryWatchUrl, apiKey, 'api.theresav.eu', maxBytes, opts?.preferredQuality, opts?.skipProbe),
    },
    ...(videoId
      ? INNERTUBE_PLAYER_PROFILES.map((profile) => ({
          label: `InnerTube ${profile.label} MP4`,
          run: () => resolveVideoViaInnerTube(videoId, profile, maxBytes, opts?.skipProbe),
        }))
      : []),
    {
      label: 'Theresav COM YTMP4',
      run: () => resolveVideoViaTheresav(primaryWatchUrl, apiKey, 'api.theresav.com', maxBytes, opts?.preferredQuality, opts?.skipProbe),
    },
  ];

  return theresavLimiter.run(async () => {
    const errors: string[] = [];
    for (let i = 0; i < plan.length; i += 1) {
      const step = plan[i];
      try {
        const resolved = await step.run();
        store.addLog('INFO', 'YT_VIDEO_DL', `Resolved "${resolved.title}" (${resolved.quality || 'MP4'}) via ${resolved.provider}`);
        return resolved;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown error';
        errors.push(`${step.label}: ${msg}`);
        store.addLog('WARN', 'YT_VIDEO_DL', `${step.label} (${primaryWatchUrl}) failed: ${msg}`);
      }
    }
    throw new Error(`YouTube MP4 gagal (${errors[0] || errors[errors.length - 1] || 'semua provider gagal'})`);
  });
}

async function probeUrlOk(url: string, timeoutMs = 5_000): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      signal: controller.signal,
    });
    return resp.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyYoutubeWorkingLinks(urlOrQuery: string): Promise<VerifiedYoutubeLinksResult> {
  const meta = await searchYoutubeMetadata(urlOrQuery, { fastDirectOnly: false });
  const maxResThumb = meta.videoId
    ? `https://i.ytimg.com/vi/${meta.videoId}/maxresdefault.jpg`
    : meta.thumbnailUrl;

  const [oembedCheck, maxResOk, fallbackThumbOk] = await Promise.all([
    fetchYoutubeOEmbed(meta.youtubeUrl).catch(() => null),
    probeUrlOk(maxResThumb),
    probeUrlOk(meta.thumbnailUrl),
  ]);

  const watchOk = Boolean(oembedCheck?.title) || (await probeUrlOk(meta.youtubeUrl));
  const bestThumb = maxResOk ? maxResThumb : meta.thumbnailUrl;
  const thumbnailOk = maxResOk || fallbackThumbOk;

  try {
    const resolved = await resolveYoutubeAudio(meta.youtubeUrl);
    const enrichedMeta: YoutubeTrackMetadata = {
      ...meta,
      thumbnailUrl: bestThumb,
      ...(resolved.title && resolved.title !== 'YouTube Audio' && meta.title === 'YouTube Music'
        ? { title: resolved.title }
        : {}),
    };
    return {
      meta: enrichedMeta,
      watchOk,
      thumbnailOk,
      streamOk: true,
      streamUrl: resolved.audioUrl,
      provider: resolved.provider,
    };
  } catch (err) {
    return {
      meta: { ...meta, thumbnailUrl: bestThumb },
      watchOk,
      thumbnailOk,
      streamOk: false,
      streamError: err instanceof Error ? err.message : 'Stream tidak dapat diakses saat ini',
    };
  }
}
