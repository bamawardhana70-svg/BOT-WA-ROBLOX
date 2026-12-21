import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadContentFromMessage,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  proto,
  useMultiFileAuthState,
  type MediaType,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import { normalizeWaPhone, store } from '../database/store.js';
import { getStoreDirPath } from '../security/encryption.js';

export const RVO_PLUGIN_NAME = 'RVO-ELAINA';
export const RVO_SESSION_DIR =
  process.env.RVO_SESSION_DIR?.trim() || path.join(getStoreDirPath(), 'session-rvo');

const SNAPSHOT_LIMIT = 600;
const SNAPSHOT_TTL = 30 * 60 * 1000;
const STUB_FALLBACK_WINDOW_MS = 5 * 60 * 1000;

const VIEW_ONCE_KEYS = [
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
] as const;

const TRANSPARENT_KEYS = [
  'ephemeralMessage',
  'deviceSentMessage',
  'documentWithCaptionMessage',
  'editedMessage',
  'associatedChildMessage',
  'botForwardedMessage',
] as const;

const MEDIA_KEYS = [
  'imageMessage',
  'videoMessage',
  'audioMessage',
  'documentMessage',
  'stickerMessage',
] as const;

type MediaKeyName = (typeof MEDIA_KEYS)[number];

const silentLogger = pino({ level: 'silent' });

export interface MediaNodeMatch {
  type: MediaKeyName;
  media: Record<string, unknown>;
}

export interface ViewOnceMatch {
  viewOnce: boolean;
  content: Record<string, unknown>;
  path: string[];
  media: MediaNodeMatch | null;
}

interface RvoSnapshotEntry {
  msg: WAMessage;
  key: proto.IMessageKey;
  chat: string;
  sender: string;
  isViewOnce: boolean;
  mediaType: MediaKeyName | null;
  time: number;
}

interface RvoRecentMediaEntry {
  id: string;
  chat: string;
  sender: string;
  isViewOnce: boolean;
  mediaType: MediaKeyName;
  time: number;
  msg: WAMessage;
}

interface RvoGlobalState {
  sock: WASocket | null;
  starting: boolean;
  startingAt: number;
  connected: boolean;
  manualStop: boolean;
  pairingRequested: boolean;
  pairingNumber: string;
  lastPairingCode: string | null;
  lastError: string | null;
  browserMode: 'ubuntu-pairing' | 'android-listener';
  connectedJid: string | null;
  connectedAt: string | null;
  reconnectTimer: NodeJS.Timeout | null;
  watchdogTimer: NodeJS.Timeout | null;
  cachedWaVersion: { version: [number, number, number]; fetchedAt: number } | null;
  byMessageId: Map<string, RvoSnapshotEntry>;
  recentMedia: RvoRecentMediaEntry[];
}

const stateKey = Symbol.for('anya.rvo.android.listener');
const globalMap = globalThis as unknown as Record<symbol, RvoGlobalState | undefined>;
const rvoState: RvoGlobalState =
  globalMap[stateKey] ||
  (globalMap[stateKey] = {
    sock: null,
    starting: false,
    startingAt: 0,
    connected: false,
    manualStop: false,
    pairingRequested: false,
    pairingNumber: '',
    lastPairingCode: null,
    lastError: null,
    browserMode: 'android-listener',
    connectedJid: null,
    connectedAt: null,
    reconnectTimer: null,
    watchdogTimer: null,
    cachedWaVersion: null,
    byMessageId: new Map(),
    recentMedia: [],
  });

export function toBuffer(value: unknown): Buffer | null {
  if (!value) return null;
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (rec.type === 'Buffer' && Array.isArray(rec.data)) {
      return Buffer.from(rec.data as number[]);
    }
    const keys = Object.keys(rec);
    if (keys.length > 0 && keys.every((k) => /^\d+$/.test(k))) {
      const arr = new Uint8Array(keys.length);
      for (let i = 0; i < keys.length; i += 1) {
        arr[i] = Number(rec[String(i)] ?? 0);
      }
      return Buffer.from(arr);
    }
  }
  if (typeof value === 'string') {
    try {
      return Buffer.from(value, 'base64');
    } catch {
      return null;
    }
  }
  return null;
}

export function getMediaNode(content: unknown): MediaNodeMatch | null {
  if (!content || typeof content !== 'object') return null;
  const rec = content as Record<string, unknown>;
  for (const key of MEDIA_KEYS) {
    const media = rec[key];
    if (media && typeof media === 'object') {
      return { type: key, media: media as Record<string, unknown> };
    }
  }
  return null;
}

