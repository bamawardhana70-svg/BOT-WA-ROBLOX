import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import sharp from 'sharp';

const HTTP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export const MAX_PUBLIC_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB

export interface UploadedMediaLinkResult {
  url: string;
  directUrl: string;
  host: 'qu.ax' | 'pomf.lain.la' | 'tmpfiles.org';
  filename: string;
  mime: string;
  ext: string;
  sizeBytes: number;
  sizeLabel: string;
  kindLabel: string;
  expiryNote: string;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function detectMediaMimeAndExt(
  buf: Buffer,
  hintKind?: string,
): { mime: string; ext: string; kindLabel: string } {
  if (buf.length >= 12) {
    // PNG
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return { mime: 'image/png', ext: 'png', kindLabel: 'Gambar (PNG)' };
    }
    // JPEG
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return { mime: 'image/jpeg', ext: 'jpg', kindLabel: 'Gambar (JPEG)' };
    }
    // GIF
    if (buf.subarray(0, 6).toString('ascii').startsWith('GIF8')) {
      return { mime: 'image/gif', ext: 'gif', kindLabel: 'Animasi (GIF)' };
    }
    // WEBP
    if (
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return { mime: 'image/webp', ext: 'webp', kindLabel: 'Gambar/Stiker (WEBP)' };
    }
    // MP4 / MOV (ftyp box)
    if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
      const brand = buf.subarray(8, 12).toString('ascii');
      if (brand.startsWith('qt')) {
        return { mime: 'video/quicktime', ext: 'mov', kindLabel: 'Video (MOV)' };
      }
      if (brand.startsWith('M4A')) {
        return { mime: 'audio/mp4', ext: 'm4a', kindLabel: 'Audio (M4A)' };
      }
      return { mime: 'video/mp4', ext: 'mp4', kindLabel: 'Video (MP4)' };
    }
    // WEBM / MKV
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
      return { mime: 'video/webm', ext: 'webm', kindLabel: 'Video (WEBM)' };
    }
    // MP3 (ID3 or MPEG frame sync)
    if (
      buf.subarray(0, 3).toString('ascii') === 'ID3' ||
      (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
    ) {
      return { mime: 'audio/mpeg', ext: 'mp3', kindLabel: 'Audio (MP3)' };
    }
    // OGG
    if (buf.subarray(0, 4).toString('ascii') === 'OggS') {
      return { mime: 'audio/ogg', ext: 'ogg', kindLabel: 'Audio/VN (OGG)' };
    }
    // WAV
    if (
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WAVE'
    ) {
      return { mime: 'audio/wav', ext: 'wav', kindLabel: 'Audio (WAV)' };
    }
    // PDF
    if (buf.subarray(0, 4).toString('ascii') === '%PDF') {
      return { mime: 'application/pdf', ext: 'pdf', kindLabel: 'Dokumen (PDF)' };
    }
    // ZIP
    if (buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05)) {
      return { mime: 'application/zip', ext: 'zip', kindLabel: 'Arsip (ZIP)' };
    }
  }

  const hk = (hintKind || '').toLowerCase();
  if (hk.includes('video')) return { mime: 'video/mp4', ext: 'mp4', kindLabel: 'Video (MP4)' };
  if (hk.includes('audio')) return { mime: 'audio/mpeg', ext: 'mp3', kindLabel: 'Audio (MP3)' };
  if (hk.includes('sticker')) return { mime: 'image/webp', ext: 'webp', kindLabel: 'Stiker (WEBP)' };
  if (hk.includes('image')) return { mime: 'image/jpeg', ext: 'jpg', kindLabel: 'Gambar (JPG)' };
  return { mime: 'application/octet-stream', ext: 'bin', kindLabel: 'File Media' };
}

