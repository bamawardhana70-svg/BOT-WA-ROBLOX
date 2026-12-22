import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveFfmpegPath, resolveFfprobePath } from '../../audio/ffmpeg.js';
import { resolveYoutubeAudio } from '../../downloader/youtube.js';
import {
  downloadAudio,
  downloadBuffer,
  downloadCoverArt,
  mp3DurationSeconds,
  probeAudioDuration,
} from './audio.js';
import { encodeVideo } from './encode.js';
import { clipLyricsToRange, getLayoutPreset } from './layout.js';
import {
  LYRICS_AUDIO_TOLERANCE,
  LYRICS_LOOKUP_TIMEOUT,
  buildStructuredLyrics,
  cleanTrackText,
  fetchLrcLib,
  fetchLyrics,
  findBestCandidateWithLyrics,
  hasWordTiming,
  syncedFitsAudio,
} from './lyrics.js';
import { createRenderer } from './renderer.js';
import {
  YT_URL_RE,
  fetchYtmTrackMeta,
  resolveOfficialCover,
  searchYoutube,
  searchYtMusicCandidates,
  sleep,
  toSeconds,
  withRetry,
} from './search.js';

export const SONG_MAX_DURATION_SEC = 180;
export const SONG_DEFAULT_CLIP_SEC = 60;

export type SongMotionRatio = '16:9' | '9:16';

export interface SongStructuredLyricLine {
  start: number;
  end: number;
  text: string;
  wordSynced?: boolean;
  words?: Array<{ text: string; start: number; end: number }>;
}

export interface SongStructuredLyrics {
  lines: SongStructuredLyricLine[];
  hasWordTiming: boolean;
}

export interface ResolvedSongTrackResult {
  audioBuffer: Buffer;
  audioSec: number | null;
  audioProvider: string;
  title: string;
  artist: string;
  channel: string;
  videoUrl: string | null;
  found: any;
  lyricsSource: string | null;
  hasWordTiming: boolean;
  structuredLyrics: SongStructuredLyrics | null;
  coverUrl: string | null;
}

export interface SongLyricsMotionOptions {
  query: string;
  startSec?: number;
  endSec?: number;
  ratio?: SongMotionRatio;
  fps?: number;
  onProgress?: (status: string) => void | Promise<void>;
}

export interface SongLyricsMotionResult {
  buffer: Buffer;
  title: string;
  artist: string;
  ratio: SongMotionRatio;
  width: number;
  height: number;
  fps: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  wasClampedToEnd: boolean;
  lyricsSource: string;
  hasWordTiming: boolean;
  lineCount: number;
  audioProvider: string;
  videoUrl: string | null;
}

