import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import crypto, { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { WASocket } from '@whiskeysockets/baileys';
import { resolveFfmpegPath } from '../audio/ffmpeg.js';
import { normalizeWaPhone, store } from '../database/store.js';

const VOIP_CALL_STATE = {
  Idle: 0,
  PreacceptReceived: 2,
  Active: 6,
  Ending: 13,
} as const;

const SHA256_LEN = 32;
const LOW_WATERMARK_CHUNKS = 8;
const MAX_QUEUED_CHUNKS = 2048;
const DEFAULT_WARMUP_MS = 180;
const RING_TIMEOUT_1TO1_MS = 65_000;
const RING_TIMEOUT_GROUP_MS = 120_000;
const MAX_GROUP_CALL_PEERS = 31;
const MAX_MUSIC_QUEUE = 25;

interface BaileysCallerInternals {
  CallState: {
    Idle: number;
    PreacceptReceived: number;
    Active: number;
    Ending: number;
  };
  WasmEngine: new (config: Record<string, unknown>) => WasmEngineLike;
  RelayRtcTransport: new (config: {
    onTransportMessage: (data: Uint8Array, ip: string, port: number) => void;
    onIceRtt?: (rttMs: number, ip: string, port: number) => void;
  }) => RelayTransportLike;
  SignalingBridge: new (config: { sock: unknown }) => SignalingBridgeLike;
}

interface WasmStringList {
  push_back(v: string): void;
  delete?(): void;
}

interface RawWasmInstance {
  StringList: new () => WasmStringList;
  setABPropBool?: (key: string, value: boolean) => void;
  setABPropInt?: (key: string, value: number) => void;
  startVoipGroupCall?: (
    pnUserJids: WasmStringList,
    lidUserJids: WasmStringList,
    deviceJidsCsv: WasmStringList,
    callId: string,
    useVideo: boolean,
    groupJid: string,
    isLightWeight: boolean,
    scheduleId: string,
    chatName: string,
    chatIcon: string,
    callFromUI: number,
    lobbyEntryType: number,
    username: string,
  ) => unknown;
}

interface WasmEngineLike {
  initialize(): Promise<void>;
  isInitialized(): boolean;
  destroy(): void;
  initVoipStack(selfJid?: string, meUserJid?: string, selfLid?: string): void;
  waitForVoipStackReady(): Promise<void>;
  updateNetworkMedium(networkMedium: number, networkMtu?: number): void;
  startCall(options: {
    peerJid: string;
    peerPn: string;
    peerList?: string[];
    callId: string;
    isVideo: boolean;
    isLidCall?: boolean;
    isFromDialer?: boolean;
    extraData?: Uint8Array;
  }): unknown;
  endCall(reason?: number, sendTerminate?: boolean): void;
  setMute(muted: boolean): unknown;
  handleSignalingOffer?: (msg: Record<string, unknown>) => void;
  handleSignalingMessage?: (msg: Record<string, unknown>) => void;
  handleSignalingAck?: (msg: Record<string, unknown>) => void;
  handleSignalingReceipt?: (msg: Record<string, unknown>) => void;
  handleOnTransportMessage(data: Uint8Array, ip: string, port: number): void;
  updateIceRtt(rttMs: number, relayIp: string, relayPort: number): void;
  sendAudioData(data: Float32Array, ptr: number): void;
  malloc(size: number): number;
  free(ptr: number): void;
}

interface RelayTransportLike {
  updateRelayList(update: unknown): void;
  send(packet: Uint8Array, ip: string, port: number): number;
  closeAll(): Promise<void> | void;
}

interface SignalingBridgeLike {
  attachEngine(engine: WasmEngineLike): void;
  init(): Promise<void>;
  sendSignaling(peerJid: string, callId: string, xmlPayload: Uint8Array): void;
  processIncomingCall(node: unknown, engine: WasmEngineLike, activeCallId: string): void;
  processIncomingReceipt(node: unknown, engine: WasmEngineLike, activeCallId: string): void;
  resolveLid(pnJid: string): Promise<string | undefined>;
  discoverPeerDevices(peerLidJid: string): Promise<string[]>;
  ensureSessionsForPeers(jids: string[]): Promise<void>;
  issueTcToken(jid: string): Promise<boolean>;
  ensureTcToken(...jids: Array<string | undefined>): Promise<Uint8Array | undefined>;
}

export type MusicCallPhase = 'dialing' | 'ringing' | 'connected' | 'ended';

export interface MusicQueueItemInfo {
  id: string;
  title: string;
  durationSec: number;
  requestedBy?: string;
}

export interface ActiveMusicCallInfo {
  callId: string;
  isGroup: boolean;
  targetLabel: string;
  targetJid: string;
  trackTitle: string;
  phase: MusicCallPhase;
  muted: boolean;
  startedAt: string;
  connectedAt: string | null;
  durationSec: number;
  queue: MusicQueueItemInfo[];
}

export interface TrackChangedEvent {
  title: string;
  durationSec: number;
  remainingQueue: number;
  reason: 'next' | 'skip';
  requestedBy?: string;
}

export interface StartMusicCallParams {
  targetJid: string;
  targetPnHint?: string;
  targetLidHint?: string;
  targetLabel: string;
  trackTitle: string;
  audioFilePath: string;
  durationSec: number;
  onStatus?: (phase: MusicCallPhase, detail?: string) => void | Promise<void>;
  onTrackChanged?: (event: TrackChangedEvent) => void | Promise<void>;
  onCleanup?: () => void;
}

export interface GroupParticipantTarget {
  id: string;
  phoneNumber?: string;
  lid?: string;
}

export interface StartGroupMusicCallParams {
  groupJid: string;
  groupName: string;
  participants: GroupParticipantTarget[];
  trackTitle: string;
  audioFilePath: string;
  durationSec: number;
  onStatus?: (phase: MusicCallPhase, detail?: string) => void | Promise<void>;
  onTrackChanged?: (event: TrackChangedEvent) => void | Promise<void>;
  onCleanup?: () => void;
}

export interface EnqueueMusicTrackParams {
  title: string;
  audioFilePath: string;
  durationSec: number;
  requestedBy?: string;
  onCleanup?: () => void;
}

export interface EnqueueMusicTrackResult {
  position: number;
  call: ActiveMusicCallInfo;
}

export type SkipMusicTrackResult =
  | { ok: true; skippedTitle: string; nextTitle: string; nextDurationSec: number; remainingQueue: number }
  | { ok: false; reason: 'no_active_call' | 'empty_queue'; currentTitle?: string };

export interface ClearMusicQueueResult {
  ok: boolean;
  clearedCount: number;
  currentTitle?: string;
}

function toBareJid(jid: string): string {
  if (!jid) return jid;
  const at = jid.indexOf('@');
  if (at < 0) return jid;
  const user = jid.slice(0, at).split(':')[0];
  return `${user}@${jid.slice(at + 1)}`;
}

function jidUserPart(jid: string): string {
  const at = jid.indexOf('@');
  const raw = at >= 0 ? jid.slice(0, at) : jid;
  return raw.split(':')[0] || '';
}

function computeHkdf(key: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Uint8Array {
  const effectiveSalt = salt && salt.length > 0 ? Buffer.from(salt) : Buffer.alloc(SHA256_LEN, 0);
  const prk = createHmac('sha256', effectiveSalt).update(key).digest();
  const blocks = Math.ceil(length / SHA256_LEN);
  const okm = Buffer.alloc(blocks * SHA256_LEN);
  let prev = Buffer.alloc(0);
  for (let i = 1; i <= blocks; i += 1) {
    prev = createHmac('sha256', prk)
      .update(prev)
      .update(info)
      .update(Buffer.from([i]))
      .digest();
    prev.copy(okm, (i - 1) * SHA256_LEN);
  }
  return new Uint8Array(okm.buffer, okm.byteOffset, length);
}

function computeHmacSha256(data: Uint8Array, key: Uint8Array): Uint8Array {
  const result = createHmac('sha256', Buffer.from(key)).update(data).digest();
  return new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
}

function isCallReceiptNode(node: unknown): boolean {
  const n = node as { tag?: string; content?: Array<{ attrs?: Record<string, unknown> }> } | null;
  if (n?.tag !== 'receipt') return false;
  const child = Array.isArray(n.content) ? n.content[0] : null;
  return Boolean(child?.attrs?.['call-id'] || child?.attrs?.call_id);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const CAPTURE_LOADER_CODE = `
__d("CaptureVoipLoader", [], function(g, req, _impDef, _impAll, _unused, mod) {
  var names = [
    "WAWebVoipWebWasmLoader.worker",
    "WAWebVoipWebWasmLoader_ProdLab_internal.worker",
    "WAWebVoipWebWasmLoader_ProdLabvideo_internal.worker",
    "WAWebVoipWebWasmLoader"
  ];
  var orig = null;
  for (var i = 0; i < names.length; i++) {
    try {
      var cand = req(names[i]);
      if (typeof cand === "function") {
        orig = cand;
        break;
      }
      if (cand && typeof cand.default === "function") {
        orig = cand.default;
        break;
      }
    } catch (_err) {}
  }
  mod.exports = function(opts) {
    if (typeof orig !== "function") {
      return Promise.reject(new Error("WAWebVoipWebWasmLoader module not found"));
    }
    return orig(opts).then(function(inst) {
      if (
        typeof self !== "undefined" &&
        self.WhatsAppVoipWasmCallbacks &&
        typeof self.WhatsAppVoipWasmCallbacks.onCallEvent === "function"
      ) {
        self.WhatsAppVoipWasmCallbacks.onCallEvent({ eventType: -9001, eventDataJson: inst });
      }
      return inst;
    });
  };
});
`;

class PcmStreamFeeder {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private pending = Buffer.alloc(0);
  private queue: Float32Array[] = [];
  private emitTimer: NodeJS.Timeout | null = null;
  private nextEmitAtMs = 0;
  private warmupUntilMs = 0;
  private eof = false;
  private stopped = false;
  private endedNotified = false;
  private streamingActive = false;
  private currentFilePath = '';
  private decodedChunks = 0;
  private finishTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly sampleRate: number,
    private readonly channels: number,
    private readonly framesPerChunk: number,
    initialFilePath: string,
    initialStreamingActive: boolean,
    private readonly onChunk: (chunk: Float32Array) => void,
    private readonly onTrackFinished: () => void,
  ) {
    this.currentFilePath = initialFilePath;
    this.streamingActive = initialStreamingActive;
  }

  public start(): void {
    if (this.stopped) return;
    if (!this.emitTimer) {
      const chunkSamples = this.framesPerChunk * this.channels;
      const chunkIntervalMs = (this.framesPerChunk / this.sampleRate) * 1000;
      this.nextEmitAtMs = 0;
      this.scheduleNext(chunkSamples, chunkIntervalMs);
    }
    if (this.streamingActive && !this.proc && !this.eof && this.currentFilePath) {
      this.spawnDecoder();
    }
  }

  public setStreamingActive(active: boolean): void {
    if (this.stopped) return;
    const prev = this.streamingActive;
    this.streamingActive = active;
    if (active && !prev && !this.proc && !this.eof && this.currentFilePath) {
      this.spawnDecoder();
    }
  }

  public loadTrack(audioFilePath: string): void {
    if (this.stopped) return;
    this.killDecoder();
    if (this.finishTimer) {
      clearTimeout(this.finishTimer);
      this.finishTimer = null;
    }
    this.currentFilePath = audioFilePath;
    this.pending = Buffer.alloc(0);
    this.queue = [];
    this.eof = false;
    this.endedNotified = false;
    this.decodedChunks = 0;
    this.warmupUntilMs = Date.now() + DEFAULT_WARMUP_MS;
    if (this.streamingActive && this.currentFilePath) {
      this.spawnDecoder();
    }
  }

  public stop(): void {
    this.stopped = true;
    this.streamingActive = false;
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    if (this.finishTimer) {
      clearTimeout(this.finishTimer);
      this.finishTimer = null;
    }
    this.killDecoder();
    this.pending = Buffer.alloc(0);
    this.queue = [];
  }

  private killDecoder(): void {
    const proc = this.proc;
    this.proc = null;
    if (proc) {
      try {
        proc.removeAllListeners();
        proc.stdout?.removeAllListeners();
        proc.stderr?.removeAllListeners();
        proc.kill('SIGTERM');
      } catch {
        // ignore kill error
      }
    }
  }

  private spawnDecoder(): void {
    if (this.stopped || this.proc || !this.currentFilePath || !fs.existsSync(this.currentFilePath)) {
      if (!this.currentFilePath || !fs.existsSync(this.currentFilePath)) {
        this.eof = true;
      }
      return;
    }

    const chunkSamples = this.framesPerChunk * this.channels;
    const chunkBytes = chunkSamples * Float32Array.BYTES_PER_ELEMENT;
    const ffmpegBin = resolveFfmpegPath();

    const proc = spawn(ffmpegBin, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-thread_queue_size',
      '512',
      '-i',
      this.currentFilePath,
      '-vn',
      '-f',
      'f32le',
      '-ac',
      String(this.channels),
      '-ar',
      String(this.sampleRate),
      'pipe:1',
    ]);
    this.proc = proc;
    this.eof = false;
    this.endedNotified = false;
    this.decodedChunks = 0;
    this.warmupUntilMs = Date.now() + DEFAULT_WARMUP_MS;

    const drainPending = (flushFinal: boolean) => {
      while (this.pending.length >= chunkBytes) {
        const frame = this.pending.subarray(0, chunkBytes);
        this.pending = this.pending.subarray(chunkBytes);
        const out = new Float32Array(chunkSamples);
        out.set(new Float32Array(frame.buffer, frame.byteOffset, chunkSamples));
        this.queue.push(out);
        this.decodedChunks += 1;
      }
      if (flushFinal && this.pending.length > 0) {
        const padded = Buffer.alloc(chunkBytes);
        this.pending.copy(padded, 0, 0, Math.min(this.pending.length, chunkBytes));
        this.pending = Buffer.alloc(0);
        const out = new Float32Array(chunkSamples);
        out.set(new Float32Array(padded.buffer, padded.byteOffset, chunkSamples));
        this.queue.push(out);
        this.decodedChunks += 1;
      }
    };

    proc.stdout.on('data', (chunk: Buffer) => {
      if (this.stopped || this.proc !== proc) return;
      this.pending = Buffer.concat([this.pending, chunk]);
      drainPending(false);
      if (this.queue.length >= MAX_QUEUED_CHUNKS && !proc.stdout.isPaused()) {
        proc.stdout.pause();
      }
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      const msg = chunk.toString().trim();
      if (msg) {
        store.addLog('WARN', 'VOIP_FFMPEG', msg.slice(0, 220));
      }
    });

    proc.on('close', (code) => {
      if (this.proc !== proc) return;
      drainPending(true);
      this.eof = true;
      this.proc = null;
      if (this.decodedChunks === 0) {
        store.addLog(
          'WARN',
          'VOIP_FFMPEG',
          `FFmpeg closed with 0 PCM chunks (exit=${code ?? 'unknown'}) for ${path.basename(this.currentFilePath)}`,
        );
      }
    });

    proc.on('error', (err) => {
      if (this.proc !== proc) return;
      store.addLog('ERROR', 'VOIP_FFMPEG', `FFmpeg spawn failed: ${err.message}`);
      this.eof = true;
      this.proc = null;
    });
  }

  private scheduleNext(chunkSamples: number, chunkIntervalMs: number): void {
    if (this.stopped) return;
    const now = Date.now();
    if (this.nextEmitAtMs === 0) this.nextEmitAtMs = now;
    const delayMs = Math.max(0, this.nextEmitAtMs - now);

    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      if (this.stopped) return;

      if (!this.streamingActive) {
        // Keep the VoIP uplink warm with silence until the call/voice chat reaches connected state
        this.onChunk(new Float32Array(chunkSamples));
        this.nextEmitAtMs += chunkIntervalMs;
        this.scheduleNext(chunkSamples, chunkIntervalMs);
        return;
      }

      if (!this.eof && this.queue.length < LOW_WATERMARK_CHUNKS && Date.now() < this.warmupUntilMs) {
        this.nextEmitAtMs = Date.now() + 10;
        this.scheduleNext(chunkSamples, chunkIntervalMs);
        return;
      }

      const nextChunk = this.queue.shift();
      if (nextChunk) {
        this.onChunk(nextChunk);
      } else {
        this.onChunk(new Float32Array(chunkSamples));
        if (this.eof && !this.endedNotified) {
          this.endedNotified = true;
          this.finishTimer = setTimeout(() => {
            this.finishTimer = null;
            if (!this.stopped) {
              this.onTrackFinished();
            }
          }, 550);
          // Keep the timer ticking so queued track swap stays seamless!
        }
      }

      if (this.proc?.stdout.isPaused() && this.queue.length <= MAX_QUEUED_CHUNKS / 4) {
        this.proc.stdout.resume();
      }

      this.nextEmitAtMs += chunkIntervalMs;
      this.scheduleNext(chunkSamples, chunkIntervalMs);
    }, delayMs);
  }
}

