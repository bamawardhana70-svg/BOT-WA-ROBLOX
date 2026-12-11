import crypto from 'node:crypto';
import fs from 'node:fs';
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
  AppSettings,
  BotLogEntry,
  BotMode,
  DailyQuotaUsage,
  MusicLibraryItem,
  PendingBatchSession,
  ServerStorageStatus,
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

interface ProviderSecretsVault {
  encryptedTheresavApiKey?: string;
  encryptedYtBackendSecret?: string;
  encryptedDefaultRobloxApiKey?: string;
  defaultRobloxUserId?: string;
  defaultRobloxUsername?: string;
  defaultRobloxKeyMasked?: string;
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
  providerSecrets?: ProviderSecretsVault;
  sessionMeta: {
    phoneNumber: string;
    workerLockId: string;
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
      bannedPhones: Array.isArray(parsed.bannedPhones) ? parsed.bannedPhones : [],
      dailyUsage: parsed.dailyUsage && typeof parsed.dailyUsage === 'object' ? parsed.dailyUsage : {},
      queues: Array.isArray(parsed.queues) ? parsed.queues : [],
      history: Array.isArray(parsed.history) ? parsed.history : [],
      library: Array.isArray(parsed.library) ? parsed.library : [],
      logs: Array.isArray(parsed.logs) ? parsed.logs : [],
      baileysAuth: parsed.baileysAuth && typeof parsed.baileysAuth === 'object' ? parsed.baileysAuth : {},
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

  private schedulePersist(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.persistNow();
    }, 50);
  }

  public flushPendingSave(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.persistNow();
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
    if (key === 'creds.json') {
      this.persistNow();
    } else {
      this.schedulePersist();
    }
    firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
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

  public isVaultEmptyForRestore(): boolean {
    const ps = this.vault.providerSecrets;
    const hasProviderSecrets = Boolean(
      ps?.encryptedTheresavApiKey ||
        ps?.encryptedYtBackendSecret ||
        ps?.encryptedDefaultRobloxApiKey,
    );
    return (
      Object.keys(this.vault.users).length === 0 &&
      Object.keys(this.vault.vipUsers).length === 0 &&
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
      providerSecrets: this.vault.providerSecrets || {},
      sessionMeta: this.vault.sessionMeta,
      settingsExtras: {
        xyloServers: this.vault.settings.xyloServers || '',
        ytBackendUrl: this.vault.settings.ytBackendUrl || '',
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
      providerSecrets?: PersistedVault['providerSecrets'];
      sessionMeta?: PersistedVault['sessionMeta'];
      settingsExtras?: { xyloServers?: string; ytBackendUrl?: string };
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
      bannedPhones: this.vault.bannedPhones,
      dailyUsage: this.vault.dailyUsage,
      queues: this.vault.queues.slice(0, 150),
      history: this.vault.history.slice(0, 300),
      library: this.vault.library.slice(0, 300),
      logs: this.vault.logs.slice(0, 150),
      settings: this.vault.settings,
      baileysAuth: this.getCompactBaileysAuth(),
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

  public setProviderSecrets(secrets: {
    theresavApiKey?: string;
    ytBackendSecret?: string;
    defaultRobloxApiKey?: string;
    defaultRobloxUserId?: string;
    defaultRobloxUsername?: string;
    clearTheresavApiKey?: boolean;
    clearYtBackendSecret?: boolean;
    clearDefaultRobloxApiKey?: boolean;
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

    if (secrets.defaultRobloxUserId !== undefined) {
      this.vault.providerSecrets.defaultRobloxUserId = secrets.defaultRobloxUserId.trim() || undefined;
    }
    if (secrets.defaultRobloxUsername !== undefined) {
      this.vault.providerSecrets.defaultRobloxUsername = secrets.defaultRobloxUsername.trim() || undefined;
    }

    this.persistNow();
    firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
    this.broadcast('settings', this.getSettings());
  }

  public getSettings(): AppSettings {
    const explicitTheresav = this.getExplicitTheresavApiKey();
    const ytSecret = this.getYtBackendSecret();
    const defaultRobloxKey = this.getDefaultRobloxApiKey();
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
    this.broadcast('settings', current);
    return current;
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
        bannedPhones: this.vault.bannedPhones.length,
        baileysAuthKeys: Object.keys(this.vault.baileysAuth).length,
        baileysCredsSaved: this.hasBaileysCreds(),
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
    return clean === OWNER_PHONE || (Boolean(envOwner) && clean === envOwner);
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
    this.persistNow();
    firestoreMirror.syncVaultChunks(() => this.exportVaultStateForCloudChunks());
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
      bannedPhones: this.listBanned(),
      queues: this.vault.queues.slice(0, 100),
      history: this.vault.history.slice(0, 100),
      library: this.vault.library.slice(0, 100),
      settings: this.getSettings(),
      logs: this.getLogs(120),
    };
  }
}

export const store = new BaxdevStore();
