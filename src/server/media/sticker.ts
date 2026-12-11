import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { extractMp3FromBuffer, resolveFfmpegPath, resolveFfprobePath } from '../audio/ffmpeg.js';

const execFileAsync = promisify(execFile);
const WORK_DIR = '/tmp/baxdev-media';
const MAX_ANIMATED_STICKER_BYTES = 900 * 1024;

function ensureWorkDir(): void {
  if (!fs.existsSync(WORK_DIR)) {
    fs.mkdirSync(WORK_DIR, { recursive: true });
  }
}

function safeUnlink(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore cleanup failure
  }
}

function buildWhatsappExifPayload(packName: string, publisher: string): Buffer {
  const metadata = {
    'sticker-pack-id': 'com.baxdev.bot.sticker',
    'sticker-pack-name': packName,
    'sticker-pack-publisher': publisher,
    emojis: ['🎵'],
  };
  const jsonBuf = Buffer.from(JSON.stringify(metadata), 'utf8');

  const exifHeader = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, // Little-endian TIFF header
    0x08, 0x00, 0x00, 0x00, // Offset to first IFD
    0x01, 0x00, // Directory entry count = 1
    0x41, 0x57, // Tag 0x5741
    0x07, 0x00, // Field type UNDEFINED
    0x00, 0x00, 0x00, 0x00, // Placeholder for byte count
    0x16, 0x00, 0x00, 0x00, // Offset to tag value = 22
  ]);
  exifHeader.writeUInt32LE(jsonBuf.length, 14);
  return Buffer.concat([exifHeader, jsonBuf]);
}

function readVp8Dimensions(chunkType: string, payload: Buffer): { width: number; height: number; hasAlpha: boolean } {
  if (chunkType === 'VP8 ' && payload.length >= 10) {
    const startCodeOk = payload[3] === 0x9d && payload[4] === 0x01 && payload[5] === 0x2a;
    if (startCodeOk) {
      const w = payload.readUInt16LE(6) & 0x3fff;
      const h = payload.readUInt16LE(8) & 0x3fff;
      return { width: w || 512, height: h || 512, hasAlpha: false };
    }
  }
  if (chunkType === 'VP8L' && payload.length >= 5 && payload[0] === 0x2f) {
    const bits = payload.readUInt32LE(1);
    const w = (bits & 0x3fff) + 1;
    const h = ((bits >> 14) & 0x3fff) + 1;
    const hasAlpha = Boolean((bits >> 28) & 0x01);
    return { width: w || 512, height: h || 512, hasAlpha };
  }
  return { width: 512, height: 512, hasAlpha: true };
}

