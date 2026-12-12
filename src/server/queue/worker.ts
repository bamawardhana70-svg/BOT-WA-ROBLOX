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

const downloadSemaphore = new Semaphore(() => 10);
const conversionSemaphore = new Semaphore(() => store.getSettings().maxConcurrentConversions || 2);
const robloxUploadSemaphore = new Semaphore(() => 3);
const resolvedAudioUrlCache = new Map<string, string>();
const fallbackSourceUrlsCache = new Map<string, string[]>();
const cancelledQueueIds = new Set<string>();
const refundedQueueIds = new Set<string>();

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

async function processSingleQueueItem(item: UploadQueueItem): Promise<UploadQueueItem> {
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
        if (current.platform === 'youtube') {
          const fallbackUrls = fallbackSourceUrlsCache.get(current.id) || [];
          const urlsToTry = Array.from(new Set([current.sourceUrl, ...fallbackUrls].filter(Boolean)));
          let lastErr: unknown = null;

          for (const candidateUrl of urlsToTry) {
            if (cancelledQueueIds.has(current.id)) {
              throw new Error('Cancelled by user');
            }
            try {
              const resolved = await resolveYoutubeAudio(candidateUrl);
              if (resolved.title && resolved.title !== 'YouTube Audio') {
                current = updateItemStatus(current, { title: resolved.title.slice(0, 120) });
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
    } finally {
      conversionSemaphore.release();
    }

    if (cancelledQueueIds.has(current.id)) {
      throw new Error('Cancelled by user');
    }

    current = updateItemStatus(current, { status: 'UPLOADING' });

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
      return current;
    }

    current = updateItemStatus(current, {
      status: 'ROBLOX PROCESSING',
      operationPath: uploadResult.operationPath,
    });

    const polled = await pollRobloxOperation(robloxApiKey, uploadResult.operationPath);

    current = updateItemStatus(current, {
      status: 'SUCCESS',
      assetId: polled.assetId,
      completedAt: new Date().toISOString(),
    });
    finalizeRecord(current);
    store.addLog('INFO', 'ROBLOX_UPLOAD', `Uploaded "${current.title}" -> Asset ID ${polled.assetId}`);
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

  // Execute batch asynchronously so HTTP/WhatsApp handler responds immediately
  void (async () => {
    const results = await Promise.all(queueItems.map((item) => processSingleQueueItem(item)));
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
  })();

  return { batchId, items: queueItems };
}

export function cancelUserQueue(waPhone: string): number {
  const active = store.getActiveBatchForUser(waPhone);
  for (const item of active) {
    cancelledQueueIds.add(item.id);
    refundQuotaOnce(item);
    updateItemStatus(item, {
      status: 'FAILED',
      error: 'Cancelled by user',
      completedAt: new Date().toISOString(),
    });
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