interface InternalQueuedTrack {
  id: string;
  title: string;
  audioFilePath: string;
  durationSec: number;
  requestedBy?: string;
  onCleanup?: () => void;
}

interface InternalActiveCall {
  callId: string;
  isGroup: boolean;
  groupJid?: string;
  targetLabel: string;
  targetJid: string;
  trackTitle: string;
  audioFilePath: string;
  durationSec: number;
  phase: MusicCallPhase;
  muted: boolean;
  startedAt: string;
  connectedAt: string | null;
  ringTimer: NodeJS.Timeout | null;
  endTimer: NodeJS.Timeout | null;
  ended: boolean;
  queue: InternalQueuedTrack[];
  trackCleanup?: () => void;
  onStatus?: (phase: MusicCallPhase, detail?: string) => void | Promise<void>;
  onTrackChanged?: (event: TrackChangedEvent) => void | Promise<void>;
}

class WhatsappVoipCallerManager {
  private sock: WASocket | null = null;
  private internalsPromise: Promise<BaileysCallerInternals> | null = null;
  private engine: WasmEngineLike | null = null;
  private rawWasmInstance: RawWasmInstance | null = null;
  private relay: RelayTransportLike | null = null;
  private signaling: SignalingBridgeLike | null = null;
  private proxiedEngine: WasmEngineLike | null = null;
  private engineInitPromise: Promise<void> | null = null;

