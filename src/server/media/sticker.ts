import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { resolveFfmpegPath } from '../audio/ffmpeg.js';

const WORK_DIR = '/tmp/baxdev-media';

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