export function findAnyMedia(input: unknown, depth = 0): MediaNodeMatch | null {
  if (!input || typeof input !== 'object' || depth > 12) return null;
  const direct = getMediaNode(input);
  if (direct) return direct;
  for (const value of Object.values(input as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const rec = value as Record<string, unknown>;
    const next = rec.message && typeof rec.message === 'object' ? rec.message : rec;
    const found = findAnyMedia(next, depth + 1);
    if (found) return found;
  }
  return null;
}

export function findViewOnce(
  input: unknown,
  depth = 0,
  walkPath: string[] = [],
): ViewOnceMatch | null {
  if (!input || typeof input !== 'object' || depth > 12) return null;
  const rec = input as Record<string, unknown>;

  for (const key of VIEW_ONCE_KEYS) {
    const wrapper = rec[key] as { message?: Record<string, unknown> } | undefined;
    if (wrapper?.message && typeof wrapper.message === 'object') {
      const inner = wrapper.message;
      return {
        viewOnce: true,
        content: inner,
        path: [...walkPath, key],
        media: getMediaNode(inner) || findAnyMedia(inner),
      };
    }
  }

  if (rec.viewOnce === true) {
    return {
      viewOnce: true,
      content: rec,
      path: walkPath,
      media: getMediaNode(rec) || findAnyMedia(rec),
    };
  }

  for (const key of MEDIA_KEYS) {
    const media = rec[key] as Record<string, unknown> | undefined;
    if (media && typeof media === 'object' && media.viewOnce === true) {
      return {
        viewOnce: true,
        content: rec,
        path: [...walkPath, key],
        media: { type: key, media },
      };
    }
  }

  for (const key of TRANSPARENT_KEYS) {
    const wrapper = rec[key] as { message?: Record<string, unknown> } | undefined;
    if (wrapper?.message && typeof wrapper.message === 'object') {
      const found = findViewOnce(wrapper.message, depth + 1, [...walkPath, key]);
      if (found) return found;
    }
  }

  for (const [key, value] of Object.entries(rec)) {
    if (
      !value ||
      typeof value !== 'object' ||
      (VIEW_ONCE_KEYS as readonly string[]).includes(key)
    ) {
      continue;
    }
    const valRec = value as { message?: unknown };
    if (key.endsWith('Message') && valRec.message && typeof valRec.message === 'object') {
      const found = findViewOnce(valRec.message, depth + 1, [...walkPath, key]);
      if (found) return found;
    }
  }

  return null;
}

export function normalizeMediaForDownload(
  node: MediaNodeMatch | null,
): MediaNodeMatch | null {
  if (!node?.media) return node;
  const normalized: Record<string, unknown> = { ...node.media };
  const keyFields = ['mediaKey', 'fileSha256', 'fileEncSha256', 'jpegThumbnail'] as const;
  for (const field of keyFields) {
    const buf = toBuffer(normalized[field]);
    if (buf) normalized[field] = buf;
  }
  return {
    type: node.type,
    media: normalized,
  };
}

function trimCache(): void {
  const now = Date.now();
  for (const [id, entry] of rvoState.byMessageId.entries()) {
    if (now - entry.time >= SNAPSHOT_TTL) {
      rvoState.byMessageId.delete(id);
    }
  }
  while (rvoState.byMessageId.size > SNAPSHOT_LIMIT) {
    const firstKey = rvoState.byMessageId.keys().next().value;
    if (!firstKey) break;
    rvoState.byMessageId.delete(firstKey);
  }
  rvoState.recentMedia = rvoState.recentMedia.filter((e) => now - e.time < SNAPSHOT_TTL);
  if (rvoState.recentMedia.length > SNAPSHOT_LIMIT) {
    rvoState.recentMedia = rvoState.recentMedia.slice(-SNAPSHOT_LIMIT);
  }
}

function unwrapContentTree(msg: unknown): Record<string, unknown> | null {
  if (!msg || typeof msg !== 'object') return null;
  let current = msg as Record<string, unknown>;
  for (let i = 0; i < 8; i += 1) {
    let unwrappedNext: Record<string, unknown> | null = null;
    for (const key of TRANSPARENT_KEYS) {
      const wrap = current[key] as { message?: Record<string, unknown> } | undefined;
      if (wrap?.message && typeof wrap.message === 'object') {
        unwrappedNext = wrap.message;
        break;
      }
    }
    if (!unwrappedNext) break;
    current = unwrappedNext;
  }
  return current;
}

function extractContextInfoSimple(msg: unknown): proto.IContextInfo | null {
  if (!msg || typeof msg !== 'object') return null;
  const visited = new WeakSet<object>();
  const walk = (node: unknown, depth: number): proto.IContextInfo | null => {
    if (!node || typeof node !== 'object' || depth > 10) return null;
    if (visited.has(node)) return null;
    visited.add(node);
    const rec = node as Record<string, unknown>;
    const ci = rec.contextInfo as proto.IContextInfo | undefined;
    if (ci && typeof ci === 'object' && (ci.quotedMessage || ci.stanzaId)) {
      return ci;
    }
    for (const [k, v] of Object.entries(rec)) {
      if (k === 'contextInfo' || k === 'quotedMessage') continue;
      if (v && typeof v === 'object' && !Buffer.isBuffer(v) && !(v instanceof Uint8Array)) {
        const res = walk(v, depth + 1);
        if (res) return res;
      }
    }
    return null;
  };
  return walk(msg, 0);
}

function resolveSenderId(msg: WAMessage): string {
  const key = msg.key as proto.IMessageKey & { participantAlt?: string; remoteJidAlt?: string };
  return (
    key.participantAlt ||
    key.participant ||
    (msg as { participant?: string }).participant ||
    key.remoteJidAlt ||
    key.remoteJid ||
    ''
  );
}

function mediaTypeToBaileysCategory(mediaType: MediaKeyName): MediaType {
  switch (mediaType) {
    case 'imageMessage':
      return 'image';
    case 'videoMessage':
      return 'video';
    case 'audioMessage':
      return 'audio';
    case 'stickerMessage':
      return 'sticker';
    default:
      return 'document';
  }
}

export function cacheRvoMessage(msg: WAMessage): void {
  if (!msg?.key?.id || !msg.message) return;
  const chat = msg.key.remoteJid || '';
  if (!chat || chat === 'status@broadcast') return;

  const sender = resolveSenderId(msg);
  const vo = findViewOnce(msg.message);
  const mediaNode = vo?.media || findAnyMedia(msg.message);
  const mediaHasCreds = Boolean(
    mediaNode?.media &&
      mediaNode.media.mediaKey &&
      (mediaNode.media.url || mediaNode.media.directPath),
  );

  const existing = rvoState.byMessageId.get(msg.key.id);
  if (existing) {
    const existingNode = findViewOnce(existing.msg.message)?.media || findAnyMedia(existing.msg.message);
    const existingHasCreds = Boolean(
      existingNode?.media &&
        existingNode.media.mediaKey &&
        (existingNode.media.url || existingNode.media.directPath),
    );
    if (existingHasCreds && !mediaHasCreds) return;
  }

  trimCache();

  const snapshot: RvoSnapshotEntry = {
    msg,
    key: msg.key,
    chat,
    sender,
    isViewOnce: Boolean(vo),
    mediaType: mediaNode?.type || null,
    time: Date.now(),
  };

  rvoState.byMessageId.set(msg.key.id, snapshot);

  if (mediaNode && mediaHasCreds) {
    rvoState.recentMedia = rvoState.recentMedia.filter((e) => e.id !== msg.key.id);
    rvoState.recentMedia.push({
      id: msg.key.id,
      chat,
      sender,
      isViewOnce: Boolean(vo),
      mediaType: mediaNode.type,
      time: Date.now(),
      msg,
    });
  }
}

function readConfiguredEnvPairingNumber(): string {
  const raw = (process.env.RVO_PAIRING_NUMBER || '').trim();
  if (!raw || raw === '628xxx') return '';
  const digits = normalizeWaPhone(raw);
  return digits.length >= 8 && digits.length <= 15 ? digits : '';
}

function clearRvoReconnectTimer(): void {
  if (rvoState.reconnectTimer) {
    clearTimeout(rvoState.reconnectTimer);
    rvoState.reconnectTimer = null;
  }
}

function closeRvoSocketOnly(): void {
  clearRvoReconnectTimer();
  if (rvoState.sock) {
    try {
      rvoState.sock.ev.removeAllListeners('connection.update');
      rvoState.sock.ev.removeAllListeners('creds.update');
      rvoState.sock.ev.removeAllListeners('messages.upsert');
      rvoState.sock.ev.removeAllListeners('messaging-history.set');
      rvoState.sock.end(undefined);
    } catch {
      // ignore close error
    }
    rvoState.sock = null;
  }
  rvoState.connected = false;
  rvoState.connectedJid = null;
}

async function resolveWaVersion(): Promise<[number, number, number]> {
  const now = Date.now();
  if (rvoState.cachedWaVersion && now - rvoState.cachedWaVersion.fetchedAt < 6 * 60 * 60_000) {
    return rvoState.cachedWaVersion.version;
  }
  const fallback: [number, number, number] = [2, 3000, 1058525482];
  const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
    Promise.race([
      p,
      new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
    ]);
  try {
    const waWeb = await withTimeout(fetchLatestWaWebVersion(), 4000);
    if (Array.isArray(waWeb?.version) && waWeb.version.length === 3) {
      const ver = waWeb.version as [number, number, number];
      rvoState.cachedWaVersion = { version: ver, fetchedAt: now };
      return ver;
    }
  } catch {
    // ignore
  }
  try {
    const bVer = await withTimeout(fetchLatestBaileysVersion(), 4000);
    if (Array.isArray(bVer?.version) && bVer.version.length === 3) {
      const ver = bVer.version as [number, number, number];
      rvoState.cachedWaVersion = { version: ver, fetchedAt: now };
      return ver;
    }
  } catch {
    // ignore
  }
  return rvoState.cachedWaVersion?.version || fallback;
}

function ensureRvoWatchdogRunning(): void {
  if (rvoState.watchdogTimer) return;
  rvoState.watchdogTimer = setInterval(() => {
    if (rvoState.manualStop) return;
    if (rvoState.starting && rvoState.startingAt > 0 && Date.now() - rvoState.startingAt > 60_000) {
      closeRvoSocketOnly();
      rvoState.starting = false;
      rvoState.startingAt = 0;
    }
    if (rvoState.sock) {
      const ws = (rvoState.sock as unknown as { ws?: { isOpen?: boolean; readyState?: number } }).ws;
      if (ws && (ws.isOpen === false || ws.readyState === 2 || ws.readyState === 3)) {
        closeRvoSocketOnly();
        scheduleRvoReconnect(2_000);
      }
      return;
    }
    const credsPath = path.join(RVO_SESSION_DIR, 'creds.json');
    if (!rvoState.starting && !rvoState.reconnectTimer && fs.existsSync(credsPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(credsPath, 'utf8')) as { registered?: boolean };
        if (parsed?.registered) {
          scheduleRvoReconnect(2_000);
        }
      } catch {
        // ignore
      }
    }
  }, 30_000);
  if (typeof rvoState.watchdogTimer.unref === 'function') {
    rvoState.watchdogTimer.unref();
  }
}

