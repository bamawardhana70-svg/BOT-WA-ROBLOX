import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import sharp from 'sharp';
import { resolveFfmpegPath } from '../audio/ffmpeg.js';
import {
  getRemotionImportMapHtml,
  looksLikeRemotionOrReactCode,
  looksLikeTsOrJsxCode,
  transpileTsxToEsm,
} from './remotionRuntime.js';

const execFileAsync = promisify(execFile);
const TMP_RENDER_BASE = path.resolve('/tmp/baxdev-webrender');
const LOCAL_BROWSER_CACHE = path.resolve(process.cwd(), '.baxdev-browsers');

let sharedBrowser: Browser | null = null;
let sharedBrowserPromise: Promise<Browser> | null = null;
let browserInstallPromise: Promise<string> | null = null;
let browserIdleTimer: NodeJS.Timeout | null = null;
let activeRenderJobs = 0;
const MAX_CONCURRENT_JOBS = 2;
const jobWaiters: Array<() => void> = [];

export type InstallableBrowserTarget = 'chromium-headless-shell' | 'chromium' | 'firefox';

async function injectBaxdevWatermark(page: Page): Promise<void> {
  await page
    .evaluate(() => {
      if (document.getElementById('__baxdev_wm')) return;
      const el = document.createElement('div');
      el.id = '__baxdev_wm';
      el.textContent = 'BAXDEV';
      Object.assign(el.style, {
        position: 'fixed',
        right: '14px',
        bottom: '12px',
        zIndex: '2147483647',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontSize: '11px',
        fontWeight: '700',
        lineHeight: '1',
        letterSpacing: '0.2em',
        color: 'rgba(255, 255, 255, 0.62)',
        background: 'rgba(9, 9, 11, 0.36)',
        border: '1px solid rgba(255, 255, 255, 0.14)',
        borderRadius: '6px',
        padding: '4px 8px',
        textShadow: '0 1px 4px rgba(0, 0, 0, 0.65)',
        backdropFilter: 'blur(4px)',
        pointerEvents: 'none',
        userSelect: 'none',
      });
      (document.body || document.documentElement).appendChild(el);
    })
    .catch(() => {});
}

export async function acquireRenderSlot(): Promise<void> {
  if (activeRenderJobs < MAX_CONCURRENT_JOBS) {
    activeRenderJobs += 1;
    return;
  }
  await new Promise<void>((resolve) => {
    jobWaiters.push(resolve);
  });
  activeRenderJobs += 1;
}

export function releaseRenderSlot(): void {
  activeRenderJobs = Math.max(0, activeRenderJobs - 1);
  const next = jobWaiters.shift();
  if (next) next();
}

export function ensureRenderWorkDir(): string {
  if (!fs.existsSync(TMP_RENDER_BASE)) {
    fs.mkdirSync(TMP_RENDER_BASE, { recursive: true });
  }
  const jobDir = path.resolve(TMP_RENDER_BASE, `job_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`);
  if (!jobDir.startsWith(TMP_RENDER_BASE + path.sep)) {
    throw new Error('Invalid render temp path');
  }
  fs.mkdirSync(jobDir, { recursive: true });
  return jobDir;
}

export function safeResolveInDir(baseDir: string, filename: string): string {
  const safeBase = path.resolve(baseDir);
  const resolved = path.resolve(safeBase, path.basename(filename));
  if (!resolved.startsWith(safeBase + path.sep)) {
    throw new Error('Invalid file path');
  }
  return resolved;
}

