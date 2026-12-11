import { store } from '../database/store.js';
import { validateExternalDownloadUrl } from '../security/authMiddleware.js';

export interface TikTokAudioResult {
  title: string;
  audioUrl?: string;
  binaryBuffer?: Buffer;
  contentType?: string;
  provider: string;
}

export interface TikTokMediaResult {
  title: string;
  author?: string;
  thumbnailUrl?: string;
  videoUrl?: string;
  hdVideoUrl?: string;
  wmVideoUrl?: string;
  audioUrl?: string;
  imageUrls?: string[];
  binaryBuffer?: Buffer;
  binaryKind?: 'video' | 'audio';
  contentType?: string;
  provider: string;
}

const AUDIO_KEYS = ['music', 'audio', 'mp3', 'sound', 'audioUrl', 'musicUrl'];
const VIDEO_KEYS = [
  'nowm',
  'no_watermark',
  'noWatermark',
  'video_nowm',
  'videoNoWatermark',
  'play',
  'video',
  'mp4',
  'videoUrl',
  'download_url',
  'downloadUrl',
];
const HD_VIDEO_KEYS = ['hdplay', 'hd', 'video_hd', 'hdUrl', 'videoHd'];
const WM_VIDEO_KEYS = ['wmplay', 'wm', 'watermark', 'video_wm', 'wmUrl'];
const TITLE_KEYS = ['title', 'desc', 'description', 'caption', 'name'];
const THUMB_KEYS = ['cover', 'origin_cover', 'dynamic_cover', 'thumbnail', 'thumb'];

const IGNORED_AUDIO_BRANCHES = new Set([
  'thumbnail',
  'thumb',
  'avatar',
  'cover',
  'image',
  'images',
  'img',
  'video',
  'play',
  'wmplay',
  'hdplay',
  'nowm',
  'wm',
  'dynamic_cover',
  'origin_cover',
]);

const IGNORED_VIDEO_BRANCHES = new Set([
  'thumbnail',
  'thumb',
  'avatar',
  'cover',
  'image',
  'images',
  'img',
  'music',
  'music_info',
  'audio',
  'mp3',
  'sound',
  'dynamic_cover',
  'origin_cover',
]);

function safeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  try {
    return validateExternalDownloadUrl(trimmed);
  } catch {
    return undefined;
  }
}

function extractUrlFromUnknown(val: unknown): string | null {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return /^https?:\/\//i.test(trimmed) ? trimmed : null;
  }
  if (Array.isArray(val)) {
    for (const item of val) {
      const found = extractUrlFromUnknown(item);
      if (found) return found;
    }
    return null;
  }
  if (val && typeof val === 'object') {
    const rec = val as Record<string, unknown>;
    const candidates = [
      rec.nowm,
      rec.no_watermark,
      rec.noWatermark,
      rec.hd,
      rec.url,
      rec.playUrl,
      rec.play,
      rec.src,
      rec.link,
      rec.download,
      rec.downloadUrl,
    ];
    for (const c of candidates) {
      if (typeof c === 'string' && /^https?:\/\//i.test(c.trim())) {
        return c.trim();
      }
    }
  }
  return null;
}

function extractPriorityValue(
  obj: unknown,
  priorityKeys: string[],
  ignoredBranches: Set<string>,
  requireHttpUrl: boolean,
  depth = 0,
): string | null {
  if (!obj || typeof obj !== 'object' || depth > 5) return null;

  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = extractPriorityValue(item, priorityKeys, ignoredBranches, requireHttpUrl, depth + 1);
      if (found) return found;
    }
    return null;
  }

  const record = obj as Record<string, unknown>;

  for (const key of priorityKeys) {
    const val = record[key];
    if (typeof val === 'string' && val.trim()) {
      const trimmed = val.trim();
      if (!requireHttpUrl || /^https?:\/\//i.test(trimmed)) {
        return trimmed;
      }
    }
    if (val && typeof val === 'object') {
      if (requireHttpUrl) {
        const nestedUrl = extractUrlFromUnknown(val);
        if (nestedUrl) return nestedUrl;
      } else {
        const rec = val as Record<string, unknown>;
        const nestedStr = rec.nickname || rec.unique_id || rec.username || rec.name || rec.title;
        if (typeof nestedStr === 'string' && nestedStr.trim()) {
          return nestedStr.trim();
        }
      }
    }
  }

  for (const [k, val] of Object.entries(record)) {
    if (ignoredBranches.has(k.toLowerCase())) continue;
    if (val && typeof val === 'object') {
      const found = extractPriorityValue(val, priorityKeys, ignoredBranches, requireHttpUrl, depth + 1);
      if (found) return found;
    }
  }

  return null;
}