export async function uploadMediaToPublicLink(
  buffer: Buffer,
  opts?: { hintKind?: string; filename?: string },
): Promise<UploadedMediaLinkResult> {
  if (!buffer || buffer.length === 0) {
    throw new Error('File media kosong.');
  }
  if (buffer.length > MAX_PUBLIC_UPLOAD_BYTES) {
    throw new Error(
      `Ukuran file terlalu besar (${formatBytes(buffer.length)}). Maksimal ${formatBytes(MAX_PUBLIC_UPLOAD_BYTES)}.`,
    );
  }

  const detected = detectMediaMimeAndExt(buffer, opts?.hintKind);
  const safeBase = (opts?.filename || `baxdev-${crypto.randomBytes(3).toString('hex')}`)
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 28) || 'baxdev';
  const filename = `${safeBase}.${detected.ext}`;
  const sizeLabel = formatBytes(buffer.length);
  const errors: string[] = [];

  // Provider 1: qu.ax (fast, direct URL, supports image/video/audio)
  try {
    const fd = new FormData();
    fd.append('files[]', new Blob([new Uint8Array(buffer)], { type: detected.mime }), filename);
    const res = await fetch('https://qu.ax/upload.php', {
      method: 'POST',
      body: fd,
      signal: AbortSignal.timeout(25_000),
      headers: { 'User-Agent': HTTP_UA },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as {
      success?: boolean;
      files?: Array<{ url?: string }>;
    };
    const url = data?.files?.[0]?.url?.trim();
    if (data?.success && url && /^https?:\/\//i.test(url)) {
      return {
        url,
        directUrl: url,
        host: 'qu.ax',
        filename,
        mime: detected.mime,
        ext: detected.ext,
        sizeBytes: buffer.length,
        sizeLabel,
        kindLabel: detected.kindLabel,
        expiryNote: 'Aktif jangka panjang (hingga beberapa bulan tanpa trafik)',
      };
    }
    throw new Error('Respons URL kosong');
  } catch (err) {
    errors.push(`qu.ax: ${err instanceof Error ? err.message : 'gagal'}`);
  }

  // Provider 2: pomf.lain.la (direct permanent URL with file extension)
  try {
    const fd = new FormData();
    fd.append('files[]', new Blob([new Uint8Array(buffer)], { type: detected.mime }), filename);
    const res = await fetch('https://pomf.lain.la/upload.php', {
      method: 'POST',
      body: fd,
      signal: AbortSignal.timeout(25_000),
      headers: { 'User-Agent': HTTP_UA },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as {
      success?: boolean;
      files?: Array<{ url?: string }>;
    };
    const url = data?.files?.[0]?.url?.trim();
    if (data?.success && url && /^https?:\/\//i.test(url)) {
      return {
        url,
        directUrl: url,
        host: 'pomf.lain.la',
        filename,
        mime: detected.mime,
        ext: detected.ext,
        sizeBytes: buffer.length,
        sizeLabel,
        kindLabel: detected.kindLabel,
        expiryNote: 'Direct link dengan ekstensi file asli',
      };
    }
    throw new Error('Respons URL kosong');
  } catch (err) {
    errors.push(`pomf.lain.la: ${err instanceof Error ? err.message : 'gagal'}`);
  }

  // Provider 3: tmpfiles.org (temporary 60-min hosting with direct /dl/ link)
  try {
    const fd = new FormData();
    fd.append('file', new Blob([new Uint8Array(buffer)], { type: detected.mime }), filename);
    const res = await fetch('https://tmpfiles.org/api/v1/upload', {
      method: 'POST',
      body: fd,
      signal: AbortSignal.timeout(25_000),
      headers: { 'User-Agent': HTTP_UA },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as {
      status?: string;
      data?: { url?: string };
    };
    const rawUrl = data?.data?.url?.trim();
    if (rawUrl && /^https?:\/\//i.test(rawUrl)) {
      const directUrl = rawUrl.replace(/^https?:\/\/tmpfiles\.org\//i, 'https://tmpfiles.org/dl/');
      return {
        url: rawUrl,
        directUrl,
        host: 'tmpfiles.org',
        filename,
        mime: detected.mime,
        ext: detected.ext,
        sizeBytes: buffer.length,
        sizeLabel,
        kindLabel: detected.kindLabel,
        expiryNote: 'Link sementara (aktif ~60 menit)',
      };
    }
    throw new Error('Respons URL kosong');
  } catch (err) {
    errors.push(`tmpfiles.org: ${err instanceof Error ? err.message : 'gagal'}`);
  }

  throw new Error(`Semua server upload sedang sibuk (${errors.join(' | ')}). Coba beberapa detik lagi.`);
}

export type BlurBgAspect = '9:16' | '1:1' | '4:5' | '16:9';

const BLUR_ASPECT_DIMS: Record<BlurBgAspect, { w: number; h: number }> = {
  '9:16': { w: 1080, h: 1920 },
  '1:1': { w: 1080, h: 1080 },
  '4:5': { w: 1080, h: 1350 },
  '16:9': { w: 1920, h: 1080 },
};

export function parseBlurAspect(raw?: string): BlurBgAspect {
  const s = (raw || '').trim().toLowerCase();
  if (/^(1:1|square|kotak|feed|ig)$/.test(s)) return '1:1';
  if (/^(4:5|portrait|potret)$/.test(s)) return '4:5';
  if (/^(16:9|land|landscape|wide|yt|youtube)$/.test(s)) return '16:9';
  return '9:16';
}

export async function renderBlurBackgroundImage(
  inputBuf: Buffer,
  aspect: BlurBgAspect = '9:16',
): Promise<{ buffer: Buffer; width: number; height: number; aspect: BlurBgAspect }> {
  const { w, h } = BLUR_ASPECT_DIMS[aspect];
  const base = sharp(inputBuf).rotate();

  // Soft zoomed & darkened ambient background
  const bg = await base
    .clone()
    .resize(w, h, { fit: 'cover', position: 'centre' })
    .blur(42)
    .modulate({ brightness: 0.72, saturation: 1.15 })
    .toBuffer();

  // Centered crisp foreground with balanced margin
  const maxFgW = Math.round(w * 0.9);
  const maxFgH = Math.round(h * 0.86);
  const fgRaw = await base
    .clone()
    .resize(maxFgW, maxFgH, { fit: 'inside', withoutEnlargement: false })
    .toBuffer({ resolveWithObject: true });

  const fgW = fgRaw.info.width;
  const fgH = fgRaw.info.height;
  const radius = Math.max(18, Math.round(Math.min(fgW, fgH) * 0.032));
  const maskSvg = Buffer.from(
    `<svg width="${fgW}" height="${fgH}" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="${fgW}" height="${fgH}" rx="${radius}" ry="${radius}" fill="#fff"/></svg>`,
  );

  const fgRounded = await sharp(fgRaw.data)
    .ensureAlpha()
    .composite([{ input: maskSvg, blend: 'dest-in' }])
    .png()
    .toBuffer();

  // Soft drop shadow plate
  const pad = 44;
  const shadowSvg = Buffer.from(
    `<svg width="${fgW + pad * 2}" height="${fgH + pad * 2}" xmlns="http://www.w3.org/2000/svg"><rect x="${pad}" y="${pad + 12}" width="${fgW}" height="${fgH}" rx="${radius}" ry="${radius}" fill="rgba(0,0,0,0.48)"/></svg>`,
  );
  const shadowBuf = await sharp(shadowSvg).blur(20).png().toBuffer();

  // Subtle corner watermark
  const wmFont = Math.max(18, Math.round(Math.min(w, h) * 0.02));
  const wmSvg = Buffer.from(
    `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">` +
      `<text x="${w - 36}" y="${h - 32}" text-anchor="end" font-family="sans-serif" font-weight="700" font-size="${wmFont}" letter-spacing="3" fill="rgba(255,255,255,0.42)">BAXDEV</text>` +
      `</svg>`,
  );

  const fgLeft = Math.round((w - fgW) / 2);
  const fgTop = Math.round((h - fgH) / 2);

  const out = await sharp(bg)
    .composite([
      { input: shadowBuf, left: Math.max(0, fgLeft - pad), top: Math.max(0, fgTop - pad) },
      { input: fgRounded, left: fgLeft, top: fgTop },
      { input: wmSvg, left: 0, top: 0 },
    ])
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer();

  return { buffer: out, width: w, height: h, aspect };
}

export async function convertVideoToLoopGifMp4(
  inputBuf: Buffer,
  maxDurationSec = 12,
): Promise<Buffer> {
  if (!ffmpegPath) throw new Error('Binary ffmpeg tidak tersedia di server.');
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'baxdev-gif-'));
  const inPath = path.join(tmpDir, 'in.mp4');
  const outPath = path.join(tmpDir, 'out.mp4');

  try {
    await fs.promises.writeFile(inPath, inputBuf);
    const args = [
      '-y',
      '-i', inPath,
      '-t', String(Math.max(1, Math.min(20, maxDurationSec))),
      '-an',
      '-vf', 'fps=15,scale=trunc(min(iw\\,480)/2)*2:-2:flags=lanczos',
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '26',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      outPath,
    ];

    await new Promise<void>((resolve, reject) => {
      const proc = spawn(ffmpegPath as string, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      proc.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg gagal (exit ${code}): ${stderr.slice(-240)}`));
      });
    });

    return await fs.promises.readFile(outPath);
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
