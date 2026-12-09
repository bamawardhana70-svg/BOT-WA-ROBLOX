import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Response } from 'express';
import { decryptSecret, encryptSecret, redactSecrets } from '../security/encryption.js';
import type {
  AppSettings,
  BotLogEntry,
  BotMode,
  DailyQuotaUsage,
  MusicLibraryItem,
  PendingBatchSession,
  UploadHistoryItem,
  UploadQueueItem,
  VipUserRecord,
  WhatsappSessionInfo,
  WhatsappUserRecord,
} from '../types.js';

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

interface PersistedVault {
  users: Record<string, WhatsappUserRecord>;
  vipUsers: Record<string, VipUserRecord>;
  bannedPhones: string[];
  dailyUsage: Record<string, DailyQuotaUsage>;
  queues: UploadQueueItem[];
  history: UploadHistoryItem[];
  library: MusicLibraryItem[];
  settings: AppSettings;
  logs: BotLogEntry[];
  baileysAuth: Record<string, string>;
  providerSecrets?: {
    encryptedTheresavApiKey?: string;
    encryptedYtBackendSecret?: string;
  };
  sessionMeta: {
    phoneNumber: string;
    workerLockId: string;
  };
}

const STORE_DIR = path.resolve(process.cwd(), '.baxdev-store');
const VAULT_FILE = path.join(STORE_DIR, 'vault.enc');

