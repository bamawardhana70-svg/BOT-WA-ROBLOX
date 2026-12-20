import fs from 'node:fs';
import type { BrowserContext, Page } from 'playwright-core';
import {
  attachSsrfRouteGuard,
  encodeFramesToMp4,
  ensureRenderWorkDir,
  getChromiumBrowser,
  safeResolveInDir,
  scheduleBrowserIdleShutdown,
  validateSafePublicUrl,
} from './webRender.js';

export type LiveWebMode = 'mobile' | 'desktop';

export interface LiveWebElement {
  index: number;
  tag: string;
  role: string;
  inputType: string;
  label: string;
  centerX: number;
  centerY: number;
  width: number;
  height: number;
  href?: string;
}

export interface LiveWebFrameResult {
  kind: 'img';
  imageBuffer: Buffer;
  title: string;
  url: string;
  mode: LiveWebMode;
  showPins: boolean;
  scrollY: number;
  scrollHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  elements: LiveWebElement[];
  actionNote: string;
  canGoBack: boolean;
  isLocalHtml?: boolean;
  elapsedMs: number;
}

export interface LiveWebClipResult {
  kind: 'mp4';
  videoBuffer: Buffer;
  title: string;
  url: string;
  mode: LiveWebMode;
  durationSec: number;
  elapsedMs: number;
}

interface LiveWebSession {
  key: string;
  context: BrowserContext;
  page: Page;
  mode: LiveWebMode;
  showPins: boolean;
  viewportWidth: number;
  viewportHeight: number;
  elements: LiveWebElement[];
  lastUrl: string;
  lastTitle: string;
  isLocalHtml: boolean;
  historyDepth: number;
  lastInputIndex: number | null;
  createdAt: number;
  lastActivityAt: number;
  busy: boolean;
  expiryTimer: NodeJS.Timeout | null;
}

const MAX_LIVE_SESSIONS = 4;
const SESSION_IDLE_TTL_MS = 4 * 60_000;
const MAX_ELEMENTS_SHOWN = 18;
const OVERLAY_ID = '__baxdev_live_overlay';

const sessions = new Map<string, LiveWebSession>();

function makeSessionKey(waJid: string, waPhone: string): string {
  return `${waJid}|${waPhone || 'anon'}`;
}

function getViewportForMode(mode: LiveWebMode): {
  width: number;
  height: number;
  deviceScaleFactor: number;
  isMobile: boolean;
  hasTouch: boolean;
  userAgent: string;
} {
  if (mode === 'desktop') {
    return {
      width: 1120,
      height: 700,
      deviceScaleFactor: 1,
      isMobile: false,
      hasTouch: false,
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    };
  }
  return {
    width: 412,
    height: 780,
    deviceScaleFactor: 1.5,
    isMobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  };
}

function scheduleSessionExpiry(session: LiveWebSession): void {
  if (session.expiryTimer) {
    clearTimeout(session.expiryTimer);
  }
  session.expiryTimer = setTimeout(() => {
    void closeLiveWebSessionByKey(session.key);
  }, SESSION_IDLE_TTL_MS);
  if (typeof session.expiryTimer.unref === 'function') {
    session.expiryTimer.unref();
  }
}

async function closeLiveWebSessionByKey(key: string): Promise<boolean> {
  const existing = sessions.get(key);
  if (!existing) return false;
  sessions.delete(key);
  if (existing.expiryTimer) {
    clearTimeout(existing.expiryTimer);
    existing.expiryTimer = null;
  }
  await existing.context.close().catch(() => {});
  scheduleBrowserIdleShutdown();
  return true;
}

async function enforceSessionLimit(): Promise<void> {
  if (sessions.size < MAX_LIVE_SESSIONS) return;
  const oldest = Array.from(sessions.values()).sort((a, b) => a.lastActivityAt - b.lastActivityAt)[0];
  if (oldest) {
    await closeLiveWebSessionByKey(oldest.key);
  }
}