  private activeCall: InternalActiveCall | null = null;
  private feeder: PcmStreamFeeder | null = null;
  private capturePtr = 0;
  private captureStarted = false;
  private captureSampleRate = 16000;
  private captureChannels = 1;
  private captureFramesPerChunk = 320;
  private pendingGroupCallRoomStanzas = new Map<string, number>();

  private callNodeListener: ((node: unknown) => void) | null = null;
  private receiptNodeListener: ((node: unknown) => void) | null = null;

  private async loadInternals(): Promise<BaileysCallerInternals> {
    if (!this.internalsPromise) {
      this.internalsPromise = (async () => {
        const distDir = path.resolve(process.cwd(), 'node_modules/baileys-caller/dist');
        const [wasmMod, relayMod, signalingMod, typesMod] = await Promise.all([
          import(pathToFileURL(path.join(distDir, 'wasm-engine.mjs')).href),
          import(pathToFileURL(path.join(distDir, 'relay-transport.mjs')).href),
          import(pathToFileURL(path.join(distDir, 'signaling.mjs')).href),
          import(pathToFileURL(path.join(distDir, 'types.mjs')).href),
        ]);
        return {
          CallState: typesMod.CallState ?? VOIP_CALL_STATE,
          WasmEngine: wasmMod.WasmEngine,
          RelayRtcTransport: relayMod.RelayRtcTransport,
          SignalingBridge: signalingMod.SignalingBridge,
        };
      })();
    }
    return this.internalsPromise;
  }

  public attachSocket(sock: WASocket): void {
    if (this.sock === sock) return;
    this.detachSocket();
    this.sock = sock;

    const wsAny = (sock as unknown as {
      ws?: {
        on?: (ev: string, fn: (node: unknown) => void) => void;
        off?: (ev: string, fn: (node: unknown) => void) => void;
      };
    }).ws;

    if (wsAny?.on) {
      this.callNodeListener = (node: unknown) => {
        const engineTarget = this.proxiedEngine ?? this.engine;
        if (this.sock !== sock || !this.signaling || !engineTarget) return;
        this.signaling.processIncomingCall(node, engineTarget, this.activeCall?.callId ?? '');
      };
      this.receiptNodeListener = (node: unknown) => {
        const engineTarget = this.proxiedEngine ?? this.engine;
        if (this.sock !== sock || !this.signaling || !engineTarget) return;
        if (!isCallReceiptNode(node)) return;
        this.signaling.processIncomingReceipt(node, engineTarget, this.activeCall?.callId ?? '');
      };
      wsAny.on('CB:call', this.callNodeListener);
      wsAny.on('CB:receipt', this.receiptNodeListener);
    }
  }

  public detachSocket(): void {
    const prevSock = this.sock;
    this.forceEndActiveCall('socket_closed');

    if (prevSock) {
      const wsAny = (prevSock as unknown as {
        ws?: {
          off?: (ev: string, fn: (node: unknown) => void) => void;
          removeListener?: (ev: string, fn: (node: unknown) => void) => void;
        };
      }).ws;
      if (this.callNodeListener) {
        wsAny?.off?.('CB:call', this.callNodeListener);
        wsAny?.removeListener?.('CB:call', this.callNodeListener);
      }
      if (this.receiptNodeListener) {
        wsAny?.off?.('CB:receipt', this.receiptNodeListener);
        wsAny?.removeListener?.('CB:receipt', this.receiptNodeListener);
      }
    }

    this.callNodeListener = null;
    this.receiptNodeListener = null;
    this.sock = null;
    this.engineInitPromise = null;

    try {
      void this.relay?.closeAll();
    } catch {
      // ignore relay cleanup error
    }
    try {
      this.engine?.destroy();
    } catch {
      // ignore wasm destroy error
    }
    this.relay = null;
    this.signaling = null;
    this.engine = null;
    this.proxiedEngine = null;
    this.rawWasmInstance = null;
    this.capturePtr = 0;
    this.captureStarted = false;
    this.pendingGroupCallRoomStanzas.clear();
  }

