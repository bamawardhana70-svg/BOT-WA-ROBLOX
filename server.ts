import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { verifyFfmpegAvailable } from './src/server/audio/ffmpeg.js';
import { normalizePrayerTimezone, searchPrayerCities } from './src/server/bot/prayer.js';
import { telegramBot } from './src/server/bot/telegram.js';
import { whatsappBot } from './src/server/bot/whatsapp.js';
import { firestoreMirror } from './src/server/database/firestoreMirror.js';
import { normalizeWaPhone, store } from './src/server/database/store.js';
import { resolveTikTokAudio } from './src/server/downloader/tiktok.js';
import { resolveYoutubeAudio } from './src/server/downloader/youtube.js';
import { cancelUserQueue, enqueueUploadBatch, resumePendingRobloxOperations } from './src/server/queue/worker.js';
import { createPublicSitesRouter } from './src/server/tools/publicHost.js';
import {
  grantRobloxAssetPermission,
  inspectRobloxAsset,
  resolveRobloxUser,
  validateRobloxApiKey,
} from './src/server/roblox/api.js';
import {
  issueOperatorToken,
  rateLimit,
  requireAdminAuth,
  validatePlatformMediaUrl,
  verifyFirebaseIdToken,
  verifyOperatorToken,
  type AuthedRequest,
} from './src/server/security/authMiddleware.js';
import {
  decryptSecret,
  encryptSecret,
  hasConfiguredEncryptionKey,
  maskApiKey,
} from './src/server/security/encryption.js';
import type { PlaybackSpeed } from './src/server/types.js';

const PORT = Number(process.env.PORT || 3000);
const NODE_ENV = process.env.NODE_ENV || 'development';
const VALID_SPEEDS = new Set<PlaybackSpeed>(['1x', '1.25x', '1.5x', '2x', '3x', '4x']);

