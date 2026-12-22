import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium, type Browser, type BrowserContext } from 'playwright-core';
import { probeAudioFile, resolveFfmpegPath } from '../audio/ffmpeg.js';
import {
  acquireRenderSlot,
  ensureChromiumExecutable,
  getChromiumBrowser,
  releaseRenderSlot,
} from '../bot/webRender.js';

const execFileAsync = promisify(execFile);
const TMP_VIDLIRIK_DIR = '/tmp/baxdev-vidlirik';

const DEFAULT_WIDTH = 720;
const DEFAULT_HEIGHT = 1280;
const DEFAULT_FPS = 30;
const LONG_CLIP_FPS = 30;
const LONG_CLIP_FPS_THRESHOLD_SEC = 120;
const DEFAULT_MAX_DURATION_SEC = 35;
export const VIDLIRIK_MAX_DURATION_SEC = 300;
const HARD_MAX_DURATION_SEC = VIDLIRIK_MAX_DURATION_SEC;
const LRCLIB_USER_AGENT = 'BAXDEV-Bot/1.0 (https://github.com/bamawardhana70-svg/BOT-WA-ROBLOX)';

export interface VidLirikLine {
  startSec: number;
  endSec: number;
  lyricText: string;
  codeLine: string;
}

export interface VidLirikPlan {
  songTitle: string;
  slug: string;
  fnName: string;
  comment: string;
  lines: VidLirikLine[];
  source: 'lrclib' | 'lrclib-plain' | 'manual' | 'lyrics-motion';
  lyricsProvider?: string;
  hasWordTiming?: boolean;
  matchedDurationSec?: number;
  audioDurationSec?: number;
  durationDiffSec?: number;
  audioStartSec?: number;
  vocalStartSec?: number;
  firstLyricRawSec?: number;
  firstLyricAlignedSec?: number;
  appliedOffsetSec?: number;
  offsetReason?: 'aligned' | 'dead-air' | 'mv-intro' | 'intro-detected' | 'trimmed-start';
}

export interface VidLirikAudioAnalysis {
  durationSec: number;
  sampleRateHz: number;
  energyEnvelope: number[]; // Normalized 0..1 at 20Hz
  activeSegments: Array<{ startSec: number; endSec: number; energy: number }>;
}

export interface VidLirikRenderResult {
  buffer: Buffer;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  trimStartSec?: number;
  actualEndSec?: number;
  wasClampedToEnd?: boolean;
  frameCount: number;
  elapsedMs: number;
  plan: VidLirikPlan;
}

function ensureWorkDir(): string {
  if (!fs.existsSync(TMP_VIDLIRIK_DIR)) {
    fs.mkdirSync(TMP_VIDLIRIK_DIR, { recursive: true });
  }
  const jobDir = path.resolve(
    TMP_VIDLIRIK_DIR,
    `vl_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
  );
  if (!jobDir.startsWith(TMP_VIDLIRIK_DIR + path.sep)) {
    throw new Error('Invalid vidlirik temp path');
  }
  fs.mkdirSync(jobDir, { recursive: true });
  return jobDir;
}

function cleanupDir(dirPath: string | null): void {
  if (!dirPath) return;
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
}

function formatSecLabel(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[#@][^ \t\r\n]+/g, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !['tiktok', 'fyp', 'viral', 'music', 'audio', 'song', 'lirik', 'lyrics', 'official', 'remix', 'slowed', 'reverb', 'sped'].includes(w));
  const slug = (cleaned[0] || 'melody').slice(0, 14).replace(/[^a-z0-9]/g, '');
  if (!slug || /^[0-9]/.test(slug)) return `track${slug || 'One'}`;
  return slug;
}

function toCamelIdentifier(word: string, fallback = 'word'): string {
  const clean = word
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]/g, '');
  if (!clean) return fallback;
  const lowered = clean.charAt(0).toLowerCase() + clean.slice(1);
  if (/^[0-9]/.test(lowered)) return `v${lowered}`;
  return lowered;
}

const JS_RESERVED_WORDS = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
  'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
  'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super',
  'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with',
  'yield', 'let', 'static', 'implements', 'interface', 'package', 'private', 'protected',
  'public', 'await', 'async',
]);

function safeProp(raw: string, fallback = 'feel'): string {
  const id = toCamelIdentifier(raw, fallback);
  return id;
}

function safeIdent(raw: string, fallback = 'it'): string {
  const id = toCamelIdentifier(raw, fallback);
  if (id === 'this') return 'this';
  if (JS_RESERVED_WORDS.has(id)) return `${id}_`;
  return id;
}

function safeQuotedWord(raw: string): string {
  const clean = raw
    .replace(/["\\`]/g, '')
    .replace(/[.,!?]+$/g, '')
    .trim();
  return clean || 'echo';
}

/**
 * Converts a natural lyric phrase into stylized TypeScript code matching the
 * Antigravity IDE reference aesthetic:
 *   hold(me);
 *   lets.escape(all, this, "reality");
 *   you.are = the.symphony();
 *   by(your.side).for("eternity");
 *   you => are(my.energy);
 *   my.guiding(light);
 *   we.are("unity");
 */
export function formatLyricLineToCode(rawLyric: string, index: number): string {
  const trimmed = rawLyric
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!trimmed) return 'silence();';

  // Already looks like valid-ish code line
  if (/[();=]|=>/.test(trimmed) && trimmed.length <= 58) {
    return trimmed.endsWith(';') ? trimmed : `${trimmed};`;
  }

  const words = trimmed
    .split(' ')
    .map((w) => w.replace(/^[^a-zA-Z0-9'’]+|[^a-zA-Z0-9'’]+$/g, ''))
    .filter(Boolean);

  if (words.length === 0) return 'echo();';
  if (words.length === 1) {
    return `${safeIdent(words[0])}();`;
  }
  if (words.length === 2) {
    const mode = index % 2;
    if (mode === 0) return `${safeIdent(words[0])}(${safeIdent(words[1])});`;
    return `${safeIdent(words[0])}.is("${safeQuotedWord(words[1])}");`;
  }
  if (words.length === 3) {
    const mode = index % 3;
    if (mode === 0) return `${safeIdent(words[0])}.${safeProp(words[1])}("${safeQuotedWord(words[2])}");`;
    if (mode === 1) return `${safeIdent(words[0])}.${safeProp(words[1])}(${safeIdent(words[2])});`;
    return `${safeIdent(words[0])}(${safeIdent(words[1])}, "${safeQuotedWord(words[2])}");`;
  }
  if (words.length === 4) {
    const mode = index % 4;
    if (mode === 0) {
      return `${safeIdent(words[0])}.${safeProp(words[1])} = ${safeIdent(words[2])}.${safeProp(words[3])}();`;
    }
    if (mode === 1) {
      return `${safeIdent(words[0])} => ${safeIdent(words[1])}(${safeIdent(words[2])}.${safeProp(words[3])});`;
    }
    if (mode === 2) {
      return `${safeIdent(words[0])}(${safeIdent(words[1])}).${safeProp(words[2])}("${safeQuotedWord(words[3])}");`;
    }
    return `${safeIdent(words[0])}.${safeProp(words[1])}(${safeIdent(words[2])}, "${safeQuotedWord(words[3])}");`;
  }

  // 5+ words
  const mode = index % 4;
  const w = words;
  if (mode === 0) {
    const mid = w.slice(2, -1).slice(0, 2).map((x) => safeIdent(x));
    const tail = safeQuotedWord(w[w.length - 1]);
    return `${safeIdent(w[0])}.${safeProp(w[1])}(${mid.join(', ')}, "${tail}");`;
  }
  if (mode === 1) {
    const tail = safeQuotedWord(w[w.length - 1]);
    return `${safeIdent(w[0])}(${safeIdent(w[1])}.${safeProp(w[2], 'side')}).${safeProp(w[3], 'for')}("${tail}");`;
  }
  if (mode === 2) {
    return `${safeIdent(w[0])} => ${safeIdent(w[1])}(${safeIdent(w[2])}.${safeProp(w[3], 'vibe')}${w[4] ? `, "${safeQuotedWord(w[w.length - 1])}"` : ''});`;
  }
  return `${safeIdent(w[0])}.${safeProp(w[1])} = ${safeIdent(w[2])}.${safeProp(w[3])}("${safeQuotedWord(w[w.length - 1])}");`;
}

/**
 * Extracts a normalized 20Hz RMS energy envelope from the audio via FFmpeg
 * and finds high-energy vocal/beat segments.
 */
export async function analyzeAudioEnergyEnvelope(
  audioPath: string,
  durationSec: number,
): Promise<VidLirikAudioAnalysis> {
  const sampleRateHz = 20; // 50ms windows
  const pcmRate = 8000;
  const windowSamples = Math.floor(pcmRate / sampleRateHz);

  const ffmpeg = resolveFfmpegPath();
  const { stdout } = await execFileAsync(
    ffmpeg,
    [
      '-v', 'error',
      '-i', audioPath,
      '-t', String(durationSec),
      '-vn',
      '-ac', '1',
      '-ar', String(pcmRate),
      '-f', 's16le',
      'pipe:1',
    ],
    {
      encoding: 'buffer',
      maxBuffer: 12 * 1024 * 1024,
      timeout: 30_000,
    },
  );

  const pcmBuf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
  const totalSamples = Math.floor(pcmBuf.length / 2);
  const rawRms: number[] = [];

  for (let offset = 0; offset < totalSamples; offset += windowSamples) {
    const end = Math.min(totalSamples, offset + windowSamples);
    if (end <= offset) break;
    let sumSq = 0;
    for (let i = offset; i < end; i += 1) {
      const sample = pcmBuf.readInt16LE(i * 2) / 32768;
      sumSq += sample * sample;
    }
    rawRms.push(Math.sqrt(sumSq / (end - offset)));
  }

  const maxRms = rawRms.reduce((m, v) => Math.max(m, v), 0.001);
  const sorted = [...rawRms].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)] || maxRms;
  const normBase = Math.max(0.01, p95);

  const energyEnvelope = rawRms.map((v) => Math.min(1, Math.max(0, v / normBase)));

  // Smooth mildly for pleasing visual beat response
  for (let i = 1; i < energyEnvelope.length - 1; i += 1) {
    energyEnvelope[i] =
      energyEnvelope[i - 1] * 0.2 + energyEnvelope[i] * 0.6 + energyEnvelope[i + 1] * 0.2;
  }

  // Detect active vocal/beat intervals
  const activeSegments: Array<{ startSec: number; endSec: number; energy: number }> = [];
  const threshold = 0.24;
  let segStart = -1;
  let segSum = 0;
  let segCount = 0;

  for (let i = 0; i < energyEnvelope.length; i += 1) {
    const e = energyEnvelope[i];
    if (e >= threshold) {
      if (segStart < 0) {
        segStart = i;
        segSum = e;
        segCount = 1;
      } else {
        segSum += e;
        segCount += 1;
      }
    } else if (segStart >= 0) {
      const dur = (i - segStart) / sampleRateHz;
      if (dur >= 0.45) {
        activeSegments.push({
          startSec: Number((segStart / sampleRateHz).toFixed(2)),
          endSec: Number((i / sampleRateHz).toFixed(2)),
          energy: Number((segSum / Math.max(1, segCount)).toFixed(2)),
        });
      }
      segStart = -1;
      segSum = 0;
      segCount = 0;
    }
  }
  if (segStart >= 0) {
    const dur = (energyEnvelope.length - segStart) / sampleRateHz;
    if (dur >= 0.45) {
      activeSegments.push({
        startSec: Number((segStart / sampleRateHz).toFixed(2)),
        endSec: Number((energyEnvelope.length / sampleRateHz).toFixed(2)),
        energy: Number((segSum / Math.max(1, segCount)).toFixed(2)),
      });
    }
  }

  return {
    durationSec,
    sampleRateHz,
    energyEnvelope,
    activeSegments,
  };
}

export interface LeadingAudioStartInfo {
  audioSignalStartSec: number;
  vocalBandStartSec: number;
}

/**
 * Scans up to the first 60s of the FULL raw audio (before trimming) using FFmpeg
 * to detect:
 *  - audioSignalStartSec: end of leading dead-air / near-silence
 *  - vocalBandStartSec:   onset of sustained energy in the 300Hz–3000Hz vocal band
 */
export async function detectLeadingAudioStart(
  rawAudioPath: string,
  fullDurationSec: number,
): Promise<LeadingAudioStartInfo> {
  const scanSec = Math.max(2, Math.min(60, fullDurationSec));
  const sampleRateHz = 20; // 50ms windows
  const pcmRate = 8000;
  const windowSamples = Math.floor(pcmRate / sampleRateHz);
  const ffmpeg = resolveFfmpegPath();

  const readRmsEnvelope = async (filterArgs: string[]): Promise<number[]> => {
    const { stdout } = await execFileAsync(
      ffmpeg,
      [
        '-v', 'error',
        '-i', rawAudioPath,
        '-t', scanSec.toFixed(2),
        '-vn',
        ...filterArgs,
        '-ac', '1',
        '-ar', String(pcmRate),
        '-f', 's16le',
        'pipe:1',
      ],
      {
        encoding: 'buffer',
        maxBuffer: 8 * 1024 * 1024,
        timeout: 20_000,
      },
    );
    const pcmBuf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
    const totalSamples = Math.floor(pcmBuf.length / 2);
    const rms: number[] = [];
    for (let offset = 0; offset < totalSamples; offset += windowSamples) {
      const end = Math.min(totalSamples, offset + windowSamples);
      if (end <= offset) break;
      let sumSq = 0;
      for (let i = offset; i < end; i += 1) {
        const s = pcmBuf.readInt16LE(i * 2) / 32768;
        sumSq += s * s;
      }
      rms.push(Math.sqrt(sumSq / (end - offset)));
    }
    return rms;
  };

  const [fullRms, vocalRms] = await Promise.all([
    readRmsEnvelope([]),
    readRmsEnvelope(['-af', 'highpass=f=300,lowpass=f=3000']),
  ]);

  const percentile = (arr: number[], q: number): number => {
    if (arr.length === 0) return 0;
    const sorted = [...arr].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  };

  const findSustainedOnset = (rms: number[], threshold: number, minBins: number): number => {
    let run = 0;
    for (let i = 0; i < rms.length; i += 1) {
      if (rms[i] >= threshold) {
        run += 1;
        if (run >= minBins) {
          return Number(((i - minBins + 1) / sampleRateHz).toFixed(2));
        }
      } else {
        run = 0;
      }
    }
    return 0;
  };

  const fullP90 = percentile(fullRms, 0.9);
  const vocalP85 = percentile(vocalRms, 0.85);
  const audioSignalStartSec = findSustainedOnset(
    fullRms,
    Math.max(0.008, fullP90 * 0.045),
    3, // 150ms sustained signal
  );
  const vocalBandStartSec = findSustainedOnset(
    vocalRms,
    Math.max(0.015, vocalP85 * 0.22),
    6, // 300ms sustained vocal-band energy
  );

  return { audioSignalStartSec, vocalBandStartSec };
}

