import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import type {
  AppSettings,
  MusicLibraryItem,
  UploadHistoryItem,
  VipUserRecord,
  WhatsappSessionInfo,
  WhatsappUserRecord,
} from '../types/dashboard';

const syncedSignatures = new Map<string, string>();

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128) || 'default';
}

export async function syncSessionToFirestore(session: WhatsappSessionInfo): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;

  const sig = `${session.status}:${session.phoneNumber}:${session.workerLockId}`;
  if (syncedSignatures.get('session') === sig) return;
  syncedSignatures.set('session', sig);

  const colPath = 'whatsapp_sessions';
  const docRef = doc(db, colPath, 'primary');
  const payload = {
    phoneNumber: (session.phoneNumber || '').slice(0, 32),
    status: session.status,
    workerLockId: (session.workerLockId || '').slice(0, 128),
    lastHeartbeat: (session.lastHeartbeat || new Date().toISOString()).slice(0, 64),
  };

  try {
    const snap = await getDoc(docRef);
    if (!snap.exists()) {
      await setDoc(docRef, {
        ownerId: uid,
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(docRef, {
        ...payload,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    syncedSignatures.delete('session');
    handleFirestoreError(err, OperationType.WRITE, `${colPath}/primary`);
  }
}

export async function syncSettingsToFirestore(settings: AppSettings): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;

  const sig = JSON.stringify({
    maxLinksPerBatch: settings.maxLinksPerBatch,
    maxConcurrentConversions: settings.maxConcurrentConversions,
    maxAudioDurationSec: settings.maxAudioDurationSec,
    maxFileSizeMb: settings.maxFileSizeMb,
    defaultSpeed: settings.defaultSpeed,
    freeDailyLimit: settings.freeDailyLimit || 10,
    botMode: settings.botMode || 'public',
    robloxDescription: settings.robloxDescription,
  });
  if (syncedSignatures.get('settings') === sig) return;
  syncedSignatures.set('settings', sig);

  const colPath = 'app_settings';
  const docRef = doc(db, colPath, 'global');
  const payload = {
    maxLinksPerBatch: Math.min(100, Math.max(1, Math.trunc(settings.maxLinksPerBatch))),
    maxConcurrentConversions: Math.min(4, Math.max(1, Math.trunc(settings.maxConcurrentConversions))),
    maxAudioDurationSec: Math.min(1200, Math.max(30, Math.trunc(settings.maxAudioDurationSec))),
    maxFileSizeMb: Math.min(50, Math.max(1, Math.trunc(settings.maxFileSizeMb))),
    defaultSpeed: settings.defaultSpeed,
    freeDailyLimit: Math.min(500, Math.max(1, Math.trunc(settings.freeDailyLimit || 10))),
    botMode: (settings.botMode || 'public') as 'public' | 'vip' | 'owner',
    robloxDescription: settings.robloxDescription.slice(0, 256),
  };

  try {
    const snap = await getDoc(docRef);
    if (!snap.exists()) {
      await setDoc(docRef, {
        ownerId: uid,
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(docRef, {
        ...payload,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    syncedSignatures.delete('settings');
    handleFirestoreError(err, OperationType.WRITE, `${colPath}/global`);
  }
}

export async function syncVipUsersToFirestore(vips: VipUserRecord[]): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;

  const sig = JSON.stringify(vips.map((v) => `${v.waPhone}:${v.expiresAt || ''}`));
  if (syncedSignatures.get('vip_list') === sig) return;
  syncedSignatures.set('vip_list', sig);

  const colPath = 'vip_users';
  try {
    const activeSet = new Set(vips.map((v) => sanitizeId(v.waPhone)));
    for (const v of vips) {
      const id = sanitizeId(v.waPhone);
      const docRef = doc(db, colPath, id);
      const snap = await getDoc(docRef);
      const payload = {
        waPhone: v.waPhone.slice(0, 32),
        addedBy: (v.addedBy || 'owner').slice(0, 32),
        expiresAt: (v.expiresAt || '').slice(0, 64),
        permanent: !v.expiresAt,
      };
      if (!snap.exists()) {
        await setDoc(docRef, {
          ownerId: uid,
          ...payload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(docRef, {
          addedBy: payload.addedBy,
          expiresAt: payload.expiresAt,
          permanent: payload.permanent,
          updatedAt: serverTimestamp(),
        });
      }
    }

    // Remove VIPs from Firestore that were deleted locally
    const existingSnap = await getDocs(
      query(collection(db, colPath), where('ownerId', '==', uid), limit(100)),
    );
    for (const d of existingSnap.docs) {
      if (!activeSet.has(d.id)) {
        await deleteDoc(doc(db, colPath, d.id));
      }
    }
  } catch (err) {
    syncedSignatures.delete('vip_list');
    handleFirestoreError(err, OperationType.WRITE, colPath);
  }
}

export async function syncBannedUsersToFirestore(bannedPhones: string[]): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;

  const sig = JSON.stringify([...bannedPhones].sort());
  if (syncedSignatures.get('banned_list') === sig) return;
  syncedSignatures.set('banned_list', sig);

  const colPath = 'banned_users';
  try {
    const activeSet = new Set(bannedPhones.map((p) => sanitizeId(p)));
    for (const p of bannedPhones) {
      const id = sanitizeId(p);
      const docRef = doc(db, colPath, id);
      const snap = await getDoc(docRef);
      if (!snap.exists()) {
        await setDoc(docRef, {
          ownerId: uid,
          waPhone: p.slice(0, 32),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }
    const existingSnap = await getDocs(
      query(collection(db, colPath), where('ownerId', '==', uid), limit(100)),
    );
    for (const d of existingSnap.docs) {
      if (!activeSet.has(d.id)) {
        await deleteDoc(doc(db, colPath, d.id));
      }
    }
  } catch (err) {
    syncedSignatures.delete('banned_list');
    handleFirestoreError(err, OperationType.WRITE, colPath);
  }
}

export async function syncWhatsappUsersToFirestore(
  users: Array<WhatsappUserRecord & { encryptedApiKey?: string }>,
): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;

  const colPath = 'whatsapp_users';
  for (const u of users) {
    if (!u.encryptedApiKey || u.encryptedApiKey === '[ENCRYPTED]' || u.encryptedApiKey.length < 16) {
      continue;
    }
    const id = sanitizeId(u.id || `wa_${u.waPhone}`);
    const sig = `${u.robloxUserId}:${u.keyMasked}:${u.status}:${u.updatedAt}`;
    if (syncedSignatures.get(`user_${id}`) === sig) continue;
    syncedSignatures.set(`user_${id}`, sig);

    const docRef = doc(db, colPath, id);
    try {
      const snap = await getDoc(docRef);
      const payload = {
        waPhone: u.waPhone.slice(0, 32),
        robloxUserId: u.robloxUserId.slice(0, 32),
        robloxUsername: u.robloxUsername.slice(0, 64),
        robloxDisplayName: (u.robloxDisplayName || u.robloxUsername).slice(0, 64),
        robloxAvatarUrl: (u.robloxAvatarUrl || '').slice(0, 512),
        encryptedApiKey: u.encryptedApiKey.slice(0, 2048),
        keyMasked: u.keyMasked.slice(0, 32),
        scopesVerified: Boolean(u.scopesVerified),
        validationDetail: (u.validationDetail || '').slice(0, 256),
        status: u.status,
      };
      if (!snap.exists()) {
        await setDoc(docRef, {
          ownerId: uid,
          ...payload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(docRef, {
          robloxUserId: payload.robloxUserId,
          robloxUsername: payload.robloxUsername,
          robloxDisplayName: payload.robloxDisplayName,
          robloxAvatarUrl: payload.robloxAvatarUrl,
          encryptedApiKey: payload.encryptedApiKey,
          keyMasked: payload.keyMasked,
          scopesVerified: payload.scopesVerified,
          validationDetail: payload.validationDetail,
          status: payload.status,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      syncedSignatures.delete(`user_${id}`);
      handleFirestoreError(err, OperationType.WRITE, `${colPath}/${id}`);
    }
  }
}

export async function syncLibraryItemToFirestore(item: MusicLibraryItem): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;

  const id = sanitizeId(item.id);
  const sig = `${item.assetId}:${item.status}:${item.moderationStatus || ''}`;
  if (syncedSignatures.get(`lib_${id}`) === sig) return;
  syncedSignatures.set(`lib_${id}`, sig);

  const colPath = 'music_library';
  const docRef = doc(db, colPath, id);

  try {
    const snap = await getDoc(docRef);
    if (!snap.exists()) {
      await setDoc(docRef, {
        ownerId: uid,
        waPhone: item.waPhone.slice(0, 32),
        title: item.title.slice(0, 256),
        assetId: item.assetId.slice(0, 64),
        sourceUrl: item.sourceUrl.slice(0, 512),
        platform: item.platform,
        speed: item.speed,
        robloxUserId: item.robloxUserId.slice(0, 32),
        moderationStatus: (item.moderationStatus || 'Pending Review').slice(0, 64),
        status: item.status,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(docRef, {
        title: item.title.slice(0, 256),
        moderationStatus: (item.moderationStatus || 'Pending Review').slice(0, 64),
        status: item.status,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    syncedSignatures.delete(`lib_${id}`);
    handleFirestoreError(err, OperationType.WRITE, `${colPath}/${id}`);
  }
}

export async function syncHistoryItemToFirestore(item: UploadHistoryItem): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;

  const id = sanitizeId(item.id);
  const sig = `${item.status}:${item.assetId || ''}:${item.error || ''}`;
  if (syncedSignatures.get(`hist_${id}`) === sig) return;
  syncedSignatures.set(`hist_${id}`, sig);

  const colPath = 'upload_history';
  const docRef = doc(db, colPath, id);

  try {
    const snap = await getDoc(docRef);
    if (!snap.exists()) {
      await setDoc(docRef, {
        ownerId: uid,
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
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(docRef, {
        status: item.status,
        assetId: (item.assetId || '').slice(0, 64),
        error: (item.error || '').slice(0, 512),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    syncedSignatures.delete(`hist_${id}`);
    handleFirestoreError(err, OperationType.WRITE, `${colPath}/${id}`);
  }
}

export async function syncVaultChunksToFirestore(
  encryptedPayload: string,
  checksum: string,
): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified || !encryptedPayload || !checksum) return;

  if (syncedSignatures.get('vault_chunks') === checksum) return;
  syncedSignatures.set('vault_chunks', checksum);

  const colPath = 'bot_logs';
  const chunkSize = 880;
  const parts: string[] = [];
  for (let i = 0; i < encryptedPayload.length; i += chunkSize) {
    parts.push(encryptedPayload.slice(i, i + chunkSize));
  }
  if (parts.length === 0 || parts.length > 80) return;

  const batchTag = `${Date.now().toString(36)}_${checksum.slice(0, 8)}`;

  try {
    const existingSnap = await getDocs(
      query(
        collection(db, colPath),
        where('ownerId', '==', uid),
        limit(100),
      ),
    );
    for (const d of existingSnap.docs) {
      if (d.data().category === 'VAULT_CHUNK_V1') {
        await deleteDoc(doc(db, colPath, d.id));
      }
    }

    for (let idx = 0; idx < parts.length; idx += 1) {
      const docId = sanitizeId(`vault_v1_${batchTag}_${String(idx).padStart(3, '0')}`);
      await setDoc(doc(db, colPath, docId), {
        ownerId: uid,
        level: 'INFO',
        category: 'VAULT_CHUNK_V1',
        message: `V1:${batchTag}:${idx}/${parts.length}:${parts[idx]}`,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    syncedSignatures.delete('vault_chunks');
    handleFirestoreError(err, OperationType.WRITE, colPath);
  }
}

export async function loadFullFirestoreBackup(): Promise<{
  vipUsers: VipUserRecord[];
  bannedPhones: string[];
  users: Array<WhatsappUserRecord & { encryptedApiKey?: string }>;
  history: UploadHistoryItem[];
  library: MusicLibraryItem[];
  settings?: Partial<AppSettings>;
  encryptedVaultPayload?: string;
}> {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) {
    return { vipUsers: [], bannedPhones: [], users: [], history: [], library: [] };
  }

  const [vipSnap, banSnap, userSnap, histSnap, libSnap, settingsSnap, chunkSnap] = await Promise.all([
    getDocs(query(collection(db, 'vip_users'), where('ownerId', '==', uid), limit(100))).catch((err) => {
      handleFirestoreError(err, OperationType.LIST, 'vip_users');
    }),
    getDocs(query(collection(db, 'banned_users'), where('ownerId', '==', uid), limit(100))).catch((err) => {
      handleFirestoreError(err, OperationType.LIST, 'banned_users');
    }),
    getDocs(query(collection(db, 'whatsapp_users'), where('ownerId', '==', uid), limit(100))).catch((err) => {
      handleFirestoreError(err, OperationType.LIST, 'whatsapp_users');
    }),
    getDocs(query(collection(db, 'upload_history'), where('ownerId', '==', uid), limit(50))).catch((err) => {
      handleFirestoreError(err, OperationType.LIST, 'upload_history');
    }),
    getDocs(query(collection(db, 'music_library'), where('ownerId', '==', uid), limit(50))).catch((err) => {
      handleFirestoreError(err, OperationType.LIST, 'music_library');
    }),
    getDoc(doc(db, 'app_settings', 'global')).catch(() => null),
    getDocs(
      query(
        collection(db, 'bot_logs'),
        where('ownerId', '==', uid),
        limit(100),
      ),
    ).catch(() => null),
  ]);

  const vipUsers: VipUserRecord[] = vipSnap.docs.map((d) => {
    const data = d.data();
    return {
      waPhone: String(data.waPhone || d.id),
      addedBy: String(data.addedBy || 'owner'),
      expiresAt: data.permanent || !data.expiresAt ? null : String(data.expiresAt),
      createdAt: typeof data.createdAt?.toDate === 'function' ? data.createdAt.toDate().toISOString() : new Date().toISOString(),
    };
  });

  const bannedPhones: string[] = banSnap.docs.map((d) => String(d.data().waPhone || d.id));

  const users = userSnap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      ownerId: String(data.ownerId || uid),
      waPhone: String(data.waPhone || ''),
      robloxUserId: String(data.robloxUserId || ''),
      robloxUsername: String(data.robloxUsername || ''),
      robloxDisplayName: String(data.robloxDisplayName || data.robloxUsername || ''),
      robloxAvatarUrl: String(data.robloxAvatarUrl || ''),
      encryptedApiKey: String(data.encryptedApiKey || ''),
      keyMasked: String(data.keyMasked || ''),
      scopesVerified: Boolean(data.scopesVerified),
      validationDetail: String(data.validationDetail || ''),
      status: (data.status === 'revoked' ? 'revoked' : 'active') as 'active' | 'revoked',
      createdAt: typeof data.createdAt?.toDate === 'function' ? data.createdAt.toDate().toISOString() : new Date().toISOString(),
      updatedAt: typeof data.updatedAt?.toDate === 'function' ? data.updatedAt.toDate().toISOString() : new Date().toISOString(),
    };
  });

  const history: UploadHistoryItem[] = histSnap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      ownerId: String(data.ownerId || uid),
      waPhone: String(data.waPhone || ''),
      title: String(data.title || ''),
      assetId: data.assetId ? String(data.assetId) : undefined,
      operationPath: data.operationPath ? String(data.operationPath) : undefined,
      sourceUrl: String(data.sourceUrl || ''),
      platform: (data.platform || 'youtube') as UploadHistoryItem['platform'],
      speed: (data.speed || '1x') as UploadHistoryItem['speed'],
      robloxUserId: data.robloxUserId ? String(data.robloxUserId) : undefined,
      status: (data.status === 'FAILED' ? 'FAILED' : 'SUCCESS') as 'SUCCESS' | 'FAILED',
      error: data.error ? String(data.error) : undefined,
      createdAt: typeof data.createdAt?.toDate === 'function' ? data.createdAt.toDate().toISOString() : new Date().toISOString(),
      updatedAt: typeof data.updatedAt?.toDate === 'function' ? data.updatedAt.toDate().toISOString() : new Date().toISOString(),
    };
  });

  const library: MusicLibraryItem[] = libSnap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      ownerId: String(data.ownerId || uid),
      waPhone: String(data.waPhone || ''),
      title: String(data.title || ''),
      assetId: String(data.assetId || ''),
      sourceUrl: String(data.sourceUrl || ''),
      platform: (data.platform || 'youtube') as MusicLibraryItem['platform'],
      speed: (data.speed || '1x') as MusicLibraryItem['speed'],
      robloxUserId: String(data.robloxUserId || ''),
      moderationStatus: data.moderationStatus ? String(data.moderationStatus) : undefined,
      status: (data.status === 'FAILED' ? 'FAILED' : 'SUCCESS') as 'SUCCESS' | 'FAILED',
      createdAt: typeof data.createdAt?.toDate === 'function' ? data.createdAt.toDate().toISOString() : new Date().toISOString(),
      updatedAt: typeof data.updatedAt?.toDate === 'function' ? data.updatedAt.toDate().toISOString() : new Date().toISOString(),
    };
  });

  const settings = settingsSnap && settingsSnap.exists() ? (settingsSnap.data() as Partial<AppSettings>) : undefined;

  let encryptedVaultPayload: string | undefined;
  if (chunkSnap && chunkSnap.docs.length > 0) {
    const batches = new Map<string, { total: number; parts: Map<number, string> }>();
    for (const d of chunkSnap.docs) {
      const data = d.data();
      if (data.category !== 'VAULT_CHUNK_V1') continue;
      const msg = String(data.message || '');
      const m = msg.match(/^V1:([^:]+):(\d+)\/(\d+):([\s\S]+)$/);
      if (!m) continue;
      const [, tag, idxStr, totalStr, chunk] = m;
      const idx = Number(idxStr);
      const total = Number(totalStr);
      if (!batches.has(tag)) {
        batches.set(tag, { total, parts: new Map() });
      }
      batches.get(tag)!.parts.set(idx, chunk);
    }

    // Pick newest complete batch (by tag prefix timestamp)
    const completeTags = [...batches.entries()]
      .filter(([, b]) => b.parts.size === b.total && b.total > 0)
      .sort((a, b) => b[0].localeCompare(a[0]));

    if (completeTags.length > 0) {
      const [, best] = completeTags[0];
      const joined: string[] = [];
      for (let i = 0; i < best.total; i += 1) {
        joined.push(best.parts.get(i) || '');
      }
      encryptedVaultPayload = joined.join('');
    }
  }

  return { vipUsers, bannedPhones, users, history, library, settings, encryptedVaultPayload };
}