const sseTickets = new Map<string, number>();

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', true);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  const bootTime = Date.now();
  const ffmpegStatus = await verifyFfmpegAvailable();

  // Public Health Endpoint for Cloud Run / AI Studio
  app.get('/api/health', (_req, res) => {
    const session = store.getSessionInfo();
    const tg = store.getTelegramSessionInfo();
    res.json({
      ok: true,
      service: 'BAXDEV WA & TELEGRAM MUSIC UPLOADER',
      environment: NODE_ENV,
      uptimeSec: Math.floor((Date.now() - bootTime) / 1000),
      ffmpeg: ffmpegStatus,
      whatsappStatus: session.status,
      telegramStatus: tg.status,
      telegramBotUsername: tg.botUsername,
      autoReconnectEveryMin: 30,
      nextReconnectAt: session.nextReconnectAt || null,
      lastAutoReconnectAt: session.lastAutoReconnectAt || null,
      telegramNextReconnectAt: tg.nextReconnectAt || null,
      envConfigured: {
        theresavApiKey: Boolean(store.getTheresavApiKey()),
        sessionEncryptionKey: hasConfiguredEncryptionKey(),
        customYtBackend: Boolean(process.env.YT_BACKEND_URL?.trim() || store.getSettings().ytBackendUrl?.trim()),
        telegramBotToken: Boolean(store.getTelegramBotToken()),
      },
      storage: store.getServerStorageStatus(),
    });
  });

  // Operator session endpoints (no Google login gate required; optional ADMIN_PASSCODE)
  app.get('/api/auth/mode', (_req, res) => {
    res.json({ passcodeRequired: Boolean(process.env.ADMIN_PASSCODE?.trim()) });
  });

  app.post('/api/auth/operator', rateLimit(60_000, 30), (req, res) => {
    const configuredPasscode = process.env.ADMIN_PASSCODE?.trim();
    if (configuredPasscode) {
      const provided = String(req.body?.passcode || '').trim();
      const expectedDigest = crypto.createHash('sha256').update(configuredPasscode).digest();
      const providedDigest = crypto.createHash('sha256').update(provided).digest();
      if (!provided || !crypto.timingSafeEqual(expectedDigest, providedDigest)) {
        res.status(401).json({ error: 'Invalid admin passcode', passcodeRequired: true });
        return;
      }
    }
    res.json({
      ok: true,
      token: issueOperatorToken(),
      passcodeRequired: Boolean(configuredPasscode),
    });
  });

  // Short-lived SSE ticket exchange (avoids putting Bearer JWT in query string)
  app.post('/api/auth/sse-ticket', requireAdminAuth, (_req, res) => {
    const ticket = crypto.randomBytes(24).toString('hex');
    sseTickets.set(ticket, Date.now() + 60_000);
    res.json({ ticket });
  });

  app.get('/api/events', (req, res) => {
    const ticket = String(req.query.ticket || '');
    const expiresAt = sseTickets.get(ticket);
    if (!expiresAt || expiresAt < Date.now()) {
      res.status(401).json({ error: 'Invalid or expired SSE ticket' });
      return;
    }
    sseTickets.delete(ticket);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    store.registerSseClient(res);
    res.write(`event: state\ndata: ${JSON.stringify(store.getDashboardSnapshot())}\n\n`);

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
      }
    }, 25_000);

    res.on('close', () => clearInterval(keepAlive));
  });

  // Protected Dashboard State
  app.get('/api/dashboard/state', requireAdminAuth, (_req, res) => {
    res.json({
      ...store.getDashboardSnapshot(),
      system: {
        uptimeSec: Math.floor((Date.now() - bootTime) / 1000),
        ffmpeg: ffmpegStatus,
        environment: NODE_ENV,
        vaultEmpty: store.isVaultEmptyForRestore(),
        storage: store.getServerStorageStatus(),
        envConfigured: {
          theresavApiKey: Boolean(store.getTheresavApiKey()),
          sessionEncryptionKey: hasConfiguredEncryptionKey(),
          customYtBackend: Boolean(process.env.YT_BACKEND_URL?.trim() || store.getSettings().ytBackendUrl?.trim()),
          xyloServers: process.env.XYLO_SERVERS || store.getSettings().xyloServers || 'server1,server2,server3',
        },
      },
    });
  });

  app.get('/api/storage/status', requireAdminAuth, (_req, res) => {
    res.json({
      ok: true,
      storage: store.getServerStorageStatus(),
    });
  });

  app.post('/api/storage/flush', requireAdminAuth, (_req, res) => {
    whatsappBot.flushRecentMediaCache();
    store.flushPendingSave();
    const storage = store.getServerStorageStatus();
    store.addLog(
      'INFO',
      'SERVER_STORAGE',
      `Flushed all vault state & API keys to hosting disk (${storage.vaultSizeBytes} bytes, ${storage.counts.usersWithApiKey} user keys, ${storage.counts.providerKeysSaved.length} provider keys)`,
    );
    res.json({ ok: true, storage });
  });

  app.post('/api/auth/firebase-sync', requireAdminAuth, (req: AuthedRequest, res) => {
    if (req.user?.idToken && req.user?.uid) {
      firestoreMirror.setAdminAuth(req.user.idToken, req.user.uid);
    }
    res.json({
      ok: true,
      cloudMirrorActive: firestoreMirror.hasActiveAuth(),
    });
  });

  app.get('/api/state/backup', requireAdminAuth, (_req, res) => {
    const vaultChunk = store.exportVaultStateForCloudChunks();
    res.json({
      ok: true,
      isEmpty: store.isVaultEmptyForRestore(),
      users: store.getRawUsersForSync(),
      vipUsers: store.listVips(),
      bannedPhones: store.listBanned(),
      encryptedVaultPayload: vaultChunk.encryptedPayload,
      vaultChecksum: vaultChunk.checksum,
    });
  });

  app.post('/api/state/restore', requireAdminAuth, (req, res) => {
    try {
      const restored = store.restoreFromFirebaseBackup(req.body || {});
      if (store.hasBaileysCreds() && store.getSessionInfo().status === 'DISCONNECTED') {
        void whatsappBot.autoRestoreIfRegistered();
      }
      if (store.getTelegramBotToken() && store.getTelegramSessionInfo().status === 'DISCONNECTED') {
        void telegramBot.autoStartIfConfigured();
      }
      res.json({ ok: true, restored, hasBaileysCreds: store.hasBaileysCreds() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Restore failed' });
    }
  });

  app.get('/api/state/snapshot-encrypted', requireAdminAuth, (_req, res) => {
    res.json({
      ok: true,
      ...store.exportFullEncryptedSnapshot(),
    });
  });

  app.post('/api/state/restore-encrypted', requireAdminAuth, (req, res) => {
    try {
      const encryptedSnapshot = String(req.body?.encryptedSnapshot || '');
      if (!encryptedSnapshot) {
        res.status(400).json({ error: 'encryptedSnapshot is required' });
        return;
      }
      const restored = store.importFullEncryptedSnapshot(encryptedSnapshot);
      if (store.hasBaileysCreds() && store.getSessionInfo().status === 'DISCONNECTED') {
        void whatsappBot.autoRestoreIfRegistered();
      }
      if (store.getTelegramBotToken() && store.getTelegramSessionInfo().status === 'DISCONNECTED') {
        void telegramBot.autoStartIfConfigured();
      }
      res.json({ ok: true, restored, hasBaileysCreds: store.hasBaileysCreds() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Encrypted restore failed' });
    }
  });

  app.post('/api/vip', requireAdminAuth, (req, res) => {
    try {
      const waPhone = String(req.body?.waPhone || '').replace(/\D/g, '');
      const daysRaw = req.body?.days;
      const days =
        daysRaw === 0 || daysRaw === '0' || daysRaw === null || daysRaw === ''
          ? 0
          : Math.max(1, Number.parseInt(String(daysRaw), 10) || 30);
      const record = store.addVip(waPhone, days, 'dashboard-admin');
      store.addLog('INFO', 'VIP_ADMIN', `Dashboard added VIP +${record.waPhone} (${days === 0 ? 'permanent' : `${days}d`})`);
      res.json({ ok: true, vip: record });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to add VIP' });
    }
  });

  app.post('/api/vip/batch', requireAdminAuth, (req, res) => {
    try {
      const rawPhones = req.body?.phones;
      const phoneList: string[] = Array.isArray(rawPhones)
        ? rawPhones.map((v: unknown) => String(v))
        : String(rawPhones || '')
            .split(/[\s,;]+/)
            .filter(Boolean);
      const daysRaw = req.body?.days;
      const days =
        daysRaw === 0 || daysRaw === '0' || daysRaw === null || daysRaw === '' || daysRaw === undefined
          ? 0
          : Math.max(1, Number.parseInt(String(daysRaw), 10) || 30);
      const result = store.addVipBatch(phoneList, days, 'dashboard-admin', 100);
      store.addLog(
        'INFO',
        'VIP_ADMIN_BATCH',
        `Dashboard batch added ${result.added.length} VIP(s) (${days === 0 ? 'permanent' : `${days}d`})`,
      );
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to add VIP batch' });
    }
  });

  app.delete('/api/vip/:waPhone', requireAdminAuth, (req, res) => {
    const waPhone = String(req.params.waPhone || '').replace(/\D/g, '');
    const removed = store.removeVip(waPhone);
    if (!removed) {
      res.status(404).json({ error: 'VIP record not found' });
      return;
    }
    store.addLog('INFO', 'VIP_ADMIN', `Dashboard removed VIP +${waPhone}`);
    res.json({ ok: true });
  });

  app.post('/api/admins/batch', requireAdminAuth, (req, res) => {
    try {
      const rawPhones = req.body?.phones;
      const phoneList: string[] = Array.isArray(rawPhones)
        ? rawPhones.map((v: unknown) => String(v))
        : String(rawPhones || '')
            .split(/[\s,;]+/)
            .filter(Boolean);
      const result = store.addBotAdminBatch(phoneList, 'dashboard-admin', 100);
      store.addLog(
        'INFO',
        'BOT_ADMIN_BATCH',
        `Dashboard added ${result.added.length} Music Admin(s)`,
      );
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to add Admin batch' });
    }
  });

  app.delete('/api/admins/:waPhone', requireAdminAuth, (req, res) => {
    const waPhone = String(req.params.waPhone || '').replace(/\D/g, '');
    const removed = store.removeBotAdmin(waPhone);
    if (!removed) {
      res.status(404).json({ error: 'Admin record not found' });
      return;
    }
    store.addLog('INFO', 'BOT_ADMIN', `Dashboard removed Music Admin +${waPhone}`);
    res.json({ ok: true });
  });

  app.post('/api/limits/add', requireAdminAuth, (req, res) => {
    try {
      const rawPhones = req.body?.phones ?? req.body?.waPhone;
      const phoneList: string[] = Array.isArray(rawPhones)
        ? rawPhones.map((v: unknown) => String(v))
        : String(rawPhones || '')
            .split(/[\s,;]+/)
            .filter(Boolean);
      const amount = Number.parseInt(String(req.body?.amount ?? '0'), 10);
      const result = store.addBonusLimitBatch(phoneList, amount, 100);
      store.addLog(
        'INFO',
        'OWNER_QUOTA',
        `Dashboard added +${amount} bonus limit to ${result.updated.length} user(s)`,
      );
      res.json({ ok: true, ...result, bonusLimits: store.listBonusLimits() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to add bonus limit' });
    }
  });

  app.delete('/api/limits/:waPhone', requireAdminAuth, (req, res) => {
    try {
      const waPhone = String(req.params.waPhone || '').replace(/\D/g, '');
      const amountRaw = req.query.amount !== undefined ? Number.parseInt(String(req.query.amount), 10) : undefined;
      const result = store.removeBonusLimit(
        waPhone,
        amountRaw !== undefined && Number.isFinite(amountRaw) ? amountRaw : undefined,
      );
      if (!result.removed) {
        res.status(404).json({ error: 'Bonus limit not found for this user' });
        return;
      }
      store.addLog('INFO', 'OWNER_QUOTA', `Dashboard updated bonus limit for ${waPhone} -> ${result.remainingBonus}`);
      res.json({ ok: true, ...result, bonusLimits: store.listBonusLimits() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to remove bonus limit' });
    }
  });

  // WhatsApp Pairing Code & Connection Controls (NO QR CODE)
  app.post(
    '/api/whatsapp/connect',
    requireAdminAuth,
    rateLimit(60_000, 10),
    async (req, res) => {
      try {
        const phoneNumber = normalizeWaPhone(String(req.body?.phoneNumber || ''));
        const forceFreshPairing = Boolean(req.body?.forceFreshPairing);
        const session = await whatsappBot.connect(phoneNumber, forceFreshPairing);
        res.json({ ok: true, session });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to initiate WhatsApp pairing',
        });
      }
    },
  );

  app.post('/api/whatsapp/disconnect', requireAdminAuth, async (req, res) => {
    try {
      const logout = Boolean(req.body?.logout);
      const session = await whatsappBot.disconnect(logout);
      res.json({ ok: true, session });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Disconnect failed' });
    }
  });

  app.post(
    '/api/whatsapp/reconnect',
    requireAdminAuth,
    rateLimit(60_000, 10),
    async (_req, res) => {
      try {
        const session = await whatsappBot.reconnectNow('dashboard');
        res.json({ ok: true, session });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Reconnect failed' });
      }
    },
  );

  app.post(
    '/api/whatsapp/restart',
    requireAdminAuth,
    rateLimit(60_000, 6),
    async (_req, res) => {
      try {
        const currentPhone = store.getSessionInfo().phoneNumber;
        await whatsappBot.disconnect(false);
        const session = await whatsappBot.connect(currentPhone, false);
        res.json({ ok: true, session });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Restart failed' });
      }
    },
  );

  // Telegram Bot Connection & 24/7 Lifecycle Controls
  app.post(
    '/api/telegram/connect',
    requireAdminAuth,
    rateLimit(60_000, 15),
    async (req, res) => {
      try {
        const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
        if (typeof req.body?.ownerIds === 'string') {
          store.updateSettings({
            telegramOwnerIds: req.body.ownerIds.trim().slice(0, 256),
          });
        }
        const telegram = await telegramBot.connect(token || undefined, true);
        res.json({ ok: true, telegram, settings: store.getSettings() });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Gagal menghubungkan bot Telegram',
        });
      }
    },
  );

  app.post('/api/telegram/disconnect', requireAdminAuth, async (req, res) => {
    try {
      const clearToken = Boolean(req.body?.clearToken);
      const telegram = await telegramBot.disconnect();
      if (clearToken) {
        store.setProviderSecrets({ clearTelegramBotToken: true });
      }
      res.json({ ok: true, telegram: store.getTelegramSessionInfo(), settings: store.getSettings() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Disconnect Telegram gagal' });
    }
  });

  app.post(
    '/api/telegram/reconnect',
    requireAdminAuth,
    rateLimit(60_000, 10),
    async (_req, res) => {
      try {
        const telegram = await telegramBot.reconnectNow('dashboard');
        res.json({ ok: true, telegram });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Reconnect Telegram gagal' });
      }
    },
  );

  // Roblox User & API Key Verification + Linking
  app.post(
    '/api/roblox/validate',
    requireAdminAuth,
    rateLimit(60_000, 20),
    async (req, res) => {
      try {
        const savedSettings = store.getSettings();
        const usernameOrId = String(
          req.body?.usernameOrId || savedSettings.defaultRobloxUsername || savedSettings.defaultRobloxUserId || '',
        ).trim();
        const useSavedKey = Boolean(req.body?.useSavedKey);
        const providedKey = String(req.body?.apiKey || '').trim();
        const apiKey = providedKey || (useSavedKey ? store.getDefaultRobloxApiKey() : '');
        const saveToServer = Boolean(req.body?.saveToServer);

        if (!usernameOrId || !apiKey) {
          res.status(400).json({ error: 'Username/User ID and Roblox API Key are required' });
          return;
        }
        const [profile, validation] = await Promise.all([
          resolveRobloxUser(usernameOrId),
          validateRobloxApiKey(apiKey),
        ]);

        let savedOnServer = false;
        if (saveToServer) {
          store.setProviderSecrets({
            defaultRobloxApiKey: apiKey,
            defaultRobloxUserId: profile.id,
            defaultRobloxUsername: profile.name,
          });
          store.addLog(
            'INFO',
            'ROBLOX_KEY_SAVED',
            `Saved default Roblox Open Cloud API key on hosting server for @${profile.name} (${profile.id})`,
          );
          savedOnServer = true;
        }

        res.json({
          ok: true,
          profile,
          validation,
          keyMasked: maskApiKey(apiKey),
          savedOnServer,
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Validation failed' });
      }
    },
  );

  app.post(
    '/api/roblox/link',
    requireAdminAuth,
    rateLimit(60_000, 15),
    async (req: AuthedRequest, res) => {
      try {
        const waPhone = String(req.body?.waPhone || '').replace(/\D/g, '');
        const usernameOrId = String(req.body?.usernameOrId || '').trim();
        const apiKey = String(req.body?.apiKey || '').trim();

        if (!/^[0-9]{6,20}$/.test(waPhone)) {
          res.status(400).json({ error: 'Valid WhatsApp phone number is required (digits only, e.g. 6281234567890)' });
          return;
        }
        if (!usernameOrId || !apiKey) {
          res.status(400).json({ error: 'Roblox username/ID and API Key are required' });
          return;
        }

        const profile = await resolveRobloxUser(usernameOrId);
        const validation = await validateRobloxApiKey(apiKey);
        if (!validation.valid) {
          res.status(400).json({
            error: `Roblox API Key validation failed: ${validation.detail}`,
            validation,
          });
          return;
        }

        const now = new Date().toISOString();
        const record = store.upsertUser({
          id: `wa_${waPhone}`,
          ownerId: req.user?.uid || store.getSettings().ownerId,
          waPhone,
          robloxUserId: profile.id,
          robloxUsername: profile.name,
          robloxDisplayName: profile.displayName,
          robloxAvatarUrl: profile.avatarUrl,
          encryptedApiKey: encryptSecret(apiKey),
          keyMasked: maskApiKey(apiKey),
          scopesVerified: validation.canRead && validation.canWrite,
          validationDetail: validation.detail,
          status: 'active',
          createdAt: store.getUserByPhone(waPhone)?.createdAt || now,
          updatedAt: now,
        });

        store.addLog('INFO', 'ROBLOX_LINK', `Linked WhatsApp ${waPhone} -> Roblox ${profile.name} (${profile.id})`);
        res.json({
          ok: true,
          user: { ...record, encryptedApiKey: '[ENCRYPTED]' },
          validation,
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to link Roblox account' });
      }
    },
  );

  app.post('/api/roblox/inspect', requireAdminAuth, async (req, res) => {
    try {
      const rawPhone = String(req.body?.waPhone || '').trim();
      const assetId = String(req.body?.assetId || '').trim();
      if (!/^\d+$/.test(assetId)) {
        res.status(400).json({ error: 'Numeric Asset ID required' });
        return;
      }
      let apiKey = '';
      if (rawPhone === '__server_default__') {
        apiKey = store.getDefaultRobloxApiKey();
        if (!apiKey) {
          res.status(404).json({ error: 'Default Roblox API key is not saved on hosting server' });
          return;
        }
      } else {
        const waPhone = rawPhone.replace(/\D/g, '');
        const user = store.getUserByPhone(waPhone);
        if (!user) {
          res.status(404).json({ error: 'Linked WhatsApp user not found' });
          return;
        }
        apiKey = decryptSecret(user.encryptedApiKey);
      }
      const asset = await inspectRobloxAsset(apiKey, assetId);
      res.json({ ok: true, asset });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Asset inspection failed' });
    }
  });

  app.patch('/api/roblox/permissions', requireAdminAuth, async (req, res) => {
    try {
      const rawPhone = String(req.body?.waPhone || '').trim();
      const assetId = String(req.body?.assetId || '').trim();
      const universeId = String(req.body?.universeId || '').trim();
      const action = req.body?.action === 'Edit' ? 'Edit' : 'Use';

      if (!/^\d+$/.test(assetId) || !/^\d+$/.test(universeId)) {
        res.status(400).json({ error: 'Numeric Asset ID and Universe ID are required' });
        return;
      }
      let apiKey = '';
      if (rawPhone === '__server_default__') {
        apiKey = store.getDefaultRobloxApiKey();
        if (!apiKey) {
          res.status(404).json({ error: 'Default Roblox API key is not saved on hosting server' });
          return;
        }
      } else {
        const waPhone = rawPhone.replace(/\D/g, '');
        const user = store.getUserByPhone(waPhone);
        if (!user) {
          res.status(404).json({ error: 'Linked WhatsApp user not found' });
          return;
        }
        apiKey = decryptSecret(user.encryptedApiKey);
      }
      const result = await grantRobloxAssetPermission({ apiKey, assetId, universeId, action });
      res.json({ ok: true, result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Permission update failed' });
    }
  });

  app.delete('/api/users/:waPhone', requireAdminAuth, (req, res) => {
    const waPhone = String(req.params.waPhone || '').replace(/\D/g, '');
    const removed = store.removeUser(waPhone);
    if (!removed) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    res.json({ ok: true });
  });

  // Multi-link URL preview & Dashboard Upload Batch execution
  app.post(
    '/api/upload/resolve-preview',
    requireAdminAuth,
    rateLimit(60_000, 60),
    async (req, res) => {
      try {
        const urls: string[] = Array.isArray(req.body?.urls)
          ? req.body.urls.map((v: unknown) => String(v))
          : [];
        const maxLinks = 100;
        const uniqueUrls: string[] = Array.from(
          new Set(urls.map((u) => u.trim()).filter(Boolean)),
        ).slice(0, maxLinks);

        if (uniqueUrls.length === 0) {
          res.status(400).json({ error: 'Provide at least one YouTube or TikTok URL' });
          return;
        }

        const resolvedTracks: Array<{
          index: number;
          sourceUrl: string;
          platform?: 'youtube' | 'tiktok';
          title?: string;
          provider?: string;
          valid: boolean;
          error?: string;
          warning?: string;
        }> = new Array(uniqueUrls.length);

        let cursor = 0;
        const concurrency = Math.min(10, uniqueUrls.length);
        await Promise.all(
          Array.from({ length: concurrency }, async () => {
            while (cursor < uniqueUrls.length) {
              const idx = cursor;
              cursor += 1;
              const rawUrl = uniqueUrls[idx];
              const check = validatePlatformMediaUrl(rawUrl);
              if (!check.valid) {
                resolvedTracks[idx] = {
                  index: idx + 1,
                  sourceUrl: rawUrl,
                  valid: false,
                  error: check.reason,
                };
                continue;
              }
              try {
                if (check.platform === 'youtube') {
                  const info = await resolveYoutubeAudio(check.url);
                  resolvedTracks[idx] = {
                    index: idx + 1,
                    sourceUrl: check.url,
                    platform: check.platform,
                    title: info.title,
                    provider: info.provider,
                    valid: true,
                  };
                } else {
                  const info = await resolveTikTokAudio(check.url);
                  resolvedTracks[idx] = {
                    index: idx + 1,
                    sourceUrl: check.url,
                    platform: check.platform,
                    title: info.title,
                    provider: info.provider,
                    valid: true,
                  };
                }
              } catch (err) {
                resolvedTracks[idx] = {
                  index: idx + 1,
                  sourceUrl: check.url,
                  platform: check.platform,
                  title: `${check.platform.toUpperCase()} Track ${idx + 1}`,
                  valid: true,
                  warning: err instanceof Error ? err.message : 'Preview resolution deferred',
                };
              }
            }
          }),
        );

        res.json({ ok: true, tracks: resolvedTracks });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to resolve links' });
      }
    },
  );

  app.post(
    '/api/upload/batch',
    requireAdminAuth,
    rateLimit(60_000, 60),
    async (req: AuthedRequest, res) => {
      try {
        const waPhone = String(req.body?.waPhone || '').replace(/\D/g, '');
        const user = store.getUserByPhone(waPhone);
        if (!user || user.status !== 'active') {
          res.status(400).json({ error: 'Selected WhatsApp user does not have an active linked Roblox account' });
          return;
        }

        const rawTracks = Array.isArray(req.body?.tracks) ? req.body.tracks : [];
        if (rawTracks.length === 0) {
          res.status(400).json({ error: 'Tracks list cannot be empty' });
          return;
        }

        const tracks = rawTracks.map((t: Record<string, unknown>, idx: number) => {
          const check = validatePlatformMediaUrl(String(t.sourceUrl || ''));
          if (!check.valid) {
            throw new Error(`Track #${idx + 1}: ${check.reason}`);
          }
          const speed = String(t.speed || '1x') as PlaybackSpeed;
          if (!VALID_SPEEDS.has(speed)) {
            throw new Error(`Track #${idx + 1}: Invalid speed "${speed}"`);
          }
          return {
            sourceUrl: check.url,
            platform: check.platform,
            title: String(t.title || `${check.platform.toUpperCase()} Track ${idx + 1}`).slice(0, 120),
            speed,
          };
        });

        const batch = await enqueueUploadBatch({
          waPhone,
          ownerId: req.user?.uid || user.ownerId,
          allowMax100: true,
          tracks,
        });

        res.json({ ok: true, batch });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Batch upload failed' });
      }
    },
  );

  app.post('/api/upload/cancel', requireAdminAuth, (req, res) => {
    const waPhone = String(req.body?.waPhone || '').replace(/\D/g, '');
    if (!waPhone) {
      res.status(400).json({ error: 'waPhone required' });
      return;
    }
    const cancelled = cancelUserQueue(waPhone);
    res.json({ ok: true, cancelled });
  });

  app.get('/api/library/:waPhone/export', requireAdminAuth, (req, res) => {
    const waPhone = String(req.params.waPhone || '').replace(/\D/g, '');
    const lib = store.getLibrary(waPhone);
    const content = lib.map((item) => `${item.title} = ${item.assetId} | speed ${item.speed}`).join('\n');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="baxdev-library-${waPhone}.txt"`);
    res.send(content);
  });

  app.patch('/api/settings', requireAdminAuth, (req, res) => {
    const body = req.body || {};
    const maxLinksPerBatch = Math.min(100, Math.max(1, Number(body.maxLinksPerBatch || 20)));
    const maxConcurrentConversions = Math.min(4, Math.max(1, Number(body.maxConcurrentConversions || 2)));
    const maxAudioDurationSec = Math.min(1200, Math.max(30, Number(body.maxAudioDurationSec || 420)));
    const maxFileSizeMb = Math.min(50, Math.max(1, Number(body.maxFileSizeMb || 20)));
    const defaultSpeed = VALID_SPEEDS.has(body.defaultSpeed) ? body.defaultSpeed : '1x';
    const freeDailyLimit = Math.min(500, Math.max(1, Number(body.freeDailyLimit || store.getSettings().freeDailyLimit || 10)));
    const botMode =
      body.botMode === 'vip' || body.botMode === 'owner' || body.botMode === 'public'
        ? body.botMode
        : store.getSettings().botMode || 'public';
    const robloxDescription = String(body.robloxDescription || 'Uploaded via BAXDEV WA Music Uploader').slice(0, 256);
    const xyloServers = String(body.xyloServers || 'server1,server2,server3').slice(0, 128);
    const ytBackendUrl = String(body.ytBackendUrl || '').trim().slice(0, 256);
    const ucCloudUrl = String(body.ucCloudUrl || '').trim().slice(0, 256);

    if (body.clearTheresavApiKey) {
      store.setProviderSecrets({ clearTheresavApiKey: true });
    } else if (typeof body.theresavApiKey === 'string' && body.theresavApiKey.trim()) {
      store.setProviderSecrets({ theresavApiKey: body.theresavApiKey.trim() });
    }

    if (body.clearYtBackendSecret) {
      store.setProviderSecrets({ clearYtBackendSecret: true });
    } else if (typeof body.ytBackendSecret === 'string' && body.ytBackendSecret.trim()) {
      store.setProviderSecrets({ ytBackendSecret: body.ytBackendSecret.trim() });
    }

    if (body.clearDefaultRobloxApiKey) {
      store.setProviderSecrets({ clearDefaultRobloxApiKey: true });
    } else if (typeof body.defaultRobloxApiKey === 'string' && body.defaultRobloxApiKey.trim()) {
      store.setProviderSecrets({
        defaultRobloxApiKey: body.defaultRobloxApiKey.trim(),
        ...(typeof body.defaultRobloxUsername === 'string' && body.defaultRobloxUsername.trim()
          ? { defaultRobloxUsername: body.defaultRobloxUsername.trim() }
          : {}),
      });
    }

    if (body.clearUcCloudCookie) {
      store.setProviderSecrets({ clearUcCloudCookie: true });
    } else if (typeof body.ucCloudCookie === 'string' && body.ucCloudCookie.trim()) {
      store.setProviderSecrets({ ucCloudCookie: body.ucCloudCookie.trim() });
    }

    let telegramTokenUpdated = false;
    if (body.clearTelegramBotToken) {
      void telegramBot.disconnect();
      store.setProviderSecrets({ clearTelegramBotToken: true });
    } else if (typeof body.telegramBotToken === 'string' && body.telegramBotToken.trim()) {
      store.setProviderSecrets({ telegramBotToken: body.telegramBotToken.trim() });
      telegramTokenUpdated = true;
    }

    const telegramOwnerIds =
      typeof body.telegramOwnerIds === 'string'
        ? body.telegramOwnerIds.trim().slice(0, 256)
        : store.getSettings().telegramOwnerIds || '';
    const telegramAutoStart =
      typeof body.telegramAutoStart === 'boolean'
        ? body.telegramAutoStart
        : store.getSettings().telegramAutoStart !== false;

    const prayerEnabled =
      typeof body.prayerEnabled === 'boolean'
        ? body.prayerEnabled
        : store.getSettings().prayerEnabled !== false;
    const prayerCityId = String(body.prayerCityId || store.getSettings().prayerCityId || '1301')
      .trim()
      .slice(0, 32);
    const prayerCityName = String(
      body.prayerCityName || store.getSettings().prayerCityName || 'KOTA JAKARTA',
    )
      .trim()
      .slice(0, 80);
    const prayerTimezone = normalizePrayerTimezone(
      typeof body.prayerTimezone === 'string'
        ? body.prayerTimezone
        : store.getSettings().prayerTimezone,
    );
    const prayerTarget =
      body.prayerTarget === 'all' || body.prayerTarget === 'groups'
        ? body.prayerTarget
        : store.getSettings().prayerTarget || 'groups';

    const updated = store.updateSettings({
      maxLinksPerBatch,
      maxConcurrentConversions,
      maxAudioDurationSec,
      maxFileSizeMb,
      defaultSpeed,
      freeDailyLimit,
      botMode,
      robloxDescription,
      xyloServers,
      ytBackendUrl,
      ucCloudUrl,
      telegramOwnerIds,
      telegramAutoStart,
      prayerEnabled,
      prayerCityId,
      prayerCityName,
      prayerTimezone,
      prayerTarget,
    });

    if (telegramTokenUpdated && telegramAutoStart) {
      void telegramBot.connect(undefined, true).catch(() => {});
    }

    res.json({
      ok: true,
      settings: updated,
      telegram: store.getTelegramSessionInfo(),
      storage: store.getServerStorageStatus(),
    });
  });

  app.patch('/api/antispam', requireAdminAuth, (req, res) => {
    const body = req.body || {};
    const next = store.updateAntiSpamConfig({
      ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
      ...(body.maxCommands !== undefined ? { maxCommands: Number(body.maxCommands) } : {}),
      ...(body.windowSec !== undefined ? { windowSec: Number(body.windowSec) } : {}),
      ...(body.cooldownSec !== undefined ? { cooldownSec: Number(body.cooldownSec) } : {}),
      ...(body.delayMs !== undefined ? { delayMs: Number(body.delayMs) } : {}),
    });
    store.addLog(
      'INFO',
      'ANTI_SPAM',
      `Dashboard updated anti-spam (${next.enabled ? 'ON' : 'OFF'}, ${next.maxCommands}/${next.windowSec}s, cooldown=${next.cooldownSec}s, delay=${next.delayMs}ms)`,
    );
    res.json({ ok: true, antiSpam: next });
  });

  app.get('/api/prayer/cities', requireAdminAuth, async (req, res) => {
    const q = String(req.query.q || '').trim();
    const cities = await searchPrayerCities(q);
    res.json({ ok: true, cities });
  });

  app.post('/api/prayer/test', requireAdminAuth, rateLimit(60_000, 10), async (_req, res) => {
    try {
      const result = await whatsappBot.sendPrayerAnnouncementNow({ test: true });
      res.json({ ok: true, result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Test prayer announcement failed' });
    }
  });

  app.delete('/api/logs', requireAdminAuth, (_req, res) => {
    store.clearLogs();
    res.json({ ok: true });
  });

  // Helper check endpoint to test token validity quickly
  app.get('/api/auth/session', async (req, res) => {
    try {
      const authHeader = req.header('authorization') || '';
      const match = authHeader.match(/^Bearer\s+(.+)$/i);
      if (!match) {
        res.status(401).json({ authenticated: false });
        return;
      }
      const token = match[1].trim();
      const opUser = verifyOperatorToken(token);
      if (opUser) {
        res.json({
          authenticated: true,
          uid: opUser.uid,
          email: opUser.email,
          emailVerified: opUser.emailVerified,
          isAdmin: opUser.isAdmin,
        });
        return;
      }
      const user = await verifyFirebaseIdToken(token);
      res.json({
        authenticated: true,
        uid: user.uid,
        email: user.email,
        emailVerified: user.emailVerified,
        isAdmin: user.isAdmin,
      });
    } catch {
      res.status(401).json({ authenticated: false });
    }
  });

  // Public static sites hosted via .public bot command (/site/:slug/ & /s/:slug)
  app.use(createPublicSitesRouter());

  // Frontend serving (Vite dev middleware in development, static dist in production)
  if (NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build artifacts not found. Run npm run build.');
      }
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    store.addLog('INFO', 'SERVER', `BAXDEV WA & TELEGRAM MUSIC UPLOADER listening on port ${PORT} (${NODE_ENV})`);
    void whatsappBot.autoRestoreIfRegistered();
    void telegramBot.autoStartIfConfigured();
    void resumePendingRobloxOperations();
  });

  // 24/7 Keep-alive heartbeat (local + optional external URL) so bot timers & socket stay active without browser open
  const selfKeepAliveTimer = setInterval(() => {
    const now = Date.now();
    for (const [t, exp] of sseTickets.entries()) {
      if (exp < now) sseTickets.delete(t);
    }
    void fetch(`http://127.0.0.1:${PORT}/api/health`).catch(() => {});
    const externalUrl = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
    if (externalUrl && /^https?:\/\//i.test(externalUrl)) {
      void fetch(`${externalUrl}/api/health`).catch(() => {});
    }
  }, 45_000);

  const gracefulShutdown = async (signal: string) => {
    clearInterval(selfKeepAliveTimer);
    store.addLog('WARN', 'LIFECYCLE', `Received ${signal}. Shutting down WhatsApp & Telegram bots and persisting state...`);
    await Promise.allSettled([
      whatsappBot.shutdownGracefully(),
      telegramBot.shutdownGracefully(),
    ]);
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000);
  };

  process.on('unhandledRejection', (reason) => {
    const msg = reason instanceof Error ? reason.message : String(reason);
    store.addLog('ERROR', 'PROCESS_GUARD', `Unhandled rejection caught safely: ${msg.slice(0, 240)}`);
  });
  process.on('uncaughtException', (err) => {
    store.addLog('ERROR', 'PROCESS_GUARD', `Uncaught exception caught safely: ${err.message.slice(0, 240)}`);
  });

  process.on('beforeExit', () => {
    whatsappBot.flushRecentMediaCache();
    store.flushPendingSave();
  });
  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
}

void startServer();
