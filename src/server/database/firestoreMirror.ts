import fs from 'node:fs';
import path from 'node:path';
import type {
  AppSettings,
  MusicLibraryItem,
  UploadHistoryItem,
  VipUserRecord,
  WhatsappSessionInfo,
  WhatsappUserRecord,
} from '../types.js';

interface FirebaseAppletConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

let cachedFirebaseCfg: FirebaseAppletConfig | null = null;

function readFirebaseConfig(): FirebaseAppletConfig {
  if (cachedFirebaseCfg) return cachedFirebaseCfg;
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      cachedFirebaseCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as FirebaseAppletConfig;
      return cachedFirebaseCfg;
    }
  } catch {
    // ignore
  }
  return {};
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128) || 'default';
}

function toFsValue(val: unknown): Record<string, unknown> {
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  return { stringValue: String(val ?? '') };
}

class FirestoreRestMirror {
  private idToken: string | null = null;
  private adminUid: string | null = null;
  private tokenExpiresAt = 0;
  private vaultSyncTimer: NodeJS.Timeout | null = null;
  private lastVaultChecksum = '';
  private lastChunkDocIds: string[] = [];

  public setAdminAuth(idToken?: string, uid?: string): void {
    if (!idToken || !uid) return;
    this.idToken = idToken;
    this.adminUid = uid;
    this.tokenExpiresAt = Date.now() + 50 * 60 * 1000;
  }

  public hasActiveAuth(): boolean {
    return Boolean(this.idToken && this.adminUid && Date.now() < this.tokenExpiresAt);
  }

  private getContext(): {
    baseUrl: string;
    docRoot: string;
    token: string;
    uid: string;
  } | null {
    if (!this.idToken || !this.adminUid || Date.now() >= this.tokenExpiresAt) {
      return null;
    }
    const cfg = readFirebaseConfig();
    if (!cfg.projectId || cfg.projectId === 'remixed-project-id' || !cfg.firestoreDatabaseId) {
      return null;
    }
    const docRoot = `projects/${cfg.projectId}/databases/${cfg.firestoreDatabaseId}/documents`;
    return {
      baseUrl: `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(cfg.firestoreDatabaseId)}/documents`,
      docRoot,
      token: this.idToken,
      uid: this.adminUid,
    };
  }