function collectMediaArrayItems(
  obj: unknown,
  depth = 0,
): { videoUrls: string[]; audioUrls: string[]; imageUrls: string[] } {
  const result = { videoUrls: [] as string[], audioUrls: [] as string[], imageUrls: [] as string[] };
  if (!obj || typeof obj !== 'object' || depth > 5) return result;

  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (typeof item === 'string' && /^https?:\/\//i.test(item.trim())) {
        // String arrays under image keys are handled by image extraction
        continue;
      }
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const rawUrl = extractUrlFromUnknown(rec);
        const typeText = String(
          rec.type || rec.mediaType || rec.format || rec.ext || rec.label || rec.quality || rec.name || '',
        ).toLowerCase();
        if (rawUrl) {
          if (typeText.includes('audio') || typeText.includes('mp3') || typeText.includes('music')) {
            result.audioUrls.push(rawUrl);
          } else if (typeText.includes('image') || typeText.includes('photo') || typeText.includes('jpg') || typeText.includes('png')) {
            result.imageUrls.push(rawUrl);
          } else if (typeText.includes('video') || typeText.includes('mp4') || typeText.includes('hd') || typeText.includes('nowm') || typeText.includes('wm')) {
            result.videoUrls.push(rawUrl);
          }
        }
        const nested = collectMediaArrayItems(rec, depth + 1);
        result.videoUrls.push(...nested.videoUrls);
        result.audioUrls.push(...nested.audioUrls);
        result.imageUrls.push(...nested.imageUrls);
      }
    }
    return result;
  }

  for (const [k, val] of Object.entries(obj as Record<string, unknown>)) {
    if ((k === 'images' || k === 'slides' || k === 'photos') && Array.isArray(val)) {
      for (const item of val) {
        const u = extractUrlFromUnknown(item);
        if (u) result.imageUrls.push(u);
      }
      continue;
    }
    if (val && typeof val === 'object') {
      const nested = collectMediaArrayItems(val, depth + 1);
      result.videoUrls.push(...nested.videoUrls);
      result.audioUrls.push(...nested.audioUrls);
      result.imageUrls.push(...nested.imageUrls);
    }
  }
  return result;
}

function extractAuthor(obj: unknown, depth = 0): string | undefined {
  if (!obj || typeof obj !== 'object' || depth > 4) return undefined;
  const rec = obj as Record<string, unknown>;
  const authorVal = rec.author ?? rec.creator ?? rec.uploader;
  if (typeof authorVal === 'string' && authorVal.trim()) {
    return authorVal.trim().slice(0, 80);
  }
  if (authorVal && typeof authorVal === 'object') {
    const a = authorVal as Record<string, unknown>;
    const nick = a.nickname || a.name || a.unique_id || a.uniqueId || a.username;
    if (typeof nick === 'string' && nick.trim()) {
      return nick.trim().slice(0, 80);
    }
  }
  for (const val of Object.values(rec)) {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const found = extractAuthor(val, depth + 1);
      if (found) return found;
    }
  }
  return undefined;
}