export function injectWhatsappStickerExif(
  webpBuffer: Buffer,
  packName = 'baxdev bot',
  publisher = 'baxdev bot',
): Buffer {
  if (
    webpBuffer.length < 16 ||
    webpBuffer.toString('ascii', 0, 4) !== 'RIFF' ||
    webpBuffer.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    throw new Error('Invalid WebP container');
  }

  const chunks: Array<{ fourcc: string; payload: Buffer }> = [];
  let offset = 12;
  while (offset + 8 <= webpBuffer.length) {
    const fourcc = webpBuffer.toString('ascii', offset, offset + 4);
    const size = webpBuffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = Math.min(webpBuffer.length, dataStart + size);
    const payload = webpBuffer.subarray(dataStart, dataEnd);
    if (fourcc !== 'EXIF') {
      chunks.push({ fourcc, payload });
    }
    offset = dataStart + size + (size % 2);
  }

  const vp8xIdx = chunks.findIndex((c) => c.fourcc === 'VP8X');
  if (vp8xIdx >= 0 && chunks[vp8xIdx].payload.length >= 10) {
    const vp8x = Buffer.from(chunks[vp8xIdx].payload);
    vp8x[0] = vp8x[0] | 0x08; // Set EXIF metadata bit
    chunks[vp8xIdx] = { fourcc: 'VP8X', payload: vp8x };
  } else {
    const imgChunk = chunks.find((c) => c.fourcc === 'VP8 ' || c.fourcc === 'VP8L');
    const hasAlphChunk = chunks.some((c) => c.fourcc === 'ALPH');
    const dims = imgChunk
      ? readVp8Dimensions(imgChunk.fourcc, imgChunk.payload)
      : { width: 512, height: 512, hasAlpha: true };

    const vp8x = Buffer.alloc(10, 0);
    vp8x[0] = 0x08 | (dims.hasAlpha || hasAlphChunk ? 0x10 : 0x00); // EXIF (+ Alpha if present)
    const wMinus1 = Math.max(0, dims.width - 1);
    const hMinus1 = Math.max(0, dims.height - 1);
    vp8x[4] = wMinus1 & 0xff;
    vp8x[5] = (wMinus1 >> 8) & 0xff;
    vp8x[6] = (wMinus1 >> 16) & 0xff;
    vp8x[7] = hMinus1 & 0xff;
    vp8x[8] = (hMinus1 >> 8) & 0xff;
    vp8x[9] = (hMinus1 >> 16) & 0xff;

    chunks.unshift({ fourcc: 'VP8X', payload: vp8x });
  }

  chunks.push({
    fourcc: 'EXIF',
    payload: buildWhatsappExifPayload(packName, publisher),
  });

  const encodedChunks: Buffer[] = [];
  for (const chunk of chunks) {
    const header = Buffer.alloc(8);
    header.write(chunk.fourcc, 0, 4, 'ascii');
    header.writeUInt32LE(chunk.payload.length, 4);
    encodedChunks.push(header, chunk.payload);
    if (chunk.payload.length % 2 === 1) {
      encodedChunks.push(Buffer.from([0x00]));
    }
  }

  const body = Buffer.concat(encodedChunks);
  const riffHeader = Buffer.alloc(12);
  riffHeader.write('RIFF', 0, 4, 'ascii');
  riffHeader.writeUInt32LE(4 + body.length, 4);
  riffHeader.write('WEBP', 8, 4, 'ascii');

  return Buffer.concat([riffHeader, body]);
}

