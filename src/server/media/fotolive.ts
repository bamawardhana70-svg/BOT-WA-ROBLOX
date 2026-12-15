import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { resolveFfmpegPath, resolveFfprobePath } from '../audio/ffmpeg.js';

const execFileAsync = promisify(execFile);
const WORK_DIR = '/tmp/baxdev-media';
const MAX_FOTOLIVE_INPUT_BYTES = 45 * 1024 * 1024;

function ensureWorkDir(): void {
  if (!fs.existsSync(WORK_DIR)) {
    fs.mkdirSync(WORK_DIR, { recursive: true });
  }
}

function safeUnlink(filePath: string | null | undefined): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore temp cleanup errors
  }
}

export interface FotoLivePayload {
  imageBuffer: Buffer;
  videoBuffer: Buffer;
  width?: number;
  height?: number;
  durationSec: number;
}

interface ProbeSummary {
  hasVideo: boolean;
  codecName: string;
  pixFmt: string;
  formatName: string;
  durationSec: number;
}

async function probeVideoSummary(filePath: string): Promise<ProbeSummary> {
  const { stdout } = await execFileAsync(
    resolveFfprobePath(),
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath],
    { timeout: 20_000 },
  );

  const parsed = JSON.parse(stdout) as {
    format?: { format_name?: string; duration?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      pix_fmt?: string;
      duration?: string;
    }>;
  };

  const videoStream = (parsed.streams || []).find((s) => s.codec_type === 'video');
  const durationSec = Number(videoStream?.duration || parsed.format?.duration || 0);

  return {
    hasVideo: Boolean(videoStream),
    codecName: (videoStream?.codec_name || '').toLowerCase(),
    pixFmt: (videoStream?.pix_fmt || '').toLowerCase(),
    formatName: (parsed.format?.format_name || '').toLowerCase(),
    durationSec: Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0,
  };
}

export async function buildFotoLivePayload(rawVideoBuffer: Buffer): Promise<FotoLivePayload> {
  if (!rawVideoBuffer || rawVideoBuffer.length === 0) {
    throw new Error('File video kosong atau gagal diunduh.');
  }
  if (rawVideoBuffer.length > MAX_FOTOLIVE_INPUT_BYTES) {
    throw new Error('Ukuran video terlalu besar (maksimal 45 MB).');
  }

  ensureWorkDir();
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const inPath = path.join(WORK_DIR, `fl_in_${id}.bin`);
  const framePath = path.join(WORK_DIR, `fl_frame_${id}.jpg`);
  const outMp4Path = path.join(WORK_DIR, `fl_out_${id}.mp4`);

  try {
    fs.writeFileSync(inPath, rawVideoBuffer);

    const probe = await probeVideoSummary(inPath).catch(() => null);
    if (!probe || !probe.hasVideo) {
      throw new Error('Media yang dikirim/dibalas bukan video yang valid.');
    }

    const ffmpeg = resolveFfmpegPath();

    // Extract first frame as crisp JPEG cover photo (mirrors screenshots({ timestamps: ["0"] }))
    try {
      await execFileAsync(
        ffmpeg,
        ['-y', '-ss', '0', '-i', inPath, '-frames:v', '1', '-q:v', '2', framePath],
        { timeout: 30_000 },
      );
    } catch {
      await execFileAsync(
        ffmpeg,
        ['-y', '-i', inPath, '-frames:v', '1', '-q:v', '2', framePath],
        { timeout: 30_000 },
      );
    }

    if (!fs.existsSync(framePath) || fs.statSync(framePath).size === 0) {
      throw new Error('Gagal mengekstrak thumbnail frame dari video.');
    }

    const rawFrame = fs.readFileSync(framePath);
    const frameMeta = await sharp(rawFrame).metadata();
    const imageBuffer =
      frameMeta.format === 'jpeg'
        ? rawFrame
        : await sharp(rawFrame).jpeg({ quality: 92 }).toBuffer();

    const isCompatibleMp4 =
      probe.codecName === 'h264' &&
      probe.pixFmt === 'yuv420p' &&
      (probe.formatName.includes('mp4') || probe.formatName.includes('mov')) &&
      rawVideoBuffer.length <= 24 * 1024 * 1024;

    let videoBuffer: Buffer = rawVideoBuffer;
    if (isCompatibleMp4) {
      try {
        await execFileAsync(
          ffmpeg,
          ['-y', '-i', inPath, '-c', 'copy', '-movflags', '+faststart', outMp4Path],
          { timeout: 45_000 },
        );
        if (fs.existsSync(outMp4Path) && fs.statSync(outMp4Path).size > 0) {
          videoBuffer = fs.readFileSync(outMp4Path);
        }
      } catch {
        videoBuffer = rawVideoBuffer;
      }
    } else {
      await execFileAsync(
        ffmpeg,
        [
          '-y',
          '-i',
          inPath,
          '-vf',
          "scale='min(1080,iw)':-2",
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-preset',
          'veryfast',
          '-crf',
          '24',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-movflags',
          '+faststart',
          outMp4Path,
        ],
        { timeout: 120_000 },
      );
      if (!fs.existsSync(outMp4Path) || fs.statSync(outMp4Path).size === 0) {
        throw new Error('Gagal mengonversi video ke format MP4 Foto Live.');
      }
      videoBuffer = fs.readFileSync(outMp4Path);
    }

    return {
      imageBuffer,
      videoBuffer,
      width: frameMeta.width,
      height: frameMeta.height,
      durationSec: probe.durationSec,
    };
  } finally {
    safeUnlink(inPath);
    safeUnlink(framePath);
    safeUnlink(outMp4Path);
  }
}