function computeLyricStartAlignmentOffset(params: {
  fullAudioDurationSec: number;
  lrcDurationSec: number;
  firstLrcSec: number;
  leadingStart?: LeadingAudioStartInfo;
}): {
  appliedOffsetSec: number;
  reason: 'aligned' | 'dead-air' | 'mv-intro' | 'intro-detected' | 'trimmed-start';
} {
  const lead = params.leadingStart;
  if (!lead) return { appliedOffsetSec: 0, reason: 'aligned' };

  const audioSig = lead.audioSignalStartSec;
  const vocalSig = lead.vocalBandStartSec;
  const firstLrc = params.firstLrcSec;
  const hasDur = params.lrcDurationSec > 30 && params.fullAudioDurationSec > 30;
  const signedDiff = hasDur ? params.fullAudioDurationSec - params.lrcDurationSec : 0;

  // 1. Hard physical check: lyrics can never start inside leading dead air/silence
  if (audioSig >= 0.45 && firstLrc < audioSig - 0.1) {
    const shift = Math.min(35, Math.max(0, audioSig - Math.max(0, firstLrc) + 0.1));
    if (shift >= 0.35) {
      return { appliedOffsetSec: Number(shift.toFixed(2)), reason: 'dead-air' };
    }
  }

  // 2. Audio is longer than LRCLIB track (likely MV intro / added silence before song)
  if (hasDur && signedDiff >= 2.0 && signedDiff <= 60) {
    // 2a. Leading dead silence matches the extra duration closely
    if (audioSig >= 0.6 && Math.abs(audioSig - signedDiff) <= 3.5) {
      return { appliedOffsetSec: Number(audioSig.toFixed(2)), reason: 'dead-air' };
    }
    // 2b. Sustained vocal-band entry lags behind firstLrc by ~signedDiff
    const vocalShift = vocalSig - firstLrc;
    if (vocalSig >= 1.2 && vocalShift >= 1.0 && Math.abs(vocalShift - signedDiff) <= 5.0) {
      return { appliedOffsetSec: Number(Math.min(45, signedDiff).toFixed(2)), reason: 'mv-intro' };
    }
    // 2c. Strong intro detected on tracks whose LRC starts right at the beginning
    if (signedDiff >= 4.0 && firstLrc <= 5.0 && vocalSig >= Math.max(2.0, signedDiff * 0.55)) {
      const bounded = Math.min(signedDiff + 2, Math.max(0, vocalShift));
      if (bounded >= 1.2) {
        return { appliedOffsetSec: Number(bounded.toFixed(2)), reason: 'intro-detected' };
      }
    }
  }

  // 3. Audio is shorter than LRCLIB track (leading silence trimmed on upload)
  if (hasDur && signedDiff <= -2.0 && signedDiff >= -25) {
    if (audioSig <= 0.3 && firstLrc >= 1.0 && vocalSig <= firstLrc - 1.2) {
      const negShift = -Math.min(Math.abs(signedDiff), firstLrc - 0.25);
      if (negShift <= -0.8) {
        return { appliedOffsetSec: Number(negShift.toFixed(2)), reason: 'trimmed-start' };
      }
    }
  }

  return { appliedOffsetSec: 0, reason: 'aligned' };
}

/**
 * Aligns user-supplied lyric lines across the real audio duration using word count
 * weights and soft snapping to quiet/onset gaps in the audio energy envelope.
 */
export function alignManualLyricsToAudio(
  rawLines: string[],
  analysis: VidLirikAudioAnalysis,
  metaTitle: string,
): VidLirikPlan {
  const cleanedLines = rawLines
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 120);

  if (cleanedLines.length === 0) {
    throw new Error('Teks lirik tidak boleh kosong.');
  }

  const totalDur = Math.max(4, analysis.durationSec);
  const firstActive = analysis.activeSegments[0]?.startSec ?? 0.55;
  const lastActive =
    analysis.activeSegments[analysis.activeSegments.length - 1]?.endSec ?? totalDur - 0.6;
  const startOffset = Math.min(Math.max(0.45, firstActive), Math.min(1.6, totalDur * 0.14));
  const endLimit = Math.max(startOffset + 2.5, Math.min(totalDur - 0.55, Math.max(lastActive, totalDur - 1.0)));
  const usableSpan = endLimit - startOffset;

  const weights = cleanedLines.map((l) => Math.max(2, l.split(/\s+/).length + l.length * 0.08));
  const weightSum = weights.reduce((a, b) => a + b, 0);

  const lines: VidLirikLine[] = [];
  let cursor = startOffset;

  for (let i = 0; i < cleanedLines.length; i += 1) {
    const share = (weights[i] / weightSum) * usableSpan;
    const isLast = i === cleanedLines.length - 1;
    // Leave a tiny breathing pause between lines so the camera smoothly pulls back like the reference!
    const pauseGap = isLast ? 0 : Math.min(0.48, Math.max(0.22, share * 0.14));
    const typingDur = Math.max(0.75, share - pauseGap);

    const startSec = Number(cursor.toFixed(2));
    const endSec = Number(Math.min(endLimit, cursor + typingDur).toFixed(2));

    lines.push({
      startSec,
      endSec: Math.max(startSec + 0.5, endSec),
      lyricText: cleanedLines[i],
      codeLine: formatLyricLineToCode(cleanedLines[i], i),
    });

    cursor += share;
  }

  const slug = sanitizeSlug(metaTitle || cleanedLines[0]);
  return {
    songTitle: (metaTitle || cleanedLines[0]).slice(0, 60),
    slug,
    fnName: slug,
    comment: 'Chorus vocal progression - synced to beat',
    lines,
    source: 'manual',
  };
}

export interface LrcLibTrackResult {
  id?: number;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

interface ParsedLrcLine {
  timeSec: number;
  text: string;
}

export function parseDurationTextToSec(text?: string | null): number | null {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const parts = raw.split(':').map((p) => Number(p.trim()));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 1 && parts[0] > 0) return parts[0];
  return null;
}

const MATCH_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'feat', 'ft', 'prod', 'by',
  'official', 'music', 'video', 'audio', 'lyric', 'lyrics', 'lirik', 'lagu',
  'mv', 'clip', 'hd', '4k', 'full', 'album', 'visualizer', 'original', 'ver', 'version',
  'topic', 'channel', 'release', 'vevo',
]);

const VERSION_TAGS: Array<{ key: string; pattern: RegExp }> = [
  { key: 'mv', pattern: /\bofficial\s+music\s+video\b|\bmusic\s+video\b|\bmv\b/i },
  { key: 'lyric', pattern: /\bofficial\s+lyric\s+video\b|\blyric\s+video\b/i },
  { key: 'live', pattern: /\blive\b|\bkonser\b|\bconcert\b/i },
  { key: 'remix', pattern: /\bremix\b|\brmx\b|\bjedag\s*jedug\b|\bjj\b|\bfvnky\b/i },
  { key: 'dj', pattern: /\bdj\b|\bmengkane\b|\bbass\b/i },
  { key: 'cover', pattern: /\bcover\b|\bcovered\b/i },
  { key: 'koplo', pattern: /\bkoplo\b|\bdangdut\b/i },
  { key: 'acoustic', pattern: /\bacoustic\b|\bakustik\b/i },
  { key: 'slowed', pattern: /\bslowed\b|\breverb\b/i },
  { key: 'spedup', pattern: /\bsped\s*up\b|\bspeed\s*up\b|\bnightcore\b/i },
  { key: 'karaoke', pattern: /\bkaraoke\b|\binstrumental\b|\bminus\s*one\b/i },
  { key: 'parody', pattern: /\bparody\b|\bparodi\b/i },
];

const UNWANTED_ALT_VERSIONS = new Set([
  'live', 'remix', 'dj', 'cover', 'koplo', 'acoustic', 'slowed', 'spedup', 'karaoke', 'parody',
]);

function extractVersionTags(text: string): Set<string> {
  const tags = new Set<string>();
  const s = String(text || '');
  for (const def of VERSION_TAGS) {
    if (def.pattern.test(s)) tags.add(def.key);
  }
  return tags;
}

function normalizeMatchTokens(raw: string): string[] {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 2 && !MATCH_STOP_WORDS.has(tok));
}

function normalizeMatchPhrase(raw: string): string {
  return normalizeMatchTokens(cleanTitleForLrcLib(raw)).join(' ');
}

function extractNumbersInTitle(raw: string): Set<string> {
  const matches = cleanTitleForLrcLib(raw).match(/\b\d+\b/g) || [];
  return new Set(matches);
}

function cleanTitleForLrcLib(raw: string): string {
  return String(raw || '')
    .replace(/[#@][^\s]+/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*(?:official|video|audio|lyric|lirik|mv|clip|hd|4k|live|remix|cover|karaoke|ver\.?|version|visualizer|feat\.?|ft\.?|prod\.?)[^)]*\)/gi, ' ')
    .replace(/\|.*$/g, ' ')
    .replace(/\b(?:official\s+music\s+video|official\s+video|official\s+audio|music\s+video|lyric\s+video|lyrics?|lirik\s+lagu|lirik|visualizer|karaoke|instrumental|audio\s+only|full\s+album|original|hd|4k)\b/gi, ' ')
    .replace(/[()]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[-–—|:\s]+|[-–—|:\s]+$/g, '')
    .trim();
}

function extractArtistAndTitle(rawTitle: string, channelHint?: string): { artist: string; title: string } {
  const cleaned = cleanTitleForLrcLib(rawTitle);
  const parts = cleaned.split(/\s+[-–—]\s+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const cleanChannel = cleanTitleForLrcLib(channelHint || '').toLowerCase();
    const p0Low = parts[0].toLowerCase();
    const p1Low = parts[1].toLowerCase();
    // Handle reversed "Song Title - Artist" YouTube uploads when channel matches the second segment
    if (cleanChannel && p1Low.length >= 3 && cleanChannel.includes(p1Low) && !cleanChannel.includes(p0Low)) {
      return { artist: parts[1], title: parts[0] };
    }
    return { artist: parts[0], title: parts.slice(1).join(' ') };
  }
  return {
    artist: cleanTitleForLrcLib(channelHint || ''),
    title: cleaned,
  };
}

function buildLrcLibSearchQueries(
  searchQueryHint: string | undefined,
  metaTitle: string,
  artistHint?: string,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (val?: string) => {
    const clean = cleanTitleForLrcLib(val || '').slice(0, 80);
    if (!clean || clean.length < 2) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  push(searchQueryHint);
  const parsed = extractArtistAndTitle(metaTitle, artistHint);
  if (parsed.artist && parsed.title) {
    push(`${parsed.artist} ${parsed.title}`);
  }
  push(metaTitle);
  if (parsed.title && parsed.title !== metaTitle) {
    push(parsed.title);
  }

  return out;
}

function parseLrcSyncedLyrics(syncedLrc: string): ParsedLrcLine[] {
  const entries: ParsedLrcLine[] = [];
  const lines = String(syncedLrc || '').split(/\r?\n/);

  // Respect standard LRC [offset:+/-ms] tag (positive offset shifts lyrics earlier)
  let offsetSec = 0;
  for (const rawLine of lines) {
    const om = rawLine.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]/i);
    if (om) {
      const ms = Number(om[1]);
      if (Number.isFinite(ms) && Math.abs(ms) <= 30_000) {
        offsetSec = ms / 1000;
      }
    }
  }

  for (const rawLine of lines) {
    const tags = [...rawLine.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    if (tags.length === 0) continue;

    const text = rawLine
      .replace(/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/g, '')
      .replace(/[♪♫]+/g, '')
      .trim();
    if (!text) continue;

    for (const tag of tags) {
      const mins = Number(tag[1]);
      const secs = Number(tag[2]);
      const fracRaw = tag[3] || '0';
      const frac = Number(fracRaw) / (fracRaw.length === 3 ? 1000 : fracRaw.length === 2 ? 100 : 10);
      if (!Number.isFinite(mins) || !Number.isFinite(secs) || !Number.isFinite(frac)) continue;
      const adjusted = Math.max(0, mins * 60 + secs + frac - offsetSec);
      entries.push({ timeSec: adjusted, text });
    }
  }

  entries.sort((a, b) => a.timeSec - b.timeSec);
  const deduped: ParsedLrcLine[] = [];
  for (const entry of entries) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.timeSec - entry.timeSec) < 0.08 && prev.text === entry.text) {
      continue;
    }
    deduped.push(entry);
  }
  return deduped;
}

