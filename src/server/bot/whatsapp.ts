import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import makeWASocket, {
  Browsers,
  BufferJSON,
  DisconnectReason,
  downloadContentFromMessage,
  extractMessageContent,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  generateWAMessageFromContent,
  initAuthCreds,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  prepareWAMessageMedia,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type MediaType,
  type SignalDataSet,
  type SignalDataType,
  type SignalDataTypeMap,
  type SignalKeyStore,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import sharp from 'sharp';
import { normalizeWaPhone, store } from '../database/store.js';
import { ensureAudioStickerProtoPatched } from '../media/audioStickerNative.js';
import { getStoreDirPath } from '../security/encryption.js';
import type { BotSendOptions, WaMessageKeyLike, WhatsappSessionInfo } from '../types.js';
import {
  checkAndHandleAfkPassive,
  handleIncomingWhatsappCommand,
  hasActiveAfkUsers,
  hasPendingAudioStickerSession,
  isBotCommandOrBatchReply,
  type SendButtonsOptions,
} from './commands.js';
import { canConsumePlainGameReply } from './games.js';
import { canConsumePlainLiveWebReply } from './liveWeb.js';
import {
  fetchPrayerScheduleForDate,
  formatPrayerAnnouncementMessage,
  getTimezoneShortLabel,
  getZonedClockParts,
  matchDuePrayer,
  normalizePrayerTimezone,
  type PrayerTimeKey,
} from './prayer.js';
import {
  autoRestoreRvoListener,
  cacheRvoMessage,
  recoverViewOnceWithRvoListener,
} from './rvoListener.js';
import { telegramBot } from './telegram.js';
import { voipCaller } from './voipCaller.js';

const BOT_PHOTO_PATH = path.resolve(
  process.cwd(),
  'public/assets/aistudio/file_00000000788c8211a54727a57f355843_bd7f84b8.png',
);

const TYPES_WITH_PREFIX_COLLISIONS: SignalDataType[] = ['sender-key', 'sender-key-memory'];

function useEncryptedStoreAuthState(): {
  state: AuthenticationState;
  saveCreds: () => void;
} {
  const authMap = store.getBaileysAuthMap();

  const readData = <T>(key: string): T | null => {
    const raw = authMap[key];
    if (!raw) return null;
    try {
      return JSON.parse(raw, BufferJSON.reviver) as T;
    } catch {
      return null;
    }
  };

  const writeData = (key: string, data: unknown): void => {
    if (data === null || data === undefined) {
      store.setBaileysAuthEntry(key, null);
    } else {
      store.setBaileysAuthEntry(key, JSON.stringify(data, BufferJSON.replacer));
    }
  };

  const creds: AuthenticationCreds = readData<AuthenticationCreds>('creds.json') || initAuthCreds();

  const keys: SignalKeyStore = {
    get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
      const data: { [id: string]: SignalDataTypeMap[T] } = {};
      for (const id of ids) {
        let value = readData<SignalDataTypeMap[T]>(`${type}-${id}.json`);
        if (type === 'app-state-sync-key' && value) {
          value = proto.Message.AppStateSyncKeyData.fromObject(
            value as Record<string, unknown>,
          ) as unknown as SignalDataTypeMap[T];
        }
        if (value !== null && value !== undefined) {
          data[id] = value;
        }
      }
      return data;
    },
    set: async (data: SignalDataSet) => {
      for (const category of Object.keys(data) as Array<keyof SignalDataTypeMap>) {
        const catMap = data[category];
        if (!catMap) continue;
        for (const id of Object.keys(catMap)) {
          const value = catMap[id];
          writeData(`${category}-${id}.json`, value ?? null);
        }
      }
    },
    clear: async () => {
      for (const key of Object.keys(authMap)) {
        if (key !== 'creds.json') {
          store.setBaileysAuthEntry(key, null);
        }
      }
    },
    list: async function* <T extends keyof SignalDataTypeMap>(type: T) {
      const prefix = `${type}-`;
      const longerPrefixes = TYPES_WITH_PREFIX_COLLISIONS.filter(
        (other) => other !== type && other.startsWith(`${type}-`),
      ).map((other) => `${other}-`);

      for (const key of Object.keys(authMap)) {
        if (!key.startsWith(prefix) || !key.endsWith('.json')) continue;
        if (longerPrefixes.some((p) => key.startsWith(p))) continue;
        const id = key.slice(prefix.length, -'.json'.length);
        let value = readData<SignalDataTypeMap[T]>(key);
        if (type === 'app-state-sync-key' && value) {
          value = proto.Message.AppStateSyncKeyData.fromObject(
            value as Record<string, unknown>,
          ) as unknown as SignalDataTypeMap[T];
        }
        if (value !== null && value !== undefined) {
          yield [id, value] as const;
        }
      }
    },
    listIds: async function* <T extends keyof SignalDataTypeMap>(type: T) {
      const prefix = `${type}-`;
      const longerPrefixes = TYPES_WITH_PREFIX_COLLISIONS.filter(
        (other) => other !== type && other.startsWith(`${type}-`),
      ).map((other) => `${other}-`);

      for (const key of Object.keys(authMap)) {
        if (!key.startsWith(prefix) || !key.endsWith('.json')) continue;
        if (longerPrefixes.some((p) => key.startsWith(p))) continue;
        yield key.slice(prefix.length, -'.json'.length);
      }
    },
  };

  return {
    state: {
      creds,
      keys,
    },
    saveCreds: () => {
      writeData('creds.json', creds);
    },
  };
}

export function unwrapBaileysMessage(
  rawMessage: proto.IMessage | null | undefined,
): proto.IMessage | null {
  if (!rawMessage) return null;
  let current: proto.IMessage | null | undefined = normalizeMessageContent(rawMessage) || rawMessage;
  for (let depth = 0; depth < 8 && current; depth += 1) {
    if (current.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message;
      continue;
    }
    if (current.viewOnceMessage?.message) {
      current = current.viewOnceMessage.message;
      continue;
    }
    if (current.viewOnceMessageV2?.message) {
      current = current.viewOnceMessageV2.message;
      continue;
    }
    if (current.viewOnceMessageV2Extension?.message) {
      current = current.viewOnceMessageV2Extension.message;
      continue;
    }
    if (current.editedMessage?.message) {
      current = current.editedMessage.message;
      continue;
    }
    if (current.deviceSentMessage?.message) {
      current = current.deviceSentMessage.message;
      continue;
    }
    if (current.documentWithCaptionMessage?.message) {
      current = current.documentWithCaptionMessage.message;
      continue;
    }
    if (current.botInvokeMessage?.message) {
      current = current.botInvokeMessage.message;
      continue;
    }
    if (current.associatedChildMessage?.message) {
      current = current.associatedChildMessage.message;
      continue;
    }
    if (current.groupStatusMessage?.message) {
      current = current.groupStatusMessage.message;
      continue;
    }
    if (current.groupStatusMessageV2?.message) {
      current = current.groupStatusMessageV2.message;
      continue;
    }
    const extracted = extractMessageContent(current);
    if (extracted && extracted !== current) {
      current = extracted;
      continue;
    }
    break;
  }
  return current || null;
}

export function findContextInfoDeep(raw: unknown): proto.IContextInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const visited = new WeakSet<object>();
  let fallbackCtx: proto.IContextInfo | undefined;

  const walk = (node: unknown, depth: number): proto.IContextInfo | undefined => {
    if (!node || typeof node !== 'object' || depth > 8) return undefined;
    if (visited.has(node)) return undefined;
    visited.add(node);

    const rec = node as Record<string, unknown>;
    const directCtx = rec.contextInfo;
    if (directCtx && typeof directCtx === 'object') {
      const ctx = directCtx as proto.IContextInfo;
      if (ctx.quotedMessage || ctx.stanzaId) {
        return ctx;
      }
      if (!fallbackCtx) fallbackCtx = ctx;
    }

    for (const [key, val] of Object.entries(rec)) {
      if (key === 'contextInfo' || key === 'quotedMessage') continue;
      if (val && typeof val === 'object' && !Buffer.isBuffer(val) && !(val instanceof Uint8Array)) {
        const found = walk(val, depth + 1);
        if (found) return found;
      }
    }
    return undefined;
  };

  return (
    walk(raw, 0) ||
    walk(unwrapBaileysMessage(raw as proto.IMessage), 0) ||
    fallbackCtx
  );
}

function findContextInfo(content: proto.IMessage | null): proto.IContextInfo | undefined {
  return findContextInfoDeep(content);
}

function hasDownloadableSticker(content: proto.IMessage | null): boolean {
  if (!content) return false;
  return Boolean(content.stickerMessage);
}

function hasDownloadableImage(content: proto.IMessage | null): boolean {
  if (!content) return false;
  if (content.imageMessage || content.stickerMessage) return true;
  if (content.documentMessage) {
    const mime = (content.documentMessage.mimetype || '').toLowerCase();
    const fname = (content.documentMessage.fileName || '').toLowerCase();
    if (mime.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif)$/i.test(fname)) {
      return true;
    }
  }
  return false;
}

function hasDownloadableVideo(content: proto.IMessage | null): boolean {
  if (!content) return false;
  if (content.videoMessage) return true;
  if (content.documentMessage) {
    const mime = (content.documentMessage.mimetype || '').toLowerCase();
    const fname = (content.documentMessage.fileName || '').toLowerCase();
    if (mime.startsWith('video/') || /\.(mp4|mov|mkv|webm|m4v)$/i.test(fname)) {
      return true;
    }
  }
  return false;
}

function hasDownloadableAudio(content: proto.IMessage | null): boolean {
  if (!content) return false;
  if (content.audioMessage) return true;
  if (content.documentMessage) {
    const mime = (content.documentMessage.mimetype || '').toLowerCase();
    const fname = (content.documentMessage.fileName || '').toLowerCase();
    if (mime.startsWith('audio/') || /\.(mp3|ogg|m4a|wav|opus|aac)$/i.test(fname)) {
      return true;
    }
  }
  return false;
}

export function hasViewOnceWrapper(rawMsg: proto.IMessage | null | undefined): boolean {
  if (!rawMsg || typeof rawMsg !== 'object') return false;
  const visited = new WeakSet<object>();

  const walk = (cur: unknown, depth: number): boolean => {
    if (!cur || typeof cur !== 'object' || depth > 8) return false;
    if (visited.has(cur)) return false;
    visited.add(cur);

    const msg = cur as proto.IMessage;
    if (msg.viewOnceMessage || msg.viewOnceMessageV2 || msg.viewOnceMessageV2Extension) {
      return true;
    }
    if (
      msg.imageMessage?.viewOnce ||
      msg.videoMessage?.viewOnce ||
      msg.audioMessage?.viewOnce
    ) {
      return true;
    }

    const nestedCandidates = [
      msg.ephemeralMessage?.message,
      msg.editedMessage?.message,
      msg.deviceSentMessage?.message,
      msg.documentWithCaptionMessage?.message,
      msg.botInvokeMessage?.message,
      msg.associatedChildMessage?.message,
      msg.groupStatusMessage?.message,
      msg.groupStatusMessageV2?.message,
    ];
    for (const next of nestedCandidates) {
      if (next && walk(next, depth + 1)) return true;
    }
    return false;
  };

  return walk(rawMsg, 0);
}

export interface ExtractedMediaCandidate {
  kind: 'image' | 'video' | 'audio' | 'document';
  mediaType: MediaType;
  mediaObj: {
    url?: string | null;
    directPath?: string | null;
    thumbnailDirectPath?: string | null;
    mediaKey?: Uint8Array | Buffer | null;
    mimetype?: string | null;
    caption?: string | null;
    fileName?: string | null;
    ptt?: boolean | null;
    viewOnce?: boolean | null;
  };
  wrappedForBaileys: proto.IMessage;
  mimetype: string;
  caption?: string;
  fileName?: string;
  ptt?: boolean;
  isViewOnce: boolean;
  hasCredentials: boolean;
}