function scheduleRvoReconnect(delayMs = 4_000): void {
  if (rvoState.manualStop) return;
  clearRvoReconnectTimer();
  rvoState.reconnectTimer = setTimeout(() => {
    rvoState.reconnectTimer = null;
    void startRvoAndroidSocket(rvoState.pairingNumber || undefined).catch((err) => {
      rvoState.lastError = err instanceof Error ? err.message : String(err);
    });
  }, delayMs);
  if (typeof rvoState.reconnectTimer.unref === 'function') {
    rvoState.reconnectTimer.unref();
  }
}

export interface RvoPairingResult {
  alreadyRegistered: boolean;
  pairingCode?: string;
  phoneNumber?: string;
  connectedJid?: string | null;
  message: string;
}

export async function startRvoAndroidSocket(
  explicitPairingNumber?: string,
  options: { forceFresh?: boolean } = {},
): Promise<RvoPairingResult> {
  if (rvoState.starting) {
    if (rvoState.startingAt > 0 && Date.now() - rvoState.startingAt > 60_000) {
      closeRvoSocketOnly();
      rvoState.starting = false;
    } else {
      return {
        alreadyRegistered: false,
        pairingCode: rvoState.lastPairingCode || undefined,
        phoneNumber: rvoState.pairingNumber || undefined,
        connectedJid: rvoState.connectedJid,
        message: 'RVO Android Listener sedang memulai koneksi, tunggu beberapa detik.',
      };
    }
  }

  rvoState.starting = true;
  rvoState.startingAt = Date.now();
  rvoState.manualStop = false;
  rvoState.lastError = null;
  ensureRvoWatchdogRunning();

  try {
    if (options.forceFresh) {
      closeRvoSocketOnly();
      fs.rmSync(RVO_SESSION_DIR, { recursive: true, force: true });
      rvoState.pairingRequested = false;
      rvoState.lastPairingCode = null;
    } else if (rvoState.sock) {
      closeRvoSocketOnly();
    }

    fs.mkdirSync(RVO_SESSION_DIR, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(RVO_SESSION_DIR);

    const requestedNum = explicitPairingNumber
      ? normalizeWaPhone(explicitPairingNumber)
      : rvoState.pairingNumber || readConfiguredEnvPairingNumber();
    if (requestedNum) {
      rvoState.pairingNumber = requestedNum;
    }

    const usePairingCode = !state.creds.registered && Boolean(requestedNum);
    if (!state.creds.registered && !requestedNum) {
      throw new Error(
        'RVO Android Listener belum tertaut. Jalankan `.rvopair <nomorWA>` (contoh: `.rvopair 6281234567890`) untuk mendapatkan kode pairing.',
      );
    }

    const version = await resolveWaVersion();
    rvoState.browserMode = state.creds.registered ? 'android-listener' : 'ubuntu-pairing';

    const sock = makeWASocket({
      version,
      logger: silentLogger,
      auth: state,
      printQRInTerminal: false,
      // When unregistered and requesting pairing code -> Ubuntu Chrome;
      // Once registered -> Android Chrome listener for native View Once delivery.
      browser: state.creds.registered
        ? Browsers.android('Chrome')
        : Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      keepAliveIntervalMs: 25_000,
      defaultQueryTimeoutMs: 45_000,
    });

    rvoState.sock = sock;
    rvoState.pairingRequested = false;

    let pairingReadyResolve: (() => void) | null = null;
    let pairingReadyReject: ((err: Error) => void) | null = null;
    const pairingReadyPromise = usePairingCode
      ? new Promise<void>((resolve, reject) => {
          pairingReadyResolve = resolve;
          pairingReadyReject = reject;
        })
      : null;

    const pairingReadyTimeout = usePairingCode
      ? setTimeout(() => {
          pairingReadyReject?.(
            new Error('Handshake RVO listener timeout saat menyiapkan pairing code.'),
          );
          pairingReadyResolve = null;
          pairingReadyReject = null;
        }, 22_000)
      : null;

    sock.ev.on('creds.update', () => {
      saveCreds().catch(() => {});
    });

    sock.ev.on('messaging-history.set', ({ messages }) => {
      for (const m of messages) {
        cacheRvoMessage(m);
      }
    });

    sock.ev.on('messages.upsert', ({ messages }) => {
      for (const m of messages || []) {
        cacheRvoMessage(m);
      }
    });

    sock.ev.on('connection.update', async (update) => {
      if (rvoState.sock !== sock) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr && usePairingCode && pairingReadyResolve) {
        if (pairingReadyTimeout) clearTimeout(pairingReadyTimeout);
        pairingReadyResolve();
        pairingReadyResolve = null;
        pairingReadyReject = null;
      }

      if (connection === 'open') {
        if (pairingReadyTimeout) clearTimeout(pairingReadyTimeout);
        pairingReadyResolve?.();
        pairingReadyResolve = null;
        pairingReadyReject = null;

        rvoState.connected = true;
        rvoState.connectedJid = sock.user?.id || null;
        rvoState.connectedAt = new Date().toISOString();
        rvoState.lastPairingCode = null;
        rvoState.lastError = null;

        store.addLog(
          'INFO',
          RVO_PLUGIN_NAME,
          `RVO Android Listener connected (${rvoState.connectedJid || 'linked'}, mode=${rvoState.browserMode})`,
        );

        // Exactly like the Android RVO plugin:
        // If this socket just paired using Ubuntu browser, switch over to Android browser after 2s.
        if (!state.creds.registered || rvoState.browserMode === 'ubuntu-pairing') {
          setTimeout(() => {
            if (rvoState.sock !== sock || rvoState.manualStop) return;
            store.addLog(
              'INFO',
              RVO_PLUGIN_NAME,
              'RVO pairing complete — restarting listener with Android Chrome fingerprint...',
            );
            closeRvoSocketOnly();
            scheduleRvoReconnect(800);
          }, 2000);
        }
      }

      if (connection === 'close') {
        if (pairingReadyTimeout) clearTimeout(pairingReadyTimeout);
        const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } })?.output
          ?.statusCode;
        const reasonMsg =
          lastDisconnect?.error instanceof Error
            ? lastDisconnect.error.message
            : `code ${statusCode || 'unknown'}`;

        pairingReadyReject?.(new Error(`RVO socket closed: ${reasonMsg}`));
        pairingReadyResolve = null;
        pairingReadyReject = null;

        rvoState.connected = false;
        rvoState.connectedJid = null;
        if (rvoState.sock === sock) {
          rvoState.sock = null;
        }

        if (rvoState.manualStop) return;

        if (statusCode === DisconnectReason.loggedOut) {
          rvoState.lastError = 'Logged out from Linked Devices';
          fs.rmSync(RVO_SESSION_DIR, { recursive: true, force: true });
          store.addLog('WARN', RVO_PLUGIN_NAME, 'RVO session logged out; re-pair required.');
          return;
        }

        const credsNow = path.join(RVO_SESSION_DIR, 'creds.json');
        let stillRegistered = Boolean(state.creds.registered);
        if (!stillRegistered && fs.existsSync(credsNow)) {
          try {
            const parsed = JSON.parse(fs.readFileSync(credsNow, 'utf8')) as { registered?: boolean };
            stillRegistered = Boolean(parsed?.registered);
          } catch {
            // ignore
          }
        }

        if (!stillRegistered && !rvoState.pairingRequested) {
          rvoState.lastError = `Pairing socket closed (${reasonMsg})`;
          return;
        }

        rvoState.lastError = reasonMsg;
        const isRestart = statusCode === DisconnectReason.restartRequired || statusCode === 515;
        store.addLog(
          'WARN',
          RVO_PLUGIN_NAME,
          `RVO connection closed (${reasonMsg}), reconnecting in ${isRestart ? '1s' : '4s'}...`,
        );
        scheduleRvoReconnect(isRestart ? 1000 : 4000);
      }
    });

    if (usePairingCode && pairingReadyPromise && requestedNum) {
      await pairingReadyPromise;
      if (rvoState.sock !== sock) {
        throw new Error('RVO socket digantikan sebelum pairing code diminta.');
      }
      rvoState.pairingRequested = true;
      const rawCode = await sock.requestPairingCode(requestedNum, 'BAMZAIDA');
      const formatted = rawCode.length === 8 ? `${rawCode.slice(0, 4)}-${rawCode.slice(4)}` : rawCode;
      rvoState.lastPairingCode = formatted;
      store.addLog(
        'INFO',
        RVO_PLUGIN_NAME,
        `Generated RVO Android Pairing Code ${formatted} for +${requestedNum}`,
      );
      return {
        alreadyRegistered: false,
        pairingCode: formatted,
        phoneNumber: requestedNum,
        connectedJid: null,
        message: `Kode Pairing RVO Android untuk +${requestedNum}: *${formatted}*`,
      };
    }

    return {
      alreadyRegistered: Boolean(state.creds.registered),
      phoneNumber: requestedNum || undefined,
      connectedJid: rvoState.connectedJid,
      message: 'RVO Android Listener aktif dan mendengarkan pesan View Once.',
    };
  } finally {
    rvoState.starting = false;
  }
}