function isPageAlive(session: LiveWebSession): boolean {
  try {
    return !session.page.isClosed();
  } catch {
    return false;
  }
}

function getLiveSession(waJid: string, waPhone: string): LiveWebSession | null {
  const key = makeSessionKey(waJid, waPhone);
  const s = sessions.get(key);
  if (!s) return null;
  if (Date.now() - s.lastActivityAt > SESSION_IDLE_TTL_MS || !isPageAlive(s)) {
    void closeLiveWebSessionByKey(key);
    return null;
  }
  return s;
}

export function hasActiveLiveWebSession(waJid: string, waPhone: string): boolean {
  return getLiveSession(waJid, waPhone) !== null;
}

export function getActiveLiveWebSummary(
  waJid: string,
  waPhone: string,
): { url: string; title: string; mode: LiveWebMode; elementCount: number } | null {
  const s = getLiveSession(waJid, waPhone);
  if (!s) return null;
  return {
    url: s.lastUrl,
    title: s.lastTitle,
    mode: s.mode,
    elementCount: s.elements.length,
  };
}

/**
 * Checks whether a plain chat reply (without leading dot command) should be
 * treated as a touch control for the user's active .play live web session.
 */
export function canConsumePlainLiveWebReply(
  waJid: string,
  waPhone: string,
  rawText: string,
): boolean {
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.startsWith('.') || trimmed.startsWith('/')) return false;
  if (!getLiveSession(waJid, waPhone)) return false;

  const lower = trimmed.toLowerCase();
  if (/^\d{1,2}$/.test(lower)) {
    const n = Number(lower);
    return n >= 1 && n <= MAX_ELEMENTS_SHOWN;
  }
  if (
    /^(down|scroll|bawah|scroll\s+down|scroll\s+bawah|up|atas|scroll\s+up|scroll\s+atas|top|bottom|back|kembali|fwd|forward|maju|reload|refresh|muat\s+ulang|stop|close|tutup|keluar|pins|clean|anim|live|video)$/.test(
      lower,
    )
  ) {
    return true;
  }
  return false;
}

async function waitForPageSettle(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded', { timeout: 12_000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 2_500 }).catch(() => {});
  await page.waitForTimeout(550);
}

async function assertSafeCurrentUrl(page: Page, isLocalHtml = false): Promise<string> {
  const currentUrl = page.url();
  if (isLocalHtml && (!currentUrl || currentUrl === 'about:blank' || currentUrl.startsWith('data:'))) {
    return 'local://html-preview';
  }
  if (!currentUrl || currentUrl === 'about:blank') {
    throw new Error('Halaman kosong atau gagal dimuat.');
  }
  const validated = await validateSafePublicUrl(currentUrl);
  return validated.toString();
}