export function findMediaInMessage(
  rawMsg: proto.IMessage | null | undefined,
): ExtractedMediaCandidate | null {
  if (!rawMsg || typeof rawMsg !== 'object') return null;
  const voFlag = hasViewOnceWrapper(rawMsg);
  const visited = new WeakSet<object>();

  const checkContentNode = (node: proto.IMessage | null | undefined): ExtractedMediaCandidate | null => {
    if (!node || typeof node !== 'object') return null;

    if (node.imageMessage) {
      const m = node.imageMessage;
      return {
        kind: 'image',
        mediaType: 'image',
        mediaObj: m,
        wrappedForBaileys: { imageMessage: m },
        mimetype: m.mimetype || 'image/jpeg',
        caption: m.caption || undefined,
        isViewOnce: voFlag || Boolean(m.viewOnce),
        hasCredentials: Boolean(m.mediaKey && (m.url || m.directPath)),
      };
    }

    if (node.videoMessage) {
      const m = node.videoMessage;
      return {
        kind: 'video',
        mediaType: 'video',
        mediaObj: m,
        wrappedForBaileys: { videoMessage: m },
        mimetype: m.mimetype || 'video/mp4',
        caption: m.caption || undefined,
        isViewOnce: voFlag || Boolean(m.viewOnce),
        hasCredentials: Boolean(m.mediaKey && (m.url || m.directPath)),
      };
    }

    if (node.audioMessage) {
      const m = node.audioMessage;
      return {
        kind: 'audio',
        mediaType: 'audio',
        mediaObj: m,
        wrappedForBaileys: { audioMessage: m },
        mimetype: m.mimetype || 'audio/ogg; codecs=opus',
        isViewOnce: voFlag || Boolean(m.viewOnce),
        ptt: Boolean(m.ptt),
        hasCredentials: Boolean(m.mediaKey && (m.url || m.directPath)),
      };
    }

    if (node.stickerMessage) {
      const m = node.stickerMessage;
      return {
        kind: 'image',
        mediaType: 'sticker',
        mediaObj: m,
        wrappedForBaileys: { stickerMessage: m },
        mimetype: m.mimetype || 'image/webp',
        isViewOnce: voFlag,
        hasCredentials: Boolean(m.mediaKey && (m.url || m.directPath)),
      };
    }

    if (node.documentMessage) {
      const m = node.documentMessage;
      const mime = (m.mimetype || '').toLowerCase();
      const fname = (m.fileName || '').toLowerCase();
      let kind: 'image' | 'video' | 'audio' | 'document' = 'document';
      if (mime.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif)$/i.test(fname)) {
        kind = 'image';
      } else if (mime.startsWith('video/') || /\.(mp4|mov|mkv|webm|m4v)$/i.test(fname)) {
        kind = 'video';
      } else if (mime.startsWith('audio/') || /\.(mp3|ogg|m4a|wav|opus|aac)$/i.test(fname)) {
        kind = 'audio';
      }
      return {
        kind,
        mediaType: 'document',
        mediaObj: m,
        wrappedForBaileys: { documentMessage: m },
        mimetype: m.mimetype || 'application/octet-stream',
        caption: m.caption || undefined,
        fileName: m.fileName || undefined,
        isViewOnce: voFlag,
        hasCredentials: Boolean(m.mediaKey && (m.url || m.directPath)),
      };
    }

    return null;
  };

  const walk = (node: unknown, depth: number): ExtractedMediaCandidate | null => {
    if (!node || typeof node !== 'object' || depth > 8) return null;
    if (visited.has(node)) return null;
    visited.add(node);

    const msg = node as proto.IMessage;
    const direct = checkContentNode(msg);
    if (direct) return direct;

    const nestedCandidates = [
      msg.viewOnceMessage?.message,
      msg.viewOnceMessageV2?.message,
      msg.viewOnceMessageV2Extension?.message,
      msg.ephemeralMessage?.message,
      msg.editedMessage?.message,
      msg.deviceSentMessage?.message,
      msg.documentWithCaptionMessage?.message,
      msg.botInvokeMessage?.message,
      msg.associatedChildMessage?.message,
      msg.groupStatusMessage?.message,
      msg.groupStatusMessageV2?.message,
    ];
    for (const next of nestedCandidates) {
      if (next) {
        const res = walk(next, depth + 1);
        if (res) return res;
      }
    }
    return null;
  };

  return walk(rawMsg, 0) || checkContentNode(unwrapBaileysMessage(rawMsg));
}

function hasReadableTextInMessage(rawMsg: proto.IMessage | null | undefined): boolean {
  const unwrapped = unwrapBaileysMessage(rawMsg);
  if (!unwrapped) return false;
  return Boolean(
    (unwrapped.conversation && unwrapped.conversation.trim()) ||
      (unwrapped.extendedTextMessage?.text && unwrapped.extendedTextMessage.text.trim()),
  );
}

function extractTextFromBaileysMessage(rawMessage: proto.IMessage | null | undefined): string {
  const content = unwrapBaileysMessage(rawMessage);
  if (!content) return '';

  const nativeParamsRaw = content.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
  if (nativeParamsRaw) {
    try {
      const parsed = JSON.parse(nativeParamsRaw) as {
        id?: string;
        selectedId?: string;
        selected_id?: string;
        selectedRowId?: string;
        display_text?: string;
      };
      const clickedId =
        parsed.id || parsed.selectedId || parsed.selected_id || parsed.selectedRowId || parsed.display_text;
      if (clickedId && String(clickedId).trim()) {
        return String(clickedId).trim();
      }
    } catch {
      // ignore malformed paramsJson
    }
  }

  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    content.documentWithCaptionMessage?.message?.documentMessage?.caption ||
    content.buttonsResponseMessage?.selectedButtonId ||
    content.buttonsResponseMessage?.selectedDisplayText ||
    content.listResponseMessage?.singleSelectReply?.selectedRowId ||
    content.listResponseMessage?.title ||
    content.templateButtonReplyMessage?.selectedId ||
    content.templateButtonReplyMessage?.selectedDisplayText ||
    content.interactiveResponseMessage?.body?.text ||
    ''
  );
}

const RECENT_MEDIA_CACHE_FILE = path.join(getStoreDirPath(), 'recent-media.json');
const PREVENTIVE_RECONNECT_INTERVAL_MS = 30 * 60_000;

class WhatsappBotManager {
  private sock: WASocket | null = null;
  private isConnecting = false;
  private manualStop = false;
  private stopReasonPermanent = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private preventiveReconnectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private prayerTimer: NodeJS.Timeout | null = null;
  private prayerTickRunning = false;
  private lastSocketActivityAt = Date.now();
  private lastPresenceSentAt = 0;
  private lastConnectedAt = 0;
  private lastConnectStartedAt = 0;
  private consecutiveHeartbeatFailures = 0;
  private recentCacheWriteTimer: NodeJS.Timeout | null = null;
  private recentCacheWriteQueue: Promise<void> = Promise.resolve();
  private logger = pino({ level: 'silent' });
  private recentMessages = new Map<string, proto.IMessage>();
  private botSentMessageIds = new Set<string>();
  private botPhotoBuffer: Buffer | null | undefined = undefined;
  private botPhotoOptimizedPromise: Promise<void> | null = null;
  private cachedWaVersion: { version: [number, number, number]; fetchedAt: number } | null = null;
  private cachedDefaultHeaderImage: {
    sock: WASocket;
    imageMessage: proto.Message.IImageMessage;
    cachedAt: number;
  } | null = null;
  private defaultHeaderUploadPromise: Promise<proto.Message.IImageMessage | undefined> | null = null;

  constructor() {
    this.loadRecentMediaCache();
    this.prewarmOptimizedBotPhoto();
    this.ensureWatchdogRunning();
    this.ensurePrayerSchedulerRunning();
    telegramBot.registerSharedPrayerHandler((opts) => this.sendPrayerAnnouncementNow(opts));
  }

  private ensurePrayerSchedulerRunning(): void {
    if (this.prayerTimer) return;
    this.prayerTimer = setInterval(() => {
      void this.tickPrayerSchedule();
    }, 20_000);
  }

  public async sendPrayerAnnouncementNow(opts?: {
    prayerKey?: PrayerTimeKey;
    test?: boolean;
    targetJid?: string;
  }): Promise<{
    sent: number;
    failed: number;
    prayer: string;
    time: string;
    city: string;
    skippedReason?: string;
  }> {
    const activeSock = this.sock;
    const session = store.getSessionInfo();
    const waConnected = Boolean(activeSock && session.status === 'CONNECTED');
    const tgConnected = store.getTelegramSessionInfo().status === 'CONNECTED';

    if (!waConnected && !tgConnected) {
      throw new Error('WhatsApp dan Telegram bot sedang tidak terhubung.');
    }

    // If explicitly targeted at a Telegram numeric chat ID
    if (opts?.targetJid && /^-?\d+$/.test(opts.targetJid)) {
      if (!tgConnected) {
        throw new Error('Telegram bot sedang tidak terhubung.');
      }
      return await telegramBot.sendPrayerAnnouncementNow(opts);
    }

    const settings = store.getSettings();
    const tz = normalizePrayerTimezone(settings.prayerTimezone);
    const tzLabel = getTimezoneShortLabel(tz);
    const schedule = await fetchPrayerScheduleForDate({
      cityId: settings.prayerCityId,
      cityName: settings.prayerCityName,
      timezone: tz,
    });

    const chosenKey: PrayerTimeKey = opts?.prayerKey || 'subuh';
    const messageText = formatPrayerAnnouncementMessage(
      schedule,
      chosenKey,
      tzLabel,
      Boolean(opts?.test),
    );
    const photoBuf = this.getBotPhotoBuffer();

    let sent = 0;
    let failed = 0;

    if (waConnected && activeSock) {
      let waTargets: string[] = [];
      if (opts?.targetJid) {
        waTargets = [opts.targetJid];
      } else {
        const muted = new Set(Array.isArray(settings.prayerMutedJids) ? settings.prayerMutedJids : []);
        try {
          const groups = await activeSock.groupFetchAllParticipating();
          for (const g of Object.values(groups)) {
            if (g?.id && g.id.endsWith('@g.us') && !muted.has(g.id)) {
              waTargets.push(g.id);
            }
          }
        } catch (grpErr) {
          store.addLog(
            'WARN',
            'PRAYER_AUTO',
            `Failed listing groups for prayer announcement: ${grpErr instanceof Error ? grpErr.message : 'unknown'}`,
          );
        }

        if (settings.prayerTarget === 'all') {
          for (const u of store.listUsers()) {
            if (u.status !== 'active' || u.platform === 'telegram') continue;
            const jid = `${u.waPhone}@s.whatsapp.net`;
            if (!muted.has(jid) && !waTargets.includes(jid)) {
              waTargets.push(jid);
            }
          }
        }
      }

      for (let i = 0; i < waTargets.length; i += 1) {
        const targetJid = waTargets[i];
        try {
          let sentMsg;
          if (photoBuf && photoBuf.length > 0) {
            try {
              sentMsg = await activeSock.sendMessage(targetJid, {
                image: photoBuf,
                caption: messageText,
              });
            } catch {
              sentMsg = await activeSock.sendMessage(targetJid, { text: messageText });
            }
          } else {
            sentMsg = await activeSock.sendMessage(targetJid, { text: messageText });
          }
          this.rememberBotMessageId(sentMsg?.key?.id);
          sent += 1;
        } catch {
          failed += 1;
        }
        if (i < waTargets.length - 1) {
          await new Promise((r) => setTimeout(r, 400));
        }
      }
    }

    if (!opts?.targetJid && tgConnected) {
      try {
        const tgRes = await telegramBot.sendPrayerAnnouncementNow({
          prayerKey: chosenKey,
          test: opts?.test,
        });
        sent += tgRes.sent;
        failed += tgRes.failed;
      } catch {
        // non-fatal for Telegram broadcast leg
      }
    }

    if (sent === 0 && failed === 0) {
      return {
        sent: 0,
        failed: 0,
        prayer: chosenKey.toUpperCase(),
        time: `${schedule[chosenKey]} ${tzLabel}`,
        city: schedule.cityName,
        skippedReason: 'Tidak ada target grup/chat aktif',
      };
    }

    store.addLog(
      'INFO',
      opts?.test ? 'PRAYER_TEST' : 'PRAYER_AUTO',
      `Sent ${chosenKey.toUpperCase()} (${schedule[chosenKey]} ${tzLabel}) announcement for ${schedule.cityName} -> ${sent} sent, ${failed} failed`,
    );

    return {
      sent,
      failed,
      prayer: chosenKey.toUpperCase(),
      time: `${schedule[chosenKey]} ${tzLabel}`,
      city: schedule.cityName,
    };
  }

