import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { proto } from '@whiskeysockets/baileys';
import { probeAudioFile, resolveFfmpegPath } from '../audio/ffmpeg.js';
import {
  createAnimatedStickerFromVideo,
  createWhatsappSticker,
  injectWhatsappStickerExif,
  isWebpAnimated,
} from './sticker.js';

const execFileAsync = promisify(execFile);
const WORK_DIR = '/tmp/baxdev-media';
export const DEFAULT_AUDIO_STICKER_MAX_SEC = 30;
export type AudioStickerDurationMode = 'full' | number;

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

function generateWaveform(seedBuf: Buffer, length = 64): Buffer {
  const wf = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) {
    const b = seedBuf && seedBuf.length > 0 ? seedBuf[(i * 19 + 7) % seedBuf.length] : i * 11;
    wf[i] = 18 + (b % 76);
  }
  return wf;
}

function parseFfmpegDuration(stderrText: string): number {
  const matches = [...String(stderrText || '').matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
  if (!matches.length) return 0;
  const last = matches[matches.length - 1];
  const sec = Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
  return Number.isFinite(sec) ? sec : 0;
}

export function isVideoOrAnimatedContainer(buf: Buffer): boolean {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  // MP4 / MOV ISO Base Media ("ftyp")
  if (buf.toString('ascii', 4, 8) === 'ftyp') return true;
  // GIF87a / GIF89a
  const head6 = buf.toString('ascii', 0, 6);
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return true;
  // WebM / Matroska EBML header
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return true;
  // AVI
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'AVI ') return true;
  return false;
}

export function isWebpContainer(buf: Buffer): boolean {
  return (
    Buffer.isBuffer(buf) &&
    buf.length >= 16 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  );
}

interface PatchableProtoCtor {
  __audioStickerPatchedV4?: boolean;
  StickerMessage?: {
    encode?: (message: Record<string, unknown>, writer?: unknown) => { uint32: (n: number) => { fork: () => unknown } };
    fromObject?: (object: Record<string, unknown>) => Record<string, unknown>;
  };
  AudioMessage?: {
    encode?: (message: unknown, writer: unknown) => { ldelim: () => void };
    fromObject?: (object: unknown) => unknown;
  };
  FutureProofMessage?: {
    encode?: (message: unknown, writer: unknown) => { ldelim: () => void };
    fromObject?: (object: unknown) => unknown;
  };
  encode?: (
    message: Record<string, unknown>,
    writer?: unknown,
  ) => { uint32: (n: number) => { fork: () => unknown }; finish?: () => Uint8Array };
  decode?: (buf: Uint8Array) => Record<string, unknown>;
  fromObject?: (object: Record<string, unknown>) => Record<string, unknown>;
}

function hasNativeAudioStickerSupport(M: PatchableProtoCtor): boolean {
  try {
    if (typeof M.encode !== 'function' || typeof M.decode !== 'function') return false;
    const probeMsg = {
      audioStickerMessage: {
        message: {
          stickerMessage: {
            isAnimated: true,
            audioMessage: { seconds: 2, ptt: true },
          },
        },
      },
    };
    const encoded = M.encode(probeMsg).finish?.();
    if (!encoded) return false;
    const decoded = M.decode(encoded) as {
      audioStickerMessage?: { message?: { stickerMessage?: { audioMessage?: { seconds?: number } } } };
    };
    return Boolean(decoded?.audioStickerMessage?.message?.stickerMessage?.audioMessage?.seconds === 2);
  } catch {
    return false;
  }
}