function extractPlainLines(text: string): string[] {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/g, '').replace(/[♪♫]+/g, '').trim())
    .filter((l) => l.length > 0 && !/^\[(ar|ti|al|by|offset|length|re|ve):/i.test(l));
}

function tokenOverlapRatio(queryTokens: string[], targetSet: Set<string>): number {
  if (queryTokens.length === 0 || targetSet.size === 0) return 0;
  let hits = 0;
  for (const t of queryTokens) {
    if (targetSet.has(t)) hits += 1;
  }
  return hits / queryTokens.length;
}

function scoreLrcLibCandidate(
  item: LrcLibTrackResult,
  opts: {
    fullAudioDurationSec: number;
    queryText: string;
    rawMetaTitle?: string;
    artistHint?: string;
  },
): number {
  if (item.instrumental) return -1000;
  const parsedSynced = item.syncedLyrics ? parseLrcSyncedLyrics(item.syncedLyrics) : [];
  const hasGoodSynced = parsedSynced.length >= 4;
  const hasPlain = Boolean(item.plainLyrics && item.plainLyrics.trim().length > 20);
  let score = 0;
  if (hasGoodSynced) score += 110;
  else if (hasPlain || parsedSynced.length > 0) score += 35;
  else return -1000;

  const trackRaw = String(item.trackName || '');
  const artistRaw = String(item.artistName || '');
  const trackTokens = normalizeMatchTokens(cleanTitleForLrcLib(trackRaw));
  const artistTokens = normalizeMatchTokens(artistRaw);
  const combinedSet = new Set([...trackTokens, ...artistTokens]);
  const trackSet = new Set(trackTokens);

  const queryMeta = extractArtistAndTitle(opts.rawMetaTitle || opts.queryText, opts.artistHint);
  const queryAllTokens = normalizeMatchTokens(cleanTitleForLrcLib(opts.queryText));
  const expectedTitleTokens = normalizeMatchTokens(queryMeta.title || opts.queryText);
  const expectedArtistTokens = normalizeMatchTokens(opts.artistHint || queryMeta.artist);

  // 1. Title matching (prevents unrelated tracks or sequels like "Song 2")
  const normTrackPhrase = normalizeMatchPhrase(trackRaw);
  const normExpectedTitle = normalizeMatchPhrase(queryMeta.title || opts.queryText);
  if (normTrackPhrase && normExpectedTitle && normTrackPhrase === normExpectedTitle) {
    score += 70;
  } else {
    const titleHitRatio = tokenOverlapRatio(expectedTitleTokens, trackSet);
    const allHitRatio = tokenOverlapRatio(queryAllTokens, combinedSet);
    if (titleHitRatio >= 0.99) score += 50;
    else if (titleHitRatio >= 0.6) score += Math.round(titleHitRatio * 40);
    else if (allHitRatio >= 0.6) score += Math.round(allHitRatio * 32);
    else if (titleHitRatio === 0 && allHitRatio < 0.35) score -= 90;
  }

  // Penalize sequels/numbered variants (e.g., "Anak Lanang 2") when query didn't specify that number
  const expectedNums = extractNumbersInTitle(`${opts.queryText} ${opts.rawMetaTitle || ''}`);
  const trackNums = extractNumbersInTitle(trackRaw);
  for (const num of trackNums) {
    if (!expectedNums.has(num)) score -= 50;
  }

  // 2. Artist matching (prevents cover/wrong-artist entries like Fanny / Silvy Kumalasari)
  if (expectedArtistTokens.length > 0 && artistTokens.length > 0) {
    const artistSet = new Set(artistTokens);
    const artistHit = tokenOverlapRatio(expectedArtistTokens, artistSet);
    if (artistHit >= 0.8) score += 50;
    else if (artistHit >= 0.4) score += 28;
    else if (artistRaw.toLowerCase().includes(queryMeta.artist.toLowerCase()) && queryMeta.artist.length >= 3) {
      score += 40;
    } else if (!expectedTitleTokens.some((t) => artistSet.has(t))) {
      score -= 35;
    }
  }

  // 3. Version-tag matching (e.g., Official Music Video vs Official Lyric Video vs Studio Audio)
  const wantedTags = extractVersionTags(`${opts.queryText} ${opts.rawMetaTitle || ''}`);
  const candTags = extractVersionTags(`${trackRaw} ${item.albumName || ''}`);
  if (wantedTags.has('mv')) {
    if (candTags.has('mv')) score += 55;
    if (candTags.has('lyric')) score -= 35;
  } else if (wantedTags.has('lyric')) {
    if (candTags.has('lyric')) score += 55;
    if (candTags.has('mv')) score -= 30;
  } else {
    // Plain/topic/studio audio prefers clean studio LRCLIB entries without MV/lyric-video offsets
    if (candTags.has('mv')) score -= 20;
    if (candTags.has('lyric')) score -= 25;
  }
  for (const alt of UNWANTED_ALT_VERSIONS) {
    if (candTags.has(alt) && !wantedTags.has(alt)) score -= 55;
    if (candTags.has(alt) && wantedTags.has(alt)) score += 35;
  }

  // Penalize scraped/unofficial LRCLIB entries (e.g. album "null" or "21 jt x ditonton")
  const albumRaw = String(item.albumName || '').trim();
  if (!albumRaw || /^null$/i.test(albumRaw) || /\b(?:views?|x\s*ditonton|youtube)\b/i.test(albumRaw)) {
    score -= 35;
  } else {
    score += 12;
  }

  // 4. Duration closeness against the real audio length
  const dur = Number(item.duration || 0);
  if (dur > 0 && dur < 30) {
    score -= 120;
  } else if (opts.fullAudioDurationSec > 45 && dur > 30) {
    const diff = Math.abs(dur - opts.fullAudioDurationSec);
    if (diff <= 2) score += 85;
    else if (diff <= 5) score += 60;
    else if (diff <= 10) score += 35;
    else if (diff <= 18) score += 10;
    else if (diff > 60) score -= 80;
    else if (diff > 25) score -= 40;
  }

  return score;
}