export async function autoRestoreRvoListener(): Promise<void> {
  const credsPath = path.join(RVO_SESSION_DIR, 'creds.json');
  let hasRegisteredCreds = false;
  if (fs.existsSync(credsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(credsPath, 'utf8')) as { registered?: boolean };
      hasRegisteredCreds = Boolean(parsed?.registered);
    } catch {
      hasRegisteredCreds = false;
    }
  }

  const envNumber = readConfiguredEnvPairingNumber();
  if (!hasRegisteredCreds && !envNumber) return;

  try {
    const res = await startRvoAndroidSocket(envNumber || undefined);
    if (res.pairingCode) {
      store.addLog(
        'INFO',
        RVO_PLUGIN_NAME,
        `[RVO AUTO-PAIR] Masukkan kode ${res.pairingCode} di WhatsApp -> Perangkat Tertaut (${res.phoneNumber})`,
      );
    }
  } catch (err) {
    store.addLog(
      'WARN',
      RVO_PLUGIN_NAME,
      `RVO auto-start skipped/failed: ${err instanceof Error ? err.message : 'unknown'}`,
    );
  }
}

export async function logoutRvoListener(): Promise<void> {
  rvoState.manualStop = true;
  clearRvoReconnectTimer();
  if (rvoState.sock) {
    try {
      await rvoState.sock.logout();
    } catch {
      // ignore logout failure
    }
  }
  closeRvoSocketOnly();
  fs.rmSync(RVO_SESSION_DIR, { recursive: true, force: true });
  rvoState.pairingNumber = '';
  rvoState.lastPairingCode = null;
  rvoState.pairingRequested = false;
  rvoState.lastError = null;
}