  private async tickPrayerSchedule(): Promise<void> {
    if (this.prayerTickRunning) return;
    this.prayerTickRunning = true;
    try {
      const settings = store.getSettings();
      if (settings.prayerEnabled === false) return;
      const waConnected = Boolean(this.sock && store.getSessionInfo().status === 'CONNECTED');
      const tgConnected = store.getTelegramSessionInfo().status === 'CONNECTED';
      if (!waConnected && !tgConnected) return;

      const tz = normalizePrayerTimezone(settings.prayerTimezone);
      const { dateKey, hhmm } = getZonedClockParts(tz);
      const schedule = await fetchPrayerScheduleForDate({
        cityId: settings.prayerCityId,
        cityName: settings.prayerCityName,
        timezone: tz,
      });
      if (schedule.dateKey !== dateKey) return;

      const due = matchDuePrayer(schedule, hhmm);
      if (!due) return;

      const dedupKey = `${schedule.dateKey}:${due.key}`;
      if (store.getLastPrayerSentKey() === dedupKey) {
        return;
      }
      store.setLastPrayerSentKey(dedupKey);
      await this.sendPrayerAnnouncementNow({ prayerKey: due.key });
    } catch (err) {
      store.addLog(
        'WARN',
        'PRAYER_AUTO',
        `Prayer schedule tick error: ${err instanceof Error ? err.message : 'unknown'}`,
      );
    } finally {
      this.prayerTickRunning = false;
    }
  }

  private clearPreventiveReconnectTimer(): void {
    if (this.preventiveReconnectTimer) {
      clearTimeout(this.preventiveReconnectTimer);
      this.preventiveReconnectTimer = null;
    }
  }

  private schedulePreventiveReconnect(delayMs = PREVENTIVE_RECONNECT_INTERVAL_MS): void {
    this.clearPreventiveReconnectTimer();
    const safeDelay = Math.max(30_000, delayMs);
    const nextIso = new Date(Date.now() + safeDelay).toISOString();
    store.updateSessionInfo({ nextReconnectAt: nextIso });
    this.preventiveReconnectTimer = setTimeout(() => {
      this.preventiveReconnectTimer = null;
      void this.performScheduledReconnect('interval_30m');
    }, safeDelay);
  }

  private async performScheduledReconnect(reason = 'interval_30m'): Promise<void> {
    if (this.manualStop || this.stopReasonPermanent || !store.hasBaileysCreds()) {
      return;
    }
    const activeQueue = store
      .getQueueItems()
      .filter((item) => item.status !== 'SUCCESS' && item.status !== 'FAILED');
    if (activeQueue.length > 0) {
      store.addLog(
        'INFO',
        'WHATSAPP_AUTO_RECONNECT',
        `Deferring 30-min auto-reconnect by 60s (${activeQueue.length} active upload tasks running).`,
      );
      this.schedulePreventiveReconnect(60_000);
      return;
    }
    try {
      await this.reconnectNow(reason);
    } catch (err) {
      store.addLog(
        'WARN',
        'WHATSAPP_AUTO_RECONNECT',
        `Scheduled auto-reconnect failed: ${err instanceof Error ? err.message : 'unknown'}`,
      );
      store.updateSessionInfo({ status: 'RECONNECTING' });
    }
  }

  public async reconnectNow(reason = 'manual'): Promise<WhatsappSessionInfo> {
    if (!store.hasBaileysCreds()) {
      throw new Error('Belum ada kredensial WhatsApp tersimpan untuk melakukan reconnect.');
    }
    store.addLog(
      'INFO',
      'WHATSAPP_AUTO_RECONNECT',
      `Executing socket reconnect (reason=${reason})...`,
    );
    this.manualStop = false;
    this.stopReasonPermanent = false;
    this.isConnecting = false;
    this.clearPreventiveReconnectTimer();
    this.closeActiveSocket();
    store.updateSessionInfo({
      lastAutoReconnectAt: new Date().toISOString(),
      nextReconnectAt: null,
    });
    return this.connect(undefined, false);
  }

  private ensureWatchdogRunning(): void {
    if (this.watchdogTimer) return;
    this.watchdogTimer = setInterval(() => {
      if (
        this.isConnecting &&
        this.lastConnectStartedAt > 0 &&
        Date.now() - this.lastConnectStartedAt > 70_000
      ) {
        store.addLog(
          'WARN',
          'WHATSAPP_WATCHDOG',
          'Detected stuck connecting state (>70s); resetting socket to recover 24/7 session.',
        );
        this.closeActiveSocket();
        this.isConnecting = false;
      }

      if (this.manualStop || this.stopReasonPermanent || this.isConnecting || this.reconnectTimer) {
        return;
      }
      if (!store.hasBaileysCreds()) return;

      const session = store.getSessionInfo();
      if (session.status === 'DISCONNECTED' || session.status === 'RECONNECTING') {
        store.addLog(
          'WARN',
          'WHATSAPP_WATCHDOG',
          'Detected disconnected session with saved credentials; triggering auto-reconnect...',
        );
        void this.connect(undefined, false).catch(() => {
          // reconnect handled internally
        });
        return;
      }

      if (session.status === 'CONNECTED' && !this.sock) {
        store.addLog(
          'WARN',
          'WHATSAPP_WATCHDOG',
          'Detected missing socket while CONNECTED; recovering session automatically...',
        );
        void this.connect(undefined, false).catch(() => {
          // reconnect handled internally
        });
        return;
      }

      if (
        session.status === 'CONNECTED' &&
        this.lastConnectedAt > 0 &&
        Date.now() - this.lastConnectedAt >= PREVENTIVE_RECONNECT_INTERVAL_MS + 60_000 &&
        !this.preventiveReconnectTimer
      ) {
        void this.performScheduledReconnect('watchdog_30m');
      }
    }, 15_000);
  }

  private startSocketHeartbeat(targetSock: WASocket): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.lastSocketActivityAt = Date.now();
    this.lastPresenceSentAt = Date.now();
    this.consecutiveHeartbeatFailures = 0;

