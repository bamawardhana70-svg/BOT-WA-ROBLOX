import {
  collection,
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
  WhatsappSessionInfo,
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
    robloxDescription: settings.robloxDescription,
  });
  if (syncedSignatures.get('settings') === sig) return;
  syncedSignatures.set('settings', sig);

  const colPath = 'app_settings';
  const docRef = doc(db, colPath, 'global');
  const payload = {
    maxLinksPerBatch: Math.min(20, Math.max(1, Math.trunc(settings.maxLinksPerBatch))),
    maxConcurrentConversions: Math.min(4, Math.max(1, Math.trunc(settings.maxConcurrentConversions))),
    maxAudioDurationSec: Math.min(1200, Math.max(30, Math.trunc(settings.maxAudioDurationSec))),
    maxFileSizeMb: Math.min(50, Math.max(1, Math.trunc(settings.maxFileSizeMb))),
    defaultSpeed: settings.defaultSpeed,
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

export async function loadFirestoreLibrarySnapshot(): Promise<MusicLibraryItem[]> {
  const uid = auth.currentUser?.uid;
  if (!uid) return [];
  const path = 'music_library';
  try {
    const q = query(collection(db, path), where('ownerId', '==', uid), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<MusicLibraryItem, 'id'>) }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}
