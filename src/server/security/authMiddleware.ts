import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { firestoreMirror } from '../database/firestoreMirror.js';
import { getOperatorSigningKey } from './encryption.js';

interface FirebaseCertCache {
  certs: Record<string, string>;
  expiresAt: number;
}

let certCache: FirebaseCertCache | null = null;
const DEFAULT_ADMIN_EMAIL = 'raydaanakkecil@gmail.com';
function getAdminEmails(): Set<string> {
  const configured = (process.env.ADMIN_EMAIL || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return new Set([DEFAULT_ADMIN_EMAIL.toLowerCase(), ...configured]);
}

function loadFirebaseProjectId(): string {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (cfg.projectId && cfg.projectId !== 'remixed-project-id') {
        return cfg.projectId;
      }
    }
  } catch {
    // ignore
  }
  return process.env.GOOGLE_CLOUD_PROJECT || '';
}

async function fetchGoogleCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (certCache && certCache.expiresAt > now) {
    return certCache.certs;
  }
  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
  );
  if (!resp.ok) {
    throw new Error(`Failed to fetch Firebase public certs (${resp.status})`);
  }
  const certs = (await resp.json()) as Record<string, string>;
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const ttlMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 3600 * 1000;
  certCache = { certs, expiresAt: now + ttlMs };
  return certs;
}

function base64UrlDecode(str: string): Buffer {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

export interface AuthenticatedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  isAdmin: boolean;
  idToken?: string;
}

export interface AuthedRequest extends Request {
  user?: AuthenticatedUser;
}

export async function verifyFirebaseIdToken(idToken: string): Promise<AuthenticatedUser> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(base64UrlDecode(headerB64).toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as {
    iss?: string;
    aud?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
  };

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported token algorithm');
  }

  const projectId = loadFirebaseProjectId();
  if (!projectId) {
    throw new Error('Firebase project ID is not configured');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) {
    throw new Error('Firebase ID token expired');
  }
  if (payload.aud !== projectId) {
    throw new Error('Token audience mismatch');
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Token issuer mismatch');
  }
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new Error('Missing token subject');
  }

  const certs = await fetchGoogleCerts();
  const cert = certs[header.kid];
  if (!cert) {
    throw new Error('Signing certificate not found');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  const isValid = verifier.verify(cert, base64UrlDecode(sigB64));
  if (!isValid) {
    throw new Error('Invalid Firebase ID token signature');
  }

  const email = (payload.email || '').toLowerCase();
  const emailVerified = Boolean(payload.email_verified);

  return {
    uid: payload.sub,
    email,
    emailVerified,
    isAdmin: emailVerified && getAdminEmails().has(email),
    idToken,
  };
}

function passcodeFingerprint(): string {
  const passcode = process.env.ADMIN_PASSCODE?.trim() || '';
  if (!passcode) return 'open';
  return crypto.createHash('sha256').update(passcode).digest('hex').slice(0, 16);
}

export function issueOperatorToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      sub: 'operator-admin',
      role: 'operator',
      pfp: passcodeFingerprint(),
      exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    }),
    'utf8',
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getOperatorSigningKey())
    .update(payload)
    .digest('base64url');
  return `op.${payload}.${sig}`;
}

export function verifyOperatorToken(token: string): AuthenticatedUser | null {
  if (!token.startsWith('op.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payloadB64, sigB64] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getOperatorSigningKey())
    .update(payloadB64)
    .digest('base64url');
  const a = Buffer.from(sigB64);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      sub?: string;
      role?: string;
      pfp?: string;
      exp?: number;
    };
    if (parsed.role !== 'operator' || !parsed.exp || parsed.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    if (parsed.pfp !== passcodeFingerprint()) {
      return null;
    }
    return {
      uid: parsed.sub || 'operator-admin',
      email: DEFAULT_ADMIN_EMAIL,
      emailVerified: true,
      isAdmin: true,
    };
  } catch {
    return null;
  }
}

export async function requireAdminAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const internalSecret = process.env.INTERNAL_API_SECRET?.trim();
    const providedInternal = req.header('x-internal-secret');
    if (
      internalSecret &&
      providedInternal &&
      internalSecret.length === providedInternal.length &&
      crypto.timingSafeEqual(Buffer.from(internalSecret), Buffer.from(providedInternal))
    ) {
      req.user = {
        uid: 'internal-admin',
        email: DEFAULT_ADMIN_EMAIL,
        emailVerified: true,
        isAdmin: true,
      };
      next();
      return;
    }

    const authHeader = req.header('authorization') || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    const token = match[1].trim();
    const operatorUser = verifyOperatorToken(token);
    if (operatorUser) {
      req.user = operatorUser;
      next();
      return;
    }

    const user = await verifyFirebaseIdToken(token);
    if (!user.emailVerified) {
      res.status(403).json({ error: 'Verified email required' });
      return;
    }
    if (!user.isAdmin) {
      res.status(403).json({ error: 'Admin privileges required for this dashboard endpoint' });
      return;
    }

    req.user = user;
    firestoreMirror.setAdminAuth(user.idToken, user.uid);
    next();
  } catch (err) {
    res.status(401).json({
      error: err instanceof Error ? err.message : 'Invalid authentication credentials',
    });
  }
}

const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(windowMs: number, maxRequests: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = `${req.ip || 'unknown'}:${req.path}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (bucket.count >= maxRequests) {
      res.status(429).json({
        error: 'Rate limit exceeded. Please wait before retrying.',
      });
      return;
    }
    bucket.count += 1;
    next();
  };
}

const ALLOWED_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'music.youtube.com',
]);

const ALLOWED_TIKTOK_HOSTS = new Set([
  'tiktok.com',
  'www.tiktok.com',
  'vm.tiktok.com',
  'vt.tiktok.com',
  'm.tiktok.com',
  'lite.tiktok.com',
]);

export function validatePlatformMediaUrl(
  rawUrl: string,
): { valid: true; url: string; platform: 'youtube' | 'tiktok' } | { valid: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, reason: 'Invalid URL syntax' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, reason: 'Only HTTP/HTTPS URLs are allowed' };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    return { valid: false, reason: 'Private or loopback addresses are blocked' };
  }

  if (ALLOWED_YOUTUBE_HOSTS.has(host)) {
    return { valid: true, url: parsed.toString(), platform: 'youtube' };
  }
  if (ALLOWED_TIKTOK_HOSTS.has(host)) {
    return { valid: true, url: parsed.toString(), platform: 'tiktok' };
  }

  return { valid: false, reason: `Unsupported domain: ${host}. Only YouTube and TikTok links are supported.` };
}

export function validateExternalDownloadUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Downloader returned unsafe protocol');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    throw new Error('Downloader returned restricted internal network URL');
  }
  return parsed.toString();
}
