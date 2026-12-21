import crypto from 'node:crypto';
import { downloadToTempFile, processAudioSpeedAndEncode } from '../audio/ffmpeg.js';
import { store } from '../database/store.js';
import { resolveTikTokAudio } from '../downloader/tiktok.js';
import { resolveYoutubeAudio } from '../downloader/youtube.js';
import { pollRobloxOperation, uploadAudioToRoblox } from '../roblox/api.js';
import { decryptSecret } from '../security/encryption.js';
import type {
  MediaPlatform,
  PlaybackSpeed,
  UploadHistoryItem,
  UploadQueueItem,
} from '../types.js';

export interface BatchProgressSnapshot {
  batchId: string;
  total: number;
  completed: number;
  successCount: number;
  failedCount: number;
  waitingCount: number;
  activeCount: number;
  percent: number;
  done: boolean;
  items: UploadQueueItem[];
  logs: string[];
}

export interface BatchJobInput {
  waPhone: string;
  waJid?: string;
  ownerId: string;
  allowMax100?: boolean;
  tracks: Array<{
    sourceUrl: string;
    fallbackSourceUrls?: string[];
    platform: MediaPlatform;
    title: string;
    speed: PlaybackSpeed;
    resolvedAudioUrl?: string;
  }>;
  onProgress?: (snapshot: BatchProgressSnapshot) => Promise<void> | void;
  onBatchComplete?: (results: UploadQueueItem[]) => Promise<void> | void;
}

class Semaphore {
  private active = 0;
  private waiters: Array<() => void> = [];

  constructor(private getLimit: () => number) {}