    this.heartbeatTimer = setInterval(() => {
      if (this.sock !== targetSock || this.manualStop) {
        if (this.heartbeatTimer) {
          clearInterval(this.heartbeatTimer);
          this.heartbeatTimer = null;
        }
        return;
      }

      const wsState = (targetSock as unknown as { ws?: { isOpen?: boolean; readyState?: number } }).ws;
      const wsClosed =
        wsState !== undefined &&
        (wsState.isOpen === false || wsState.readyState === 2 || wsState.readyState === 3);

      if (wsClosed) {
        store.addLog('WARN', 'WHATSAPP_HEARTBEAT', 'WebSocket reported closed without close event; forcing reconnect...');
        this.closeActiveSocket();
        if (!this.manualStop && !this.stopReasonPermanent && store.hasBaileysCreds()) {
          void this.connect(undefined, false).catch(() => {});
        }
        return;
      }

      const now = Date.now();
      const needsProbe =
        store.getSessionInfo().status === 'CONNECTED' &&
        (now - this.lastPresenceSentAt >= 60_000 || now - this.lastSocketActivityAt >= 90_000);

      if (needsProbe) {
        this.lastPresenceSentAt = now;
        void Promise.race([
          targetSock.sendPresenceUpdate('available'),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Presence probe timeout')), 10_000)),
        ])
          .then(() => {
            if (this.sock === targetSock) {
              this.consecutiveHeartbeatFailures = 0;
              this.lastSocketActivityAt = Date.now();
            }
          })
          .catch(() => {
            if (this.sock !== targetSock || this.manualStop) return;
            this.consecutiveHeartbeatFailures += 1;
            if (this.consecutiveHeartbeatFailures >= 2 && store.hasBaileysCreds()) {
              store.addLog(
                'WARN',
                'WHATSAPP_HEARTBEAT',
                'Detected frozen/stale WhatsApp socket (2 failed liveness probes); reconnecting 24/7 session...',
              );
              this.closeActiveSocket();
              void this.connect(undefined, false).catch(() => {});
            }
          });
      }
    }, 30_000);
  }

  private loadRecentMediaCache(): void {
    try {
      if (!fs.existsSync(RECENT_MEDIA_CACHE_FILE)) return;
      const raw = fs.readFileSync(RECENT_MEDIA_CACHE_FILE, 'utf8');
      const parsed = JSON.parse(raw, BufferJSON.reviver) as Array<[string, proto.IMessage]>;
      if (Array.isArray(parsed)) {
        for (const entry of parsed.slice(-250)) {
          if (Array.isArray(entry) && typeof entry[0] === 'string' && entry[1]) {
            this.recentMessages.set(entry[0], entry[1]);
          }
        }
      }
    } catch {
      // ignore corrupted cache file
    }
  }

  public flushRecentMediaCache(): void {
    this.schedulePersistRecentMediaCache(true);
  }

  private buildRecentMediaCachePayload(): string {
    const entries: Array<[string, proto.IMessage]> = [];
    for (const [id, msg] of this.recentMessages.entries()) {
      if (hasViewOnceWrapper(msg) || Boolean(findMediaInMessage(msg))) {
        entries.push([id, msg]);
      }
    }
    const trimmed = entries.slice(-200);
    return JSON.stringify(trimmed, BufferJSON.replacer);
  }

  private schedulePersistRecentMediaCache(immediate = false): void {
    if (immediate) {
      if (this.recentCacheWriteTimer) {
        clearTimeout(this.recentCacheWriteTimer);
        this.recentCacheWriteTimer = null;
      }
      try {
        fs.mkdirSync(path.dirname(RECENT_MEDIA_CACHE_FILE), { recursive: true });
        const payload = this.buildRecentMediaCachePayload();
        const tmpFile = `${RECENT_MEDIA_CACHE_FILE}.tmp`;
        fs.writeFileSync(tmpFile, payload, { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmpFile, RECENT_MEDIA_CACHE_FILE);
      } catch {
        // ignore write failure
      }
      return;
    }

    if (this.recentCacheWriteTimer) return;
    this.recentCacheWriteTimer = setTimeout(() => {
      this.recentCacheWriteTimer = null;
      this.recentCacheWriteQueue = this.recentCacheWriteQueue
        .then(async () => {
          await fsp.mkdir(path.dirname(RECENT_MEDIA_CACHE_FILE), { recursive: true });
          const payload = this.buildRecentMediaCachePayload();
          const tmpFile = `${RECENT_MEDIA_CACHE_FILE}.tmp`;
          await fsp.writeFile(tmpFile, payload, { encoding: 'utf8', mode: 0o600 });
          await fsp.rename(tmpFile, RECENT_MEDIA_CACHE_FILE);
        })
        .catch(() => {
          // ignore async write error
        });
    }, 600);
  }

  private prewarmOptimizedBotPhoto(): void {
    if (this.botPhotoOptimizedPromise) return;
    this.botPhotoOptimizedPromise = (async () => {
      try {
        if (!fs.existsSync(BOT_PHOTO_PATH)) {
          this.botPhotoBuffer = null;
          return;
        }
        const optimized = await sharp(BOT_PHOTO_PATH, { failOn: 'none' })
          .resize({ width: 720, height: 720, fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 82, mozjpeg: true })
          .toBuffer();
        if (optimized.length > 0) {
          this.botPhotoBuffer = optimized;
        }
      } catch {
        // retain raw fallback buffer if sharp optimization fails
      }
    })();
  }

  private getBotPhotoBuffer(): Buffer | null {
    if (this.botPhotoBuffer !== undefined) {
      return this.botPhotoBuffer;
    }
    try {
      if (fs.existsSync(BOT_PHOTO_PATH)) {
        this.botPhotoBuffer = fs.readFileSync(BOT_PHOTO_PATH);
        this.prewarmOptimizedBotPhoto();
        return this.botPhotoBuffer;
      }
    } catch {
      // ignore photo read error
    }
    this.botPhotoBuffer = null;
    return null;
  }

  private async getOrUploadDefaultHeaderImage(
    targetSock: WASocket,
  ): Promise<proto.Message.IImageMessage | undefined> {
    if (this.botPhotoOptimizedPromise) {
      await Promise.race([
        this.botPhotoOptimizedPromise,
        new Promise<void>((r) => setTimeout(r, 400)),
      ]);
    }
    const photoBuf = this.getBotPhotoBuffer();
    if (!photoBuf || photoBuf.length === 0) return undefined;

    const now = Date.now();
    if (
      this.cachedDefaultHeaderImage &&
      this.cachedDefaultHeaderImage.sock === targetSock &&
      now - this.cachedDefaultHeaderImage.cachedAt < 20 * 60_000
    ) {
      return this.cachedDefaultHeaderImage.imageMessage;
    }

    if (this.defaultHeaderUploadPromise) {
      return this.defaultHeaderUploadPromise;
    }

    this.defaultHeaderUploadPromise = (async () => {
      try {
        const uploaded = await prepareWAMessageMedia(
          { image: photoBuf },
          { upload: targetSock.waUploadToServer },
        );
        const imgMsg = uploaded.imageMessage || undefined;
        if (imgMsg && this.sock === targetSock) {
          this.cachedDefaultHeaderImage = {
            sock: targetSock,
            imageMessage: imgMsg,
            cachedAt: Date.now(),
          };
        }
        return imgMsg;
      } catch {
        return undefined;
      } finally {
        this.defaultHeaderUploadPromise = null;
      }
    })();

    return this.defaultHeaderUploadPromise;
  }

  private rememberBotMessageId(id?: string | null): void {
    if (!id) return;
    this.botSentMessageIds.add(id);
    if (this.botSentMessageIds.size > 500) {
      const first = this.botSentMessageIds.values().next().value;
      if (first) this.botSentMessageIds.delete(first);
    }
  }

  private rememberIncomingMessage(id?: string | null, msg?: proto.IMessage | null): void {
    if (!id || !msg) return;
    const existing = this.recentMessages.get(id);
    if (existing) {
      const existingMedia = findMediaInMessage(existing);
      const nextMedia = findMediaInMessage(msg);
      if (existingMedia?.hasCredentials && !nextMedia?.hasCredentials) {
        return;
      }
    }
    this.recentMessages.set(id, msg);
    if (this.recentMessages.size > 500) {
      const first = this.recentMessages.keys().next().value;
      if (first) this.recentMessages.delete(first);
    }
    if (hasViewOnceWrapper(msg) || Boolean(findMediaInMessage(msg))) {
      this.schedulePersistRecentMediaCache(false);
    }
  }

  private closeActiveSocket(): void {
    voipCaller.detachSocket();
    this.cachedDefaultHeaderImage = null;
    this.defaultHeaderUploadPromise = null;
    this.consecutiveHeartbeatFailures = 0;
    this.clearPreventiveReconnectTimer();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.sock) {
      try {
        this.sock.ev.removeAllListeners('connection.update');
        this.sock.ev.removeAllListeners('creds.update');
        this.sock.ev.removeAllListeners('messages.upsert');
        this.sock.ev.removeAllListeners('messaging-history.set');
        this.sock.end(undefined);
      } catch {
        // ignore close error
      }
      this.sock = null;
    }
  }

  private async resolveLatestWaVersion(): Promise<[number, number, number]> {
    const now = Date.now();
    if (this.cachedWaVersion && now - this.cachedWaVersion.fetchedAt < 6 * 60 * 60_000) {
      return this.cachedWaVersion.version;
    }

    const fallback: [number, number, number] = [2, 3000, 1058525482];
    const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
      Promise.race([
        p,
        new Promise<T>((_, reject) => setTimeout(() => reject(new Error('WA version fetch timeout')), ms)),
      ]);

    try {
      const waWeb = await withTimeout(fetchLatestWaWebVersion(), 4000);
      if (Array.isArray(waWeb?.version) && waWeb.version.length === 3) {
        const ver = waWeb.version as [number, number, number];
        this.cachedWaVersion = { version: ver, fetchedAt: now };
        return ver;
      }
    } catch {
      // fallback to Baileys version endpoint
    }

    try {
      const baileysVer = await withTimeout(fetchLatestBaileysVersion(), 4000);
      if (Array.isArray(baileysVer?.version) && baileysVer.version.length === 3) {
        const ver = baileysVer.version as [number, number, number];
        this.cachedWaVersion = { version: ver, fetchedAt: now };
        return ver;
      }
    } catch {
      // use static fallback
    }

    return this.cachedWaVersion?.version || fallback;
  }

  private async requestPairingCodeSafe(
    sock: WASocket,
    cleanPhone: string,
    waitReadyPromise: Promise<void>,
    timeoutMs = 25_000,
  ): Promise<string> {
    await waitReadyPromise;
    if (this.sock !== sock) {
      throw new Error('WhatsApp socket was replaced before pairing code could be requested');
    }

    let onClose: ((update: { connection?: string; lastDisconnect?: { error?: unknown } }) => void) | null = null;
    let timer: NodeJS.Timeout | null = null;

    try {
      const CUSTOM_PAIRING_CODE = 'BAMZAIDA';
      return await Promise.race([
        sock.requestPairingCode(cleanPhone, CUSTOM_PAIRING_CODE),
        new Promise<string>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('Waktu permintaan pairing code ke WhatsApp habis (timeout). Silakan coba lagi.'));
          }, timeoutMs);

          onClose = (update) => {
            if (update.connection === 'close') {
              const errMsg =
                update.lastDisconnect?.error instanceof Error
                  ? update.lastDisconnect.error.message
                  : 'Koneksi WhatsApp terputus saat meminta pairing code';
              reject(new Error(errMsg));
            }
          };
          sock.ev.on('connection.update', onClose);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (onClose) sock.ev.off('connection.update', onClose);
    }
  }

  public async connect(phoneNumber?: string, forceFreshPairing = false): Promise<WhatsappSessionInfo> {
    if (this.isConnecting) {
      if (forceFreshPairing) {
        throw new Error('Koneksi WhatsApp sedang diproses, tunggu beberapa detik lalu coba lagi.');
      }
      return store.getSessionInfo();
    }

    this.isConnecting = true;
    this.lastConnectStartedAt = Date.now();
    this.manualStop = false;
    this.stopReasonPermanent = false;
    this.ensureWatchdogRunning();

    try {
      const cleanPhone = normalizeWaPhone(
        phoneNumber || store.getSessionInfo().phoneNumber || '',
      );
      const hadRegisteredCreds = store.hasBaileysCreds();
      this.closeActiveSocket();

      if (forceFreshPairing || !hadRegisteredCreds) {
        store.clearBaileysAuth();
      }

      const { state, saveCreds } = useEncryptedStoreAuthState();
      const needsPairing = !state.creds.registered;

      if (needsPairing && (!cleanPhone || cleanPhone.length < 8 || cleanPhone.length > 15)) {
        throw new Error(
          'Nomor WhatsApp tidak valid. Masukkan kode negara + nomor (contoh: 6281234567890 atau 081234567890).',
        );
      }

      store.updateSessionInfo({
        status: 'CONNECTING',
        phoneNumber: cleanPhone || store.getSessionInfo().phoneNumber,
        pairingCode: null,
        pairingExpiresAt: null,
        lastDisconnectReason: null,
      });

      const version = await this.resolveLatestWaVersion();

      const sock = makeWASocket({
        version,
        logger: this.logger,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, this.logger),
        },
        printQRInTerminal: false, // STRICTLY NO QR CODE
        browser: Browsers.ubuntu('Chrome'),
        syncFullHistory: false,
        markOnlineOnConnect: true,
        emitOwnEvents: true,
        keepAliveIntervalMs: 25_000,
        defaultQueryTimeoutMs: 45_000,
        retryRequestDelayMs: 2_000,
        connectTimeoutMs: 30_000,
        qrTimeout: 60_000,
        getMessage: async (key) => {
          if (key.id && this.recentMessages.has(key.id)) {
            return this.recentMessages.get(key.id);
          }
          return undefined;
        },
      });

      this.sock = sock;

      // Register pairing readiness waiter synchronously right after makeWASocket so we never miss `qr`
      let pairingReadyPromise: Promise<void> | null = null;
      if (needsPairing) {
        pairingReadyPromise = new Promise<void>((resolve, reject) => {
          let settled = false;
          const finish = (fn: () => void) => {
            if (settled) return;
            settled = true;
            clearTimeout(readyTimer);
            sock.ev.off('connection.update', onReadyUpdate);
            fn();
          };
          const readyTimer = setTimeout(() => {
            finish(() => reject(new Error('Koneksi handshake ke server WhatsApp timeout. Silakan coba lagi.')));
          }, 22_000);
          const onReadyUpdate = (u: {
            qr?: string;
            connection?: string;
            lastDisconnect?: { error?: unknown };
          }) => {
            if (u.qr || u.connection === 'open') {
              finish(resolve);
            } else if (u.connection === 'close') {
              const errMsg =
                u.lastDisconnect?.error instanceof Error
                  ? u.lastDisconnect.error.message
                  : 'Koneksi ditolak oleh server WhatsApp sebelum pairing siap';
              finish(() => reject(new Error(errMsg)));
            }
          };
          sock.ev.on('connection.update', onReadyUpdate);
        });
      }

      sock.ev.on('creds.update', () => {
        if (this.sock !== sock) return;
        this.lastSocketActivityAt = Date.now();
        saveCreds();
      });

      sock.ev.on('connection.update', async (update) => {
        if (this.sock !== sock) return;
        this.lastSocketActivityAt = Date.now();
        const { connection, lastDisconnect, isNewLogin } = update;

        if (isNewLogin) {
          store.addLog('INFO', 'WHATSAPP_PAIRING', 'Kode pairing diterima di HP! Menyelesaikan otentikasi Multi-Device...');
          store.updateSessionInfo({
            status: 'CONNECTING',
            pairingCode: null,
            pairingExpiresAt: null,
          });
        }

        if (connection === 'open') {
          const jid = sock.user?.id || null;
          const name = sock.user?.name || null;
          this.lastConnectedAt = Date.now();
          this.consecutiveHeartbeatFailures = 0;
          voipCaller.attachSocket(sock);
          this.startSocketHeartbeat(sock);
          this.schedulePreventiveReconnect(PREVENTIVE_RECONNECT_INTERVAL_MS);
          // Pre-warm cached header image in background so first button/menu response is instant
          void this.getOrUploadDefaultHeaderImage(sock).catch(() => {});

          const existingUptimeStartedAt = store.getSessionInfo().uptimeStartedAt;
          store.updateSessionInfo({
            status: 'CONNECTED',
            pairingCode: null,
            pairingExpiresAt: null,
            connectedJid: jid,
            connectedName: name,
            reconnectAttempts: 0,
            uptimeStartedAt: existingUptimeStartedAt || new Date().toISOString(),
            lastDisconnectReason: null,
          });
          store.addLog(
            'INFO',
            'WHATSAPP_BOT',
            `Connected to WhatsApp (${jid || 'linked device'}) · 30m auto-reconnect active (uptime preserved)`,
          );
        }

        if (connection === 'close') {
          if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
          }

          const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } })?.output
            ?.statusCode;
          const reasonMsg =
            lastDisconnect?.error instanceof Error
              ? lastDisconnect.error.message
              : `code ${statusCode || 'unknown'}`;

          if (this.manualStop) {
            this.clearPreventiveReconnectTimer();
            store.updateSessionInfo({
              status: 'DISCONNECTED',
              pairingCode: null,
              pairingExpiresAt: null,
              connectedJid: null,
              uptimeStartedAt: null,
              nextReconnectAt: null,
              lastDisconnectReason: 'Disconnected by operator',
            });
            return;
          }

          if (statusCode === DisconnectReason.loggedOut) {
            this.stopReasonPermanent = true;
            this.clearPreventiveReconnectTimer();
            store.clearBaileysAuth();
            store.updateSessionInfo({
              status: 'LOGGED_OUT',
              connectedJid: null,
              pairingCode: null,
              pairingExpiresAt: null,
              uptimeStartedAt: null,
              nextReconnectAt: null,
              lastDisconnectReason: 'Logged out from WhatsApp Linked Devices',
            });
            store.addLog('WARN', 'WHATSAPP_BOT', 'Session logged out by WhatsApp. Re-pair required.');
            return;
          }

          if (statusCode === DisconnectReason.connectionReplaced) {
            this.stopReasonPermanent = true;
            this.clearPreventiveReconnectTimer();
            store.updateSessionInfo({
              status: 'DISCONNECTED',
              connectedJid: null,
              pairingCode: null,
              pairingExpiresAt: null,
              uptimeStartedAt: null,
              nextReconnectAt: null,
              lastDisconnectReason: 'Koneksi digantikan oleh sesi WhatsApp lain (connectionReplaced)',
            });
            store.addLog('WARN', 'WHATSAPP_BOT', 'Connection replaced by another session; paused auto-reconnect to avoid conflict.');
            return;
          }

          const isRestartRequired = statusCode === DisconnectReason.restartRequired || statusCode === 515;
          const isRegisteredNow = store.hasBaileysCreds();

          // If pairing has NOT completed (`registered === false`) and socket closed, do NOT loop reconnect with dead creds
          if (!isRegisteredNow) {
            this.stopReasonPermanent = true;
            this.clearPreventiveReconnectTimer();
            store.clearBaileysAuth();
            store.updateSessionInfo({
              status: 'DISCONNECTED',
              pairingCode: null,
              pairingExpiresAt: null,
              connectedJid: null,
              uptimeStartedAt: null,
              nextReconnectAt: null,
              lastDisconnectReason: `Sesi pairing ditutup (${reasonMsg}). Klik Generate New Pairing Code untuk meminta kode baru.`,
            });
            store.addLog('WARN', 'WHATSAPP_PAIRING', `Pairing socket closed before completion (${reasonMsg}, code=${statusCode ?? 'n/a'}).`);
            return;
          }

          const prevAttempts = store.getSessionInfo().reconnectAttempts;
          const attempts = isRestartRequired ? prevAttempts : prevAttempts + 1;
          const delayMs = isRestartRequired
            ? 600
            : Math.min(60_000, 2000 * Math.pow(2, Math.min(Math.max(0, attempts - 1), 5))) +
              Math.floor(Math.random() * 800);

          store.updateSessionInfo({
            status: 'RECONNECTING',
            reconnectAttempts: attempts,
            lastDisconnectReason: reasonMsg,
          });
          store.addLog(
            'WARN',
            'WHATSAPP_BOT',
            `Connection closed (${reasonMsg}, code=${statusCode ?? 'n/a'}). Auto-reconnecting in ${(delayMs / 1000).toFixed(1)}s (attempt #${attempts})...`,
          );

          if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
          }
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            void this.connect(cleanPhone, false).catch(() => {
              // handled in catch + watchdog
            });
          }, delayMs);
        }
      });

      sock.ev.on('messaging-history.set', ({ messages }) => {
        this.lastSocketActivityAt = Date.now();
        for (const msg of messages) {
          this.rememberIncomingMessage(msg.key?.id, msg.message);
          cacheRvoMessage(msg);
        }
      });

      sock.ev.on('messages.upsert', ({ messages, type }) => {
        this.lastSocketActivityAt = Date.now();
        for (const msg of messages) {
          this.rememberIncomingMessage(msg.key.id, msg.message);
          cacheRvoMessage(msg);
          void (async () => {
            if (!msg.message) return;
            if (msg.key.id && this.botSentMessageIds.has(msg.key.id)) return;

            // Skip old history-sync backlog except very recent messages
            if (type !== 'notify') {
              const tsSec = Number(msg.messageTimestamp || 0);
              const ageSec = Math.floor(Date.now() / 1000) - tsSec;
              if (!tsSec || ageSec > 60) return;
            }

            const remoteJid = msg.key.remoteJid || '';
            if (!remoteJid || remoteJid === 'status@broadcast') return;

          const keyExt = msg.key as {
            remoteJidAlt?: string;
            participantAlt?: string;
            participant?: string;
          };
          const isGroup = remoteJid.endsWith('@g.us');
          const senderSourceJid = isGroup
            ? keyExt.participantAlt || keyExt.participant || remoteJid
            : keyExt.remoteJidAlt || remoteJid;

          let waPhone = normalizeWaPhone(senderSourceJid.replace(/[:@].*$/, '')) || 'unknown';
          if (msg.key.fromMe && senderSourceJid.endsWith('@lid') && sock.user?.id) {
            const selfPhone = normalizeWaPhone(sock.user.id.replace(/[:@].*$/, ''));
            if (selfPhone) waPhone = selfPhone;
          }

          const rawText = extractTextFromBaileysMessage(msg.message).trim();
          const unwrappedForCheck = unwrapBaileysMessage(msg.message);
          const hasPendingAudioMedia =
            !rawText &&
            hasPendingAudioStickerSession(remoteJid, waPhone) &&
            (hasDownloadableAudio(unwrappedForCheck) ||
              hasDownloadableImage(unwrappedForCheck) ||
              hasDownloadableVideo(unwrappedForCheck));
          const text = hasPendingAudioMedia ? '.sa' : rawText;

          const toWaKeyLikeEarly = (key?: proto.IMessageKey | null): WaMessageKeyLike | null => {
            if (!key?.id) return null;
            return {
              remoteJid: key.remoteJid ?? remoteJid,
              fromMe: key.fromMe ?? true,
              id: key.id,
              participant: key.participant ?? undefined,
            };
          };

          const unwrappedMsgEarly = unwrapBaileysMessage(msg.message);
          const ctxInfoEarly = findContextInfo(unwrappedMsgEarly);
          const mentionedJidsEarly = Array.isArray(ctxInfoEarly?.mentionedJid) ? ctxInfoEarly.mentionedJid : [];
          const quotedParticipantEarly = ctxInfoEarly?.participant || undefined;

          if (!msg.key.fromMe && hasActiveAfkUsers()) {
            void checkAndHandleAfkPassive({
              waJid: remoteJid,
              waPhone,
              senderName: msg.pushName || undefined,
              isGroup,
              text: rawText,
              mentionedJids: mentionedJidsEarly,
              quotedParticipant: quotedParticipantEarly,
              sendPlainText: async (jid, bodyText, opts) => {
                const activeQuoted = opts?.skipQuote ? undefined : (opts?.quotedOverride || (jid === remoteJid ? msg : undefined)) as WAMessage | undefined;
                const sent = await sock.sendMessage(
                  jid,
                  { text: bodyText },
                  activeQuoted?.key?.id && activeQuoted?.message ? { quoted: activeQuoted } : undefined,
                );
                this.rememberBotMessageId(sent?.key?.id);
                return toWaKeyLikeEarly(sent?.key);
              },
            }).catch(() => {
              // ignore AFK notification error
            });
          }

          if (!text) return;

          // Only react to valid dot commands, active batch replies, active .sa media, active game replies, or active .play live web replies
          if (
            !isBotCommandOrBatchReply(waPhone, text) &&
            !canConsumePlainGameReply(remoteJid, waPhone, rawText) &&
            !canConsumePlainLiveWebReply(remoteJid, waPhone, rawText)
          ) {
            return;
          }

          store.addLog(
            'INFO',
            'WHATSAPP_MSG',
            `Received "${text.split(/\s+/)[0]}" from +${waPhone} (${remoteJid}, fromMe=${Boolean(msg.key.fromMe)})`,
          );

          const resolveQuotedArg = (
            jid: string,
            opts?: BotSendOptions,
          ): WAMessage | undefined => {
            if (opts?.skipQuote) return undefined;
            const candidate = (opts?.quotedOverride || (jid === remoteJid ? msg : undefined)) as
              | proto.IWebMessageInfo
              | undefined;
            if (!candidate || !candidate.key?.id || !candidate.message) return undefined;
            return candidate as WAMessage;
          };

          const toWaKeyLike = (key?: proto.IMessageKey | null): WaMessageKeyLike | null => {
            if (!key?.id) return null;
            return {
              remoteJid: key.remoteJid ?? remoteJid,
              fromMe: key.fromMe ?? true,
              id: key.id,
              participant: key.participant ?? undefined,
            };
          };

          const sendWithPhoto = async (
            jid: string,
            body: string,
            customImageBuffer?: Buffer,
            mentions?: string[],
            opts?: BotSendOptions,
          ): Promise<WaMessageKeyLike | null> => {
            const mentionExtra = mentions && mentions.length > 0 ? { mentions } : {};
            const activeQuoted = resolveQuotedArg(jid, opts);
            const miscOpts = activeQuoted ? { quoted: activeQuoted } : undefined;

            // Fast path for default bot header thumbnail: reuse already-uploaded IImageMessage
            if (!customImageBuffer || customImageBuffer.length === 0) {
              const cachedImg = await this.getOrUploadDefaultHeaderImage(sock);
              if (cachedImg) {
                try {
                  const fastMsg = generateWAMessageFromContent(
                    jid,
                    {
                      imageMessage: {
                        ...cachedImg,
                        caption: body,
                        ...(mentions && mentions.length > 0
                          ? { contextInfo: { mentionedJid: mentions } }
                          : {}),
                      },
                    },
                    {
                      userJid: sock.user?.id || jid,
                      ...(activeQuoted ? { quoted: activeQuoted } : {}),
                    },
                  );
                  await sock.relayMessage(jid, fastMsg.message!, { messageId: fastMsg.key.id! });
                  this.rememberBotMessageId(fastMsg.key.id);
                  return toWaKeyLike(fastMsg.key);
                } catch {
                  if (this.cachedDefaultHeaderImage?.sock === sock) {
                    this.cachedDefaultHeaderImage = null;
                  }
                }
              }
            }

            const photoBuf =
              customImageBuffer && customImageBuffer.length > 0
                ? customImageBuffer
                : this.getBotPhotoBuffer();
            if (photoBuf) {
              try {
                const sent = await sock.sendMessage(
                  jid,
                  {
                    image: photoBuf,
                    caption: body,
                    ...mentionExtra,
                  },
                  miscOpts,
                );
                this.rememberBotMessageId(sent?.key?.id);
                return toWaKeyLike(sent?.key);
              } catch (imgErr) {
                store.addLog(
                  'WARN',
                  'WHATSAPP_MEDIA',
                  `Photo send fallback to text: ${imgErr instanceof Error ? imgErr.message : 'unknown'}`,
                );
              }
            }
            const sent = await sock.sendMessage(jid, { text: body, ...mentionExtra }, miscOpts);
            this.rememberBotMessageId(sent?.key?.id);
            return toWaKeyLike(sent?.key);
          };

          const sendButtonsMessage = async (
            jid: string,
            options: SendButtonsOptions,
            opts?: BotSendOptions,
          ): Promise<WaMessageKeyLike | null> => {
            const nativeButtons: Array<{ name: string; buttonParamsJson: string }> = [];
            if (options.listButton && options.listButton.sections.length > 0) {
              nativeButtons.push({
                name: 'single_select',
                buttonParamsJson: JSON.stringify({
                  title: options.listButton.title,
                  sections: options.listButton.sections.map((sec) => ({
                    title: sec.title,
                    rows: sec.rows.map((row) => ({
                      header: row.header || '',
                      title: row.title,
                      description: row.description || '',
                      id: row.id,
                    })),
                  })),
                }),
              });
            }
            if (options.buttons && options.buttons.length > 0) {
              for (const btn of options.buttons) {
                nativeButtons.push({
                  name: 'quick_reply',
                  buttonParamsJson: JSON.stringify({
                    display_text: btn.text,
                    id: btn.id,
                  }),
                });
              }
            }
            if (options.urlButtons && options.urlButtons.length > 0) {
              for (const ub of options.urlButtons) {
                try {
                  const parsed = new URL(ub.url);
                  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                    const safeHref = parsed.toString();
                    nativeButtons.push({
                      name: 'cta_url',
                      buttonParamsJson: JSON.stringify({
                        display_text: ub.text,
                        url: safeHref,
                        merchant_url: safeHref,
                      }),
                    });
                  }
                } catch {
                  // skip invalid URL button
                }
              }
            }

            if (nativeButtons.length === 0) {
              return sendWithPhoto(jid, options.body, options.imageBuffer, options.mentions, opts);
            }

            try {
              let headerImage: proto.Message.IImageMessage | undefined;
              const usingCustomImage = Boolean(options.imageBuffer && options.imageBuffer.length > 0);
              if (usingCustomImage && options.imageBuffer) {
                try {
                  const uploaded = await prepareWAMessageMedia(
                    { image: options.imageBuffer },
                    { upload: sock.waUploadToServer },
                  );
                  headerImage = uploaded.imageMessage || undefined;
                } catch {
                  // send without header image if upload fails
                }
              } else {
                headerImage = await this.getOrUploadDefaultHeaderImage(sock);
              }

              const buildAndRelay = async (
                hdrImg?: proto.Message.IImageMessage,
                buttonsList: Array<{ name: string; buttonParamsJson: string }> = nativeButtons,
              ) => {
                const interactiveContent = proto.Message.InteractiveMessage.create({
                  header: proto.Message.InteractiveMessage.Header.create({
                    title: options.title || '',
                    subtitle: options.subtitle || '',
                    hasMediaAttachment: Boolean(hdrImg),
                    ...(hdrImg ? { imageMessage: hdrImg } : {}),
                  }),
                  body: proto.Message.InteractiveMessage.Body.create({
                    text: options.body,
                  }),
                  footer: proto.Message.InteractiveMessage.Footer.create({
                    text: options.footer || 'BAXDEV BOT',
                  }),
                  nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
                    buttons: buttonsList,
                    messageParamsJson: '',
                    messageVersion: 1,
                  }),
                  ...(options.mentions && options.mentions.length > 0
                    ? {
                        contextInfo: proto.ContextInfo.create({
                          mentionedJid: options.mentions,
                        }),
                      }
                    : {}),
                });

                const activeQuoted = resolveQuotedArg(jid, opts);
                const waMsg = generateWAMessageFromContent(
                  jid,
                  {
                    viewOnceMessage: {
                      message: {
                        messageContextInfo: {
                          deviceListMetadata: {},
                          deviceListMetadataVersion: 2,
                        },
                        interactiveMessage: interactiveContent,
                      },
                    },
                  },
                  {
                    userJid: sock.user?.id || jid,
                    ...(activeQuoted ? { quoted: activeQuoted } : {}),
                  },
                );

                await sock.relayMessage(jid, waMsg.message!, {
                  messageId: waMsg.key.id!,
                  additionalNodes: [
                    {
                      tag: 'biz',
                      attrs: {},
                      content: [
                        {
                          tag: 'interactive',
                          attrs: { type: 'native_flow', v: '1' },
                          content: [
                            {
                              tag: 'native_flow',
                              attrs: { v: '9', name: 'mixed' },
                            },
                          ],
                        },
                      ],
                    },
                  ],
                });
                this.rememberBotMessageId(waMsg.key.id);
                return toWaKeyLike(waMsg.key);
              };

              try {
                return await buildAndRelay(headerImage);
              } catch (relayErr) {
                const buttonsWithoutUrl = nativeButtons.filter((b) => b.name !== 'cta_url');
                if (buttonsWithoutUrl.length > 0 && buttonsWithoutUrl.length < nativeButtons.length) {
                  try {
                    return await buildAndRelay(headerImage, buttonsWithoutUrl);
                  } catch {
                    // fall through to header refresh retry
                  }
                }
                if (!usingCustomImage && headerImage) {
                  this.cachedDefaultHeaderImage = null;
                  const freshHeader = await this.getOrUploadDefaultHeaderImage(sock);
                  return await buildAndRelay(freshHeader, buttonsWithoutUrl.length > 0 ? buttonsWithoutUrl : nativeButtons);
                }
                throw relayErr;
              }
            } catch (btnErr) {
              store.addLog(
                'WARN',
                'WHATSAPP_BUTTONS',
                `Interactive button fallback to photo+text: ${btnErr instanceof Error ? btnErr.message : 'unknown'}`,
              );
              return sendWithPhoto(jid, options.body, options.imageBuffer, options.mentions, opts);
            }
          };

          const reactToMessage = async (emoji: '🕐' | '✅' | '❌'): Promise<void> => {
            const activeSock = this.sock || sock;
            try {
              const sent = await activeSock.sendMessage(remoteJid, {
                react: {
                  text: emoji,
                  key: msg.key,
                },
              });
              this.rememberBotMessageId(sent?.key?.id);
            } catch (reactErr) {
              store.addLog(
                'WARN',
                'WHATSAPP_REACT',
                `Reaction "${emoji}" failed for +${waPhone}: ${reactErr instanceof Error ? reactErr.message : 'unknown'}`,
              );
            }
          };

          // Dispatch reaction concurrently so command execution begins with 0ms delay
          const pendingClockReact = reactToMessage('🕐').catch(() => {});

          try {
            const unwrappedMsg = unwrapBaileysMessage(msg.message);
            const ctxInfo = findContextInfo(unwrappedMsg);
            const mentionedJids = Array.isArray(ctxInfo?.mentionedJid) ? ctxInfo.mentionedJid : [];
            const quotedParticipant = ctxInfo?.participant || undefined;
            const quotedText = ctxInfo?.quotedMessage
              ? extractTextFromBaileysMessage(ctxInfo.quotedMessage).trim()
              : undefined;
            const rawTs = Number(msg.messageTimestamp || 0);
            const messageTimestampMs = rawTs > 0 ? (rawTs > 1e12 ? rawTs : rawTs * 1000) : Date.now();

            const outcome = await handleIncomingWhatsappCommand({
              waJid: remoteJid,
              waPhone,
              senderName: msg.pushName || undefined,
              senderJid: senderSourceJid,
              botJid: sock.user?.id || undefined,
              botLid: (sock.user as { lid?: string } | undefined)?.lid || undefined,
              isGroup,
              mentionedJids,
              quotedParticipant,
              quotedText,
              quotedSenderName: quotedParticipant
                ? `+${quotedParticipant.replace(/[:@].*$/, '').replace(/\D/g, '')}`
                : undefined,
              messageTimestampMs,
              text,
              rawMessage: msg,
              deleteMessage: async (key?: WaMessageKeyLike | null) => {
                const targetKey = key || msg.key;
                if (!targetKey?.id) return false;
                const targetJid = targetKey.remoteJid || remoteJid;
                try {
                  await sock.sendMessage(targetJid, {
                    delete: key
                      ? {
                          remoteJid: targetJid,
                          fromMe: Boolean(targetKey.fromMe),
                          id: targetKey.id,
                          ...(targetKey.participant ? { participant: targetKey.participant } : {}),
                        }
                      : msg.key,
                  });
                  return true;
                } catch (delErr) {
                  store.addLog(
                    'WARN',
                    'WHATSAPP_DELETE',
                    `Failed deleting message ${targetKey.id} in ${targetJid}: ${delErr instanceof Error ? delErr.message : 'unknown'}`,
                  );
                  return false;
                }
              },
              editMessage: async (key: WaMessageKeyLike, nextText: string) => {
                if (!key?.id) return false;
                const targetJid = key.remoteJid || remoteJid;
                const activeSock = this.sock || sock;
                try {
                  const sentEdit = await activeSock.sendMessage(targetJid, {
                    text: nextText,
                    edit: {
                      remoteJid: targetJid,
                      fromMe: key.fromMe ?? true,
                      id: key.id,
                      ...(key.participant ? { participant: key.participant } : {}),
                    },
                  });
                  this.rememberBotMessageId(sentEdit?.key?.id);
                  return true;
                } catch (editErr) {
                  store.addLog(
                    'WARN',
                    'WHATSAPP_EDIT',
                    `Failed editing message ${key.id} in ${targetJid}: ${editErr instanceof Error ? editErr.message : 'unknown'}`,
                  );
                  return false;
                }
              },
              sendText: (jid, body, customImageBuffer, opts) =>
                sendWithPhoto(jid, body, customImageBuffer, undefined, opts),
              sendPlainText: async (jid, bodyText, opts) => {
                const activeSock = this.sock || sock;
                const activeQuoted = resolveQuotedArg(jid, opts);
                const sent = await activeSock.sendMessage(
                  jid,
                  { text: bodyText },
                  activeQuoted ? { quoted: activeQuoted } : undefined,
                );
                this.rememberBotMessageId(sent?.key?.id);
                return toWaKeyLike(sent?.key);
              },
              sendButtons: sendButtonsMessage,
              sendSticker: async (jid, stickerBuffer, isAnimated = false, opts) => {
                const activeQuoted = resolveQuotedArg(jid, opts);
                const sent = await sock.sendMessage(
                  jid,
                  {
                    sticker: stickerBuffer,
                    ...(isAnimated ? { isAnimated: true } : {}),
                  },
                  activeQuoted ? { quoted: activeQuoted } : undefined,
                );
                this.rememberBotMessageId(sent?.key?.id);
                return toWaKeyLike(sent?.key);
              },
              sendStickerPack: async (jid, payload, opts) => {
                const activeQuoted = resolveQuotedArg(jid, opts);
                const sent = await sock.sendMessage(
                  jid,
                  {
                    stickerPack: {
                      name: payload.name,
                      publisher: payload.publisher,
                      ...(payload.description ? { description: payload.description } : {}),
                      cover: payload.coverPng,
                      stickers: payload.stickers,
                      ...(payload.packId ? { packId: payload.packId } : {}),
                    },
                  },
                  activeQuoted ? { quoted: activeQuoted } : undefined,
                );
                this.rememberBotMessageId(sent?.key?.id);
                return toWaKeyLike(sent?.key);
              },
              sendAudioSticker: async (jid, payload, opts) => {
                const uploadOpts = {
                  upload: sock.waUploadToServer,
                  logger: this.logger,
                };
                const [audioMedia, stickerMedia] = await Promise.all([
                  prepareWAMessageMedia(
                    { audio: payload.oggBuffer, mimetype: 'audio/ogg; codecs=opus', ptt: true },
                    uploadOpts,
                  ),
                  prepareWAMessageMedia({ sticker: payload.stickerBuffer }, uploadOpts),
                ]);
                if (!stickerMedia?.stickerMessage) {
                  throw new Error('Gagal menyiapkan media stiker');
                }
                ensureAudioStickerProtoPatched((stickerMedia as { constructor?: unknown }).constructor);
                const activeQuoted = resolveQuotedArg(jid, opts);
                const quotedContext = activeQuoted
                  ? {
                      contextInfo: {
                        stanzaId: activeQuoted.key.id || undefined,
                        participant: activeQuoted.key.fromMe
                          ? sock.user?.id
                            ? jidNormalizedUser(sock.user.id)
                            : undefined
                          : activeQuoted.key.participant || activeQuoted.key.remoteJid || undefined,
                        quotedMessage: normalizeMessageContent(activeQuoted.message) || undefined,
                      },
                    }
                  : {};
                const innerStickerMsg = {
                  ...stickerMedia.stickerMessage,
                  ...quotedContext,
                  isAnimated: payload.isAnimated,
                  audioMessage: {
                    ...audioMedia.audioMessage,
                    mimetype: 'audio/ogg; codecs=opus',
                    seconds: payload.seconds,
                    ptt: true,
                    waveform: payload.waveform,
                  },
                };
                const relayedId = await sock.relayMessage(
                  jid,
                  {
                    audioStickerMessage: {
                      message: {
                        stickerMessage: innerStickerMsg,
                      },
                    },
                    messageContextInfo: {
                      messageSecret: crypto.randomBytes(32),
                    },
                  } as unknown as proto.IMessage,
                  {},
                );
                this.rememberBotMessageId(relayedId);
                return relayedId ? { remoteJid: jid, fromMe: true, id: relayedId } : null;
              },
              sendImage: async (jid, imageBuffer, caption, opts) => {
                const activeQuoted = resolveQuotedArg(jid, opts);
                const sent = await sock.sendMessage(
                  jid,
                  {
                    image: imageBuffer,
                    caption,
                  },
                  activeQuoted ? { quoted: activeQuoted } : undefined,
                );
                this.rememberBotMessageId(sent?.key?.id);
                return toWaKeyLike(sent?.key);
              },
              sendVideo: async (jid, videoBuffer, caption, opts) => {
                const activeQuoted = resolveQuotedArg(jid, opts);
                const sent = await sock.sendMessage(
                  jid,
                  {
                    video: videoBuffer,
                    mimetype: 'video/mp4',
                    caption,
                  },
                  activeQuoted ? { quoted: activeQuoted } : undefined,
                );
                this.rememberBotMessageId(sent?.key?.id);
                return toWaKeyLike(sent?.key);
              },
              sendLivePhoto: async (jid, payload, caption, opts) => {
                const uploadOpts = {
                  upload: sock.waUploadToServer,
                  logger: this.logger,
                };
                const [imgMedia, vidMedia] = await Promise.all([
                  prepareWAMessageMedia(
                    { image: payload.imageBuffer, mimetype: 'image/jpeg' },
                    uploadOpts,
                  ),
                  prepareWAMessageMedia(
                    { video: payload.videoBuffer, mimetype: 'video/mp4' },
                    uploadOpts,
                  ),
                ]);

                if (!imgMedia?.imageMessage || !vidMedia?.videoMessage) {
                  throw new Error('Gagal mengunggah media Foto Live ke server WhatsApp.');
                }

                const activeQuoted = resolveQuotedArg(jid, opts);
                const first = generateWAMessageFromContent(
                  jid,
                  {
                    imageMessage: {
                      ...imgMedia.imageMessage,
                      ...(caption ? { caption } : {}),
                      contextInfo: {
                        pairedMediaType: proto.ContextInfo.PairedMediaType.MOTION_PHOTO_PARENT,
                        statusSourceType: proto.ContextInfo.StatusSourceType.IMAGE,
                      },
                    },
                    messageContextInfo: {
                      messageSecret: crypto.randomBytes(32),
                    },
                  },
                  {
                    userJid: sock.user?.id || jid,
                    ...(activeQuoted ? { quoted: activeQuoted } : {}),
                  },
                );

                await sock.relayMessage(jid, first.message!, {
                  messageId: first.key.id!,
                });
                this.rememberBotMessageId(first.key.id);

                const childMsgId = await sock.relayMessage(
                  jid,
                  {
                    videoMessage: {
                      ...vidMedia.videoMessage,
                      contextInfo: {
                        pairedMediaType: proto.ContextInfo.PairedMediaType.MOTION_PHOTO_CHILD,
                        statusSourceType: proto.ContextInfo.StatusSourceType.IMAGE,
                      },
                    },
                    messageContextInfo: {
                      messageSecret: crypto.randomBytes(32),
                      messageAssociation: {
                        associationType: proto.MessageAssociation.AssociationType.MOTION_PHOTO,
                        parentMessageKey: first.key,
                      },
                    },
                  } as unknown as proto.IMessage,
                  {},
                );
                this.rememberBotMessageId(childMsgId);
                return toWaKeyLike(first.key);
              },
              sendAudio: async (
                jid,
                audioBuffer,
                mimetype = 'audio/mpeg',
                fileName = 'tiktok-audio.mp3',
                ptt = false,
                opts,
              ) => {
                const activeQuoted = resolveQuotedArg(jid, opts);
                const sent = await sock.sendMessage(
                  jid,
                  {
                    audio: audioBuffer,
                    mimetype,
                    fileName,
                    ptt: Boolean(ptt),
                  },
                  activeQuoted ? { quoted: activeQuoted } : undefined,
                );
                this.rememberBotMessageId(sent?.key?.id);
                return toWaKeyLike(sent?.key);
              },
              getImageBuffer: async () => {
                const downloadImageCandidate = async (
                  found: ExtractedMediaCandidate,
                  keyForDownload: proto.IMessageKey,
                ): Promise<Buffer | null> => {
                  try {
                    const buf = await sock.downloadMediaMessage(
                      { key: keyForDownload, message: found.wrappedForBaileys },
                      'buffer',
                      {},
                      {
                        logger: this.logger,
                        reuploadRequest: sock.updateMediaMessage,
                      },
                    );
                    const out = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
                    if (out.length > 0) return out;
                  } catch (primaryErr) {
                    if (
                      found.mediaObj.mediaKey &&
                      (found.mediaObj.directPath || found.mediaObj.url)
                    ) {
                      const rawKey = found.mediaObj.mediaKey;
                      const stream = await downloadContentFromMessage(
                        {
                          mediaKey: Buffer.isBuffer(rawKey) ? rawKey : Buffer.from(rawKey),
                          directPath: found.mediaObj.directPath || undefined,
                          url: found.mediaObj.url || undefined,
                        },
                        found.mediaType,
                      );
                      const chunks: Buffer[] = [];
                      for await (const chunk of stream) {
                        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
                      }
                      const out = Buffer.concat(chunks);
                      if (out.length > 0) return out;
                    }
                    throw primaryErr;
                  }
                  return null;
                };

                const unwrapped = unwrapBaileysMessage(msg.message);
                const directFound = findMediaInMessage(unwrapped || msg.message);
                if (directFound && directFound.kind === 'image') {
                  const res = await downloadImageCandidate(directFound, msg.key);
                  if (res) return res;
                }

                const ctx = findContextInfoDeep(msg.message) || findContextInfo(unwrapped);
                if (ctx) {
                  const selfBare = sock.user?.id ? sock.user.id.replace(/[:@].*$/, '') : '';
                  const quotedParticipantBare = ctx.participant
                    ? ctx.participant.replace(/[:@].*$/, '')
                    : '';
                  const quotedFromMe = Boolean(selfBare && quotedParticipantBare && selfBare === quotedParticipantBare);
                  const quotedKey: proto.IMessageKey = {
                    remoteJid,
                    fromMe: quotedFromMe,
                    id: ctx.stanzaId || msg.key.id || 'quoted',
                    participant: ctx.participant,
                  };
                  const cachedOrig = ctx.stanzaId ? this.recentMessages.get(ctx.stanzaId) : undefined;
                  const quotedFound = findMediaInMessage(ctx.quotedMessage);
                  const cachedFound = findMediaInMessage(cachedOrig);
                  const candidates =
                    cachedFound?.hasCredentials && !quotedFound?.hasCredentials
                      ? [cachedFound, quotedFound]
                      : [quotedFound, cachedFound];
                  for (const cand of candidates) {
                    if (!cand || cand.kind !== 'image') continue;
                    try {
                      const res = await downloadImageCandidate(cand, quotedKey);
                      if (res) return res;
                    } catch {
                      // try next candidate
                    }
                  }
                }
                return null;
              },
              getVideoBuffer: async () => {
                const unwrapped = unwrapBaileysMessage(msg.message);
                if (hasDownloadableVideo(unwrapped) && unwrapped) {
                  const buf = await sock.downloadMediaMessage(
                    { key: msg.key, message: unwrapped },
                    'buffer',
                    {},
                    {
                      logger: this.logger,
                      reuploadRequest: sock.updateMediaMessage,
                    },
                  );
                  return Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
                }

                const ctx = findContextInfoDeep(msg.message) || findContextInfo(unwrapped);
                if (ctx?.quotedMessage) {
                  const quotedUnwrapped = unwrapBaileysMessage(ctx.quotedMessage);
                  if (hasDownloadableVideo(quotedUnwrapped) && quotedUnwrapped) {
                    const buf = await sock.downloadMediaMessage(
                      {
                        key: {
                          remoteJid,
                          fromMe: false,
                          id: ctx.stanzaId || msg.key.id || 'quoted',
                          participant: ctx.participant,
                        },
                        message: quotedUnwrapped,
                      },
                      'buffer',
                      {},
                      {
                        logger: this.logger,
                        reuploadRequest: sock.updateMediaMessage,
                      },
                    );
                    return Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
                  }
                }
                return null;
              },
              getAudioBuffer: async () => {
                const unwrapped = unwrapBaileysMessage(msg.message);
                if (hasDownloadableAudio(unwrapped) && unwrapped) {
                  const buf = await sock.downloadMediaMessage(
                    { key: msg.key, message: unwrapped },
                    'buffer',
                    {},
                    {
                      logger: this.logger,
                      reuploadRequest: sock.updateMediaMessage,
                    },
                  );
                  return Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
                }

                const ctx = findContextInfoDeep(msg.message) || findContextInfo(unwrapped);
                if (ctx?.quotedMessage) {
                  const quotedUnwrapped = unwrapBaileysMessage(ctx.quotedMessage);
                  if (hasDownloadableAudio(quotedUnwrapped) && quotedUnwrapped) {
                    const buf = await sock.downloadMediaMessage(
                      {
                        key: {
                          remoteJid,
                          fromMe: false,
                          id: ctx.stanzaId || msg.key.id || 'quoted',
                          participant: ctx.participant,
                        },
                        message: quotedUnwrapped,
                      },
                      'buffer',
                      {},
                      {
                        logger: this.logger,
                        reuploadRequest: sock.updateMediaMessage,
                      },
                    );
                    return Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
                  }
                }
                return null;
              },
              getStickerBuffer: async () => {
                const unwrapped = unwrapBaileysMessage(msg.message);
                if (hasDownloadableSticker(unwrapped) && unwrapped) {
                  const buf = await sock.downloadMediaMessage(
                    { key: msg.key, message: unwrapped },
                    'buffer',
                    {},
                    {
                      logger: this.logger,
                      reuploadRequest: sock.updateMediaMessage,
                    },
                  );
                  return Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
                }

                const ctx = findContextInfoDeep(msg.message) || findContextInfo(unwrapped);
                if (ctx?.quotedMessage) {
                  const quotedUnwrapped = unwrapBaileysMessage(ctx.quotedMessage);
                  if (hasDownloadableSticker(quotedUnwrapped) && quotedUnwrapped) {
                    const buf = await sock.downloadMediaMessage(
                      {
                        key: {
                          remoteJid,
                          fromMe: false,
                          id: ctx.stanzaId || msg.key.id || 'quoted',
                          participant: ctx.participant,
                        },
                        message: quotedUnwrapped,
                      },
                      'buffer',
                      {},
                      {
                        logger: this.logger,
                        reuploadRequest: sock.updateMediaMessage,
                      },
                    );
                    return Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
                  }
                }
                return null;
              },
              getShareMedia: async () => {
                const downloadCandidate = async (
                  found: ExtractedMediaCandidate,
                  keyForDownload: proto.IMessageKey,
                ) => {
                  const rawBuf = await sock.downloadMediaMessage(
                    { key: keyForDownload, message: found.wrappedForBaileys },
                    'buffer',
                    {},
                    { logger: this.logger, reuploadRequest: sock.updateMediaMessage },
                  );
                  const buffer = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf);
                  if (buffer.length === 0) return null;
                  const shareKind =
                    found.mediaType === 'sticker'
                      ? 'sticker'
                      : found.mediaType === 'document'
                        ? 'document'
                        : found.kind;
                  const stickerObj = found.mediaObj as proto.Message.IStickerMessage;
                  return {
                    kind: shareKind as 'image' | 'video' | 'audio' | 'sticker' | 'document',
                    buffer,
                    mimetype: found.mimetype,
                    caption: found.caption,
                    fileName: found.fileName,
                    ptt: Boolean(found.ptt),
                    isAnimated: Boolean(stickerObj?.isAnimated),
                  };
                };

                const unwrapped = unwrapBaileysMessage(msg.message);
                const directFound = findMediaInMessage(unwrapped || msg.message);
                if (directFound && directFound.hasCredentials) {
                  const directRes = await downloadCandidate(directFound, msg.key);
                  if (directRes) return directRes;
                }

                const ctx = findContextInfoDeep(msg.message) || findContextInfo(unwrapped);
                if (ctx) {
                  const selfBare = sock.user?.id ? sock.user.id.replace(/[:@].*$/, '') : '';
                  const quotedParticipantBare = ctx.participant
                    ? ctx.participant.replace(/[:@].*$/, '')
                    : '';
                  const quotedFromMe = Boolean(
                    (selfBare && quotedParticipantBare && selfBare === quotedParticipantBare) ||
                      (ctx.stanzaId && this.botSentMessageIds.has(ctx.stanzaId)),
                  );
                  const quotedKey: proto.IMessageKey = {
                    remoteJid,
                    fromMe: quotedFromMe,
                    id: ctx.stanzaId || msg.key.id || 'quoted',
                    participant: ctx.participant,
                  };
                  const cachedOrig = ctx.stanzaId ? this.recentMessages.get(ctx.stanzaId) : undefined;
                  const quotedFound = findMediaInMessage(ctx.quotedMessage);
                  const cachedFound = findMediaInMessage(cachedOrig);
                  const picks =
                    cachedFound?.hasCredentials && !quotedFound?.hasCredentials
                      ? [cachedFound, quotedFound]
                      : [quotedFound, cachedFound];
                  for (const pick of picks) {
                    if (!pick) continue;
                    try {
                      const res = await downloadCandidate(pick, quotedKey);
                      if (res) return res;
                    } catch {
                      // try next candidate
                    }
                  }
                }
                return null;
              },
              getViewOnceMedia: async () => {
                // Prefer dedicated Android RVO Listener + 600-msg snapshot cache first
                try {
                  const recovered = await recoverViewOnceWithRvoListener({
                    msg,
                    mainSock: sock,
                    remoteJid,
                  });
                  if (recovered && recovered.buffer.length > 0) {
                    return {
                      kind: recovered.kind,
                      buffer: recovered.buffer,
                      mimetype: recovered.mimetype,
                      caption: recovered.caption,
                      fileName: recovered.fileName,
                      textContent: recovered.textContent,
                      isViewOnce: recovered.isViewOnce,
                      ptt: recovered.ptt,
                    };
                  }
                } catch (rvoErr) {
                  // Fall through to legacy recentMessages extractor unless RVO gave definitive key error
                  const errMsg = rvoErr instanceof Error ? rvoErr.message : String(rvoErr);
                  if (/kunci|mediaKey|kosong/i.test(errMsg)) {
                    store.addLog('WARN', 'RVO_RECOVERY', `RVO primary recovery fallback triggered: ${errMsg}`);
                  }
                }

                const downloadFoundMedia = async (
                  found: ExtractedMediaCandidate,
                  keyForDownload: proto.IMessageKey,
                ): Promise<Buffer> => {
                  try {
                    const buf = await sock.downloadMediaMessage(
                      { key: keyForDownload, message: found.wrappedForBaileys },
                      'buffer',
                      {},
                      { logger: this.logger, reuploadRequest: sock.updateMediaMessage },
                    );
                    const out = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
                    if (out.length > 0) return out;
                  } catch (primaryErr) {
                    if (
                      found.mediaObj.mediaKey &&
                      (found.mediaObj.directPath || found.mediaObj.url)
                    ) {
                      const rawKey = found.mediaObj.mediaKey;
                      const stream = await downloadContentFromMessage(
                        {
                          mediaKey: Buffer.isBuffer(rawKey) ? rawKey : Buffer.from(rawKey),
                          directPath: found.mediaObj.directPath || undefined,
                          url: found.mediaObj.url || undefined,
                        },
                        found.mediaType,
                      );
                      const chunks: Buffer[] = [];
                      for await (const chunk of stream) {
                        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
                      }
                      const out = Buffer.concat(chunks);
                      if (out.length > 0) return out;
                    }
                    throw primaryErr;
                  }
                  throw new Error('Buffer media kosong setelah diunduh');
                };

                const tryExtract = async (
                  rawCandidate: proto.IMessage | null | undefined,
                  keyForDownload: proto.IMessageKey,
                  forceViewOnce = false,
                ) => {
                  if (!rawCandidate) return null;
                  const found = findMediaInMessage(rawCandidate);
                  if (!found) return null;
                  const buffer = await downloadFoundMedia(found, keyForDownload);
                  return {
                    kind: found.kind,
                    buffer,
                    mimetype: found.mimetype,
                    caption: found.caption,
                    fileName: found.fileName,
                    isViewOnce: found.isViewOnce || forceViewOnce,
                    ptt: found.ptt,
                  };
                };

                const unwrappedOuter = unwrapBaileysMessage(msg.message);
                const ctx = findContextInfoDeep(msg.message) || findContextInfoDeep(unwrappedOuter);
                const cachedOriginal = ctx?.stanzaId ? this.recentMessages.get(ctx.stanzaId) : undefined;

                store.addLog(
                  'INFO',
                  'WA_VIEW_ONCE_DEBUG',
                  JSON.stringify({
                    msgKeys: msg.message ? Object.keys(msg.message) : [],
                    hasCtx: Boolean(ctx),
                    stanzaId: ctx?.stanzaId || null,
                    quotedKeys: ctx?.quotedMessage ? Object.keys(ctx.quotedMessage) : [],
                    hasCached: Boolean(cachedOriginal),
                    cachedKeys: cachedOriginal ? Object.keys(cachedOriginal) : [],
                    quotedVo: hasViewOnceWrapper(ctx?.quotedMessage),
                    cachedVo: hasViewOnceWrapper(cachedOriginal),
                  }),
                );

                if (ctx) {
                  const quotedKey: proto.IMessageKey = {
                    remoteJid,
                    fromMe: false,
                    id: ctx.stanzaId || msg.key.id || 'quoted',
                    participant: ctx.participant,
                  };

                  const quotedMedia = findMediaInMessage(ctx.quotedMessage);
                  const cachedMedia = findMediaInMessage(cachedOriginal);
                  const forceVo =
                    hasViewOnceWrapper(ctx.quotedMessage) || hasViewOnceWrapper(cachedOriginal);

                  // Prioritize whichever copy still has mediaKey + url/directPath
                  const candidates: Array<{ raw: proto.IMessage | undefined; label: string }> = [];
                  if (cachedOriginal && cachedMedia?.hasCredentials) {
                    candidates.push({ raw: cachedOriginal, label: 'cached' });
                    if (ctx.quotedMessage) candidates.push({ raw: ctx.quotedMessage, label: 'quoted' });
                  } else {
                    if (ctx.quotedMessage) candidates.push({ raw: ctx.quotedMessage, label: 'quoted' });
                    if (cachedOriginal) candidates.push({ raw: cachedOriginal, label: 'cached' });
                  }

                  let lastDownloadErr: Error | null = null;
                  for (const cand of candidates) {
                    try {
                      const res = await tryExtract(cand.raw, quotedKey, forceVo);
                      if (res) return res;
                    } catch (err) {
                      lastDownloadErr = err instanceof Error ? err : new Error(String(err));
                    }
                  }

                  // If the user DID reply to a View Once or media message (not plain text), throw a clear error
                  const quotedLooksLikeStrippedVoOrMedia =
                    forceVo ||
                    Boolean(quotedMedia) ||
                    Boolean(cachedMedia) ||
                    Boolean(
                      ctx.quotedMessage &&
                        !hasReadableTextInMessage(ctx.quotedMessage) &&
                        !ctx.quotedMessage.conversation &&
                        !ctx.quotedMessage.extendedTextMessage,
                    );

                  if (lastDownloadErr) {
                    throw lastDownloadErr;
                  }
                  if (quotedLooksLikeStrippedVoOrMedia) {
                    throw new Error(
                      'Media View Once terdeteksi, tetapi kunci media (mediaKey/URL) tidak disertakan WhatsApp. Kirim ulang pesan View Once saat bot sudah aktif (jangan dibuka dulu sebelum bot menerimanya), lalu reply .rvo.',
                    );
                  }
                }

                // Direct View Once message with caption .rvo / .vo
                if (msg.message && hasViewOnceWrapper(msg.message)) {
                  const res = await tryExtract(msg.message, msg.key, true);
                  if (res) return res;
                }

                return null;
              },
              sendDocument: async (jid, buffer, fileName, mimetype, caption, opts) => {
                const activeQuoted = resolveQuotedArg(jid, opts);
                const sent = await sock.sendMessage(
                  jid,
                  {
                    document: buffer,
                    fileName,
                    mimetype,
                    caption,
                  },
                  activeQuoted ? { quoted: activeQuoted } : undefined,
                );
                this.rememberBotMessageId(sent?.key?.id);
                this.rememberIncomingMessage(sent?.key?.id, sent?.message);
                return toWaKeyLike(sent?.key);
              },
              listJoinedGroups: async () => {
                const participating = await sock.groupFetchAllParticipating();
                return Object.values(participating)
                  .filter((g) => Boolean(g?.id && g.id.endsWith('@g.us')))
                  .map((g) => ({
                    id: g.id,
                    subject: g.subject || g.id,
                    announce: Boolean(g.announce),
                  }));
              },
              getGroupMetadata: async () => {
                if (!isGroup) return null;
                const meta = await sock.groupMetadata(remoteJid);
                return {
                  subject: meta.subject,
                  owner: meta.owner,
                  desc: meta.desc,
                  announce: meta.announce,
                  participants: meta.participants.map((p) => ({
                    id: p.id,
                    phoneNumber: (p as { phoneNumber?: string }).phoneNumber,
                    lid: (p as { lid?: string }).lid,
                    admin: p.admin ?? null,
                  })),
                };
              },
              kickGroupParticipants: async (jids) => {
                await sock.groupParticipantsUpdate(remoteJid, jids, 'remove');
              },
              groupParticipantsAction: async (action, jids) => {
                await sock.groupParticipantsUpdate(remoteJid, jids, action);
              },
              groupSettingUpdate: async (setting) => {
                await sock.groupSettingUpdate(remoteJid, setting);
              },
              getGroupInviteCode: async () => {
                const code = await sock.groupInviteCode(remoteJid);
                if (!code) throw new Error('Kode undangan grup tidak tersedia');
                return code;
              },
              revokeGroupInviteCode: async () => {
                const code = await sock.groupRevokeInvite(remoteJid);
                if (!code) throw new Error('Gagal mereset kode undangan grup');
                return code;
              },
              sendHidetag: async (jid, bodyText, mentions, opts) => {
                const activeQuoted = resolveQuotedArg(jid, opts);
                const sent = await sock.sendMessage(
                  jid,
                  {
                    text: bodyText,
                    mentions,
                  },
                  activeQuoted ? { quoted: activeQuoted } : undefined,
                );
                this.rememberBotMessageId(sent?.key?.id);
                return toWaKeyLike(sent?.key);
              },
              sendPoll: async (jid, question, options, selectableCount = 1) => {
                const sent = await sock.sendMessage(jid, {
                  poll: {
                    name: question,
                    values: options,
                    selectableCount,
                  },
                });
                this.rememberBotMessageId(sent?.key?.id);
                return toWaKeyLike(sent?.key);
              },
              triggerPrayerAnnouncement: (opts) => this.sendPrayerAnnouncementNow(opts),
              triggerReconnect: (reason) => this.reconnectNow(reason || 'owner_cmd'),
              callMusic: (callParams) => voipCaller.startMusicCall(callParams),
              callMusicGroup: (groupCallParams) => voipCaller.startGroupMusicCall(groupCallParams),
              enqueueMusicTrack: (trackParams) => voipCaller.enqueueTrack(trackParams),
              skipMusicTrack: () => voipCaller.skipCurrentTrack(),
              clearMusicQueue: () => voipCaller.clearQueue(),
              stopMusicCall: (reason) => voipCaller.stopActiveCall(reason),
              muteMusicCall: (muted) => voipCaller.setMuted(muted),
              getMusicCallStatus: () => voipCaller.getActiveCallInfo(),
              warmupVoip: () => voipCaller.warmupEngine(),
              onDeferredOutcome: async (succeeded) => {
                await reactToMessage(succeeded ? '✅' : '❌');
              },
            });

            if (outcome === 'success') {
              await pendingClockReact;
              await reactToMessage('✅');
            } else if (outcome === 'failed') {
              await pendingClockReact;
              await reactToMessage('❌');
            }
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : 'unknown error';
            store.addLog('ERROR', 'WHATSAPP_CMD', `Command failed for +${waPhone}: ${errMsg}`);
            await pendingClockReact;
            await reactToMessage('❌');
          }
          })().catch((outerErr) => {
            const msgErr = outerErr instanceof Error ? outerErr.message : 'unknown error';
            store.addLog('ERROR', 'WHATSAPP_UPSERT', `Concurrent dispatch error: ${msgErr}`);
          });
        }
      });

      if (needsPairing && cleanPhone && pairingReadyPromise) {
        try {
          const rawCode = await this.requestPairingCodeSafe(sock, cleanPhone, pairingReadyPromise, 25_000);
          if (this.sock !== sock) {
            return store.getSessionInfo();
          }
          const formatted = rawCode.length === 8 ? `${rawCode.slice(0, 4)}-${rawCode.slice(4)}` : rawCode;
          const expiresAt = new Date(Date.now() + 180_000).toISOString();

          store.updateSessionInfo({
            status: 'PAIRING_PENDING',
            phoneNumber: cleanPhone,
            pairingCode: formatted,
            pairingExpiresAt: expiresAt,
            lastDisconnectReason: null,
          });
          store.addLog('INFO', 'WHATSAPP_PAIRING', `Generated 8-digit pairing code for ${cleanPhone}`);
        } catch (pairErr) {
          // Ensure failed partial pairing doesn't leave unregistered `creds.me` around
          this.closeActiveSocket();
          if (!store.hasBaileysCreds()) {
            store.clearBaileysAuth();
          }
          throw pairErr;
        }
      }

      return store.getSessionInfo();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to initialize WhatsApp connection';
      store.updateSessionInfo({
        status: 'DISCONNECTED',
        pairingCode: null,
        pairingExpiresAt: null,
        lastDisconnectReason: msg,
      });
      store.addLog('ERROR', 'WHATSAPP_BOT', msg);
      throw err;
    } finally {
      this.isConnecting = false;
    }
  }

  public async disconnect(logout = false): Promise<WhatsappSessionInfo> {
    this.manualStop = true;
    this.clearPreventiveReconnectTimer();
    if (logout && this.sock) {
      try {
        await this.sock.logout();
      } catch {
        // ignore logout error
      }
      store.clearBaileysAuth();
    }
    this.closeActiveSocket();
    return store.updateSessionInfo({
      status: logout ? 'LOGGED_OUT' : 'DISCONNECTED',
      pairingCode: null,
      connectedJid: null,
      uptimeStartedAt: null,
      nextReconnectAt: null,
      reconnectAttempts: 0,
      lastDisconnectReason: logout ? 'Logged out by operator' : 'Disconnected by operator',
    });
  }

  public async autoRestoreIfRegistered(): Promise<void> {
    void autoRestoreRvoListener().catch(() => {});
    if (store.hasBaileysCreds()) {
      store.addLog(
        'INFO',
        'WHATSAPP_BOOT',
        'Found saved WhatsApp credentials; attempting automatic 24/7 session restore',
      );
      try {
        await this.connect(undefined, false);
      } catch (err) {
        store.updateSessionInfo({
          status: 'RECONNECTING',
          lastDisconnectReason: err instanceof Error ? err.message : 'Boot auto-restore deferred',
        });
        store.addLog(
          'WARN',
          'WHATSAPP_BOOT',
          `Auto-restore deferred (watchdog will retry): ${err instanceof Error ? err.message : 'unknown'}`,
        );
      }
    }
  }

  public async shutdownGracefully(): Promise<void> {
    this.manualStop = true;
    this.clearPreventiveReconnectTimer();
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.prayerTimer) {
      clearInterval(this.prayerTimer);
      this.prayerTimer = null;
    }
    this.closeActiveSocket();
    this.flushRecentMediaCache();
    store.flushPendingSave();
  }
}

export const whatsappBot = new WhatsappBotManager();
