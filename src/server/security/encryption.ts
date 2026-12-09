import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const STORE_DIR = path.resolve(process.cwd(), '.baxdev-store');
const KEY_FILE = path.join(STORE_DIR, '.vault.key');
let cachedKey: Buffer | null = null;

function getEncryptionKey(): Buffer {
  const configured = process.env.SESSION_ENCRYPTION_KEY?.trim();
  if (configured && configured.length >= 16) {
    return crypto.createHash('sha256').update(configured).digest();
  }

  if (cachedKey) {
    return cachedKey;
  }

  try {
    if (!fs.existsSync(STORE_DIR)) {
      fs.mkdirSync(STORE_DIR, { recursive: true });
    }
    if (fs.existsSync(KEY_FILE)) {
      const hex = fs.readFileSync(KEY_FILE, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        cachedKey = Buffer.from(hex, 'hex');
        return cachedKey;
      }
    }
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(KEY_FILE, generated.toString('hex'), { mode: 0o600 });
    cachedKey = generated;
    return cachedKey;
  } catch {
    cachedKey = crypto.randomBytes(32);
    return cachedKey;
  }
}

export function hasConfiguredEncryptionKey(): boolean {
  const configured = process.env.SESSION_ENCRYPTION_KEY?.trim();
  return Boolean((configured && configured.length >= 16) || fs.existsSync(KEY_FILE));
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
  const parts = ciphertext.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted payload format');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const key = getEncryptionKey();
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
