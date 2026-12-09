import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { verifyFfmpegAvailable } from './src/server/audio/ffmpeg.js';
import { whatsappBot } from './src/server/bot/whatsapp.js';
import { store } from './src/server/database/store.js';
import { resolveTikTokAudio } from './src/server/downloader/tiktok.js';
import { resolveYoutubeAudio } from './src/server/downloader/youtube.js';
import { cancelUserQueue, enqueueUploadBatch, resumePendingRobloxOperations } from './src/server/queue/worker.js';
import {
  grantRobloxAssetPermission,
  inspectRobloxAsset,
  resolveRobloxUser,
  validateRobloxApiKey,
} from './src/server/roblox/api.js';
import {
  rateLimit,
  requireAdminAuth,
  validatePlatformMediaUrl,
  verifyFirebaseIdToken,
  type AuthedRequest,
} from './src/server/security/authMiddleware.js';
import { encryptSecret, hasConfiguredEncryptionKey, maskApiKey } from './src/server/security/encryption.js';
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
    res.json({
      ok: true,
      service: 'BAXDEV WA MUSIC UPLOADER',
      environment: NODE_ENV,
      uptimeSec: Math.floor((Date.now() - bootTime) / 1000),
      ffmpeg: ffmpegStatus,
      whatsappStatus: session.status,
      envConfigured: {
        theresavApiKey: Boolean(store.getTheresavApiKey()),
        sessionEncryptionKey: hasConfiguredEncryptionKey(),
        customYtBackend: Boolean(process.env.YT_BACKEND_URL?.trim() || store.getSettings().ytBackendUrl?.trim()),
      },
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
        envConfigured: {
          theresavApiKey: Boolean(store.getTheresavApiKey()),
          sessionEncryptionKey: hasConfiguredEncryptionKey(),
          customYtBackend: Boolean(process.env.YT_BACKEND_URL?.trim() || store.getSettings().ytBackendUrl?.trim()),
          xyloServers: process.env.XYLO_SERVERS || store.getSettings().xyloServers || 'server1,server2,server3',
        },
      },
    });
  });

  // WhatsApp Pairing Code & Connection Controls (NO QR CODE)
  app.post(
    '/api/whatsapp/connect',
    requireAdminAuth,
    rateLimit(60_000, 10),
    async (req, res) => {
      try {
        const phoneNumber = String(req.body?.phoneNumber || '').replace(/\D/g, '');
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
        const currentPhone = store.getSessionInfo().phoneNumber;
        const session = await whatsappBot.connect(currentPhone, false);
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

  // Roblox User & API Key Verification + Linking
  app.post(
    '/api/roblox/validate',
    requireAdminAuth,
    rateLimit(60_000, 20),
    async (req, res) => {
      try {
        const usernameOrId = String(req.body?.usernameOrId || '').trim();
        const apiKey = String(req.body?.apiKey || '').trim();
        if (!usernameOrId || !apiKey) {
          res.status(400).json({ error: 'Username/User ID and Roblox API Key are required' });
          return;
        }
        const [profile, validation] = await Promise.all([
          resolveRobloxUser(usernameOrId),
          validateRobloxApiKey(apiKey),
        ]);
        res.json({
          ok: true,
          profile,
          validation,
          keyMasked: maskApiKey(apiKey),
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
      const waPhone = String(req.body?.waPhone || '').replace(/\D/g, '');
      const assetId = String(req.body?.assetId || '').trim();
      const user = store.getUserByPhone(waPhone);
      if (!user) {
        res.status(404).json({ error: 'Linked WhatsApp user not found' });
        return;
      }
      if (!/^\d+$/.test(assetId)) {
        res.status(400).json({ error: 'Numeric Asset ID required' });
        return;
      }
      const { decryptSecret } = await import('./src/server/security/encryption.js');
      const apiKey = decryptSecret(user.encryptedApiKey);
      const asset = await inspectRobloxAsset(apiKey, assetId);
      res.json({ ok: true, asset });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Asset inspection failed' });
    }
  });

  app.patch('/api/roblox/permissions', requireAdminAuth, async (req, res) => {
    try {
      const waPhone = String(req.body?.waPhone || '').replace(/\D/g, '');
      const assetId = String(req.body?.assetId || '').trim();
      const universeId = String(req.body?.universeId || '').trim();
      const action = req.body?.action === 'Edit' ? 'Edit' : 'Use';

      const user = store.getUserByPhone(waPhone);
      if (!user) {
        res.status(404).json({ error: 'Linked WhatsApp user not found' });
        return;
      }
      if (!/^\d+$/.test(assetId) || !/^\d+$/.test(universeId)) {
        res.status(400).json({ error: 'Numeric Asset ID and Universe ID are required' });
        return;
      }
      const { decryptSecret } = await import('./src/server/security/encryption.js');
      const apiKey = decryptSecret(user.encryptedApiKey);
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
    rateLimit(60_000, 15),
    async (req, res) => {
      try {
        const urls: string[] = Array.isArray(req.body?.urls)
          ? req.body.urls.map((v: unknown) => String(v))
          : [];
        const maxLinks = store.getSettings().maxLinksPerBatch || 20;
        const uniqueUrls: string[] = Array.from(
          new Set(urls.map((u) => u.trim()).filter(Boolean)),
        ).slice(0, maxLinks);

        if (uniqueUrls.length === 0) {
          res.status(400).json({ error: 'Provide at least one YouTube or TikTok URL' });
          return;
        }

        const resolvedTracks = await Promise.all(
          uniqueUrls.map(async (rawUrl, idx) => {
            const check = validatePlatformMediaUrl(rawUrl);
            if (!check.valid) {
              return {
                index: idx + 1,
                sourceUrl: rawUrl,
                valid: false,
                error: check.reason,
              };
            }
            try {
              if (check.platform === 'youtube') {
                const info = await resolveYoutubeAudio(check.url);
                return {
                  index: idx + 1,
                  sourceUrl: check.url,
                  platform: check.platform,
                  title: info.title,
                  provider: info.provider,
                  valid: true,
                };
              }
              const info = await resolveTikTokAudio(check.url);
              return {
                index: idx + 1,
                sourceUrl: check.url,
                platform: check.platform,
                title: info.title,
                provider: info.provider,
                valid: true,
              };
            } catch (err) {
              return {
                index: idx + 1,
                sourceUrl: check.url,
                platform: check.platform,
                title: `${check.platform.toUpperCase()} Track ${idx + 1}`,
                valid: true,
                warning: err instanceof Error ? err.message : 'Preview resolution deferred',
              };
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
    rateLimit(60_000, 10),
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
    const maxLinksPerBatch = Math.min(20, Math.max(1, Number(body.maxLinksPerBatch || 20)));
    const maxConcurrentConversions = Math.min(4, Math.max(1, Number(body.maxConcurrentConversions || 2)));
    const maxAudioDurationSec = Math.min(1200, Math.max(30, Number(body.maxAudioDurationSec || 420)));
    const maxFileSizeMb = Math.min(50, Math.max(1, Number(body.maxFileSizeMb || 20)));
    const defaultSpeed = VALID_SPEEDS.has(body.defaultSpeed) ? body.defaultSpeed : '1x';
    const robloxDescription = String(body.robloxDescription || 'Uploaded via BAXDEV WA Music Uploader').slice(0, 256);
    const xyloServers = String(body.xyloServers || 'server1,server2,server3').slice(0, 128);
    const ytBackendUrl = String(body.ytBackendUrl || '').trim().slice(0, 256);

    if (typeof body.theresavApiKey === 'string' && body.theresavApiKey.trim()) {
      store.setProviderSecrets({ theresavApiKey: body.theresavApiKey.trim() });
    }
    if (typeof body.ytBackendSecret === 'string' && body.ytBackendSecret.trim()) {
      store.setProviderSecrets({ ytBackendSecret: body.ytBackendSecret.trim() });
    }

    const updated = store.updateSettings({
      maxLinksPerBatch,
      maxConcurrentConversions,
      maxAudioDurationSec,
      maxFileSizeMb,
      defaultSpeed,
      robloxDescription,
      xyloServers,
      ytBackendUrl,
    });
    res.json({ ok: true, settings: updated });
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
      const user = await verifyFirebaseIdToken(match[1]);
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
    store.addLog('INFO', 'SERVER', `BAXDEV WA MUSIC UPLOADER listening on port ${PORT} (${NODE_ENV})`);
    void whatsappBot.autoRestoreIfRegistered();
    void resumePendingRobloxOperations();
  });

  const gracefulShutdown = async (signal: string) => {
    store.addLog('WARN', 'LIFECYCLE', `Received ${signal}. Shutting down WhatsApp socket and persisting state...`);
    await whatsappBot.shutdownGracefully();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000);
  };

  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
}

void startServer();