async function tryTheresavTikTokMedia(tiktokUrl: string, apiKey: string): Promise<TikTokMediaResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);

  try {
    const endpoint = `https://api.theresav.com/api/download/tiktok?url=${encodeURIComponent(tiktokUrl)}`;
    const resp = await fetch(endpoint, {
      method: 'GET',
      headers: {
        'x-api-key': apiKey,
        accept: 'application/json, */*',
      },
      signal: controller.signal,
    });

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      throw new Error(`Theresav TikTok API returned HTTP ${resp.status}${errBody ? `: ${errBody.slice(0, 120)}` : ''}`);
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();

    if (
      contentType.includes('audio/') ||
      contentType.includes('video/') ||
      contentType.includes('application/octet-stream')
    ) {
      const arrayBuf = await resp.arrayBuffer();
      const buf = Buffer.from(arrayBuf);
      if (buf.length < 1024) {
        throw new Error('Theresav returned empty binary stream');
      }
      const isAudio = contentType.includes('audio/');
      store.addLog(
        'INFO',
        'TIKTOK_DOWNLOADER',
        `Received direct binary ${isAudio ? 'audio' : 'video'} stream from Theresav`,
      );
      return {
        title: isAudio ? 'TikTok Audio' : 'TikTok Video',
        binaryBuffer: buf,
        binaryKind: isAudio ? 'audio' : 'video',
        contentType,
        provider: 'Theresav TikTok API',
      };
    }

    const text = await resp.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('Theresav returned non-JSON response');
    }

    const mediaBuckets = collectMediaArrayItems(json);
    const hdVideoUrl = safeHttpUrl(
      extractPriorityValue(json, HD_VIDEO_KEYS, IGNORED_VIDEO_BRANCHES, true),
    );
    const videoUrl =
      safeHttpUrl(extractPriorityValue(json, VIDEO_KEYS, IGNORED_VIDEO_BRANCHES, true)) ||
      safeHttpUrl(mediaBuckets.videoUrls[0]);
    const wmVideoUrl = safeHttpUrl(
      extractPriorityValue(json, WM_VIDEO_KEYS, IGNORED_VIDEO_BRANCHES, true),
    );
    const audioUrl =
      safeHttpUrl(extractPriorityValue(json, AUDIO_KEYS, IGNORED_AUDIO_BRANCHES, true)) ||
      safeHttpUrl(mediaBuckets.audioUrls[0]);
    const thumbnailUrl = safeHttpUrl(
      extractPriorityValue(json, THUMB_KEYS, new Set(), true),
    );
    const imageUrls = Array.from(
      new Set(mediaBuckets.imageUrls.map((u) => safeHttpUrl(u)).filter((u): u is string => Boolean(u))),
    );

    if (!videoUrl && !hdVideoUrl && !wmVideoUrl && !audioUrl && imageUrls.length === 0) {
      const rec = json && typeof json === 'object' ? (json as Record<string, unknown>) : {};
      const apiErr = rec.message || rec.error || rec.msg;
      throw new Error(
        typeof apiErr === 'string' && apiErr.trim()
          ? `Theresav API: ${apiErr.trim()}`
          : 'No video/audio URL found in Theresav response',
      );
    }

    const title =
      extractPriorityValue(json, TITLE_KEYS, new Set(['author', 'music_info']), false) ||
      'TikTok Media';
    const author = extractAuthor(json);

    store.addLog('INFO', 'TIKTOK_DOWNLOADER', `Resolved TikTok "${title.slice(0, 60)}" via Theresav`);

    return {
      title: title.slice(0, 140),
      author,
      thumbnailUrl,
      videoUrl: videoUrl || hdVideoUrl || wmVideoUrl,
      hdVideoUrl,
      wmVideoUrl,
      audioUrl,
      imageUrls: imageUrls.length > 0 ? imageUrls : undefined,
      provider: 'Theresav TikTok API',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function tryPublicTikWmMedia(tiktokUrl: string): Promise<TikTokMediaResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);

  try {
    const endpoint = `https://www.tikwm.com/api/?url=${encodeURIComponent(tiktokUrl)}&hd=1`;
    const resp = await fetch(endpoint, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        'user-agent': 'BAXDEV-WA-Uploader/1.0',
      },
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`TikWM returned HTTP ${resp.status}`);
    }
    const json = (await resp.json()) as {
      code?: number;
      msg?: string;
      data?: {
        title?: string;
        author?: { nickname?: string; unique_id?: string };
        cover?: string;
        play?: string;
        hdplay?: string;
        wmplay?: string;
        music?: string;
        music_info?: { title?: string; play?: string };
        images?: string[];
      };
    };

    const normalizeTikWm = (u?: string): string | undefined => {
      if (!u || !u.trim()) return undefined;
      const full = u.startsWith('/') ? `https://www.tikwm.com${u}` : u;
      return safeHttpUrl(full);
    };

    const videoUrl = normalizeTikWm(json.data?.play);
    const hdVideoUrl = normalizeTikWm(json.data?.hdplay);
    const wmVideoUrl = normalizeTikWm(json.data?.wmplay);
    const audioUrl = normalizeTikWm(json.data?.music || json.data?.music_info?.play);
    const thumbnailUrl = normalizeTikWm(json.data?.cover);
    const imageUrls = Array.isArray(json.data?.images)
      ? json.data.images.map((u) => normalizeTikWm(u)).filter((u): u is string => Boolean(u))
      : undefined;

    if (!videoUrl && !hdVideoUrl && !wmVideoUrl && !audioUrl && (!imageUrls || imageUrls.length === 0)) {
      throw new Error(json.msg || 'No media found in TikWM response');
    }

    const title = (json.data?.title || json.data?.music_info?.title || 'TikTok Media').trim();
    const author = (json.data?.author?.nickname || json.data?.author?.unique_id || '').trim() || undefined;
    store.addLog('INFO', 'TIKTOK_DOWNLOADER', `Resolved TikTok "${title.slice(0, 60)}" via TikWM fallback`);

    return {
      title: title.slice(0, 140),
      author,
      thumbnailUrl,
      videoUrl: videoUrl || hdVideoUrl || wmVideoUrl,
      hdVideoUrl,
      wmVideoUrl,
      audioUrl,
      imageUrls: imageUrls && imageUrls.length > 0 ? imageUrls : undefined,
      provider: 'TikWM Fallback',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveTikTokMedia(tiktokUrl: string): Promise<TikTokMediaResult> {
  const apiKey = store.getTheresavApiKey();
  if (apiKey) {
    try {
      return await tryTheresavTikTokMedia(tiktokUrl, apiKey);
    } catch (err) {
      store.addLog(
        'WARN',
        'TIKTOK_DOWNLOADER',
        `Theresav failed (${err instanceof Error ? err.message : 'error'}), trying fallback`,
      );
    }
  }
  return await tryPublicTikWmMedia(tiktokUrl);
}

export async function resolveTikTokAudio(tiktokUrl: string): Promise<TikTokAudioResult> {
  const media = await resolveTikTokMedia(tiktokUrl);
  if (media.binaryBuffer && media.binaryKind === 'audio') {
    return {
      title: media.title,
      binaryBuffer: media.binaryBuffer,
      contentType: media.contentType,
      provider: media.provider,
    };
  }
  const audioUrl = media.audioUrl;
  if (audioUrl) {
    return {
      title: media.title,
      audioUrl,
      provider: media.provider,
    };
  }
  if (media.videoUrl || media.binaryBuffer) {
    return {
      title: media.title,
      audioUrl: media.videoUrl,
      binaryBuffer: media.binaryBuffer,
      contentType: media.contentType,
      provider: media.provider,
    };
  }
  throw new Error('Tidak ada audio yang tersedia pada tautan TikTok ini');
}

export async function downloadExternalMediaBuffer(
  rawUrl: string,
  maxSizeMb = 45,
): Promise<{ buffer: Buffer; contentType: string }> {
  const safeUrl = validateExternalDownloadUrl(rawUrl);
  const maxBytes = maxSizeMb * 1024 * 1024;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 50_000);

  try {
    const resp = await fetch(safeUrl, {
      method: 'GET',
      headers: {
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        referer: 'https://www.tiktok.com/',
        accept: '*/*',
      },
      signal: controller.signal,
    });

    if (!resp.ok) {
      throw new Error(`Media download returned HTTP ${resp.status}`);
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html')) {
      throw new Error('Media endpoint returned HTML instead of media file');
    }

    const contentLength = Number(resp.headers.get('content-length') || 0);
    if (contentLength > maxBytes) {
      throw new Error(
        `Ukuran file (${(contentLength / (1024 * 1024)).toFixed(1)} MB) melebihi batas ${maxSizeMb} MB`,
      );
    }

    const buffer = Buffer.from(await resp.arrayBuffer());
    if (buffer.length < 512) {
      throw new Error('File media kosong atau rusak');
    }
    if (buffer.length > maxBytes) {
      throw new Error(
        `Ukuran file (${(buffer.length / (1024 * 1024)).toFixed(1)} MB) melebihi batas ${maxSizeMb} MB`,
      );
    }

    return { buffer, contentType };
  } finally {
    clearTimeout(timer);
  }
}