  private async upsertDoc(
    collection: string,
    docId: string,
    fields: Record<string, unknown>,
  ): Promise<void> {
    const ctx = this.getContext();
    if (!ctx) return;

    const cleanDocId = sanitizeId(docId);
    const docUrl = `${ctx.baseUrl}/${collection}/${encodeURIComponent(cleanDocId)}`;

    try {
      const existingResp = await fetch(docUrl, {
        method: 'GET',
        headers: { Authorization: `Bearer ${ctx.token}` },
      });

      const fsFields: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(fields)) {
        if (v !== undefined && v !== null) {
          fsFields[k] = toFsValue(v);
        }
      }

      const docPath = `${ctx.docRoot}/${collection}/${cleanDocId}`;
      if (existingResp.ok) {
        const updateMask = Object.keys(fsFields)
          .filter((k) => k !== 'ownerId' && k !== 'createdAt')
          .concat(['updatedAt']);

        await fetch(`${ctx.baseUrl}:commit`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${ctx.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            writes: [
              {
                update: {
                  name: docPath,
                  fields: fsFields,
                },
                updateMask: { fieldPaths: updateMask },
                updateTransforms: [
                  { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
                ],
              },
            ],
          }),
        });
      } else {
        fsFields.ownerId = toFsValue(ctx.uid);
        await fetch(`${ctx.baseUrl}:commit`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${ctx.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            writes: [
              {
                update: {
                  name: docPath,
                  fields: fsFields,
                },
                currentDocument: { exists: false },
                updateTransforms: [
                  { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
                  { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
                ],
              },
            ],
          }),
        });
      }
    } catch {
      // Non-fatal; browser client sync also persists state
    }
  }

  private async deleteDoc(collection: string, docId: string): Promise<void> {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      await fetch(`${ctx.baseUrl}/${collection}/${encodeURIComponent(sanitizeId(docId))}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ctx.token}` },
      });
    } catch {
      // ignore
    }
  }

  public syncVaultChunks(
    buildPayload: () => { encryptedPayload: string; checksum: string },
  ): void {
    if (!this.getContext()) return;
    if (this.vaultSyncTimer) return;
    this.vaultSyncTimer = setTimeout(() => {
      this.vaultSyncTimer = null;
      void this.flushVaultChunks(buildPayload);
    }, 4000);
  }

  private async flushVaultChunks(
    buildPayload: () => { encryptedPayload: string; checksum: string },
  ): Promise<void> {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      const { encryptedPayload, checksum } = buildPayload();
      if (!encryptedPayload || checksum === this.lastVaultChecksum) return;

      const chunkSize = 880;
      const parts: string[] = [];
      for (let i = 0; i < encryptedPayload.length; i += chunkSize) {
        parts.push(encryptedPayload.slice(i, i + chunkSize));
      }
      if (parts.length === 0 || parts.length > 80) return;

      const batchTag = `${Date.now().toString(36)}_${checksum.slice(0, 8)}`;
      const newDocIds: string[] = [];
      const writes: Array<Record<string, unknown>> = [];

      for (const oldId of this.lastChunkDocIds) {
        writes.push({ delete: `${ctx.docRoot}/bot_logs/${oldId}` });
      }

      for (let idx = 0; idx < parts.length; idx += 1) {
        const docId = sanitizeId(`vault_v1_${batchTag}_${String(idx).padStart(3, '0')}`);
        newDocIds.push(docId);
        const msg = `V1:${batchTag}:${idx}/${parts.length}:${parts[idx]}`;
        writes.push({
          update: {
            name: `${ctx.docRoot}/bot_logs/${docId}`,
            fields: {
              ownerId: toFsValue(ctx.uid),
              level: toFsValue('INFO'),
              category: toFsValue('VAULT_CHUNK_V1'),
              message: toFsValue(msg),
            },
          },
          currentDocument: { exists: false },
          updateTransforms: [
            { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
        });
      }

      const resp = await fetch(`${ctx.baseUrl}:commit`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ctx.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ writes }),
      });

      if (resp.ok) {
        this.lastVaultChecksum = checksum;
        this.lastChunkDocIds = newDocIds;
      }
    } catch {
      // ignore background chunk sync error
    }
  }

  public syncVip(rec: VipUserRecord): void {
    void this.upsertDoc('vip_users', rec.waPhone, {
      waPhone: rec.waPhone.slice(0, 32),
      addedBy: (rec.addedBy || 'owner').slice(0, 32),
      expiresAt: (rec.expiresAt || '').slice(0, 64),
      permanent: !rec.expiresAt,
    });
  }

  public deleteVip(waPhone: string): void {
    void this.deleteDoc('vip_users', waPhone);
  }

  public syncBan(waPhone: string): void {
    void this.upsertDoc('banned_users', waPhone, {
      waPhone: waPhone.slice(0, 32),
    });
  }

  public deleteBan(waPhone: string): void {
    void this.deleteDoc('banned_users', waPhone);
  }

  public syncUser(user: WhatsappUserRecord): void {
    void this.upsertDoc('whatsapp_users', user.id || `wa_${user.waPhone}`, {
      waPhone: user.waPhone.slice(0, 32),
      robloxUserId: user.robloxUserId.slice(0, 32),
      robloxUsername: user.robloxUsername.slice(0, 64),
      robloxDisplayName: (user.robloxDisplayName || user.robloxUsername).slice(0, 64),
      robloxAvatarUrl: (user.robloxAvatarUrl || '').slice(0, 512),
      encryptedApiKey: user.encryptedApiKey.slice(0, 2048),
      keyMasked: user.keyMasked.slice(0, 32),
      scopesVerified: Boolean(user.scopesVerified),
      validationDetail: (user.validationDetail || '').slice(0, 256),
      status: user.status,
    });
  }

  public deleteUser(waPhone: string): void {
    void this.deleteDoc('whatsapp_users', `wa_${waPhone}`);
  }

  public syncSession(session: WhatsappSessionInfo): void {
    void this.upsertDoc('whatsapp_sessions', 'primary', {
      phoneNumber: (session.phoneNumber || '').slice(0, 32),
      status: session.status,
      workerLockId: (session.workerLockId || '').slice(0, 128),
      lastHeartbeat: (session.lastHeartbeat || new Date().toISOString()).slice(0, 64),
    });
  }

  public syncSettings(settings: AppSettings): void {
    void this.upsertDoc('app_settings', 'global', {
      maxLinksPerBatch: Math.min(100, Math.max(1, Math.trunc(settings.maxLinksPerBatch))),
      maxConcurrentConversions: Math.min(4, Math.max(1, Math.trunc(settings.maxConcurrentConversions))),
      maxAudioDurationSec: Math.min(1200, Math.max(30, Math.trunc(settings.maxAudioDurationSec))),
      maxFileSizeMb: Math.min(50, Math.max(1, Math.trunc(settings.maxFileSizeMb))),
      defaultSpeed: settings.defaultSpeed,
      freeDailyLimit: Math.min(500, Math.max(1, Math.trunc(settings.freeDailyLimit || 10))),
      botMode: settings.botMode || 'public',
      robloxDescription: settings.robloxDescription.slice(0, 256),
    });
  }

  public syncHistory(item: UploadHistoryItem): void {
    void this.upsertDoc('upload_history', item.id, {
      waPhone: item.waPhone.slice(0, 32),
      title: item.title.slice(0, 256),
      assetId: (item.assetId || '').slice(0, 64),
      operationPath: (item.operationPath || '').slice(0, 256),
      sourceUrl: item.sourceUrl.slice(0, 512),
      platform: item.platform,
      speed: item.speed,
      robloxUserId: (item.robloxUserId || '').slice(0, 32),
      status: item.status,
      error: (item.error || '').slice(0, 512),
    });
  }

  public syncLibrary(item: MusicLibraryItem): void {
    void this.upsertDoc('music_library', item.id, {
      waPhone: item.waPhone.slice(0, 32),
      title: item.title.slice(0, 256),
      assetId: item.assetId.slice(0, 64),
      sourceUrl: item.sourceUrl.slice(0, 512),
      platform: item.platform,
      speed: item.speed,
      robloxUserId: item.robloxUserId.slice(0, 32),
      moderationStatus: (item.moderationStatus || 'Pending Review').slice(0, 64),
      status: item.status,
    });
  }
}

export const firestoreMirror = new FirestoreRestMirror();
