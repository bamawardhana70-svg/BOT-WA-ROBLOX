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
const LOW_WATERMARK_CHUNKS = 12;
const MAX_QUEUED_CHUNKS = 2048;
const DEFAULT_WARMUP_MS = 350;
const RING_TIMEOUT_MS = 65_000;
const MAX_GROUP_CALL_PEERS = 31;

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
  onCleanup?: () => void;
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
    "WAWebVoipWebWasmLoader",
    "WAWebVoipWebWasmLoader.worker",
    "WAWebVoipWebWasmLoader_ProdLab_internal.worker",
    "WAWebVoipWebWasmLoader_ProdLabvideo_internal.worker"
  ];
  var orig = null;
  for (var i = 0; i < names.length; i++) {
    var cand = req(names[i]);
    if (typeof cand === "function") {
      orig = cand;
      break;
    }
    if (cand && typeof cand.default === "function") {
      orig = cand.default;
      break;
    }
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

  constructor(
    private readonly sampleRate: number,
    private readonly channels: number,
    private readonly framesPerChunk: number,
    private readonly audioFilePath: string,
    private readonly onChunk: (chunk: Float32Array) => void,
    private readonly onTrackFinished: () => void,
  ) {}

  public start(): void {
    if (this.proc || this.stopped) return;

    const chunkSamples = this.framesPerChunk * this.channels;
    const chunkBytes = chunkSamples * Float32Array.BYTES_PER_ELEMENT;
    const chunkIntervalMs = (this.framesPerChunk / this.sampleRate) * 1000;

    const ffmpegBin = resolveFfmpegPath();
    this.proc = spawn(ffmpegBin, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-thread_queue_size',
      '512',
      '-i',
      this.audioFilePath,
      '-vn',
      '-f',
      'f32le',
      '-ac',
      String(this.channels),
      '-ar',
      String(this.sampleRate),
      'pipe:1',
    ]);

    const drainPending = (flushFinal: boolean) => {
      while (this.pending.length >= chunkBytes) {
        const frame = this.pending.subarray(0, chunkBytes);
        this.pending = this.pending.subarray(chunkBytes);
        const out = new Float32Array(chunkSamples);
        out.set(new Float32Array(frame.buffer, frame.byteOffset, chunkSamples));
        this.queue.push(out);
      }
      if (flushFinal && this.pending.length > 0) {
        const padded = Buffer.alloc(chunkBytes);
        this.pending.copy(padded, 0, 0, Math.min(this.pending.length, chunkBytes));
        this.pending = Buffer.alloc(0);
        const out = new Float32Array(chunkSamples);
        out.set(new Float32Array(padded.buffer, padded.byteOffset, chunkSamples));
        this.queue.push(out);
      }
    };

    this.proc.stdout.on('data', (chunk: Buffer) => {
      if (this.stopped) return;
      this.pending = Buffer.concat([this.pending, chunk]);
      drainPending(false);
      if (this.queue.length >= MAX_QUEUED_CHUNKS && this.proc && !this.proc.stdout.isPaused()) {
        this.proc.stdout.pause();
      }
    });

    this.proc.stderr.on('data', (chunk: Buffer) => {
      const msg = chunk.toString().trim();
      if (msg) {
        store.addLog('WARN', 'VOIP_FFMPEG', msg.slice(0, 220));
      }
    });

    this.proc.on('close', () => {
      drainPending(true);
      this.eof = true;
      this.proc = null;
    });

    this.proc.on('error', (err) => {
      store.addLog('ERROR', 'VOIP_FFMPEG', `FFmpeg spawn failed: ${err.message}`);
      this.eof = true;
      this.proc = null;
    });

    this.nextEmitAtMs = 0;
    this.warmupUntilMs = Date.now() + DEFAULT_WARMUP_MS;
    this.scheduleNext(chunkSamples, chunkIntervalMs);
  }

  public stop(): void {
    this.stopped = true;
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    if (this.proc) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        // ignore kill error
      }
      this.proc = null;
    }
    this.pending = Buffer.alloc(0);
    this.queue = [];
  }

  private scheduleNext(chunkSamples: number, chunkIntervalMs: number): void {
    if (this.stopped) return;
    const now = Date.now();
    if (this.nextEmitAtMs === 0) this.nextEmitAtMs = now;
    const delayMs = Math.max(0, this.nextEmitAtMs - now);

    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      if (this.stopped) return;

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
          setTimeout(() => {
            if (!this.stopped) {
              this.onTrackFinished();
            }
          }, 900);
          return;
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
  onStatus?: (phase: MusicCallPhase, detail?: string) => void | Promise<void>;
  onCleanup?: () => void;
}