export function getRvoListenerStatus(): {
  connected: boolean;
  starting: boolean;
  browserMode: string;
  connectedJid: string | null;
  connectedAt: string | null;
  pairingNumber: string;
  lastPairingCode: string | null;
  lastError: string | null;
  cachedMessages: number;
  cachedViewOnceCount: number;
  cachedMediaCount: number;
  hasSavedSession: boolean;
} {
  trimCache();
  let voCount = 0;
  for (const entry of rvoState.byMessageId.values()) {
    if (entry.isViewOnce) voCount += 1;
  }
  const credsPath = path.join(RVO_SESSION_DIR, 'creds.json');
  return {
    connected: rvoState.connected,
    starting: rvoState.starting,
    browserMode: rvoState.browserMode,
    connectedJid: rvoState.connectedJid,
    connectedAt: rvoState.connectedAt,
    pairingNumber: rvoState.pairingNumber,
    lastPairingCode: rvoState.lastPairingCode,
    lastError: rvoState.lastError,
    cachedMessages: rvoState.byMessageId.size,
    cachedViewOnceCount: voCount,
    cachedMediaCount: rvoState.recentMedia.length,
    hasSavedSession: fs.existsSync(credsPath),
  };
}

export interface RecoveredRvoResult {
  kind: 'image' | 'video' | 'audio' | 'sticker' | 'document' | 'text';
  buffer: Buffer;
  mimetype: string;
  caption?: string;
  fileName?: string;
  textContent?: string;
  ptt?: boolean;
  isViewOnce: boolean;
  sourceSocket: 'android-rvo' | 'main-bot';
}

