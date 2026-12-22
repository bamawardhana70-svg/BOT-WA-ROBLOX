import crypto from 'node:crypto';
import sharp from 'sharp';
import { store } from '../database/store.js';
import { createWhatsappSticker, injectWhatsappStickerExif } from '../media/sticker.js';

const THERESAV_BASES = ['https://api.theresav.com', 'https://api.theresav.eu'];
const HTTP_UA = 'Mozilla/5.0 (compatible; BAXDEV-Bot/1.0)';
const SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 150;
const MAX_STICKER_RAW_BYTES = 8 * 1024 * 1024;
const MAX_WHATSAPP_ANIM_BYTES = 900 * 1024;
export const STICKERLY_DEFAULT_SEND_LIMIT = 30;
export const STICKERLY_MAX_SEND_LIMIT = 60;

export interface StickerlyPackSummary {
  name: string;
  author: string;
  stickerCount: number;
  viewCount: number;
  exportCount: number;
  isPaid: boolean;
  isAnimated: boolean;
  thumbnailUrl: string;
  url: string;
}

export interface StickerlyPackItem {
  fileName: string;
  imageUrl: string;
  isAnimated: boolean;
}

export interface StickerlyPackDetail {
  name: string;
  authorName: string;
  authorUsername: string;
  authorUrl: string | null;
  url: string;
  stickers: StickerlyPackItem[];
}

interface StickerlySession {
  query: string;
  createdAt: number;
  packs: StickerlyPackSummary[];
}

const stickerlySessions = new Map<string, StickerlySession>();

function getApiKey(): string {
  return store.getTheresavApiKey().trim();
}

function escapeXml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function truncateText(raw: string, maxLen: number): string {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1).trimEnd()}…`;
}

export function isStickerlyUrl(raw: string): boolean {
  return /^https?:\/\/(?:www\.)?sticker\.ly\/s\/[A-Za-z0-9_-]+/i.test(raw.trim());
}

export function rememberStickerlySession(
  userKey: string,
  query: string,
  packs: StickerlyPackSummary[],
): void {
  if (!userKey || packs.length === 0) return;
  if (stickerlySessions.size >= MAX_SESSIONS) {
    const oldest = stickerlySessions.keys().next().value;
    if (oldest) stickerlySessions.delete(oldest);
  }
  stickerlySessions.set(userKey, {
    query,
    createdAt: Date.now(),
    packs: packs.slice(0, 12),
  });
}

export function getStickerlySession(userKey: string): StickerlySession | null {
  const s = stickerlySessions.get(userKey);
  if (!s) return null;
  if (Date.now() - s.createdAt > SESSION_TTL_MS) {
    stickerlySessions.delete(userKey);
    return null;
  }
  return s;
}

async function fetchTheresavJson<T>(pathAndQuery: string, timeoutMs = 12_000): Promise<T> {
  const apiKey = getApiKey();
  let lastErr: Error | null = null;
  for (const base of THERESAV_BASES) {
    try {
      const res = await fetch(`${base}${pathAndQuery}`, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'User-Agent': HTTP_UA,
          Accept: 'application/json',
          'x-api-key': apiKey,
          'x-apikey': apiKey,
        },
      });
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status} dari ${base}`);
        continue;
      }
      return (await res.json()) as T;
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastErr || new Error('Gagal menghubungi API Sticker.ly.');
}

export async function searchStickerlyPacks(
  query: string,
  limit = 6,
): Promise<{ packs: StickerlyPackSummary[]; total: number }> {
  const cleanQ = query.trim();
  if (!cleanQ) throw new Error('Nama stiker tidak boleh kosong.');

  const json = await fetchTheresavJson<{
    status?: boolean;
    total?: number;
    data?: Array<{
      name?: string;
      author?: string;
      stickerCount?: number;
      viewCount?: number;
      exportCount?: number;
      isPaid?: boolean;
      isAnimated?: boolean;
      thumbnailUrl?: string;
      url?: string;
    }>;
  }>(`/api/search/stickerly?q=${encodeURIComponent(cleanQ)}`);

  const rawList = Array.isArray(json?.data) ? json.data : [];
  const packs: StickerlyPackSummary[] = rawList
    .filter((p) => p && p.url && p.name && !p.isPaid)
    .slice(0, Math.max(1, Math.min(12, limit)))
    .map((p) => ({
      name: truncateText(String(p.name || 'Sticker Pack'), 48),
      author: truncateText(String(p.author || 'unknown'), 28),
      stickerCount: Number(p.stickerCount || 0),
      viewCount: Number(p.viewCount || 0),
      exportCount: Number(p.exportCount || 0),
      isPaid: Boolean(p.isPaid),
      isAnimated: Boolean(p.isAnimated),
      thumbnailUrl: String(p.thumbnailUrl || '').trim(),
      url: String(p.url || '').trim(),
    }));

  return {
    packs,
    total: Number(json?.total || rawList.length),
  };
}