function createDefaultVault(): PersistedVault {
  const now = new Date().toISOString();
  return {
    users: {},
    vipUsers: {},
    bannedPhones: [],
    dailyUsage: {},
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
      updatedAt: now,
    },
    logs: [],
    baileysAuth: {},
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
  private sessionInfo: WhatsappSessionInfo;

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
  }

  private loadVault(): PersistedVault {
    try {
      if (!fs.existsSync(STORE_DIR)) {
        fs.mkdirSync(STORE_DIR, { recursive: true });
      }
      if (fs.existsSync(VAULT_FILE)) {
        const raw = fs.readFileSync(VAULT_FILE, 'utf8').trim();
        if (raw) {
          const defaults = createDefaultVault();
          const parsed = JSON.parse(decryptSecret(raw)) as Partial<PersistedVault>;
          return {
            ...defaults,
            ...parsed,
            vipUsers: parsed.vipUsers || {},
            bannedPhones: Array.isArray(parsed.bannedPhones) ? parsed.bannedPhones : [],
            dailyUsage: parsed.dailyUsage || {},
            settings: {
              ...defaults.settings,
              ...(parsed.settings || {}),
            },
          };
        }
      }
    } catch {
      // start clean if vault cannot be decrypted
    }
    return createDefaultVault();
  }

  private schedulePersist(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.persistNow();
    }, 50);
  }

  public persistNow(): void {
    try {
      if (!fs.existsSync(STORE_DIR)) {
        fs.mkdirSync(STORE_DIR, { recursive: true });
      }
      const tmp = `${VAULT_FILE}.tmp`;
      fs.writeFileSync(tmp, encryptSecret(JSON.stringify(this.vault)), 'utf8');
      fs.renameSync(tmp, VAULT_FILE);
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
      this.schedulePersist();
    }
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
    this.schedulePersist();
  }

  public clearBaileysAuth(): void {
    this.vault.baileysAuth = {};
    this.persistNow();
  }

  public hasBaileysCreds(): boolean {
    return Boolean(this.vault.baileysAuth['creds.json']);
  }

  public upsertUser(user: WhatsappUserRecord): WhatsappUserRecord {
    this.vault.users[user.waPhone] = user;
    this.schedulePersist();
    this.broadcast('state', this.getDashboardSnapshot());
    return user;
  }

  public getUserByPhone(waPhone: string): WhatsappUserRecord | undefined {
    return this.vault.users[waPhone];
  }

  public removeUser(waPhone: string): boolean {
    if (!this.vault.users[waPhone]) return false;
    delete this.vault.users[waPhone];
    this.schedulePersist();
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
    this.schedulePersist();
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
    this.schedulePersist();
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
      this.schedulePersist();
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

  public getTheresavApiKey(): string {
    const envVal = process.env.THERESAV_API_KEY?.trim();
    if (envVal) return envVal;
    const enc = this.vault.providerSecrets?.encryptedTheresavApiKey;
    if (enc) {
      try {
        return decryptSecret(enc);
      } catch {
        return 'U8LwW';
      }
    }
    return 'U8LwW';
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

  public setProviderSecrets(secrets: {
    theresavApiKey?: string;
    ytBackendSecret?: string;
  }): void {
    this.vault.providerSecrets = this.vault.providerSecrets || {};
    if (secrets.theresavApiKey !== undefined) {
      this.vault.providerSecrets.encryptedTheresavApiKey = secrets.theresavApiKey.trim()
        ? encryptSecret(secrets.theresavApiKey.trim())
        : undefined;
    }
    if (secrets.ytBackendSecret !== undefined) {
      this.vault.providerSecrets.encryptedYtBackendSecret = secrets.ytBackendSecret.trim()
        ? encryptSecret(secrets.ytBackendSecret.trim())
        : undefined;
    }
    this.persistNow();
  }

  public getSettings(): AppSettings {
    return {
      ...this.vault.settings,
      hasTheresavApiKey: Boolean(this.getTheresavApiKey()),
      hasYtBackendSecret: Boolean(this.getYtBackendSecret()),
    };
  }

  public updateSettings(patch: Partial<AppSettings>): AppSettings {
    this.vault.settings = {
      ...this.vault.settings,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.schedulePersist();
    this.broadcast('settings', this.getSettings());
    return this.getSettings();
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
    return normalizeWaPhone(waPhone) === OWNER_PHONE;
  }

  public isVip(waPhone: string): boolean {
    const clean = normalizeWaPhone(waPhone);
    if (!clean) return false;
    const rec = this.vault.vipUsers[clean];
    if (!rec) return false;
    if (rec.expiresAt && new Date(rec.expiresAt).getTime() <= Date.now()) {
      delete this.vault.vipUsers[clean];
      this.schedulePersist();
      return false;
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
    this.schedulePersist();
    return rec;
  }

  public removeVip(waPhone: string): boolean {
    const clean = normalizeWaPhone(waPhone);
    if (!this.vault.vipUsers[clean]) return false;
    delete this.vault.vipUsers[clean];
    this.schedulePersist();
    return true;
  }

  public listVips(): VipUserRecord[] {
    const nowMs = Date.now();
    let changed = false;
    const active: VipUserRecord[] = [];
    for (const [phone, rec] of Object.entries(this.vault.vipUsers)) {
      if (rec.expiresAt && new Date(rec.expiresAt).getTime() <= nowMs) {
        delete this.vault.vipUsers[phone];
        changed = true;
      } else {
        active.push(rec);
      }
    }
    if (changed) this.schedulePersist();
    return active;
  }

  public isBanned(waPhone: string): boolean {
    const clean = normalizeWaPhone(waPhone);
    if (!clean || clean === OWNER_PHONE) return false;
    return this.vault.bannedPhones.includes(clean);
  }

  public banUser(waPhone: string): boolean {
    const clean = normalizeWaPhone(waPhone);
    if (!clean || clean === OWNER_PHONE) return false;
    if (!this.vault.bannedPhones.includes(clean)) {
      this.vault.bannedPhones.push(clean);
      this.schedulePersist();
      return true;
    }
    return false;
  }

  public unbanUser(waPhone: string): boolean {
    const clean = normalizeWaPhone(waPhone);
    const idx = this.vault.bannedPhones.indexOf(clean);
    if (idx < 0) return false;
    this.vault.bannedPhones.splice(idx, 1);
    this.schedulePersist();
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
    remaining: number;
    date: string;
  } {
    const clean = normalizeWaPhone(waPhone);
    const owner = clean === OWNER_PHONE;
    const vip = this.isVip(clean);
    const unlimited = owner || vip;
    const limit = this.vault.settings.freeDailyLimit ?? 10;
    const date = getJakartaDateKey();
    const rec = this.vault.dailyUsage[clean];
    const used = rec && rec.date === date ? rec.count : 0;
    const remaining = unlimited ? Number.POSITIVE_INFINITY : Math.max(0, limit - used);
    return {
      isOwner: owner,
      isVip: vip,
      unlimited,
      used,
      limit,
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
      remaining: number;
      date: string;
    };
  } {
    const clean = normalizeWaPhone(waPhone);
    const status = this.getQuotaStatus(clean);
    if (status.unlimited) {
      return { allowed: true, status };
    }
    if (status.used + count > status.limit) {
      return { allowed: false, status };
    }
    const nextUsed = status.used + count;
    this.vault.dailyUsage[clean] = {
      date: status.date,
      count: nextUsed,
    };
    this.schedulePersist();
    return {
      allowed: true,
      status: {
        ...status,
        used: nextUsed,
        remaining: Math.max(0, status.limit - nextUsed),
      },
    };
  }

  public refundDailyQuota(waPhone: string, count = 1): void {
    const clean = normalizeWaPhone(waPhone);
    if (!clean || clean === OWNER_PHONE || this.isVip(clean)) return;
    const date = getJakartaDateKey();
    const rec = this.vault.dailyUsage[clean];
    if (rec && rec.date === date && rec.count > 0) {
      rec.count = Math.max(0, rec.count - count);
      this.schedulePersist();
    }
  }

  public resetDailyQuota(waPhone: string): void {
    const clean = normalizeWaPhone(waPhone);
    if (!clean) return;
    delete this.vault.dailyUsage[clean];
    this.schedulePersist();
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
      stats: {
        totalUsers: Object.keys(this.vault.users).length,
        totalUploads,
        successUploads,
        failedUploads,
        activeQueueCount,
        libraryCount: this.vault.library.length,
      },
      users: this.listUsers(),
      queues: this.vault.queues.slice(0, 100),
      history: this.vault.history.slice(0, 100),
      library: this.vault.library.slice(0, 100),
      settings: this.getSettings(),
      logs: this.getLogs(120),
    };
  }
}

export const store = new BaxdevStore();
