import { store } from '../database/store.js';
import { validateExternalDownloadUrl } from '../security/authMiddleware.js';

export interface TikTokAudioResult {
  title: string;
  audioUrl?: string;
  binaryBuffer?: Buffer;
  contentType?: string;
  provider: string;
}

const AUDIO_KEYS = ['music', 'audio', 'mp3', 'sound'];
const TITLE_KEYS = ['title', 'desc', 'description', 'caption', 'name'];
const IGNORED_KEYS = new Set([
  'thumbnail',
  'thumb',
  'avatar',
  'cover',
  'image',
  'img',
  'video',
  'play',
  'wmplay',
  'hdplay',
  'dynamic_cover',
  'origin_cover',
]);

function extractPriorityValue(
  obj: unknown,
  priorityKeys: string[],
  depth = 0,
): string | null {
  if (!obj || typeof obj !== 'object' || depth > 5) return null;
  const record = obj as Record<string, unknown>;

  for (const key of priorityKeys) {
    const val = record[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
    if (val && typeof val === 'object') {
      const nestedUrl =
        (val as Record<string, unknown>).url ||
        (val as Record<string, unknown>).playUrl ||
        (val as Record<string, unknown>).play ||
        (val as Record<string, unknown>).src;
      if (typeof nestedUrl === 'string' && nestedUrl.trim()) {
        return nestedUrl.trim();
      }
    }
  }

  for (const [k, val] of Object.entries(record)) {
    if (IGNORED_KEYS.has(k.toLowerCase())) continue;
    if (val && typeof val === 'object') {
      const found = extractPriorityValue(val, priorityKeys, depth + 1);
      if (found) return found;
    }
  }

  return null;
}

async function tryTheresavTikTok(tiktokUrl: string, apiKey: string): Promise<TikTokAudioResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);

  try {
    const endpoint = `https://api.theresav.eu/api/download/tiktok?url=${encodeURIComponent(tiktokUrl)}`;
    const resp = await fetch(endpoint, {
      method: 'GET',
      headers: {
        'x-apikey': apiKey,
        accept: '*/*',
      },
      signal: controller.signal,
    });

    if (!resp.ok) {
      throw new Error(`Theresav TikTok API returned HTTP ${resp.status}`);
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();

    if (
      contentType.includes('audio/') ||
      contentType.includes('application/octet-stream')
    ) {
      const arrayBuf = await resp.arrayBuffer();
      const buf = Buffer.from(arrayBuf);
      if (buf.length < 1024) {
        throw new Error('Theresav returned empty binary audio stream');
      }
      store.addLog('INFO', 'TIKTOK_DOWNLOADER', 'Received direct binary audio stream from Theresav');
      return {
        title: 'TikTok Audio',
        binaryBuffer: buf,
        contentType,
        provider: 'Theresav TikTok API',
      };
    }

    const text = await resp.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('Theresav returned non-JSON non-audio response');
    }

    const audioUrl = extractPriorityValue(json, AUDIO_KEYS);
    if (!audioUrl || !/^https?:\/\//i.test(audioUrl)) {
      throw new Error('No audio/music URL found in Theresav response');
    }

    const title = extractPriorityValue(json, TITLE_KEYS) || 'TikTok Audio';
    store.addLog('INFO', 'TIKTOK_DOWNLOADER', `Resolved TikTok audio "${title.slice(0, 60)}" via Theresav`);

    return {
      title: title.slice(0, 120),
      audioUrl: validateExternalDownloadUrl(audioUrl),
      provider: 'Theresav TikTok API',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function tryPublicTikWm(tiktokUrl: string): Promise<TikTokAudioResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);

  try {
    const endpoint = `https://www.tikwm.com/api/?url=${encodeURIComponent(tiktokUrl)}`;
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
        music?: string;
        music_info?: { title?: string; play?: string };
      };
    };
    const audioUrl = json.data?.music || json.data?.music_info?.play;
    if (!audioUrl || !/^https?:\/\//i.test(audioUrl)) {
      throw new Error(json.msg || 'No music URL found in TikWM response');
    }
    const title = (json.data?.title || json.data?.music_info?.title || 'TikTok Audio').trim();
    store.addLog('INFO', 'TIKTOK_DOWNLOADER', `Resolved TikTok audio "${title.slice(0, 60)}" via fallback`);
    return {
      title: title.slice(0, 120),
      audioUrl: validateExternalDownloadUrl(audioUrl),
      provider: 'TikWM Fallback',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveTikTokAudio(tiktokUrl: string): Promise<TikTokAudioResult> {
  const apiKey = store.getTheresavApiKey();
  if (apiKey) {
    try {
      return await tryTheresavTikTok(tiktokUrl, apiKey);
    } catch (err) {
      store.addLog(
        'WARN',
        'TIKTOK_DOWNLOADER',
        `Theresav failed (${err instanceof Error ? err.message : 'error'}), trying keyless fallback`,
      );
    }
  }
  return await tryPublicTikWm(tiktokUrl);
}