function getActiveDownloadSocket(mainSock: WASocket): {
  sock: WASocket;
  source: 'android-rvo' | 'main-bot';
} {
  if (rvoState.sock && rvoState.connected) {
    return { sock: rvoState.sock, source: 'android-rvo' };
  }
  return { sock: mainSock, source: 'main-bot' };
}

async function downloadNormalizedNodeBuffer(
  mediaNode: MediaNodeMatch,
  targetMsg: WAMessage,
  activeSock: WASocket,
): Promise<Buffer> {
  const normalized = normalizeMediaForDownload(mediaNode) || mediaNode;
  const wrapped: WAMessage = {
    key: targetMsg.key,
    message: {
      [normalized.type]: normalized.media,
    } as unknown as proto.IMessage,
  };

  let primaryErr: unknown = null;
  try {
    const out = await downloadMediaMessage(
      wrapped,
      'buffer',
      {},
      {
        logger: silentLogger,
        reuploadRequest: activeSock.updateMediaMessage,
      },
    );
    const buf = Buffer.isBuffer(out) ? out : Buffer.from(out as Uint8Array);
    if (buf.length > 0) return buf;
  } catch (err) {
    primaryErr = err;
  }

  // Direct stream fallback using normalized keys
  const m = normalized.media;
  const mediaKey = toBuffer(m.mediaKey);
  const directPath = typeof m.directPath === 'string' ? m.directPath : undefined;
  const url = typeof m.url === 'string' ? m.url : undefined;

  if (mediaKey && (directPath || url)) {
    const stream = await downloadContentFromMessage(
      {
        mediaKey,
        directPath,
        url,
      },
      mediaTypeToBaileysCategory(normalized.type),
    );
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const buf = Buffer.concat(chunks);
    if (buf.length > 0) return buf;
  }

  throw primaryErr instanceof Error
    ? primaryErr
    : new Error('Gagal mengunduh media View Once (kunci dekripsi tidak tersedia)');
}