function patchMessageProto(M: PatchableProtoCtor | null | undefined): void {
  if (!M || M.__audioStickerPatchedV4) return;
  if (hasNativeAudioStickerSupport(M)) {
    M.__audioStickerPatchedV4 = true;
    return;
  }

  if (M.StickerMessage && typeof M.StickerMessage.encode === 'function') {
    const prevStickerEncode = M.StickerMessage.encode;
    M.StickerMessage.encode = function (message: Record<string, unknown>, writer?: unknown) {
      const audio = message?.audioMessage;
      if (audio && Object.prototype.hasOwnProperty.call(message, 'audioMessage')) {
        delete message.audioMessage;
      }
      const w = prevStickerEncode.call(this, message, writer);
      if (audio && M.AudioMessage?.encode) {
        message.audioMessage = audio;
        M.AudioMessage.encode(audio, w.uint32(210).fork()).ldelim();
      }
      return w;
    };

    if (typeof M.StickerMessage.fromObject === 'function') {
      const prevStickerFromObj = M.StickerMessage.fromObject;
      M.StickerMessage.fromObject = function (object: Record<string, unknown>) {
        const msg = prevStickerFromObj.call(this, object);
        if (object?.audioMessage) {
          msg.audioMessage = M.AudioMessage?.fromObject
            ? M.AudioMessage.fromObject(object.audioMessage)
            : object.audioMessage;
        }
        return msg;
      };
    }
  }

  if (typeof M.encode === 'function') {
    const prevMsgEncode = M.encode;
    M.encode = function (message: Record<string, unknown>, writer?: unknown) {
      const asm = message?.audioStickerMessage;
      if (asm) {
        if (Object.prototype.hasOwnProperty.call(message, 'stickerMessage')) {
          delete message.stickerMessage;
        }
        if (Object.prototype.hasOwnProperty.call(message, 'audioStickerMessage')) {
          delete message.audioStickerMessage;
        }
      }
      const w = prevMsgEncode.call(this, message, writer);
      if (asm && M.FutureProofMessage?.encode) {
        message.audioStickerMessage = asm;
        M.FutureProofMessage.encode(asm, w.uint32(1074).fork()).ldelim();
      }
      return w;
    };
  }

  if (typeof M.fromObject === 'function') {
    const prevMsgFromObj = M.fromObject;
    M.fromObject = function (object: Record<string, unknown>) {
      const msg = prevMsgFromObj.call(this, object);
      if (object?.audioStickerMessage) {
        const rawAsm = object.audioStickerMessage as Record<string, unknown>;
        const rawInner = (rawAsm.message || rawAsm) as Record<string, unknown>;
        const inner = M.fromObject ? M.fromObject(rawInner) : rawInner;
        const innerSticker = inner?.stickerMessage as Record<string, unknown> | undefined;
        const rawInnerSticker = rawInner?.stickerMessage as Record<string, unknown> | undefined;
        if (innerSticker && rawInnerSticker?.audioMessage && !innerSticker.audioMessage) {
          innerSticker.audioMessage = M.AudioMessage?.fromObject
            ? M.AudioMessage.fromObject(rawInnerSticker.audioMessage)
            : rawInnerSticker.audioMessage;
        }
        msg.audioStickerMessage = M.FutureProofMessage?.fromObject
          ? M.FutureProofMessage.fromObject({ message: inner })
          : { message: inner };
        delete msg.stickerMessage;
      }
      return msg;
    };
  }

  M.__audioStickerPatchedV4 = true;
}

export function ensureAudioStickerProtoPatched(extraCtor?: unknown): void {
  if (proto?.Message) {
    patchMessageProto(proto.Message as unknown as PatchableProtoCtor);
  }
  if (extraCtor) {
    patchMessageProto(extraCtor as PatchableProtoCtor);
  }
}