export async function downloadStickerlyPack(packUrl: string): Promise<StickerlyPackDetail> {
  const cleanUrl = packUrl.trim();
  if (!isStickerlyUrl(cleanUrl)) {
    throw new Error('Link pack Sticker.ly tidak valid.');
  }

  const json = await fetchTheresavJson<{
    status?: boolean;
    data?: {
      name?: string;
      author?: {
        name?: string;
        username?: string;
        url?: string;
      };
      stickers?: Array<{
        fileName?: string;
        imageUrl?: string;
        isAnimated?: boolean;
      }>;
    };
  }>(`/api/download/stickerly?url=${encodeURIComponent(cleanUrl)}`, 15_000);

  const d = json?.data;
  if (!d || !Array.isArray(d.stickers) || d.stickers.length === 0) {
    throw new Error('Pack stiker tidak ditemukan atau kosong.');
  }

  const stickers: StickerlyPackItem[] = d.stickers
    .filter((s) => s && s.imageUrl && /^https?:\/\//i.test(s.imageUrl))
    .map((s) => ({
      fileName: String(s.fileName || 'sticker.webp'),
      imageUrl: String(s.imageUrl || ''),
      isAnimated: Boolean(s.isAnimated || /\.webp(\?|$)/i.test(String(s.imageUrl || '')) && d.stickers?.some((x) => x.isAnimated)),
    }));

  if (stickers.length === 0) {
    throw new Error('Tidak ada file stiker yang dapat diunduh dari pack ini.');
  }

  return {
    name: truncateText(String(d.name || 'Sticker Pack'), 48),
    authorName: truncateText(String(d.author?.name || d.author?.username || 'Sticker.ly'), 32),
    authorUsername: truncateText(String(d.author?.username || 'stickerly'), 32),
    authorUrl: d.author?.url && /^https?:\/\//i.test(d.author.url) ? d.author.url : null,
    url: cleanUrl,
    stickers,
  };
}

async function fetchImageBytes(url: string, timeoutMs = 8_000): Promise<Buffer | null> {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'User-Agent': HTTP_UA },
    });
    if (!res.ok) return null;
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_STICKER_RAW_BYTES) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 128 || buf.length > MAX_STICKER_RAW_BYTES) return null;
    return buf;
  } catch {
    return null;
  }
}

/**
 * Render a clean dark-slate contact-sheet preview image (up to 6 packs, 3x2 grid)
 * so the user can visually pick which Sticker.ly pack they want to download.
 */
