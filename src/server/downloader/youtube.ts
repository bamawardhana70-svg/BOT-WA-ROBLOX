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

const PROVIDER_TIMEOUT_MS = 8_500;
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
  const ymd = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `2.${ymd}.00.00`;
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

async function fetchInnerTubeSearchRaw(
  query: string,
  videoOnly = true,
  sortByLatest = false,
): Promise<unknown> {
  const endpoint = 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false';
  const clientVersion = getLatestInnerTubeClientVersion();
  // CAISAhAB = sort by upload date (terbaru) + video filter; EgIQAQ%3D%3D = relevance + video filter
  const searchParams = sortByLatest ? 'CAISAhAB' : videoOnly ? 'EgIQAQ%3D%3D' : undefined;
  return fetchJsonWithTimeout(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': BROWSER_UA,
      'x-youtube-client-name': '1',
      'x-youtube-client-version': clientVersion,
      origin: 'https://www.youtube.com',
      referer: 'https://www.youtube.com/',
    },
    body: JSON.stringify({
      context: {
        client: {
          clientName: 'WEB',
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

async function searchYoutubeViaInnerTube(
  query: string,
  preferredVideoId?: string,
): Promise<YoutubeTrackMetadata | null> {
  const raw = await fetchInnerTubeSearchRaw(query, !preferredVideoId, false);
  const list = collectSearchMetadataDeep(raw, 20);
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
        // Parallel lookup: oEmbed (exact title/author/thumb) + InnerTube (duration, views, publishedTime)
        const [oembed, innerRaw] = await Promise.all([
          fetchYoutubeOEmbed(canonicalUrl),
          fetchInnerTubeSearchRaw(directVideoId, false, false).catch(() => null),
        ]);
        const innerItems = innerRaw ? collectSearchMetadataDeep(innerRaw, 10) : [];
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
        const raw = await fetchInnerTubeSearchRaw(directVideoId, false, false).catch(() => null);
        if (raw) {
          const items = collectSearchMetadataDeep(raw, 10);
          const exact = items.find((item) => item.videoId === directVideoId);
          pushUnique(exact || items[0]);
        }
      }

      if (results.length === 0) {
        const byUrl = await searchYoutubeViaInnerTube(canonicalUrl, directVideoId).catch(() => null);
        pushUnique(byUrl);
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
        const raw = await fetchInnerTubeSearchRaw(trimmed, true, Boolean(opts?.sortByLatest));
        const items = collectSearchMetadataDeep(raw, Math.max(15, maxCandidates * 3));
        for (const item of items) {
          pushUnique(item);
          if (results.length >= maxCandidates) break;
        }
      } catch (err) {
        if (results.length === 0) {
          throw new Error(
            `Gagal mencari lagu di YouTube API: ${err instanceof Error ? err.message : 'kesalahan jaringan'}`,
          );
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

    const raw = await fetchInnerTubeSearchRaw(trimmed, true);
    const candidates = collectSearchMetadataDeep(raw, 25);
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

const theresavLimiter = new AsyncSlotLimiter(6);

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

async function probeDownloadableMediaUrl(
  mediaUrl: string,
  apiKey: string,
): Promise<{ ok: boolean; status: number; reason?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    let isTheresavHost = false;
    try {
      const host = new URL(mediaUrl).hostname.toLowerCase();
      isTheresavHost = host.endsWith('theresav.com') || host.endsWith('theresav.eu');
    } catch {
      isTheresavHost = false;
    }

    const resp = await fetch(mediaUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': BROWSER_UA,
        accept: '*/*',
        range: 'bytes=0-63',
        ...(isTheresavHost && apiKey ? { 'x-api-key': apiKey, 'x-apikey': apiKey } : {}),
      },
    });

    try {
      await resp.body?.cancel();
    } catch {
      // ignore stream cancel error
    }

    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html') || ct.includes('text/plain') || ct.includes('application/json')) {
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

function extractAudioDownloadCandidate(raw: Record<string, unknown>): {
  downloadUrl: string;
  title: string;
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

  const dl = candidates.find((v): v is string => typeof v === 'string' && /^https?:\/\//i.test(v.trim()))?.trim() || '';
  const rawTitle =
    (typeof raw.title === 'string' && raw.title.trim()) ||
    (typeof resultNode?.title === 'string' && resultNode.title.trim()) ||
    (typeof dataNode?.title === 'string' && dataNode.title.trim()) ||
    'YouTube Audio';

  return { downloadUrl: dl, title: rawTitle };
}

async function resolveViaVarhadEndpoint(youtubeUrl: string): Promise<ResolvedAudioTrack> {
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

  const { downloadUrl, title } = extractAudioDownloadCandidate(raw);
  if (!downloadUrl) {
    throw new Error('Varhad YTMP3 tidak mengembalikan URL download yang valid.');
  }

  const safeUrl = validateExternalDownloadUrl(downloadUrl);
  const probe = await probeDownloadableMediaUrl(safeUrl, '');
  if (!probe.ok) {
    throw new Error(`Stream Varhad YTMP3 ditolak (${probe.reason || `HTTP ${probe.status}`})`);
  }

  return {
    title,
    audioUrl: safeUrl,
    provider: 'Varhad YTMP3',
  };
}

async function resolveViaTheresavEndpoint(
  endpointType: 'ytmp3' | 'ytmp4',
  youtubeUrl: string,
  apiKey: string,
  domain: 'api.theresav.com' | 'api.theresav.eu' = 'api.theresav.com',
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

  const { downloadUrl, title } = extractAudioDownloadCandidate(raw);
  if (!downloadUrl) {
    throw new Error(`Theresav ${endpointType.toUpperCase()} tidak mengembalikan download_url yang valid.`);
  }

  const safeUrl = validateExternalDownloadUrl(downloadUrl);
  const probe = await probeDownloadableMediaUrl(safeUrl, apiKey);
  if (!probe.ok) {
    throw new Error(`Stream ${endpointType.toUpperCase()} ditolak (${probe.reason || `HTTP ${probe.status}`})`);
  }

  return {
    title,
    audioUrl: safeUrl,
    provider: endpointType === 'ytmp3' ? 'Theresav YTMP3' : 'Theresav YTMP4 (MP3 Extract)',
  };
}

export async function resolveYoutubeAudio(youtubeUrl: string): Promise<ResolvedAudioTrack> {
  const apiKey = store.getTheresavApiKey().trim() || DEFAULT_THERESAV_API_KEY;
  const videoId = extractYoutubeVideoId(youtubeUrl);
  const urlVariants = Array.from(
    new Set(
      videoId
        ? [`https://www.youtube.com/watch?v=${videoId}`, `https://youtu.be/${videoId}`, youtubeUrl.trim()]
        : [youtubeUrl.trim()],
    ),
  );

  const primaryWatchUrl = urlVariants[0];
  const secondaryUrl = urlVariants[1] || primaryWatchUrl;

  const plan: Array<{ label: string; run: () => Promise<ResolvedAudioTrack> }> = [
    {
      label: 'Varhad YTMP3',
      run: () => resolveViaVarhadEndpoint(primaryWatchUrl),
    },
    {
      label: 'Theresav YTMP3',
      run: () => resolveViaTheresavEndpoint('ytmp3', primaryWatchUrl, apiKey, 'api.theresav.com'),
    },
    ...(secondaryUrl !== primaryWatchUrl
      ? [
          {
            label: 'Varhad YTMP3 (short)',
            run: () => resolveViaVarhadEndpoint(secondaryUrl),
          },
          {
            label: 'Theresav YTMP3 (short)',
            run: () => resolveViaTheresavEndpoint('ytmp3', secondaryUrl, apiKey, 'api.theresav.com'),
          },
        ]
      : []),
    {
      label: 'Theresav YTMP4 fallback',
      run: () => resolveViaTheresavEndpoint('ytmp4', primaryWatchUrl, apiKey, 'api.theresav.com'),
    },
  ];

  return theresavLimiter.run(async () => {
    const errors: string[] = [];
    for (let i = 0; i < plan.length; i += 1) {
      const step = plan[i];
      try {
        const resolved = await step.run();
        store.addLog('INFO', 'YT_DOWNLOADER', `Resolved "${resolved.title}" via ${resolved.provider}`);
        return resolved;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown error';
        errors.push(`${step.label}: ${msg}`);
        store.addLog('WARN', 'YT_DOWNLOADER', `${step.label} (${primaryWatchUrl}) failed: ${msg}`);
        if (i < plan.length - 1) {
          await new Promise((r) => setTimeout(r, 150));
        }
      }
    }

    throw new Error(`YouTube MP3 API gagal (${errors[errors.length - 1] || 'HTTP 403'})`);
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