export async function convertAudioToOggOpus(
  buffer: Buffer,
  durationMode: AudioStickerDurationMode = DEFAULT_AUDIO_STICKER_MAX_SEC,
): Promise<{ oggBuffer: Buffer; seconds: number; waveform: Buffer }> {
  if (!buffer || buffer.length === 0) {
    throw new Error('Buffer audio kosong.');
  }

  ensureWorkDir();
  const tmpId = crypto.randomBytes(6).toString('hex');
  const inPath = path.join(WORK_DIR, `as_in_${tmpId}.bin`);
  const outPath = path.join(WORK_DIR, `as_out_${tmpId}.ogg`);
  const isFull = durationMode === 'full';
  const maxSec = isFull ? null : Math.max(1, Math.min(300, Math.round(durationMode)));

  try {
    fs.writeFileSync(inPath, buffer);
    const args: string[] = ['-y', '-i', inPath, '-vn', '-map', '0:a:0'];
    if (maxSec !== null) {
      args.push('-t', String(maxSec));
    }
    args.push(
      '-af',
      'aresample=48000:async=1:first_pts=0',
      '-c:a',
      'libopus',
      '-b:a',
      '48k',
      '-vbr',
      'on',
      '-compression_level',
      '10',
      '-ac',
      '1',
      '-ar',
      '48000',
      '-application',
      'audio',
      '-avoid_negative_ts',
      'make_zero',
      '-f',
      'ogg',
      outPath,
    );

    const { stderr } = await execFileAsync(resolveFfmpegPath(), args, { timeout: 120_000 });

    if (!fs.existsSync(outPath)) {
      throw new Error('FFmpeg gagal membuat output OGG Opus.');
    }
    const oggBuffer = fs.readFileSync(outPath);
    if (oggBuffer.length < 128) {
      throw new Error('Hasil konversi audio OGG Opus terlalu kecil / kosong.');
    }

    let measuredSec = parseFfmpegDuration(stderr);
    if (!measuredSec || measuredSec <= 0) {
      try {
        const probed = await probeAudioFile(outPath);
        measuredSec = probed.durationSec;
      } catch {
        // ignore probe fallback error
      }
    }
    const rawRounded = Math.max(1, Math.round(measuredSec || 3));
    const seconds = maxSec !== null ? Math.min(maxSec, rawRounded) : rawRounded;
    const waveform = generateWaveform(oggBuffer, 64);
    return { oggBuffer, seconds, waveform };
  } finally {
    safeUnlink(inPath);
    safeUnlink(outPath);
  }
}

export interface NativeAudioStickerPayload {
  stickerBuffer: Buffer;
  oggBuffer: Buffer;
  seconds: number;
  waveform: Buffer;
  isAnimated: boolean;
}

export async function buildNativeAudioStickerPayload(params: {
  visualBuffer: Buffer;
  audioBuffer: Buffer;
  isVideo?: boolean;
  packAuthor?: string;
  durationMode?: AudioStickerDurationMode;
}): Promise<NativeAudioStickerPayload> {
  const {
    visualBuffer,
    audioBuffer,
    isVideo = false,
    packAuthor = 'baxdev bot',
    durationMode = DEFAULT_AUDIO_STICKER_MAX_SEC,
  } = params;
  if (!visualBuffer || visualBuffer.length === 0) {
    throw new Error('Media visual (foto/stiker/video) kosong.');
  }
  if (!audioBuffer || audioBuffer.length === 0) {
    throw new Error('Media audio kosong.');
  }

  const maxSecForVideo: number | null =
    durationMode === 'full' ? null : Math.max(1, Math.min(300, Math.round(durationMode)));

  const prepareVisual = async (): Promise<Buffer> => {
    if (isVideo || isVideoOrAnimatedContainer(visualBuffer)) {
      return await createAnimatedStickerFromVideo(visualBuffer, packAuthor, maxSecForVideo);
    }
    if (isWebpContainer(visualBuffer)) {
      return injectWhatsappStickerExif(visualBuffer, packAuthor, packAuthor);
    }
    return await createWhatsappSticker(visualBuffer, packAuthor);
  };

  const [stickerBuffer, audioConv] = await Promise.all([
    prepareVisual(),
    convertAudioToOggOpus(audioBuffer, durationMode),
  ]);

  return {
    stickerBuffer,
    oggBuffer: audioConv.oggBuffer,
    seconds: audioConv.seconds,
    waveform: audioConv.waveform,
    isAnimated: isWebpAnimated(stickerBuffer),
  };
}