export async function renderStickerlyPreviewGrid(
  query: string,
  packs: StickerlyPackSummary[],
): Promise<Buffer> {
  const shown = packs.slice(0, 6);
  const cols = Math.min(3, Math.max(1, shown.length));
  const rows = Math.ceil(shown.length / cols);
  const pad = 28;
  const gap = 20;
  const cardW = 290;
  const cardH = 328;
  const headerH = 82;
  const footerH = 44;
  const canvasW = pad * 2 + cols * cardW + (cols - 1) * gap;
  const canvasH = headerH + rows * cardH + (rows - 1) * gap + footerH;

  // Fetch and rasterize each thumbnail (frame 0 only for animated WebP)
  const thumbPngs = await Promise.all(
    shown.map(async (pack) => {
      const raw = await fetchImageBytes(pack.thumbnailUrl, 7_500);
      if (!raw) return null;
      try {
        return await sharp(raw, { animated: false, page: 0 })
          .resize(230, 230, {
            fit: 'contain',
            background: { r: 30, g: 38, b: 54, alpha: 1 },
          })
          .png()
          .toBuffer();
      } catch {
        return null;
      }
    }),
  );

  const svgParts: string[] = [
    `<svg width="${canvasW}" height="${canvasH}" viewBox="0 0 ${canvasW} ${canvasH}" xmlns="http://www.w3.org/2000/svg">`,
    `<defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#0b101b"/>
        <stop offset="100%" stop-color="#131c2e"/>
      </linearGradient>
    </defs>`,
    `<rect width="${canvasW}" height="${canvasH}" fill="url(#bg)"/>`,
    // Header
    `<text x="${pad}" y="40" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="700" fill="#f8fafc">Sticker.ly Preview — ${escapeXml(truncateText(query, 28))}</text>`,
    `<text x="${pad}" y="64" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" fill="#94a3b8">Pilih nomor pack yang diinginkan: ketik .stiker &lt;nomor&gt; atau tekan tombol di bawah</text>`,
  ];

  const overlays: Array<{ input: Buffer; left: number; top: number }> = [];
  const badgeSvgParts: string[] = [
    `<svg width="${canvasW}" height="${canvasH}" viewBox="0 0 ${canvasW} ${canvasH}" xmlns="http://www.w3.org/2000/svg">`,
  ];

  shown.forEach((pack, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (cardW + gap);
    const y = headerH + row * (cardH + gap);

    // Card background
    svgParts.push(
      `<rect x="${x}" y="${y}" width="${cardW}" height="${cardH}" rx="18" fill="#182234" stroke="#2a3954" stroke-width="1.5"/>`,
    );
    // Thumbnail inner box
    svgParts.push(
      `<rect x="${x + 16}" y="${y + 16}" width="${cardW - 32}" height="232" rx="12" fill="#1e2636"/>`,
    );

    const thumb = thumbPngs[i];
    if (thumb) {
      overlays.push({
        input: thumb,
        left: Math.round(x + (cardW - 230) / 2),
        top: Math.round(y + 17),
      });
    } else {
      svgParts.push(
        `<text x="${x + cardW / 2}" y="${y + 140}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" fill="#64748b">No Preview</text>`,
      );
    }

    // Number & animated badges rendered above thumbnails
    badgeSvgParts.push(
      `<rect x="${x + 24}" y="${y + 24}" width="36" height="36" rx="10" fill="#10b981"/>`,
      `<text x="${x + 42}" y="${y + 49}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="700" fill="#ffffff">${i + 1}</text>`,
    );
    if (pack.isAnimated) {
      badgeSvgParts.push(
        `<rect x="${x + cardW - 76}" y="${y + 24}" width="52" height="24" rx="8" fill="#f59e0b"/>`,
        `<text x="${x + cardW - 50}" y="${y + 41}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="11" font-weight="700" fill="#0b101b">ANIM</text>`,
      );
    }

    // Title & meta text
    const title = escapeXml(truncateText(pack.name, 22));
    const meta = escapeXml(`@${truncateText(pack.author, 14)} · ${pack.stickerCount} stiker`);
    svgParts.push(
      `<text x="${x + 18}" y="${y + 278}" font-family="DejaVu Sans, Arial, sans-serif" font-size="16" font-weight="700" fill="#f1f5f9">${title}</text>`,
      `<text x="${x + 18}" y="${y + 302}" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" fill="#94a3b8">${meta}</text>`,
    );
  });

  // Footer
  svgParts.push(
    `<text x="${canvasW / 2}" y="${canvasH - 16}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" fill="#64748b">BAXDEV Sticker.ly Search · Preview ${shown.length} Pack</text>`,
    `</svg>`,
  );
  badgeSvgParts.push('</svg>');

  return sharp(Buffer.from(svgParts.join('\n'), 'utf8'))
    .composite([
      ...overlays,
      { input: Buffer.from(badgeSvgParts.join('\n'), 'utf8'), left: 0, top: 0 },
    ])
    .png({ compressionLevel: 8 })
    .toBuffer();
}

export function formatStickerlyPreviewCaption(
  query: string,
  packs: StickerlyPackSummary[],
  totalFound: number,
): string {
  const lines = [
    `┌─❖ *STICKER.LY — ${query.toUpperCase()}*`,
    `│ Ditemukan ${totalFound} pack (menampilkan ${packs.length})`,
    '├─────────────────────',
  ];
  packs.forEach((p, i) => {
    const tag = p.isAnimated ? ' [ANIM]' : '';
    lines.push(`│ *${i + 1}. ${p.name}*${tag}`);
    lines.push(`│    @${p.author} · ${p.stickerCount} stiker`);
  });
  lines.push('├─────────────────────');
  lines.push('│ Pilih pack: `.stiker <nomor>` (misal `.stiker 1`)');
  lines.push('│ Semua stiker: `.stiker <nomor> all` (maks 60)');
  lines.push('│ Download link: `.stiker https://sticker.ly/s/...`');
  lines.push('└─────────────────────');
  return lines.join('\n');
}

