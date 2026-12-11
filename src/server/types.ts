export type PlaybackSpeed = '1x' | '1.25x' | '1.5x' | '2x' | '3x' | '4x';
export type MediaPlatform = 'youtube' | 'tiktok' | 'image' | 'mesh';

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

export interface WhatsappUserRecord {
  id: string;
  ownerId: string;
  waPhone: string;
  robloxUserId: string;
  robloxUsername: string;
  robloxDisplayName: string;
  robloxAvatarUrl: string;
  encryptedApiKey: string;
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
}

export type BotMode = 'public' | 'vip' | 'owner';

export interface VipUserRecord {
  waPhone: string;
  addedBy: string;
  expiresAt: string | null;
  createdAt: string;
}

export interface DailyQuotaUsage {
  date: string;
  count: number;
}

export interface AppSettings {
  ownerId: string;
  maxLinksPerBatch: number;
  maxConcurrentConversions: number;
  maxAudioDurationSec: number;
  maxFileSizeMb: number;
  defaultSpeed: PlaybackSpeed;
  freeDailyLimit: number;
  botMode: BotMode;
  robloxDescription: string;
  xyloServers?: string;
  ytBackendUrl?: string;
  hasTheresavApiKey?: boolean;
  theresavKeyMasked?: string;
  hasYtBackendSecret?: boolean;
  ytBackendSecretMasked?: string;
  hasDefaultRobloxApiKey?: boolean;
  defaultRobloxKeyMasked?: string;
  defaultRobloxUsername?: string;
  defaultRobloxUserId?: string;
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
    bannedPhones: number;
    baileysAuthKeys: number;
    baileysCredsSaved: boolean;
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

export interface PendingTrackDraft {
  index: number;
  sourceUrl: string;
  platform: MediaPlatform;
  title: string;
  speed: PlaybackSpeed;
  resolvedAudioUrl?: string;
  metadataError?: string;
}

export interface PendingBatchSession {
  batchId: string;
  waPhone: string;
  waJid: string;
  ownerId: string;
  tracks: PendingTrackDraft[];
  mode: 'select_mode' | 'select_global_speed' | 'select_per_track_speed' | 'awaiting_confirm';
  currentTrackIdx: number;
  createdAt: string;
}