  private normalizeCallPeerJid(peerJid: string | undefined): string {
    const raw = String(peerJid ?? '').trim();
    if (!raw) return raw;
    const call = this.activeCall;
    if (!call) return raw;

    const user = jidUserPart(raw);
    if (call.callId && user && user.toUpperCase() === call.callId.toUpperCase() && !raw.endsWith('@call')) {
      return `${call.callId}@call`;
    }
    if (call.isGroup && call.groupJid) {
      const groupUser = jidUserPart(call.groupJid);
      if (groupUser && user === groupUser && !raw.endsWith('@g.us')) {
        return call.groupJid;
      }
    }
    return raw;
  }

  private createProxiedEngineForSignaling(engine: WasmEngineLike): WasmEngineLike {
    const normalizePayloadMsg = (msg: Record<string, unknown>) => {
      if (!msg || typeof msg !== 'object') return msg;
      const fixedPeer = this.normalizeCallPeerJid(typeof msg.peerJid === 'string' ? msg.peerJid : undefined);
      if (fixedPeer && fixedPeer !== msg.peerJid) {
        return { ...msg, peerJid: fixedPeer };
      }
      return msg;
    };

    return new Proxy(engine as unknown as Record<string, unknown>, {
      get: (target, prop, receiver) => {
        if (
          prop === 'handleSignalingAck' ||
          prop === 'handleSignalingMessage' ||
          prop === 'handleSignalingReceipt' ||
          prop === 'handleSignalingOffer'
        ) {
          const origFn = Reflect.get(target, prop, receiver) as ((msg: Record<string, unknown>) => void) | undefined;
          return (msg: Record<string, unknown>) => origFn?.call(target, normalizePayloadMsg(msg));
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? (value as Function).bind(target) : value;
      },
    }) as unknown as WasmEngineLike;
  }

  private handleOutboundSignalingXmpp(peerJid: string, callId: string, xmlPayload: Uint8Array): void {
    const signaling = this.signaling;
    if (!signaling) return;
    if (this.activeCall?.isGroup && peerJid.endsWith('@call')) {
      const key = callId || this.activeCall.callId;
      this.pendingGroupCallRoomStanzas.set(key, (this.pendingGroupCallRoomStanzas.get(key) || 0) + 1);
    }
    signaling.sendSignaling(peerJid, callId, xmlPayload);
  }

  private createProxiedSocketForSignaling(sock: WASocket): unknown {
    return new Proxy(sock as unknown as Record<string, unknown>, {
      get: (target, prop, receiver) => {
        if (prop === 'sendNode') {
          const origSendNode = Reflect.get(target, prop, receiver) as (node: {
            tag?: string;
            attrs?: Record<string, string>;
            content?: unknown;
          }) => Promise<unknown>;
          return async (node: {
            tag?: string;
            attrs?: Record<string, string>;
            content?: unknown;
          }) => {
            const active = this.activeCall;
            const origAttrs = node?.attrs;
            if (active && node?.tag === 'call' && origAttrs) {
              let nextTo = this.normalizeCallPeerJid(origAttrs.to);
              const firstChild = Array.isArray(node.content)
                ? (node.content[0] as {
                    tag?: string;
                    attrs?: Record<string, string>;
                    content?: unknown;
                  } | undefined)
                : undefined;

              if (active.isGroup && active.groupJid) {
                const roomPending = this.pendingGroupCallRoomStanzas.get(active.callId) || 0;
                const isGroupOffer =
                  firstChild?.tag === 'offer' &&
                  (firstChild.attrs?.['group-jid'] === active.groupJid ||
                    firstChild.attrs?.lightweight === '1' ||
                    roomPending > 0);
                const childCallId = String(firstChild?.attrs?.['call-id'] ?? '');
                const matchesActiveCall = !childCallId || childCallId === active.callId;

                if (roomPending > 0 && matchesActiveCall) {
                  this.pendingGroupCallRoomStanzas.set(active.callId, roomPending - 1);
                  nextTo = `${active.callId}@call`;
                } else if (isGroupOffer) {
                  nextTo = `${active.callId}@call`;
                }

                // Guarantee silent lightweight voice chat attributes on group offer
                if (firstChild?.tag === 'offer' && matchesActiveCall) {
                  const childAttrs: Record<string, string> = {
                    ...(firstChild.attrs || {}),
                    'group-jid': active.groupJid,
                    lightweight: '1',
                  };
                  const existingChildren = Array.isArray(firstChild.content)
                    ? [...(firstChild.content as Array<{ tag?: string; attrs?: Record<string, string> }>)]
                    : [];
                  const hasSilence = existingChildren.some((c) => c?.tag === 'silence');
                  if (!hasSilence) {
                    existingChildren.push({ tag: 'silence', attrs: { reason: 'lightweight' } });
                  }
                  const updatedChild = {
                    ...firstChild,
                    attrs: childAttrs,
                    content: existingChildren,
                  };
                  const restChildren = Array.isArray(node.content) ? node.content.slice(1) : [];
                  node = {
                    ...node,
                    content: [updatedChild, ...restChildren],
                  };
                }
              }

              if (nextTo && nextTo !== origAttrs.to) {
                node = {
                  ...node,
                  attrs: {
                    ...origAttrs,
                    to: nextTo,
                  },
                };
              }
            }
            return origSendNode.call(target, node);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? (value as Function).bind(target) : value;
      },
    });
  }

  private applyVoiceChatAbProps(): void {
    try {
      this.rawWasmInstance?.setABPropBool?.('enable_silent_offer', true);
      this.rawWasmInstance?.setABPropBool?.('enable_ring_for_gc_on_offer_expire', false);
    } catch {
      // ignore ABProp override failure
    }
  }

  private async ensureVoipReady(): Promise<void> {
    if (!this.sock) {
      throw new Error('WhatsApp socket belum terhubung.');
    }
    if (this.engine && this.signaling && this.relay && this.engine.isInitialized()) {
      return;
    }
    if (this.engineInitPromise) {
      return this.engineInitPromise;
    }

    const attachedSock = this.sock;
    this.engineInitPromise = (async () => {
      const { WasmEngine, RelayRtcTransport, SignalingBridge } = await this.loadInternals();
      if (this.sock !== attachedSock) {
        throw new Error('WhatsApp socket berubah saat inisialisasi VoIP.');
      }

      const proxiedSock = this.createProxiedSocketForSignaling(attachedSock);
      const signaling = new SignalingBridge({ sock: proxiedSock });
      await signaling.init();

      const relay = new RelayRtcTransport({
        onTransportMessage: (data, ip, port) => this.engine?.handleOnTransportMessage(data, ip, port),
        onIceRtt: (rttMs, ip, port) => this.engine?.updateIceRtt(rttMs, ip, port),
      });

      // IMPORTANT: WasmEngine only registers static global callbacks on the first instance!
      // All callbacks MUST delegate through `this` so reconnects never hit stale dead closures.
      const engine = new WasmEngine({
        loaderCode: CAPTURE_LOADER_CODE,
        loaderModuleName: 'CaptureVoipLoader',
        enableLogs: false,
        callbacks: {
          onSignalingXmpp: (peerJid: string, callId: string, xmlPayload: Uint8Array) =>
            this.handleOutboundSignalingXmpp(peerJid, callId, xmlPayload),
          onCallEvent: (eventType: number, eventData: unknown) =>
            this.handleCallEvent(eventType, eventData),
          sendDataToRelay: (data: Uint8Array, ip: string, port: number) =>
            this.relay?.send(data, ip, port) ?? 0,
          onAudioCaptureInit: (cfg: { sampleRate?: number; channels?: number; framesPerChunk?: number }) =>
            this.handleAudioCaptureInit(cfg),
          onAudioCaptureStart: () => this.handleAudioCaptureStart(),
          onAudioCaptureStop: () => this.handleAudioCaptureStop(),
          cryptoHkdf: computeHkdf,
          hmacSha256: computeHmacSha256,
        },
      });

      await engine.initialize();

      if (this.sock !== attachedSock) {
        engine.destroy();
        await relay.closeAll();
        throw new Error('WhatsApp socket terputus sebelum VoIP siap.');
      }

      const proxiedEngine = this.createProxiedEngineForSignaling(engine);
      signaling.attachEngine(proxiedEngine);

      const selfPnJid = attachedSock.authState.creds.me?.id || attachedSock.user?.id || '';
      let selfLidJid =
        (attachedSock.authState.creds.me as { lid?: string } | undefined)?.lid ||
        (attachedSock.user as { lid?: string } | undefined)?.lid ||
        '';
      if (!selfLidJid && selfPnJid) {
        try {
          const foundSelfLid = await signaling.resolveLid(toBareJid(selfPnJid));
          if (foundSelfLid) selfLidJid = foundSelfLid;
        } catch {
          // ignore self LID fallback failure
        }
      }

      this.signaling = signaling;
      this.relay = relay;
      this.engine = engine;
      this.proxiedEngine = proxiedEngine;

      engine.initVoipStack(selfPnJid, toBareJid(selfPnJid), selfLidJid);
      await engine.waitForVoipStackReady();
      this.applyVoiceChatAbProps();

      try {
        engine.updateNetworkMedium(2, 0);
      } catch {
        // ignore network medium error
      }

      store.addLog('INFO', 'VOIP_CALLER', 'WhatsApp WASM VoIP stack initialized and ready');
    })();

    try {
      await this.engineInitPromise;
    } catch (err) {
      this.engineInitPromise = null;
      throw err;
    }
  }

  public async warmupEngine(): Promise<void> {
    await this.ensureVoipReady();
  }

  public getActiveCallInfo(): ActiveMusicCallInfo | null {
    if (!this.activeCall || this.activeCall.ended) return null;
    return {
      callId: this.activeCall.callId,
      isGroup: this.activeCall.isGroup,
      targetLabel: this.activeCall.targetLabel,
      targetJid: this.activeCall.targetJid,
      trackTitle: this.activeCall.trackTitle,
      phase: this.activeCall.phase,
      muted: this.activeCall.muted,
      startedAt: this.activeCall.startedAt,
      connectedAt: this.activeCall.connectedAt,
      durationSec: this.activeCall.durationSec,
      queue: this.activeCall.queue.map((q) => ({
        id: q.id,
        title: q.title,
        durationSec: q.durationSec,
        requestedBy: q.requestedBy,
      })),
    };
  }

  public enqueueTrack(params: EnqueueMusicTrackParams): EnqueueMusicTrackResult {
    const current = this.activeCall;
    if (!current || current.ended) {
      throw new Error('Tidak ada panggilan musik yang sedang aktif.');
    }
    if (current.queue.length >= MAX_MUSIC_QUEUE) {
      throw new Error(`Antrean musik sudah penuh (maksimal ${MAX_MUSIC_QUEUE} lagu).`);
    }

    const item: InternalQueuedTrack = {
      id: `mq_${crypto.randomBytes(4).toString('hex')}`,
      title: params.title,
      audioFilePath: params.audioFilePath,
      durationSec: Math.max(15, params.durationSec || 180),
      requestedBy: params.requestedBy,
      onCleanup: params.onCleanup,
    };
    current.queue.push(item);

    return {
      position: current.queue.length,
      call: this.getActiveCallInfo()!,
    };
  }

  public skipCurrentTrack(): SkipMusicTrackResult {
    const current = this.activeCall;
    if (!current || current.ended) {
      return { ok: false, reason: 'no_active_call' };
    }
    if (current.queue.length === 0) {
      return { ok: false, reason: 'empty_queue', currentTitle: current.trackTitle };
    }

    const skippedTitle = current.trackTitle;
    const switched = this.advanceToNextQueuedTrack('skip');
    if (!switched) {
      return { ok: false, reason: 'empty_queue', currentTitle: current.trackTitle };
    }
    return {
      ok: true,
      skippedTitle,
      nextTitle: switched.title,
      nextDurationSec: switched.durationSec,
      remainingQueue: current.queue.length,
    };
  }

  public clearQueue(): ClearMusicQueueResult {
    const current = this.activeCall;
    if (!current || current.ended) {
      return { ok: false, clearedCount: 0 };
    }
    const removed = current.queue.splice(0, current.queue.length);
    for (const item of removed) {
      try {
        item.onCleanup?.();
      } catch {
        // ignore cleanup error
      }
    }
    return {
      ok: true,
      clearedCount: removed.length,
      currentTitle: current.trackTitle,
    };
  }

  public setMuted(muted: boolean): boolean {
    if (!this.activeCall || this.activeCall.ended || !this.engine) {
      return false;
    }
    try {
      this.engine.setMute(muted);
      this.activeCall.muted = muted;
      return true;
    } catch {
      return false;
    }
  }

  public stopActiveCall(reason = 'stopped_by_user'): boolean {
    if (!this.activeCall) return false;
    this.forceEndActiveCall(reason);
    return true;
  }

  private scheduleEndTimerForCurrentTrack(record: InternalActiveCall): void {
    if (record.endTimer) {
      clearTimeout(record.endTimer);
      record.endTimer = null;
    }
    const durationMs = Math.min(20 * 60_000, Math.max(25_000, (record.durationSec || 180) * 1000 + 12_000));
    const callId = record.callId;
    const expectedTitle = record.trackTitle;
    record.endTimer = setTimeout(() => {
      const active = this.activeCall;
      if (!active || active.ended || active.callId !== callId) return;
      if (active.trackTitle !== expectedTitle) return;
      if (active.queue.length > 0) {
        this.advanceToNextQueuedTrack('next');
      } else {
        this.forceEndActiveCall('duration_limit');
      }
    }, durationMs);
  }

  private advanceToNextQueuedTrack(reason: 'next' | 'skip'): InternalQueuedTrack | null {
    const current = this.activeCall;
    if (!current || current.ended || current.queue.length === 0) {
      return null;
    }

    const nextTrack = current.queue.shift()!;
    const prevCleanup = current.trackCleanup;
    current.trackTitle = nextTrack.title;
    current.audioFilePath = nextTrack.audioFilePath;
    current.durationSec = nextTrack.durationSec;
    current.trackCleanup = nextTrack.onCleanup;
    this.scheduleEndTimerForCurrentTrack(current);

    if (this.feeder) {
      this.feeder.loadTrack(nextTrack.audioFilePath);
      this.feeder.setStreamingActive(current.phase === 'connected');
    } else if (this.captureStarted) {
      this.startFeederForCurrentTrack();
    }

    try {
      prevCleanup?.();
    } catch {
      // ignore cleanup error
    }

    try {
      void current.onTrackChanged?.({
        title: nextTrack.title,
        durationSec: nextTrack.durationSec,
        remainingQueue: current.queue.length,
        reason,
        requestedBy: nextTrack.requestedBy,
      });
    } catch {
      // ignore callback error
    }

    store.addLog(
      'INFO',
      'VOIP_CALLER',
      `Switched call (${current.callId}) track [${reason}] -> ${nextTrack.title} (remaining queue: ${current.queue.length})`,
    );
    return nextTrack;
  }

  private async resolvePeerPnAndLid(
    rawTarget: string,
    pnHint?: string,
    lidHint?: string,
  ): Promise<{ pnJid: string; lidJid: string }> {
    if (!this.sock || !this.signaling) {
      throw new Error('Socket belum siap.');
    }

    const lidMapping = (this.sock.signalRepository as {
      lidMapping?: {
        getLIDForPN?: (pn: string) => Promise<string | undefined>;
        getPNForLID?: (lid: string) => Promise<string | undefined>;
      };
    }).lidMapping;

    const cleanTarget = toBareJid(rawTarget.trim());
    let lidJid = lidHint ? toBareJid(lidHint) : '';
    let pnJid = pnHint ? toBareJid(pnHint) : '';

    if (cleanTarget.endsWith('@lid')) {
      lidJid = cleanTarget;
      if (!pnJid && lidMapping?.getPNForLID) {
        try {
          const resolvedPn = await lidMapping.getPNForLID(lidJid);
          if (resolvedPn) pnJid = toBareJid(resolvedPn);
        } catch {
          // ignore
        }
      }
      if (!pnJid) {
        pnJid = lidJid;
      }
    } else {
      const digits = cleanTarget.endsWith('@s.whatsapp.net')
        ? jidUserPart(cleanTarget)
        : normalizeWaPhone(cleanTarget);
      if (!digits || digits.length < 7) {
        throw new Error('Nomor atau target WhatsApp tidak valid.');
      }
      pnJid = `${digits}@s.whatsapp.net`;

      if (!lidJid) {
        try {
          const resolved = await this.signaling.resolveLid(pnJid);
          if (resolved) lidJid = toBareJid(resolved);
        } catch {
          // ignore
        }
      }

      if (!lidJid) {
        try {
          const waCheck = await this.sock.onWhatsApp(digits);
          const first = Array.isArray(waCheck) ? waCheck[0] : undefined;
          if (first && first.exists === false) {
            throw new Error(`Nomor +${digits} tidak terdaftar di WhatsApp.`);
          }
          const maybeLid = (first as { lid?: string } | undefined)?.lid;
          if (maybeLid) lidJid = toBareJid(maybeLid);
        } catch (checkErr) {
          if (checkErr instanceof Error && checkErr.message.includes('tidak terdaftar')) {
            throw checkErr;
          }
        }
      }

      if (!lidJid) {
        try {
          await this.sock.getUSyncDevices([pnJid], true, false);
          const retryLid = await this.signaling.resolveLid(pnJid);
          if (retryLid) lidJid = toBareJid(retryLid);
        } catch {
          // ignore
        }
      }
    }

    if (!lidJid) {
      throw new Error(
        `Gagal resolve WhatsApp LID untuk ${pnJid}. Pastikan nomor terdaftar dan pernah aktif di chat.`,
      );
    }

    return { pnJid, lidJid };
  }

  public async startMusicCall(params: StartMusicCallParams): Promise<ActiveMusicCallInfo> {
    if (!this.sock) {
      throw new Error('Bot WhatsApp belum terhubung.');
    }
    if (this.activeCall && !this.activeCall.ended) {
      throw new Error(
        `Sedang ada panggilan musik aktif (${this.activeCall.trackTitle} ke ${this.activeCall.targetLabel}). Ketik .addmusic <judul> untuk antrean atau .stopmusic untuk berhenti.`,
      );
    }

    await this.ensureVoipReady();
    if (!this.engine || !this.signaling || !this.sock) {
      throw new Error('VoIP engine tidak tersedia.');
    }

    const { pnJid, lidJid } = await this.resolvePeerPnAndLid(
      params.targetJid,
      params.targetPnHint,
      params.targetLidHint,
    );

    for (const jid of new Set([pnJid, lidJid].filter(Boolean))) {
      try {
        await this.sock.presenceSubscribe(jid);
      } catch {
        // ignore presence subscribe error
      }
    }
    await delay(500);

    const peerDevices = await this.signaling.discoverPeerDevices(lidJid).catch(() => []);
    const deviceList = peerDevices.length ? peerDevices : [toBareJid(lidJid)];
    await this.signaling.ensureSessionsForPeers(deviceList);
    await delay(350);
    await this.signaling.issueTcToken(lidJid);
    const tcToken = await this.signaling.ensureTcToken(lidJid, pnJid);

    const callId = ('00' + crypto.randomBytes(16).toString('hex').slice(2)).toUpperCase();
    this.captureStarted = false;

    const record: InternalActiveCall = {
      callId,
      isGroup: false,
      targetLabel: params.targetLabel,
      targetJid: pnJid,
      trackTitle: params.trackTitle,
      audioFilePath: params.audioFilePath,
      durationSec: params.durationSec,
      phase: 'dialing',
      muted: false,
      startedAt: new Date().toISOString(),
      connectedAt: null,
      ringTimer: setTimeout(() => {
        if (this.activeCall?.callId === callId && this.activeCall.phase !== 'connected') {
          this.forceEndActiveCall('no_answer');
        }
      }, RING_TIMEOUT_1TO1_MS),
      endTimer: null,
      ended: false,
      queue: [],
      trackCleanup: params.onCleanup,
      onStatus: params.onStatus,
      onTrackChanged: params.onTrackChanged,
    };
    this.scheduleEndTimerForCurrentTrack(record);

    this.activeCall = record;
    void record.onStatus?.('dialing');

    try {
      this.engine.startCall({
        peerJid: lidJid,
        peerPn: pnJid,
        peerList: deviceList,
        callId,
        isVideo: false,
        isLidCall: true,
        isFromDialer: false,
        extraData: tcToken,
      });
    } catch (err) {
      this.forceEndActiveCall(err instanceof Error ? err.message : 'start_call_failed');
      throw err;
    }

    store.addLog(
      'INFO',
      'VOIP_CALLER',
      `Placed 1:1 music call (${callId}) to ${params.targetLabel} [${params.trackTitle}]`,
    );

    return this.getActiveCallInfo()!;
  }

  public async startGroupMusicCall(params: StartGroupMusicCallParams): Promise<ActiveMusicCallInfo> {
    if (!this.sock) {
      throw new Error('Bot WhatsApp belum terhubung.');
    }
    if (this.activeCall && !this.activeCall.ended) {
      throw new Error(
        `Sedang ada panggilan musik aktif (${this.activeCall.trackTitle}). Ketik .addmusic <judul> untuk menambah antrean atau .stopmusic untuk berhenti.`,
      );
    }

    await this.ensureVoipReady();
    if (!this.engine || !this.signaling || !this.sock) {
      throw new Error('VoIP engine tidak tersedia.');
    }
    if (typeof this.rawWasmInstance?.startVoipGroupCall !== 'function') {
      throw new Error(
        'Fungsi startVoipGroupCall tidak tersedia pada instance WASM VoIP saat ini. Gunakan .music @member <judul> untuk panggilan 1:1.',
      );
    }

    this.applyVoiceChatAbProps();

    const selfPnUser = jidUserPart(this.sock.user?.id || this.sock.authState.creds.me?.id || '');
    const selfLidUser = jidUserPart(
      (this.sock.user as { lid?: string } | undefined)?.lid ||
        (this.sock.authState.creds.me as { lid?: string } | undefined)?.lid ||
        '',
    );

    const lidMapping = (this.sock.signalRepository as {
      lidMapping?: {
        getLIDForPN?: (pn: string) => Promise<string | undefined>;
        getPNForLID?: (lid: string) => Promise<string | undefined>;
      };
    }).lidMapping;

    interface CandidatePeer {
      pnJid: string;
      lidJid: string;
    }

    const candidates: CandidatePeer[] = [];
    const seenKeys = new Set<string>();

    for (const p of params.participants) {
      if (candidates.length >= MAX_GROUP_CALL_PEERS * 2) break;
      const idUser = jidUserPart(p.id);
      const phoneUser = p.phoneNumber ? jidUserPart(p.phoneNumber) : '';
      const lidUser = p.lid ? jidUserPart(p.lid) : '';
      if (
        (selfPnUser && (idUser === selfPnUser || phoneUser === selfPnUser)) ||
        (selfLidUser && (idUser === selfLidUser || lidUser === selfLidUser))
      ) {
        continue;
      }

      let lidJid = p.lid ? toBareJid(p.lid) : p.id.endsWith('@lid') ? toBareJid(p.id) : '';
      let pnJid = p.phoneNumber
        ? `${jidUserPart(p.phoneNumber)}@s.whatsapp.net`
        : p.id.endsWith('@s.whatsapp.net')
          ? toBareJid(p.id)
          : '';

      if (!lidJid && pnJid) {
        try {
          const found = await this.signaling.resolveLid(pnJid);
          if (found) lidJid = toBareJid(found);
        } catch {
          // ignore
        }
      }
      if (!pnJid && lidJid && lidMapping?.getPNForLID) {
        try {
          const found = await lidMapping.getPNForLID(lidJid);
          if (found) pnJid = toBareJid(found);
        } catch {
          // ignore
        }
      }

      const dedupKey = lidJid || pnJid;
      if (!dedupKey || seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
      candidates.push({ pnJid, lidJid });
    }

    // Batch-resolve missing LIDs via onWhatsApp + USyncDevices so group members are never dropped
    const missingPnPeers = candidates.filter((c) => !c.lidJid && c.pnJid.endsWith('@s.whatsapp.net'));
    if (missingPnPeers.length > 0) {
      const phonesToQuery = missingPnPeers.slice(0, 30).map((c) => jidUserPart(c.pnJid)).filter(Boolean);
      const lidByPhone = new Map<string, string>();
      if (phonesToQuery.length > 0) {
        try {
          const waResults = await this.sock.onWhatsApp(...phonesToQuery);
          if (Array.isArray(waResults)) {
            for (const entry of waResults) {
              const e = entry as { jid?: string; lid?: string; exists?: boolean };
              const u = e?.jid ? jidUserPart(e.jid) : '';
              if (u && e?.lid && e.lid.endsWith('@lid')) {
                lidByPhone.set(u, toBareJid(e.lid));
              }
            }
          }
        } catch {
          // ignore batch onWhatsApp error
        }
      }

      const stillMissingPns: string[] = [];
      for (const c of missingPnPeers) {
        const u = jidUserPart(c.pnJid);
        const mapped = lidByPhone.get(u);
        if (mapped) {
          c.lidJid = mapped;
        } else {
          stillMissingPns.push(c.pnJid);
        }
      }

      if (stillMissingPns.length > 0) {
        try {
          await Promise.race([
            this.sock.getUSyncDevices(stillMissingPns.slice(0, 20), true, false),
            delay(3500),
          ]);
          for (const c of missingPnPeers) {
            if (!c.lidJid) {
              const retryLid = await this.signaling.resolveLid(c.pnJid).catch(() => undefined);
              if (retryLid && retryLid.endsWith('@lid')) {
                c.lidJid = toBareJid(retryLid);
              }
            }
          }
        } catch {
          // ignore batch usync error
        }
      }
    }

    // Only keep peers with valid @lid (WASM rejects non-LID peers with 70008 and downgrades <2 peers to 1:1 call)
    const resolvedPeers: Array<{ pnJid: string; lidJid: string }> = [];
    const seenLids = new Set<string>();
    for (const c of candidates) {
      if (resolvedPeers.length >= MAX_GROUP_CALL_PEERS) break;
      if (!c.lidJid || !c.lidJid.endsWith('@lid') || seenLids.has(c.lidJid)) continue;
      seenLids.add(c.lidJid);
      resolvedPeers.push({
        pnJid: c.pnJid || c.lidJid,
        lidJid: c.lidJid,
      });
    }

    if (resolvedPeers.length < 2) {
      throw new Error(
        resolvedPeers.length === 0
          ? 'Tidak ada anggota grup dengan WhatsApp LID yang valid untuk memulai Voice Chat Grup.'
          : 'Voice Chat Grup (.musicgc) membutuhkan minimal 2 anggota lain di grup (selain bot) agar tidak turun menjadi panggilan 1:1. Untuk 1 orang gunakan .music @member <judul>.',
      );
    }

    const lookupJids = resolvedPeers.map((p) => p.lidJid);
    let usyncDevices: Array<{ jid: string }> = [];
    try {
      const res = await Promise.race([
        this.sock.getUSyncDevices(lookupJids, true, false),
        delay(3500).then(() => [] as Array<{ jid: string }>),
      ]);
      usyncDevices = Array.isArray(res) ? res : [];
    } catch {
      usyncDevices = [];
    }

    const devicesByUser = new Map<string, Set<string>>();
    for (const d of usyncDevices) {
      if (!d?.jid || !d.jid.endsWith('@lid')) continue;
      const bareUser = jidUserPart(d.jid);
      if (!bareUser) continue;
      let set = devicesByUser.get(bareUser);
      if (!set) {
        set = new Set<string>();
        devicesByUser.set(bareUser, set);
      }
      set.add(d.jid);
    }

    const pnUserJidsList = new this.rawWasmInstance.StringList();
    const lidUserJidsList = new this.rawWasmInstance.StringList();
    const deviceJidsCsvList = new this.rawWasmInstance.StringList();
    const allDevicesForSession: string[] = [];

    for (const peer of resolvedPeers) {
      pnUserJidsList.push_back(peer.pnJid);
      lidUserJidsList.push_back(peer.lidJid);
      const u = jidUserPart(peer.lidJid);
      const devs = devicesByUser.get(u);
      const devList = devs && devs.size > 0 ? [...devs] : [peer.lidJid];
      deviceJidsCsvList.push_back(devList.join(','));
      allDevicesForSession.push(...devList);
    }

    await Promise.race([
      this.signaling.ensureSessionsForPeers(allDevicesForSession).catch(() => {}),
      delay(3500),
    ]);

    const callId = ('00' + crypto.randomBytes(16).toString('hex').slice(2)).toUpperCase();
    this.captureStarted = false;
    this.pendingGroupCallRoomStanzas.clear();

    const record: InternalActiveCall = {
      callId,
      isGroup: true,
      groupJid: params.groupJid,
      targetLabel: params.groupName || params.groupJid,
      targetJid: params.groupJid,
      trackTitle: params.trackTitle,
      audioFilePath: params.audioFilePath,
      durationSec: params.durationSec,
      phase: 'dialing',
      muted: false,
      startedAt: new Date().toISOString(),
      connectedAt: null,
      ringTimer: setTimeout(() => {
        if (this.activeCall?.callId === callId && this.activeCall.phase !== 'connected') {
          this.forceEndActiveCall('no_answer');
        }
      }, RING_TIMEOUT_GROUP_MS),
      endTimer: null,
      ended: false,
      queue: [],
      trackCleanup: params.onCleanup,
      onStatus: params.onStatus,
      onTrackChanged: params.onTrackChanged,
    };
    this.scheduleEndTimerForCurrentTrack(record);

    this.activeCall = record;
    void record.onStatus?.('dialing');

    try {
      this.rawWasmInstance.startVoipGroupCall(
        pnUserJidsList,
        lidUserJidsList,
        deviceJidsCsvList,
        callId,
        false,
        params.groupJid,
        true,
        '',
        params.groupName || '',
        '',
        0,
        0,
        '',
      );
    } catch (err) {
      this.forceEndActiveCall(err instanceof Error ? err.message : 'group_call_failed');
      throw err;
    } finally {
      pnUserJidsList.delete?.();
      lidUserJidsList.delete?.();
      deviceJidsCsvList.delete?.();
    }

    store.addLog(
      'INFO',
      'VOIP_CALLER',
      `Started Group Voice Chat (${callId}) in ${params.groupName} (${resolvedPeers.length} LID peers) [${params.trackTitle}]`,
    );

    return this.getActiveCallInfo()!;
  }

  private handleCallEvent(eventType: number, eventData: unknown): void {
    if (eventType === -9001 && eventData && typeof eventData === 'object') {
      this.rawWasmInstance = eventData as RawWasmInstance;
      this.applyVoiceChatAbProps();
      return;
    }
    if (eventType === 16 && typeof eventData === 'string' && eventData) {
      try {
        const parsed = JSON.parse(eventData) as {
          call_info?: { call_state?: number; callState?: number };
          callInfo?: { call_state?: number; callState?: number };
        };
        const info = parsed.call_info ?? parsed.callInfo ?? {};
        const rawCallState = info.call_state ?? info.callState;
        const callState =
          rawCallState === undefined || rawCallState === null ? -1 : Number(rawCallState);
        const current = this.activeCall;
        if (!current || current.ended) return;

        if (
          callState === VOIP_CALL_STATE.PreacceptReceived &&
          current.phase !== 'ringing' &&
          current.phase !== 'connected'
        ) {
          current.phase = 'ringing';
          void current.onStatus?.('ringing');
        } else if (callState === VOIP_CALL_STATE.Active && current.phase !== 'connected') {
          current.phase = 'connected';
          current.connectedAt = new Date().toISOString();
          if (current.ringTimer) {
            clearTimeout(current.ringTimer);
            current.ringTimer = null;
          }
          try {
            this.engine?.setMute(current.muted);
          } catch {
            // ignore setMute failure
          }
          if (this.feeder) {
            this.feeder.setStreamingActive(true);
          } else if (this.captureStarted) {
            this.startFeederForCurrentTrack();
          }
          void current.onStatus?.('connected');
        } else if (callState === VOIP_CALL_STATE.Idle || callState === VOIP_CALL_STATE.Ending) {
          this.forceEndActiveCall('ended');
        }
      } catch {
        // ignore malformed call event JSON
      }
    } else if (eventType === 156 && typeof eventData === 'string' && eventData) {
      try {
        const update = JSON.parse(eventData);
        this.relay?.updateRelayList(update);
      } catch {
        // ignore relay update parse error
      }
    } else if (eventType === 2) {
      this.forceEndActiveCall('remote_end');
    }
  }

  private ensureCaptureBufferAllocated(): number {
    if (!this.engine || !this.engine.isInitialized()) return 0;
    if (this.capturePtr) return this.capturePtr;
    const chunkSamples = this.captureFramesPerChunk * this.captureChannels;
    const chunkBytes = chunkSamples * Float32Array.BYTES_PER_ELEMENT;
    try {
      this.capturePtr = this.engine.malloc(chunkBytes);
    } catch {
      this.capturePtr = 0;
    }
    return this.capturePtr;
  }

  private startFeederForCurrentTrack(): void {
    const current = this.activeCall;
    if (!this.engine || !current || current.ended) return;
    const ptr = this.ensureCaptureBufferAllocated();
    if (!ptr) return;

    this.feeder?.stop();
    const callId = current.callId;
    this.feeder = new PcmStreamFeeder(
      this.captureSampleRate,
      this.captureChannels,
      this.captureFramesPerChunk,
      current.audioFilePath,
      current.phase === 'connected',
      (chunk) => {
        if (this.engine && this.capturePtr && this.activeCall?.callId === callId && !this.activeCall.ended) {
          this.engine.sendAudioData(chunk, this.capturePtr);
        }
      },
      () => {
        const active = this.activeCall;
        if (!active || active.ended || active.callId !== callId) return;
        if (active.queue.length > 0) {
          this.advanceToNextQueuedTrack('next');
        } else {
          this.forceEndActiveCall('track_finished');
        }
      },
    );
    this.feeder.start();
  }

  private handleAudioCaptureInit(config: {
    sampleRate?: number;
    channels?: number;
    framesPerChunk?: number;
  }): void {
    if (!this.engine) return;
    this.captureSampleRate = config.sampleRate || 16000;
    this.captureChannels = config.channels || 1;
    this.captureFramesPerChunk = config.framesPerChunk || 320;
    const chunkSamples = this.captureFramesPerChunk * this.captureChannels;
    const chunkBytes = chunkSamples * Float32Array.BYTES_PER_ELEMENT;
    if (this.capturePtr) {
      try {
        this.engine.free(this.capturePtr);
      } catch {
        // ignore
      }
      this.capturePtr = 0;
    }
    this.capturePtr = this.engine.malloc(chunkBytes);
    if (this.captureStarted && this.activeCall && !this.activeCall.ended) {
      this.startFeederForCurrentTrack();
    }
  }

  private handleAudioCaptureStart(): void {
    this.captureStarted = true;
    if (!this.engine) return;
    const current = this.activeCall;
    if (!current || current.ended) return;
    this.startFeederForCurrentTrack();
  }

  private handleAudioCaptureStop(): void {
    this.captureStarted = false;
    this.feeder?.stop();
    this.feeder = null;
    if (this.engine && this.capturePtr) {
      try {
        this.engine.free(this.capturePtr);
      } catch {
        // ignore free error
      }
      this.capturePtr = 0;
    }
  }

  private forceEndActiveCall(reason: string): void {
    const current = this.activeCall;
    if (!current || current.ended) return;

    current.ended = true;
    current.phase = 'ended';
    this.captureStarted = false;
    this.pendingGroupCallRoomStanzas.delete(current.callId);

    if (current.ringTimer) {
      clearTimeout(current.ringTimer);
      current.ringTimer = null;
    }
    if (current.endTimer) {
      clearTimeout(current.endTimer);
      current.endTimer = null;
    }

    this.feeder?.stop();
    this.feeder = null;

    if (this.engine && this.engine.isInitialized()) {
      try {
        this.engine.endCall(0, reason !== 'ended' && reason !== 'remote_end');
      } catch {
        // ignore endCall failure
      }
    }

    if (this.engine && this.capturePtr) {
      try {
        this.engine.free(this.capturePtr);
      } catch {
        // ignore
      }
      this.capturePtr = 0;
    }

    const queuedToCleanup = current.queue.splice(0, current.queue.length);
    this.activeCall = null;

    try {
      void current.onStatus?.('ended', reason);
    } catch {
      // ignore status callback error
    }
    try {
      current.trackCleanup?.();
    } catch {
      // ignore cleanup error
    }
    for (const q of queuedToCleanup) {
      try {
        q.onCleanup?.();
      } catch {
        // ignore cleanup error
      }
    }
  }
}

export const voipCaller = new WhatsappVoipCallerManager();