  async acquire(): Promise<void> {
    if (this.active < this.getLimit()) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
    this.active += 1;
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
}

const downloadSemaphore = new Semaphore(() => 12);
const conversionSemaphore = new Semaphore(() =>
  Math.min(8, Math.max(4, store.getSettings().maxConcurrentConversions || 4)),
);
const robloxUploadSemaphore = new Semaphore(() => 6);
const resolvedAudioUrlCache = new Map<string, string>();
const fallbackSourceUrlsCache = new Map<string, string[]>();
const localUploadAudioCache = new Map<string, { buffer: Buffer; expiresAt: number }>();
const LOCAL_AUDIO_TTL_MS = 20 * 60_000;
const LOCAL_AUDIO_MAX_ENTRIES = 30;
const cancelledQueueIds = new Set<string>();
const refundedQueueIds = new Set<string>();
const activeBatchCancelHooks = new Map<string, (cancelledItems: UploadQueueItem[]) => void>();

function pruneLocalUploadAudioCache(): void {
  const now = Date.now();
  for (const [k, v] of localUploadAudioCache.entries()) {
    if (v.expiresAt < now) {
      localUploadAudioCache.delete(k);
    }
  }
  while (localUploadAudioCache.size > LOCAL_AUDIO_MAX_ENTRIES) {
    const oldestKey = localUploadAudioCache.keys().next().value;
    if (!oldestKey) break;
    localUploadAudioCache.delete(oldestKey);
  }
}

export function storeLocalUploadAudio(buffer: Buffer): string {
  pruneLocalUploadAudioCache();
  const ref = `local://upl_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  localUploadAudioCache.set(ref, { buffer, expiresAt: Date.now() + LOCAL_AUDIO_TTL_MS });
  return ref;
}

export function deleteLocalUploadAudio(ref: string): void {
  if (ref && ref.startsWith('local://')) {
    localUploadAudioCache.delete(ref);
  }
}

function takeLocalUploadAudio(ref: string): Buffer | null {
  pruneLocalUploadAudioCache();
  const entry = localUploadAudioCache.get(ref);
  if (!entry) return null;
  localUploadAudioCache.delete(ref);
  return entry.buffer;
}
const activeBatchProgressRegistry = new Map<
  string,
  {
    waPhone: string;
    getSnapshot: (done?: boolean) => BatchProgressSnapshot;
    listeners: Set<(snapshot: BatchProgressSnapshot) => void>;
  }
>();

export function getActiveBatchProgressForUser(waPhone: string): BatchProgressSnapshot | null {
  for (const entry of activeBatchProgressRegistry.values()) {
    if (entry.waPhone === waPhone) {
      return entry.getSnapshot(false);
    }
  }
  return null;
}

export function subscribeBatchProgress(
  batchId: string,
  listener: (snapshot: BatchProgressSnapshot) => void,
): () => void {
  const entry = activeBatchProgressRegistry.get(batchId);
  if (!entry) return () => {};
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
  };
}

const STAGE_PROGRESS_WEIGHT: Record<UploadQueueItem['status'], number> = {
  WAITING: 0,
  DOWNLOADING: 0.22,
  'PROCESSING SPEED': 0.55,
  UPLOADING: 0.78,
  'ROBLOX PROCESSING': 0.9,
  SUCCESS: 1,
  FAILED: 1,
};

function formatWibClock(): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jakarta',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(11, 19);
  }
}

function shortTrackTitle(title: string, max = 32): string {
  const clean = title.replace(/\s+/g, ' ').trim() || 'Audio';
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function refundQuotaOnce(item: UploadQueueItem): void {
  if (refundedQueueIds.has(item.id)) return;
  refundedQueueIds.add(item.id);
  store.refundDailyQuota(item.waPhone, 1);
}

function updateItemStatus(
  item: UploadQueueItem,
  patch: Partial<UploadQueueItem>,
): UploadQueueItem {
  const updated: UploadQueueItem = {
    ...item,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  return store.upsertQueueItem(updated);
}

function finalizeRecord(item: UploadQueueItem): void {
  const now = new Date().toISOString();
  const user = store.getUserByPhone(item.waPhone);

  const historyItem: UploadHistoryItem = {
    id: `hist_${item.id}`,
    ownerId: item.ownerId,
    waPhone: item.waPhone,
    title: item.title,
    assetId: item.assetId,
    operationPath: item.operationPath,
    sourceUrl: item.sourceUrl,
    platform: item.platform,
    speed: item.speed,
    robloxUserId: user?.robloxUserId,
    status: item.status === 'SUCCESS' ? 'SUCCESS' : 'FAILED',
    error: item.error,
    createdAt: item.createdAt,
    updatedAt: now,
  };
  store.addHistoryItem(historyItem);

  if (item.status === 'SUCCESS' && item.assetId && user) {
    store.addLibraryItem({
      id: `lib_${item.assetId}`,
      ownerId: item.ownerId,
      waPhone: item.waPhone,
      title: item.title,
      assetId: item.assetId,
      sourceUrl: item.sourceUrl,
      platform: item.platform,
      speed: item.speed,
      robloxUserId: user.robloxUserId,
      moderationStatus: 'Pending Review',
      status: 'SUCCESS',
      createdAt: now,
      updatedAt: now,
    });
  }
}

async function processSingleQueueItem(
  item: UploadQueueItem,
  onStage?: (updatedItem: UploadQueueItem, logLine?: string) => void,
): Promise<UploadQueueItem> {
  let current = item;
  const user = store.getUserByPhone(item.waPhone);
  if (!user || user.status !== 'active') {
    current = updateItemStatus(current, {
      status: 'FAILED',
      error: 'Roblox account is not linked or has been revoked',
      completedAt: new Date().toISOString(),
    });
    refundQuotaOnce(current);
    finalizeRecord(current);
    onStage?.(current, `[GAGAL] "${shortTrackTitle(current.title)}": akun Roblox tidak aktif`);
    return current;
  }

  let robloxApiKey = '';
  try {
    robloxApiKey = decryptSecret(user.encryptedApiKey);
  } catch {
    current = updateItemStatus(current, {
      status: 'FAILED',
      error: 'Stored Roblox API Key could not be decrypted. Please re-link via .roblox.',
      completedAt: new Date().toISOString(),
    });
    refundQuotaOnce(current);
    finalizeRecord(current);
    onStage?.(current, `[GAGAL] "${shortTrackTitle(current.title)}": API Key tidak valid`);
    return current;
  }

  const settings = store.getSettings();

  try {
    if (cancelledQueueIds.has(current.id)) {
      throw new Error('Cancelled by user');
    }

    current = updateItemStatus(current, {
      status: 'DOWNLOADING',
      startedAt: new Date().toISOString(),
    });
    onStage?.(
      current,
      current.platform === 'local'
        ? `Menyiapkan audio lokal "${shortTrackTitle(current.title)}"...`
        : `Mengunduh "${shortTrackTitle(current.title)}"...`,
    );

    let tempInputPath = '';
    const cachedUrl = resolvedAudioUrlCache.get(current.id);
    resolvedAudioUrlCache.delete(current.id);
    const tempDownloadLimitMb = Math.max(settings.maxFileSizeMb, 45);

    await downloadSemaphore.acquire();
    try {
      if (cachedUrl) {
        try {
          tempInputPath = await downloadToTempFile({
            url: cachedUrl,
            maxSizeMb: tempDownloadLimitMb,
          });
        } catch {
          tempInputPath = '';
        }
      }

      if (!tempInputPath) {
        if (current.platform === 'local') {
          const localBuf = takeLocalUploadAudio(current.sourceUrl);
          if (!localBuf || localBuf.length < 256) {
            throw new Error(
              'File audio lokal sudah kedaluwarsa atau hilang. Silakan reply file dan ketik .upload ulang.',
            );
          }
          tempInputPath = await downloadToTempFile({
            buffer: localBuf,
            maxSizeMb: tempDownloadLimitMb,
          });
        } else if (current.platform === 'youtube') {
          const fallbackUrls = fallbackSourceUrlsCache.get(current.id) || [];
          const urlsToTry = Array.from(new Set([current.sourceUrl, ...fallbackUrls].filter(Boolean)));
          let lastErr: unknown = null;

          for (const candidateUrl of urlsToTry) {
            if (cancelledQueueIds.has(current.id)) {
              throw new Error('Cancelled by user');
            }
            try {
              const resolved = await resolveYoutubeAudio(candidateUrl, { skipProbe: true });
              if (resolved.title && resolved.title !== 'YouTube Audio') {
                current = updateItemStatus(current, { title: resolved.title.slice(0, 120) });
                onStage?.(current);
              }
              tempInputPath = await downloadToTempFile({
                url: resolved.audioUrl,
                maxSizeMb: tempDownloadLimitMb,
              });
              break;
            } catch (err) {
              lastErr = err;
              tempInputPath = '';
            }
          }

          if (!tempInputPath) {
            throw lastErr instanceof Error ? lastErr : new Error('Gagal mengunduh audio YouTube');
          }
        } else {
          const resolved = await resolveTikTokAudio(current.sourceUrl);
          if (resolved.title) {
            current = updateItemStatus(current, { title: resolved.title.slice(0, 120) });
            onStage?.(current);
          }
          tempInputPath = await downloadToTempFile({
            url: resolved.audioUrl,
            buffer: resolved.binaryBuffer,
            maxSizeMb: tempDownloadLimitMb,
          });
        }
      }
    } finally {
      downloadSemaphore.release();
    }

    if (cancelledQueueIds.has(current.id)) {
      throw new Error('Cancelled by user');
    }

    current = updateItemStatus(current, { status: 'PROCESSING SPEED' });
    onStage?.(current, `FFmpeg ${current.speed} "${shortTrackTitle(current.title)}"...`);

    await conversionSemaphore.acquire();
    let mp3Buffer: Buffer;
    try {
      const processed = await processAudioSpeedAndEncode({
        inputPath: tempInputPath,
        speed: current.speed,
        maxDurationSec: settings.maxAudioDurationSec,
        maxSizeMb: settings.maxFileSizeMb,
      });
      mp3Buffer = processed.outputBuffer;
      store.addLog(
        'INFO',
        'AUDIO_FFMPEG',
        `Processed "${current.title}" (${current.speed}): ${processed.originalDurationSec.toFixed(1)}s -> ${processed.outputDurationSec.toFixed(1)}s`,
      );
      onStage?.(
        current,
        `Audio siap (${processed.originalDurationSec.toFixed(0)}s->${processed.outputDurationSec.toFixed(0)}s): "${shortTrackTitle(current.title)}"`,
      );
    } finally {
      conversionSemaphore.release();
    }

    if (cancelledQueueIds.has(current.id)) {
      throw new Error('Cancelled by user');
    }

    current = updateItemStatus(current, { status: 'UPLOADING' });
    onStage?.(current, `Upload "${shortTrackTitle(current.title)}" ke Roblox...`);

    await robloxUploadSemaphore.acquire();
    let uploadResult: { operationPath: string; done: boolean; assetId?: string; error?: string };
    try {
      const safeName = current.title.replace(/[^a-zA-Z0-9_\- ]/g, '').trim() || 'baxdev_audio';
      const displayName =
        current.speed === '1x'
          ? current.title.slice(0, 50)
          : `${current.title.slice(0, 42)} [${current.speed}]`;

      uploadResult = await uploadAudioToRoblox({
        apiKey: robloxApiKey,
        userId: user.robloxUserId,
        displayName,
        description: settings.robloxDescription,
        mp3Buffer,
        filename: `${safeName.slice(0, 32)}.mp3`,
      });
    } finally {
      robloxUploadSemaphore.release();
    }

    if (uploadResult.error) {
      throw new Error(uploadResult.error);
    }

    if (uploadResult.done && uploadResult.assetId) {
      current = updateItemStatus(current, {
        status: 'SUCCESS',
        operationPath: uploadResult.operationPath,
        assetId: uploadResult.assetId,
        completedAt: new Date().toISOString(),
      });
      finalizeRecord(current);
      onStage?.(current, `[OK] Selesai "${shortTrackTitle(current.title)}" (ID: ${uploadResult.assetId})`);
      return current;
    }

    current = updateItemStatus(current, {
      status: 'ROBLOX PROCESSING',
      operationPath: uploadResult.operationPath,
    });
    onStage?.(current, `Verifikasi Roblox "${shortTrackTitle(current.title)}"...`);

    const polled = await pollRobloxOperation(robloxApiKey, uploadResult.operationPath);

    current = updateItemStatus(current, {
      status: 'SUCCESS',
      assetId: polled.assetId,
      completedAt: new Date().toISOString(),
    });
    finalizeRecord(current);
    store.addLog('INFO', 'ROBLOX_UPLOAD', `Uploaded "${current.title}" -> Asset ID ${polled.assetId}`);
    onStage?.(current, `[OK] Selesai "${shortTrackTitle(current.title)}" (ID: ${polled.assetId})`);
    return current;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown upload error';
    current = updateItemStatus(current, {
      status: 'FAILED',
      error: message.slice(0, 480),
      completedAt: new Date().toISOString(),
    });
    refundQuotaOnce(current);
    finalizeRecord(current);
    store.addLog('ERROR', 'UPLOAD_WORKER', `Failed "${current.title}": ${message}`);
    const logPrefix = message === 'Cancelled by user' ? '[BATAL]' : '[GAGAL]';
    onStage?.(current, `${logPrefix} "${shortTrackTitle(current.title)}": ${message.slice(0, 56)}`);
    return current;
  } finally {
    cancelledQueueIds.delete(current.id);
    resolvedAudioUrlCache.delete(current.id);
    fallbackSourceUrlsCache.delete(current.id);
  }
}

export async function enqueueUploadBatch(input: BatchJobInput): Promise<{
  batchId: string;
  items: UploadQueueItem[];
}> {
  const settings = store.getSettings();

  const dedupedMap = new Map<string, BatchJobInput['tracks'][number]>();
  for (const track of input.tracks) {
    if (!dedupedMap.has(track.sourceUrl)) {
      dedupedMap.set(track.sourceUrl, track);
    }
  }
  const isPrivileged =
    Boolean(input.allowMax100) || store.isOwner(input.waPhone) || store.isVip(input.waPhone);
  const maxBatchLimit = isPrivileged
    ? 100
    : Math.min(100, Math.max(1, settings.maxLinksPerBatch || 20));
  const uniqueTracks = Array.from(dedupedMap.values()).slice(0, maxBatchLimit);

  const quotaCheck = store.consumeDailyQuota(input.waPhone, uniqueTracks.length);
  if (!quotaCheck.allowed) {
    throw new Error(
      `Kuota upload gratis harian habis (${quotaCheck.status.used}/${quotaCheck.status.limit} lagu). Sisa kuota hari ini: ${quotaCheck.status.remaining}. Upgrade ke VIP untuk upload unlimited.`,
    );
  }

  const batchId = `batch_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const now = new Date().toISOString();

  const queueItems: UploadQueueItem[] = uniqueTracks.map((track, idx) => {
    const id = `q_${batchId}_${idx + 1}`;
    if (track.resolvedAudioUrl) {
      resolvedAudioUrlCache.set(id, track.resolvedAudioUrl);
    }
    if (track.fallbackSourceUrls && track.fallbackSourceUrls.length > 0) {
      fallbackSourceUrlsCache.set(id, track.fallbackSourceUrls);
    }
    const item: UploadQueueItem = {
      id,
      ownerId: input.ownerId,
      waPhone: input.waPhone,
      batchId,
      sourceUrl: track.sourceUrl,
      platform: track.platform,
      title: track.title || `Track ${idx + 1}`,
      speed: track.speed || settings.defaultSpeed,
      status: 'WAITING',
      createdAt: now,
      updatedAt: now,
    };
    return store.upsertQueueItem(item);
  });

  const liveItems = [...queueItems];
  const itemIndexById = new Map(liveItems.map((it, idx) => [it.id, idx]));
  const batchLogs: string[] = [
    `[${formatWibClock()}] Antrean dimulai (${liveItems.length} lagu)`,
  ];
  let batchFinished = false;

  const buildSnapshot = (done: boolean): BatchProgressSnapshot => {
    const total = liveItems.length;
    let successCount = 0;
    let failedCount = 0;
    let waitingCount = 0;
    let activeCount = 0;
    let weightSum = 0;

    for (const it of liveItems) {
      if (it.status === 'SUCCESS') successCount += 1;
      else if (it.status === 'FAILED') failedCount += 1;
      else if (it.status === 'WAITING') waitingCount += 1;
      else activeCount += 1;
      weightSum += STAGE_PROGRESS_WEIGHT[it.status] ?? 0;
    }

    const completed = successCount + failedCount;
    const percent =
      total === 0 || done || completed >= total
        ? 100
        : Math.min(99, Math.max(0, Math.round((weightSum / total) * 100)));

    return {
      batchId,
      total,
      completed,
      successCount,
      failedCount,
      waitingCount,
      activeCount,
      percent,
      done: done || completed >= total,
      items: liveItems.map((it) => ({ ...it })),
      logs: [...batchLogs],
    };
  };

  const batchListeners = new Set<(snapshot: BatchProgressSnapshot) => void>();
  activeBatchProgressRegistry.set(batchId, {
    waPhone: input.waPhone,
    getSnapshot: (done = batchFinished) => buildSnapshot(done),
    listeners: batchListeners,
  });

  const emitProgress = (done = false) => {
    const snapshot = buildSnapshot(done);
    if (input.onProgress) {
      void Promise.resolve(input.onProgress(snapshot)).catch(() => {});
    }
    for (const listener of batchListeners) {
      try {
        listener(snapshot);
      } catch {
        // ignore subscriber listener error
      }
    }
  };

  const appendLogAndEmit = (updatedItem: UploadQueueItem, logLine?: string) => {
    const idx = itemIndexById.get(updatedItem.id);
    if (idx !== undefined) {
      liveItems[idx] = updatedItem;
    }
    if (logLine && !batchFinished) {
      batchLogs.push(`[${formatWibClock()}] ${logLine}`);
      if (batchLogs.length > 18) {
        batchLogs.splice(0, batchLogs.length - 18);
      }
    }
    emitProgress(false);
  };

  activeBatchCancelHooks.set(batchId, (cancelledItems) => {
    if (batchFinished) return;
    for (const cItem of cancelledItems) {
      const idx = itemIndexById.get(cItem.id);
      if (idx !== undefined) {
        liveItems[idx] = cItem;
      }
    }
    batchLogs.push(`[${formatWibClock()}] [BATAL] ${cancelledItems.length} antrean dibatalkan oleh pengguna`);
    if (batchLogs.length > 18) {
      batchLogs.splice(0, batchLogs.length - 18);
    }
    emitProgress(false);
  });

  // Execute batch asynchronously so HTTP/WhatsApp handler responds immediately
  void (async () => {
    try {
      const results = await Promise.all(
        queueItems.map((item) =>
          processSingleQueueItem(item, (updatedItem, logLine) => {
            appendLogAndEmit(updatedItem, logLine);
          }),
        ),
      );

      for (const res of results) {
        const idx = itemIndexById.get(res.id);
        if (idx !== undefined) {
          liveItems[idx] = res;
        }
      }
      batchFinished = true;
      const okCount = results.filter((r) => r.status === 'SUCCESS').length;
      const failCount = results.length - okCount;
      batchLogs.push(
        `[${formatWibClock()}] Upload selesai (${okCount} sukses, ${failCount} gagal)`,
      );
      if (batchLogs.length > 18) {
        batchLogs.splice(0, batchLogs.length - 18);
      }
      const finalSnapshot = buildSnapshot(true);
      if (input.onProgress) {
        try {
          await input.onProgress(finalSnapshot);
        } catch {
          // ignore progress update error
        }
      }
      for (const listener of batchListeners) {
        try {
          listener(finalSnapshot);
        } catch {
          // ignore subscriber listener error
        }
      }
      if (input.onBatchComplete) {
        try {
          await input.onBatchComplete(results);
        } catch (err) {
          store.addLog(
            'WARN',
            'QUEUE_NOTIFY',
            `Batch notification failed: ${err instanceof Error ? err.message : 'unknown'}`,
          );
        }
      }
    } finally {
      activeBatchCancelHooks.delete(batchId);
      activeBatchProgressRegistry.delete(batchId);
    }
  })();

  return { batchId, items: queueItems };
}

export function cancelUserQueue(waPhone: string): number {
  const active = store.getActiveBatchForUser(waPhone);
  const cancelledByBatch = new Map<string, UploadQueueItem[]>();
  for (const item of active) {
    cancelledQueueIds.add(item.id);
    refundQuotaOnce(item);
    const updated = updateItemStatus(item, {
      status: 'FAILED',
      error: 'Cancelled by user',
      completedAt: new Date().toISOString(),
    });
    const list = cancelledByBatch.get(updated.batchId) || [];
    list.push(updated);
    cancelledByBatch.set(updated.batchId, list);
  }
  for (const [bId, cancelledItems] of cancelledByBatch.entries()) {
    activeBatchCancelHooks.get(bId)?.(cancelledItems);
  }
  return active.length;
}

export async function resumePendingRobloxOperations(): Promise<void> {
  const pending = store.getUnfinishedRobloxOperations();
  if (pending.length === 0) return;

  store.addLog('INFO', 'QUEUE_RECOVERY', `Resuming ${pending.length} unfinished Roblox operation(s)`);
  for (const item of pending) {
    const user = store.getUserByPhone(item.waPhone);
    if (!user || !item.operationPath) continue;
    try {
      const apiKey = decryptSecret(user.encryptedApiKey);
      const polled = await pollRobloxOperation(apiKey, item.operationPath, 15, 3000);
      const doneItem = updateItemStatus(item, {
        status: 'SUCCESS',
        assetId: polled.assetId,
        completedAt: new Date().toISOString(),
      });
      finalizeRecord(doneItem);
    } catch (err) {
      const failItem = updateItemStatus(item, {
        status: 'FAILED',
        error: err instanceof Error ? err.message : 'Resume polling failed',
        completedAt: new Date().toISOString(),
      });
      finalizeRecord(failItem);
    }
  }
}