async function collectElementsAndOptionallyOverlay(
  page: Page,
  showPins: boolean,
  maxItems: number,
): Promise<{
  elements: LiveWebElement[];
  scrollY: number;
  scrollHeight: number;
  viewportWidth: number;
  viewportHeight: number;
}> {
  const script = `((args) => {
    const overlayId = args.overlayId;
    const drawPins = args.drawPins;
    const cap = args.cap;
    const old = document.getElementById(overlayId);
    if (old) old.remove();

    const vw = window.innerWidth || 412;
    const vh = window.innerHeight || 780;
    const scrollY = Math.round(window.scrollY || window.pageYOffset || 0);
    const scrollHeight = Math.max(
      (document.documentElement && document.documentElement.scrollHeight) || 0,
      (document.body && document.body.scrollHeight) || 0,
      vh
    );

    const selector = [
      'a[href]',
      'button',
      'input:not([type="hidden"])',
      'textarea',
      'select',
      '[role="button"]',
      '[role="link"]',
      '[role="tab"]',
      '[role="menuitem"]',
      '[onclick]'
    ].join(',');

    const nodes = Array.from(document.querySelectorAll(selector));
    const candidates = [];

    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (el.id === overlayId) continue;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      if (parseFloat(style.opacity || '1') < 0.08) continue;
      if (style.pointerEvents === 'none') continue;

      const rect = el.getBoundingClientRect();
      if (rect.width < 14 || rect.height < 12) continue;
      if (rect.bottom < 6 || rect.top > vh - 6 || rect.right < 6 || rect.left > vw - 6) continue;

      const cx = Math.max(4, Math.min(vw - 4, rect.left + rect.width / 2));
      const cy = Math.max(4, Math.min(vh - 4, rect.top + rect.height / 2));
      const tag = el.tagName.toLowerCase();
      const role = (el.getAttribute('role') || '').toLowerCase();
      const inputType = tag === 'input' ? (el.type || 'text').toLowerCase() : '';

      let rawLabel =
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        (tag === 'input' || tag === 'textarea'
          ? el.placeholder || el.value || el.name || 'Input'
          : el.innerText || el.textContent || '');
      if (!rawLabel && tag === 'a') {
        const innerImg = el.querySelector && el.querySelector('img[alt]');
        if (innerImg) rawLabel = innerImg.getAttribute('alt') || '';
      }
      if (!rawLabel && tag === 'img') rawLabel = el.getAttribute('alt') || 'Gambar';
      if (!rawLabel && tag === 'a') rawLabel = el.getAttribute('href') || 'Link';
      const label = String(rawLabel || '').replace(/\\s+/g, ' ').trim().slice(0, 46) ||
        (tag === 'input' ? 'Ketik (' + (inputType || 'teks') + ')' : tag.toUpperCase());

      let href = undefined;
      if (tag === 'a' && el.href && /^https?:\\/\\//i.test(el.href)) {
        href = el.href.slice(0, 200);
      }

      candidates.push({
        tag: tag,
        role: role,
        inputType: inputType,
        label: label,
        centerX: Math.round(cx),
        centerY: Math.round(cy),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        top: rect.top,
        left: rect.left,
        href: href
      });
    }

    candidates.sort(function (a, b) {
      if (Math.abs(a.top - b.top) > 18) return a.top - b.top;
      return a.left - b.left;
    });

    const picked = [];
    for (let j = 0; j < candidates.length; j++) {
      if (picked.length >= cap) break;
      const c = candidates[j];
      let tooClose = false;
      for (let k = 0; k < picked.length; k++) {
        const p = picked[k];
        if (Math.hypot(p.centerX - c.centerX, p.centerY - c.centerY) < 26) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
      picked.push({
        index: picked.length + 1,
        tag: c.tag,
        role: c.role,
        inputType: c.inputType,
        label: c.label,
        centerX: c.centerX,
        centerY: c.centerY,
        width: c.width,
        height: c.height,
        href: c.href,
        boxLeft: c.left,
        boxTop: c.top
      });
    }

    if (drawPins && picked.length > 0) {
      const container = document.createElement('div');
      container.id = overlayId;
      container.style.position = 'fixed';
      container.style.inset = '0';
      container.style.pointerEvents = 'none';
      container.style.zIndex = '2147483647';
      container.style.fontFamily = 'ui-sans-serif, system-ui, sans-serif';

      for (let m = 0; m < picked.length; m++) {
        const p = picked[m];
        const isInput = p.tag === 'input' || p.tag === 'textarea' || p.tag === 'select';
        const outline = document.createElement('div');
        outline.style.position = 'fixed';
        outline.style.left = Math.max(0, p.boxLeft) + 'px';
        outline.style.top = Math.max(0, p.boxTop) + 'px';
        outline.style.width = Math.min(vw - Math.max(0, p.boxLeft), p.width) + 'px';
        outline.style.height = Math.min(vh - Math.max(0, p.boxTop), p.height) + 'px';
        outline.style.border = isInput
          ? '1.5px dashed rgba(56, 189, 248, 0.85)'
          : '1.5px solid rgba(140, 254, 0, 0.72)';
        outline.style.borderRadius = '4px';
        outline.style.boxSizing = 'border-box';
        container.appendChild(outline);

        const badge = document.createElement('div');
        badge.textContent = String(p.index);
        badge.style.position = 'fixed';
        badge.style.left = Math.max(2, Math.min(vw - 24, p.boxLeft)) + 'px';
        badge.style.top = Math.max(2, Math.min(vh - 20, p.boxTop - 2)) + 'px';
        badge.style.minWidth = '18px';
        badge.style.height = '18px';
        badge.style.padding = '0 4px';
        badge.style.borderRadius = '999px';
        badge.style.background = isInput ? '#0ea5e9' : '#8cfe00';
        badge.style.color = '#020617';
        badge.style.fontSize = '11px';
        badge.style.fontWeight = '800';
        badge.style.lineHeight = '18px';
        badge.style.textAlign = 'center';
        badge.style.boxShadow = '0 1px 4px rgba(0,0,0,0.65)';
        badge.style.border = '1px solid rgba(0,0,0,0.75)';
        container.appendChild(badge);
      }

      document.documentElement.appendChild(container);
    }

    return {
      elements: picked.map(function (item) {
        return {
          index: item.index,
          tag: item.tag,
          role: item.role,
          inputType: item.inputType,
          label: item.label,
          centerX: item.centerX,
          centerY: item.centerY,
          width: item.width,
          height: item.height,
          href: item.href
        };
      }),
      scrollY: scrollY,
      scrollHeight: scrollHeight,
      viewportWidth: vw,
      viewportHeight: vh
    };
  })(${JSON.stringify({ overlayId: OVERLAY_ID, drawPins: showPins, cap: maxItems })})`;

  return page.evaluate(script) as Promise<{
    elements: LiveWebElement[];
    scrollY: number;
    scrollHeight: number;
    viewportWidth: number;
    viewportHeight: number;
  }>;
}