export async function recoverViewOnceWithRvoListener(params: {
  msg: WAMessage;
  mainSock: WASocket;
  remoteJid: string;
}): Promise<RecoveredRvoResult | null> {
  const { msg, mainSock, remoteJid } = params;
  trimCache();

  // First check direct View Once attached to incoming message itself (caption .rvo on viewOnce)
  const directVo = findViewOnce(msg.message);
  if (directVo?.media) {
    const { sock: dlSock, source } = getActiveDownloadSocket(mainSock);
    const buffer = await downloadNormalizedNodeBuffer(directVo.media, msg, dlSock);
    return buildRecoveredResult(directVo.media, directVo.content, buffer, true, source);
  }

  const ctx = extractContextInfoSimple(msg.message);
  if (!ctx) return null;

  const quotedId = ctx.stanzaId || '';
  const quotedSender = ctx.participant || '';
  const cachedSnap = quotedId ? rvoState.byMessageId.get(quotedId) : undefined;

  const quotedMsgObj: WAMessage | null = ctx.quotedMessage
    ? {
        key: {
          remoteJid,
          fromMe: false,
          id: quotedId || msg.key.id || 'quoted',
          participant: quotedSender || undefined,
        },
        message: ctx.quotedMessage,
      }
    : null;

  // Candidate list following user's RVO plugin flow:
  // 1) cached snapshot from Android RVO / incoming stream (often holds full mediaKey)
  // 2) quoted message from contextInfo
  // 3) recentMedia 5-min same-chat fallback if quoted is stripped ViewOnce stub
  const candidates: Array<{
    target: WAMessage;
    vo: ViewOnceMatch | null;
    media: MediaNodeMatch | null;
    isVo: boolean;
  }> = [];

  if (cachedSnap?.msg?.message) {
    const vo = findViewOnce(cachedSnap.msg.message);
    const media = normalizeMediaForDownload(vo?.media || findAnyMedia(cachedSnap.msg.message));
    if (media) {
      candidates.push({
        target: cachedSnap.msg,
        vo,
        media,
        isVo: Boolean(vo || cachedSnap.isViewOnce),
      });
    }
  }

  if (quotedMsgObj?.message) {
    const vo = findViewOnce(quotedMsgObj.message);
    const media = normalizeMediaForDownload(vo?.media || findAnyMedia(quotedMsgObj.message));
    if (media) {
      candidates.push({
        target: quotedMsgObj,
        vo,
        media,
        isVo: Boolean(vo),
      });
    }
  }

  // Fallback for stripped View-Once stub where Android RVO / listener saw the original media
  // slightly earlier in the same chat with different stanza/sender JID format (LID vs PN).
  const isQuotedStub = Boolean(
    ctx.quotedMessage &&
      (findViewOnce(ctx.quotedMessage) ||
        (!getMediaNode(unwrapContentTree(ctx.quotedMessage)) &&
          !(ctx.quotedMessage.conversation || ctx.quotedMessage.extendedTextMessage?.text))),
  );

  if (isQuotedStub || candidates.length === 0) {
    const now = Date.now();
    const recentCandidates = [...rvoState.recentMedia]
      .reverse()
      .filter((entry) => {
        if (entry.chat !== remoteJid) return false;
        if (now - entry.time >= STUB_FALLBACK_WINDOW_MS) return false;
        return entry.isViewOnce || !quotedSender || entry.sender === quotedSender;
      });

    for (const recent of recentCandidates.slice(0, 3)) {
      const vo = findViewOnce(recent.msg.message);
      const media = normalizeMediaForDownload(vo?.media || findAnyMedia(recent.msg.message));
      if (media) {
        candidates.push({
          target: recent.msg,
          vo,
          media,
          isVo: Boolean(vo || recent.isViewOnce),
        });
      }
    }
  }

  const { sock: primarySock, source: primarySource } = getActiveDownloadSocket(mainSock);
  let lastError: Error | null = null;

  for (const cand of candidates) {
    if (!cand.media) continue;
    try {
      const buffer = await downloadNormalizedNodeBuffer(cand.media, cand.target, primarySock);
      return buildRecoveredResult(
        cand.media,
        cand.vo?.content || unwrapContentTree(cand.target.message),
        buffer,
        cand.isVo,
        primarySource,
      );
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      // If RVO socket failed, try mainSock once as secondary fallback
      if (primarySock !== mainSock) {
        try {
          const buffer = await downloadNormalizedNodeBuffer(cand.media, cand.target, mainSock);
          return buildRecoveredResult(
            cand.media,
            cand.vo?.content || unwrapContentTree(cand.target.message),
            buffer,
            cand.isVo,
            'main-bot',
          );
        } catch (err2) {
          lastError = err2 instanceof Error ? err2 : new Error(String(err2));
        }
      }
    }
  }

  // Plain-text ViewOnce fallback (rare, matches user's plugin logic)
  const fallbackSource = cachedSnap?.msg?.message || ctx.quotedMessage;
  const fallbackVo = findViewOnce(fallbackSource);
  if (fallbackVo?.content) {
    const voText =
      (fallbackVo.content.conversation as string | undefined) ||
      ((fallbackVo.content.extendedTextMessage as { text?: string } | undefined)?.text) ||
      '';
    if (voText.trim()) {
      return {
        kind: 'text',
        buffer: Buffer.from(voText, 'utf8'),
        mimetype: 'text/plain',
        textContent: voText,
        isViewOnce: true,
        sourceSocket: primarySource,
      };
    }
  }

  if (lastError) throw lastError;
  return null;
}

