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

function getSpeedMultiplier(speed: PlaybackSpeed): number {
  switch (speed) {
    case '1.25x':
      return 1.25;
    case '1.5x':
      return 1.5;
    case '2x':
      return 2;
    case '3x':
      return 3;
    case '4x':
      return 4;
    default:
      return 1;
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

  const browserUa =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  let isGoogleVideoHost = false;
  try {
    isGoogleVideoHost = new URL(params.url).hostname.toLowerCase().endsWith('googlevideo.com');
  } catch {
    isGoogleVideoHost = false;
  }

  if (isGoogleVideoHost) {
    const chunkSize = 4 * 1024 * 1024; // 4 MB chunks for faster throughput
    const fetchChunkRange = async (start: number, end: number) => {
      const chunkController = new AbortController();
      const chunkTimer = setTimeout(() => chunkController.abort(), 18_000);
      try {
        const resp: Response = await fetch(params.url!, {
          method: 'GET',
          headers: {
            'user-agent': browserUa,
            accept: '*/*',
            range: `bytes=${start}-${end}`,
          },
          signal: chunkController.signal,
        });
        if (resp.status === 416) {
          return { eof: true as const, buf: Buffer.alloc(0), totalSize: 0, status: 416 };
        }
        if (!resp.ok) {
          throw new Error(`Failed to download audio stream (HTTP ${resp.status})`);
        }
        const ct = (resp.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('text/html') || ct.includes('text/plain')) {
          throw new Error('Download URL returned HTML/text page instead of audio stream');
        }
        let parsedTotal = 0;
        const contentRange: string = resp.headers.get('content-range') || '';
        const rangeMatch = contentRange.match(/bytes\s+\d+-\d+\/(\d+)/i);
        if (rangeMatch) {
          const n = Number(rangeMatch[1]);
          if (Number.isFinite(n) && n > 0) {
            if (n > maxBytes) {
              throw new Error(
                `Remote audio file (${Math.round(n / 1048576)} MB) exceeds limit (${params.maxSizeMb} MB)`,
              );
            }
            parsedTotal = n;
          }
        }
        const buf = Buffer.from(await resp.arrayBuffer());
        return { eof: false as const, buf, totalSize: parsedTotal, status: resp.status };
      } finally {
        clearTimeout(chunkTimer);
      }
    };

    const first = await fetchChunkRange(0, chunkSize - 1);
    if (first.eof || first.buf.length === 0) {
      throw new Error('Downloaded audio file is empty or corrupt');
    }
    if (first.buf.length > maxBytes) {
      throw new Error(`Downloaded audio exceeds max size limit (${params.maxSizeMb} MB)`);
    }

    let fullBuf: Buffer;
    if (first.status === 200 || (first.totalSize === 0 && first.buf.length < chunkSize)) {
      fullBuf = first.buf;
    } else if (first.totalSize > first.buf.length) {
      const remainingRanges: Array<{ start: number; end: number }> = [];
      for (let off = first.buf.length; off < first.totalSize; off += chunkSize) {
        remainingRanges.push({
          start: off,
          end: Math.min(first.totalSize - 1, off + chunkSize - 1),
        });
      }
      const restBuffers: Buffer[] = new Array(remainingRanges.length);
      let cursor = 0;
      const workerCount = Math.min(3, remainingRanges.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (cursor < remainingRanges.length) {
            const idx = cursor;
            cursor += 1;
            const r = remainingRanges[idx];
            const part = await fetchChunkRange(r.start, r.end);
            restBuffers[idx] = part.buf;
          }
        }),
      );
      fullBuf = Buffer.concat([first.buf, ...restBuffers]);
    } else {
      const chunks: Buffer[] = [first.buf];
      let offset = first.buf.length;
      while (offset < maxBytes + 1) {
        const part = await fetchChunkRange(offset, offset + chunkSize - 1);
        if (part.eof || part.buf.length === 0) break;
        chunks.push(part.buf);
        offset += part.buf.length;
        if (offset > maxBytes) {
          throw new Error(`Downloaded audio exceeds max size limit (${params.maxSizeMb} MB)`);
        }
        if (part.buf.length < chunkSize) break;
      }
      fullBuf = Buffer.concat(chunks);
    }

    if (fullBuf.length < 1024) {
      throw new Error('Downloaded audio file is empty or corrupt');
    }
    fs.writeFileSync(inputPath, fullBuf);
    return inputPath;
  }

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    try {
      const resp = await fetch(params.url, {
        method: 'GET',
        headers: {
          'user-agent': browserUa,
          accept: '*/*',
        },
        signal: controller.signal,
      });
      if (!resp.ok) {
        if (attempt < 2 && (resp.status === 403 || resp.status === 429 || resp.status >= 500)) {
          await new Promise((r) => setTimeout(r, 900));
          continue;
        }
        throw new Error(`Failed to download audio stream (HTTP ${resp.status})`);
      }
      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html') || contentType.includes('text/plain')) {
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 900));
          continue;
        }
        throw new Error('Download URL returned HTML/text page instead of audio stream');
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
    } catch (err) {
      if (attempt < 2 && err instanceof Error && /abort|timeout|network|fetch/i.test(err.message)) {
        await new Promise((r) => setTimeout(r, 900));
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Failed to download audio stream');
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
    const args: string[] = ['-y', '-threads', '2', '-i', params.inputPath, '-vn'];
    if (filterChain) {
      args.push('-filter:a', filterChain);
    }
    args.push(
      '-acodec',
      'libmp3lame',
      '-compression_level',
      '5',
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

    const outSizeBytes = fs.statSync(outputPath).size;
    if (outSizeBytes < 1024) {
      throw new Error('Converted MP3 output is unexpectedly small');
    }
    if (outSizeBytes > maxBytes) {
      throw new Error(`Converted MP3 exceeds max size (${params.maxSizeMb} MB)`);
    }

    const outputBuffer = fs.readFileSync(outputPath);
    const speedFactor = getSpeedMultiplier(params.speed);
    const estimatedOutputDurationSec =
      speedFactor > 0 ? inputInfo.durationSec / speedFactor : inputInfo.durationSec;
    return {
      outputBuffer,
      originalDurationSec: inputInfo.durationSec,
      outputDurationSec: estimatedOutputDurationSec,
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

export async function extractMp3FromBuffer(
  inputBuffer: Buffer,
  maxSizeMb = 40,
): Promise<Buffer> {
  const maxBytes = maxSizeMb * 1024 * 1024;
  if (inputBuffer.length === 0) {
    throw new Error('Input media buffer is empty');
  }
  if (inputBuffer.length > maxBytes) {
    throw new Error(`Input media exceeds max size limit (${maxSizeMb} MB)`);
  }

  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const inputPath = safeTmpPath(`tt_in_${id}.bin`);
  const outputPath = safeTmpPath(`tt_out_${id}.mp3`);

  try {
    fs.writeFileSync(inputPath, inputBuffer);
    await execFileAsync(
      resolveFfmpegPath(),
      ['-y', '-i', inputPath, '-vn', '-acodec', 'libmp3lame', '-b:a', '128k', '-ac', '2', '-ar', '44100', outputPath],
      { timeout: 90_000 },
    );
    if (!fs.existsSync(outputPath)) {
      throw new Error('FFmpeg did not generate MP3 output');
    }
    const out = fs.readFileSync(outputPath);
    if (out.length < 512) {
      throw new Error('Converted MP3 output is unexpectedly small');
    }
    return out;
  } finally {
    for (const p of [inputPath, outputPath]) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

export type AudioEffectType = 'bass' | 'nightcore' | 'slow';

export async function convertBufferToVoiceNoteOgg(
  inputBuffer: Buffer,
  maxSizeMb = 25,
): Promise<{ buffer: Buffer; durationSec: number }> {
  const maxBytes = maxSizeMb * 1024 * 1024;
  if (!inputBuffer || inputBuffer.length === 0) {
    throw new Error('Buffer media kosong, tidak dapat dikonversi ke Voice Note');
  }
  if (inputBuffer.length > maxBytes) {
    throw new Error(`Ukuran media melebihi batas ${maxSizeMb} MB`);
  }

  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const inputPath = safeTmpPath(`vn_in_${id}.bin`);
  const outputPath = safeTmpPath(`vn_out_${id}.ogg`);

  try {
    fs.writeFileSync(inputPath, inputBuffer);
    await execFileAsync(
      resolveFfmpegPath(),
      [
        '-y',
        '-i',
        inputPath,
        '-vn',
        '-c:a',
        'libopus',
        '-b:a',
        '48k',
        '-ac',
        '1',
        '-ar',
        '48000',
        '-application',
        'voip',
        outputPath,
      ],
      { timeout: 90_000 },
    );
    if (!fs.existsSync(outputPath)) {
      throw new Error('FFmpeg gagal membuat Voice Note OGG Opus');
    }
    const out = fs.readFileSync(outputPath);
    if (out.length < 256) {
      throw new Error('Hasil konversi Voice Note terlalu kecil atau rusak');
    }
    const probe = await probeAudioFile(outputPath).catch(() => ({
      durationSec: 0,
      codecName: 'opus',
      sampleRate: 48000,
      channels: 1,
      sizeBytes: out.length,
    }));
    return { buffer: out, durationSec: Math.round(probe.durationSec) };
  } finally {
    for (const p of [inputPath, outputPath]) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

export async function applyAudioEffectFilter(
  inputBuffer: Buffer,
  effect: AudioEffectType,
  maxSizeMb = 30,
): Promise<Buffer> {
  const maxBytes = maxSizeMb * 1024 * 1024;
  if (!inputBuffer || inputBuffer.length === 0) {
    throw new Error('Buffer audio kosong');
  }
  if (inputBuffer.length > maxBytes) {
    throw new Error(`Ukuran media melebihi batas ${maxSizeMb} MB`);
  }

  let filterChain = '';
  switch (effect) {
    case 'bass':
      filterChain = 'bass=g=12:f=110:w=0.6,acompressor=threshold=-16dB:ratio=3:attack=10:release=120';
      break;
    case 'nightcore':
      filterChain = 'asetrate=44100*1.25,aresample=44100';
      break;
    case 'slow':
      filterChain = 'asetrate=44100*0.84,aresample=44100,aecho=0.8:0.85:55:0.35';
      break;
  }

  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const inputPath = safeTmpPath(`fx_in_${id}.bin`);
  const outputPath = safeTmpPath(`fx_out_${id}.mp3`);

  try {
    fs.writeFileSync(inputPath, inputBuffer);
    await execFileAsync(
      resolveFfmpegPath(),
      [
        '-y',
        '-i',
        inputPath,
        '-vn',
        '-filter:a',
        filterChain,
        '-acodec',
        'libmp3lame',
        '-b:a',
        '160k',
        '-ac',
        '2',
        '-ar',
        '44100',
        outputPath,
      ],
      { timeout: 90_000 },
    );
    if (!fs.existsSync(outputPath)) {
      throw new Error('FFmpeg gagal memproses efek audio');
    }
    const out = fs.readFileSync(outputPath);
    if (out.length < 512) {
      throw new Error('Output efek audio terlalu kecil atau rusak');
    }
    return out;
  } finally {
    for (const p of [inputPath, outputPath]) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

export async function trimAudioBuffer(
  inputBuffer: Buffer,
  startSec: number,
  endSec?: number,
  maxSizeMb = 35,
): Promise<{ buffer: Buffer; durationSec: number }> {
  const maxBytes = maxSizeMb * 1024 * 1024;
  if (!inputBuffer || inputBuffer.length === 0) {
    throw new Error('Buffer audio/video kosong');
  }
  if (inputBuffer.length > maxBytes) {
    throw new Error(`Ukuran media melebihi batas ${maxSizeMb} MB`);
  }
  if (!Number.isFinite(startSec) || startSec < 0) {
    throw new Error('Waktu mulai potong tidak valid');
  }
  if (endSec !== undefined && (!Number.isFinite(endSec) || endSec <= startSec)) {
    throw new Error('Waktu akhir harus lebih besar dari waktu mulai');
  }

  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const inputPath = safeTmpPath(`cut_in_${id}.bin`);
  const outputPath = safeTmpPath(`cut_out_${id}.mp3`);

  try {
    fs.writeFileSync(inputPath, inputBuffer);
    const args: string[] = ['-y', '-ss', String(startSec)];
    if (endSec !== undefined) {
      args.push('-to', String(endSec));
    }
    args.push(
      '-i',
      inputPath,
      '-vn',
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
      throw new Error('FFmpeg gagal memotong audio');
    }
    const out = fs.readFileSync(outputPath);
    if (out.length < 512) {
      throw new Error('Durasi potongan kosong atau di luar panjang media asli');
    }
    const probe = await probeAudioFile(outputPath).catch(() => ({
      durationSec: endSec !== undefined ? endSec - startSec : 0,
      codecName: 'mp3',
      sampleRate: 44100,
      channels: 2,
      sizeBytes: out.length,
    }));
    return { buffer: out, durationSec: Math.round(probe.durationSec) };
  } finally {
    for (const p of [inputPath, outputPath]) {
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
