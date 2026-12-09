import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import type { PlaybackSpeed } from '../types.js';

const execFileAsync = promisify(execFile);
const TMP_AUDIO_DIR = '/tmp/baxdev-audio';

export function resolveFfmpegPath(): string {
  const candidates = [
    process.env.FFMPEG_PATH,
    typeof ffmpegStatic === 'string' ? ffmpegStatic : '',
    '/usr/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    '/bin/ffmpeg',
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return 'ffmpeg';
}

export function resolveFfprobePath(): string {
  const candidates = [
    process.env.FFPROBE_PATH,
    ffprobeStatic?.path,
    '/usr/bin/ffprobe',
    '/usr/local/bin/ffprobe',
    '/bin/ffprobe',
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return 'ffprobe';
}

function ensureTmpDir(): void {
  if (!fs.existsSync(TMP_AUDIO_DIR)) {
    fs.mkdirSync(TMP_AUDIO_DIR, { recursive: true });
  }
}

function safeTmpPath(filename: string): string {
  ensureTmpDir();
  const base = path.resolve(TMP_AUDIO_DIR);
  const resolved = path.resolve(base, path.basename(filename));
  if (!resolved.startsWith(base + path.sep)) {
    throw new Error('Invalid temporary audio path');
  }
  return resolved;
}

export interface AudioProbeInfo {
  durationSec: number;
  codecName: string;
  sampleRate: number;
  channels: number;
  sizeBytes: number;
}

export async function probeAudioFile(filePath: string): Promise<AudioProbeInfo> {
  const { stdout } = await execFileAsync(
    resolveFfprobePath(),
    [
      '-v',
      'error',
      '-select_streams',
      'a:0',
      '-show_entries',
      'stream=codec_name,sample_rate,channels:format=duration,size',
      '-of',
      'json',
      filePath,
    ],
    { timeout: 15_000 },
  );

  const parsed = JSON.parse(stdout) as {
    streams?: Array<{ codec_name?: string; sample_rate?: string; channels?: number }>;
    format?: { duration?: string; size?: string };
  };

  const stream = parsed.streams?.[0] || {};
  const format = parsed.format || {};
  const stat = fs.statSync(filePath);

  return {
    durationSec: Number(format.duration || 0),
    codecName: (stream.codec_name || '').toLowerCase(),
    sampleRate: Number(stream.sample_rate || 0),
    channels: Number(stream.channels || 0),
    sizeBytes: Number(format.size || stat.size),
  };
}

export function buildAtempoFilterChain(speed: PlaybackSpeed): string | null {
  switch (speed) {
    case '1x':
      return null;
    case '1.25x':
      return 'atempo=1.25';
    case '1.5x':
      return 'atempo=1.5';
    case '2x':
      return 'atempo=2.0';
    case '3x':
      return 'atempo=2.0,atempo=1.5';
    case '4x':
      return 'atempo=2.0,atempo=2.0';
    default:
      return null;
  }
}

export async function downloadToTempFile(params: {
  url?: string;
  buffer?: Buffer;
  maxSizeMb: number;
}): Promise<string> {
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const inputPath = safeTmpPath(`in_${id}.bin`);
  const maxBytes = params.maxSizeMb * 1024 * 1024;

  if (params.buffer) {
    if (params.buffer.length > maxBytes) {
      throw new Error(`Audio exceeds max size limit (${params.maxSizeMb} MB)`);
    }
    fs.writeFileSync(inputPath, params.buffer);
    return inputPath;
  }

  if (!params.url) {
    throw new Error('No audio source URL or buffer provided');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);

  try {
    const resp = await fetch(params.url, {
      method: 'GET',
      headers: { 'user-agent': 'BAXDEV-WA-Uploader/1.0' },
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`Failed to download audio stream (HTTP ${resp.status})`);
    }
    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html')) {
      throw new Error('Download URL returned HTML page instead of audio stream');
    }

    const contentLength = Number(resp.headers.get('content-length') || 0);
    if (contentLength > maxBytes) {
      throw new Error(`Remote audio file (${Math.round(contentLength / 1048576)} MB) exceeds limit (${params.maxSizeMb} MB)`);
    }

    const arrayBuf = await resp.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    if (buf.length < 1024) {
      throw new Error('Downloaded audio file is empty or corrupt');
    }
    if (buf.length > maxBytes) {
      throw new Error(`Downloaded audio exceeds max size limit (${params.maxSizeMb} MB)`);
    }

    fs.writeFileSync(inputPath, buf);
    return inputPath;
  } finally {
    clearTimeout(timer);
  }
}

export async function processAudioSpeedAndEncode(params: {
  inputPath: string;
  speed: PlaybackSpeed;
  maxDurationSec: number;
  maxSizeMb: number;
}): Promise<{
  outputBuffer: Buffer;
  originalDurationSec: number;
  outputDurationSec: number;
  reencoded: boolean;
}> {
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const outputPath = safeTmpPath(`out_${id}.mp3`);

  try {
    const inputInfo = await probeAudioFile(params.inputPath);
    if (!inputInfo.durationSec || inputInfo.durationSec <= 0) {
      throw new Error('Audio probe failed: invalid audio stream or zero duration');
    }
    if (inputInfo.durationSec > params.maxDurationSec) {
      throw new Error(
        `Audio duration (${Math.round(inputInfo.durationSec)}s) exceeds limit (${params.maxDurationSec}s)`,
      );
    }

    const maxBytes = params.maxSizeMb * 1024 * 1024;
    const isCompliantMp3 =
      params.speed === '1x' &&
      inputInfo.codecName === 'mp3' &&
      inputInfo.channels > 0 &&
      inputInfo.channels <= 2 &&
      inputInfo.sampleRate === 44100 &&
      inputInfo.sizeBytes <= maxBytes;

    if (isCompliantMp3) {
      const buf = fs.readFileSync(params.inputPath);
      return {
        outputBuffer: buf,
        originalDurationSec: inputInfo.durationSec,
        outputDurationSec: inputInfo.durationSec,
        reencoded: false,
      };
    }

    const filterChain = buildAtempoFilterChain(params.speed);
    const args: string[] = ['-y', '-i', params.inputPath, '-vn'];
    if (filterChain) {
      args.push('-filter:a', filterChain);
    }
    args.push(
      '-acodec',
      'libmp3lame',
      '-b:a',
      '128k',
      '-ac',
      '2',
      '-ar',
      '44100',
      outputPath,
    );

    await execFileAsync(resolveFfmpegPath(), args, { timeout: 90_000 });

    if (!fs.existsSync(outputPath)) {
      throw new Error('FFmpeg did not generate output MP3 file');
    }

    const outInfo = await probeAudioFile(outputPath);
    if (outInfo.sizeBytes < 1024) {
      throw new Error('Converted MP3 output is unexpectedly small');
    }
    if (outInfo.sizeBytes > maxBytes) {
      throw new Error(`Converted MP3 exceeds max size (${params.maxSizeMb} MB)`);
    }

    const outputBuffer = fs.readFileSync(outputPath);
    return {
      outputBuffer,
      originalDurationSec: inputInfo.durationSec,
      outputDurationSec: outInfo.durationSec,
      reencoded: true,
    };
  } finally {
    for (const p of [params.inputPath, outputPath]) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

export async function verifyFfmpegAvailable(): Promise<{
  available: boolean;
  version: string;
}> {
  try {
    const { stdout } = await execFileAsync(resolveFfmpegPath(), ['-version'], { timeout: 5000 });
    const firstLine = stdout.split('\n')[0]?.trim() || 'ffmpeg available';
    return { available: true, version: firstLine };
  } catch {
    return { available: false, version: 'unavailable' };
  }
}