function formatClock(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function describeTrack(found: any, result: any) {
  const useFound = Boolean(found);
  const sources = useFound ? [found, result] : [result];
  const pickMeta = (key: string) => sources.map((src) => src?.[key]).find(Boolean) || null;
  const title = String(pickMeta('title') || 'Unknown Title');
  let channel = String(pickMeta('channel') || '');
  if (!channel) {
    const uploader = found?.uploader || found?.channel || result?.uploader || result?.channel || '';
    if (uploader) channel = String(uploader).trim();
  }
  const official = useFound && found?.source === 'ytmusic';
  const artist = official ? String(found.artist || channel) : channel;
  return {
    useFound,
    title,
    channel: channel || '-',
    artist: artist && artist !== '-' ? artist : '',
    official,
    thumbnailUrl: pickMeta('thumbnail') as string | null,
    durationText: pickMeta('duration'),
  };
}

/**
 * Shared YouTube Music search + parallel audio race + 4-provider synced lyrics pipeline
 * (BetterLyrics -> YouTube Music -> Unison -> LRCLIB) used by both `.song` and `.vidlirik`.
 */
export async function resolveSongTrackAndLyrics(options: {
  query: string;
  skipLyrics?: boolean;
  requireSyncedLyrics?: boolean;
  onProgress?: (status: string) => void | Promise<void>;
}): Promise<ResolvedSongTrackResult> {
  const query = String(options.query || '').trim();
  if (!query) {
    throw new Error('Masukkan judul lagu atau URL YouTube.');
  }

  const isUrl = YT_URL_RE.test(query);
  const ffprobePath = resolveFfprobePath();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baxdev-song-probe-'));
  const audioPath = path.join(tmpDir, 'audio.mp3');

  const notify = async (msg: string) => {
    try {
      await options.onProgress?.(msg);
    } catch {
      // ignore progress errors
    }
  };

  try {
    await notify(`Mencari lagu "${query}" di YouTube Music...`);
    let found: any = null;
    let selectedLyrics: any = null;

    if (isUrl) {
      found = await searchYoutube(query);
      if (found?.id) {
        const meta = await fetchYtmTrackMeta(found.id).catch(() => null);
        if (meta) found = meta;
      }
      if (!found?.title) {
        throw new Error('Tidak dapat mengambil metadata untuk URL YouTube tersebut.');
      }
    } else {
      let candidates: any[] = [];
      try {
        candidates = await withRetry((signal: AbortSignal) => searchYtMusicCandidates(query, signal), undefined, 1);
      } catch {
        candidates = [];
      }
      if (candidates.length) {
        if (!options.skipLyrics) {
          await notify(`Mengecek lirik terbaik dari ${Math.min(8, candidates.length)} kandidat...`);
          const picked = await findBestCandidateWithLyrics(candidates, 2);
          found = picked.candidate;
          selectedLyrics = picked.lyrics;
        } else {
          found = candidates[0];
        }
      } else {
        try {
          found = await withRetry((signal: AbortSignal) => searchYoutube(query, signal), undefined, 1);
        } catch {
          found = null;
        }
      }
    }

    if (!found && isUrl) {
      throw new Error('Lagu tidak ditemukan dari URL YouTube tersebut.');
    }

    await notify('Mengunduh audio lagu...');
    let audioResult: any = null;
    try {
      audioResult = await downloadAudio({
        videoUrl: found?.url || null,
        query,
        isUrl,
      });
    } catch (raceErr) {
      try {
        const target = found?.url || query;
        const resolved = await resolveYoutubeAudio(target);
        if (resolved?.audioUrl) {
          const dlRes = await downloadBuffer(resolved.audioUrl, undefined);
          if (dlRes?.buffer && dlRes.buffer.length > 0) {
            audioResult = {
              buffer: dlRes.buffer,
              provider: `yt-fallback:${resolved.provider}`,
              title: resolved.title,
              channel: '',
              thumbnail: null,
              duration: resolved.durationSec || null,
            };
            if (!found) {
              found = {
                source: 'youtube-fallback',
                id: null,
                title: resolved.title,
                channel: '',
                url: /^https?:\/\//i.test(target) ? target : null,
                thumbnail: null,
                duration: resolved.durationSec || null,
              };
            }
          } else {
            throw raceErr;
          }
        } else {
          throw raceErr;
        }
      } catch {
        throw raceErr;
      }
    }

    if (!found || audioResult.provider === 'azbry') {
      selectedLyrics = null;
      const azbryTrack: any = {
        ...audioResult,
        source: 'azbry-verified',
        id: null,
        artist: audioResult.channel || null,
      };
      found = azbryTrack;
      if (!isUrl) {
        try {
          const azbryQuery = String(audioResult.title || query)
            .replace(/\(.*?\)|\[.*?\]|【.*?】/g, ' ')
            .replace(/\b(official|lyrics?|lyric video|music video|video|audio|mv|hd|4k|visualizer)\b/gi, ' ')
            .replace(/\b(?:ft|feat)\.?\s*/gi, ' ')
            .replace(/[-–—]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          const azbryCandidates = await searchYtMusicCandidates(azbryQuery || query);
          const normAzbry = String(audioResult.title || '').toLowerCase();
          const matched = azbryCandidates.find((c: any) => {
            const artistToken = String(c.artist || c.channel || '').toLowerCase().split(/[,\s]/)[0];
            return c.source === 'ytmusic' && artistToken.length > 2 && normAzbry.includes(artistToken);
          });
          if (matched) found = matched;
        } catch {
          // keep azbryTrack
        }
      }
    }

    fs.writeFileSync(audioPath, audioResult.buffer);
    const probedSec = await probeAudioDuration(audioPath, ffprobePath);
    const audioSec = probedSec || mp3DurationSeconds(audioResult.buffer) || null;
    const info = describeTrack(found, audioResult);

    let structuredLyrics: SongStructuredLyrics | null = null;
    let lyricsSource: string | null = null;

    if (!options.skipLyrics) {
      const candidateSec = toSeconds(info.durationText);
      const durationMatches = Boolean(
        audioSec && candidateSec && Math.abs(audioSec - candidateSec) <= LYRICS_AUDIO_TOLERANCE,
      );

      await notify('Mengambil lirik tersinkronisasi (BetterLyrics / YTM / Unison / LRCLIB)...');
      const preflightOk =
        Boolean(selectedLyrics?.synced) &&
        hasWordTiming(selectedLyrics.synced) &&
        syncedFitsAudio(selectedLyrics.synced, audioSec) &&
        (!candidateSec || durationMatches);

      let lyrics: any = preflightOk
        ? selectedLyrics
        : await Promise.race([
            fetchLyrics({
              title: info.title,
              channel: info.channel,
              artist: info.official ? found.artist || info.channel : info.channel !== '-' ? info.channel : null,
              track: info.official ? found.title : info.title,
              album: info.official ? found.album : null,
              artists: info.official ? found.channel || info.channel : info.channel !== '-' ? info.channel : null,
              videoId: info.useFound ? found?.id : null,
              duration: audioSec || info.durationText,
              ...(audioSec ? { audioSec } : {}),
            }),
            sleep(LYRICS_LOOKUP_TIMEOUT).then(() => null),
          ]);

      if (lyrics?.synced && !syncedFitsAudio(lyrics.synced, audioSec)) {
        lyrics = lyrics.plain ? { ...lyrics, synced: null } : null;
      }

      if (!lyrics?.synced) {
        const retry = await Promise.race([
          fetchLrcLib({
            title: cleanTrackText(info.title),
            channel: info.artist,
            artist: info.artist || null,
            track: cleanTrackText(info.title) || null,
            album: info.official ? found?.album || null : null,
            duration: audioSec || info.durationText,
            tolerance: LYRICS_AUDIO_TOLERANCE,
          }),
          sleep(LYRICS_LOOKUP_TIMEOUT).then(() => null),
        ]);
        if (retry?.synced && syncedFitsAudio(retry.synced, audioSec)) {
          lyrics = retry;
        }
      }

      if (options.requireSyncedLyrics) {
        if (!lyrics) {
          throw new Error(`Lirik tidak ditemukan untuk "${info.title}". Coba sertakan nama artis.`);
        }
        if (!lyrics.synced) {
          throw new Error(
            `Lirik untuk "${info.title}" (${lyrics.source || 'unknown'}) hanya teks biasa tanpa timestamp. Coba lagu lain atau sertakan nama artis.`,
          );
        }
      }

      if (lyrics?.synced) {
        const structured = buildStructuredLyrics(lyrics.synced, audioSec);
        if (structured?.lines?.length) {
          structuredLyrics = {
            lines: structured.lines,
            hasWordTiming: Boolean(structured.hasWordTiming),
          };
          lyricsSource = String(lyrics.source || 'synced');
        } else if (options.requireSyncedLyrics) {
          throw new Error(`Lirik tersinkronisasi untuk "${info.title}" kosong atau gagal diparsing.`);
        }
      }
    }

    return {
      audioBuffer: audioResult.buffer,
      audioSec,
      audioProvider: String(audioResult.provider || 'unknown'),
      title: info.title,
      artist: info.artist || info.channel || 'Unknown Artist',
      channel: info.channel,
      videoUrl: found?.url || null,
      found,
      lyricsSource,
      hasWordTiming: Boolean(structuredLyrics?.hasWordTiming),
      structuredLyrics,
      coverUrl: info.thumbnailUrl,
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}

export async function renderSongLyricsMotion(
  options: SongLyricsMotionOptions,
): Promise<SongLyricsMotionResult> {
  const ratio: SongMotionRatio = options.ratio === '9:16' ? '9:16' : '16:9';
  const fps = Math.max(15, Math.min(60, Math.round(options.fps || 30)));
  let startSec = Math.max(0, Number.isFinite(options.startSec) ? Number(options.startSec) : 0);
  let endSec =
    options.endSec !== undefined && Number.isFinite(options.endSec)
      ? Number(options.endSec)
      : startSec + SONG_DEFAULT_CLIP_SEC;

  if (endSec <= startSec) {
    throw new Error('Waktu akhir harus lebih besar dari waktu mulai.');
  }
  if (endSec - startSec > SONG_MAX_DURATION_SEC) {
    throw new Error(`Durasi klip maksimal ${SONG_MAX_DURATION_SEC} detik (3 menit).`);
  }

  const preset = getLayoutPreset(ratio);
  const ffmpegPath = resolveFfmpegPath();
  const notify = async (msg: string) => {
    try {
      await options.onProgress?.(msg);
    } catch {
      // ignore progress errors
    }
  };

  const resolved = await resolveSongTrackAndLyrics({
    query: options.query,
    requireSyncedLyrics: true,
    onProgress: options.onProgress,
  });

  let wasClampedToEnd = false;
  if (resolved.audioSec) {
    if (startSec >= resolved.audioSec) {
      throw new Error(
        `Waktu mulai (${formatClock(startSec)}) melewati durasi lagu (${formatClock(resolved.audioSec)}).`,
      );
    }
    if (endSec > resolved.audioSec) {
      endSec = resolved.audioSec;
      wasClampedToEnd = true;
    }
    if (endSec <= startSec + 0.5) {
      throw new Error('Rentang waktu klip terlalu pendek setelah disesuaikan dengan durasi lagu.');
    }
  }

  const structured = resolved.structuredLyrics;
  if (!structured || !structured.lines.length) {
    throw new Error(`Lirik tersinkronisasi untuk "${resolved.title}" tidak tersedia.`);
  }

  const clippedLines = clipLyricsToRange(structured, startSec, endSec);
  if (!clippedLines.length) {
    throw new Error(
      `Tidak ada baris lirik pada rentang ${formatClock(startSec)} – ${formatClock(endSec)}.`,
    );
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baxdev-song-motion-'));
  const audioPath = path.join(tmpDir, 'audio.mp3');
  const outputPath = path.join(tmpDir, 'output.mp4');

  try {
    fs.writeFileSync(audioPath, resolved.audioBuffer);

    await notify('Mengambil cover art resmi...');
    const coverUrl = await resolveOfficialCover(resolved.found).catch(() => null);
    const coverBuffer = await downloadCoverArt(coverUrl).catch(() => null);

    const renderer = await createRenderer({
      coverBuffer,
      title: resolved.title,
      artist: resolved.artist === 'Unknown Artist' ? '' : resolved.artist,
      lines: clippedLines,
      durationSec: endSec - startSec,
      preset,
    });

    await notify(`Merender lyrics motion ${ratio} (${fps}fps, ${Math.round(endSec - startSec)}s)...`);
    let lastReportAt = 0;
    await encodeVideo({
      renderer,
      audioPath,
      outputPath,
      startSec,
      endSec,
      fps,
      ffmpegPath,
      onProgress: ({ percent, etaText }: { percent: number; etaText: string }) => {
        const now = Date.now();
        if (now - lastReportAt >= 2500 || percent >= 100) {
          lastReportAt = now;
          void notify(`Render lyrics motion: ${percent.toFixed(0)}% (ETA ${etaText})`);
        }
      },
    });

    const buffer = fs.readFileSync(outputPath);
    if (!buffer.length) {
      throw new Error('File output MP4 kosong.');
    }

    return {
      buffer,
      title: resolved.title,
      artist: resolved.artist,
      ratio,
      width: preset.width,
      height: preset.height,
      fps,
      startSec,
      endSec,
      durationSec: endSec - startSec,
      wasClampedToEnd,
      lyricsSource: resolved.lyricsSource || 'synced',
      hasWordTiming: Boolean(structured.hasWordTiming),
      lineCount: clippedLines.length,
      audioProvider: resolved.audioProvider,
      videoUrl: resolved.videoUrl,
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}
