import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function getStoreDirPath(): string {
  const customDir = process.env.BAXDEV_STORE_DIR?.trim();
  return customDir ? path.resolve(customDir) : path.resolve(process.cwd(), '.baxdev-store');
}

const STORE_DIR = getStoreDirPath();
const KEY_FILE = path.join(STORE_DIR, '.vault.key');
let cachedPrimaryKey: Buffer | null = null;
let cachedLegacyKey: Buffer | null | undefined = undefined;

function deriveDeterministicFallbackKey(): Buffer | null {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        projectId?: string;
        appId?: string;
        firestoreDatabaseId?: string;
      };
      if (
        cfg.projectId &&
        cfg.projectId !== 'remixed-project-id' &&
        cfg.firestoreDatabaseId
      ) {
        const material = `${cfg.projectId}|${cfg.appId || ''}|${cfg.firestoreDatabaseId}|baxdev-vault-v1`;
        return crypto.scryptSync(material, 'baxdev-persistent-salt', 32);
      }
    }
  } catch {
    // ignore config read error
  }
  return null;
}

function readLegacyDiskKey(): Buffer | null {
  if (cachedLegacyKey !== undefined) {
    return cachedLegacyKey;
  }
  try {
    if (fs.existsSync(KEY_FILE)) {
      const hex = fs.readFileSync(KEY_FILE, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        cachedLegacyKey = Buffer.from(hex, 'hex');
        return cachedLegacyKey;
      }
    }
  } catch {
    // ignore read error
  }
  cachedLegacyKey = null;
  return null;
}

function ensureDiskKeyMirror(key: Buffer): void {
  try {
    if (!fs.existsSync(STORE_DIR)) {
      fs.mkdirSync(STORE_DIR, { recursive: true });
    }
    if (!fs.existsSync(KEY_FILE)) {
      fs.writeFileSync(KEY_FILE, key.toString('hex'), { mode: 0o600 });
      cachedLegacyKey = key;
    }
  } catch {
    // ignore mirror write error
  }
}

function getEncryptionKey(): Buffer {
  const configured = process.env.SESSION_ENCRYPTION_KEY?.trim();
  if (configured && configured.length >= 16) {
    return crypto.createHash('sha256').update(configured).digest();
  }

  if (cachedPrimaryKey) {
    return cachedPrimaryKey;
  }

  const derived = deriveDeterministicFallbackKey();
  if (derived) {
    cachedPrimaryKey = derived;
    ensureDiskKeyMirror(derived);
    return cachedPrimaryKey;
  }

  const legacy = readLegacyDiskKey();
  if (legacy) {
    cachedPrimaryKey = legacy;
    return cachedPrimaryKey;
  }

  try {
    if (!fs.existsSync(STORE_DIR)) {
      fs.mkdirSync(STORE_DIR, { recursive: true });
    }
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(KEY_FILE, generated.toString('hex'), { mode: 0o600 });
    cachedPrimaryKey = generated;
    cachedLegacyKey = generated;
    return cachedPrimaryKey;
  } catch {
    cachedPrimaryKey = crypto.randomBytes(32);
    return cachedPrimaryKey;
  }
}

export function hasConfiguredEncryptionKey(): boolean {
  const configured = process.env.SESSION_ENCRYPTION_KEY?.trim();
  return Boolean(
    (configured && configured.length >= 16) ||
      deriveDeterministicFallbackKey() ||
      fs.existsSync(KEY_FILE),
  );
}

export function getOperatorSigningKey(): Buffer {
  return getEncryptionKey();
}

function decryptWithKey(ciphertext: string, key: Buffer): string {
  const parts = ciphertext.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted payload format');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivB64, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function encryptSecret(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(ciphertext: string): string {
  const primary = getEncryptionKey();
  const candidates: Buffer[] = [primary];

  const legacy = readLegacyDiskKey();
  if (legacy && !candidates.some((c) => c.equals(legacy))) {
    candidates.push(legacy);
  }
  const deterministic = deriveDeterministicFallbackKey();
  if (deterministic && !candidates.some((c) => c.equals(deterministic))) {
    candidates.push(deterministic);
  }

  let lastErr: unknown;
  for (const candidate of candidates) {
    try {
      return decryptWithKey(ciphertext, candidate);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Failed to decrypt secret');
}

export function maskApiKey(rawKey: string): string {
  const clean = rawKey.trim();
  if (clean.length <= 10) {
    return `${clean.slice(0, 2)}...${clean.slice(-2)}`;
  }
  return `${clean.slice(0, 6)}...${clean.slice(-4)}`;
}

export function redactSecrets(input: string): string {
  return input
    .replace(/(x-api-key|x-apikey|authorization|bearer|secret|token)\s*[:=]\s*['"]?[A-Za-z0-9\-_.+/=]{8,}['"]?/gi, '$1=[REDACTED]')
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_KEY]')
    .replace(/rbx_[0-9A-Za-z\-_]{12,}/g, '[REDACTED_ROBLOX_KEY]');
}