export async function fetchAndPrepareStickerBuffer(
  item: StickerlyPackItem,
  packName: string,
  author: string,
): Promise<{ webpBuffer: Buffer; isAnimated: boolean } | null> {
  const raw = await fetchImageBytes(item.imageUrl, 10_000);
  if (!raw) return null;

  const isWebp =
    raw.length >= 16 &&
    raw.toString('ascii', 0, 4) === 'RIFF' &&
    raw.toString('ascii', 8, 12) === 'WEBP';

  if (isWebp && item.isAnimated) {
    try {
      const meta = await sharp(raw, { animated: true }).metadata();
      const pages = meta.pages || 1;
      const w = meta.width || 512;
      const h = meta.pageHeight || meta.height || 512;
      if (pages > 1 && w <= 512 && h <= 512 && raw.length <= MAX_WHATSAPP_ANIM_BYTES) {
        const tagged = injectWhatsappStickerExif(raw, packName, author);
        return { webpBuffer: tagged, isAnimated: true };
      }
      if (pages > 1) {
        const resized = await sharp(raw, { animated: true })
          .resize(512, 512, {
            fit: 'contain',
            background: { r: 0, g: 0, b: 0, alpha: 0 },
          })
          .webp({ quality: raw.length > MAX_WHATSAPP_ANIM_BYTES ? 55 : 70, effort: 2 })
          .toBuffer();
        const tagged = injectWhatsappStickerExif(resized, packName, author);
        return { webpBuffer: tagged, isAnimated: tagged.length <= MAX_WHATSAPP_ANIM_BYTES };
      }
    } catch {
      // fall through to static conversion below
    }
  }

  try {
    const staticWebp = await createWhatsappSticker(raw, packName || 'Sticker.ly');
    const tagged = injectWhatsappStickerExif(staticWebp, packName || 'Sticker.ly', author || 'baxdev bot');
    return { webpBuffer: tagged, isAnimated: false };
  } catch {
    return null;
  }
}

export interface StickerlyPackBundle {
  packId: string;
  name: string;
  publisher: string;
  description: string;
  coverPng: Buffer;
  stickers: Array<{ data: Buffer; emojis: string[]; isAnimated: boolean }>;
  totalInPack: number;
  url: string;
  authorUsername: string;
}

const DEFAULT_PACK_EMOJIS = ['😄', '✨', '🔥', '😂', '❤️', '👍'];

function sanitizePackId(raw: string): string {
  const code = raw.match(/\/s\/([A-Za-z0-9_-]+)/i)?.[1] || '';
  const cleaned = `baxdev-${code || crypto.randomUUID().slice(0, 8)}`.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64);
  return cleaned || `baxdev-${Date.now()}`;
}

async function renderTrayIconPng(sourceBuf: Buffer): Promise<Buffer> {
  return sharp(sourceBuf, { animated: false, page: 0 })
    .resize(252, 252, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png({ compressionLevel: 8 })
    .toBuffer();
}

export async function buildStickerlyPackBundle(
  pack: StickerlyPackDetail,
  maxCount = STICKERLY_DEFAULT_SEND_LIMIT,
): Promise<StickerlyPackBundle> {
  const limit = Math.max(1, Math.min(STICKERLY_MAX_SEND_LIMIT, maxCount));
  const targets = pack.stickers.slice(0, limit);
  const seenHashes = new Set<string>();
  const collected: Array<{ data: Buffer; emojis: string[]; isAnimated: boolean }> = [];

  const concurrency = 4;
  for (let i = 0; i < targets.length; i += concurrency) {
    const batch = targets.slice(i, i + concurrency);
    const results = await Promise.all(
      batch.map((item) => fetchAndPrepareStickerBuffer(item, pack.name, pack.authorName)),
    );
    for (const res of results) {
      if (!res || res.webpBuffer.length === 0) continue;
      // WhatsApp stickerPack hard-caps each ZIP entry at 1 MB (keep safe margin at 950 KB)
      if (res.webpBuffer.length > 950 * 1024) continue;
      const hash = crypto.createHash('sha256').update(res.webpBuffer).digest('hex');
      if (seenHashes.has(hash)) continue;
      seenHashes.add(hash);
      collected.push({
        data: res.webpBuffer,
        emojis: [DEFAULT_PACK_EMOJIS[collected.length % DEFAULT_PACK_EMOJIS.length]],
        isAnimated: res.isAnimated,
      });
    }
  }

  if (collected.length === 0) {
    throw new Error(`Tidak ada stiker valid yang berhasil diunduh dari pack "${pack.name}".`);
  }

  const coverPng = await renderTrayIconPng(collected[0].data).catch(async () => {
    // Minimal transparent 252x252 PNG fallback
    return sharp({
      create: { width: 252, height: 252, channels: 4, background: { r: 16, g: 185, b: 129, alpha: 1 } },
    })
      .png()
      .toBuffer();
  });

  return {
    packId: sanitizePackId(pack.url),
    name: pack.name,
    publisher: `@${pack.authorUsername} · BAXDEV`,
    description: `Sticker pack "${pack.name}" dari Sticker.ly (${pack.url})`,
    coverPng,
    stickers: collected,
    totalInPack: pack.stickers.length,
    url: pack.url,
    authorUsername: pack.authorUsername,
  };
}