async function removeOverlay(page: Page): Promise<void> {
  await page
    .evaluate((overlayId) => {
      const el = document.getElementById(overlayId);
      if (el) el.remove();
    }, OVERLAY_ID)
    .catch(() => {});
}

async function captureFrameFromSession(
  session: LiveWebSession,
  actionNote: string,
  startedAt: number,
): Promise<LiveWebFrameResult> {
  const safeCurrentUrl = await assertSafeCurrentUrl(session.page, session.isLocalHtml);
  const title =
    (await session.page.title().catch(() => '')) ||
    (session.isLocalHtml ? session.lastTitle : new URL(safeCurrentUrl).hostname);

  const snap = await collectElementsAndOptionallyOverlay(
    session.page,
    session.showPins,
    MAX_ELEMENTS_SHOWN,
  );

  let imageBuffer: Buffer;
  try {
    imageBuffer = await session.page.screenshot({
      type: 'jpeg',
      quality: 82,
      animations: 'allow',
    });
  } finally {
    if (session.showPins) {
      await removeOverlay(session.page);
    }
  }

  session.elements = snap.elements;
  session.lastUrl = safeCurrentUrl;
  session.lastTitle = title;
  session.lastActivityAt = Date.now();
  scheduleSessionExpiry(session);

  return {
    kind: 'img',
    imageBuffer,
    title,
    url: safeCurrentUrl,
    mode: session.mode,
    showPins: session.showPins,
    scrollY: snap.scrollY,
    scrollHeight: snap.scrollHeight,
    viewportWidth: snap.viewportWidth,
    viewportHeight: snap.viewportHeight,
    elements: snap.elements,
    actionNote,
    canGoBack: session.historyDepth > 0,
    isLocalHtml: session.isLocalHtml,
    elapsedMs: Date.now() - startedAt,
  };
}

async function withSessionLock<T>(session: LiveWebSession, fn: () => Promise<T>): Promise<T> {
  if (session.busy) {
    throw new Error('Sesi web masih memproses sentuhan sebelumnya, tunggu sebentar...');
  }
  session.busy = true;
  try {
    return await fn();
  } finally {
    session.busy = false;
  }
}

