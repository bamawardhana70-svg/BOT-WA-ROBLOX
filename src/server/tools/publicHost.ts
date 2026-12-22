import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express, { type Router } from 'express';

const SITES_ROOT = path.resolve(process.cwd(), '.baxdev-store', 'public-sites');
const MANIFEST_PATH = path.join(SITES_ROOT, 'manifest.json');

export const PUBLIC_HOST_MAX_ZIP_BYTES = 15 * 1024 * 1024; // 15 MB
export const PUBLIC_HOST_MAX_HTML_BYTES = 5 * 1024 * 1024; // 5 MB
export const PUBLIC_HOST_MAX_EXTRACTED_BYTES = 25 * 1024 * 1024; // 25 MB
export const PUBLIC_HOST_MAX_FILES = 250;
export const PUBLIC_HOST_MAX_SITES = 150;
export const PUBLIC_HOST_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
};

export interface HostedSiteRecord {
  slug: string;
  ownerId: string;
  title: string;
  entryFile: string;
  sourceType: 'html' | 'zip' | 'github';
  sourceLabel?: string;
  fileCount: number;
  totalBytes: number;
  views?: number;
  createdAt: number;
  updatedAt?: number;
  expiresAt: number;
}

export interface DeploySiteResult {
  site: HostedSiteRecord;
  url: string;
  shortUrl: string;
  baseUrl: string;
  isPreviewDomain: boolean;
}

function ensureSitesRoot(): void {
  fs.mkdirSync(SITES_ROOT, { recursive: true });
}

