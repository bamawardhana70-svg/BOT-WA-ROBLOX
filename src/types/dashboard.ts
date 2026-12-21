export type PlaybackSpeed = '1x' | '1.25x' | '1.5x' | '2x' | '3x' | '4x';
export type MediaPlatform = 'youtube' | 'tiktok' | 'local' | 'image' | 'mesh';

export type QueueStatus =
  | 'WAITING'
  | 'DOWNLOADING'
  | 'PROCESSING SPEED'
  | 'UPLOADING'
  | 'ROBLOX PROCESSING'
  | 'SUCCESS'
  | 'FAILED';

export type WhatsappConnectionStatus =
  | 'DISCONNECTED'
  | 'PAIRING_PENDING'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'LOGGED_OUT';

export type TelegramConnectionStatus =
  | 'DISCONNECTED'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'INVALID_TOKEN';

export interface WhatsappSessionInfo {
  status: WhatsappConnectionStatus;
  phoneNumber: string;
  pairingCode: string | null;
  pairingExpiresAt: string | null;
  connectedJid: string | null;
  connectedName: string | null;
  workerLockId: string;
  lastHeartbeat: string;
  lastDisconnectReason: string | null;
  uptimeStartedAt: string | null;
  reconnectAttempts: number;
  nextReconnectAt?: string | null;
  lastAutoReconnectAt?: string | null;
}

export interface TelegramSessionInfo {
  status: TelegramConnectionStatus;
  botId: string | null;
  botUsername: string | null;
  botFirstName: string | null;
  tokenMasked: string | null;
  hasToken: boolean;
  ownerIds: string[];
  knownGroupsCount: number;
  knownUsersCount: number;
  lastHeartbeat: string;
  lastError: string | null;
  uptimeStartedAt: string | null;
  reconnectAttempts: number;
  nextReconnectAt?: string | null;
  lastAutoReconnectAt?: string | null;
}

export interface WhatsappUserRecord {
  id: string;
  ownerId: string;
  waPhone: string;
  platform?: 'whatsapp' | 'telegram';
  robloxUserId: string;
  robloxUsername: string;
  robloxDisplayName: string;
  robloxAvatarUrl: string;
  keyMasked: string;
  scopesVerified: boolean;
  validationDetail: string;
  status: 'active' | 'revoked';
  createdAt: string;
  updatedAt: string;
}

export interface UploadQueueItem {
  id: string;
  ownerId: string;
  waPhone: string;
  batchId: string;
  sourceUrl: string;
  platform: MediaPlatform;
  title: string;
  speed: PlaybackSpeed;
  status: QueueStatus;
  operationPath?: string;
  assetId?: string;
  error?: string;
  startedAt?: string;
  completedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface UploadHistoryItem {
  id: string;
  ownerId: string;
  waPhone: string;
  title: string;
  assetId?: string;
  operationPath?: string;
  sourceUrl: string;
  platform: MediaPlatform;
  speed: PlaybackSpeed;
  robloxUserId?: string;
  status: 'SUCCESS' | 'FAILED';
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MusicLibraryItem {
  id: string;
  ownerId: string;
  waPhone: string;
  title: string;
  assetId: string;
  sourceUrl: string;
  platform: MediaPlatform;
  speed: PlaybackSpeed;
  robloxUserId: string;
  moderationStatus?: string;
  status: 'SUCCESS' | 'FAILED';
  createdAt: string;
  updatedAt: string;
}

export type BotMode = 'public' | 'vip' | 'owner';

export interface VipUserRecord {
  waPhone: string;
  addedBy: string;
  expiresAt: string | null;
  createdAt: string;
}

export interface BotAdminRecord {
  waPhone: string;
  addedBy: string;
  createdAt: string;
}

export interface BonusLimitRecord {
  waPhone: string;
  bonus: number;
}

export interface AntiSpamConfig {
  enabled: boolean;
  maxCommands: number;
  windowSec: number;
  cooldownSec: number;
  delayMs: number;
}

export interface AppSettings {
  ownerId: string;
  maxLinksPerBatch: number;
  maxConcurrentConversions: number;
  maxAudioDurationSec: number;
  maxFileSizeMb: number;
  defaultSpeed: PlaybackSpeed;
  freeDailyLimit?: number;
  botMode?: BotMode;
  robloxDescription: string;
  xyloServers?: string;
  ytBackendUrl?: string;
  ucCloudUrl?: string;
  hasTheresavApiKey?: boolean;
  theresavKeyMasked?: string;
  hasYtBackendSecret?: boolean;
  ytBackendSecretMasked?: string;
  hasDefaultRobloxApiKey?: boolean;
  defaultRobloxKeyMasked?: string;
  defaultRobloxUsername?: string;
  defaultRobloxUserId?: string;
  hasUcCloudCookie?: boolean;
  ucCloudCookieMasked?: string;
  hasTelegramBotToken?: boolean;
  telegramBotTokenMasked?: string;
  telegramBotUsername?: string;
  telegramOwnerIds?: string;
  telegramAutoStart?: boolean;
  prayerEnabled?: boolean;
  prayerCityId?: string;
  prayerCityName?: string;
  prayerTimezone?: 'Asia/Jakarta' | 'Asia/Makassar' | 'Asia/Jayapura';
  prayerTarget?: 'groups' | 'all';
  prayerMutedJids?: string[];
  updatedAt: string;
}

export interface ServerStorageStatus {
  storageDir: string;
  vaultFileExists: boolean;
  backupFileExists: boolean;
  vaultSizeBytes: number;
  recentMediaCacheExists: boolean;
  lastSavedAt: string | null;
  counts: {
    usersWithApiKey: number;
    vipUsers: number;
    adminUsers?: number;
    bannedPhones: number;
    baileysAuthKeys: number;
    baileysCredsSaved: boolean;
    telegramCredsSaved?: boolean;
    telegramGroups?: number;
    telegramUsers?: number;
    history: number;
    library: number;
    queues: number;
    dailyUsageRecords: number;
    logs: number;
    providerKeysSaved: string[];
  };
}

export interface BotLogEntry {
  id: string;
  ownerId: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  category: string;
  message: string;
  createdAt: string;
}

export interface DashboardStateResponse {
  session: WhatsappSessionInfo;
  telegram?: TelegramSessionInfo;
  stats: {
    totalUsers: number;
    totalUploads: number;
    successUploads: number;
    failedUploads: number;
    activeQueueCount: number;
    libraryCount: number;
  };
  users: WhatsappUserRecord[];
  vipUsers?: VipUserRecord[];
  adminUsers?: BotAdminRecord[];
  bonusLimits?: BonusLimitRecord[];
  bannedPhones?: string[];
  queues: UploadQueueItem[];
  history: UploadHistoryItem[];
  library: MusicLibraryItem[];
  settings: AppSettings;
  antiSpam?: AntiSpamConfig;
  logs: BotLogEntry[];
  system?: {
    uptimeSec: number;
    ffmpeg: { available: boolean; version: string };
    environment: string;
    vaultEmpty?: boolean;
    storage?: ServerStorageStatus;
    envConfigured: {
      theresavApiKey: boolean;
      sessionEncryptionKey: boolean;
      customYtBackend: boolean;
      xyloServers: string;
    };
  };
}

export type DashboardPage =
  | 'overview'
  | 'connection'
  | 'pairing'
  | 'telegram'
  | 'queue'
  | 'history'
  | 'users'
  | 'roblox'
  | 'settings'
  | 'logs';