function runFfmpegToWebp(inputPath: string, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ffmpegBin = resolveFfmpegPath();
    const args = [
      '-y',
      '-i',
      inputPath,
      '-vf',
      'scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
      '-vcodec',
      'libwebp',
      '-lossless',
      '0',
      '-compression_level',
      '6',
      '-q:v',
      '82',
      '-loop',
      '0',
      '-an',
      '-vsync',
      '0',
      outputPath,
    ];

    const proc = spawn(ffmpegBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    proc.on('error', (err) => reject(new Error(`FFmpeg spawn error: ${err.message}`)));
    proc.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg WebP failed (code ${code}): ${stderr.slice(-300)}`));
      }
    });
  });
}

async function convertViaSharp(imageBuffer: Buffer): Promise<Buffer> {
  return await sharp(imageBuffer)
    .rotate()
    .ensureAlpha()
    .resize(512, 512, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .webp({ quality: 84 })
    .toBuffer();
}

export async function createWhatsappSticker(
  imageBuffer: Buffer,
  packAuthor = 'baxdev bot',
): Promise<Buffer> {
  if (!imageBuffer || imageBuffer.length === 0) {
    throw new Error('Gambar kosong, tidak dapat membuat stiker.');
  }

  try {
    const rawWebp = await convertViaSharp(imageBuffer);
    return injectWhatsappStickerExif(rawWebp, packAuthor, packAuthor);
  } catch {
    ensureWorkDir();
    const id = crypto.randomUUID();
    const inputPath = path.join(WORK_DIR, `${id}_in.img`);
    const outputPath = path.join(WORK_DIR, `${id}_out.webp`);

    try {
      fs.writeFileSync(inputPath, imageBuffer);
      await runFfmpegToWebp(inputPath, outputPath);
      const rawWebp = fs.readFileSync(outputPath);
      return injectWhatsappStickerExif(rawWebp, packAuthor, packAuthor);
    } finally {
      safeUnlink(inputPath);
      safeUnlink(outputPath);
    }
  }
}

export function isWebpAnimated(buf: Buffer): boolean {
  if (!Buffer.isBuffer(buf) || buf.length < 22) return false;
  if (buf.toString('ascii', 12, 16) === 'VP8X' && (buf[20] & 0x02) !== 0) {
    return true;
  }
  return buf.includes(Buffer.from('ANIM'));
}

export async function videoHasAudio(videoBuffer: Buffer): Promise<boolean> {
  if (!videoBuffer || videoBuffer.length === 0) return false;
  ensureWorkDir();
  const id = crypto.randomUUID();
  const probePath = path.join(WORK_DIR, `${id}_probe_aud.bin`);
  try {
    fs.writeFileSync(probePath, videoBuffer);
    const probe = await probeVideoStreams(probePath);
    return probe.hasAudio;
  } finally {
    safeUnlink(probePath);
  }
}

interface VideoStreamProbeResult {
  width: number;
  height: number;
  durationSec: number;
  hasAudio: boolean;
}

async function probeVideoStreams(inputPath: string): Promise<VideoStreamProbeResult> {
  try {
    const { stdout } = await execFileAsync(
      resolveFfprobePath(),
      ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', inputPath],
      { timeout: 15_000 },
    );
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
      format?: { duration?: string };
    };
    const streams = parsed.streams || [];
    const videoStream = streams.find((s) => s.codec_type === 'video');
    const audioStream = streams.find((s) => s.codec_type === 'audio');
    return {
      width: Number(videoStream?.width || 512),
      height: Number(videoStream?.height || 512),
      durationSec: Number(parsed.format?.duration || 0),
      hasAudio: Boolean(audioStream),
    };
  } catch {
    return { width: 512, height: 512, durationSec: 0, hasAudio: false };
  }
}

function runFfmpegVideoToAnimatedWebp(params: {
  inputPath: string;
  outputPath: string;
  fps: number;
  quality: number;
  maxDurationSec: number | null;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const ffmpegBin = resolveFfmpegPath();
    const args = ['-y', '-i', params.inputPath];
    if (params.maxDurationSec !== null && params.maxDurationSec > 0) {
      args.push('-t', String(params.maxDurationSec));
    }
    args.push(
      '-vf',
      `fps=${params.fps},crop=min(iw\\,ih):min(iw\\,ih):(iw-ow)/2:(ih-oh)/2,scale=512:512:flags=lanczos,setsar=1,format=rgba`,
      '-vcodec',
      'libwebp',
      '-lossless',
      '0',
      '-compression_level',
      '6',
      '-q:v',
      String(params.quality),
      '-loop',
      '0',
      '-preset',
      'default',
      '-an',
      '-vsync',
      '0',
      params.outputPath,
    );

    const proc = spawn(ffmpegBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    proc.on('error', (err) => reject(new Error(`FFmpeg spawn error: ${err.message}`)));
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(params.outputPath)) {
        resolve();
      } else {
        reject(new Error(`FFmpeg animated WebP failed (code ${code}): ${stderr.slice(-300)}`));
      }
    });
  });
}

export async function createAnimatedStickerFromVideo(
  videoBuffer: Buffer,
  packAuthor = 'baxdev bot',
  maxDurationSec: number | null = 30,
): Promise<Buffer> {
  if (!videoBuffer || videoBuffer.length === 0) {
    throw new Error('Video kosong, tidak dapat membuat stiker animasi.');
  }

  ensureWorkDir();
  const id = crypto.randomUUID();
  const inputPath = path.join(WORK_DIR, `${id}_in.mp4`);
  const outputPath = path.join(WORK_DIR, `${id}_anim.webp`);

  const targetDur = maxDurationSec === null ? null : Math.max(1, maxDurationSec);
  const capDur = (limit: number): number =>
    targetDur === null ? limit : Math.min(targetDur, limit);

  const presets: Array<{ fps: number; quality: number; maxDurationSec: number | null }> = [
    { fps: 12, quality: 55, maxDurationSec: targetDur },
    { fps: 10, quality: 40, maxDurationSec: targetDur },
    { fps: 8, quality: 28, maxDurationSec: targetDur },
    ...(targetDur === null || targetDur > 18
      ? [{ fps: 8, quality: 25, maxDurationSec: capDur(18) }]
      : []),
    ...(targetDur === null || targetDur > 10
      ? [{ fps: 8, quality: 22, maxDurationSec: capDur(10) }]
      : []),
    { fps: 8, quality: 20, maxDurationSec: capDur(6) },
  ];

  try {
    fs.writeFileSync(inputPath, videoBuffer);
    let lastWebp: Buffer | null = null;

    for (const preset of presets) {
      safeUnlink(outputPath);
      await runFfmpegVideoToAnimatedWebp({
        inputPath,
        outputPath,
        ...preset,
      });
      const rawWebp = fs.readFileSync(outputPath);
      const stamped = injectWhatsappStickerExif(rawWebp, packAuthor, packAuthor);
      lastWebp = stamped;
      if (stamped.length <= MAX_ANIMATED_STICKER_BYTES) {
        return stamped;
      }
    }

    if (lastWebp) {
      return lastWebp;
    }
    throw new Error('Gagal mengonversi video menjadi stiker animasi WebP.');
  } finally {
    safeUnlink(inputPath);
    safeUnlink(outputPath);
  }
}

export interface AudioStickerResult {
  stickerBuffer: Buffer;
  audioBuffer: Buffer | null;
  hasAudio: boolean;
  width: number;
  height: number;
  durationSec: number;
}

export async function createAudioStickerFromMp4(
  videoBuffer: Buffer,
  packAuthor = 'baxdev bot',
): Promise<AudioStickerResult> {
  if (!videoBuffer || videoBuffer.length === 0) {
    throw new Error('File MP4 kosong, tidak dapat diproses.');
  }
  if (videoBuffer.length > 45 * 1024 * 1024) {
    throw new Error('Ukuran video melebihi batas maksimal 45 MB.');
  }

  ensureWorkDir();
  const id = crypto.randomUUID();
  const probePath = path.join(WORK_DIR, `${id}_probe.mp4`);
  let probe: VideoStreamProbeResult = { width: 512, height: 512, durationSec: 0, hasAudio: false };

  try {
    fs.writeFileSync(probePath, videoBuffer);
    probe = await probeVideoStreams(probePath);
  } finally {
    safeUnlink(probePath);
  }

  const [stickerBuffer, audioBuffer] = await Promise.all([
    createAnimatedStickerFromVideo(videoBuffer, packAuthor),
    probe.hasAudio
      ? extractMp3FromBuffer(videoBuffer, 45).catch(() => null)
      : Promise.resolve(null),
  ]);

  return {
    stickerBuffer,
    audioBuffer,
    hasAudio: Boolean(audioBuffer && audioBuffer.length > 0),
    width: probe.width,
    height: probe.height,
    durationSec: probe.durationSec,
  };
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapTextLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (word.length > maxCharsPerLine) {
      if (current) {
        lines.push(current);
        current = '';
      }
      for (let i = 0; i < word.length; i += maxCharsPerLine) {
        lines.push(word.slice(i, i + maxCharsPerLine));
      }
      continue;
    }
    const next = current ? `${current} ${word}` : word;
    if (next.length <= maxCharsPerLine) {
      current = next;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);

  if (lines.length > maxLines) {
    const sliced = lines.slice(0, maxLines);
    const last = sliced[maxLines - 1];
    sliced[maxLines - 1] = last.length > 3 ? `${last.slice(0, Math.max(1, maxCharsPerLine - 3))}...` : `${last}...`;
    return sliced;
  }
  return lines;
}

export async function stickerToPngBuffer(stickerBuffer: Buffer): Promise<Buffer> {
  if (!stickerBuffer || stickerBuffer.length === 0) {
    throw new Error('Stiker kosong, tidak dapat dikonversi ke gambar.');
  }
  try {
    return await sharp(stickerBuffer, { page: 0 }).ensureAlpha().png().toBuffer();
  } catch {
    ensureWorkDir();
    const id = crypto.randomUUID();
    const inPath = path.join(WORK_DIR, `${id}_stk.webp`);
    const outPath = path.join(WORK_DIR, `${id}_stk.png`);
    try {
      fs.writeFileSync(inPath, stickerBuffer);
      await execFileAsync(resolveFfmpegPath(), ['-y', '-i', inPath, '-vframes', '1', outPath], {
        timeout: 20_000,
      });
      return fs.readFileSync(outPath);
    } finally {
      safeUnlink(inPath);
      safeUnlink(outPath);
    }
  }
}

export async function animatedStickerToMp4Buffer(stickerBuffer: Buffer): Promise<Buffer> {
  if (!stickerBuffer || stickerBuffer.length === 0) {
    throw new Error('Stiker kosong, tidak dapat dikonversi ke MP4.');
  }

  const meta = await sharp(stickerBuffer, { animated: true }).metadata().catch(() => null);
  const totalPages = Math.min(180, Math.max(1, meta?.pages || 1));
  if (totalPages <= 1 && !isWebpAnimated(stickerBuffer)) {
    throw new Error('Stiker ini bukan stiker animasi/bergerak. Gunakan .toimg untuk mengubah menjadi PNG.');
  }

  ensureWorkDir();
  const id = crypto.randomUUID();
  const frameDir = path.join(WORK_DIR, `frames_${id}`);
  const outMp4 = path.join(WORK_DIR, `${id}_stk.mp4`);

  try {
    fs.mkdirSync(frameDir, { recursive: true });
    const avgDelayMs =
      Array.isArray(meta?.delay) && meta.delay.length > 0
        ? meta.delay.reduce((a, b) => a + (Number(b) || 80), 0) / meta.delay.length
        : 85;
    const fps = Math.max(4, Math.min(24, Math.round(1000 / Math.max(35, avgDelayMs))));

    for (let i = 0; i < totalPages; i += 1) {
      const framePng = await sharp(stickerBuffer, { page: i })
        .resize(512, 512, { fit: 'contain', background: { r: 18, g: 20, b: 24, alpha: 1 } })
        .flatten({ background: { r: 18, g: 20, b: 24 } })
        .png()
        .toBuffer();
      fs.writeFileSync(path.join(frameDir, `frame_${String(i).padStart(4, '0')}.png`), framePng);
    }

    await execFileAsync(
      resolveFfmpegPath(),
      [
        '-y',
        '-framerate',
        String(fps),
        '-i',
        path.join(frameDir, 'frame_%04d.png'),
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-vf',
        'scale=512:512:flags=lanczos',
        outMp4,
      ],
      { timeout: 45_000 },
    );

    if (!fs.existsSync(outMp4)) {
      throw new Error('FFmpeg gagal mengonversi stiker animasi ke MP4.');
    }
    return fs.readFileSync(outMp4);
  } finally {
    safeUnlink(outMp4);
    try {
      if (fs.existsSync(frameDir)) {
        fs.rmSync(frameDir, { recursive: true, force: true });
      }
    } catch {
      // ignore cleanup error
    }
  }
}

export async function createMemeSticker(
  imageBuffer: Buffer,
  topText: string,
  bottomText: string,
  packAuthor = 'baxdev bot',
): Promise<Buffer> {
  if (!imageBuffer || imageBuffer.length === 0) {
    throw new Error('Gambar kosong, tidak dapat membuat stiker meme.');
  }

  const basePng = await sharp(imageBuffer, { page: 0 })
    .rotate()
    .ensureAlpha()
    .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();

  const renderBlock = (raw: string, alignBottom: boolean): string => {
    const clean = raw.trim().toUpperCase();
    if (!clean) return '';
    const lines = wrapTextLines(clean, 16, 3);
    const fontSize = lines.some((l) => l.length > 13) ? 40 : 48;
    const lineHeight = fontSize + 6;
    const startY = alignBottom
      ? 494 - (lines.length - 1) * lineHeight
      : 54;

    return lines
      .map((line, idx) => {
        const y = startY + idx * lineHeight;
        return `<text x="256" y="${y}" text-anchor="middle" font-family="Impact, Arial Black, DejaVu Sans, sans-serif" font-weight="900" font-size="${fontSize}" fill="#ffffff" stroke="#000000" stroke-width="8" paint-order="stroke" stroke-linejoin="round">${escapeXml(line)}</text>`;
      })
      .join('\n');
  };

  const svg = Buffer.from(
    `<svg width="512" height="512" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg">
      ${renderBlock(topText, false)}
      ${renderBlock(bottomText, true)}
    </svg>`,
    'utf8',
  );

  const webp = await sharp(basePng)
    .composite([{ input: svg, top: 0, left: 0 }])
    .webp({ quality: 88 })
    .toBuffer();

  return injectWhatsappStickerExif(webp, packAuthor, packAuthor);
}

export async function createQuoteChatSticker(
  params: { text: string; senderName: string; accentColor?: string },
  packAuthor = 'baxdev bot',
): Promise<Buffer> {
  const quoteText = params.text.trim();
  if (!quoteText) {
    throw new Error('Teks kutipan tidak boleh kosong.');
  }

  const senderName = (params.senderName || 'User').trim().slice(0, 26);
  const avatarLetter = (senderName.replace(/[^a-zA-Z0-9]/g, '').charAt(0) || 'B').toUpperCase();
  const accent = params.accentColor || '#38bdf8';

  const lines = wrapTextLines(quoteText, 24, 7);
  const fontSize = lines.length >= 6 ? 21 : lines.length >= 4 ? 24 : 26;
  const lineHeight = fontSize + 8;
  const bubbleLeft = 92;
  const bubbleWidth = 394;
  const headerHeight = 46;
  const textHeight = Math.max(1, lines.length) * lineHeight;
  const footerHeight = 22;
  const bubbleHeight = Math.min(440, headerHeight + textHeight + footerHeight + 18);
  const bubbleTop = Math.max(24, Math.floor((512 - bubbleHeight) / 2));

  const nowStr = new Date().toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Jakarta',
  });

  const textTspans = lines
    .map(
      (line, idx) =>
        `<text x="${bubbleLeft + 22}" y="${bubbleTop + 76 + idx * lineHeight}" font-family="DejaVu Sans, Arial, sans-serif" font-size="${fontSize}" fill="#f8fafc">${escapeXml(line)}</text>`,
    )
    .join('\n');

  const svg = Buffer.from(
    `<svg width="512" height="512" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <filter id="shadow" x="-10%" y="-10%" width="125%" height="125%">
          <feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="#000000" flood-opacity="0.42"/>
        </filter>
      </defs>
      <circle cx="48" cy="${bubbleTop + 30}" r="28" fill="${accent}" filter="url(#shadow)"/>
      <text x="48" y="${bubbleTop + 40}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="26" fill="#0f172a">${escapeXml(avatarLetter)}</text>

      <rect x="${bubbleLeft}" y="${bubbleTop}" width="${bubbleWidth}" height="${bubbleHeight}" rx="24" ry="24" fill="#18222f" stroke="#2d3b4e" stroke-width="2" filter="url(#shadow)"/>
      <polygon points="${bubbleLeft - 14},${bubbleTop + 18} ${bubbleLeft + 4},${bubbleTop + 14} ${bubbleLeft + 4},${bubbleTop + 34}" fill="#18222f"/>

      <text x="${bubbleLeft + 22}" y="${bubbleTop + 36}" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="21" fill="${accent}">${escapeXml(senderName)}</text>
      ${textTspans}
      <text x="${bubbleLeft + bubbleWidth - 20}" y="${bubbleTop + bubbleHeight - 14}" text-anchor="end" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" fill="#94a3b8">${escapeXml(nowStr)}</text>
    </svg>`,
    'utf8',
  );

  const webp = await sharp({
    create: {
      width: 512,
      height: 512,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: svg, top: 0, left: 0 }])
    .webp({ quality: 90 })
    .toBuffer();

  return injectWhatsappStickerExif(webp, packAuthor, packAuthor);
}