class WhatsappVoipCallerManager {
  private sock: WASocket | null = null;
  private internalsPromise: Promise<BaileysCallerInternals> | null = null;
  private engine: WasmEngineLike | null = null;
  private rawWasmInstance: RawWasmInstance | null = null;
  private relay: RelayTransportLike | null = null;
  private signaling: SignalingBridgeLike | null = null;
  private engineInitPromise: Promise<void> | null = null;

  private activeCall: InternalActiveCall | null = null;
  private feeder: PcmStreamFeeder | null = null;
  private capturePtr = 0;
  private captureSampleRate = 16000;
  private captureChannels = 1;
  private captureFramesPerChunk = 320;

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
        if (this.sock !== sock || !this.signaling || !this.engine) return;
        this.signaling.processIncomingCall(node, this.engine, this.activeCall?.callId ?? '');
      };
      this.receiptNodeListener = (node: unknown) => {
        if (this.sock !== sock || !this.signaling || !this.engine) return;
        if (!isCallReceiptNode(node)) return;
        this.signaling.processIncomingReceipt(node, this.engine, this.activeCall?.callId ?? '');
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
    this.rawWasmInstance = null;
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
            const groupJid = this.activeCall?.isGroup ? this.activeCall.groupJid : undefined;
            if (groupJid && node?.tag === 'call' && node.attrs?.to) {
              const groupUser = jidUserPart(groupJid);
              const toUser = jidUserPart(node.attrs.to);
              if (groupUser && toUser === groupUser && !node.attrs.to.endsWith('@g.us')) {
                node = {
                  ...node,
                  attrs: {
                    ...node.attrs,
                    to: groupJid,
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

      const engine = new WasmEngine({
        loaderCode: CAPTURE_LOADER_CODE,
        loaderModuleName: 'CaptureVoipLoader',
        enableLogs: false,
        callbacks: {
          onSignalingXmpp: (peerJid: string, callId: string, xmlPayload: Uint8Array) =>
            signaling.sendSignaling(peerJid, callId, xmlPayload),
          onCallEvent: (eventType: number, eventData: unknown) =>
            this.handleCallEvent(eventType, eventData),
          sendDataToRelay: (data: Uint8Array, ip: string, port: number) =>
            relay.send(data, ip, port),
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

      signaling.attachEngine(engine);
      const selfPnJid = attachedSock.authState.creds.me?.id || attachedSock.user?.id || '';
      const selfLidJid =
        (attachedSock.authState.creds.me as { lid?: string } | undefined)?.lid ||
        (attachedSock.user as { lid?: string } | undefined)?.lid ||
        '';
      engine.initVoipStack(selfPnJid, toBareJid(selfPnJid), selfLidJid);
      await engine.waitForVoipStackReady();

      try {
        engine.updateNetworkMedium(2, 0);
      } catch {
        // ignore network medium error
      }

      this.signaling = signaling;
      this.relay = relay;
      this.engine = engine;
      store.addLog('INFO', 'VOIP_CALLER', 'WhatsApp WASM VoIP stack initialized and ready');
    })();

    try {
      await this.engineInitPromise;
    } catch (err) {
      this.engineInitPromise = null;
      throw err;
    }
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
        `Sedang ada panggilan musik aktif (${this.activeCall.trackTitle} ke ${this.activeCall.targetLabel}). Ketik .stopmusic untuk menghentikannya dulu.`,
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
    await delay(650);

    const peerDevices = await this.signaling.discoverPeerDevices(lidJid).catch(() => []);
    const deviceList = peerDevices.length ? peerDevices : [toBareJid(lidJid)];
    await this.signaling.ensureSessionsForPeers(deviceList);
    await delay(400);
    await this.signaling.issueTcToken(lidJid);
    const tcToken = await this.signaling.ensureTcToken(lidJid, pnJid);

    const callId = ('00' + crypto.randomBytes(16).toString('hex').slice(2)).toUpperCase();
    const durationMs = Math.min(20 * 60_000, Math.max(20_000, (params.durationSec || 180) * 1000 + 8_000));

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
      }, RING_TIMEOUT_MS),
      endTimer: setTimeout(() => {
        if (this.activeCall?.callId === callId) {
          this.forceEndActiveCall('duration_limit');
        }
      }, durationMs),
      ended: false,
      onStatus: params.onStatus,
      onCleanup: params.onCleanup,
    };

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
        `Sedang ada panggilan musik aktif (${this.activeCall.trackTitle}). Ketik .stopmusic untuk menghentikannya dulu.`,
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

    interface ResolvedPeer {
      pnJid: string;
      lidJid: string;
    }

    const resolvedPeers: ResolvedPeer[] = [];
    for (const p of params.participants) {
      if (resolvedPeers.length >= MAX_GROUP_CALL_PEERS) break;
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

      const routeTarget = lidJid || pnJid;
      if (!routeTarget) continue;
      resolvedPeers.push({
        pnJid: pnJid || routeTarget,
        lidJid: lidJid || routeTarget,
      });
    }

    if (resolvedPeers.length === 0) {
      throw new Error('Tidak ada anggota grup yang valid untuk dihubungi dalam panggilan suara.');
    }

    const lookupJids = [...new Set(resolvedPeers.map((p) => p.lidJid))];
    let usyncDevices: Array<{ jid: string }> = [];
    try {
      usyncDevices = await this.sock.getUSyncDevices(lookupJids, true, false);
    } catch {
      usyncDevices = [];
    }

    const devicesByUser = new Map<string, Set<string>>();
    for (const d of usyncDevices) {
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

    await this.signaling.ensureSessionsForPeers(allDevicesForSession).catch(() => {});

    const callId = ('00' + crypto.randomBytes(16).toString('hex').slice(2)).toUpperCase();
    const durationMs = Math.min(20 * 60_000, Math.max(20_000, (params.durationSec || 180) * 1000 + 8_000));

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
      }, RING_TIMEOUT_MS),
      endTimer: setTimeout(() => {
        if (this.activeCall?.callId === callId) {
          this.forceEndActiveCall('duration_limit');
        }
      }, durationMs),
      ended: false,
      onStatus: params.onStatus,
      onCleanup: params.onCleanup,
    };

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
      `Placed group music call (${callId}) to ${params.groupName} (${resolvedPeers.length} peers) [${params.trackTitle}]`,
    );

    return this.getActiveCallInfo()!;
  }

  private handleCallEvent(eventType: number, eventData: unknown): void {
    if (eventType === -9001 && eventData && typeof eventData === 'object') {
      this.rawWasmInstance = eventData as RawWasmInstance;
      return;
    }
    if (eventType === 16 && typeof eventData === 'string' && eventData) {
      try {
        const parsed = JSON.parse(eventData) as {
          call_info?: { call_state?: number; callState?: number };
          callInfo?: { call_state?: number; callState?: number };
        };
        const info = parsed.call_info ?? parsed.callInfo ?? {};
        const callState = Number(info.call_state ?? info.callState ?? 0);
        const current = this.activeCall;
        if (!current || current.ended) return;

        if (callState === VOIP_CALL_STATE.PreacceptReceived && current.phase !== 'ringing' && current.phase !== 'connected') {
          current.phase = 'ringing';
          void current.onStatus?.('ringing');
        } else if (callState === VOIP_CALL_STATE.Active && current.phase !== 'connected') {
          current.phase = 'connected';
          current.connectedAt = new Date().toISOString();
          if (current.ringTimer) {
            clearTimeout(current.ringTimer);
            current.ringTimer = null;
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
  }

  private handleAudioCaptureStart(): void {
    if (!this.engine || !this.capturePtr) return;
    const current = this.activeCall;
    if (!current || current.ended || !fs.existsSync(current.audioFilePath)) return;

    this.feeder?.stop();
    const callId = current.callId;
    this.feeder = new PcmStreamFeeder(
      this.captureSampleRate,
      this.captureChannels,
      this.captureFramesPerChunk,
      current.audioFilePath,
      (chunk) => {
        if (this.engine && this.capturePtr && this.activeCall?.callId === callId) {
          this.engine.sendAudioData(chunk, this.capturePtr);
        }
      },
      () => {
        if (this.activeCall?.callId === callId) {
          this.forceEndActiveCall('track_finished');
        }
      },
    );
    this.feeder.start();
  }

  private handleAudioCaptureStop(): void {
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

    this.activeCall = null;
    try {
      void current.onStatus?.('ended', reason);
    } catch {
      // ignore status callback error
    }
    try {
      current.onCleanup?.();
    } catch {
      // ignore cleanup error
    }
  }
}

export const voipCaller = new WhatsappVoipCallerManager();