export async function openLiveWebSession(
  waJid: string,
  waPhone: string,
  rawUrl: string,
  mode: LiveWebMode = 'mobile',
): Promise<LiveWebFrameResult> {
  const startedAt = Date.now();
  const safeUrl = await validateSafePublicUrl(rawUrl);
  const key = makeSessionKey(waJid, waPhone);

  await closeLiveWebSessionByKey(key);
  await enforceSessionLimit();

  const browser = await getChromiumBrowser();
  const vp = getViewportForMode(mode);
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: vp.deviceScaleFactor,
    isMobile: vp.isMobile,
    hasTouch: vp.hasTouch,
    userAgent: vp.userAgent,
    javaScriptEnabled: true,
    ignoreHTTPSErrors: false,
  });

  try {
    await attachSsrfRouteGuard(context, { sandboxAllowedCdnOnly: false });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);

    // Redirect target=_blank popup tabs into the active live frame cleanly
    context.on('page', async (extraPage) => {
      if (extraPage === page) return;
      try {
        let popupUrl = extraPage.url();
        if (!popupUrl || popupUrl === 'about:blank') {
          await extraPage.waitForURL((u) => /^https?:\/\//i.test(u.toString()), { timeout: 2_500 }).catch(() => {});
          popupUrl = extraPage.url();
        }
        await extraPage.close().catch(() => {});
        if (popupUrl && /^https?:\/\//i.test(popupUrl)) {
          const safePopup = await validateSafePublicUrl(popupUrl);
          await page.goto(safePopup.toString(), { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
        }
      } catch {
        await extraPage.close().catch(() => {});
      }
    });

    try {
      await page.goto(safeUrl.toString(), { waitUntil: 'domcontentloaded', timeout: 22_000 });
    } catch {
      // Fallback for heavy JS pages that stall domcontentloaded
      await page.goto(safeUrl.toString(), { waitUntil: 'commit', timeout: 15_000 });
      await page.waitForTimeout(1_400);
    }
    await page.waitForLoadState('networkidle', { timeout: 4_500 }).catch(() => {});
    await page.waitForTimeout(600);

    const session: LiveWebSession = {
      key,
      context,
      page,
      mode,
      showPins: true,
      viewportWidth: vp.width,
      viewportHeight: vp.height,
      elements: [],
      lastUrl: safeUrl.toString(),
      lastTitle: safeUrl.hostname,
      isLocalHtml: false,
      historyDepth: 0,
      lastInputIndex: null,
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      busy: false,
      expiryTimer: null,
    };

    sessions.set(key, session);
    return await withSessionLock(session, () =>
      captureFrameFromSession(session, 'Web live siap disentuh langsung di WA!', startedAt),
    );
  } catch (err) {
    await context.close().catch(() => {});
    sessions.delete(key);
    scheduleBrowserIdleShutdown();
    throw err;
  }
}

export async function openLiveWebHtmlSession(
  waJid: string,
  waPhone: string,
  rawHtml: string,
  titleLabel = 'HTML Preview',
  mode: LiveWebMode = 'mobile',
): Promise<LiveWebFrameResult> {
  const startedAt = Date.now();
  const trimmed = rawHtml.trim();
  if (!trimmed) {
    throw new Error('Isi file HTML tidak boleh kosong.');
  }
  const key = makeSessionKey(waJid, waPhone);

  await closeLiveWebSessionByKey(key);
  await enforceSessionLimit();

  const browser = await getChromiumBrowser();
  const vp = getViewportForMode(mode);
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: vp.deviceScaleFactor,
    isMobile: vp.isMobile,
    hasTouch: vp.hasTouch,
    userAgent: vp.userAgent,
    javaScriptEnabled: true,
  });

  try {
    // Restrict uploaded HTML files to trusted CDN assets only (no internal network access)
    await attachSsrfRouteGuard(context, { sandboxAllowedCdnOnly: true });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);

    const htmlDoc =
      /^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)
        ? trimmed
        : `<!DOCTYPE html><html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /></head><body>${trimmed}</body></html>`;

    await page.setContent(htmlDoc, { waitUntil: 'domcontentloaded', timeout: 18_000 });
    await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});
    await page.waitForTimeout(450);

    const session: LiveWebSession = {
      key,
      context,
      page,
      mode,
      showPins: true,
      viewportWidth: vp.width,
      viewportHeight: vp.height,
      elements: [],
      lastUrl: 'local://html-preview',
      lastTitle: titleLabel,
      isLocalHtml: true,
      historyDepth: 0,
      lastInputIndex: null,
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      busy: false,
      expiryTimer: null,
    };

    sessions.set(key, session);
    return await withSessionLock(session, () =>
      captureFrameFromSession(session, `File HTML live siap disentuh! (${titleLabel})`, startedAt),
    );
  } catch (err) {
    await context.close().catch(() => {});
    sessions.delete(key);
    scheduleBrowserIdleShutdown();
    throw err;
  }
}

