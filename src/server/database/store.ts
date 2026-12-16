import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Response } from 'express';
import {
  decryptSecret,
  encryptSecret,
  getStoreDirPath,
  maskApiKey,
  redactSecrets,
} from '../security/encryption.js';
import { firestoreMirror } from './firestoreMirror.js';
import type {
  AntiSpamConfig,
  AppSettings,
  BonusLimitRecord,
  BotAdminRecord,
  BotLogEntry,
  BotMode,
  DailyQuotaUsage,
  MusicLibraryItem,
  PendingBatchSession,
  ServerStorageStatus,
  TelegramKnownGroup,
  TelegramKnownUser,
  TelegramMemberCacheItem,
  TelegramSessionInfo,
  UploadHistoryItem,
  UploadQueueItem,
  VipUserRecord,
  WhatsappSessionInfo,
  WhatsappUserRecord,
} from '../types.js';

export const DEFAULT_ANTI_SPAM_CONFIG: AntiSpamConfig = {
  enabled: true,
  maxCommands: 3,
  windowSec: 8,
  cooldownSec: 15,
  delayMs: 1800,
};

export const OWNER_PHONE = '6283172657811';

export function normalizeWaPhone(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('08')) {
    return `62${digits.slice(1)}`;
  }
  return digits;
}