export async function searchLrcLibTracks(params: {
  searchQueryHint?: string;
  metaTitle?: string;
  artistHint?: string;
}): Promise<{ tracks: LrcLibTrackResult[]; queries: string[]; lastError: string | null }> {
  const queries = buildLrcLibSearchQueries(
    params.searchQueryHint,
    params.metaTitle || params.searchQueryHint || '',
    params.artistHint,
  );
  const byId = new Map<string, LrcLibTrackResult>();
  let lastError: string | null = null;

  for (const query of queries.slice(0, 3)) {
    try {
      const resp = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(query)}`, {
        signal: AbortSignal.timeout(9_000),
        headers: {
          'User-Agent': LRCLIB_USER_AGENT,
          Accept: 'application/json',
        },
      });
      if (!resp.ok) {
        lastError = `LRCLIB HTTP ${resp.status}`;
        continue;
      }
      const list = (await resp.json()) as LrcLibTrackResult[];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (!item || item.instrumental) continue;
        const key = item.id
          ? `id:${item.id}`
          : `${item.artistName || ''}|${item.trackName || ''}|${item.duration || 0}`;
        if (!byId.has(key)) byId.set(key, item);
      }
      // If we already found plenty of synced matches for the exact query, avoid unnecessary extra calls
      const syncedGood = [...byId.values()].filter(
        (t) => Number(t.duration || 0) >= 45 && t.syncedLyrics && t.syncedLyrics.trim().length > 40,
      );
      if (syncedGood.length >= 6) break;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  return { tracks: [...byId.values()], queries, lastError };
}

export interface SyncableYoutubeCandidate {
  title: string;
  channel: string;
  durationText: string;
  youtubeUrl: string;
  viewsText?: string;
}

/**
 * Ranks YouTube audio candidates together with LRCLIB synced tracks so the downloaded
 * audio and the .lrc timestamps match the exact same version & duration (avoiding MV intros,
 * covers, remixes, live versions, or DJ uploads).
 */
export function pickBestYoutubeSyncCandidates<T extends SyncableYoutubeCandidate>(params: {
  ytCandidates: T[];
  lrcTracks: LrcLibTrackResult[];
  userQuery: string;
}): Array<{ candidate: T; preferredLrcTrack: LrcLibTrackResult | null; score: number }> {
  const queryTags = extractVersionTags(params.userQuery);
  const queryTokens = normalizeMatchTokens(params.userQuery);
  const queryNums = extractNumbersInTitle(params.userQuery);

  const syncedLrcTracks = params.lrcTracks.filter(
    (t) => !t.instrumental && Number(t.duration || 0) >= 45 && t.syncedLyrics && parseLrcSyncedLyrics(t.syncedLyrics).length >= 4,
  );
  const poolLrc = syncedLrcTracks.length > 0 ? syncedLrcTracks : params.lrcTracks.filter((t) => !t.instrumental && Number(t.duration || 0) >= 45);

  const scored = params.ytCandidates.map((cand) => {
    const ytDur = parseDurationTextToSec(cand.durationText);
    const ytTags = extractVersionTags(cand.title);
    const ytCombined = `${cand.title} ${cand.channel}`;
    const ytTokens = new Set(normalizeMatchTokens(ytCombined));

    let baseScore = 0;

    // 1. Reject long compilations/mixes (> 10 min) unless user asked
    if (ytDur && ytDur > 600) baseScore -= 200;
    else if (ytDur && ytDur < 45) baseScore -= 120;

    // 2. Title token overlap with user's query
    const qOverlap = tokenOverlapRatio(queryTokens, ytTokens);
    baseScore += Math.round(qOverlap * 70);
    if (qOverlap < 0.35) baseScore -= 80;

    // 3. Reject unwanted sequels (e.g. "Anak Lanang 2")
    const ytNums = extractNumbersInTitle(cand.title);
    for (const num of ytNums) {
      if (!queryNums.has(num)) baseScore -= 65;
    }

    // 4. Penalize unwanted alt versions (DJ/Remix/Cover/Live/Koplo/Karaoke/Slowed)
    for (const alt of UNWANTED_ALT_VERSIONS) {
      if (ytTags.has(alt) && !queryTags.has(alt)) baseScore -= 75;
      if (ytTags.has(alt) && queryTags.has(alt)) baseScore += 35;
    }

    // Prefer clean studio/topic audio uploads over Music Videos (which often have un-timed intros/skits)
    const isTopic = /\btopic\b/i.test(cand.channel);
    const isCleanAudioTitle = !ytTags.has('mv') && !ytTags.has('lyric') && !UNWANTED_ALT_VERSIONS.has([...ytTags][0] || '');
    if (isTopic) baseScore += 35;
    if (isCleanAudioTitle && !queryTags.has('mv') && !queryTags.has('lyric')) baseScore += 28;
    if (ytTags.has('mv') && !queryTags.has('mv')) baseScore -= 28;
    if (ytTags.has('lyric') && !queryTags.has('lyric')) baseScore -= 18;

    // 5. Find the best matching LRCLIB track for THIS YouTube candidate
    let bestLrc: LrcLibTrackResult | null = null;
    let bestPairScore = baseScore - 20;

    for (const lrc of poolLrc) {
      const lrcScore = scoreLrcLibCandidate(lrc, {
        fullAudioDurationSec: ytDur || 0,
        queryText: params.userQuery,
        rawMetaTitle: cand.title,
        artistHint: cand.channel,
      });

      // Strongly require artist agreement between the YouTube audio and the LRCLIB track
      const lrcArtistTokens = normalizeMatchTokens(lrc.artistName || '');
      const artistOverlap = lrcArtistTokens.length > 0 ? tokenOverlapRatio(lrcArtistTokens, ytTokens) : 0;
      let artistPairScore = 0;
      if (lrcArtistTokens.length > 0) {
        if (artistOverlap >= 0.6) artistPairScore += 65;
        else if (artistOverlap >= 0.3) artistPairScore += 20;
        else artistPairScore -= 110;
      }

      const lrcDur = Number(lrc.duration || 0);
      let pairBonus = 0;
      if (ytDur && lrcDur >= 45) {
        const diff = Math.abs(ytDur - lrcDur);
        if (diff <= 2) pairBonus += 125;
        else if (diff <= 4) pairBonus += 95;
        else if (diff <= 8) pairBonus += 50;
        else if (diff <= 15) pairBonus += 15;
        else if (diff > 60) pairBonus -= 95;
        else if (diff > 25) pairBonus -= 45;
      }
      if (lrc.syncedLyrics && parseLrcSyncedLyrics(lrc.syncedLyrics).length >= 4) {
        pairBonus += 45;
      }

      const total = baseScore + lrcScore + pairBonus + artistPairScore;
      if (total > bestPairScore) {
        bestPairScore = total;
        bestLrc = lrc;
      }
    }

    return { candidate: cand, preferredLrcTrack: bestLrc, score: bestPairScore };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored;
}

/**
 * Fetches free, synced (.lrc) or plain lyrics from LRCLIB (https://lrclib.net)
 * without requiring any AI API key, with strict title/artist/version/duration matching.
 */
async function fetchLyricsPlanFromLrcLib(params: {
  searchQueryHint?: string;
  metaTitle: string;
  artistHint?: string;
  preferredLrcLibId?: number;
  preloadedTracks?: LrcLibTrackResult[];
  leadingAudioStart?: LeadingAudioStartInfo;
  fullAudioDurationSec: number;
  trimStartSec: number;
  targetDurationSec: number;
  analysis: VidLirikAudioAnalysis;
}): Promise<VidLirikPlan> {
  let tracks: LrcLibTrackResult[] = [];
  let queries: string[] = [];
  let lastNetworkErr: string | null = null;

  if (params.preloadedTracks && params.preloadedTracks.length > 0) {
    tracks = params.preloadedTracks;
    queries = buildLrcLibSearchQueries(params.searchQueryHint, params.metaTitle, params.artistHint);
  } else {
    const res = await searchLrcLibTracks({
      searchQueryHint: params.searchQueryHint,
      metaTitle: params.metaTitle,
      artistHint: params.artistHint,
    });
    tracks = res.tracks;
    queries = res.queries;
    lastNetworkErr = res.lastError;
  }

  if (queries.length === 0) {
    throw new Error(
      'Judul lagu tidak terbaca untuk dicari di LRCLIB. Kirim lirik manual dengan format: *.vidlirik <judul/link yt> | baris 1 / baris 2*',
    );
  }

  if (tracks.length === 0) {
    const suffix = lastNetworkErr ? ` (${lastNetworkErr.slice(0, 80)})` : '';
    throw new Error(
      `Lirik "${queries[0]}" tidak ditemukan di LRCLIB${suffix}. Tambahkan lirik manual: *.vidlirik <judul/link yt> | baris 1 / baris 2*`,
    );
  }

  const queryForScoring = params.searchQueryHint || params.metaTitle;
  let bestTrack: LrcLibTrackResult | null = null;
  let bestScore = -9999;

  for (const item of tracks) {
    let s = scoreLrcLibCandidate(item, {
      fullAudioDurationSec: params.fullAudioDurationSec,
      queryText: queryForScoring,
      rawMetaTitle: params.metaTitle,
      artistHint: params.artistHint,
    });
    if (params.preferredLrcLibId && item.id === params.preferredLrcLibId) {
      const dur = Number(item.duration || 0);
      const diff = dur > 0 ? Math.abs(dur - params.fullAudioDurationSec) : 999;
      if (diff <= 10 || params.fullAudioDurationSec < 75) {
        s += 90;
      }
    }
    if (s > bestScore) {
      bestScore = s;
      bestTrack = item;
    }
  }

  if (!bestTrack || bestScore < -200) {
    throw new Error(
      `Tidak ditemukan lirik yang cocok untuk "${queries[0]}" di LRCLIB. Tambahkan lirik manual: *.vidlirik <judul/link yt> | baris 1 / baris 2*`,
    );
  }

  const displayTitle = [bestTrack.artistName, bestTrack.trackName]
    .filter((v) => v && String(v).trim().length > 0)
    .join(' - ')
    .trim() || params.metaTitle;
  const slug = sanitizeSlug(bestTrack.trackName || params.searchQueryHint || params.metaTitle);
  const clipEndSec = params.trimStartSec + params.targetDurationSec;
  const lrcDuration = Number(bestTrack.duration || 0);
  const durationDiffSec =
    lrcDuration > 30 && params.fullAudioDurationSec > 30
      ? Number(Math.abs(lrcDuration - params.fullAudioDurationSec).toFixed(1))
      : undefined;
  const isShortSnippet =
    params.trimStartSec < 0.5 &&
    params.fullAudioDurationSec < 75 &&
    lrcDuration > params.fullAudioDurationSec + 30;

  // 1. Prefer exact timestamped synced LRC sliced cleanly to the audio window (zero domino drift)
  if (bestTrack.syncedLyrics && !isShortSnippet) {
    const parsedRaw = parseLrcSyncedLyrics(bestTrack.syncedLyrics);
    if (parsedRaw.length > 0) {
      // Compare detected full-audio start vs raw LRC first-line start and auto-shift if needed
      const firstLyricRawSec = Number(parsedRaw[0].timeSec.toFixed(2));
      const { appliedOffsetSec, reason: offsetReason } = computeLyricStartAlignmentOffset({
        fullAudioDurationSec: params.fullAudioDurationSec,
        lrcDurationSec: lrcDuration,
        firstLrcSec: firstLyricRawSec,
        leadingStart: params.leadingAudioStart,
      });
      const parsedAll =
        Math.abs(appliedOffsetSec) >= 0.05
          ? parsedRaw.map((line) => ({
              ...line,
              timeSec: Math.max(0, line.timeSec + appliedOffsetSec),
            }))
          : parsedRaw;
      const firstLyricAlignedSec = Number(parsedAll[0].timeSec.toFixed(2));

      // Include a carry-in line if it started shortly before trimStartSec and is still being sung
      const windowLines: ParsedLrcLine[] = [];
      for (let i = 0; i < parsedAll.length; i += 1) {
        const line = parsedAll[i];
        const nextLine = parsedAll[i + 1];
        const isCarryIn =
          line.timeSec < params.trimStartSec - 0.15 &&
          line.timeSec >= params.trimStartSec - 1.6 &&
          (!nextLine || nextLine.timeSec > params.trimStartSec + 0.55);
        const isInWindow =
          line.timeSec >= params.trimStartSec - 0.15 && line.timeSec <= clipEndSec - 0.2;
        if (isCarryIn || isInWindow) {
          windowLines.push(line);
        }
      }

      if (windowLines.length > 0) {
        const normalized: VidLirikLine[] = [];
        for (let i = 0; i < windowLines.length && i < 160; i += 1) {
          const item = windowLines[i];
          const nextItem = windowLines[i + 1];
          const rawStart = Math.max(0.08, item.timeSec - params.trimStartSec);
          const prevEnd = normalized.length > 0 ? normalized[normalized.length - 1].endSec : 0;

          // Anchor directly to LRC timestamp — only nudge forward to avoid overlapping the prior line
          const startSec = Math.max(
            normalized.length === 0 ? 0.08 : prevEnd + 0.04,
            Math.min(params.targetDurationSec - 0.35, rawStart),
          );
          if (startSec >= params.targetDurationSec - 0.2) break;

          const nextRawStart = nextItem
            ? nextItem.timeSec - params.trimStartSec
            : Math.min(params.targetDurationSec - 0.08, startSec + 4.5);
          const gapToNext = Math.max(0.32, nextRawStart - startSec - 0.06);
          const endSec = Math.max(
            startSec + 0.28,
            Math.min(params.targetDurationSec - 0.08, startSec + gapToNext, startSec + 6.5),
          );

          normalized.push({
            startSec: Number(startSec.toFixed(2)),
            endSec: Number(endSec.toFixed(2)),
            lyricText: item.text.slice(0, 90),
            codeLine: formatLyricLineToCode(item.text, normalized.length),
          });
        }

        if (normalized.length > 0) {
          return {
            songTitle: displayTitle.slice(0, 60),
            slug,
            fnName: slug,
            comment: 'Synced via LRCLIB · no AI required',
            lines: normalized,
            source: 'lrclib',
            matchedDurationSec: lrcDuration > 0 ? lrcDuration : undefined,
            audioDurationSec: Number(params.fullAudioDurationSec.toFixed(1)),
            durationDiffSec,
            audioStartSec: params.leadingAudioStart?.audioSignalStartSec,
            vocalStartSec: params.leadingAudioStart?.vocalBandStartSec,
            firstLyricRawSec,
            firstLyricAlignedSec,
            appliedOffsetSec,
            offsetReason,
          };
        }
      }

      // Inform user clearly if the selected window falls entirely in an instrumental section
      const firstLrc = formatSecLabel(parsedAll[0].timeSec);
      const lastLrc = formatSecLabel(parsedAll[parsedAll.length - 1].timeSec);
      if (params.trimStartSec > 0.5 || parsedAll[0].timeSec > clipEndSec) {
        throw new Error(
          `Tidak ada lirik LRCLIB pada rentang ${formatSecLabel(params.trimStartSec)}–${formatSecLabel(clipEndSec)}. Lirik "${displayTitle}" tersedia di rentang ${firstLrc}–${lastLrc}.`,
        );
      }
    }
  }

  // 2. Fallback: align plain lyrics (or text extracted from synced LRC) using real audio energy envelope
  const plainLines = extractPlainLines(bestTrack.plainLyrics || bestTrack.syncedLyrics || '');
  if (plainLines.length === 0) {
    throw new Error(
      `Lirik "${displayTitle}" kosong di LRCLIB. Kirim lirik manual: *.vidlirik <judul/link yt> | baris 1 / baris 2*`,
    );
  }

  const maxAutoLines = Math.min(100, Math.max(5, Math.round(params.targetDurationSec / 2.8)));
  const selectedPlain = plainLines.slice(0, maxAutoLines);
  const aligned = alignManualLyricsToAudio(selectedPlain, params.analysis, displayTitle);
  return {
    ...aligned,
    slug,
    fnName: slug,
    comment: 'LRCLIB lyrics · beat synced',
    source: 'lrclib-plain',
    matchedDurationSec: lrcDuration > 0 ? lrcDuration : undefined,
    audioDurationSec: Number(params.fullAudioDurationSec.toFixed(1)),
    durationDiffSec,
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Generates the self-contained Antigravity IDE / VS Code 3D motion-graphics HTML stage
 * designed to match the attached reference video:
 * - Dark OLED studio void (#000000) with subtle radial screen glow
 * - Authentic IDE chrome (title bar, activity bar, file explorer, tabs, breadcrumbs, terminal)
 * - Live VS Code Dark+ TypeScript tokenizer with glowing caret & IntelliSense popup
 * - Dynamic 3D perspective camera tracking the typing cursor, zooming in on active lines,
 *   pulling back on pauses, and reacting subtly to the real audio RMS envelope.
 */
function buildIdeMotionHtml(params: {
  plan: VidLirikPlan;
  analysis: VidLirikAudioAnalysis;
  width: number;
  height: number;
}): string {
  const { plan, analysis, width, height } = params;
  const upperStudio = escapeHtml(plan.slug.toUpperCase());
  const safeSlug = escapeHtml(plan.slug);
  const safeFn = escapeHtml(plan.fnName);
  const safeComment = escapeHtml(plan.comment);

  // Embed data safely inside JS script tag (escape closing script tags and line separators)
  const payloadJson = JSON.stringify({
    slug: plan.slug,
    fnName: plan.fnName,
    comment: plan.comment,
    durationSec: analysis.durationSec,
    sampleRateHz: analysis.sampleRateHz,
    energy: analysis.energyEnvelope.map((v) => Number(v.toFixed(3))),
    lines: plan.lines.map((l) => ({
      startSec: l.startSec,
      endSec: l.endSec,
      codeLine: l.codeLine,
    })),
    viewportW: width,
    viewportH: height,
  })
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
  }
  html, body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background: #000000;
    font-family: "JetBrains Mono", "DejaVu Sans Mono", "Liberation Mono", monospace;
    -webkit-font-smoothing: antialiased;
    color: #d4d4d4;
  }

  /* Pitch black darkroom stage with 3D camera perspective */
  .stage {
    position: relative;
    width: ${width}px;
    height: ${height}px;
    background: #000000;
    overflow: hidden;
    perspective: 1120px;
    perspective-origin: 50% 48%;
  }

  /* Soft atmospheric light leaking from OLED screen into dark room */
  .room-glow {
    position: absolute;
    inset: -120px;
    pointer-events: none;
    background:
      radial-gradient(ellipse 60% 42% at 50% 47%, rgba(160, 200, 255, 0.12), rgba(70, 110, 175, 0.04) 48%, transparent 74%),
      radial-gradient(ellipse 40% 24% at 52% 48%, rgba(125, 240, 200, 0.07), transparent 72%);
    opacity: 0.72;
    transform: translateZ(-60px);
  }

  /* 3D Camera Rig wrapping the virtual 1120x740 monitor */
  .camera-rig {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 1120px;
    height: 740px;
    margin-left: -560px;
    margin-top: -370px;
    transform-style: preserve-3d;
    transform-origin: 50% 50%;
    will-change: transform, opacity;
  }

  /* Monitor Bezel + IDE Window */
  .ide-window {
    position: relative;
    width: 1120px;
    height: 740px;
    display: flex;
    flex-direction: column;
    background: #0a0c10;
    border-radius: 10px;
    border: 1px solid rgba(255, 255, 255, 0.13);
    box-shadow:
      0 35px 110px rgba(0, 0, 0, 0.96),
      0 0 95px rgba(145, 190, 255, 0.11),
      inset 0 1px 0 rgba(255, 255, 255, 0.09);
    overflow: hidden;
  }

  /* Soft curved glass sheen over OLED display */
  .screen-glare {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 40;
    background:
      linear-gradient(126deg, rgba(255,255,255,0.032) 0%, rgba(255,255,255,0.01) 24%, transparent 48%, rgba(120,175,255,0.018) 100%),
      radial-gradient(ellipse 85% 65% at 50% 44%, transparent 56%, rgba(0,0,0,0.42) 100%);
  }

  /* Title bar */
  .titlebar {
    height: 30px;
    flex-shrink: 0;
    background: #0d0f14;
    border-bottom: 1px solid #1b1f27;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 12px;
    font-family: "DejaVu Sans", "Liberation Sans", sans-serif;
    font-size: 11px;
    color: #7d8590;
    letter-spacing: 0.2px;
  }
  .title-dots {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  .dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: #2d333d;
  }
  .dot.r { background: rgba(255, 95, 86, 0.65); }
  .dot.y { background: rgba(255, 189, 46, 0.55); }
  .dot.g { background: rgba(39, 201, 63, 0.55); }
  .title-center {
    color: #8b949e;
    font-size: 11px;
    font-weight: 500;
    letter-spacing: 0.45px;
  }
  .title-center strong {
    color: #c9d1d9;
    font-weight: 600;
  }
  .title-right {
    display: flex;
    align-items: center;
    gap: 10px;
    color: #545d68;
    font-size: 10px;
  }

  /* Middle IDE Body: Activity Bar + Explorer + Editor/Terminal */
  .ide-body {
    flex: 1;
    display: flex;
    min-height: 0;
  }

  /* Left Activity Bar */
  .activity-bar {
    width: 40px;
    flex-shrink: 0;
    background: #0b0d12;
    border-right: 1px solid #181c23;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    padding: 10px 0;
  }
  .act-group {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 16px;
    width: 100%;
  }
  .act-icon {
    position: relative;
    width: 100%;
    height: 26px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #5c6572;
  }
  .act-icon.active {
    color: #e6edf3;
  }
  .act-icon.active::before {
    content: "";
    position: absolute;
    left: 0;
    top: 2px;
    bottom: 2px;
    width: 2px;
    background: #3b82f6;
    box-shadow: 0 0 8px rgba(59, 130, 246, 0.75);
  }

  /* Explorer Sidebar */
  .sidebar {
    width: 158px;
    flex-shrink: 0;
    background: #0c0e13;
    border-right: 1px solid #181c23;
    font-family: "DejaVu Sans", "Liberation Sans", sans-serif;
    font-size: 11px;
    color: #8b949e;
    display: flex;
    flex-direction: column;
    padding-top: 8px;
    user-select: none;
  }
  .sidebar-header {
    padding: 2px 12px 8px;
    font-size: 9.5px;
    letter-spacing: 1px;
    color: #636c77;
    font-weight: 600;
  }
  .tree-item {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 21px;
    padding-right: 8px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tree-item.active {
    background: rgba(56, 139, 253, 0.16);
    color: #f0f6fc;
    border-left: 2px solid #3b82f6;
  }
  .indent-0 { padding-left: 10px; }
  .indent-1 { padding-left: 20px; }
  .indent-2 { padding-left: 30px; }
  .badge-ts {
    font-family: "JetBrains Mono", monospace;
    font-size: 8.5px;
    font-weight: 700;
    color: #3178c6;
    min-width: 13px;
  }
  .badge-tsx {
    font-family: "JetBrains Mono", monospace;
    font-size: 8px;
    font-weight: 700;
    color: #38bdf8;
    min-width: 13px;
  }
  .badge-json {
    font-family: "JetBrains Mono", monospace;
    font-size: 8.5px;
    font-weight: 700;
    color: #e5c07b;
    min-width: 13px;
  }
  .badge-env {
    font-family: "JetBrains Mono", monospace;
    font-size: 8.5px;
    font-weight: 700;
    color: #6e7681;
    min-width: 13px;
  }

  /* Main Right Column: Editor + Terminal */
  .main-pane {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    background: #0a0c10;
  }

  /* Tabs */
  .tabs-bar {
    height: 32px;
    flex-shrink: 0;
    display: flex;
    align-items: stretch;
    background: #080a0e;
    border-bottom: 1px solid #181c23;
    font-family: "DejaVu Sans", "Liberation Sans", sans-serif;
    font-size: 11.5px;
  }
  .tab {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 14px;
    color: #6e7681;
    border-right: 1px solid #141820;
    white-space: nowrap;
  }
  .tab.active {
    background: #0d1016;
    color: #f0f6fc;
    border-top: 2px solid #3b82f6;
    box-shadow: inset 0 -1px 0 #0d1016;
  }
  .tab-ts {
    font-family: "JetBrains Mono", monospace;
    font-size: 9px;
    font-weight: 700;
    padding: 1px 3px;
    border-radius: 2px;
    background: #1d4ed8;
    color: #eff6ff;
  }
  .tab-close {
    margin-left: 6px;
    opacity: 0.55;
    font-size: 12px;
  }

  /* Breadcrumb */
  .breadcrumb {
    height: 22px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 0 14px;
    font-family: "DejaVu Sans", "Liberation Sans", sans-serif;
    font-size: 10.5px;
    color: #66707d;
    background: #0b0e14;
    border-bottom: 1px solid rgba(255, 255, 255, 0.03);
  }
  .breadcrumb .sep { color: #3c434d; }
  .breadcrumb .crumb-active { color: #b8c0cc; }
  .breadcrumb .fn-badge { color: #c586c0; font-style: italic; font-weight: 600; }

  /* Code Editor Surface */
  .editor-wrap {
    position: relative;
    flex: 1;
    min-height: 0;
    background:
      radial-gradient(ellipse 68% 58% at 32% 45%, rgba(28, 36, 52, 0.25), transparent 72%),
      #090b0f;
    padding: 18px 0 10px 0;
    overflow: hidden;
  }

  .code-line {
    position: relative;
    display: flex;
    align-items: center;
    height: 27px;
    padding-right: 28px;
    font-size: 18px;
    line-height: 27px;
    letter-spacing: -0.2px;
    white-space: pre;
    font-variant-ligatures: contextual;
  }
  .code-line.active-row {
    background: linear-gradient(90deg, rgba(255, 255, 255, 0.048) 0%, rgba(125, 211, 252, 0.032) 55%, rgba(255, 255, 255, 0.01) 100%);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.055), inset 0 -1px 0 rgba(255, 255, 255, 0.045);
  }
  .ln {
    width: 44px;
    flex-shrink: 0;
    padding-right: 16px;
    text-align: right;
    font-size: 12px;
    color: #464e5a;
    user-select: none;
  }
  .code-line.active-row .ln {
    color: #c9d1d9;
    font-weight: 500;
  }
  .code-content {
    position: relative;
    display: inline-block;
    white-space: pre;
    min-width: 0;
    vertical-align: middle;
  }

  /* Authentic VS Code Dark+ Syntax Colors + Subtle OLED Bloom */
  .tok-str {
    color: #ce9178;
    text-shadow: 0 0 10px rgba(206, 145, 120, 0.28);
  }
  .tok-kw {
    color: #c586c0;
    text-shadow: 0 0 10px rgba(197, 134, 192, 0.30);
  }
  .tok-blue {
    color: #569cd6;
    text-shadow: 0 0 10px rgba(86, 156, 214, 0.28);
  }
  .tok-fn {
    color: #dcdcaa;
    text-shadow: 0 0 11px rgba(220, 220, 170, 0.32);
  }
  .tok-id {
    color: #9cdcfe;
    text-shadow: 0 0 11px rgba(156, 220, 254, 0.28);
  }
  .tok-comment {
    color: #6a9955;
    font-style: italic;
    text-shadow: 0 0 8px rgba(106, 153, 85, 0.22);
  }
  .tok-punc {
    color: #d4d4d4;
  }
  .tok-b0 {
    color: #ffd700;
    text-shadow: 0 0 9px rgba(255, 215, 0, 0.28);
  }
  .tok-b1 {
    color: #da70d6;
    text-shadow: 0 0 9px rgba(218, 112, 214, 0.28);
  }
  .tok-b2 {
    color: #4daafc;
    text-shadow: 0 0 9px rgba(77, 170, 252, 0.28);
  }
  .tok-num {
    color: #b5cea8;
  }

  /* Blinking glowing vertical typing caret */
  .caret {
    display: inline-block;
    width: 2.5px;
    height: 22px;
    margin-left: 1px;
    vertical-align: middle;
    border-radius: 1px;
    background: #a7f3d0;
    box-shadow:
      0 0 8px rgba(110, 231, 183, 0.95),
      0 0 18px rgba(74, 222, 128, 0.65),
      0 0 32px rgba(56, 189, 248, 0.35);
  }
  .caret.off {
    opacity: 0.12;
  }

  /* VS Code IntelliSense autocomplete popup */
  .suggest-box {
    position: absolute;
    display: none;
    width: 174px;
    background: #141922;
    border: 1px solid #303948;
    border-radius: 5px;
    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.78), 0 0 22px rgba(59, 130, 246, 0.15);
    overflow: hidden;
    z-index: 25;
    font-family: "JetBrains Mono", monospace;
    font-size: 11.5px;
  }
  .suggest-row {
    height: 22px;
    padding: 0 8px;
    display: flex;
    align-items: center;
    gap: 8px;
    color: #c9d1d9;
  }
  .suggest-row.sel {
    background: #0d4b82;
    color: #ffffff;
  }
  .sg-ic {
    width: 12px;
    height: 12px;
    border-radius: 2px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 8px;
    font-weight: 700;
    color: #fff;
  }
  .sg-val { background: #2563eb; }
  .sg-ref { background: #7c3aed; }
  .sg-typ { background: #0d9488; }

  /* Bottom Terminal Panel */
  .terminal-panel {
    position: relative;
    height: 170px;
    flex-shrink: 0;
    background: #07080b;
    border-top: 1px solid #1e222a;
    display: flex;
    flex-direction: column;
  }
  .term-tabs {
    height: 30px;
    display: flex;
    align-items: center;
    gap: 20px;
    padding: 0 16px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.04);
    font-family: "DejaVu Sans", "Liberation Sans", sans-serif;
    font-size: 11.5px;
    color: #636c77;
  }
  .term-tab.active {
    color: #e6edf3;
    height: 100%;
    display: flex;
    align-items: center;
    border-bottom: 2px solid #3b82f6;
    font-weight: 500;
  }
  .term-body {
    padding: 12px 16px;
    font-size: 12.5px;
    line-height: 1.56;
    color: #8b949e;
  }
  .term-next {
    color: #f0f6fc;
    font-weight: 600;
  }
  .term-ok {
    color: #4ade80;
    text-shadow: 0 0 8px rgba(74, 222, 128, 0.35);
  }
  .term-spin {
    color: #e5c07b;
  }
  .term-dim {
    color: #6e7681;
  }

  /* Optical lens darkroom vignette over final frame */
  .lens-vignette {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 60;
    background: radial-gradient(ellipse 84% 72% at 50% 48%, transparent 52%, rgba(0, 0, 0, 0.68) 100%);
  }

  .black-fade {
    position: absolute;
    inset: 0;
    background: #000000;
    pointer-events: none;
    z-index: 80;
    opacity: 0;
  }
</style>
</head>
<body>
<div class="stage" id="stage">
  <div class="room-glow" id="roomGlow"></div>

  <div class="camera-rig" id="cameraRig">
    <div class="ide-window">
      <div class="screen-glare"></div>

      <!-- Title Bar -->
      <div class="titlebar">
        <div class="title-dots">
          <span class="dot r"></span>
          <span class="dot y"></span>
          <span class="dot g"></span>
        </div>
        <div class="title-center"><strong>${upperStudio}-LYRICS-STUDIO</strong> · Antigravity IDE · ${safeSlug}.ts</div>
        <div class="title-right">
          <span>UTF-8</span>
          <span>TS</span>
        </div>
      </div>

      <!-- Main IDE Body -->
      <div class="ide-body">
        <!-- Activity Bar -->
        <div class="activity-bar">
          <div class="act-group">
            <div class="act-icon active">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
            </div>
            <div class="act-icon">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            </div>
            <div class="act-icon">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/></svg>
            </div>
            <div class="act-icon">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polygon points="5 3 19 12 5 21 5 3"/></svg>
            </div>
            <div class="act-icon">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>
            </div>
          </div>
          <div class="act-group">
            <div class="act-icon">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.04 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
            </div>
          </div>
        </div>

        <!-- Explorer Sidebar -->
        <div class="sidebar">
          <div class="sidebar-header">EXPLORER</div>
          <div class="tree-item indent-0">▾ app</div>
          <div class="tree-item indent-1">▾ studio</div>
          <div class="tree-item indent-2 active"><span class="badge-ts">TS</span> ${safeSlug}.ts</div>
          <div class="tree-item indent-2"><span class="badge-tsx">TX</span> page.tsx</div>
          <div class="tree-item indent-1">▸ api</div>
          <div class="tree-item indent-0">▸ components</div>
          <div class="tree-item indent-0">▾ lib</div>
          <div class="tree-item indent-1"><span class="badge-ts">TS</span> timing.ts</div>
          <div class="tree-item indent-1"><span class="badge-ts">TS</span> useAudioSync.ts</div>
          <div class="tree-item indent-0"><span class="badge-json">{}</span> package.json</div>
          <div class="tree-item indent-0"><span class="badge-env">M</span> .env.local</div>
        </div>

        <!-- Editor & Terminal Pane -->
        <div class="main-pane">
          <!-- Tabs -->
          <div class="tabs-bar">
            <div class="tab"><span class="badge-tsx">TX</span> page.tsx</div>
            <div class="tab active"><span class="tab-ts">TS</span> ${safeSlug}.ts <span class="tab-close">×</span></div>
            <div class="tab"><span class="badge-ts">TS</span> useAudioSync.ts</div>
            <div class="tab" style="color:#464e5a;">U</div>
          </div>

          <!-- Breadcrumbs -->
          <div class="breadcrumb">
            <span>src</span><span class="sep">›</span>
            <span>app</span><span class="sep">›</span>
            <span>studio</span><span class="sep">›</span>
            <span class="crumb-active"><span class="badge-ts" style="margin-right:3px;">TS</span>${safeSlug}.ts</span>
            <span class="sep">›</span>
            <span class="fn-badge">f</span><span class="crumb-active">${safeFn}</span>
          </div>

          <!-- Code Editor -->
          <div class="editor-wrap" id="editorWrap">
            <div id="codeLines"></div>

            <div class="suggest-box" id="suggestBox">
              <div class="suggest-row sel"><span class="sg-ic sg-val">v</span><span id="sg0">value</span></div>
              <div class="suggest-row"><span class="sg-ic sg-ref">r</span><span id="sg1">ref</span></div>
              <div class="suggest-row"><span class="sg-ic sg-typ">t</span><span id="sg2">type</span></div>
            </div>
          </div>

          <!-- Terminal Panel -->
          <div class="terminal-panel">
            <div class="term-tabs">
              <span class="term-tab">Problems</span>
              <span class="term-tab">Output</span>
              <span class="term-tab">Debug Console</span>
              <span class="term-tab active">Terminal</span>
              <span class="term-tab">Ports</span>
              <span class="term-tab">Playwright</span>
            </div>
            <div class="term-body" id="termBody">
              <div class="term-next">▲ BAXDEV Studio 14.2.35</div>
              <div>- Local:&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;http://localhost:3000</div>
              <div>- Engine:&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;@baxdev/vidlirik</div>
              <div style="height:8px;"></div>
              <div class="term-ok">✓ Starting...</div>
              <div class="term-dim" id="termReady">✓ Ready in 2.4s · BAXDEV</div>
              <div id="termCompile"></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>

  <div class="lens-vignette"></div>
  <div class="black-fade" id="blackFade"></div>
</div>

<script>
(() => {
  const DATA = ${payloadJson};
  const KEYWORDS = new Set(['import', 'from', 'export', 'function', 'const', 'let', 'var', 'return', 'await', 'async', 'new']);
  const BLUES = new Set(['this', 'true', 'false', 'null', 'undefined']);

  const headerLines = [
    '"use client";',
    'import { useEffect, useState } from "react";',
    'import { syncChorus } from "@/lib/timing";',
    '',
    '// ' + DATA.comment,
    'export function ' + DATA.fnName + '() {',
  ];

  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // Live VS Code Dark+ syntax highlighter that colors cleanly even while half-typed
  function highlightTs(code) {
    if (!code) return '';
    let out = '';
    let i = 0;
    let bDepth = 0;
    const n = code.length;

    while (i < n) {
      const ch = code[i];

      // Line comment
      if (ch === '/' && code[i + 1] === '/') {
        out += '<span class="tok-comment">' + esc(code.slice(i)) + '</span>';
        break;
      }

      // String literal (supports unclosed string mid-typing!)
      if (ch === '"' || ch === "'") {
        const quote = ch;
        let j = i + 1;
        while (j < n && code[j] !== quote) {
          if (code[j] === '\\\\' && j + 1 < n) j += 2;
          else j += 1;
        }
        if (j < n && code[j] === quote) j += 1;
        out += '<span class="tok-str">' + esc(code.slice(i, j)) + '</span>';
        i = j;
        continue;
      }

      // Arrow operator =>
      if (ch === '=' && code[i + 1] === '>') {
        out += '<span class="tok-kw">=&gt;</span>';
        i += 2;
        continue;
      }

      // Numbers
      if (/[0-9]/.test(ch)) {
        let j = i + 1;
        while (j < n && /[0-9.]/.test(code[j])) j += 1;
        out += '<span class="tok-num">' + esc(code.slice(i, j)) + '</span>';
        i = j;
        continue;
      }

      // Identifiers & keywords
      if (/[a-zA-Z_$]/.test(ch)) {
        let j = i + 1;
        while (j < n && /[a-zA-Z0-9_$]/.test(code[j])) j += 1;
        const word = code.slice(i, j);
        let k = j;
        while (k < n && code[k] === ' ') k += 1;
        const nextCh = code[k];
        if (KEYWORDS.has(word)) {
          out += '<span class="tok-kw">' + esc(word) + '</span>';
        } else if (BLUES.has(word)) {
          out += '<span class="tok-blue">' + esc(word) + '</span>';
        } else if (nextCh === '(') {
          out += '<span class="tok-fn">' + esc(word) + '</span>';
        } else {
          out += '<span class="tok-id">' + esc(word) + '</span>';
        }
        i = j;
        continue;
      }

      // Bracket pair colorization
      if (ch === '(' || ch === '{' || ch === '[') {
        const cls = 'tok-b' + (bDepth % 3);
        bDepth += 1;
        out += '<span class="' + cls + '">' + esc(ch) + '</span>';
        i += 1;
        continue;
      }
      if (ch === ')' || ch === '}' || ch === ']') {
        bDepth = Math.max(0, bDepth - 1);
        const cls = 'tok-b' + (bDepth % 3);
        out += '<span class="' + cls + '">' + esc(ch) + '</span>';
        i += 1;
        continue;
      }

      // Other punctuation / whitespace
      if (ch === ' ') {
        out += ' ';
      } else {
        out += '<span class="tok-punc">' + esc(ch) + '</span>';
      }
      i += 1;
    }
    return out;
  }

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }
  function smoothstep(t) {
    const c = clamp(t, 0, 1);
    return c * c * (3 - 2 * c);
  }
  function smootherstep(t) {
    const c = clamp(t, 0, 1);
    return c * c * c * (c * (c * 6 - 15) + 10);
  }
  function easeOutCubic(t) {
    const c = clamp(t, 0, 1);
    return 1 - Math.pow(1 - c, 3);
  }

  function sampleEnergy(tSec) {
    const arr = DATA.energy;
    if (!arr || arr.length === 0) return 0.35;
    const pos = tSec * DATA.sampleRateHz;
    const idx = Math.floor(pos);
    if (idx < 0) return arr[0];
    if (idx >= arr.length - 1) return arr[arr.length - 1];
    const frac = pos - idx;
    return arr[idx] * (1 - frac) + arr[idx + 1] * frac;
  }

  // Smooth Gaussian-like energy filter so audio glow & breathing never jitter per frame
  function sampleSmoothEnergy(tSec) {
    return (
      sampleEnergy(tSec - 0.16) * 0.12 +
      sampleEnergy(tSec - 0.08) * 0.22 +
      sampleEnergy(tSec) * 0.32 +
      sampleEnergy(tSec + 0.08) * 0.22 +
      sampleEnergy(tSec + 0.16) * 0.12
    );
  }

  const codeLinesEl = document.getElementById('codeLines');
  const editorWrapEl = document.getElementById('editorWrap');
  const suggestBoxEl = document.getElementById('suggestBox');
  const sg0 = document.getElementById('sg0');
  const sg1 = document.getElementById('sg1');
  const sg2 = document.getElementById('sg2');
  const termCompileEl = document.getElementById('termCompile');
  const cameraRigEl = document.getElementById('cameraRig');
  const roomGlowEl = document.getElementById('roomGlow');
  const blackFadeEl = document.getElementById('blackFade');

  const IDE_W = 1120;
  const IDE_H = 740;

  // Deterministic character reveal helper (slightly rhythmic typing feel)
  function getTypedCount(text, progress) {
    if (progress <= 0) return 0;
    if (progress >= 1) return text.length;
    // Slight acceleration/deceleration curve so words type smoothly
    const eased = progress * 0.85 + Math.pow(progress, 1.15) * 0.15;
    return clamp(Math.floor(eased * text.length + 0.001), 0, text.length);
  }

  function buildLineStatesAt(tSec) {
    const lineStates = [];
    let activeIdx = -1;
    let lastStartedIdx = -1;
    let showSuggest = false;
    let suggestWords = ['value', 'ref', 'type'];

    for (let i = 0; i < DATA.lines.length; i += 1) {
      const l = DATA.lines[i];
      if (tSec < l.startSec) {
        break;
      }
      lastStartedIdx = i;
      const dur = Math.max(0.25, l.endSec - l.startSec);
      // Finish typing briskly as the phrase is sung (~72% of slot, capped at 2.6s) so long pauses never lag behind audio
      const typingDur = Math.min(2.6, Math.max(0.35, dur * 0.72));
      const prog = clamp((tSec - l.startSec) / typingDur, 0, 1);
      const count = getTypedCount(l.codeLine, prog);
      const visible = l.codeLine.slice(0, count);
      const isTyping = tSec >= l.startSec && tSec <= l.startSec + typingDur;
      if (isTyping) {
        activeIdx = i;
        // Show IntelliSense popup authentically right when typing after a dot or mid-line on select lines
        if (i >= 1 && (i % 2 === 1 || i === DATA.lines.length - 1) && prog > 0.22 && prog < 0.82) {
          showSuggest = true;
          const m = visible.match(/\\.([a-zA-Z0-9]*)$/);
          if (m && m[1]) {
            suggestWords = ['value', 'ref', 'type'];
          } else {
            suggestWords = ['value', 'ref', 'type'];
          }
        }
      }
      lineStates.push({
        index: i,
        visible,
        full: l.codeLine,
        progress: prog,
        isTyping,
      });
    }

    return { lineStates, activeIdx, lastStartedIdx, showSuggest, suggestWords };
  }

  // C2-continuous camera curve: pure function of tSec so parallel workers stay identical with zero snaps
  function estimateLineFocus(i, line, tSec) {
    const dur = Math.max(0.4, line.endSec - line.startSec);
    const prog = smootherstep((tSec - line.startSec) / Math.max(0.8, dur));
    const maxVisibleLyrics = 9;
    // Match visual scroll position smoothly (rows settle near the center of the IDE editor pane)
    const visualRow = Math.min(i, maxVisibleLyrics - 1) + (i >= 2 ? 1 : 0);
    const targetY = 235 + visualRow * 29;
    // Gentle left-to-right pan proportional to code length (clamped so camera never whips back)
    const approxWidth = clamp((line.codeLine || '').length * 10.2, 160, 560);
    const startX = 240;
    const endX = startX + approxWidth * 0.55;
    const targetX = lerp(startX, endX, prog);
    return { targetX, targetY, prog };
  }

  function computeCameraTarget(tSec) {
    const lines = DATA.lines;
    if (lines.length === 0) {
      return { zoomW: 0, targetX: 460, targetY: 320, lineProg: 0 };
    }

    // Generous quintic ramps so camera accelerates & settles like a real gimbal (no double-easing compression)
    const rampIn = 0.95;
    const rampOut = 1.15;
    let sumW = 0;
    let sumX = 0;
    let sumY = 0;
    let sumProg = 0;

    // Wide-bridge weight: keep zoom comfortably engaged during short gaps (<1.8s) so camera doesn't pump
    for (let i = 0; i < lines.length; i += 1) {
      const l = lines[i];
      const prevEnd = i > 0 ? lines[i - 1].endSec : -999;
      const nextStart = i < lines.length - 1 ? lines[i + 1].startSec : 999999;
      const shortGapBefore = l.startSec - prevEnd < 1.8;
      const shortGapAfter = nextStart - l.endSec < 1.8;

      const leadIn = shortGapBefore ? 0.65 : 0.55;
      const trailOut = shortGapAfter ? 0.65 : 0.35;

      const wIn = smootherstep((tSec - (l.startSec - leadIn)) / rampIn);
      const wOut = 1 - smootherstep((tSec - (l.endSec + trailOut)) / rampOut);
      const w = wIn * wOut;
      if (w <= 0.0005) continue;

      const focus = estimateLineFocus(i, l, tSec);
      sumW += w;
      sumX += focus.targetX * w;
      sumY += focus.targetY * w;
      sumProg += focus.prog * w;
    }

    const zoomW = clamp(sumW, 0, 1);
    if (sumW <= 0.0005) {
      return { zoomW: 0, targetX: 460, targetY: 320, lineProg: 0 };
    }
    return {
      zoomW,
      targetX: sumX / sumW,
      targetY: sumY / sumW,
      lineProg: sumProg / sumW,
    };
  }

  let lastDomKey = '';
  let cachedCaretX = 340;
  let cachedCaretY = 265;

  window.__renderAt = function(tSec) {
    const energy = sampleEnergy(tSec);
    const { lineStates, activeIdx, lastStartedIdx, showSuggest, suggestWords } = buildLineStatesAt(tSec);

    // Determine which row owns the blinking caret
    const caretOwnerIdx =
      activeIdx >= 0
        ? activeIdx
        : lastStartedIdx >= 0
          ? lastStartedIdx
          : -1;

    // Gentle caret blink during pauses, solid bright glow while actively typing
    const caretBlinkOn = activeIdx >= 0 ? true : Math.sin(tSec * Math.PI * 2.1) > -0.15;

    // Scroll window smoothly if there are many lines (>9) so lines stay centered above terminal
    const maxVisibleLyrics = 9;
    const scrollOffset = Math.max(0, lineStates.length - maxVisibleLyrics);

    const compileCount = lineStates.filter((s) => s.progress >= 1).length;
    const dotsCount = activeIdx >= 0 ? 1 + (Math.floor(tSec * 4) % 3) : 0;
    const activeTypedLen = activeIdx >= 0 ? (lineStates.find((s) => s.index === activeIdx)?.visible.length || 0) : -1;
    const domKey = [
      lineStates.length,
      scrollOffset,
      activeIdx,
      activeTypedLen,
      caretOwnerIdx,
      caretBlinkOn ? 1 : 0,
      lastStartedIdx,
      showSuggest ? 1 : 0,
      dotsCount,
      compileCount,
    ].join('|');

    if (domKey !== lastDomKey) {
      lastDomKey = domKey;

      let html = '';
      for (let i = 0; i < headerLines.length; i += 1) {
        const lineNo = i + 1;
        const content = headerLines[i] ? highlightTs(headerLines[i]) : '';
        html +=
          '<div class="code-line">' +
            '<span class="ln">' + lineNo + '</span>' +
            '<span class="code-content">' + content + '</span>' +
          '</div>';
      }

      if (lineStates.length === 0) {
        // Intro state: blinking caret right on line 7 inside export function ...() {
        html +=
          '<div class="code-line active-row">' +
            '<span class="ln">' + (headerLines.length + 1) + '</span>' +
            '<span class="code-content">  <span id="caret" class="caret' + (caretBlinkOn ? '' : ' off') + '"></span></span>' +
          '</div>';
      } else {
        for (let idx = scrollOffset; idx < lineStates.length; idx += 1) {
          const st = lineStates[idx];
          const lineNo = headerLines.length + 1 + st.index;
          const isRowActive = st.index === caretOwnerIdx;
          const caretMarkup = isRowActive
            ? '<span id="caret" class="caret' + (caretBlinkOn ? '' : ' off') + '"></span>'
            : '';
          // Subtle blank spacer every ~3 lines for airy code rhythm matching reference
          if (st.index > 0 && st.index % 2 === 0 && st.index === 2) {
            html += '<div class="code-line"><span class="ln">' + lineNo + '</span><span class="code-content"></span></div>';
          }
          const displayLn = st.index >= 2 ? lineNo + 1 : lineNo;
          html +=
            '<div class="code-line' + (isRowActive ? ' active-row' : '') + '">' +
              '<span class="ln">' + displayLn + '</span>' +
              '<span class="code-content">  ' + highlightTs(st.visible) + caretMarkup + '</span>' +
            '</div>';
        }
      }

      // Closing brace padding lines matching reference look
      const padCount = Math.max(0, 2 - Math.floor(lineStates.length / 4));
      for (let p = 0; p < padCount; p += 1) {
        html += '<div class="code-line"><span class="ln"></span><span class="code-content"></span></div>';
      }
      const closingLineNo = Math.max(16, headerLines.length + lineStates.length + 3);
      html +=
        '<div class="code-line">' +
          '<span class="ln">' + closingLineNo + '</span>' +
          '<span class="code-content">' + highlightTs('}') + '</span>' +
        '</div>';

      codeLinesEl.innerHTML = html;

      // Update Terminal log dynamically like Next.js hot reload in the reference
      if (lastStartedIdx < 0) {
        termCompileEl.innerHTML = '';
      } else if (activeIdx >= 0) {
        const dots = '.'.repeat(dotsCount);
        termCompileEl.innerHTML =
          '<div class="term-spin">○ Compiling /baxdev/' + esc(DATA.slug) + ' ' + dots + '</div>';
      } else {
        const ms = 128 + ((compileCount * 37) % 85);
        termCompileEl.innerHTML =
          '<div class="term-ok">✓ Compiled /baxdev/' + esc(DATA.slug) + ' in ' + ms + 'ms</div>';
      }

      // Measure caret coordinates relative to the 1120x740 IDE window
      const caretEl = document.getElementById('caret');
      if (caretEl) {
        let x = caretEl.offsetLeft;
        let y = caretEl.offsetTop;
        let node = caretEl.offsetParent;
        while (node && node !== cameraRigEl) {
          x += node.offsetLeft || 0;
          y += node.offsetTop || 0;
          node = node.offsetParent;
        }
        cachedCaretX = x;
        cachedCaretY = y;
      }

      // Position IntelliSense autocomplete popup directly below the active caret
      if (showSuggest && caretEl) {
        let ex = caretEl.offsetLeft;
        let ey = caretEl.offsetTop;
        let node = caretEl.offsetParent;
        while (node && node !== editorWrapEl) {
          ex += node.offsetLeft || 0;
          ey += node.offsetTop || 0;
          node = node.offsetParent;
        }
        sg0.textContent = suggestWords[0];
        sg1.textContent = suggestWords[1];
        sg2.textContent = suggestWords[2];
        suggestBoxEl.style.left = Math.min(720, Math.max(46, ex - 22)) + 'px';
        suggestBoxEl.style.top = (ey + 27) + 'px';
        suggestBoxEl.style.display = 'block';
      } else {
        suggestBoxEl.style.display = 'none';
      }
    }

    const caretIdeX = cachedCaretX;
    const caretIdeY = cachedCaretY;

    // Compute smooth C2-continuous 3D camera motion (zero discrete jumps across lines or workers)
    const smoothEnergy = sampleSmoothEnergy(tSec);
    const cam = computeCameraTarget(tSec);
    const beatBreath = clamp((smoothEnergy - 0.36) * 0.016, -0.008, 0.014);
    const microDriftX = Math.sin(tSec * 0.52) * 5.5;
    const microDriftY = Math.cos(tSec * 0.41) * 4.2;

    // Wide establishing framing (entire IDE tilted gently in 3D space)
    const wideScale = 0.625 + Math.sin(tSec * 0.38) * 0.01;
    const wideTx = 6 + microDriftX;
    const wideTy = 10 + microDriftY;
    const wideRx = 6.6 + Math.sin(tSec * 0.34) * 0.85;
    const wideRy = -11.2 + Math.cos(tSec * 0.29) * 1.25;
    const wideRz = -1.25 + Math.sin(tSec * 0.25) * 0.32;

    // Close-up gimbal framing (blended smoothly across lines, never snaps on caret or line index!)
    const closeScale = 1.07 + cam.lineProg * 0.045 + Math.max(0, beatBreath) * 0.6;
    const rawShiftX = (IDE_W * 0.5 - cam.targetX) * 0.52;
    const rawShiftY = (IDE_H * 0.5 - cam.targetY) * 0.52;
    const closeTx = clamp(rawShiftX, -210, 210) + Math.sin(tSec * 0.44) * 4;
    const closeTy = clamp(rawShiftY, -135, 165) + Math.cos(tSec * 0.36) * 3.5;
    const closeRx = 4.2 + Math.sin(tSec * 0.48) * 0.65;
    const closeRy = lerp(-11.8, -8.2, cam.lineProg) + Math.sin(tSec * 0.24) * 1.1;
    const closeRz = lerp(-1.35, -0.65, cam.lineProg) + Math.cos(tSec * 0.22) * 0.25;

    const w = cam.zoomW;
    const scale = lerp(wideScale, closeScale, w) + beatBreath * 0.35;
    const tx = lerp(wideTx, closeTx, w);
    const ty = lerp(wideTy, closeTy, w);
    const rx = lerp(wideRx, closeRx, w);
    const ry = lerp(wideRy, closeRy, w);
    const rz = lerp(wideRz, closeRz, w);

    cameraRigEl.style.transform =
      'scale(' + scale.toFixed(4) + ') ' +
      'rotateX(' + rx.toFixed(3) + 'deg) ' +
      'rotateY(' + ry.toFixed(3) + 'deg) ' +
      'rotateZ(' + rz.toFixed(3) + 'deg) ' +
      'translate3d(' + tx.toFixed(2) + 'px, ' + ty.toFixed(2) + 'px, 0px)';

    // Audio-reactive subtle OLED room glow (smoothed)
    const glowOpacity = clamp(0.54 + smoothEnergy * 0.4 + w * 0.14, 0.35, 1.0);
    roomGlowEl.style.opacity = glowOpacity.toFixed(3);

    // Clean cinema fade-in (0 -> 0.45s) and fade-out (last 0.65s)
    const fadeIn = tSec < 0.45 ? 1 - smootherstep(tSec / 0.45) : 0;
    const fadeOutStart = Math.max(0.5, DATA.durationSec - 0.65);
    const fadeOut = tSec > fadeOutStart ? smootherstep((tSec - fadeOutStart) / 0.65) : 0;
    blackFadeEl.style.opacity = Math.max(fadeIn, fadeOut).toFixed(3);
  };

  window.__renderAt(0);
})();
</script>
</body>
</html>`;
}

/**
 * Renders the final 9:16 MP4 motion-graphics lyric video with the YouTube audio muxed in.
 * Streams CDP JPEG frames directly into FFmpeg stdin to avoid heavy disk I/O.
 */
export interface VidLirikPreSyncedLyrics {
  lines: Array<{ start: number; end: number; text: string }>;
  source: string;
  hasWordTiming: boolean;
  songTitle?: string;
}

export async function renderVidLirikVideo(params: {
  audioMp3Buffer: Buffer;
  metaTitle: string;
  searchQueryHint?: string;
  artistHint?: string;
  preferredLrcLibId?: number;
  preloadedLrcTracks?: LrcLibTrackResult[];
  preSyncedLyrics?: VidLirikPreSyncedLyrics;
  manualLyrics?: string[];
  requestedDurationSec?: number;
  startSec?: number;
  endSec?: number;
  width?: number;
  height?: number;
  fps?: number;
  onProgress?: (stage: string, percent?: number) => void;
}): Promise<VidLirikRenderResult> {
  const startedAt = Date.now();
  const width = params.width || DEFAULT_WIDTH;
  const height = params.height || DEFAULT_HEIGHT;

  let workDir: string | null = null;
  const activeContexts: BrowserContext[] = [];
  const activeBrowsers: Browser[] = [];
  const activeFfmpegProcs: Array<ReturnType<typeof spawn>> = [];

  try {
    workDir = ensureWorkDir();
    const rawAudioPath = path.join(workDir, 'source.mp3');
    fs.writeFileSync(rawAudioPath, params.audioMp3Buffer);

    const probe = await probeAudioFile(rawAudioPath);
    if (!probe.durationSec || probe.durationSec < 2) {
      throw new Error('Durasi audio terlalu pendek atau tidak valid.');
    }

    let trimStartSec = 0;
    if (params.startSec !== undefined && Number.isFinite(params.startSec) && params.startSec > 0) {
      if (params.startSec >= probe.durationSec - 1) {
        throw new Error(
          `Waktu mulai (${formatSecLabel(params.startSec)}) melebihi durasi lagu (${formatSecLabel(probe.durationSec)}).`,
        );
      }
      trimStartSec = params.startSec;
    }

    const availableAfterStart = Math.max(0, probe.durationSec - trimStartSec);
    let targetDurationSec: number;
    let wasClampedToEnd = false;

    if (params.endSec !== undefined && Number.isFinite(params.endSec)) {
      if (params.endSec <= trimStartSec + 1) {
        throw new Error('Waktu akhir harus lebih besar dari waktu mulai (minimal 2 detik).');
      }
      const requestedSpan = params.endSec - trimStartSec;
      if (requestedSpan > HARD_MAX_DURATION_SEC) {
        const maxMin = Math.round(HARD_MAX_DURATION_SEC / 60);
        throw new Error(
          `Rentang durasi maksimal ${HARD_MAX_DURATION_SEC} detik (${maxMin} menit). Saat ini ${Math.round(requestedSpan)} detik.`,
        );
      }
      if (requestedSpan > availableAfterStart + 0.25) {
        wasClampedToEnd = true;
      }
      targetDurationSec = Number(Math.min(availableAfterStart, requestedSpan).toFixed(3));
    } else if (params.requestedDurationSec) {
      const maxAllowed = Math.min(HARD_MAX_DURATION_SEC, Math.max(6, params.requestedDurationSec));
      if (maxAllowed > availableAfterStart + 0.25) {
        wasClampedToEnd = true;
      }
      targetDurationSec = Number(Math.min(availableAfterStart, maxAllowed).toFixed(3));
    } else {
      targetDurationSec = Number(Math.min(availableAfterStart, DEFAULT_MAX_DURATION_SEC).toFixed(3));
    }

    if (targetDurationSec < 2) {
      throw new Error('Durasi potongan lagu terlalu pendek (minimal 2 detik).');
    }

    const fps =
      params.fps ||
      (targetDurationSec > LONG_CLIP_FPS_THRESHOLD_SEC ? LONG_CLIP_FPS : DEFAULT_FPS);

    // Sample-accurate audio trim via atrim + asetpts so start/end timestamps & fades match exactly
    const trimmedAudioPath = path.join(workDir, 'clip.mp3');
    const trimEndSec = trimStartSec + targetDurationSec;
    const wasCutStart = trimStartSec > 0.3;
    const wasCutEnd = availableAfterStart > targetDurationSec + 0.5;
    const audioFilters: string[] = [
      `atrim=start=${trimStartSec.toFixed(3)}:end=${trimEndSec.toFixed(3)}`,
      'asetpts=PTS-STARTPTS',
    ];
    if (wasCutStart) {
      audioFilters.push('afade=t=in:st=0:d=0.45');
    }
    if (wasCutEnd) {
      audioFilters.push(`afade=t=out:st=${Math.max(0.5, targetDurationSec - 0.7).toFixed(3)}:d=0.7`);
    }

    const ffmpeg = resolveFfmpegPath();
    const trimArgs = [
      '-y',
      '-i', rawAudioPath,
      '-vn',
      '-af', audioFilters.join(','),
      '-t', targetDurationSec.toFixed(3),
      '-acodec', 'libmp3lame',
      '-b:a', '128k',
      '-ac', '2',
      '-ar', '44100',
      trimmedAudioPath,
    ];
    params.onProgress?.(
      `Memotong audio ${formatSecLabel(trimStartSec)}–${formatSecLabel(trimEndSec)} (${targetDurationSec.toFixed(1)}s)...`,
      22,
    );
    await execFileAsync(ffmpeg, trimArgs, { timeout: 90_000 });

    // 1. Analyze real audio energy envelope (+ skip heuristic start detection when using lyrics-motion synced timestamps)
    const hasPreSynced = Boolean(
      !params.manualLyrics?.length &&
        params.preSyncedLyrics?.lines &&
        params.preSyncedLyrics.lines.length > 0,
    );
    params.onProgress?.(
      hasPreSynced
        ? 'Menganalisis energi beat & menyelaraskan lirik lyrics-motion...'
        : 'Mengecek durasi mulai audio & energi beat...',
      28,
    );
    const [analysis, leadingAudioStart] = await Promise.all([
      analyzeAudioEnergyEnvelope(trimmedAudioPath, targetDurationSec),
      params.manualLyrics?.length || hasPreSynced
        ? Promise.resolve(undefined)
        : detectLeadingAudioStart(rawAudioPath, probe.durationSec).catch(() => undefined),
    ]);

    // 2. Build timestamped lyric-code plan (manual override > lyrics-motion 4-provider synced > LRCLIB fallback)
    let plan: VidLirikPlan;
    if (params.manualLyrics && params.manualLyrics.length > 0) {
      params.onProgress?.('Menyusun lirik manual & beat sync...', 34);
      plan = alignManualLyricsToAudio(params.manualLyrics, analysis, params.metaTitle);
    } else if (hasPreSynced && params.preSyncedLyrics) {
      const pre = params.preSyncedLyrics;
      const clippedLines: VidLirikLine[] = [];
      for (const rawLine of pre.lines) {
        if (rawLine.end <= trimStartSec || rawLine.start >= trimEndSec) continue;
        const text = String(rawLine.text || '').trim();
        if (!text) continue;
        const relStart = Math.max(0, Number((rawLine.start - trimStartSec).toFixed(2)));
        const rawRelEnd = Math.min(targetDurationSec, Number((rawLine.end - trimStartSec).toFixed(2)));
        const relEnd = Math.max(relStart + 0.35, rawRelEnd);
        if (relStart >= targetDurationSec - 0.1) continue;
        clippedLines.push({
          startSec: relStart,
          endSec: Number(Math.min(targetDurationSec, relEnd).toFixed(2)),
          lyricText: text.slice(0, 90),
          codeLine: formatLyricLineToCode(text, clippedLines.length),
        });
        if (clippedLines.length >= 160) break;
      }

      if (clippedLines.length === 0) {
        throw new Error(
          `Tidak ada baris lirik pada rentang ${formatSecLabel(trimStartSec)} – ${formatSecLabel(trimEndSec)}.`,
        );
      }

      const displayTitle = (pre.songTitle || params.metaTitle || 'Lagu').slice(0, 60);
      const slug = sanitizeSlug(displayTitle);
      const syncTag = pre.hasWordTiming ? 'word-synced' : 'line-synced';
      plan = {
        songTitle: displayTitle,
        slug,
        fnName: slug,
        comment: `Synced via ${pre.source} (${syncTag})`,
        lines: clippedLines,
        source: 'lyrics-motion',
        lyricsProvider: pre.source,
        hasWordTiming: pre.hasWordTiming,
        audioDurationSec: Number(probe.durationSec.toFixed(1)),
        durationDiffSec: 0,
        firstLyricRawSec: pre.lines[0]?.start,
        firstLyricAlignedSec: clippedLines[0]?.startSec,
        appliedOffsetSec: 0,
        offsetReason: trimStartSec > 0 ? 'trimmed-start' : 'aligned',
      };
      params.onProgress?.(
        `Lirik sinkron siap dari ${pre.source} (${clippedLines.length} baris · ${syncTag})`,
        36,
      );
    } else {
      params.onProgress?.('Mencari lirik sinkron & menyelaraskan start...', 34);
      plan = await fetchLyricsPlanFromLrcLib({
        searchQueryHint: params.searchQueryHint,
        metaTitle: params.metaTitle,
        artistHint: params.artistHint,
        preferredLrcLibId: params.preferredLrcLibId,
        preloadedTracks: params.preloadedLrcTracks,
        leadingAudioStart,
        fullAudioDurationSec: probe.durationSec,
        trimStartSec,
        targetDurationSec,
        analysis,
      });
    }

    // 3. Emit start-time sync check summary in live progress log
    if (plan.source === 'lrclib' && typeof plan.audioStartSec === 'number' && typeof plan.firstLyricAlignedSec === 'number') {
      const offsetVal = plan.appliedOffsetSec || 0;
      const offsetText =
        Math.abs(offsetVal) >= 0.1
          ? `koreksi ${offsetVal > 0 ? '+' : ''}${offsetVal.toFixed(1)}s`
          : 'Pas (±0.0s)';
      params.onProgress?.(
        `Cek mulai: audio ${formatSecLabel(plan.audioStartSec)} · lirik ${formatSecLabel(plan.firstLyricAlignedSec)} (${offsetText})`,
        36,
      );
    }

    // 4. Render HTML motion graphics frames in parallel Chromium contexts -> concat chunks with FFmpeg
    const sourceTag =
      plan.source === 'lyrics-motion'
        ? `${plan.lyricsProvider || 'lyrics-motion'} · ${plan.hasWordTiming ? 'Word-synced' : 'Line-synced'}`
        : plan.source === 'lrclib'
          ? 'Synced LRC'
          : plan.source === 'lrclib-plain'
            ? 'Beat Sync'
            : 'Manual';
    params.onProgress?.(
      `Ditemukan ${plan.lines.length} baris lirik (${sourceTag})`,
      38,
    );
    const html = buildIdeMotionHtml({ plan, analysis, width, height });
    const outMp4Path = path.join(workDir, 'vidlirik.mp4');
    const totalFrames = Math.max(60, Math.round(targetDurationSec * fps));
    const workerCount = totalFrames >= 480 ? 4 : totalFrames >= 180 ? 2 : 1;
    params.onProgress?.(
      `Membuka engine render ${fps}fps (${totalFrames} frame · ${workerCount}x paralel)...`,
      40,
    );

    const chunkPaths: string[] = [];
    const framesPerWorker = Math.ceil(totalFrames / workerCount);
    const completedByWorker = new Array<number>(workerCount).fill(0);
    const renderLoopStartAt = Date.now();
    let lastProgressEmitAt = 0;
    let lastReportedDone = -1;
    let aborted = false;

    const emitAggregateProgress = (force = false) => {
      const done = completedByWorker.reduce((a, b) => a + b, 0);
      if (force && done === lastReportedDone) return;
      const now = Date.now();
      if (!force && now - lastProgressEmitAt < 1500 && done !== 1 && done < totalFrames) {
        return;
      }
      lastProgressEmitAt = now;
      lastReportedDone = done;
      const ratio = done / totalFrames;
      const overallPct = Math.min(94, Math.max(40, Math.round(40 + ratio * 54)));
      const elapsedLoopSec = Math.max(0.1, (now - renderLoopStartAt) / 1000);
      const rateFps = done / elapsedLoopSec;
      const remainingSec = Math.max(0, Math.round((totalFrames - done) / Math.max(0.1, rateFps)));
      const tail =
        done >= 12 || done >= totalFrames
          ? `${rateFps.toFixed(1)} f/s · ETA ~${remainingSec}s`
          : 'menyiapkan worker...';
      params.onProgress?.(
        `Merender ${fps}fps: ${done}/${totalFrames} frame (${Math.round(ratio * 100)}%) · ${tail}`,
        overallPct,
      );
    };

    await acquireRenderSlot();
    try {
      const jobDir = workDir;
      const useDedicatedBrowsers = workerCount > 1;
      const executablePath = useDedicatedBrowsers ? await ensureChromiumExecutable() : null;
      const sharedBrowser = useDedicatedBrowsers ? null : await getChromiumBrowser();

      const tasks: Array<Promise<void>> = [];
      for (let w = 0; w < workerCount; w += 1) {
        const startFrame = w * framesPerWorker;
        const endFrame = Math.min(totalFrames, startFrame + framesPerWorker);
        if (startFrame >= endFrame) break;

        const chunkPath = path.join(jobDir, `chunk_${w}.mp4`);
        chunkPaths.push(chunkPath);

        tasks.push(
          (async () => {
            let workerBrowser: Browser | null = null;
            let targetBrowser: Browser;
            if (sharedBrowser) {
              targetBrowser = sharedBrowser;
            } else {
              workerBrowser = await chromium.launch({
                executablePath: executablePath!,
                headless: true,
                args: [
                  '--no-sandbox',
                  '--disable-setuid-sandbox',
                  '--disable-dev-shm-usage',
                  '--disable-gpu',
                  '--disable-background-networking',
                  '--disable-default-apps',
                  '--disable-extensions',
                  '--mute-audio',
                ],
              });
              activeBrowsers.push(workerBrowser);
              targetBrowser = workerBrowser;
            }
            const context = await targetBrowser.newContext({
              viewport: { width, height },
              deviceScaleFactor: 1,
            });
            activeContexts.push(context);
            const page = await context.newPage();
            page.setDefaultTimeout(25_000);
            await page.route('**/*', (route) => {
              const url = route.request().url();
              if (url.startsWith('data:') || url.startsWith('about:') || url.startsWith('blob:')) {
                return route.continue();
              }
              return route.abort();
            });
            await page.setContent(html, { waitUntil: 'load' });
            await page.evaluate(() => document.fonts.ready);
            const cdp = await context.newCDPSession(page);

            const ffmpegProc = spawn(
              ffmpeg,
              [
                '-y',
                '-f', 'image2pipe',
                '-vcodec', 'mjpeg',
                '-framerate', String(fps),
                '-i', 'pipe:0',
                '-an',
                '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
                '-c:v', 'libx264',
                '-preset', 'superfast',
                '-crf', '21',
                '-threads', '2',
                '-r', String(fps),
                '-fps_mode', 'cfr',
                '-g', String(fps),
                '-keyint_min', String(fps),
                '-sc_threshold', '0',
                '-pix_fmt', 'yuv420p',
                chunkPath,
              ],
              { stdio: ['pipe', 'ignore', 'pipe'] },
            );
            activeFfmpegProcs.push(ffmpegProc);

            let ffmpegErrTail = '';
            let ffmpegClosed = false;
            let ffmpegExitErr: Error | null = null;
            ffmpegProc.stderr?.on('data', (chunk: Buffer) => {
              ffmpegErrTail = (ffmpegErrTail + chunk.toString('utf8')).slice(-800);
            });

            const ffmpegDone = new Promise<void>((resolve, reject) => {
              ffmpegProc.on('error', (e) => {
                ffmpegClosed = true;
                ffmpegExitErr = e;
                reject(e);
              });
              ffmpegProc.on('close', (code) => {
                ffmpegClosed = true;
                if (code === 0) resolve();
                else {
                  const err = new Error(
                    `FFmpeg chunk #${w + 1} gagal (exit ${code}): ${ffmpegErrTail.trim().slice(-200)}`,
                  );
                  ffmpegExitErr = err;
                  reject(err);
                }
              });
            });
            // Prevent unhandled rejections if the capture loop aborts before awaiting ffmpegDone
            ffmpegDone.catch(() => {});

            const writeFrameSafe = async (buf: Buffer): Promise<void> => {
              if (aborted) throw new Error('Render dibatalkan.');
              if (ffmpegClosed || ffmpegProc.stdin.destroyed) {
                throw ffmpegExitErr || new Error(`FFmpeg chunk #${w + 1} berhenti lebih awal.`);
              }
              const ok = ffmpegProc.stdin.write(buf);
              if (!ok) {
                await new Promise<void>((resolve, reject) => {
                  const onDrain = () => {
                    cleanup();
                    resolve();
                  };
                  const onClose = () => {
                    cleanup();
                    reject(ffmpegExitErr || new Error(`FFmpeg chunk #${w + 1} tertutup saat menulis frame.`));
                  };
                  const onErr = (err: Error) => {
                    cleanup();
                    reject(err);
                  };
                  const cleanup = () => {
                    ffmpegProc.stdin.off('drain', onDrain);
                    ffmpegProc.stdin.off('close', onClose);
                    ffmpegProc.stdin.off('error', onErr);
                  };
                  ffmpegProc.stdin.once('drain', onDrain);
                  ffmpegProc.stdin.once('close', onClose);
                  ffmpegProc.stdin.once('error', onErr);
                });
              }
            };

            try {
              for (let frameIdx = startFrame; frameIdx < endFrame; frameIdx += 1) {
                if (aborted) break;
                const tSec = frameIdx / fps;
                await page.evaluate((t) => {
                  const fn = (window as unknown as { __renderAt?: (sec: number) => void }).__renderAt;
                  if (typeof fn === 'function') fn(t);
                }, tSec);

                const shot = await cdp.send('Page.captureScreenshot', {
                  format: 'jpeg',
                  quality: 82,
                  optimizeForSpeed: true,
                });
                const frameBuf = Buffer.from(shot.data, 'base64');
                await writeFrameSafe(frameBuf);

                completedByWorker[w] += 1;
                emitAggregateProgress(false);
              }

              if (!aborted && !ffmpegClosed && !ffmpegProc.stdin.destroyed) {
                ffmpegProc.stdin.end();
              }
              await ffmpegDone;
            } catch (err) {
              aborted = true;
              try {
                if (!ffmpegClosed) ffmpegProc.kill('SIGKILL');
              } catch {
                // ignore kill error
              }
              throw err;
            } finally {
              await cdp.detach().catch(() => {});
              await context.close().catch(() => {});
              if (workerBrowser) {
                await workerBrowser.close().catch(() => {});
              }
            }
          })(),
        );
      }

      try {
        await Promise.all(tasks);
      } catch (err) {
        aborted = true;
        for (const proc of activeFfmpegProcs) {
          try {
            if (!proc.killed) proc.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
        throw err;
      }

      emitAggregateProgress(true);
      params.onProgress?.(`Menggabungkan chunk & muxing audio AAC (${fps}fps)...`, 96);

      const concatListPath = path.join(jobDir, 'concat.txt');
      fs.writeFileSync(
        concatListPath,
        chunkPaths.map((p) => `file '${path.basename(p)}'`).join('\n'),
      );

      await execFileAsync(
        ffmpeg,
        [
          '-y',
          '-f', 'concat',
          '-safe', '0',
          '-i', concatListPath,
          '-i', trimmedAudioPath,
          '-map', '0:v:0',
          '-map', '1:a:0',
          '-c:v', 'copy',
          '-c:a', 'aac',
          '-b:a', '128k',
          '-ar', '44100',
          '-ac', '2',
          '-t', targetDurationSec.toFixed(3),
          '-movflags', '+faststart',
          '-shortest',
          outMp4Path,
        ],
        { timeout: 180_000, cwd: jobDir },
      );
    } finally {
      for (const proc of activeFfmpegProcs) {
        try {
          if (!proc.killed && proc.exitCode === null) proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      await Promise.all(activeContexts.map((ctx) => ctx.close().catch(() => {})));
      await Promise.all(activeBrowsers.map((b) => b.close().catch(() => {})));
      releaseRenderSlot();
    }

    if (!fs.existsSync(outMp4Path)) {
      throw new Error('File output MP4 .vidlirik tidak ditemukan.');
    }
    const buffer = fs.readFileSync(outMp4Path);
    if (buffer.length < 10_240) {
      throw new Error('Hasil render video MP4 terlalu kecil atau rusak.');
    }

    return {
      buffer,
      width,
      height,
      fps,
      durationSec: Number(targetDurationSec.toFixed(2)),
      trimStartSec: Number(trimStartSec.toFixed(2)),
      actualEndSec: Number((trimStartSec + targetDurationSec).toFixed(2)),
      wasClampedToEnd,
      frameCount: totalFrames,
      elapsedMs: Date.now() - startedAt,
      plan,
    };
  } finally {
    cleanupDir(workDir);
  }
}