function requireActiveSession(waJid: string, waPhone: string): LiveWebSession {
  const s = getLiveSession(waJid, waPhone);
  if (!s) {
    throw new Error('Belum ada sesi web live aktif. Mulai dengan *.play <link web>*');
  }
  return s;
}

export async function tapLiveWebElement(
  waJid: string,
  waPhone: string,
  elementIndex: number,
): Promise<LiveWebFrameResult> {
  const startedAt = Date.now();
  const session = requireActiveSession(waJid, waPhone);
  return withSessionLock(session, async () => {
    const target = session.elements.find((e) => e.index === elementIndex);
    if (!target) {
      throw new Error(
        `Elemen [${elementIndex}] tidak ditemukan di layar ini. Pilih nomor 1–${session.elements.length}.`,
      );
    }

    const beforeUrl = session.page.url();
    if (target.tag === 'input' || target.tag === 'textarea' || target.tag === 'select') {
      session.lastInputIndex = target.index;
    }

    // Prefer mouse.click for reliable cross-site hit testing, fallback to touchscreen.tap
    await session.page.mouse.click(target.centerX, target.centerY).catch(async () => {
      await session.page.touchscreen.tap(target.centerX, target.centerY);
    });

    await waitForPageSettle(session.page);
    let afterUrl = session.page.url();

    // If tapping a real <a href> link didn't navigate (e.g. sticky overlay swallowed the tap), navigate safely
    if (
      !session.isLocalHtml &&
      afterUrl === beforeUrl &&
      target.tag === 'a' &&
      target.href &&
      /^https?:\/\//i.test(target.href) &&
      target.href !== beforeUrl
    ) {
      try {
        const safeHref = await validateSafePublicUrl(target.href);
        await session.page.goto(safeHref.toString(), { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
        await waitForPageSettle(session.page);
        afterUrl = session.page.url();
      } catch {
        // ignore if blocked or unreachable
      }
    }

    if (afterUrl !== beforeUrl) {
      session.historyDepth += 1;
    }

    const note =
      target.tag === 'input' || target.tag === 'textarea'
        ? `Input [${target.index}] dipilih — ketik *.play type ${target.index} teks kamu*`
        : `Sentuh [${target.index}] ${target.label}`;
    return captureFrameFromSession(session, note, startedAt);
  });
}

export async function clickLiveWebCoordinates(
  waJid: string,
  waPhone: string,
  rawX: string,
  rawY: string,
): Promise<LiveWebFrameResult> {
  const startedAt = Date.now();
  const session = requireActiveSession(waJid, waPhone);
  return withSessionLock(session, async () => {
    const parseCoord = (raw: string, max: number): number => {
      const clean = raw.trim();
      if (clean.endsWith('%')) {
        const pct = Number.parseFloat(clean.slice(0, -1));
        if (!Number.isFinite(pct)) throw new Error('Koordinat persentase tidak valid.');
        return Math.round(Math.max(0, Math.min(100, pct)) * 0.01 * max);
      }
      const px = Number.parseFloat(clean);
      if (!Number.isFinite(px)) throw new Error('Koordinat harus berupa angka pixel atau %.');
      return Math.round(Math.max(1, Math.min(max - 1, px)));
    };

    const x = parseCoord(rawX, session.viewportWidth);
    const y = parseCoord(rawY, session.viewportHeight);
    const beforeUrl = session.page.url();

    await session.page.mouse.click(x, y).catch(async () => {
      await session.page.touchscreen.tap(x, y);
    });

    await waitForPageSettle(session.page);
    if (session.page.url() !== beforeUrl) {
      session.historyDepth += 1;
    }
    return captureFrameFromSession(session, `Sentuh titik (${x}, ${y})`, startedAt);
  });
}

export async function typeIntoLiveWebElement(
  waJid: string,
  waPhone: string,
  text: string,
  options: { index?: number; pressEnter?: boolean } = {},
): Promise<LiveWebFrameResult> {
  const startedAt = Date.now();
  const session = requireActiveSession(waJid, waPhone);
  const cleanText = text.slice(0, 500);
  if (!cleanText) {
    throw new Error('Teks input tidak boleh kosong. Contoh: *.play type 1 cuaca jakarta*');
  }

  return withSessionLock(session, async () => {
    let target: LiveWebElement | undefined;
    if (options.index !== undefined) {
      target = session.elements.find((e) => e.index === options.index);
    } else if (session.lastInputIndex !== null) {
      target = session.elements.find((e) => e.index === session.lastInputIndex);
    }
    if (!target) {
      target = session.elements.find(
        (e) => e.tag === 'input' || e.tag === 'textarea' || e.role === 'searchbox',
      );
    }
    if (!target) {
      throw new Error('Tidak ada kolom input terlihat di layar ini.');
    }

    const beforeUrl = session.page.url();
    await session.page.mouse.click(target.centerX, target.centerY);
    await session.page.waitForTimeout(150);

    // Clear existing text gently then type
    await session.page.keyboard.press('Control+A').catch(() => {});
    await session.page.keyboard.press('Backspace').catch(() => {});
    await session.page.keyboard.type(cleanText, { delay: 12 });

    if (options.pressEnter) {
      await session.page.keyboard.press('Enter');
      await waitForPageSettle(session.page);
      if (session.page.url() !== beforeUrl) {
        session.historyDepth += 1;
      }
    } else {
      await session.page.waitForTimeout(300);
    }

    return captureFrameFromSession(
      session,
      options.pressEnter
        ? `Ketik "${cleanText.slice(0, 32)}" + Enter pada [${target.index}]`
        : `Ketik "${cleanText.slice(0, 32)}" pada [${target.index}]`,
      startedAt,
    );
  });
}

export async function controlLiveWeb(
  waJid: string,
  waPhone: string,
  action: 'down' | 'up' | 'top' | 'bottom' | 'back' | 'fwd' | 'reload' | 'pins' | 'clean' | 'mobile' | 'desktop',
): Promise<LiveWebFrameResult> {
  const startedAt = Date.now();
  const session = requireActiveSession(waJid, waPhone);

  return withSessionLock(session, async () => {
    let note = '';
    if (action === 'down') {
      const step = Math.round(session.viewportHeight * 0.72);
      await session.page.evaluate((dy) => window.scrollBy({ top: dy, behavior: 'instant' as ScrollBehavior }), step);
      await session.page.waitForTimeout(350);
      note = 'Scroll ke bawah';
    } else if (action === 'up') {
      const step = Math.round(session.viewportHeight * 0.72);
      await session.page.evaluate((dy) => window.scrollBy({ top: -dy, behavior: 'instant' as ScrollBehavior }), step);
      await session.page.waitForTimeout(350);
      note = 'Scroll ke atas';
    } else if (action === 'top') {
      await session.page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }));
      await session.page.waitForTimeout(300);
      note = 'Ke paling atas';
    } else if (action === 'bottom') {
      await session.page.evaluate(() =>
        window.scrollTo({
          top: document.documentElement?.scrollHeight || document.body?.scrollHeight || 0,
          behavior: 'instant' as ScrollBehavior,
        }),
      );
      await session.page.waitForTimeout(300);
      note = 'Ke paling bawah';
    } else if (action === 'back') {
      await session.page.goBack({ waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
      session.historyDepth = Math.max(0, session.historyDepth - 1);
      await waitForPageSettle(session.page);
      note = 'Kembali ke halaman sebelumnya';
    } else if (action === 'fwd') {
      await session.page.goForward({ waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
      session.historyDepth += 1;
      await waitForPageSettle(session.page);
      note = 'Maju ke halaman berikutnya';
    } else if (action === 'reload') {
      await session.page.reload({ waitUntil: 'domcontentloaded', timeout: 18_000 }).catch(() => {});
      await waitForPageSettle(session.page);
      note = 'Refresh halaman live';
    } else if (action === 'pins') {
      session.showPins = true;
      note = 'Pin angka sentuh ditampilkan';
    } else if (action === 'clean') {
      session.showPins = false;
      note = 'Tampilan bersih (tanpa pin angka)';
    } else if (action === 'mobile' || action === 'desktop') {
      const vp = getViewportForMode(action);
      session.mode = action;
      session.viewportWidth = vp.width;
      session.viewportHeight = vp.height;
      await session.page.setViewportSize({ width: vp.width, height: vp.height });
      await session.page.waitForTimeout(450);
      note = action === 'mobile' ? 'Mode layar HP aktif' : 'Mode layar Desktop aktif';
    }

    return captureFrameFromSession(session, note, startedAt);
  });
}

export async function recordLiveWebClip(
  waJid: string,
  waPhone: string,
  durationSec = 4,
): Promise<LiveWebClipResult> {
  const startedAt = Date.now();
  const session = requireActiveSession(waJid, waPhone);
  const clampedSec = Math.max(2, Math.min(6, Math.round(durationSec || 4)));

  return withSessionLock(session, async () => {
    const safeUrl = await assertSafeCurrentUrl(session.page, session.isLocalHtml);
    const title =
      (await session.page.title().catch(() => '')) ||
      (session.isLocalHtml ? session.lastTitle : new URL(safeUrl).hostname);
    const workDir = ensureRenderWorkDir();
    const fps = 10;
    const totalFrames = clampedSec * fps;
    const framePaths: string[] = [];

    try {
      await removeOverlay(session.page);
      for (let i = 0; i < totalFrames; i += 1) {
        const frameFile = safeResolveInDir(workDir, `frame_${String(i + 1).padStart(4, '0')}.jpg`);
        const frameBuf = await session.page.screenshot({ type: 'jpeg', quality: 80, animations: 'allow' });
        fs.writeFileSync(frameFile, frameBuf);
        framePaths.push(frameFile);
        await session.page.waitForTimeout(Math.round(1000 / fps));
      }

      const outMp4 = safeResolveInDir(workDir, 'liveweb.mp4');
      const videoBuffer = await encodeFramesToMp4(framePaths, fps, outMp4);
      session.lastActivityAt = Date.now();
      scheduleSessionExpiry(session);

      return {
        kind: 'mp4',
        videoBuffer,
        title,
        url: safeUrl,
        mode: session.mode,
        durationSec: clampedSec,
        elapsedMs: Date.now() - startedAt,
      };
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
}

export async function closeLiveWebSession(waJid: string, waPhone: string): Promise<boolean> {
  return closeLiveWebSessionByKey(makeSessionKey(waJid, waPhone));
}
