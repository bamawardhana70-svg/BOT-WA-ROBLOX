const DB_NAME = 'baxdev_vault_store';
const STORE_NAME = 'snapshots';
const SNAPSHOT_KEY = 'primary_encrypted_vault';
const LOCAL_STORAGE_FALLBACK_KEY = 'baxdev_encrypted_vault_v1';

export interface EncryptedBrowserSnapshot {
  encryptedSnapshot: string;
  updatedAt: string;
}

function openSnapshotDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

export async function saveEncryptedBrowserBackup(
  snapshot: EncryptedBrowserSnapshot,
): Promise<void> {
  if (!snapshot.encryptedSnapshot) return;

  try {
    const db = await openSnapshotDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(snapshot, SNAPSHOT_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IDB write failed'));
    });
    db.close();
  } catch {
    // fallback to localStorage below
  }

  try {
    window.localStorage.setItem(LOCAL_STORAGE_FALLBACK_KEY, JSON.stringify(snapshot));
  } catch {
    // ignore localStorage quota errors
  }
}

export async function loadEncryptedBrowserBackup(): Promise<EncryptedBrowserSnapshot | null> {
  try {
    const db = await openSnapshotDb();
    const result = await new Promise<EncryptedBrowserSnapshot | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(SNAPSHOT_KEY);
      req.onsuccess = () => resolve((req.result as EncryptedBrowserSnapshot) || null);
      req.onerror = () => reject(req.error || new Error('IDB read failed'));
    });
    db.close();
    if (result?.encryptedSnapshot) {
      return result;
    }
  } catch {
    // fall through to localStorage
  }

  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_FALLBACK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as EncryptedBrowserSnapshot;
    if (parsed?.encryptedSnapshot) return parsed;
  } catch {
    // ignore parse error
  }
  return null;
}