function loadManifest(): Record<string, HostedSiteRecord> {
  ensureSitesRoot();
  try {
    if (!fs.existsSync(MANIFEST_PATH)) return {};
    const raw = fs.readFileSync(MANIFEST_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, HostedSiteRecord>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveManifest(map: Record<string, HostedSiteRecord>): void {
  ensureSitesRoot();
  const tmp = `${MANIFEST_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf8');
  fs.renameSync(tmp, MANIFEST_PATH);
}

export function getPublicSiteBaseUrl(): string {
  const candidates = [
    process.env.PUBLIC_SITE_URL,
    process.env.RENDER_EXTERNAL_URL,
    process.env.APP_URL,
    process.env.VITE_APP_URL,
    `http://127.0.0.1:${process.env.PORT || 3000}`,
  ];
  for (const c of candidates) {
    const trimmed = String(c || '').trim().replace(/\/+$/, '');
    if (trimmed && /^https?:\/\//i.test(trimmed)) return trimmed;
  }
  return `http://127.0.0.1:${process.env.PORT || 3000}`;
}

export function isPreviewAuthDomain(url: string): boolean {
  return /^https?:\/\/ais-dev-[a-z0-9.-]+\.run\.app(?:[:/]|$)/i.test(url.trim());
}

/**
 * Rewrite root-relative HTML asset paths (href="/...", src="/...", action="/...")
 * so multi-file Vite/Tailwind/GitHub Pages ZIPs work cleanly under /site/<slug>/.
 */
function rewriteHtmlPathsForSlug(html: string, slug: string): string {
  const prefix = `/site/${slug}/`;
  return html.replace(
    /\b(href|src|action|poster)=(["'])\/(?!\/|site\/|s\/)([^"']*)\2/gi,
    (_m, attr: string, quote: string, rest: string) => `${attr}=${quote}${prefix}${rest}${quote}`,
  );
}

export function sanitizeSiteSlug(input?: string): string {
  const clean = (input || '')
    .toLowerCase()
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return clean;
}

function isValidSlug(slug: string): boolean {
  return /^[a-z0-9][a-z0-9-]{1,48}$/.test(slug);
}

function generateUniqueSlug(manifest: Record<string, HostedSiteRecord>, hint?: string): string {
  const base = sanitizeSiteSlug(hint);
  if (base && base.length >= 3 && !manifest[base]) {
    return base;
  }
  const prefix = base && base.length >= 2 ? base.slice(0, 26) : 'web';
  for (let i = 0; i < 20; i++) {
    const suffix = crypto.randomBytes(3).toString('hex');
    const candidate = `${prefix}-${suffix}`;
    if (!manifest[candidate]) return candidate;
  }
  return `web-${Date.now().toString(36)}`;
}

function pruneExpiredSites(manifest: Record<string, HostedSiteRecord>): boolean {
  const now = Date.now();
  let changed = false;
  for (const [slug, rec] of Object.entries(manifest)) {
    if (!rec || rec.expiresAt <= now) {
      delete manifest[slug];
      fs.rmSync(path.join(SITES_ROOT, slug), { recursive: true, force: true });
      changed = true;
    }
  }
  const entries = Object.values(manifest).sort((a, b) => a.createdAt - b.createdAt);
  while (entries.length >= PUBLIC_HOST_MAX_SITES) {
    const oldest = entries.shift();
    if (!oldest) break;
    delete manifest[oldest.slug];
    fs.rmSync(path.join(SITES_ROOT, oldest.slug), { recursive: true, force: true });
    changed = true;
  }
  return changed;
}

function extractHtmlTitle(html: string, fallback: string): string {
  const m = html.match(/<title[^>]*>([\s\S]{1,120}?)<\/title>/i);
  const title = m ? m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
  return title || fallback;
}

function buildDirectoryIndexHtml(title: string, files: string[]): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const rows = files
    .sort()
    .map(
      (f) =>
        `<li><a href="./${encodeURI(f)}">${esc(f)}</a></li>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${esc(title)} · BAXDEV Host</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; margin: 0; padding: 32px 18px; }
  main { max-width: 720px; margin: 0 auto; background: #1e293b; border: 1px solid #334155; border-radius: 14px; padding: 24px; }
  h1 { margin: 0 0 6px; font-size: 20px; }
  p { margin: 0 0 18px; color: #94a3b8; font-size: 13px; }
  ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 8px; }
  a { display: block; padding: 10px 14px; background: #0f172a; border: 1px solid #334155; border-radius: 8px; color: #38bdf8; text-decoration: none; word-break: break-all; }
  a:hover { border-color: #38bdf8; }
  footer { margin-top: 18px; font-size: 11px; color: #64748b; text-align: right; letter-spacing: 2px; }
</style>
</head>
<body>
<main>
  <h1>${esc(title)}</h1>
  <p>${files.length} file berhasil di-host. Pilih file untuk dibuka:</p>
  <ul>${rows}</ul>
  <footer>BAXDEV</footer>
</main>
</body>
</html>`;
}

function walkFilesRelative(rootDir: string, currentDir = rootDir): Array<{ rel: string; size: number }> {
  const out: Array<{ rel: string; size: number }> = [];
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFilesRelative(rootDir, full));
    } else if (entry.isFile()) {
      const stat = fs.statSync(full);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      out.push({ rel, size: stat.size });
    }
  }
  return out;
}

async function safeExtractZipWithPython(
  zipPath: string,
  destDir: string,
  maxFiles: number,
  maxTotalBytes: number,
): Promise<{ fileCount: number; totalBytes: number; strippedRoot: string | null }> {
  const pyScript = [
    'import json, os, stat, sys, zipfile',
    'zip_path, dest_dir, max_files, max_bytes = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])',
    'dest_real = os.path.realpath(dest_dir)',
    'with zipfile.ZipFile(zip_path, "r") as zf:',
    '    infos = [i for i in zf.infolist() if not i.is_dir()]',
    '    if len(infos) == 0:',
    '        raise SystemExit("ZIP kosong atau tidak memiliki file.")',
    '    if len(infos) > max_files:',
    '        raise SystemExit(f"Terlalu banyak file dalam ZIP ({len(infos)} > {max_files}).")',
    '    total = 0',
    '    clean_entries = []',
    '    for info in infos:',
    '        name = info.filename.replace("\\\\", "/")',
    '        if name.startswith("/") or ".." in name.split("/") or (len(name) >= 2 and name[1] == ":"):',
    '            continue',
    '        if name.startswith("__MACOSX/") or os.path.basename(name) == ".DS_Store":',
    '            continue',
    '        mode = (info.external_attr >> 16)',
    '        if stat.S_ISLNK(mode):',
    '            continue',
    '        total += info.file_size',
    '        if total > max_bytes:',
    '            raise SystemExit("Ukuran file hasil ekstrak melebihi batas 25 MB.")',
    '        clean_entries.append((info, name))',
    '    if not clean_entries:',
    '        raise SystemExit("Tidak ada file valid yang bisa diekstrak dari ZIP.")',
    '    tops = set(n.split("/")[0] for _, n in clean_entries if "/" in n)',
    '    has_root_file = any("/" not in n for _, n in clean_entries)',
    '    strip_prefix = (list(tops)[0] + "/") if (not has_root_file and len(tops) == 1) else ""',
    '    extracted = 0',
    '    written_bytes = 0',
    '    for info, name in clean_entries:',
    '        rel = name[len(strip_prefix):] if (strip_prefix and name.startswith(strip_prefix)) else name',
    '        if not rel or rel.endswith("/"):',
    '            continue',
    '        out_path = os.path.realpath(os.path.join(dest_real, rel))',
    '        if not out_path.startswith(dest_real + os.sep):',
    '            continue',
    '        os.makedirs(os.path.dirname(out_path), exist_ok=True)',
    '        with zf.open(info, "r") as src, open(out_path, "wb") as dst:',
    '            while True:',
    '                chunk = src.read(65536)',
    '                if not chunk:',
    '                    break',
    '                written_bytes += len(chunk)',
    '                if written_bytes > max_bytes:',
    '                    raise SystemExit("Ukuran file hasil ekstrak melebihi batas 25 MB.")',
    '                dst.write(chunk)',
    '        extracted += 1',
    '    print(json.dumps({"fileCount": extracted, "totalBytes": written_bytes, "strippedRoot": strip_prefix.rstrip("/") or None}))',
  ].join('\n');

  return await new Promise((resolve, reject) => {
    const proc = spawn(
      'python3',
      ['-c', pyScript, zipPath, destDir, String(maxFiles), String(maxTotalBytes)],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (c: Buffer) => {
      stdout += c.toString();
    });
    proc.stderr.on('data', (c: Buffer) => {
      stderr += c.toString();
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error((stderr || stdout || `Ekstrak ZIP gagal (exit ${code})`).trim().slice(0, 260)));
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch {
        reject(new Error('Gagal membaca ringkasan hasil ekstrak ZIP.'));
      }
    });
  });
}

function finalizeResult(site: HostedSiteRecord): DeploySiteResult {
  const baseUrl = getPublicSiteBaseUrl();
  return {
    site,
    baseUrl,
    url: `${baseUrl}/site/${site.slug}/`,
    shortUrl: `${baseUrl}/s/${site.slug}`,
    isPreviewDomain: isPreviewAuthDomain(baseUrl),
  };
}

function resolveDeploySlug(
  manifest: Record<string, HostedSiteRecord>,
  ownerId: string,
  hint?: string,
  updateSlug?: string,
  isAdmin = false,
): { slug: string; existing?: HostedSiteRecord } {
  if (updateSlug && updateSlug.trim()) {
    const normalized = updateSlug.trim().toLowerCase().replace(/^\/?(?:site|s)\//, '').replace(/\/+$/, '');
    if (!isValidSlug(normalized)) {
      throw new Error(`Slug "${updateSlug}" tidak valid.`);
    }
    const existing = manifest[normalized];
    if (!existing) {
      throw new Error(`Site "${normalized}" tidak ditemukan. Gunakan .public untuk membuat baru.`);
    }
    if (!isAdmin && existing.ownerId !== ownerId) {
      throw new Error('Kamu tidak punya izin memperbarui site milik user lain.');
    }
    return { slug: normalized, existing };
  }
  return { slug: generateUniqueSlug(manifest, hint) };
}

export async function deployHtmlSite(params: {
  ownerId: string;
  html: string;
  slugHint?: string;
  updateSlug?: string;
  isAdmin?: boolean;
  fileName?: string;
  sourceLabel?: string;
}): Promise<DeploySiteResult> {
  const htmlBuf = Buffer.from(params.html, 'utf8');
  if (htmlBuf.length === 0) throw new Error('File HTML kosong.');
  if (htmlBuf.length > PUBLIC_HOST_MAX_HTML_BYTES) {
    throw new Error(`Ukuran HTML terlalu besar (maksimal 5 MB).`);
  }

  const manifest = loadManifest();
  pruneExpiredSites(manifest);
  const { slug, existing } = resolveDeploySlug(
    manifest,
    params.ownerId,
    params.slugHint || params.fileName,
    params.updateSlug,
    params.isAdmin,
  );
  const siteDir = path.join(SITES_ROOT, slug);
  fs.rmSync(siteDir, { recursive: true, force: true });
  fs.mkdirSync(siteDir, { recursive: true });

  const trimmed = params.html.trim();
  const looksFullDoc = /<!doctype|<html\b/i.test(trimmed);
  const baseHtml = looksFullDoc
    ? params.html
    : `<!doctype html><html lang="id"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${sanitizeSiteSlug(params.fileName || slug) || 'BAXDEV Site'}</title></head><body>${params.html}</body></html>`;
  const finalHtml = rewriteHtmlPathsForSlug(baseHtml, slug);

  const indexPath = path.join(siteDir, 'index.html');
  fs.writeFileSync(indexPath, finalHtml, 'utf8');
  const sizeBytes = Buffer.byteLength(finalHtml, 'utf8');
  const now = Date.now();
  const site: HostedSiteRecord = {
    slug,
    ownerId: existing?.ownerId || params.ownerId,
    title: extractHtmlTitle(finalHtml, params.fileName || slug),
    entryFile: 'index.html',
    sourceType: 'html',
    sourceLabel: params.sourceLabel || params.fileName || 'index.html',
    fileCount: 1,
    totalBytes: sizeBytes,
    views: existing?.views ?? 0,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    expiresAt: now + PUBLIC_HOST_TTL_MS,
  };

  manifest[slug] = site;
  saveManifest(manifest);
  return finalizeResult(site);
}

export async function deployZipSite(params: {
  ownerId: string;
  zipBuffer: Buffer;
  slugHint?: string;
  updateSlug?: string;
  isAdmin?: boolean;
  fileName?: string;
  sourceType?: 'zip' | 'github';
  sourceLabel?: string;
}): Promise<DeploySiteResult> {
  if (!params.zipBuffer || params.zipBuffer.length === 0) {
    throw new Error('File ZIP kosong.');
  }
  if (params.zipBuffer.length > PUBLIC_HOST_MAX_ZIP_BYTES) {
    throw new Error('Ukuran ZIP melebihi batas 15 MB untuk hosting cepat.');
  }

  const manifest = loadManifest();
  pruneExpiredSites(manifest);
  const { slug, existing } = resolveDeploySlug(
    manifest,
    params.ownerId,
    params.slugHint || params.fileName,
    params.updateSlug,
    params.isAdmin,
  );
  const siteDir = path.join(SITES_ROOT, slug);
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'baxdev-site-'));
  const zipPath = path.join(tmpDir, 'site.zip');

  try {
    await fs.promises.writeFile(zipPath, params.zipBuffer);
    fs.rmSync(siteDir, { recursive: true, force: true });
    fs.mkdirSync(siteDir, { recursive: true });

    const extracted = await safeExtractZipWithPython(
      zipPath,
      siteDir,
      PUBLIC_HOST_MAX_FILES,
      PUBLIC_HOST_MAX_EXTRACTED_BYTES,
    );

    const files = walkFilesRelative(siteDir);
    if (files.length === 0) {
      throw new Error('Tidak ada file hasil ekstrak di dalam ZIP.');
    }

    // Rewrite root-relative paths inside extracted HTML files so assets load under /site/<slug>/
    for (const f of files) {
      if (/\.html?$/i.test(f.rel) && f.size <= 2 * 1024 * 1024) {
        try {
          const fullPath = path.join(siteDir, f.rel);
          const orig = fs.readFileSync(fullPath, 'utf8');
          const rewritten = rewriteHtmlPathsForSlug(orig, slug);
          if (rewritten !== orig) {
            fs.writeFileSync(fullPath, rewritten, 'utf8');
          }
        } catch {
          // leave unreadable file untouched
        }
      }
    }

    const relPaths = files.map((f) => f.rel);
    let entryFile = relPaths.find((r) => r.toLowerCase() === 'index.html') || '';
    if (!entryFile) {
      entryFile = relPaths.find((r) => r.toLowerCase() === 'index.htm') || '';
    }
    if (!entryFile) {
      const nestedIndex = relPaths
        .filter((r) => /(?:^|\/)index\.html?$/i.test(r))
        .sort((a, b) => a.length - b.length)[0];
      if (nestedIndex) {
        entryFile = nestedIndex;
      }
    }
    if (!entryFile) {
      const firstHtml = relPaths
        .filter((r) => /\.html?$/i.test(r))
        .sort((a, b) => a.length - b.length)[0];
      if (firstHtml) {
        entryFile = firstHtml;
      }
    }

    let title = params.sourceLabel || params.fileName || slug;
    if (entryFile && /\.html?$/i.test(entryFile)) {
      try {
        const htmlContent = fs.readFileSync(path.join(siteDir, entryFile), 'utf8');
        title = extractHtmlTitle(htmlContent, title);
      } catch {
        // ignore
      }
    } else {
      // Create a neat index listing all uploaded files so root never 404s
      const idxHtml = buildDirectoryIndexHtml(title, relPaths.slice(0, 120));
      fs.writeFileSync(path.join(siteDir, 'index.html'), idxHtml, 'utf8');
      entryFile = 'index.html';
    }

    const now = Date.now();
    const site: HostedSiteRecord = {
      slug,
      ownerId: existing?.ownerId || params.ownerId,
      title,
      entryFile,
      sourceType: params.sourceType || 'zip',
      sourceLabel: params.sourceLabel || params.fileName || 'site.zip',
      fileCount: extracted.fileCount,
      totalBytes: extracted.totalBytes,
      views: existing?.views ?? 0,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      expiresAt: now + PUBLIC_HOST_TTL_MS,
    };

    manifest[slug] = site;
    saveManifest(manifest);
    return finalizeResult(site);
  } catch (err) {
    if (!existing) fs.rmSync(siteDir, { recursive: true, force: true });
    throw err;
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function listSitesForOwner(ownerId: string): DeploySiteResult[] {
  const manifest = loadManifest();
  if (pruneExpiredSites(manifest)) saveManifest(manifest);
  return Object.values(manifest)
    .filter((s) => s.ownerId === ownerId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(finalizeResult);
}

export function deleteSiteForOwner(
  ownerId: string,
  rawSlug: string,
  isAdmin = false,
): { deleted: boolean; reason?: string } {
  const slug = rawSlug.trim().toLowerCase().replace(/^\/?(?:site|s)\//, '').replace(/\/+$/, '');
  if (!isValidSlug(slug)) return { deleted: false, reason: 'Slug site tidak valid.' };
  const manifest = loadManifest();
  const rec = manifest[slug];
  if (!rec) return { deleted: false, reason: `Site "${slug}" tidak ditemukan.` };
  if (!isAdmin && rec.ownerId !== ownerId) {
    return { deleted: false, reason: 'Kamu tidak punya izin menghapus site milik user lain.' };
  }
  delete manifest[slug];
  saveManifest(manifest);
  fs.rmSync(path.join(SITES_ROOT, slug), { recursive: true, force: true });
  return { deleted: true };
}

function sendSafeStaticFile(res: express.Response, siteDir: string, filePath: string): void {
  const realSiteDir = path.resolve(siteDir);
  const resolved = path.resolve(filePath);
  if (resolved !== realSiteDir && !resolved.startsWith(realSiteDir + path.sep)) {
    res.status(403).send('Forbidden');
    return;
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    res.status(404).send('File tidak ditemukan');
    return;
  }
  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_BY_EXT[ext] || 'application/octet-stream';
  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(resolved);
}

export function createPublicSitesRouter(): Router {
  const router = express.Router();

  // Short alias redirect: /s/:slug -> /site/:slug/
  router.get('/s/:slug', (req, res) => {
    const slug = String(req.params.slug || '').toLowerCase();
    if (!isValidSlug(slug)) {
      res.status(404).send('Site tidak ditemukan');
      return;
    }
    res.redirect(302, `/site/${slug}/`);
  });

  // Ensure trailing slash on root so relative CSS/JS/img links resolve cleanly
  router.get('/site/:slug', (req, res, next) => {
    if (req.originalUrl.split('?')[0].endsWith('/')) {
      next();
      return;
    }
    const slug = String(req.params.slug || '').toLowerCase();
    if (!isValidSlug(slug)) {
      res.status(404).send('Site tidak ditemukan');
      return;
    }
    res.redirect(302, `/site/${slug}/`);
  });

  router.get('/site/:slug/*', (req, res) => {
    const slug = String(req.params.slug || '').toLowerCase();
    if (!isValidSlug(slug)) {
      res.status(404).send('Site tidak ditemukan');
      return;
    }
    const manifest = loadManifest();
    const rec = manifest[slug];
    if (!rec || rec.expiresAt <= Date.now()) {
      res.status(404).type('text/html').send(
        `<!doctype html><html lang="id"><head><meta charset="utf-8"><title>Site Tidak Ditemukan</title></head><body style="font-family:sans-serif;background:#0f172a;color:#e2e8f0;padding:40px;text-align:center"><h2>Site "${slug}" tidak ditemukan atau sudah kedaluwarsa.</h2><p>Upload ulang file HTML/ZIP dengan perintah <b>.public</b> di bot.</p></body></html>`,
      );
      return;
    }

    const siteDir = path.join(SITES_ROOT, slug);
    const wildcard = String((req.params as Record<string, string>)[0] || '').replace(/^\/+/, '');
    if (!wildcard) {
      // Track root page view count (debounced best-effort)
      rec.views = (rec.views || 0) + 1;
      manifest[slug] = rec;
      try {
        saveManifest(manifest);
      } catch {
        // non-fatal
      }
      if (rec.entryFile && rec.entryFile !== 'index.html' && !fs.existsSync(path.join(siteDir, 'index.html'))) {
        res.redirect(302, `/site/${slug}/${encodeURI(rec.entryFile)}`);
        return;
      }
      sendSafeStaticFile(res, siteDir, path.join(siteDir, 'index.html'));
      return;
    }

    let decoded = wildcard;
    try {
      decoded = decodeURIComponent(wildcard);
    } catch {
      res.status(400).send('Bad path');
      return;
    }
    const target = path.join(siteDir, decoded);
    if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
      const idx = path.join(target, 'index.html');
      if (fs.existsSync(idx)) {
        sendSafeStaticFile(res, siteDir, idx);
        return;
      }
    }
    sendSafeStaticFile(res, siteDir, target);
  });

  return router;
}