export function getJakartaDateKey(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

interface ProviderSecretsVault {
  encryptedTheresavApiKey?: string;
  encryptedYtBackendSecret?: string;
  encryptedDefaultRobloxApiKey?: string;
  encryptedUcCloudCookie?: string;
  encryptedTelegramBotToken?: string;
  telegramBotId?: string;
  telegramBotUsername?: string;
  telegramBotFirstName?: string;
  telegramTokenMasked?: string;
  defaultRobloxUserId?: string;
  defaultRobloxUsername?: string;
  defaultRobloxKeyMasked?: string;
}

interface PersistedVault {
  users: Record<string, WhatsappUserRecord>;
  vipUsers: Record<string, VipUserRecord>;
  adminUsers?: Record<string, BotAdminRecord>;
  bannedPhones: string[];
  dailyUsage: Record<string, DailyQuotaUsage>;
  bonusLimits?: Record<string, number>;
  antiSpam?: AntiSpamConfig;
  queues: UploadQueueItem[];
  history: UploadHistoryItem[];
  library: MusicLibraryItem[];
  settings: AppSettings;
  logs: BotLogEntry[];
  baileysAuth: Record<string, string>;
  telegramGroups: Record<string, TelegramKnownGroup>;
  telegramUsers: Record<string, TelegramKnownUser>;
  providerSecrets?: ProviderSecretsVault;
  sessionMeta: {
    phoneNumber: string;
    workerLockId: string;
    lastPrayerSentKey?: string;
  };
  lastSavedAt?: string;
}

const STORE_DIR = getStoreDirPath();
const VAULT_FILE = path.join(STORE_DIR, 'vault.enc');
const VAULT_BACKUP_FILE = path.join(STORE_DIR, 'vault.enc.bak');
const RECENT_MEDIA_CACHE_FILE = path.join(STORE_DIR, 'recent-media.json');

function createDefaultVault(): PersistedVault {
  const now = new Date().toISOString();
  return {
    users: {},
    vipUsers: {},
    adminUsers: {},
    bannedPhones: [],
    dailyUsage: {},
    bonusLimits: {},
    antiSpam: { ...DEFAULT_ANTI_SPAM_CONFIG },
    queues: [],
    history: [],
    library: [],
    settings: {
      ownerId: 'system-admin',
      maxLinksPerBatch: 20,
      maxConcurrentConversions: 2,
      maxAudioDurationSec: 420,
      maxFileSizeMb: 20,
      defaultSpeed: '1x',
      freeDailyLimit: 10,
      botMode: 'public',
      robloxDescription: 'Uploaded via BAXDEV WA Music Uploader',
      xyloServers: process.env.XYLO_SERVERS || 'server1,server2,server3',
      ytBackendUrl: process.env.YT_BACKEND_URL || '',
      ucCloudUrl: process.env.UC_CLOUD_API_URL || '',
      telegramOwnerIds: process.env.TELEGRAM_OWNER_ID || '',
      telegramAutoStart: true,
      prayerEnabled: true,
      prayerCityId: '1301',
      prayerCityName: 'KOTA JAKARTA',
      prayerTimezone: 'Asia/Jakarta',
      prayerTarget: 'groups',
      prayerMutedJids: [],
      updatedAt: now,
    },
    logs: [],
    baileysAuth: {},
    telegramGroups: {},
    telegramUsers: {},
    providerSecrets: {},
    sessionMeta: {
      phoneNumber: process.env.ADMIN_PHONE || '',
      workerLockId: `worker-${crypto.randomUUID().slice(0, 8)}`,
    },
  };
}

class BaxdevStore {
  private vault: PersistedVault;
  private sseClients = new Set<Response>();
  private pendingBatches = new Map<string, PendingBatchSession>();
  private saveTimer: NodeJS.Timeout | null = null;
  private persistQueue: Promise<void> = Promise.resolve();
  private cloudSyncTimer: NodeJS.Timeout | null = null;
  private sessionInfo: WhatsappSessionInfo;
  private telegramSessionInfo: TelegramSessionInfo;

  constructor() {
    this.vault = this.loadVault();
    this.sessionInfo = {
      status: 'DISCONNECTED',
      phoneNumber: this.vault.sessionMeta.phoneNumber,
      pairingCode: null,
      pairingExpiresAt: null,
      connectedJid: null,
      connectedName: null,
      workerLockId: this.vault.sessionMeta.workerLockId,
      lastHeartbeat: new Date().toISOString(),
      lastDisconnectReason: null,
      uptimeStartedAt: null,
      reconnectAttempts: 0,
    };
    const tgToken = this.getTelegramBotToken();
    this.telegramSessionInfo = {
      status: 'DISCONNECTED',
      botId: this.vault.providerSecrets?.telegramBotId || null,
      botUsername: this.vault.providerSecrets?.telegramBotUsername || null,
      botFirstName: this.vault.providerSecrets?.telegramBotFirstName || null,
      tokenMasked: tgToken ? maskApiKey(tgToken) : null,
      hasToken: Boolean(tgToken),
      ownerIds: this.getTelegramOwnerIds(),
      knownGroupsCount: Object.keys(this.vault.telegramGroups || {}).length,
      knownUsersCount: Object.keys(this.vault.telegramUsers || {}).length,
      lastHeartbeat: new Date().toISOString(),
      lastError: null,
      uptimeStartedAt: null,
      reconnectAttempts: 0,
      nextReconnectAt: null,
      lastAutoReconnectAt: null,
    };
  }

  private parseEncryptedVaultFile(filePath: string): PersistedVault | null {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (!raw) return null;
    const defaults = createDefaultVault();
    const parsed = JSON.parse(decryptSecret(raw)) as Partial<PersistedVault>;
    return {
      ...defaults,
      ...parsed,
      users: parsed.users && typeof parsed.users === 'object' ? parsed.users : {},
      vipUsers: parsed.vipUsers && typeof parsed.vipUsers === 'object' ? parsed.vipUsers : {},
      adminUsers: parsed.adminUsers && typeof parsed.adminUsers === 'object' ? parsed.adminUsers : {},
      bannedPhones: Array.isArray(parsed.bannedPhones) ? parsed.bannedPhones : [],
      dailyUsage: parsed.dailyUsage && typeof parsed.dailyUsage === 'object' ? parsed.dailyUsage : {},
      bonusLimits:
        parsed.bonusLimits && typeof parsed.bonusLimits === 'object' ? parsed.bonusLimits : {},
      antiSpam:
        parsed.antiSpam && typeof parsed.antiSpam === 'object'
          ? { ...DEFAULT_ANTI_SPAM_CONFIG, ...parsed.antiSpam }
          : { ...DEFAULT_ANTI_SPAM_CONFIG },
      queues: Array.isArray(parsed.queues) ? parsed.queues : [],
      history: Array.isArray(parsed.history) ? parsed.history : [],
      library: Array.isArray(parsed.library) ? parsed.library : [],
      logs: Array.isArray(parsed.logs) ? parsed.logs : [],
      baileysAuth: parsed.baileysAuth && typeof parsed.baileysAuth === 'object' ? parsed.baileysAuth : {},
      telegramGroups:
        parsed.telegramGroups && typeof parsed.telegramGroups === 'object' ? parsed.telegramGroups : {},
      telegramUsers:
        parsed.telegramUsers && typeof parsed.telegramUsers === 'object' ? parsed.telegramUsers : {},
      providerSecrets:
        parsed.providerSecrets && typeof parsed.providerSecrets === 'object' ? parsed.providerSecrets : {},
      sessionMeta: {
        ...defaults.sessionMeta,
        ...(parsed.sessionMeta || {}),
      },
      settings: {
        ...defaults.settings,
        ...(parsed.settings || {}),
      },
      lastSavedAt: typeof parsed.lastSavedAt === 'string' ? parsed.lastSavedAt : defaults.lastSavedAt,
    };
  }

  private loadVault(): PersistedVault {
    try {
      if (!fs.existsSync(STORE_DIR)) {
        fs.mkdirSync(STORE_DIR, { recursive: true });
      }
      try {
        const primary = this.parseEncryptedVaultFile(VAULT_FILE);
        if (primary) {
          if (!fs.existsSync(VAULT_BACKUP_FILE)) {
            try {
              fs.copyFileSync(VAULT_FILE, VAULT_BACKUP_FILE);
            } catch {
              // ignore backup mirror warning
            }
          }
          return primary;
        }
      } catch (primaryErr) {
        console.warn(
          'Primary vault load failed, checking hosting backup:',
          primaryErr instanceof Error ? primaryErr.message : primaryErr,
        );
      }

      try {
        const backup = this.parseEncryptedVaultFile(VAULT_BACKUP_FILE);
        if (backup) {
          try {
            fs.copyFileSync(VAULT_BACKUP_FILE, VAULT_FILE);
          } catch {
            // ignore primary repair error
          }
          return backup;
        }
      } catch (bakErr) {
        console.warn(
          'Backup vault load failed:',
          bakErr instanceof Error ? bakErr.message : bakErr,
        );
      }
    } catch {
      // start clean if vault cannot be initialized
    }
    return createDefaultVault();
  }

  private schedulePersist(delayMs = 750): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.persistAsync();
    }, Math.max(50, delayMs));
  }

  public flushPendingSave(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.cloudSyncTimer) {
      clearTimeout(this.cloudSyncTimer);
      this.cloudSyncTimer = null;
    }
    this.persistNow();
  }

  private persistAsync(): void {
    this.persistQueue = this.persistQueue
      .then(async () => {
        await fsp.mkdir(STORE_DIR, { recursive: true });
        this.vault.lastSavedAt = new Date().toISOString();
        const encryptedPayload = encryptSecret(JSON.stringify(this.vault));

        const tmp = `${VAULT_FILE}.tmp`;
        await fsp.writeFile(tmp, encryptedPayload, { encoding: 'utf8', mode: 0o600 });
        await fsp.rename(tmp, VAULT_FILE);

        const bakTmp = `${VAULT_BACKUP_FILE}.tmp`;
        await fsp.writeFile(bakTmp, encryptedPayload, { encoding: 'utf8', mode: 0o600 });
        await fsp.rename(bakTmp, VAULT_BACKUP_FILE);
      })
      .catch((err) => {
        console.error('Failed to persist vault async:', err instanceof Error ? err.message : err);
      });
  }

  public persistNow(): void {
    try {
      if (!fs.existsSync(STORE_DIR)) {
        fs.mkdirSync(STORE_DIR, { recursive: true });
      }
      this.vault.lastSavedAt = new Date().toISOString();
      const encryptedPayload = encryptSecret(JSON.stringify(this.vault));

      const tmp = `${VAULT_FILE}.tmp`;
      fs.writeFileSync(tmp, encryptedPayload, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, VAULT_FILE);

      const bakTmp = `${VAULT_BACKUP_FILE}.tmp`;
      fs.writeFileSync(bakTmp, encryptedPayload, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(bakTmp, VAULT_BACKUP_FILE);
    } catch (err) {
      console.error('Failed to persist vault:', err instanceof Error ? err.message : err);
    }
  }

  public registerSseClient(res: Response): void {
    this.sseClients.add(res);
    res.on('close', () => {
      this.sseClients.delete(res);
    });
  }

  public broadcast(event: string, data: unknown): void {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.sseClients) {
      try {
        client.write(payload);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  public addLog(level: 'INFO' | 'WARN' | 'ERROR', category: string, message: string): BotLogEntry {
    const entry: BotLogEntry = {
      id: `log_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      ownerId: this.vault.settings.ownerId,
      level,
      category: category.slice(0, 64),
      message: redactSecrets(message).slice(0, 1024),
      createdAt: new Date().toISOString(),
    };
    this.vault.logs.unshift(entry);
    if (this.vault.logs.length > 250) {
      this.vault.logs = this.vault.logs.slice(0, 250);
    }
    this.schedulePersist();
    this.broadcast('log', entry);
    return entry;
  }

  public getLogs(limit = 100): BotLogEntry[] {
    return this.vault.logs.slice(0, limit);
  }

  public clearLogs(): void {
    this.vault.logs = [];
    this.schedulePersist();
    this.broadcast('state', this.getDashboardSnapshot());
  }

  public getSessionInfo(): WhatsappSessionInfo {
    return { ...this.sessionInfo };
  }

  public updateSessionInfo(patch: Partial<WhatsappSessionInfo>): WhatsappSessionInfo {
    this.sessionInfo = {
      ...this.sessionInfo,
      ...patch,
      lastHeartbeat: new Date().toISOString(),
    };
    if (patch.phoneNumber !== undefined) {
      this.vault.sessionMeta.phoneNumber = patch.phoneNumber;
      this.persistNow();
    } else if (patch.status === 'DISCONNECTED' || patch.status === 'RECONNECTING' || patch.status === 'LOGGED_OUT') {
      this.persistNow();
    }
    firestoreMirror.syncSession(this.sessionInfo);
    this.broadcast('session', this.sessionInfo);
    return this.getSessionInfo();
  }

  public getBaileysAuthMap(): Record<string, string> {
    return this.vault.baileysAuth;
  }

  public setBaileysAuthEntry(key: string, value: string | null): void {
    if (value === null) {
      delete this.vault.baileysAuth[key];
    } else {
      this.vault.baileysAuth[key] = value;
    }
    // Use non-blocking debounced persistence so incoming message decryption never stalls the event loop
    this.schedulePersist(key === 'creds.json' ? 200 : 1200);
    if (!this.cloudSyncTimer) {
      this.cloudSyncTimer = setTimeout(() => {
        this.cloudSyncTimer = null;
        firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
      }, 4_000);
    }
  }

  public clearBaileysAuth(): void {
    this.vault.baileysAuth = {};
    this.persistNow();
    firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
  }

  public isBaileysCredsRegistered(rawCreds?: string): boolean {
    const raw = rawCreds ?? this.vault.baileysAuth['creds.json'];
    if (!raw || typeof raw !== 'string') return false;
    try {
      const parsed = JSON.parse(raw) as { registered?: unknown; me?: { id?: unknown } };
      return parsed?.registered === true && typeof parsed?.me?.id === 'string' && parsed.me.id.length > 0;
    } catch {
      return false;
    }
  }

  public hasBaileysCreds(): boolean {
    return this.isBaileysCredsRegistered();
  }

  public getTelegramSessionInfo(): TelegramSessionInfo {
    const token = this.getTelegramBotToken();
    return {
      ...this.telegramSessionInfo,
      hasToken: Boolean(token),
      tokenMasked: token ? maskApiKey(token) : null,
      ownerIds: this.getTelegramOwnerIds(),
      knownGroupsCount: Object.keys(this.vault.telegramGroups || {}).length,
      knownUsersCount: Object.keys(this.vault.telegramUsers || {}).length,
    };
  }

  public updateTelegramSessionInfo(patch: Partial<TelegramSessionInfo>): TelegramSessionInfo {
    this.telegramSessionInfo = {
      ...this.telegramSessionInfo,
      ...patch,
      lastHeartbeat: new Date().toISOString(),
    };
    const nextSnapshot = this.getTelegramSessionInfo();
    this.broadcast('telegram', nextSnapshot);
    return nextSnapshot;
  }

  public getTelegramBotToken(): string {
    const envVal = process.env.TELEGRAM_BOT_TOKEN?.trim();
    if (envVal) return envVal;
    const enc = this.vault.providerSecrets?.encryptedTelegramBotToken;
    if (enc) {
      try {
        return decryptSecret(enc);
      } catch {
        return '';
      }
    }
    return '';
  }

  public getTelegramOwnerIds(): string[] {
    const raw = `${process.env.TELEGRAM_OWNER_ID || ''},${this.vault.settings.telegramOwnerIds || ''}`;
    const ids = new Set<string>();
    for (const part of raw.split(/[\s,;]+/)) {
      const digits = part.replace(/\D/g, '');
      if (digits.length >= 5) {
        ids.add(digits);
      }
    }
    return Array.from(ids);
  }

  public recordTelegramGroup(chat: {
    chatId: string;
    title: string;
    type: 'group' | 'supergroup';
  }): TelegramKnownGroup {
    const existing = this.vault.telegramGroups[chat.chatId];
    const next: TelegramKnownGroup = {
      chatId: chat.chatId,
      title: (chat.title || existing?.title || 'Telegram Group').slice(0, 128),
      type: chat.type,
      members: existing?.members || {},
      updatedAt: new Date().toISOString(),
    };
    this.vault.telegramGroups[chat.chatId] = next;
    // Cap stored groups at 200 (most recently updated)
    const entries = Object.entries(this.vault.telegramGroups);
    if (entries.length > 200) {
      entries.sort((a, b) => b[1].updatedAt.localeCompare(a[1].updatedAt));
      this.vault.telegramGroups = Object.fromEntries(entries.slice(0, 200));
    }
    this.schedulePersist();
    return next;
  }

  public recordTelegramGroupMember(
    chatId: string,
    member: Omit<TelegramMemberCacheItem, 'lastSeenAt'>,
  ): void {
    const grp = this.vault.telegramGroups[chatId];
    if (!grp || !member.userId) return;
    const prev = grp.members[member.userId];
    grp.members[member.userId] = {
      userId: member.userId,
      username: member.username ?? prev?.username,
      firstName: member.firstName ?? prev?.firstName,
      lastName: member.lastName ?? prev?.lastName,
      admin: member.admin !== undefined ? member.admin : prev?.admin ?? null,
      lastSeenAt: new Date().toISOString(),
    };
    const memberEntries = Object.entries(grp.members);
    if (memberEntries.length > 500) {
      memberEntries.sort((a, b) => b[1].lastSeenAt.localeCompare(a[1].lastSeenAt));
      grp.members = Object.fromEntries(memberEntries.slice(0, 500));
    }
    grp.updatedAt = new Date().toISOString();
    this.schedulePersist();
  }

  public syncTelegramGroupAdmins(
    chatId: string,
    admins: Array<{
      userId: string;
      username?: string;
      firstName?: string;
      lastName?: string;
      admin: 'admin' | 'superadmin';
    }>,
  ): void {
    const grp = this.vault.telegramGroups[chatId];
    if (!grp) return;
    const adminMap = new Map(admins.map((a) => [a.userId, a]));
    for (const [uid, m] of Object.entries(grp.members)) {
      if (!adminMap.has(uid)) {
        m.admin = null;
      }
    }
    for (const a of admins) {
      const prev = grp.members[a.userId];
      grp.members[a.userId] = {
        userId: a.userId,
        username: a.username ?? prev?.username,
        firstName: a.firstName ?? prev?.firstName,
        lastName: a.lastName ?? prev?.lastName,
        admin: a.admin,
        lastSeenAt: prev?.lastSeenAt || new Date().toISOString(),
      };
    }
    grp.updatedAt = new Date().toISOString();
    this.schedulePersist();
  }

  public removeTelegramGroup(chatId: string): void {
    if (this.vault.telegramGroups[chatId]) {
      delete this.vault.telegramGroups[chatId];
      this.schedulePersist();
    }
  }

  public listTelegramGroups(): TelegramKnownGroup[] {
    return Object.values(this.vault.telegramGroups || {});
  }

  public getTelegramGroup(chatId: string): TelegramKnownGroup | undefined {
    return this.vault.telegramGroups?.[chatId];
  }

  public recordTelegramUser(user: Omit<TelegramKnownUser, 'lastSeenAt'>): void {
    if (!user.userId) return;
    this.vault.telegramUsers[user.userId] = {
      userId: user.userId,
      username: user.username,
      firstName: user.firstName,
      lastName: user.lastName,
      lastSeenAt: new Date().toISOString(),
    };
    const entries = Object.entries(this.vault.telegramUsers);
    if (entries.length > 1000) {
      entries.sort((a, b) => b[1].lastSeenAt.localeCompare(a[1].lastSeenAt));
      this.vault.telegramUsers = Object.fromEntries(entries.slice(0, 1000));
    }
    this.schedulePersist();
  }

  public listTelegramUsers(): TelegramKnownUser[] {
    return Object.values(this.vault.telegramUsers || {});
  }

  public isVaultEmptyForRestore(): boolean {
    const ps = this.vault.providerSecrets;
    const hasProviderSecrets = Boolean(
      ps?.encryptedTheresavApiKey ||
        ps?.encryptedYtBackendSecret ||
        ps?.encryptedDefaultRobloxApiKey ||
        ps?.encryptedTelegramBotToken,
    );
    return (
      Object.keys(this.vault.users).length === 0 &&
      Object.keys(this.vault.vipUsers).length === 0 &&
      Object.keys(this.vault.adminUsers || {}).length === 0 &&
      this.vault.bannedPhones.length === 0 &&
      this.vault.history.length === 0 &&
      this.vault.library.length === 0 &&
      this.vault.queues.length === 0 &&
      Object.keys(this.vault.dailyUsage).length === 0 &&
      !hasProviderSecrets &&
      !this.hasBaileysCreds()
    );
  }

  private getCompactBaileysAuth(): Record<string, string> {
    if (!this.hasBaileysCreds()) {
      return {};
    }
    const essential: Record<string, string> = {};
    const keys = Object.keys(this.vault.baileysAuth);
    // Prioritize critical creds & sync keys first
    const priorityOrder = (k: string): number => {
      if (k === 'creds.json') return 0;
      if (k.startsWith('app-state-sync-')) return 1;
      if (k.startsWith('lid-mapping-')) return 2;
      if (k.startsWith('device-list-')) return 3;
      if (k.startsWith('session-')) return 4;
      if (k.startsWith('sender-key-')) return 5;
      return 6;
    };
    keys.sort((a, b) => priorityOrder(a) - priorityOrder(b));

    let approxBytes = 0;
    for (const k of keys) {
      const val = this.vault.baileysAuth[k];
      if (typeof val !== 'string') continue;
      if (approxBytes + val.length > 75_000 && priorityOrder(k) >= 4) {
        continue;
      }
      essential[k] = val;
      approxBytes += val.length;
    }
    return essential;
  }

  public exportVaultStateForCloudChunks(): { encryptedPayload: string; checksum: string } {
    const compactPayload = {
      v: 1,
      baileysAuth: this.getCompactBaileysAuth(),
      dailyUsage: this.vault.dailyUsage,
      bonusLimits: this.vault.bonusLimits || {},
      antiSpam: this.getAntiSpamConfig(),
      adminUsers: this.vault.adminUsers || {},
      providerSecrets: this.vault.providerSecrets || {},
      telegramGroups: this.vault.telegramGroups || {},
      telegramUsers: this.vault.telegramUsers || {},
      sessionMeta: this.vault.sessionMeta,
      settingsExtras: {
        xyloServers: this.vault.settings.xyloServers || '',
        ytBackendUrl: this.vault.settings.ytBackendUrl || '',
        ucCloudUrl: this.vault.settings.ucCloudUrl || '',
        telegramOwnerIds: this.vault.settings.telegramOwnerIds || '',
        telegramAutoStart: this.vault.settings.telegramAutoStart !== false,
        prayerEnabled: this.vault.settings.prayerEnabled !== false,
        prayerCityId: this.vault.settings.prayerCityId || '1301',
        prayerCityName: this.vault.settings.prayerCityName || 'KOTA JAKARTA',
        prayerTimezone: this.vault.settings.prayerTimezone || 'Asia/Jakarta',
        prayerTarget: this.vault.settings.prayerTarget || 'groups',
        prayerMutedJids: Array.isArray(this.vault.settings.prayerMutedJids)
          ? this.vault.settings.prayerMutedJids
          : [],
      },
    };
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(compactPayload), 'utf8'));
    const encryptedPayload = encryptSecret(gz.toString('base64'));
    const checksum = crypto.createHash('sha256').update(gz).digest('hex');
    return { encryptedPayload, checksum };
  }

  public importVaultStateFromCloudPayload(encryptedPayload: string): number {
    if (!encryptedPayload || typeof encryptedPayload !== 'string') return 0;
    const base64Gz = decryptSecret(encryptedPayload);
    const jsonStr = zlib.gunzipSync(Buffer.from(base64Gz, 'base64')).toString('utf8');
    const parsed = JSON.parse(jsonStr) as {
      baileysAuth?: Record<string, string>;
      dailyUsage?: Record<string, DailyQuotaUsage>;
      bonusLimits?: Record<string, number>;
      antiSpam?: Partial<AntiSpamConfig>;
      adminUsers?: Record<string, BotAdminRecord>;
      providerSecrets?: PersistedVault['providerSecrets'];
      telegramGroups?: Record<string, TelegramKnownGroup>;
      telegramUsers?: Record<string, TelegramKnownUser>;
      sessionMeta?: PersistedVault['sessionMeta'];
      settingsExtras?: {
        xyloServers?: string;
        ytBackendUrl?: string;
        ucCloudUrl?: string;
        telegramOwnerIds?: string;
        telegramAutoStart?: boolean;
        prayerEnabled?: boolean;
        prayerCityId?: string;
        prayerCityName?: string;
        prayerTimezone?: 'Asia/Jakarta' | 'Asia/Makassar' | 'Asia/Jayapura';
        prayerTarget?: 'groups' | 'all';
        prayerMutedJids?: string[];
      };
    };

    let restored = 0;
    if (
      parsed.baileysAuth &&
      typeof parsed.baileysAuth === 'object' &&
      this.isBaileysCredsRegistered(parsed.baileysAuth['creds.json'])
    ) {
      for (const [k, v] of Object.entries(parsed.baileysAuth)) {
        if (typeof v === 'string' && !this.vault.baileysAuth[k]) {
          this.vault.baileysAuth[k] = v;
          restored += 1;
        }
      }
    }
    if (parsed.dailyUsage && typeof parsed.dailyUsage === 'object') {
      for (const [k, v] of Object.entries(parsed.dailyUsage)) {
        if (v && !this.vault.dailyUsage[k]) {
          this.vault.dailyUsage[k] = v;
          restored += 1;
        }
      }
    }
    if (parsed.bonusLimits && typeof parsed.bonusLimits === 'object') {
      this.vault.bonusLimits = this.vault.bonusLimits || {};
      for (const [k, v] of Object.entries(parsed.bonusLimits)) {
        const clean = normalizeWaPhone(k);
        const amount = Math.max(0, Math.trunc(Number(v) || 0));
        if (clean && amount > 0 && !this.vault.bonusLimits[clean]) {
          this.vault.bonusLimits[clean] = amount;
          restored += 1;
        }
      }
    }
    if (parsed.antiSpam && typeof parsed.antiSpam === 'object') {
      this.vault.antiSpam = {
        ...DEFAULT_ANTI_SPAM_CONFIG,
        ...(this.vault.antiSpam || {}),
        ...parsed.antiSpam,
      };
    }
    if (parsed.adminUsers && typeof parsed.adminUsers === 'object') {
      this.vault.adminUsers = this.vault.adminUsers || {};
      for (const [k, v] of Object.entries(parsed.adminUsers)) {
        const clean = normalizeWaPhone(k || v?.waPhone || '');
        if (clean && v && !this.vault.adminUsers[clean]) {
          this.vault.adminUsers[clean] = {
            waPhone: clean,
            addedBy: v.addedBy || OWNER_PHONE,
            createdAt: v.createdAt || new Date().toISOString(),
          };
          restored += 1;
        }
      }
    }
    if (parsed.telegramGroups && typeof parsed.telegramGroups === 'object') {
      for (const [k, v] of Object.entries(parsed.telegramGroups)) {
        if (v && !this.vault.telegramGroups[k]) {
          this.vault.telegramGroups[k] = v;
          restored += 1;
        }
      }
    }
    if (parsed.telegramUsers && typeof parsed.telegramUsers === 'object') {
      for (const [k, v] of Object.entries(parsed.telegramUsers)) {
        if (v && !this.vault.telegramUsers[k]) {
          this.vault.telegramUsers[k] = v;
          restored += 1;
        }
      }
    }
    if (parsed.providerSecrets && typeof parsed.providerSecrets === 'object') {
      const mergedSecrets: ProviderSecretsVault = {
        ...parsed.providerSecrets,
        ...(this.vault.providerSecrets || {}),
      };
      if (
        JSON.stringify(mergedSecrets) !== JSON.stringify(this.vault.providerSecrets || {})
      ) {
        this.vault.providerSecrets = mergedSecrets;
        restored += 1;
      }
    }
    if (parsed.sessionMeta?.phoneNumber && !this.vault.sessionMeta.phoneNumber) {
      this.vault.sessionMeta.phoneNumber = parsed.sessionMeta.phoneNumber;
      this.sessionInfo.phoneNumber = parsed.sessionMeta.phoneNumber;
      restored += 1;
    }
    if (
      parsed.settingsExtras?.xyloServers &&
      parsed.settingsExtras.xyloServers !== this.vault.settings.xyloServers
    ) {
      this.vault.settings.xyloServers = parsed.settingsExtras.xyloServers;
      restored += 1;
    }
    if (parsed.settingsExtras?.ytBackendUrl && !this.vault.settings.ytBackendUrl) {
      this.vault.settings.ytBackendUrl = parsed.settingsExtras.ytBackendUrl;
      restored += 1;
    }
    if (parsed.settingsExtras?.ucCloudUrl && !this.vault.settings.ucCloudUrl) {
      this.vault.settings.ucCloudUrl = parsed.settingsExtras.ucCloudUrl;
      restored += 1;
    }
    if (parsed.settingsExtras?.telegramOwnerIds && !this.vault.settings.telegramOwnerIds) {
      this.vault.settings.telegramOwnerIds = parsed.settingsExtras.telegramOwnerIds;
      restored += 1;
    }
    if (typeof parsed.settingsExtras?.telegramAutoStart === 'boolean') {
      this.vault.settings.telegramAutoStart = parsed.settingsExtras.telegramAutoStart;
    }
    if (typeof parsed.settingsExtras?.prayerEnabled === 'boolean') {
      this.vault.settings.prayerEnabled = parsed.settingsExtras.prayerEnabled;
    }
    if (parsed.settingsExtras?.prayerCityId) {
      this.vault.settings.prayerCityId = parsed.settingsExtras.prayerCityId;
      if (parsed.settingsExtras.prayerCityName) {
        this.vault.settings.prayerCityName = parsed.settingsExtras.prayerCityName;
      }
    }
    if (parsed.settingsExtras?.prayerTimezone) {
      this.vault.settings.prayerTimezone = parsed.settingsExtras.prayerTimezone;
    }
    if (parsed.settingsExtras?.prayerTarget) {
      this.vault.settings.prayerTarget = parsed.settingsExtras.prayerTarget;
    }
    if (Array.isArray(parsed.settingsExtras?.prayerMutedJids)) {
      this.vault.settings.prayerMutedJids = parsed.settingsExtras.prayerMutedJids;
    }

    if (restored > 0) {
      this.persistNow();
      this.broadcast('state', this.getDashboardSnapshot());
    }
    return restored;
  }

  public exportFullEncryptedSnapshot(): {
    isEmpty: boolean;
    encryptedSnapshot: string;
    updatedAt: string;
  } {
    const payload: Partial<PersistedVault> = {
      users: this.vault.users,
      vipUsers: this.vault.vipUsers,
      adminUsers: this.vault.adminUsers || {},
      bannedPhones: this.vault.bannedPhones,
      dailyUsage: this.vault.dailyUsage,
      bonusLimits: this.vault.bonusLimits || {},
      antiSpam: this.getAntiSpamConfig(),
      queues: this.vault.queues.slice(0, 150),
      history: this.vault.history.slice(0, 300),
      library: this.vault.library.slice(0, 300),
      logs: this.vault.logs.slice(0, 150),
      settings: this.vault.settings,
      baileysAuth: this.getCompactBaileysAuth(),
      telegramGroups: this.vault.telegramGroups,
      telegramUsers: this.vault.telegramUsers,
      providerSecrets: this.vault.providerSecrets,
      sessionMeta: this.vault.sessionMeta,
    };
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
    return {
      isEmpty: this.isVaultEmptyForRestore(),
      encryptedSnapshot: encryptSecret(gz.toString('base64')),
      updatedAt: new Date().toISOString(),
    };
  }

  public importFullEncryptedSnapshot(encryptedSnapshot: string): number {
    if (!encryptedSnapshot || typeof encryptedSnapshot !== 'string') return 0;
    const base64Gz = decryptSecret(encryptedSnapshot);
    const jsonStr = zlib.gunzipSync(Buffer.from(base64Gz, 'base64')).toString('utf8');
    const parsed = JSON.parse(jsonStr) as Partial<PersistedVault>;
    const wasEmpty = this.isVaultEmptyForRestore();

    let count = this.restoreFromFirebaseBackup({
      users: parsed.users ? Object.values(parsed.users) : [],
      vipUsers: parsed.vipUsers ? Object.values(parsed.vipUsers) : [],
      bannedPhones: parsed.bannedPhones || [],
      history: parsed.history || [],
      library: parsed.library || [],
      settings: parsed.settings,
      applySettings: wasEmpty,
    });

    if (Array.isArray(parsed.queues)) {
      for (const q of parsed.queues) {
        if (q?.id && !this.vault.queues.some((x) => x.id === q.id)) {
          this.vault.queues.push(q);
          count += 1;
        }
      }
      this.vault.queues = this.vault.queues.slice(0, 200);
    }

    if (Array.isArray(parsed.logs)) {
      for (const l of parsed.logs) {
        if (l?.id && !this.vault.logs.some((x) => x.id === l.id)) {
          this.vault.logs.push(l);
          count += 1;
        }
      }
      this.vault.logs = this.vault.logs.slice(0, 250);
    }

    if (
      parsed.baileysAuth &&
      typeof parsed.baileysAuth === 'object' &&
      this.isBaileysCredsRegistered(parsed.baileysAuth['creds.json'])
    ) {
      for (const [k, v] of Object.entries(parsed.baileysAuth)) {
        if (typeof v === 'string' && !this.vault.baileysAuth[k]) {
          this.vault.baileysAuth[k] = v;
          count += 1;
        }
      }
    }
    if (parsed.dailyUsage && typeof parsed.dailyUsage === 'object') {
      for (const [k, v] of Object.entries(parsed.dailyUsage)) {
        if (v && !this.vault.dailyUsage[k]) {
          this.vault.dailyUsage[k] = v;
          count += 1;
        }
      }
    }
    if (parsed.bonusLimits && typeof parsed.bonusLimits === 'object') {
      this.vault.bonusLimits = this.vault.bonusLimits || {};
      for (const [k, v] of Object.entries(parsed.bonusLimits)) {
        const clean = normalizeWaPhone(k);
        const amount = Math.max(0, Math.trunc(Number(v) || 0));
        if (clean && amount > 0 && !this.vault.bonusLimits[clean]) {
          this.vault.bonusLimits[clean] = amount;
          count += 1;
        }
      }
    }
    if (parsed.antiSpam && typeof parsed.antiSpam === 'object') {
      this.vault.antiSpam = {
        ...DEFAULT_ANTI_SPAM_CONFIG,
        ...(this.vault.antiSpam || {}),
        ...parsed.antiSpam,
      };
    }
    if (parsed.adminUsers && typeof parsed.adminUsers === 'object') {
      this.vault.adminUsers = this.vault.adminUsers || {};
      for (const [k, v] of Object.entries(parsed.adminUsers)) {
        const clean = normalizeWaPhone(k || v?.waPhone || '');
        if (clean && v && !this.vault.adminUsers[clean]) {
          this.vault.adminUsers[clean] = {
            waPhone: clean,
            addedBy: v.addedBy || OWNER_PHONE,
            createdAt: v.createdAt || new Date().toISOString(),
          };
          count += 1;
        }
      }
    }
    if (parsed.telegramGroups && typeof parsed.telegramGroups === 'object') {
      for (const [k, v] of Object.entries(parsed.telegramGroups)) {
        if (v && !this.vault.telegramGroups[k]) {
          this.vault.telegramGroups[k] = v;
          count += 1;
        }
      }
    }
    if (parsed.telegramUsers && typeof parsed.telegramUsers === 'object') {
      for (const [k, v] of Object.entries(parsed.telegramUsers)) {
        if (v && !this.vault.telegramUsers[k]) {
          this.vault.telegramUsers[k] = v;
          count += 1;
        }
      }
    }
    if (parsed.providerSecrets && typeof parsed.providerSecrets === 'object') {
      const mergedSecrets: ProviderSecretsVault = {
        ...parsed.providerSecrets,
        ...(this.vault.providerSecrets || {}),
      };
      if (
        JSON.stringify(mergedSecrets) !== JSON.stringify(this.vault.providerSecrets || {})
      ) {
        this.vault.providerSecrets = mergedSecrets;
        count += 1;
      }
    }
    if (parsed.sessionMeta?.phoneNumber && !this.vault.sessionMeta.phoneNumber) {
      this.vault.sessionMeta.phoneNumber = parsed.sessionMeta.phoneNumber;
      this.sessionInfo.phoneNumber = parsed.sessionMeta.phoneNumber;
      count += 1;
    }

    if (count > 0) {
      this.persistNow();
      this.broadcast('state', this.getDashboardSnapshot());
    }
    return count;
  }

  public upsertUser(user: WhatsappUserRecord): WhatsappUserRecord {
    this.vault.users[user.waPhone] = user;
    this.persistNow();
    firestoreMirror.syncUser(user);
    this.broadcast('state', this.getDashboardSnapshot());
    return user;
  }

  public getUserByPhone(waPhone: string): WhatsappUserRecord | undefined {
    return this.vault.users[waPhone];
  }

  public removeUser(waPhone: string): boolean {
    if (!this.vault.users[waPhone]) return false;
    delete this.vault.users[waPhone];
    this.persistNow();
    firestoreMirror.deleteUser(waPhone);
    this.broadcast('state', this.getDashboardSnapshot());
    return true;
  }

  public listUsers(): WhatsappUserRecord[] {
    return Object.values(this.vault.users).map((u) => ({
      ...u,
      encryptedApiKey: '[ENCRYPTED]',
    }));
  }

  public getRawUsersForSync(): WhatsappUserRecord[] {
    return Object.values(this.vault.users);
  }

  public upsertQueueItem(item: UploadQueueItem): UploadQueueItem {
    const idx = this.vault.queues.findIndex((q) => q.id === item.id);
    if (idx >= 0) {
      this.vault.queues[idx] = item;
    } else {
      this.vault.queues.unshift(item);
      if (this.vault.queues.length > 200) {
        this.vault.queues = this.vault.queues.slice(0, 200);
      }
    }
    if (
      item.status === 'WAITING' ||
      item.status === 'ROBLOX PROCESSING' ||
      item.status === 'SUCCESS' ||
      item.status === 'FAILED'
    ) {
      this.persistNow();
    } else {
      this.schedulePersist();
    }
    this.broadcast('queue', item);
    return item;
  }

  public getQueueItems(): UploadQueueItem[] {
    return this.vault.queues;
  }

  public getActiveBatchForUser(waPhone: string): UploadQueueItem[] {
    return this.vault.queues.filter(
      (q) =>
        q.waPhone === waPhone &&
        q.status !== 'SUCCESS' &&
        q.status !== 'FAILED',
    );
  }

  public getUnfinishedRobloxOperations(): UploadQueueItem[] {
    return this.vault.queues.filter(
      (q) => q.status === 'ROBLOX PROCESSING' && Boolean(q.operationPath),
    );
  }

  public addHistoryItem(item: UploadHistoryItem): UploadHistoryItem {
    const idx = this.vault.history.findIndex((h) => h.id === item.id);
    if (idx >= 0) {
      this.vault.history[idx] = item;
    } else {
      this.vault.history.unshift(item);
      if (this.vault.history.length > 500) {
        this.vault.history = this.vault.history.slice(0, 500);
      }
    }
    this.persistNow();
    firestoreMirror.syncHistory(item);
    this.broadcast('history', item);
    return item;
  }

  public getHistory(waPhone?: string): UploadHistoryItem[] {
    if (waPhone) {
      return this.vault.history.filter((h) => h.waPhone === waPhone);
    }
    return this.vault.history;
  }

  public addLibraryItem(item: MusicLibraryItem): MusicLibraryItem {
    const exists = this.vault.library.find(
      (l) => l.waPhone === item.waPhone && l.assetId === item.assetId,
    );
    if (!exists) {
      this.vault.library.unshift(item);
      if (this.vault.library.length > 500) {
        this.vault.library = this.vault.library.slice(0, 500);
      }
      this.persistNow();
      firestoreMirror.syncLibrary(item);
      this.broadcast('library', item);
    }
    return item;
  }

  public getLibrary(waPhone?: string): MusicLibraryItem[] {
    if (waPhone) {
      return this.vault.library.filter((l) => l.waPhone === waPhone);
    }
    return this.vault.library;
  }

  private getExplicitTheresavApiKey(): string {
    const envVal = process.env.THERESAV_API_KEY?.trim();
    if (envVal) return envVal;
    const enc = this.vault.providerSecrets?.encryptedTheresavApiKey;
    if (enc) {
      try {
        return decryptSecret(enc);
      } catch {
        return '';
      }
    }
    return '';
  }

  public getTheresavApiKey(): string {
    return this.getExplicitTheresavApiKey() || 'U8LwW';
  }

  public getYtBackendSecret(): string {
    const envVal = process.env.YT_BACKEND_SECRET?.trim();
    if (envVal) return envVal;
    const enc = this.vault.providerSecrets?.encryptedYtBackendSecret;
    if (enc) {
      try {
        return decryptSecret(enc);
      } catch {
        return '';
      }
    }
    return '';
  }

  public getDefaultRobloxApiKey(): string {
    const envVal = process.env.ROBLOX_API_KEY?.trim();
    if (envVal) return envVal;
    const enc = this.vault.providerSecrets?.encryptedDefaultRobloxApiKey;
    if (enc) {
      try {
        return decryptSecret(enc);
      } catch {
        return '';
      }
    }
    return '';
  }

  public getUcCloudCookie(): string {
    const envVal = process.env.UC_CLOUD_COOKIE?.trim();
    if (envVal) return envVal;
    const enc = this.vault.providerSecrets?.encryptedUcCloudCookie;
    if (enc) {
      try {
        return decryptSecret(enc);
      } catch {
        return '';
      }
    }
    return '';
  }

  public getUcCloudApiUrl(): string {
    return (this.vault.settings.ucCloudUrl || process.env.UC_CLOUD_API_URL || '').trim();
  }

  public setProviderSecrets(secrets: {
    theresavApiKey?: string;
    ytBackendSecret?: string;
    defaultRobloxApiKey?: string;
    defaultRobloxUserId?: string;
    defaultRobloxUsername?: string;
    ucCloudCookie?: string;
    telegramBotToken?: string;
    telegramBotId?: string;
    telegramBotUsername?: string;
    telegramBotFirstName?: string;
    clearTheresavApiKey?: boolean;
    clearYtBackendSecret?: boolean;
    clearDefaultRobloxApiKey?: boolean;
    clearUcCloudCookie?: boolean;
    clearTelegramBotToken?: boolean;
  }): void {
    this.vault.providerSecrets = this.vault.providerSecrets || {};
    if (secrets.clearTheresavApiKey) {
      delete this.vault.providerSecrets.encryptedTheresavApiKey;
    } else if (secrets.theresavApiKey !== undefined) {
      this.vault.providerSecrets.encryptedTheresavApiKey = secrets.theresavApiKey.trim()
        ? encryptSecret(secrets.theresavApiKey.trim())
        : undefined;
    }

    if (secrets.clearYtBackendSecret) {
      delete this.vault.providerSecrets.encryptedYtBackendSecret;
    } else if (secrets.ytBackendSecret !== undefined) {
      this.vault.providerSecrets.encryptedYtBackendSecret = secrets.ytBackendSecret.trim()
        ? encryptSecret(secrets.ytBackendSecret.trim())
        : undefined;
    }

    if (secrets.clearDefaultRobloxApiKey) {
      delete this.vault.providerSecrets.encryptedDefaultRobloxApiKey;
      delete this.vault.providerSecrets.defaultRobloxKeyMasked;
      delete this.vault.providerSecrets.defaultRobloxUserId;
      delete this.vault.providerSecrets.defaultRobloxUsername;
    } else if (secrets.defaultRobloxApiKey !== undefined) {
      const cleanKey = secrets.defaultRobloxApiKey.trim();
      if (cleanKey) {
        this.vault.providerSecrets.encryptedDefaultRobloxApiKey = encryptSecret(cleanKey);
        this.vault.providerSecrets.defaultRobloxKeyMasked = maskApiKey(cleanKey);
      }
    }

    if (secrets.clearUcCloudCookie) {
      delete this.vault.providerSecrets.encryptedUcCloudCookie;
    } else if (secrets.ucCloudCookie !== undefined) {
      const cleanCookie = secrets.ucCloudCookie.trim();
      this.vault.providerSecrets.encryptedUcCloudCookie = cleanCookie
        ? encryptSecret(cleanCookie)
        : undefined;
    }

    if (secrets.clearTelegramBotToken) {
      delete this.vault.providerSecrets.encryptedTelegramBotToken;
      delete this.vault.providerSecrets.telegramTokenMasked;
      delete this.vault.providerSecrets.telegramBotId;
      delete this.vault.providerSecrets.telegramBotUsername;
      delete this.vault.providerSecrets.telegramBotFirstName;
    } else if (secrets.telegramBotToken !== undefined) {
      const cleanTg = secrets.telegramBotToken.trim();
      if (cleanTg) {
        this.vault.providerSecrets.encryptedTelegramBotToken = encryptSecret(cleanTg);
        this.vault.providerSecrets.telegramTokenMasked = maskApiKey(cleanTg);
      }
    }

    if (secrets.telegramBotId !== undefined) {
      this.vault.providerSecrets.telegramBotId = secrets.telegramBotId.trim() || undefined;
    }
    if (secrets.telegramBotUsername !== undefined) {
      this.vault.providerSecrets.telegramBotUsername = secrets.telegramBotUsername.trim() || undefined;
    }
    if (secrets.telegramBotFirstName !== undefined) {
      this.vault.providerSecrets.telegramBotFirstName =
        secrets.telegramBotFirstName.trim() || undefined;
    }

    if (secrets.defaultRobloxUserId !== undefined) {
      this.vault.providerSecrets.defaultRobloxUserId = secrets.defaultRobloxUserId.trim() || undefined;
    }
    if (secrets.defaultRobloxUsername !== undefined) {
      this.vault.providerSecrets.defaultRobloxUsername = secrets.defaultRobloxUsername.trim() || undefined;
    }

    this.persistNow();
    firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
    this.broadcast('settings', this.getSettings());
    this.broadcast('telegram', this.getTelegramSessionInfo());
  }

  public getSettings(): AppSettings {
    const explicitTheresav = this.getExplicitTheresavApiKey();
    const ytSecret = this.getYtBackendSecret();
    const defaultRobloxKey = this.getDefaultRobloxApiKey();
    const ucCloudCookie = this.getUcCloudCookie();
    const tgToken = this.getTelegramBotToken();
    return {
      ...this.vault.settings,
      hasTheresavApiKey: Boolean(explicitTheresav),
      theresavKeyMasked: explicitTheresav ? maskApiKey(explicitTheresav) : 'U8...wW (default)',
      hasYtBackendSecret: Boolean(ytSecret),
      ytBackendSecretMasked: ytSecret ? maskApiKey(ytSecret) : undefined,
      hasDefaultRobloxApiKey: Boolean(defaultRobloxKey),
      defaultRobloxKeyMasked:
        this.vault.providerSecrets?.defaultRobloxKeyMasked ||
        (defaultRobloxKey ? maskApiKey(defaultRobloxKey) : undefined),
      defaultRobloxUsername: this.vault.providerSecrets?.defaultRobloxUsername,
      defaultRobloxUserId: this.vault.providerSecrets?.defaultRobloxUserId,
      hasUcCloudCookie: Boolean(ucCloudCookie),
      ucCloudCookieMasked: ucCloudCookie ? maskApiKey(ucCloudCookie) : undefined,
      ucCloudUrl: this.getUcCloudApiUrl(),
      hasTelegramBotToken: Boolean(tgToken),
      telegramBotTokenMasked: tgToken ? maskApiKey(tgToken) : undefined,
      telegramBotUsername:
        this.telegramSessionInfo.botUsername || this.vault.providerSecrets?.telegramBotUsername,
      telegramOwnerIds: this.vault.settings.telegramOwnerIds ?? process.env.TELEGRAM_OWNER_ID ?? '',
      telegramAutoStart: this.vault.settings.telegramAutoStart !== false,
    };
  }

  public updateSettings(patch: Partial<AppSettings>): AppSettings {
    this.vault.settings = {
      ...this.vault.settings,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.persistNow();
    const current = this.getSettings();
    firestoreMirror.syncSettings(current);
    firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
    this.broadcast('settings', current);
    if (patch.telegramOwnerIds !== undefined || patch.telegramAutoStart !== undefined) {
      this.broadcast('telegram', this.getTelegramSessionInfo());
    }
    return current;
  }

  public getLastPrayerSentKey(): string {
    return this.vault.sessionMeta.lastPrayerSentKey || '';
  }

  public setLastPrayerSentKey(key: string): void {
    this.vault.sessionMeta.lastPrayerSentKey = key;
    this.schedulePersist();
  }

  public getServerStorageStatus(): ServerStorageStatus {
    let vaultFileExists = false;
    let backupFileExists = false;
    let vaultSizeBytes = 0;
    let recentMediaCacheExists = false;
    let fileLastModified: string | null = null;

    try {
      if (fs.existsSync(VAULT_FILE)) {
        const st = fs.statSync(VAULT_FILE);
        vaultFileExists = true;
        vaultSizeBytes = st.size;
        fileLastModified = st.mtime.toISOString();
      }
      backupFileExists = fs.existsSync(VAULT_BACKUP_FILE);
      recentMediaCacheExists = fs.existsSync(RECENT_MEDIA_CACHE_FILE);
    } catch {
      // ignore stat read error
    }

    const providerKeysSaved: string[] = [];
    if (this.getExplicitTheresavApiKey()) providerKeysSaved.push('Theresav API Key');
    if (this.getYtBackendSecret()) providerKeysSaved.push('YT Backend Secret');
    if (this.getDefaultRobloxApiKey()) providerKeysSaved.push('Default Roblox API Key');
    if (this.getUcCloudCookie()) providerKeysSaved.push('UC Cloud Cookie');
    if (this.getTelegramBotToken()) providerKeysSaved.push('Telegram Bot Token');

    const usersWithApiKey = Object.values(this.vault.users).filter(
      (u) => Boolean(u.encryptedApiKey && u.encryptedApiKey !== '[ENCRYPTED]'),
    ).length;

    return {
      storageDir: STORE_DIR,
      vaultFileExists,
      backupFileExists,
      vaultSizeBytes,
      recentMediaCacheExists,
      lastSavedAt: this.vault.lastSavedAt || fileLastModified,
      counts: {
        usersWithApiKey,
        vipUsers: Object.keys(this.vault.vipUsers).length,
        adminUsers: Object.keys(this.vault.adminUsers || {}).length,
        bannedPhones: this.vault.bannedPhones.length,
        baileysAuthKeys: Object.keys(this.vault.baileysAuth).length,
        baileysCredsSaved: this.hasBaileysCreds(),
        telegramCredsSaved: Boolean(this.getTelegramBotToken()),
        telegramGroups: Object.keys(this.vault.telegramGroups || {}).length,
        telegramUsers: Object.keys(this.vault.telegramUsers || {}).length,
        history: this.vault.history.length,
        library: this.vault.library.length,
        queues: this.vault.queues.length,
        dailyUsageRecords: Object.keys(this.vault.dailyUsage).length,
        logs: this.vault.logs.length,
        providerKeysSaved,
      },
    };
  }

  public setPendingBatch(waPhone: string, batch: PendingBatchSession): void {
    this.pendingBatches.set(waPhone, batch);
  }

  public getPendingBatch(waPhone: string): PendingBatchSession | undefined {
    return this.pendingBatches.get(waPhone);
  }

  public clearPendingBatch(waPhone: string): void {
    this.pendingBatches.delete(waPhone);
  }

  public isOwner(waPhone: string): boolean {
    const clean = normalizeWaPhone(waPhone);
    if (!clean) return false;
    const envOwner = normalizeWaPhone(process.env.ADMIN_PHONE || '');
    if (clean === OWNER_PHONE || (Boolean(envOwner) && clean === envOwner)) {
      return true;
    }
    return this.getTelegramOwnerIds().includes(clean);
  }

  public isVip(waPhone: string): boolean {
    const clean = normalizeWaPhone(waPhone);
    if (!clean) return false;
    const rec = this.vault.vipUsers[clean];
    if (!rec) return false;
    if (rec.expiresAt && rec.expiresAt.trim()) {
      const expMs = new Date(rec.expiresAt).getTime();
      if (!Number.isNaN(expMs) && expMs <= Date.now()) {
        delete this.vault.vipUsers[clean];
        this.persistNow();
        firestoreMirror.deleteVip(clean);
        return false;
      }
    }
    return true;
  }

  public addVip(waPhone: string, days?: number | null, addedBy = OWNER_PHONE): VipUserRecord {
    const clean = normalizeWaPhone(waPhone);
    if (!clean || clean.length < 7) {
      throw new Error('Nomor WhatsApp target tidak valid');
    }
    const now = new Date();
    const expiresAt =
      days && days > 0 ? new Date(now.getTime() + days * 86_400_000).toISOString() : null;
    const rec: VipUserRecord = {
      waPhone: clean,
      addedBy,
      expiresAt,
      createdAt: now.toISOString(),
    };
    this.vault.vipUsers[clean] = rec;
    this.persistNow();
    firestoreMirror.syncVip(rec);
    this.broadcast('state', this.getDashboardSnapshot());
    return rec;
  }

  public addVipBatch(
    rawPhones: string[],
    days?: number | null,
    addedBy = OWNER_PHONE,
    maxBatch = 100,
  ): {
    added: VipUserRecord[];
    invalid: string[];
    skippedOverflow: number;
  } {
    const cap = Math.min(100, Math.max(1, Math.trunc(maxBatch)));
    const uniqueClean = new Set<string>();
    const invalid: string[] = [];

    for (const raw of rawPhones) {
      const trimmed = String(raw || '').trim();
      if (!trimmed) continue;
      const clean = normalizeWaPhone(trimmed);
      if (!clean || clean.length < 7 || clean.length > 20) {
        invalid.push(trimmed);
        continue;
      }
      uniqueClean.add(clean);
    }

    const allValid = Array.from(uniqueClean);
    const skippedOverflow = Math.max(0, allValid.length - cap);
    const targetPhones = allValid.slice(0, cap);
    if (targetPhones.length === 0) {
      throw new Error('Tidak ada nomor WhatsApp valid untuk ditambahkan ke VIP.');
    }

    const now = new Date();
    const createdIso = now.toISOString();
    const expiresAt =
      days && days > 0 ? new Date(now.getTime() + days * 86_400_000).toISOString() : null;

    const added: VipUserRecord[] = [];
    for (const clean of targetPhones) {
      const rec: VipUserRecord = {
        waPhone: clean,
        addedBy,
        expiresAt,
        createdAt: createdIso,
      };
      this.vault.vipUsers[clean] = rec;
      added.push(rec);
      firestoreMirror.syncVip(rec);
    }

    this.persistNow();
    this.broadcast('state', this.getDashboardSnapshot());
    return { added, invalid, skippedOverflow };
  }

  public removeVip(waPhone: string): boolean {
    const clean = normalizeWaPhone(waPhone);
    if (!this.vault.vipUsers[clean]) return false;
    delete this.vault.vipUsers[clean];
    this.persistNow();
    firestoreMirror.deleteVip(clean);
    this.broadcast('state', this.getDashboardSnapshot());
    return true;
  }

  public listVips(): VipUserRecord[] {
    const nowMs = Date.now();
    let changed = false;
    const active: VipUserRecord[] = [];
    for (const [phone, rec] of Object.entries(this.vault.vipUsers)) {
      if (rec.expiresAt && rec.expiresAt.trim()) {
        const expMs = new Date(rec.expiresAt).getTime();
        if (!Number.isNaN(expMs) && expMs <= nowMs) {
          delete this.vault.vipUsers[phone];
          firestoreMirror.deleteVip(phone);
          changed = true;
          continue;
        }
      }
      active.push(rec);
    }
    if (changed) this.persistNow();
    return active;
  }

  public isBotAdmin(waPhone: string): boolean {
    const clean = normalizeWaPhone(waPhone);
    if (!clean) return false;
    if (this.isOwner(clean)) return true;
    return Boolean(this.vault.adminUsers?.[clean]);
  }

  public addBotAdmin(waPhone: string, addedBy = OWNER_PHONE): BotAdminRecord {
    const clean = normalizeWaPhone(waPhone);
    if (!clean || clean.length < 6) {
      throw new Error('Nomor WhatsApp / ID target tidak valid');
    }
    this.vault.adminUsers = this.vault.adminUsers || {};
    const rec: BotAdminRecord = {
      waPhone: clean,
      addedBy,
      createdAt: this.vault.adminUsers[clean]?.createdAt || new Date().toISOString(),
    };
    this.vault.adminUsers[clean] = rec;
    this.persistNow();
    firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
    this.broadcast('state', this.getDashboardSnapshot());
    return rec;
  }

  public addBotAdminBatch(
    rawPhones: string[],
    addedBy = OWNER_PHONE,
    maxBatch = 100,
  ): {
    added: BotAdminRecord[];
    invalid: string[];
    skippedOverflow: number;
  } {
    const cap = Math.min(100, Math.max(1, Math.trunc(maxBatch)));
    const uniqueClean = new Set<string>();
    const invalid: string[] = [];

    for (const raw of rawPhones) {
      const trimmed = String(raw || '').trim();
      if (!trimmed) continue;
      const clean = normalizeWaPhone(trimmed);
      if (!clean || clean.length < 6 || clean.length > 20) {
        invalid.push(trimmed);
        continue;
      }
      uniqueClean.add(clean);
    }

    const allValid = Array.from(uniqueClean);
    const skippedOverflow = Math.max(0, allValid.length - cap);
    const targetPhones = allValid.slice(0, cap);
    if (targetPhones.length === 0) {
      throw new Error('Tidak ada nomor / ID valid untuk ditambahkan sebagai Admin.');
    }

    this.vault.adminUsers = this.vault.adminUsers || {};
    const nowIso = new Date().toISOString();
    const added: BotAdminRecord[] = [];
    for (const clean of targetPhones) {
      const rec: BotAdminRecord = {
        waPhone: clean,
        addedBy,
        createdAt: this.vault.adminUsers[clean]?.createdAt || nowIso,
      };
      this.vault.adminUsers[clean] = rec;
      added.push(rec);
    }

    this.persistNow();
    firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
    this.broadcast('state', this.getDashboardSnapshot());
    return { added, invalid, skippedOverflow };
  }

  public removeBotAdmin(waPhone: string): boolean {
    const clean = normalizeWaPhone(waPhone);
    if (!this.vault.adminUsers?.[clean]) return false;
    delete this.vault.adminUsers[clean];
    this.persistNow();
    firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
    this.broadcast('state', this.getDashboardSnapshot());
    return true;
  }

  public listBotAdmins(): BotAdminRecord[] {
    return Object.values(this.vault.adminUsers || {});
  }

  public isBanned(waPhone: string): boolean {
    const clean = normalizeWaPhone(waPhone);
    if (!clean || this.isOwner(clean)) return false;
    return this.vault.bannedPhones.includes(clean);
  }

  public banUser(waPhone: string): boolean {
    const clean = normalizeWaPhone(waPhone);
    if (!clean || this.isOwner(clean)) return false;
    if (!this.vault.bannedPhones.includes(clean)) {
      this.vault.bannedPhones.push(clean);
      this.persistNow();
      firestoreMirror.syncBan(clean);
      this.broadcast('state', this.getDashboardSnapshot());
      return true;
    }
    return false;
  }

  public unbanUser(waPhone: string): boolean {
    const clean = normalizeWaPhone(waPhone);
    const idx = this.vault.bannedPhones.indexOf(clean);
    if (idx < 0) return false;
    this.vault.bannedPhones.splice(idx, 1);
    this.persistNow();
    firestoreMirror.deleteBan(clean);
    this.broadcast('state', this.getDashboardSnapshot());
    return true;
  }

  public listBanned(): string[] {
    return [...this.vault.bannedPhones];
  }

  public setBotMode(mode: BotMode): AppSettings {
    return this.updateSettings({ botMode: mode });
  }

  public getQuotaStatus(waPhone: string): {
    isOwner: boolean;
    isVip: boolean;
    unlimited: boolean;
    used: number;
    limit: number;
    dailyRemaining: number;
    bonusRemaining: number;
    remaining: number;
    date: string;
  } {
    const clean = normalizeWaPhone(waPhone);
    const owner = this.isOwner(clean);
    const vip = this.isVip(clean);
    const unlimited = owner || vip;
    const limit = this.vault.settings.freeDailyLimit ?? 10;
    const date = getJakartaDateKey();
    const rec = this.vault.dailyUsage[clean];
    const used = rec && rec.date === date ? rec.count : 0;
    const dailyRemaining = unlimited ? Number.POSITIVE_INFINITY : Math.max(0, limit - used);
    const bonusRemaining = unlimited
      ? 0
      : Math.max(0, Math.trunc(Number(this.vault.bonusLimits?.[clean] || 0)));
    const remaining = unlimited ? Number.POSITIVE_INFINITY : dailyRemaining + bonusRemaining;
    return {
      isOwner: owner,
      isVip: vip,
      unlimited,
      used,
      limit,
      dailyRemaining,
      bonusRemaining,
      remaining,
      date,
    };
  }

  public consumeDailyQuota(waPhone: string, count: number): {
    allowed: boolean;
    status: {
      isOwner: boolean;
      isVip: boolean;
      unlimited: boolean;
      used: number;
      limit: number;
      dailyRemaining: number;
      bonusRemaining: number;
      remaining: number;
      date: string;
    };
  } {
    const clean = normalizeWaPhone(waPhone);
    const status = this.getQuotaStatus(clean);
    if (status.unlimited) {
      return { allowed: true, status };
    }
    if (count > status.remaining) {
      return { allowed: false, status };
    }

    const useFromDaily = Math.min(count, status.dailyRemaining);
    const useFromBonus = Math.max(0, count - useFromDaily);
    const nextUsed = status.used + useFromDaily;
    this.vault.dailyUsage[clean] = {
      date: status.date,
      count: nextUsed,
    };

    let nextBonus = status.bonusRemaining;
    if (useFromBonus > 0) {
      this.vault.bonusLimits = this.vault.bonusLimits || {};
      nextBonus = Math.max(0, status.bonusRemaining - useFromBonus);
      if (nextBonus > 0) {
        this.vault.bonusLimits[clean] = nextBonus;
      } else {
        delete this.vault.bonusLimits[clean];
      }
    }

    const nextDailyRemaining = Math.max(0, status.limit - nextUsed);
    this.persistNow();
    firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
    return {
      allowed: true,
      status: {
        ...status,
        used: nextUsed,
        dailyRemaining: nextDailyRemaining,
        bonusRemaining: nextBonus,
        remaining: nextDailyRemaining + nextBonus,
      },
    };
  }

  public refundDailyQuota(waPhone: string, count = 1): void {
    const clean = normalizeWaPhone(waPhone);
    if (!clean || this.isOwner(clean) || this.isVip(clean)) return;
    const date = getJakartaDateKey();
    const rec = this.vault.dailyUsage[clean];
    if (rec && rec.date === date && rec.count > 0) {
      rec.count = Math.max(0, rec.count - count);
      this.persistNow();
      firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
    }
  }

  public resetDailyQuota(waPhone: string): void {
    const clean = normalizeWaPhone(waPhone);
    if (!clean) return;
    delete this.vault.dailyUsage[clean];
    this.persistNow();
    firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
  }

  public addBonusLimit(waPhone: string, amount: number): { waPhone: string; added: number; totalBonus: number } {
    const clean = normalizeWaPhone(waPhone);
    if (!clean || clean.length < 6) {
      throw new Error('Nomor WhatsApp / ID target tidak valid.');
    }
    const delta = Math.trunc(Number(amount));
    if (!Number.isFinite(delta) || delta < 1 || delta > 10000) {
      throw new Error('Jumlah limit harus berupa angka 1 - 10000.');
    }
    this.vault.bonusLimits = this.vault.bonusLimits || {};
    const current = Math.max(0, Math.trunc(Number(this.vault.bonusLimits[clean] || 0)));
    const totalBonus = Math.min(100000, current + delta);
    this.vault.bonusLimits[clean] = totalBonus;
    this.persistNow();
    firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
    this.broadcast('state', this.getDashboardSnapshot());
    return { waPhone: clean, added: delta, totalBonus };
  }

  public addBonusLimitBatch(
    rawPhones: string[],
    amount: number,
    maxBatch = 100,
  ): {
    updated: Array<{ waPhone: string; added: number; totalBonus: number }>;
    invalid: string[];
    skippedOverflow: number;
  } {
    const delta = Math.trunc(Number(amount));
    if (!Number.isFinite(delta) || delta < 1 || delta > 10000) {
      throw new Error('Jumlah limit harus berupa angka 1 - 10000.');
    }
    const cap = Math.min(100, Math.max(1, Math.trunc(maxBatch)));
    const uniqueClean = new Set<string>();
    const invalid: string[] = [];

    for (const raw of rawPhones) {
      const trimmed = String(raw || '').trim();
      if (!trimmed) continue;
      const clean = normalizeWaPhone(trimmed);
      if (!clean || clean.length < 6 || clean.length > 20) {
        invalid.push(trimmed);
        continue;
      }
      uniqueClean.add(clean);
    }

    const allValid = Array.from(uniqueClean);
    const skippedOverflow = Math.max(0, allValid.length - cap);
    const targetPhones = allValid.slice(0, cap);
    if (targetPhones.length === 0) {
      throw new Error('Tidak ada nomor / ID valid untuk ditambahkan limit.');
    }

    this.vault.bonusLimits = this.vault.bonusLimits || {};
    const updated: Array<{ waPhone: string; added: number; totalBonus: number }> = [];
    for (const clean of targetPhones) {
      const current = Math.max(0, Math.trunc(Number(this.vault.bonusLimits[clean] || 0)));
      const totalBonus = Math.min(100000, current + delta);
      this.vault.bonusLimits[clean] = totalBonus;
      updated.push({ waPhone: clean, added: delta, totalBonus });
    }

    this.persistNow();
    firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
    this.broadcast('state', this.getDashboardSnapshot());
    return { updated, invalid, skippedOverflow };
  }

  public removeBonusLimit(waPhone: string, amount?: number): { waPhone: string; remainingBonus: number; removed: boolean } {
    const clean = normalizeWaPhone(waPhone);
    if (!clean) {
      throw new Error('Nomor target tidak valid.');
    }
    this.vault.bonusLimits = this.vault.bonusLimits || {};
    const current = Math.max(0, Math.trunc(Number(this.vault.bonusLimits[clean] || 0)));
    if (current <= 0) {
      return { waPhone: clean, remainingBonus: 0, removed: false };
    }
    const delta = amount !== undefined ? Math.trunc(Number(amount)) : current;
    const remainingBonus = !Number.isFinite(delta) || delta <= 0 || delta >= current ? 0 : current - delta;
    if (remainingBonus > 0) {
      this.vault.bonusLimits[clean] = remainingBonus;
    } else {
      delete this.vault.bonusLimits[clean];
    }
    this.persistNow();
    firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
    this.broadcast('state', this.getDashboardSnapshot());
    return { waPhone: clean, remainingBonus, removed: true };
  }

  public listBonusLimits(): BonusLimitRecord[] {
    return Object.entries(this.vault.bonusLimits || {})
      .map(([waPhone, bonus]) => ({ waPhone, bonus: Math.max(0, Math.trunc(Number(bonus) || 0)) }))
      .filter((entry) => entry.bonus > 0)
      .sort((a, b) => b.bonus - a.bonus);
  }

  public getAntiSpamConfig(): AntiSpamConfig {
    const raw = this.vault.antiSpam || DEFAULT_ANTI_SPAM_CONFIG;
    return {
      enabled: raw.enabled !== false,
      maxCommands: Math.min(20, Math.max(2, Math.trunc(Number(raw.maxCommands) || DEFAULT_ANTI_SPAM_CONFIG.maxCommands))),
      windowSec: Math.min(60, Math.max(3, Math.trunc(Number(raw.windowSec) || DEFAULT_ANTI_SPAM_CONFIG.windowSec))),
      cooldownSec: Math.min(300, Math.max(5, Math.trunc(Number(raw.cooldownSec) || DEFAULT_ANTI_SPAM_CONFIG.cooldownSec))),
      delayMs: Math.min(10000, Math.max(300, Math.trunc(Number(raw.delayMs) || DEFAULT_ANTI_SPAM_CONFIG.delayMs))),
    };
  }

  public updateAntiSpamConfig(patch: Partial<AntiSpamConfig>): AntiSpamConfig {
    const current = this.getAntiSpamConfig();
    const next: AntiSpamConfig = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
      maxCommands:
        typeof patch.maxCommands === 'number' && Number.isFinite(patch.maxCommands)
          ? Math.min(20, Math.max(2, Math.trunc(patch.maxCommands)))
          : current.maxCommands,
      windowSec:
        typeof patch.windowSec === 'number' && Number.isFinite(patch.windowSec)
          ? Math.min(60, Math.max(3, Math.trunc(patch.windowSec)))
          : current.windowSec,
      cooldownSec:
        typeof patch.cooldownSec === 'number' && Number.isFinite(patch.cooldownSec)
          ? Math.min(300, Math.max(5, Math.trunc(patch.cooldownSec)))
          : current.cooldownSec,
      delayMs:
        typeof patch.delayMs === 'number' && Number.isFinite(patch.delayMs)
          ? Math.min(10000, Math.max(300, Math.trunc(patch.delayMs)))
          : current.delayMs,
    };
    this.vault.antiSpam = next;
    this.persistNow();
    firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
    this.broadcast('state', this.getDashboardSnapshot());
    return next;
  }

  public restoreFromFirebaseBackup(payload: {
    users?: WhatsappUserRecord[];
    vipUsers?: VipUserRecord[];
    bannedPhones?: string[];
    history?: UploadHistoryItem[];
    library?: MusicLibraryItem[];
    settings?: Partial<AppSettings>;
    encryptedVaultPayload?: string;
    applySettings?: boolean;
  }): number {
    const wasEmpty = this.isVaultEmptyForRestore();
    let restoredCount = 0;

    if (Array.isArray(payload.users)) {
      for (const u of payload.users) {
        const clean = normalizeWaPhone(u.waPhone);
        if (!clean || !u.robloxUserId || !u.encryptedApiKey || u.encryptedApiKey === '[ENCRYPTED]') continue;
        if (!this.vault.users[clean]) {
          this.vault.users[clean] = { ...u, waPhone: clean };
          restoredCount += 1;
        }
      }
    }

    if (Array.isArray(payload.vipUsers)) {
      const nowMs = Date.now();
      for (const v of payload.vipUsers) {
        const clean = normalizeWaPhone(v.waPhone);
        if (!clean) continue;
        if (v.expiresAt && v.expiresAt.trim()) {
          const expMs = new Date(v.expiresAt).getTime();
          if (!Number.isNaN(expMs) && expMs <= nowMs) continue;
        }
        if (!this.vault.vipUsers[clean]) {
          this.vault.vipUsers[clean] = {
            waPhone: clean,
            addedBy: v.addedBy || OWNER_PHONE,
            expiresAt: v.expiresAt || null,
            createdAt: v.createdAt || new Date().toISOString(),
          };
          restoredCount += 1;
        }
      }
    }

    if (Array.isArray(payload.bannedPhones)) {
      for (const p of payload.bannedPhones) {
        const clean = normalizeWaPhone(p);
        if (clean && !this.isOwner(clean) && !this.vault.bannedPhones.includes(clean)) {
          this.vault.bannedPhones.push(clean);
          restoredCount += 1;
        }
      }
    }

    if (Array.isArray(payload.history)) {
      for (const h of payload.history) {
        if (h.id && !this.vault.history.some((x) => x.id === h.id)) {
          this.vault.history.push(h);
          restoredCount += 1;
        }
      }
      this.vault.history = this.vault.history.slice(0, 500);
    }

    if (Array.isArray(payload.library)) {
      for (const l of payload.library) {
        if (
          l.assetId &&
          !this.vault.library.some((x) => x.waPhone === l.waPhone && x.assetId === l.assetId)
        ) {
          this.vault.library.push(l);
          restoredCount += 1;
        }
      }
      this.vault.library = this.vault.library.slice(0, 500);
    }

    if (payload.settings && typeof payload.settings === 'object' && (wasEmpty || payload.applySettings)) {
      const s = payload.settings;
      if (typeof s.maxLinksPerBatch === 'number') this.vault.settings.maxLinksPerBatch = s.maxLinksPerBatch;
      if (typeof s.maxConcurrentConversions === 'number') {
        this.vault.settings.maxConcurrentConversions = s.maxConcurrentConversions;
      }
      if (typeof s.maxAudioDurationSec === 'number') {
        this.vault.settings.maxAudioDurationSec = s.maxAudioDurationSec;
      }
      if (typeof s.maxFileSizeMb === 'number') this.vault.settings.maxFileSizeMb = s.maxFileSizeMb;
      if (s.defaultSpeed) this.vault.settings.defaultSpeed = s.defaultSpeed;
      if (typeof s.freeDailyLimit === 'number') this.vault.settings.freeDailyLimit = s.freeDailyLimit;
      if (s.botMode) this.vault.settings.botMode = s.botMode;
      if (typeof s.robloxDescription === 'string' && s.robloxDescription.trim()) {
        this.vault.settings.robloxDescription = s.robloxDescription;
      }
      if (typeof s.xyloServers === 'string' && s.xyloServers.trim()) {
        this.vault.settings.xyloServers = s.xyloServers;
      }
      if (typeof s.ytBackendUrl === 'string') {
        this.vault.settings.ytBackendUrl = s.ytBackendUrl;
      }
      if (typeof s.ucCloudUrl === 'string') {
        this.vault.settings.ucCloudUrl = s.ucCloudUrl;
      }
      if (typeof s.telegramOwnerIds === 'string') {
        this.vault.settings.telegramOwnerIds = s.telegramOwnerIds;
      }
      if (typeof s.telegramAutoStart === 'boolean') {
        this.vault.settings.telegramAutoStart = s.telegramAutoStart;
      }
      if (typeof s.prayerEnabled === 'boolean') {
        this.vault.settings.prayerEnabled = s.prayerEnabled;
      }
      if (typeof s.prayerCityId === 'string' && s.prayerCityId.trim()) {
        this.vault.settings.prayerCityId = s.prayerCityId.trim();
      }
      if (typeof s.prayerCityName === 'string' && s.prayerCityName.trim()) {
        this.vault.settings.prayerCityName = s.prayerCityName.trim();
      }
      if (s.prayerTimezone) {
        this.vault.settings.prayerTimezone = s.prayerTimezone;
      }
      if (s.prayerTarget) {
        this.vault.settings.prayerTarget = s.prayerTarget;
      }
      if (Array.isArray(s.prayerMutedJids)) {
        this.vault.settings.prayerMutedJids = s.prayerMutedJids;
      }
      restoredCount += 1;
    }

    if (payload.encryptedVaultPayload) {
      try {
        restoredCount += this.importVaultStateFromCloudPayload(payload.encryptedVaultPayload);
      } catch {
        // ignore if cloud chunk payload cannot be decrypted
      }
    }

    if (restoredCount > 0) {
      this.persistNow();
      this.broadcast('state', this.getDashboardSnapshot());
    }
    return restoredCount;
  }

  public getDashboardSnapshot() {
    const totalUploads = this.vault.history.length;
    const successUploads = this.vault.history.filter((h) => h.status === 'SUCCESS').length;
    const failedUploads = this.vault.history.filter((h) => h.status === 'FAILED').length;
    const activeQueueCount = this.vault.queues.filter(
      (q) => q.status !== 'SUCCESS' && q.status !== 'FAILED',
    ).length;

    return {
      session: this.getSessionInfo(),
      telegram: this.getTelegramSessionInfo(),
      stats: {
        totalUsers: Object.keys(this.vault.users).length,
        totalUploads,
        successUploads,
        failedUploads,
        activeQueueCount,
        libraryCount: this.vault.library.length,
      },
      users: this.listUsers(),
      vipUsers: this.listVips(),
      adminUsers: this.listBotAdmins(),
      bonusLimits: this.listBonusLimits(),
      bannedPhones: this.listBanned(),
      queues: this.vault.queues.slice(0, 100),
      history: this.vault.history.slice(0, 100),
      library: this.vault.library.slice(0, 100),
      settings: this.getSettings(),
      antiSpam: this.getAntiSpamConfig(),
      logs: this.getLogs(120),
    };
  }
}

export const store = new BaxdevStore();