function scanPlaywrightCacheDir(cacheDir: string): string[] {
  const found: string[] = [];
  if (!cacheDir || !fs.existsSync(cacheDir)) return found;
  try {
    const directCandidates = [
      path.join(cacheDir, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
      path.join(cacheDir, 'chrome-linux64', 'chrome'),
      path.join(cacheDir, 'firefox', 'firefox'),
    ];
    for (const d of directCandidates) {
      if (fs.existsSync(d)) found.push(d);
    }

    const dirs = fs.readdirSync(cacheDir);
    for (const d of dirs) {
      const sub = path.join(cacheDir, d);
      const bins = [
        path.join(sub, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
        path.join(sub, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'),
        path.join(sub, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
        path.join(sub, 'chrome-headless-shell-mac-x64', 'chrome-headless-shell'),
        path.join(sub, 'chrome-linux64', 'chrome'),
        path.join(sub, 'chrome-linux', 'chrome'),
        path.join(sub, 'chrome-win64', 'chrome.exe'),
        path.join(sub, 'chrome-win', 'chrome.exe'),
        path.join(sub, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(sub, 'chrome-mac-x64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(sub, 'firefox', 'firefox'),
        path.join(sub, 'firefox', 'firefox.exe'),
      ];
      for (const b of bins) {
        if (fs.existsSync(b)) found.push(b);
      }
    }
  } catch {
    // ignore scan errors
  }
  return found;
}

function isChromiumBinaryPath(binPath: string): boolean {
  const lower = binPath.toLowerCase();
  return !lower.includes('firefox');
}

export function listInstalledBrowsers(): string[] {
  const results = new Set<string>();
  const envAndSystemCandidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    process.env.CHROME_PATH,
    process.env.CHROMIUM_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/local/bin/chromium',
    '/usr/bin/brave-browser',
    '/usr/bin/microsoft-edge',
    '/snap/bin/chromium',
    '/data/data/com.termux/files/usr/bin/chromium',
    '/data/data/com.termux/files/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ];

  for (const c of envAndSystemCandidates) {
    if (c && fs.existsSync(c)) results.add(c);
  }

  try {
    const pwDefault = chromium.executablePath();
    if (pwDefault && fs.existsSync(pwDefault)) results.add(pwDefault);
  } catch {
    // ignore
  }

  const cacheDirs = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    LOCAL_BROWSER_CACHE,
    '/ms-playwright',
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright'),
  ].filter((x): x is string => Boolean(x));

  for (const dir of cacheDirs) {
    for (const p of scanPlaywrightCacheDir(dir)) {
      results.add(p);
    }
  }

  return Array.from(results);
}

export function findInstalledBrowserExecutable(): string | null {
  const all = listInstalledBrowsers();
  return all.find(isChromiumBinaryPath) || null;
}

function resolvePlaywrightCliPath(): string {
  const cliPath = path.resolve(process.cwd(), 'node_modules', 'playwright-core', 'cli.js');
  if (!fs.existsSync(cliPath)) {
    throw new Error('Playwright CLI tidak ditemukan di node_modules.');
  }
  return cliPath;
}

function isDirWritable(dirPath: string): boolean {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    const probe = path.join(dirPath, `.probe_${Date.now()}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

export async function installBrowserEngine(
  target: InstallableBrowserTarget = 'chromium-headless-shell',
  options: { withDeps?: boolean } = {},
): Promise<{
  target: InstallableBrowserTarget;
  executablePath: string | null;
  cacheDir: string;
  elapsedMs: number;
  output: string;
}> {
  const allowedTargets: InstallableBrowserTarget[] = ['chromium-headless-shell', 'chromium', 'firefox'];
  if (!allowedTargets.includes(target)) {
    throw new Error('Target browser tidak didukung.');
  }

  const startedAt = Date.now();
  const preferredCache =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    (isDirWritable('/ms-playwright') ? '/ms-playwright' : LOCAL_BROWSER_CACHE);

  const cliPath = resolvePlaywrightCliPath();
  const args = [cliPath, 'install', target];
  if (options.withDeps) {
    args.push('--with-deps');
  }

  const { stdout, stderr } = await execFileAsync(process.execPath, args, {
    timeout: 240_000,
    maxBuffer: 8 * 1024 * 1024,
    env: {
      ...process.env,
      PLAYWRIGHT_BROWSERS_PATH: preferredCache,
    },
  });

  // Reset cached browser handle if reinstalling
  if (sharedBrowser) {
    const old = sharedBrowser;
    sharedBrowser = null;
    await old.close().catch(() => {});
  }

  const allInstalled = listInstalledBrowsers();
  const detected =
    target === 'firefox'
      ? allInstalled.find((p) => p.toLowerCase().includes('firefox')) || findInstalledBrowserExecutable()
      : findInstalledBrowserExecutable();
  const combinedOutput = [stdout, stderr].filter(Boolean).join('\n').trim();

  return {
    target,
    executablePath: detected,
    cacheDir: preferredCache,
    elapsedMs: Date.now() - startedAt,
    output: combinedOutput.slice(-1000),
  };
}

export async function ensureChromiumExecutable(): Promise<string> {
  const existing = findInstalledBrowserExecutable();
  if (existing) return existing;

  if (!browserInstallPromise) {
    browserInstallPromise = installBrowserEngine('chromium-headless-shell')
      .then((res) => {
        if (!res.executablePath) {
          throw new Error('Instalasi Chromium selesai tetapi file binary tidak ditemukan.');
        }
        return res.executablePath;
      })
      .finally(() => {
        browserInstallPromise = null;
      });
  }

  return browserInstallPromise;
}

export function getBrowserEnvironmentStatus(): {
  installedBrowsers: string[];
  activeBrowser: string | null;
  ffmpegPath: string;
  ffmpegReady: boolean;
  platform: string;
  arch: string;
  freeMemMb: number;
  totalMemMb: number;
  localCacheDir: string;
} {
  const installedBrowsers = listInstalledBrowsers();
  const ffmpegPath = resolveFfmpegPath();
  const ffmpegReady = ffmpegPath !== 'ffmpeg' ? fs.existsSync(ffmpegPath) : true;
  return {
    installedBrowsers,
    activeBrowser: installedBrowsers[0] || null,
    ffmpegPath,
    ffmpegReady,
    platform: process.platform,
    arch: process.arch,
    freeMemMb: Math.round(os.freemem() / (1024 * 1024)),
    totalMemMb: Math.round(os.totalmem() / (1024 * 1024)),
    localCacheDir: LOCAL_BROWSER_CACHE,
  };
}

export function scheduleBrowserIdleShutdown(): void {
  if (browserIdleTimer) clearTimeout(browserIdleTimer);
  browserIdleTimer = setTimeout(() => {
    if (activeRenderJobs === 0 && sharedBrowser) {
      const b = sharedBrowser;
      sharedBrowser = null;
      void b.close().catch(() => {});
    }
  }, 120_000);
}

export async function getChromiumBrowser(): Promise<Browser> {
  if (sharedBrowser && sharedBrowser.isConnected()) {
    scheduleBrowserIdleShutdown();
    return sharedBrowser;
  }
  if (sharedBrowserPromise) {
    return sharedBrowserPromise;
  }
  const executablePath = await ensureChromiumExecutable();
  sharedBrowserPromise = chromium
    .launch({
      executablePath,
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--disable-background-networking',
        '--disable-default-apps',
        '--disable-extensions',
        '--mute-audio',
      ],
    })
    .then((b) => {
      sharedBrowser = b;
      b.on('disconnected', () => {
        if (sharedBrowser === b) sharedBrowser = null;
      });
      scheduleBrowserIdleShutdown();
      return b;
    })
    .finally(() => {
      sharedBrowserPromise = null;
    });

  return sharedBrowserPromise;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let val = 0;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    val = (val << 8) + n;
  }
  return val >>> 0;
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const cleaned = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!cleaned) return true;

  // Handle IPv4-mapped IPv6 e.g. ::ffff:127.0.0.1
  if (cleaned.startsWith('::ffff:')) {
    const mapped = cleaned.slice(7);
    if (net.isIPv4(mapped)) {
      return isBlockedIpAddress(mapped);
    }
  }

  if (net.isIPv4(cleaned)) {
    const num = ipv4ToInt(cleaned);
    if (num === null) return true;
    const inRange = (cidrBase: string, prefixLen: number): boolean => {
      const baseNum = ipv4ToInt(cidrBase);
      if (baseNum === null) return false;
      const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
      return (num & mask) === (baseNum & mask);
    };
    return (
      inRange('0.0.0.0', 8) ||
      inRange('10.0.0.0', 8) ||
      inRange('100.64.0.0', 10) ||
      inRange('127.0.0.0', 8) ||
      inRange('169.254.0.0', 16) ||
      inRange('172.16.0.0', 12) ||
      inRange('192.0.0.0', 24) ||
      inRange('192.168.0.0', 16) ||
      inRange('198.18.0.0', 15) ||
      inRange('224.0.0.0', 4) ||
      inRange('240.0.0.0', 4)
    );
  }

  if (net.isIPv6(cleaned)) {
    if (cleaned === '::' || cleaned === '::1') return true;
    if (cleaned.startsWith('fe80:') || cleaned.startsWith('fc') || cleaned.startsWith('fd')) {
      return true;
    }
    return false;
  }

  return true;
}

export async function validateSafePublicUrl(rawInput: string): Promise<URL> {
  let candidate = rawInput.trim();
  if (!candidate) {
    throw new Error('URL tidak boleh kosong.');
  }
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('Format URL tidak valid.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Hanya protokol http:// dan https:// yang diizinkan.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL dengan kredensial inline tidak diizinkan.');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new Error('Host lokal atau internal tidak diizinkan.');
  }

  if (net.isIP(hostname)) {
    if (isBlockedIpAddress(hostname)) {
      throw new Error('Alamat IP privat atau lokal tidak diizinkan.');
    }
    return parsed;
  }

  const records = await dns.lookup(hostname, { all: true }).catch(() => []);
  if (!records || records.length === 0) {
    throw new Error(`Domain "${hostname}" tidak ditemukan (DNS gagal).`);
  }
  for (const rec of records) {
    if (isBlockedIpAddress(rec.address)) {
      throw new Error('Domain mengarah ke alamat IP lokal/privat yang diblokir.');
    }
  }

  return parsed;
}

export async function attachSsrfRouteGuard(
  context: BrowserContext,
  options: { sandboxAllowedCdnOnly?: boolean } = {},
): Promise<void> {
  const allowedCdnHosts = new Set([
    'cdn.jsdelivr.net',
    'unpkg.com',
    'cdnjs.cloudflare.com',
    'esm.sh',
    'esm.run',
    'cdn.skypack.dev',
    'ga.jspm.io',
    'fonts.googleapis.com',
    'fonts.gstatic.com',
  ]);

  await context.route('**/*', async (route) => {
    const reqUrl = route.request().url();
    if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:') || reqUrl === 'about:blank') {
      await route.continue();
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(reqUrl);
    } catch {
      await route.abort();
      return;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      await route.abort();
      return;
    }

    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === 'metadata.google.internal' ||
      (net.isIP(host) && isBlockedIpAddress(host))
    ) {
      await route.abort();
      return;
    }

    if (options.sandboxAllowedCdnOnly && !allowedCdnHosts.has(host)) {
      await route.abort();
      return;
    }

    try {
      const records = await dns.lookup(host, { all: true });
      if (!records.length || records.some((r) => isBlockedIpAddress(r.address))) {
        await route.abort();
        return;
      }
    } catch {
      await route.abort();
      return;
    }

    await route.continue();
  });
}

export async function encodeFramesToMp4(framePaths: string[], fps: number, outMp4Path: string): Promise<Buffer> {
  if (framePaths.length === 0) {
    throw new Error('Tidak ada frame video yang berhasil dirender.');
  }
  const workDir = path.dirname(framePaths[0]);
  const pattern = safeResolveInDir(workDir, 'frame_%04d.jpg');
  const ffmpeg = resolveFfmpegPath();

  await execFileAsync(
    ffmpeg,
    [
      '-y',
      '-framerate',
      String(fps),
      '-i',
      pattern,
      '-vf',
      'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      '-an',
      outMp4Path,
    ],
    { timeout: 60_000 },
  );

  const mp4 = fs.readFileSync(outMp4Path);
  if (mp4.length < 1024) {
    throw new Error('File video MP4 hasil render kosong.');
  }
  return mp4;
}

export type SsWebMode = 'desktop' | 'mobile' | 'full' | 'mp4';

export interface SsWebResult {
  kind: 'img' | 'mp4';
  buffer: Buffer;
  mode: SsWebMode;
  title: string;
  finalUrl: string;
  width: number;
  height: number;
  elapsedMs: number;
}

export async function captureWebsiteMedia(
  rawUrl: string,
  mode: SsWebMode = 'desktop',
  durationSec = 5,
): Promise<SsWebResult> {
  const startedAt = Date.now();
  const safeUrl = await validateSafePublicUrl(rawUrl);

  await acquireRenderSlot();
  let context: BrowserContext | null = null;
  let workDir: string | null = null;

  try {
    const browser = await getChromiumBrowser();
    const isMobile = mode === 'mobile';
    const viewport = isMobile
      ? { width: 390, height: 844 }
      : mode === 'mp4'
        ? { width: 1024, height: 640 }
        : { width: 1280, height: 800 };

    context = await browser.newContext({
      viewport,
      deviceScaleFactor: isMobile ? 2 : 1,
      isMobile,
      hasTouch: isMobile,
      userAgent: isMobile
        ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    });

    await attachSsrfRouteGuard(context, { sandboxAllowedCdnOnly: false });
    const page = await context.newPage();
    page.setDefaultTimeout(25_000);

    await page.goto(safeUrl.toString(), { waitUntil: 'domcontentloaded', timeout: 25_000 });
    await page.waitForLoadState('networkidle', { timeout: 6_000 }).catch(() => {});
    await page.waitForTimeout(700);

    const finalUrlRaw = page.url();
    await validateSafePublicUrl(finalUrlRaw);
    const title = (await page.title().catch(() => '')) || safeUrl.hostname;

    if (mode === 'mp4') {
      workDir = ensureRenderWorkDir();
      const clampedSec = Math.max(2, Math.min(8, Math.round(durationSec)));
      const fps = 15;
      const totalFrames = clampedSec * fps;
      const framePaths: string[] = [];

      const totalScrollable = await page.evaluate(() => {
        const doc = document.documentElement;
        const body = document.body;
        return Math.max(0, Math.min(8000, (doc?.scrollHeight || body?.scrollHeight || 0) - window.innerHeight));
      });

      await injectBaxdevWatermark(page);
      for (let i = 0; i < totalFrames; i += 1) {
        if (totalScrollable > 20) {
          const progress = i / Math.max(1, totalFrames - 1);
          const eased = progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2;
          const y = Math.round(totalScrollable * eased);
          await page.evaluate((scrollY) => window.scrollTo(0, scrollY), y);
        }
        const frameFile = safeResolveInDir(workDir, `frame_${String(i + 1).padStart(4, '0')}.jpg`);
        const frameBuf = await page.screenshot({ type: 'jpeg', quality: 88 });
        fs.writeFileSync(frameFile, frameBuf);
        framePaths.push(frameFile);
        await page.waitForTimeout(Math.round(1000 / fps));
      }

      const outMp4 = safeResolveInDir(workDir, 'ssweb.mp4');
      const mp4Buffer = await encodeFramesToMp4(framePaths, fps, outMp4);

      return {
        kind: 'mp4',
        buffer: mp4Buffer,
        mode,
        title,
        finalUrl: finalUrlRaw,
        width: viewport.width,
        height: viewport.height,
        elapsedMs: Date.now() - startedAt,
      };
    }

    await injectBaxdevWatermark(page);
    const rawShot = await page.screenshot({
      type: 'png',
      fullPage: mode === 'full',
      animations: 'allow',
    });

    // Ensure fullPage ultra-tall screenshots stay crisp and within WhatsApp image limits
    let outBuffer: Buffer = rawShot;
    let meta = await sharp(outBuffer).metadata();
    if (mode === 'full' && (meta.height || 0) > 6500) {
      outBuffer = await sharp(rawShot)
        .extract({ left: 0, top: 0, width: meta.width || 1280, height: 6500 })
        .jpeg({ quality: 90 })
        .toBuffer();
      meta = await sharp(outBuffer).metadata();
    } else if (outBuffer.length > 4 * 1024 * 1024) {
      outBuffer = await sharp(rawShot).jpeg({ quality: 90 }).toBuffer();
      meta = await sharp(outBuffer).metadata();
    }

    return {
      kind: 'img',
      buffer: outBuffer,
      mode,
      title,
      finalUrl: finalUrlRaw,
      width: meta.width || viewport.width,
      height: meta.height || viewport.height,
      elapsedMs: Date.now() - startedAt,
    };
  } finally {
    if (context) await context.close().catch(() => {});
    if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
    releaseRenderSlot();
    scheduleBrowserIdleShutdown();
  }
}

export type RenderJsFormat = 'auto' | 'img' | 'mp4';

export interface RenderJsResult {
  kind: 'img' | 'mp4';
  buffer: Buffer;
  width: number;
  height: number;
  durationSec: number;
  consoleLogs: string[];
  elapsedMs: number;
}

export const RENDER_JS_DEMOS: Record<string, { label: string; format: 'img' | 'mp4'; code: string }> = {
  galaxy: {
    label: 'Spiral Galaxy Animation (MP4)',
    format: 'mp4',
    code: `const stars = Array.from({ length: 280 }, (_, i) => ({
  angle: i * 0.28,
  radius: 10 + i * 1.25,
  size: (i % 4) + 1.2,
  hue: (i * 2.1) % 360
}));
function draw(t) {
  ctx.fillStyle = 'rgba(7, 10, 24, 0.24)';
  ctx.fillRect(0, 0, W, H);
  const cx = W / 2, cy = H / 2;
  for (const s of stars) {
    const a = s.angle + t * (1.8 - s.radius / 500);
    const x = cx + Math.cos(a) * s.radius;
    const y = cy + Math.sin(a) * s.radius;
    ctx.beginPath();
    ctx.arc(x, y, s.size, 0, Math.PI * 2);
    ctx.fillStyle = \`hsl(\${(s.hue + t * 45) % 360}, 95%, 68%)\`;
    ctx.fill();
  }
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 28px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('BAXDEV RENDER JS', cx, H - 38);
}`,
  },
  matrix: {
    label: 'Matrix Neon Rain (MP4)',
    format: 'mp4',
    code: `const cols = Math.floor(W / 20);
const drops = Array.from({ length: cols }, (_, i) => (i * 7) % 30);
const chars = '01BAXDEV<>[]{}#@*';
ctx.fillStyle = '#020905';
ctx.fillRect(0, 0, W, H);
function draw() {
  ctx.fillStyle = 'rgba(2, 10, 6, 0.16)';
  ctx.fillRect(0, 0, W, H);
  ctx.font = 'bold 18px monospace';
  for (let i = 0; i < drops.length; i++) {
    const ch = chars[Math.floor(Math.random() * chars.length)];
    ctx.fillStyle = i % 5 === 0 ? '#a7ffcb' : '#00ff88';
    ctx.fillText(ch, i * 20, drops[i] * 20);
    if (drops[i] * 20 > H && Math.random() > 0.92) drops[i] = 0;
    drops[i]++;
  }
}`,
  },
  clock: {
    label: 'Neon Cyber Clock (MP4)',
    format: 'mp4',
    code: `function draw(t) {
  ctx.fillStyle = '#090d16';
  ctx.fillRect(0, 0, W, H);
  const cx = W / 2, cy = H / 2, r = Math.min(W, H) * 0.34;
  ctx.strokeStyle = '#1f2a44';
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = '#00f2fe';
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + ((t % 4) / 4) * Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 54px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(t.toFixed(2) + 's', cx, cy);
}`,
  },
  card: {
    label: 'Neon Gradient Card (IMG)',
    format: 'img',
    code: `document.body.innerHTML = \`
  <div style="width:100vw;height:100vh;display:flex;align-items:center;justify-content:center;background:radial-gradient(circle at 20% 20%,#1e1b4b,#09090b);font-family:system-ui,sans-serif;color:#fff;">
    <div style="padding:48px 56px;border-radius:28px;background:rgba(255,255,255,0.06);border:1px solid rgba(56,189,248,0.45);box-shadow:0 24px 80px rgba(14,165,233,0.28);text-align:center;">
      <div style="font-size:15px;letter-spacing:4px;color:#38bdf8;font-weight:700;">BAXDEV STUDIO</div>
      <div style="font-size:48px;font-weight:900;margin:14px 0;background:linear-gradient(90deg,#38bdf8,#a855f7,#ec4899);-webkit-background-clip:text;-webkit-text-fill-color:transparent;">RENDER JS ENGINE</div>
      <div style="font-size:18px;color:#cbd5e1;">HTML · CSS · Canvas 2D · IMG & MP4</div>
    </div>
  </div>
\`;`,
  },
  remotion: {
    label: 'Remotion Spring Intro (MP4)',
    format: 'mp4',
    code: `import { AbsoluteFill, useCurrentFrame, useVideoConfig, interpolate, spring, Sequence } from 'remotion';

export const RemotionDemo = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const pop = spring({ frame, fps, config: { damping: 11, stiffness: 120 } });
  const fade = interpolate(frame, [0, 18], [0, 1], { extrapolateRight: 'clamp' });
  const badgeSlide = spring({ frame: Math.max(0, frame - 14), fps, config: { damping: 14 } });

  return (
    <AbsoluteFill
      style={{
        background: 'radial-gradient(circle at 25% 20%, #1e1b4b 0%, #090d16 70%)',
        justifyContent: 'center',
        alignItems: 'center',
        fontFamily: 'system-ui, sans-serif',
        color: '#f8fafc',
      }}
    >
      <div
        style={{
          transform: \`scale(\${0.75 + pop * 0.25})\`,
          opacity: fade,
          textAlign: 'center',
        }}
      >
        <div style={{ fontSize: 18, letterSpacing: 6, color: '#38bdf8', fontWeight: 800 }}>
          BAXDEV ENGINE
        </div>
        <div
          style={{
            fontSize: 64,
            fontWeight: 900,
            margin: '12px 0',
            background: 'linear-gradient(90deg, #38bdf8, #a855f7, #ec4899)',
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
          }}
        >
          REMOTION JS
        </div>
      </div>
      <Sequence from={14}>
        <AbsoluteFill style={{ justifyContent: 'flex-end', alignItems: 'center', paddingBottom: 70 }}>
          <div
            style={{
              padding: '10px 24px',
              borderRadius: 999,
              border: '1px solid rgba(56,189,248,0.4)',
              background: 'rgba(15,23,42,0.8)',
              fontSize: 20,
              color: '#cbd5e1',
              transform: \`translateY(\${(1 - badgeSlide) * 30}px)\`,
              opacity: badgeSlide,
            }}
          >
            Frame {frame} · {fps} FPS
          </div>
        </AbsoluteFill>
      </Sequence>
    </AbsoluteFill>
  );
};`,
  },
  jsx: {
    label: 'JSX Animated Card (MP4)',
    format: 'mp4',
    code: `import { useCurrentFrame, useVideoConfig, interpolate, spring } from 'remotion';

export default function BaxDevJsxCard() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame, fps, config: { damping: 12, stiffness: 110 } });
  const glow = 0.45 + 0.35 * Math.sin(frame / 6);
  const progress = interpolate(frame, [0, 95], [0, 100], { extrapolateRight: 'clamp' });

  return (
    <div style={{
      width: '100vw',
      height: '100vh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'radial-gradient(circle at 20% 20%, #0f2e12 0%, #050705 70%)',
      fontFamily: 'system-ui, sans-serif',
      color: '#ffffff',
    }}>
      <div style={{
        width: 560,
        padding: '44px 48px',
        borderRadius: 28,
        background: 'rgba(12, 18, 12, 0.88)',
        border: '1px solid rgba(140, 254, 0, 0.45)',
        boxShadow: \`0 24px 90px rgba(140, 254, 0, \${(glow * 0.35).toFixed(2)})\`,
        transform: \`scale(\${(0.84 + enter * 0.16).toFixed(3)}) translateY(\${((1 - enter) * 32).toFixed(1)}px)\`,
        opacity: Math.min(1, enter * 1.3),
      }}>
        <div style={{ fontSize: 14, letterSpacing: 4, color: '#8cfe00', fontWeight: 800 }}>
          BAXDEV · JSX TO MP4
        </div>
        <div style={{ fontSize: 48, fontWeight: 900, margin: '14px 0 8px', lineHeight: 1.05 }}>
          Render JSX Jadi Video
        </div>
        <div style={{ fontSize: 18, color: '#a3b3a3', marginBottom: 28 }}>
          Frame #{frame} · {fps} FPS · React + Remotion
        </div>
        <div style={{ height: 10, borderRadius: 99, background: 'rgba(255,255,255,0.1)', overflow: 'hidden' }}>
          <div style={{
            height: '100%',
            width: \`\${progress.toFixed(1)}%\`,
            background: 'linear-gradient(90deg, #8cfe00, #22c55e)',
            borderRadius: 99,
          }} />
        </div>
      </div>
    </div>
  );
}`,
  },
  motion: {
    label: 'Motion JSX Kinetic Card (MP4)',
    format: 'mp4',
    code: `import React from 'react';
import { motion } from 'motion/react';

export default function MotionShowcase() {
  const tags = ['Framer Motion', 'JSX -> MP4', '24 FPS Deterministic'];
  return (
    <div style={{
      width: '100%',
      height: '100%',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'radial-gradient(circle at 20% 20%, #1a2e05, #09090b 65%)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      color: '#fff',
      overflow: 'hidden',
      position: 'relative',
    }}>
      <motion.div
        initial={{ scale: 0.7, opacity: 0.25, rotate: 0 }}
        animate={{ scale: [0.85, 1.15, 0.85], opacity: [0.25, 0.55, 0.25], rotate: [0, 180] }}
        transition={{ duration: 4, repeat: Infinity, ease: 'easeInOut' }}
        style={{
          position: 'absolute',
          width: 420,
          height: 420,
          borderRadius: '50%',
          background: 'radial-gradient(circle, rgba(140,254,0,0.35), transparent 70%)',
        }}
      />
      <motion.div
        initial={{ opacity: 0, y: 48, scale: 0.88 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', duration: 0.9, stiffness: 130, damping: 14 }}
        style={{
          position: 'relative',
          width: 560,
          padding: 40,
          borderRadius: 28,
          background: 'rgba(12, 16, 12, 0.86)',
          border: '1px solid rgba(140, 254, 0, 0.45)',
          boxShadow: '0 24px 80px rgba(0, 0, 0, 0.6)',
        }}
      >
        <motion.div
          initial={{ opacity: 0, x: -24 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.6, delay: 0.15 }}
          style={{ fontSize: 13, letterSpacing: 4, color: '#8cfe00', fontWeight: 800 }}
        >
          BAXDEV · MOTION JSX
        </motion.div>
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.65, delay: 0.25 }}
          style={{ fontSize: 50, fontWeight: 900, lineHeight: 1.05, margin: '14px 0 10px' }}
        >
          Kinetic React Motion
        </motion.div>
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.6, delay: 0.4 }}
          style={{ fontSize: 18, color: '#a1a1aa', marginBottom: 24 }}
        >
          Animasi halus berbasis spring & keyframes langsung jadi MP4.
        </motion.div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {tags.map((label, idx) => (
            <motion.span
              key={label}
              initial={{ opacity: 0, y: 16, scale: 0.9 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ duration: 0.45, delay: 0.5 + idx * 0.15 }}
              style={{
                padding: '8px 14px',
                borderRadius: 12,
                background: 'rgba(140, 254, 0, 0.12)',
                border: '1px solid rgba(140, 254, 0, 0.35)',
                color: '#d9f99d',
                fontSize: 13,
                fontWeight: 700,
              }}
            >
              {label}
            </motion.span>
          ))}
        </div>
      </motion.div>
    </div>
  );
}`,
  },
};

function looksAnimatedCode(code: string): boolean {
  if (looksLikeRemotionOrReactCode(code)) {
    const hasStillOnly =
      /<Still\b/.test(code) &&
      !/<Composition\b/.test(code) &&
      !/\buseCurrentFrame\b/.test(code);
    if (hasStillOnly) return false;
    if (/\b(?:useCurrentFrame|interpolate|spring|Sequence|Series|Loop|Composition|registerRoot|motion\/react|framer-motion|AnimatePresence)\b|<motion\.[a-zA-Z0-9]+/.test(code)) {
      return true;
    }
  }
  return /(?:requestAnimationFrame|setInterval|function\s+draw\b|function\s+animate\b|@keyframes|animation\s*:|ctx\.clearRect)/i.test(code);
}

function isFullHtmlDocument(code: string): boolean {
  if (looksLikeRemotionOrReactCode(code) || looksLikeTsOrJsxCode(code)) {
    return false;
  }
  const trimmed = code.trim();
  return /^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed) || /^<(?:div|section|main|svg|canvas|style|body|h[1-6]|p|table|ul)[\s>]/i.test(trimmed);
}

const NODE_ONLY_MODULES = new Set([
  'fs', 'node:fs', 'path', 'node:path', 'os', 'node:os', 'crypto', 'node:crypto',
  'http', 'node:http', 'https', 'node:https', 'child_process', 'node:child_process',
  'net', 'node:net', 'dns', 'node:dns', 'stream', 'node:stream', 'util', 'node:util',
  'express', 'dotenv', 'sharp', 'fluent-ffmpeg', 'ffmpeg-static', 'ffprobe-static',
  '@whiskeysockets/baileys', '@adiwajshing/baileys', 'playwright-core', 'puppeteer',
]);

const IMPORTMAP_BUILTIN_MODULES = new Set([
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react-dom',
  'react-dom/client',
  'remotion',
  'motion',
  'motion/react',
  'framer-motion',
]);

function looksLikeEsModuleCode(code: string): boolean {
  if (looksLikeTsOrJsxCode(code)) return true;
  return /(?:^|\n)\s*(?:import\s+[\s\S]*?\s+from\s+['"]|import\s+['"]|export\s+(?:default|const|let|var|function|async|class|\{))|\bawait\s+|\brequire\s*\(\s*['"][^'"]+['"]\s*\)/m.test(
    code,
  );
}

function rewriteCommonJsRequires(code: string): string {
  // Convert simple top-level const/let/var x = require('pkg') into ES module imports
  let out = code.replace(
    /^(\s*)(?:const|let|var)\s+(\{[^}]+\}|[a-zA-Z_$][\w$]*)\s*=\s*require\s*\(\s*(['"])([^'"]+)\3\s*\)\s*;?/gm,
    (_m, indent: string, binding: string, quote: string, spec: string) =>
      `${indent}import ${binding} from ${quote}${spec}${quote};`,
  );
  // Convert remaining bare require('pkg') expressions into top-level await import('pkg')
  out = out.replace(
    /\brequire\s*\(\s*(['"])([^'"]+)\1\s*\)/g,
    (_m, quote: string, spec: string) => `(await import(${quote}${spec}${quote})).default`,
  );
  return out;
}

function validateAndRewriteModuleImports(code: string, isReactContext = false): string {
  const checkSpecifier = (spec: string): string => {
    const clean = spec.trim();
    const basePkg = clean.startsWith('@')
      ? clean.split('/').slice(0, 2).join('/')
      : clean.split('/')[0];

    if (NODE_ONLY_MODULES.has(clean) || NODE_ONLY_MODULES.has(basePkg)) {
      throw new Error(
        `Kode memakai modul server/Node.js ("${clean}") yang tidak berjalan di browser. Gunakan JavaScript Browser / Remotion / Canvas / HTML+CSS atau library web.`,
      );
    }

    if (IMPORTMAP_BUILTIN_MODULES.has(clean)) {
      return clean;
    }

    if (/^https?:\/\//i.test(clean) || clean.startsWith('data:') || clean.startsWith('blob:')) {
      return clean;
    }

    if (clean.startsWith('./') || clean.startsWith('../') || clean.startsWith('/')) {
      throw new Error(`Import path lokal ("${clean}") tidak tersedia di sandbox. Gunakan URL CDN atau nama paket npm.`);
    }

    // Rewrite bare npm specifier e.g. 'three' or '@remotion/shapes' -> https://esm.sh/...
    const needsExternalReact =
      isReactContext ||
      clean.startsWith('@remotion/') ||
      clean.startsWith('lucide-react') ||
      clean.startsWith('motion') ||
      clean.startsWith('framer-motion');
    if (needsExternalReact && !clean.includes('?')) {
      return `https://esm.sh/${clean}?external=react,react-dom,remotion`;
    }
    return `https://esm.sh/${clean}`;
  };

  let rewritten = rewriteCommonJsRequires(code);

  rewritten = rewritten.replace(
    /(\bimport\s+(?:[\s\S]*?\s+from\s+)?)(['"])([^'"]+)\2/g,
    (_m, prefix: string, quote: string, spec: string) => `${prefix}${quote}${checkSpecifier(spec)}${quote}`,
  );

  rewritten = rewritten.replace(
    /(\bimport\s*\(\s*)(['"])([^'"]+)\2(\s*\))/g,
    (_m, prefix: string, quote: string, spec: string, suffix: string) =>
      `${prefix}${quote}${checkSpecifier(spec)}${quote}${suffix}`,
  );

  return rewritten;
}

function upgradeInlineHtmlScripts(htmlCode: string): string {
  return htmlCode.replace(
    /<script(?![^>]*\bsrc\s*=)([^>]*)>([\s\S]*?)<\/script>/gi,
    (full, attrs: string, body: string) => {
      if (!looksLikeEsModuleCode(body)) return full;
      const rewrittenBody = validateAndRewriteModuleImports(body);
      const hasModuleType = /\btype\s*=\s*['"]?module['"]?/i.test(attrs);
      const nextAttrs = hasModuleType ? attrs : `${attrs} type="module"`;
      return `<script${nextAttrs}>${rewrittenBody}</script>`;
    },
  );
}

const CONSOLE_CAPTURE_HELPERS = `
  const __capturedLogs = [];
  const __formatLogArg = (v) => {
    if (typeof v === 'string') return v;
    if (v instanceof Error) return v.stack || v.message || String(v);
    try { return JSON.stringify(v, null, 2); } catch { return String(v); }
  };
  ['log', 'info', 'warn', 'error'].forEach((lvl) => {
    const orig = console[lvl].bind(console);
    console[lvl] = function(...args) {
      if (__capturedLogs.length < 40) {
        __capturedLogs.push({ lvl, text: args.map(__formatLogArg).join(' ') });
      }
      orig(...args);
    };
  });
  const __renderConsoleCardIfBlank = () => {
    if (__capturedLogs.length === 0) return;
    if (typeof window.__baxdevDraw === 'function') return;
    const c = document.getElementById('canvas');
    const hasDomVisual = document.body && Array.from(document.body.children).some((el) => el.id !== 'canvas' && el.tagName !== 'SCRIPT' && el.tagName !== 'STYLE');
    if (hasDomVisual) return;
    let hasCanvasPixels = false;
    if (c && c.getContext) {
      try {
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        for (let i = 3; i < d.length; i += 64) {
          if (d[i] !== 0) { hasCanvasPixels = true; break; }
        }
      } catch {}
    }
    if (hasCanvasPixels) return;
    document.body.innerHTML = '<div style="width:100vw;height:100vh;padding:32px;background:radial-gradient(circle at top left,#0f172a,#020617);display:flex;align-items:center;justify-content:center;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;"><div id="termBox" style="width:100%;max-height:100%;overflow:hidden;border-radius:18px;background:#0b1120;border:1px solid rgba(56,189,248,0.35);box-shadow:0 24px 70px rgba(0,0,0,0.65);"><div style="padding:12px 18px;background:#111827;border-bottom:1px solid rgba(148,163,184,0.16);display:flex;align-items:center;justify-content:space-between;"><div style="display:flex;gap:8px;"><span style="width:11px;height:11px;border-radius:50%;background:#ef4444;display:inline-block;"></span><span style="width:11px;height:11px;border-radius:50%;background:#f59e0b;display:inline-block;"></span><span style="width:11px;height:11px;border-radius:50%;background:#10b981;display:inline-block;"></span></div><span style="color:#38bdf8;font-size:12px;font-weight:700;letter-spacing:1.5px;">BAXDEV JS CONSOLE</span></div><div id="termRows" style="padding:20px 22px;font-size:16px;line-height:1.55;color:#e2e8f0;white-space:pre-wrap;word-break:break-word;"></div></div></div>';
    const rows = document.getElementById('termRows');
    __capturedLogs.forEach((item) => {
      const line = document.createElement('div');
      line.style.marginBottom = '8px';
      line.style.color = item.lvl === 'error' ? '#fca5a5' : item.lvl === 'warn' ? '#fde68a' : '#e2e8f0';
      line.textContent = '> ' + item.text;
      rows.appendChild(line);
    });
  };
`;

async function buildRenderJsHtml(
  rawCode: string,
  width: number,
  height: number,
  durationSec = 4,
): Promise<{ html: string; usesBaxdevReady: boolean }> {
  if (/^<!doctype\s+html/i.test(rawCode.trim()) || /^<html[\s>]/i.test(rawCode.trim())) {
    return { html: upgradeInlineHtmlScripts(rawCode), usesBaxdevReady: false };
  }

  if (isFullHtmlDocument(rawCode)) {
    const upgraded = upgradeInlineHtmlScripts(rawCode);
    return {
      usesBaxdevReady: false,
      html: `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; width: ${width}px; height: ${height}px; overflow: hidden; background: #0b0f19; color: #f8fafc; font-family: system-ui, -apple-system, sans-serif; }
</style>
</head>
<body>
${upgraded}
</body>
</html>`,
    };
  }

  const isTsOrJsx = looksLikeTsOrJsxCode(rawCode);
  const isRemotionOrReact = looksLikeRemotionOrReactCode(rawCode) || isTsOrJsx;
  const useModule = isTsOrJsx || looksLikeEsModuleCode(rawCode);

  let preparedCode = rawCode;
  if (useModule) {
    // Auto-wrap bare JSX snippet (e.g. <div style={{...}}>Halo</div>) into a default component
    let sourceForTranspile = rawCode;
    const trimmedRaw = rawCode.trim();
    if (
      isTsOrJsx &&
      trimmedRaw.startsWith('<') &&
      !/\b(?:export|import|registerRoot|function)\b/.test(trimmedRaw)
    ) {
      sourceForTranspile = `import React from 'react';\nexport default function BaxDevJsxScene() {\n  return (\n    <>\n${rawCode}\n    </>\n  );\n}`;
    }
    // Check Node-only modules BEFORE esbuild so users get our friendly Indonesian message
    const prechecked = isTsOrJsx ? await transpileTsxToEsm(sourceForTranspile) : sourceForTranspile;
    preparedCode = validateAndRewriteModuleImports(prechecked, isRemotionOrReact);
  }

  const serializedCode = JSON.stringify(preparedCode).replace(/<\/script/gi, '<\\/script');

  if (useModule) {
    const importMapHtml = await getRemotionImportMapHtml();
    const pascalNames = Array.from(
      new Set(
        Array.from(preparedCode.matchAll(/(?:^|\n)\s*(?:export\s+)?(?:function|const|let)\s+([A-Z][A-Za-z0-9_]*)\b/g)).map(
          (m) => m[1],
        ),
      ),
    ).slice(0, 12);
    const autoHintLines = pascalNames
      .map((n) => `try { if (typeof ${n} === "function") window.__baxdevAutoRootHint = window.__baxdevAutoRootHint || ${n}; } catch {}`)
      .join('\n');

    return {
      usesBaxdevReady: true,
      html: `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
${importMapHtml}
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; width: 100vw; height: 100vh; overflow: hidden; background: #090d16; color: #f8fafc; font-family: system-ui, -apple-system, sans-serif; }
  #canvas { display: block; width: 100vw; height: 100vh; }
</style>
</head>
<body>
<canvas id="canvas" width="${width}" height="${height}"></canvas>
<script type="module">
(async function() {
  const canvas = document.getElementById('canvas');
  const ctx = canvas.getContext('2d');
  const W = ${width};
  const H = ${height};
  window.__baxdevEnv = { canvas, ctx, W, H, width: W, height: H };
  window.__baxdevError = null;
  window.__baxdevManualStep = false;
  window.__baxdevReady = false;
  window.__baxdevRemotionMeta = null;
  window.__baxdevAutoRootHint = null;
  ${CONSOLE_CAPTURE_HELPERS}
  try {
    const rawUserSource = ${serializedCode};
    const moduleBody = rawUserSource + \`
;if (typeof draw === "function") { window.__baxdevDraw = draw; } else if (typeof animate === "function") { window.__baxdevDraw = animate; }
${autoHintLines}
\`;
    const prelude = "const { canvas, ctx, W, H, width, height } = window.__baxdevEnv;\\n";
    // Hoist static import declarations above prelude so they remain valid at module top-level
    const lines = moduleBody.split('\\n');
    const importLines = [];
    const bodyLines = [];
    let inImport = false;
    const isCompleteImport = (l) => /['"][^'"]+['"]\\s*(?:;\\s*)?(?:\\/\\/.*)?$/.test(l) || /;\\s*(?:\\/\\/.*)?$/.test(l);
    for (const line of lines) {
      if (!inImport && /^\\s*import(?!\\s*\\()\\b/.test(line)) {
        importLines.push(line);
        if (!isCompleteImport(line)) {
          inImport = true;
        }
      } else if (inImport) {
        importLines.push(line);
        if (isCompleteImport(line)) {
          inImport = false;
        }
      } else {
        bodyLines.push(line);
      }
    }
    const finalModule = importLines.join('\\n') + '\\n' + prelude + bodyLines.join('\\n');
    const blobUrl = URL.createObjectURL(new Blob([finalModule], { type: 'text/javascript' }));
    let userMod = {};
    try {
      userMod = await import(blobUrl);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
    if (typeof window.__baxdevDraw === 'function') {
      window.__baxdevManualStep = true;
      window.__stepBaxdevFrame = function(tSec, idx) {
        window.__baxdevDraw(tSec, idx, ctx, canvas);
      };
      window.__baxdevDraw(0, 0, ctx, canvas);
    } else if (${isRemotionOrReact ? 'true' : 'false'}) {
      const remotionMod = await import('remotion');
      remotionMod.__mountBaxdevRemotion({
        mod: userMod,
        fallbackWidth: W,
        fallbackHeight: H,
        fallbackFps: 24,
        fallbackFrames: ${Math.max(24, durationSec * 24)},
        autoRootHint: window.__baxdevAutoRootHint,
      });
      if (typeof window.__baxdevWaitPendingDelays === 'function') {
        await window.__baxdevWaitPendingDelays();
      }
    }
    if (!window.__baxdevManualStep) {
      __renderConsoleCardIfBlank();
    }
  } catch (err) {
    window.__baxdevError = err && err.message ? String(err.message) : String(err);
    document.body.innerHTML = '<pre style="margin:24px;padding:20px;border-radius:12px;background:#1f1215;border:1px solid #ef4444;color:#fecaca;font-size:16px;white-space:pre-wrap;"></pre>';
    document.body.firstElementChild.textContent = 'JS Runtime Error:\\n' + window.__baxdevError;
  } finally {
    window.__baxdevReady = true;
  }
})();
</script>
</body>
</html>`,
    };
  }

  return {
    usesBaxdevReady: true,
    html: `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; width: ${width}px; height: ${height}px; overflow: hidden; background: #090d16; color: #f8fafc; font-family: system-ui, -apple-system, sans-serif; }
  #canvas { display: block; width: ${width}px; height: ${height}px; }
</style>
</head>
<body>
<canvas id="canvas" width="${width}" height="${height}"></canvas>
<script>
(function() {
  const canvas = document.getElementById('canvas');
  const ctx = canvas.getContext('2d');
  const W = ${width};
  const H = ${height};
  const width = W;
  const height = H;
  window.__baxdevError = null;
  window.__baxdevManualStep = false;
  window.__baxdevReady = false;
  ${CONSOLE_CAPTURE_HELPERS}
  try {
    const userSource = ${serializedCode};
    const runner = new Function('canvas', 'ctx', 'W', 'H', 'width', 'height',
      userSource + '\\n;if (typeof draw === "function") { window.__baxdevDraw = draw; } else if (typeof animate === "function") { window.__baxdevDraw = animate; }'
    );
    runner(canvas, ctx, W, H, width, height);
    if (typeof window.__baxdevDraw === 'function') {
      window.__baxdevManualStep = true;
      window.__stepBaxdevFrame = function(tSec, idx) {
        window.__baxdevDraw(tSec, idx, ctx, canvas);
      };
      window.__baxdevDraw(0, 0, ctx, canvas);
    } else {
      __renderConsoleCardIfBlank();
    }
  } catch (err) {
    window.__baxdevError = err && err.message ? String(err.message) : String(err);
    document.body.innerHTML = '<pre style="margin:24px;padding:20px;border-radius:12px;background:#1f1215;border:1px solid #ef4444;color:#fecaca;font-size:16px;white-space:pre-wrap;"></pre>';
    document.body.firstElementChild.textContent = 'JS Runtime Error:\\n' + window.__baxdevError;
  } finally {
    window.__baxdevReady = true;
  }
})();
</script>
</body>
</html>`,
  };
}

export async function renderJsToMedia(
  rawCode: string,
  options: {
    format?: RenderJsFormat;
    width?: number;
    height?: number;
    durationSec?: number;
  } = {},
): Promise<RenderJsResult> {
  const startedAt = Date.now();
  const code = rawCode.trim();
  if (!code) {
    throw new Error('Kode JavaScript atau HTML tidak boleh kosong.');
  }
  if (code.length > 60_000) {
    throw new Error('Kode terlalu panjang (maksimal 60.000 karakter).');
  }

  let width = Math.max(320, Math.min(1280, options.width || 720));
  let height = Math.max(320, Math.min(1280, options.height || 720));
  const durationSec = Math.max(1, Math.min(20, options.durationSec || 4));
  const requestedFormat = options.format || 'auto';
  let targetKind: 'img' | 'mp4' =
    requestedFormat === 'auto' ? (looksAnimatedCode(code) ? 'mp4' : 'img') : requestedFormat;

  await acquireRenderSlot();
  let context: BrowserContext | null = null;
  let workDir: string | null = null;

  try {
    const browser = await getChromiumBrowser();
    context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    await attachSsrfRouteGuard(context, { sandboxAllowedCdnOnly: true });

    const page = await context.newPage();
    page.setDefaultTimeout(20_000);

    const consoleLogs: string[] = [];
    page.on('console', (msg) => {
      if (consoleLogs.length < 10) {
        const text = msg.text().trim();
        if (text) consoleLogs.push(text.slice(0, 200));
      }
    });
    page.on('pageerror', (err) => {
      if (consoleLogs.length < 10) {
        consoleLogs.push(`Error: ${err.message}`);
      }
    });

    const { html: htmlDoc, usesBaxdevReady } = await buildRenderJsHtml(code, width, height, durationSec);
    await page.setContent(htmlDoc, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    if (usesBaxdevReady) {
      await page
        .waitForFunction(() => Boolean((window as unknown as { __baxdevReady?: boolean }).__baxdevReady), {
          timeout: 15_000,
        })
        .catch(() => {});
    } else {
      await page.waitForLoadState('networkidle', { timeout: 4_000 }).catch(() => {});
    }
    await page.waitForTimeout(250);

    const runtimeErr = await page.evaluate(() => (window as unknown as { __baxdevError?: string }).__baxdevError || null);
    if (runtimeErr) {
      throw new Error(`Error saat menjalankan JS: ${runtimeErr}`);
    }

    const remotionMeta = await page.evaluate(
      () =>
        (window as unknown as {
          __baxdevRemotionMeta?: {
            width?: number;
            height?: number;
            fps?: number;
            durationInFrames?: number;
            isStill?: boolean;
          } | null;
        }).__baxdevRemotionMeta || null,
    );

    if (remotionMeta) {
      if (requestedFormat === 'auto' && remotionMeta.isStill) {
        targetKind = 'img';
      }
      if (!options.width && !options.height && remotionMeta.width && remotionMeta.height) {
        const rawW = Number(remotionMeta.width);
        const rawH = Number(remotionMeta.height);
        if (Number.isFinite(rawW) && Number.isFinite(rawH) && rawW > 0 && rawH > 0) {
          const scale = Math.min(1, 1280 / Math.max(rawW, rawH));
          width = Math.max(320, Math.round((rawW * scale) / 2) * 2);
          height = Math.max(320, Math.round((rawH * scale) / 2) * 2);
          await page.setViewportSize({ width, height });
        }
      }
    }

    if (targetKind === 'img') {
      // Wait slightly for async/initial animations so frame isn't blank
      await page.evaluate(() => {
        const w = window as unknown as { __stepBaxdevFrame?: (t: number, idx: number) => void };
        if (typeof w.__stepBaxdevFrame === 'function') {
          w.__stepBaxdevFrame(1.2, 24);
        }
      });
      await page.waitForTimeout(200);
      await injectBaxdevWatermark(page);
      const pngBuffer = await page.screenshot({ type: 'png', animations: 'allow' });
      return {
        kind: 'img',
        buffer: pngBuffer,
        width,
        height,
        durationSec: 0,
        consoleLogs,
        elapsedMs: Date.now() - startedAt,
      };
    }

    // MP4 Animation capture
    workDir = ensureRenderWorkDir();
    const fps =
      remotionMeta?.fps && !options.durationSec
        ? Math.max(12, Math.min(30, Math.round(remotionMeta.fps)))
        : 24;
    const totalFrames =
      remotionMeta?.durationInFrames && !options.durationSec
        ? Math.max(12, Math.min(480, Math.round(remotionMeta.durationInFrames)))
        : durationSec * fps;
    const actualDurationSec = Number((totalFrames / fps).toFixed(1));
    const framePaths: string[] = [];
    const usesManualDraw = await page.evaluate(
      () => Boolean((window as unknown as { __baxdevManualStep?: boolean }).__baxdevManualStep),
    );

    await injectBaxdevWatermark(page);
    for (let i = 0; i < totalFrames; i += 1) {
      if (usesManualDraw) {
        const tSec = i / fps;
        await page.evaluate(
          ({ t, idx }) => {
            const w = window as unknown as { __stepBaxdevFrame?: (t: number, idx: number) => void };
            if (typeof w.__stepBaxdevFrame === 'function') {
              w.__stepBaxdevFrame(t, idx);
            }
          },
          { t: tSec, idx: i },
        );
      } else {
        await page.waitForTimeout(Math.round(1000 / fps));
      }

      const frameFile = safeResolveInDir(workDir, `frame_${String(i + 1).padStart(4, '0')}.jpg`);
      const frameBuf = await page.screenshot({ type: 'jpeg', quality: 90, animations: 'allow' });
      fs.writeFileSync(frameFile, frameBuf);
      framePaths.push(frameFile);
    }

    const outMp4 = safeResolveInDir(workDir, 'renderjs.mp4');
    const mp4Buffer = await encodeFramesToMp4(framePaths, fps, outMp4);

    return {
      kind: 'mp4',
      buffer: mp4Buffer,
      width,
      height,
      durationSec: actualDurationSec,
      consoleLogs,
      elapsedMs: Date.now() - startedAt,
    };
  } finally {
    if (context) await context.close().catch(() => {});
    if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
    releaseRenderSlot();
    scheduleBrowserIdleShutdown();
  }
}

export async function renderCodeCardImage(rawCode: string, title = 'baxdev-snippet.ts'): Promise<Buffer> {
  const code = rawCode.replace(/\r\n/g, '\n').trim();
  if (!code) {
    throw new Error('Kode tidak boleh kosong.');
  }
  const clipped = code.split('\n').slice(0, 60).join('\n').slice(0, 6000);
  const safeCodeJson = JSON.stringify(clipped);
  const safeTitleJson = JSON.stringify(title.slice(0, 40));

  await acquireRenderSlot();
  let context: BrowserContext | null = null;
  try {
    const browser = await getChromiumBrowser();
    context = await browser.newContext({ viewport: { width: 1080, height: 720 }, deviceScaleFactor: 2 });
    await attachSsrfRouteGuard(context, { sandboxAllowedCdnOnly: true });
    const page = await context.newPage();

    const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  body {
    margin: 0; padding: 48px;
    background: linear-gradient(135deg, #0f172a 0%, #1e1b4b 50%, #312e81 100%);
    font-family: 'Fira Code', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    display: inline-block; min-width: 780px; max-width: 1100px;
  }
  .card {
    background: #0b1020; border-radius: 18px;
    border: 1px solid rgba(148, 163, 184, 0.22);
    box-shadow: 0 28px 70px rgba(0, 0, 0, 0.65);
    overflow: hidden;
  }
  .bar {
    display: flex; align-items: center; justify-content: space-between;
    padding: 14px 20px; background: #111827;
    border-bottom: 1px solid rgba(148, 163, 184, 0.14);
  }
  .dots { display: flex; gap: 8px; }
  .dot { width: 13px; height: 13px; border-radius: 50%; }
  .title { color: #94a3b8; font-size: 13px; font-weight: 600; }
  .rows { padding: 20px 24px; margin: 0; font-size: 15px; line-height: 1.6; color: #e2e8f0; }
  .line { display: flex; white-space: pre-wrap; word-break: break-word; }
  .ln { width: 38px; flex-shrink: 0; color: #475569; user-select: none; text-align: right; padding-right: 16px; }
  .code { flex: 1; color: #f1f5f9; }
</style>
</head>
<body>
  <div class="card" id="card">
    <div class="bar">
      <div class="dots">
        <span class="dot" style="background:#ef4444"></span>
        <span class="dot" style="background:#f59e0b"></span>
        <span class="dot" style="background:#10b981"></span>
      </div>
      <div class="title" id="titleEl"></div>
      <div style="width:48px"></div>
    </div>
    <div class="rows" id="rows"></div>
  </div>
<script>
  document.getElementById('titleEl').textContent = ${safeTitleJson};
  const lines = ${safeCodeJson}.split('\\n');
  const rows = document.getElementById('rows');
  lines.forEach((line, idx) => {
    const row = document.createElement('div');
    row.className = 'line';
    const ln = document.createElement('span');
    ln.className = 'ln';
    ln.textContent = String(idx + 1);
    const code = document.createElement('span');
    code.className = 'code';
    code.textContent = line || ' ';
    row.appendChild(ln);
    row.appendChild(code);
    rows.appendChild(row);
  });
</script>
</body>
</html>`;

    await page.setContent(html, { waitUntil: 'domcontentloaded' });
    const card = page.locator('#card');
    const box = await card.boundingBox();
    if (box) {
      await page.setViewportSize({
        width: Math.min(1200, Math.ceil(box.width + 96)),
        height: Math.min(2000, Math.ceil(box.height + 96)),
      });
    }
    await injectBaxdevWatermark(page);
    return await page.screenshot({ type: 'png' });
  } finally {
    if (context) await context.close().catch(() => {});
    releaseRenderSlot();
    scheduleBrowserIdleShutdown();
  }
}

export interface WebReadResult {
  title: string;
  finalUrl: string;
  description: string;
  textContent: string;
  linksCount: number;
  elapsedMs: number;
}

export async function readWebPageContent(rawUrl: string): Promise<WebReadResult> {
  const startedAt = Date.now();
  const safeUrl = await validateSafePublicUrl(rawUrl);

  await acquireRenderSlot();
  let context: BrowserContext | null = null;
  try {
    const browser = await getChromiumBrowser();
    context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    });
    await attachSsrfRouteGuard(context, { sandboxAllowedCdnOnly: false });

    const page = await context.newPage();
    await page.goto(safeUrl.toString(), { waitUntil: 'domcontentloaded', timeout: 22_000 });
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
    const finalUrl = page.url();
    await validateSafePublicUrl(finalUrl);

    const extracted = await page.evaluate(() => {
      const title = document.title || '';
      const desc =
        document.querySelector('meta[name="description"]')?.getAttribute('content') ||
        document.querySelector('meta[property="og:description"]')?.getAttribute('content') ||
        '';
      const clone = document.body?.cloneNode(true) as HTMLElement | undefined;
      if (clone) {
        clone.querySelectorAll('script, style, noscript, svg').forEach((el) => el.remove());
      }
      const text = (clone?.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
      const linksCount = document.querySelectorAll('a[href]').length;
      return { title, desc, text, linksCount };
    });

    return {
      title: extracted.title || safeUrl.hostname,
      finalUrl,
      description: extracted.desc.trim(),
      textContent: extracted.text.slice(0, 3200),
      linksCount: extracted.linksCount,
      elapsedMs: Date.now() - startedAt,
    };
  } finally {
    if (context) await context.close().catch(() => {});
    releaseRenderSlot();
    scheduleBrowserIdleShutdown();
  }
}

export interface WhoisRdapResult {
  domain: string;
  registrar: string;
  status: string[];
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  nameservers: string[];
}

let ianaRdapCache: { fetchedAt: number; tldMap: Map<string, string> } | null = null;

async function resolveRdapBaseUrl(tld: string): Promise<string[]> {
  const cleanTld = tld.toLowerCase();
  const fallbacks: Record<string, string> = {
    com: 'https://rdap.verisign.com/com/v1/',
    net: 'https://rdap.verisign.com/net/v1/',
    org: 'https://rdap.publicinterestregistry.org/rdap/',
    id: 'https://rdap.pandi.id/rdap/',
    io: 'https://rdap.nic.io/',
    dev: 'https://pubapi.registry.google/rdap/',
    app: 'https://pubapi.registry.google/rdap/',
    xyz: 'https://rdap.centralnic.com/xyz/',
  };

  if (!ianaRdapCache || Date.now() - ianaRdapCache.fetchedAt > 86_400_000) {
    try {
      const r = await fetch('https://data.iana.org/rdap/dns.json', {
        signal: AbortSignal.timeout(8_000),
      });
      if (r.ok) {
        const j = (await r.json()) as { services?: Array<[string[], string[]]> };
        const tldMap = new Map<string, string>();
        for (const [tlds, urls] of j.services || []) {
          const base = urls?.[0];
          if (!base) continue;
          for (const entry of tlds || []) {
            tldMap.set(entry.toLowerCase(), base.endsWith('/') ? base : `${base}/`);
          }
        }
        ianaRdapCache = { fetchedAt: Date.now(), tldMap };
      }
    } catch {
      // keep fallback map
    }
  }

  const urls: string[] = [];
  const fromIana = ianaRdapCache?.tldMap.get(cleanTld);
  if (fromIana) urls.push(fromIana);
  if (fallbacks[cleanTld] && !urls.includes(fallbacks[cleanTld])) {
    urls.push(fallbacks[cleanTld]);
  }
  return urls;
}

export async function lookupWhoisDomain(rawDomainOrUrl: string): Promise<WhoisRdapResult> {
  let host = rawDomainOrUrl.trim().toLowerCase();
  if (/^https?:\/\//i.test(host)) {
    host = new URL(host).hostname.toLowerCase();
  }
  host = host.split('/')[0].split(':')[0].replace(/^\.+|\.+$/g, '');
  if (!host || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Nama domain tidak valid. Contoh: *.whois google.com*');
  }

  const parts = host.split('.');
  const tld = parts[parts.length - 1] || '';
  const rdapBases = await resolveRdapBaseUrl(tld);
  if (rdapBases.length === 0) {
    throw new Error(`Registry RDAP untuk ekstensi *.${tld}* belum tersedia.`);
  }

  type RdapDomainResponse = {
    ldhName?: string;
    status?: string[];
    events?: Array<{ eventAction?: string; eventDate?: string }>;
    nameservers?: Array<{ ldhName?: string }>;
    entities?: Array<{ roles?: string[]; vcardArray?: unknown[] }>;
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    let data: RdapDomainResponse | null = null;

    for (const base of rdapBases) {
      const res = await fetch(`${base}domain/${encodeURIComponent(host)}`, {
        headers: { accept: 'application/rdap+json, application/json', 'user-agent': 'BaxDevBot/1.0' },
        signal: controller.signal,
      }).catch(() => null);
      if (res && res.ok) {
        data = (await res.json()) as RdapDomainResponse;
        break;
      }
    }

    if (!data) {
      throw new Error(`Data WHOIS/RDAP untuk *${host}* tidak ditemukan.`);
    }

    let registrar = '-';
    for (const ent of data.entities || []) {
      if (ent.roles?.includes('registrar') && Array.isArray(ent.vcardArray?.[1])) {
        const rows = ent.vcardArray[1] as Array<unknown[]>;
        const fn = rows.find((r) => Array.isArray(r) && r[0] === 'fn');
        if (fn && typeof fn[3] === 'string' && fn[3].trim()) {
          registrar = fn[3].trim();
          break;
        }
      }
    }

    const findEvent = (action: string): string => {
      const ev = (data?.events || []).find((e) => (e.eventAction || '').toLowerCase() === action);
      return ev?.eventDate ? ev.eventDate.slice(0, 10) : '-';
    };

    return {
      domain: data.ldhName || host,
      registrar,
      status: (data.status || []).slice(0, 5),
      createdAt: findEvent('registration'),
      updatedAt: findEvent('last changed'),
      expiresAt: findEvent('expiration'),
      nameservers: (data.nameservers || []).map((n) => n.ldhName || '').filter(Boolean).slice(0, 6),
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface WebPdfResult {
  buffer: Buffer;
  title: string;
  finalUrl: string;
  elapsedMs: number;
}

export async function renderWebPageToPdf(rawUrl: string): Promise<WebPdfResult> {
  const startedAt = Date.now();
  const safeUrl = await validateSafePublicUrl(rawUrl);

  await acquireRenderSlot();
  let context: BrowserContext | null = null;
  try {
    const browser = await getChromiumBrowser();
    context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    });
    await attachSsrfRouteGuard(context, { sandboxAllowedCdnOnly: false });

    const page = await context.newPage();
    await page.goto(safeUrl.toString(), { waitUntil: 'domcontentloaded', timeout: 25_000 });
    await page.waitForLoadState('networkidle', { timeout: 6_000 }).catch(() => {});
    const finalUrl = page.url();
    await validateSafePublicUrl(finalUrl);
    const title = (await page.title().catch(() => '')) || safeUrl.hostname;

    const pdfBuffer = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '14mm', right: '12mm', bottom: '14mm', left: '12mm' },
    });

    return {
      buffer: Buffer.from(pdfBuffer),
      title,
      finalUrl,
      elapsedMs: Date.now() - startedAt,
    };
  } finally {
    if (context) await context.close().catch(() => {});
    releaseRenderSlot();
    scheduleBrowserIdleShutdown();
  }
}

export async function renderHtmlToPdf(rawInput: string): Promise<{ buffer: Buffer; elapsedMs: number }> {
  const startedAt = Date.now();
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('Isi HTML atau teks tidak boleh kosong.');
  }
  if (trimmed.length > 80_000) {
    throw new Error('Konten terlalu panjang (maksimal 80.000 karakter).');
  }

  let htmlContent = trimmed;
  if (!isFullHtmlDocument(trimmed)) {
    const escapedTextJson = JSON.stringify(trimmed);
    htmlContent = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; line-height: 1.65; padding: 24px; font-size: 14px; }
  .box { white-space: pre-wrap; word-break: break-word; }
</style>
</head>
<body>
  <div class="box" id="content"></div>
  <script>document.getElementById('content').textContent = ${escapedTextJson};</script>
</body>
</html>`;
  } else if (!/^<!doctype\s+html/i.test(trimmed) && !/^<html[\s>]/i.test(trimmed)) {
    htmlContent = `<!DOCTYPE html><html><head><meta charset="utf-8" /></head><body>${trimmed}</body></html>`;
  }

  await acquireRenderSlot();
  let context: BrowserContext | null = null;
  try {
    const browser = await getChromiumBrowser();
    context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
    await attachSsrfRouteGuard(context, { sandboxAllowedCdnOnly: true });
    const page = await context.newPage();
    await page.setContent(htmlContent, { waitUntil: 'domcontentloaded', timeout: 15_000 });
    await page.waitForTimeout(250);

    const pdfBuffer = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '14mm', right: '14mm', bottom: '14mm', left: '14mm' },
    });

    return {
      buffer: Buffer.from(pdfBuffer),
      elapsedMs: Date.now() - startedAt,
    };
  } finally {
    if (context) await context.close().catch(() => {});
    releaseRenderSlot();
    scheduleBrowserIdleShutdown();
  }
}

export type HtmlFileRenderMode = 'desktop' | 'mobile' | 'full' | 'mp4' | 'pdf';

export interface HtmlFileRenderResult {
  kind: 'img' | 'mp4' | 'pdf';
  buffer: Buffer;
  mode: HtmlFileRenderMode;
  title: string;
  width: number;
  height: number;
  durationSec: number;
  consoleErrors: string[];
  elapsedMs: number;
}

export async function renderHtmlFileToMedia(
  rawHtml: string,
  options: {
    mode?: HtmlFileRenderMode;
    durationSec?: number;
    width?: number;
    height?: number;
  } = {},
): Promise<HtmlFileRenderResult> {
  const startedAt = Date.now();
  const trimmed = rawHtml.trim();
  if (!trimmed) {
    throw new Error('Isi file HTML tidak boleh kosong.');
  }
  if (trimmed.length > 1_500_000) {
    throw new Error('Ukuran file HTML terlalu besar (maksimal 1,5 MB).');
  }

  const mode: HtmlFileRenderMode = options.mode || 'desktop';
  const isMobile = mode === 'mobile';
  const width = options.width || (isMobile ? 412 : mode === 'mp4' ? 960 : 1280);
  const height = options.height || (isMobile ? 844 : mode === 'mp4' ? 540 : 800);
  const durationSec = Math.max(2, Math.min(8, Math.round(options.durationSec || 4)));

  const htmlDoc =
    /^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)
      ? trimmed
      : `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, sans-serif; }
</style>
</head>
<body>
${trimmed}
</body>
</html>`;

  await acquireRenderSlot();
  let context: BrowserContext | null = null;
  let workDir: string | null = null;

  try {
    const browser = await getChromiumBrowser();
    context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: isMobile ? 2 : 1,
      isMobile,
      hasTouch: isMobile,
    });
    await attachSsrfRouteGuard(context, { sandboxAllowedCdnOnly: true });

    const page = await context.newPage();
    page.setDefaultTimeout(20_000);

    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => {
      if (consoleErrors.length < 5) consoleErrors.push(err.message.slice(0, 140));
    });

    await page.setContent(htmlDoc, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    await page.waitForLoadState('networkidle', { timeout: 3_500 }).catch(() => {});
    await page.waitForTimeout(450);

    const title = (await page.title().catch(() => '')) || 'HTML Document';

    if (mode === 'pdf') {
      const pdfBuf = await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: { top: '12mm', right: '10mm', bottom: '12mm', left: '10mm' },
      });
      return {
        kind: 'pdf',
        buffer: Buffer.from(pdfBuf),
        mode,
        title,
        width,
        height,
        durationSec: 0,
        consoleErrors,
        elapsedMs: Date.now() - startedAt,
      };
    }

    if (mode === 'mp4') {
      workDir = ensureRenderWorkDir();
      const fps = 15;
      const totalFrames = durationSec * fps;
      const framePaths: string[] = [];
      await injectBaxdevWatermark(page);
      for (let i = 0; i < totalFrames; i += 1) {
        const frameFile = safeResolveInDir(workDir, `frame_${String(i + 1).padStart(4, '0')}.jpg`);
        const frameBuf = await page.screenshot({ type: 'jpeg', quality: 88, animations: 'allow' });
        fs.writeFileSync(frameFile, frameBuf);
        framePaths.push(frameFile);
        await page.waitForTimeout(Math.round(1000 / fps));
      }
      const outMp4 = safeResolveInDir(workDir, 'renderhtml.mp4');
      const mp4Buffer = await encodeFramesToMp4(framePaths, fps, outMp4);
      return {
        kind: 'mp4',
        buffer: mp4Buffer,
        mode,
        title,
        width,
        height,
        durationSec,
        consoleErrors,
        elapsedMs: Date.now() - startedAt,
      };
    }

    await injectBaxdevWatermark(page);
    const rawShot = await page.screenshot({
      type: 'png',
      fullPage: mode === 'full',
      animations: 'allow',
    });

    let outBuffer: Buffer = rawShot;
    let meta = await sharp(outBuffer).metadata();
    if (mode === 'full' && (meta.height || 0) > 6500) {
      outBuffer = await sharp(rawShot)
        .extract({ left: 0, top: 0, width: meta.width || width, height: 6500 })
        .jpeg({ quality: 90 })
        .toBuffer();
      meta = await sharp(outBuffer).metadata();
    } else if (outBuffer.length > 4 * 1024 * 1024) {
      outBuffer = await sharp(rawShot).jpeg({ quality: 90 }).toBuffer();
      meta = await sharp(outBuffer).metadata();
    }

    return {
      kind: 'img',
      buffer: outBuffer,
      mode,
      title,
      width: meta.width || width,
      height: meta.height || height,
      durationSec: 0,
      consoleErrors,
      elapsedMs: Date.now() - startedAt,
    };
  } finally {
    if (context) await context.close().catch(() => {});
    if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
    releaseRenderSlot();
    scheduleBrowserIdleShutdown();
  }
}

export interface CloneWebResult {
  htmlBuffer: Buffer;
  previewBuffer: Buffer;
  fileName: string;
  title: string;
  finalUrl: string;
  sizeBytes: number;
  inlinedStyles: number;
  elementCount: number;
  elapsedMs: number;
}

export async function cloneWebsiteToHtml(rawUrl: string): Promise<CloneWebResult> {
  const startedAt = Date.now();
  const safeUrl = await validateSafePublicUrl(rawUrl);

  await acquireRenderSlot();
  let context: BrowserContext | null = null;

  try {
    const browser = await getChromiumBrowser();
    context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    });
    await attachSsrfRouteGuard(context, { sandboxAllowedCdnOnly: false });

    const page = await context.newPage();
    page.setDefaultTimeout(25_000);

    try {
      await page.goto(safeUrl.toString(), { waitUntil: 'domcontentloaded', timeout: 24_000 });
    } catch {
      await page.goto(safeUrl.toString(), { waitUntil: 'commit', timeout: 15_000 });
      await page.waitForTimeout(1_400);
    }
    await page.waitForLoadState('networkidle', { timeout: 6_000 }).catch(() => {});
    await page.waitForTimeout(700);

    const finalUrl = page.url();
    const validatedFinal = await validateSafePublicUrl(finalUrl);
    const title = (await page.title().catch(() => '')) || validatedFinal.hostname;

    const previewBuffer = await page.screenshot({
      type: 'jpeg',
      quality: 80,
      animations: 'allow',
    });

    // Pure JS string to avoid tsx/esbuild __name injection inside browser context
    const cloneScript = `((baseUrl) => {
      function absUrl(val) {
        if (!val) return val;
        const t = String(val).trim();
        if (!t || /^(data:|blob:|mailto:|tel:|javascript:|#)/i.test(t)) return val;
        try { return new URL(t, baseUrl).href; } catch { return val; }
      }

      const cloneDoc = document.documentElement.cloneNode(true);
      const attrs = ['href', 'src', 'poster', 'action'];
      for (let i = 0; i < attrs.length; i++) {
        const attr = attrs[i];
        const els = cloneDoc.querySelectorAll('[' + attr + ']');
        for (let j = 0; j < els.length; j++) {
          const el = els[j];
          const raw = el.getAttribute(attr);
          if (raw) el.setAttribute(attr, absUrl(raw));
        }
      }

      const srcsetEls = cloneDoc.querySelectorAll('[srcset]');
      for (let s = 0; s < srcsetEls.length; s++) {
        const el = srcsetEls[s];
        const rawSet = el.getAttribute('srcset') || '';
        const rewritten = rawSet.split(',').map(function (part) {
          const tokens = part.trim().split(/\\s+/);
          if (!tokens[0]) return part;
          tokens[0] = absUrl(tokens[0]);
          return tokens.join(' ');
        }).join(', ');
        el.setAttribute('srcset', rewritten);
      }

      let inlinedStyles = 0;
      const head = cloneDoc.querySelector('head') || cloneDoc.insertBefore(document.createElement('head'), cloneDoc.firstChild);
      if (!cloneDoc.querySelector('meta[charset]')) {
        const m = document.createElement('meta');
        m.setAttribute('charset', 'utf-8');
        head.insertBefore(m, head.firstChild);
      }

      const existingBase = cloneDoc.querySelector('base');
      if (existingBase) existingBase.remove();

      try {
        const sheets = Array.from(document.styleSheets || []);
        const linkEls = Array.from(cloneDoc.querySelectorAll('link[rel~="stylesheet"]'));
        for (let k = 0; k < sheets.length; k++) {
          const sh = sheets[k];
          if (!sh.href) continue;
          let cssText = '';
          try {
            const rules = sh.cssRules;
            if (rules && rules.length) {
              const parts = [];
              for (let r = 0; r < rules.length; r++) {
                parts.push(rules[r].cssText);
              }
              cssText = parts.join('\\n');
            }
          } catch {
            cssText = '';
          }
          if (cssText && cssText.length < 400000) {
            const styleEl = document.createElement('style');
            styleEl.setAttribute('data-cloned-from', sh.href);
            styleEl.textContent = cssText;
            head.appendChild(styleEl);
            inlinedStyles++;
            for (let l = 0; l < linkEls.length; l++) {
              if (linkEls[l].getAttribute('href') === sh.href) {
                linkEls[l].remove();
              }
            }
          }
        }
      } catch {
        // ignore stylesheet access issues
      }

      const elementCount = cloneDoc.querySelectorAll('*').length;
      const serialized = '<!DOCTYPE html>\\n' + cloneDoc.outerHTML;
      return {
        html: serialized,
        inlinedStyles: inlinedStyles,
        elementCount: elementCount
      };
    })(${JSON.stringify(validatedFinal.toString())})`;

    const extracted = (await page.evaluate(cloneScript)) as {
      html: string;
      inlinedStyles: number;
      elementCount: number;
    };

    const maxBytes = 2_500_000;
    let htmlStr = extracted.html || '';
    if (Buffer.byteLength(htmlStr, 'utf8') > maxBytes) {
      htmlStr = htmlStr.slice(0, maxBytes);
    }
    const htmlBuffer = Buffer.from(htmlStr, 'utf8');
    const safeSlug = validatedFinal.hostname
      .replace(/^www\./i, '')
      .replace(/[^a-z0-9.-]/gi, '_')
      .slice(0, 40) || 'website';

    return {
      htmlBuffer,
      previewBuffer,
      fileName: `clone-${safeSlug}.html`,
      title,
      finalUrl: validatedFinal.toString(),
      sizeBytes: htmlBuffer.length,
      inlinedStyles: extracted.inlinedStyles,
      elementCount: extracted.elementCount,
      elapsedMs: Date.now() - startedAt,
    };
  } finally {
    if (context) await context.close().catch(() => {});
    releaseRenderSlot();
    scheduleBrowserIdleShutdown();
  }
}