function buildRecoveredResult(
  mediaNode: MediaNodeMatch,
  content: Record<string, unknown> | null,
  buffer: Buffer,
  isViewOnce: boolean,
  sourceSocket: 'android-rvo' | 'main-bot',
): RecoveredRvoResult {
  const m = mediaNode.media;
  const mimetype =
    (typeof m.mimetype === 'string' && m.mimetype) ||
    (mediaNode.type === 'imageMessage'
      ? 'image/jpeg'
      : mediaNode.type === 'videoMessage'
        ? 'video/mp4'
        : mediaNode.type === 'audioMessage'
          ? 'audio/ogg; codecs=opus'
          : mediaNode.type === 'stickerMessage'
            ? 'image/webp'
            : 'application/octet-stream');

  const caption =
    (typeof m.caption === 'string' && m.caption) ||
    (typeof content?.caption === 'string' && content.caption) ||
    undefined;

  const fileName = typeof m.fileName === 'string' ? m.fileName : undefined;
  const ptt = Boolean(m.ptt);

  const kind: RecoveredRvoResult['kind'] =
    mediaNode.type === 'imageMessage'
      ? 'image'
      : mediaNode.type === 'videoMessage'
        ? 'video'
        : mediaNode.type === 'audioMessage'
          ? 'audio'
          : mediaNode.type === 'stickerMessage'
            ? 'sticker'
            : 'document';

  return {
    kind,
    buffer,
    mimetype,
    caption,
    fileName,
    ptt,
    isViewOnce,
    sourceSocket,
  };
}
