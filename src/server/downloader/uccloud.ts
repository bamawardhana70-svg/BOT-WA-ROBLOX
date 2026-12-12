import path from 'node:path';
import { store } from '../database/store.js';
import { validateExternalDownloadUrl } from '../security/authMiddleware.js';

const UC_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0';

const UC_API_BASE = 'https://pc-api.uc.cn/1/clouddrive';

export const ALLOWED_UC_HOSTS = new Set([
  'drive.uc.cn',
  'www.drive.uc.cn',
  'fast.uc.cn',
  'www.fast.uc.cn',
  'uc-share.com',
  'www.uc-share.com',
  'pan.quark.cn',
]);

export interface ParsedUcShareLink {
  pwdId: string;
  passcode: string;
  canonicalUrl: string;
  host: string;
}

export interface UcShareFileEntry {
  fid: string;
  fileName: string;
  size: number;
  shareFidToken: string;
  formatType: string;
  isDir: boolean;
  folderPath?: string;
}

export interface UcResolvedDownload {
  pwdId: string;
  title: string;
  selectedFile: UcShareFileEntry;
  allFiles: UcShareFileEntry[];
  downloadUrl: string;
  cookieHeader: string;
  provider: string;
}

export interface UcDownloadedMedia {
  buffer: Buffer;
  fileName: string;
  mimetype: string;
  mediaKind: 'video' | 'audio' | 'image' | 'document';
  sizeBytes: number;
  allFiles: UcShareFileEntry[];
  selectedIndex: number;
  provider: string;
}

export function parseUcShareUrl(rawUrl: string, explicitPasscode?: string): ParsedUcShareLink | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_UC_HOSTS.has(host)) {
    return null;
  }

  const pathMatch = parsed.pathname.match(/\/s\/([a-zA-Z0-9_-]+)/);
  if (!pathMatch || !pathMatch[1]) {
    return null;
  }
  const pwdId = pathMatch[1];

  let passcode =
    (explicitPasscode || '').trim() ||
    parsed.searchParams.get('pwd') ||
    parsed.searchParams.get('passcode') ||
    '';
  if (!passcode && parsed.hash) {
    const hashMatch = parsed.hash.match(/(?:passcode|pwd)=([^&]+)/i);
    if (hashMatch && hashMatch[1]) {
      passcode = decodeURIComponent(hashMatch[1]).trim();
    }
  }

  return {
    pwdId,
    passcode,
    canonicalUrl: `https://${host}/s/${pwdId}`,
    host,
  };
}

function mergeCookies(existingCookie: string, setCookieHeaders: string[]): string {
  const map = new Map<string, string>();
  const addCookieString = (cookieStr: string) => {
    for (const part of cookieStr.split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const name = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      if (!name) continue;
      if (
        ['path', 'domain', 'expires', 'max-age', 'samesite', 'secure', 'httponly'].includes(
          name.toLowerCase(),
        )
      ) {
        continue;
      }
      map.set(name, val);
    }
  };

  if (existingCookie) addCookieString(existingCookie);
  for (const sc of setCookieHeaders) {
    const firstPart = sc.split(';')[0] || '';
    addCookieString(firstPart);
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function extractSetCookies(headers: Headers): string[] {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withGetSetCookie.getSetCookie === 'function') {
    return withGetSetCookie.getSetCookie();
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<{ ok: boolean; status: number; data: T | null; rawText: string; setCookies: string[] }> {
  const controller = new AbortController();
  const timeoutMs = init.timeoutMs ?? 15_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      ...init,
      signal: controller.signal,
    });
    const setCookies = extractSetCookies(resp.headers);
    const rawText = await resp.text();
    let parsed: T | null = null;
    try {
      parsed = JSON.parse(rawText) as T;
    } catch {
      parsed = null;
    }
    return {
      ok: resp.ok,
      status: resp.status,
      data: parsed,
      rawText,
      setCookies,
    };
  } finally {
    clearTimeout(timer);
  }
}

function buildUcHeaders(cookieHeader: string, withJson = false): Record<string, string> {
  return {
    'user-agent': UC_UA,
    accept: 'application/json, text/plain, */*',
    referer: 'https://drive.uc.cn/',
    origin: 'https://drive.uc.cn',
    ...(withJson ? { 'content-type': 'application/json;charset=UTF-8' } : {}),
    ...(cookieHeader ? { cookie: cookieHeader } : {}),
  };
}

async function listUcShareDirectory(params: {
  pwdId: string;
  stoken: string;
  cookieHeader: string;
  pdirFid: string;
  folderPath?: string;
  depth: number;
}): Promise<{ files: UcShareFileEntry[]; shareTitle: string; cookieHeader: string }> {
  let cookieHeader = params.cookieHeader;
  const collected: UcShareFileEntry[] = [];
  let shareTitle = '';
  let page = 1;
  const size = 50;

  while (page <= 4) {
    const qs = new URLSearchParams({
      pr: 'ucpro',
      fr: 'pc',
      pwd_id: params.pwdId,
      stoken: params.stoken,
      pdir_fid: params.pdirFid,
      force: '0',
      _page: String(page),
      _size: String(size),
      _fetch_banner: page === 1 && params.depth === 0 ? '1' : '0',
      _fetch_share: page === 1 && params.depth === 0 ? '1' : '0',
      _fetch_total: '1',
      _sort: 'file_type:asc,updated_at:desc',
    });

    const resp = await fetchJsonWithTimeout<{
      code?: number;
      status?: number;
      message?: string;
      data?: {
        share?: { title?: string };
        list?: Array<{
          fid?: string;
          file_name?: string;
          size?: number;
          share_fid_token?: string;
          format_type?: string;
          file?: boolean;
          dir?: boolean;
        }>;
      };
      metadata?: { _total?: number };
    }>(`${UC_API_BASE}/share/sharepage/detail?${qs.toString()}`, {
      method: 'GET',
      headers: buildUcHeaders(cookieHeader),
    });

    if (resp.setCookies.length > 0) {
      cookieHeader = mergeCookies(cookieHeader, resp.setCookies);
    }

    if (!resp.data || (resp.data.code !== undefined && resp.data.code !== 0)) {
      throw new Error(resp.data?.message || `UC Cloud detail error (HTTP ${resp.status})`);
    }

    if (!shareTitle && resp.data.data?.share?.title) {
      shareTitle = resp.data.data.share.title;
    }

    const list = resp.data.data?.list || [];
    for (const item of list) {
      if (!item.fid || !item.file_name) continue;
      const isDir = Boolean(item.dir && !item.file);
      if (isDir) {
        if (params.depth < 2 && collected.length < 100) {
          const subPath = params.folderPath ? `${params.folderPath}/${item.file_name}` : item.file_name;
          const nested = await listUcShareDirectory({
            pwdId: params.pwdId,
            stoken: params.stoken,
            cookieHeader,
            pdirFid: item.fid,
            folderPath: subPath,
            depth: params.depth + 1,
          });
          cookieHeader = nested.cookieHeader;
          collected.push(...nested.files);
        }
      } else {
        collected.push({
          fid: item.fid,
          fileName: item.file_name,
          size: Number(item.size || 0),
          shareFidToken: String(item.share_fid_token || ''),
          formatType: String(item.format_type || ''),
          isDir: false,
          folderPath: params.folderPath,
        });
      }
    }

    const total = Number(resp.data.metadata?._total ?? list.length);
    if (list.length < size || page * size >= total) break;
    page += 1;
  }

  return { files: collected, shareTitle, cookieHeader };
}

function extractUrlCandidate(obj: unknown): string {
  if (!obj) return '';
  if (typeof obj === 'string') {
    const t = obj.trim();
    return /^https?:\/\//i.test(t) ? t : '';
  }
  if (typeof obj !== 'object') return '';
  const rec = obj as Record<string, unknown>;
  for (const key of [
    'downloadUrl',
    'download_url',
    'dlink',
    'dl_url',
    'url',
    'link',
    'fileUrl',
    'file_url',
  ]) {
    const val = rec[key];
    if (typeof val === 'string' && /^https?:\/\//i.test(val.trim())) {
      return val.trim();
    }
  }
  return '';
}

function parseSizeBytes(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.trunc(raw);
  }
  if (typeof raw !== 'string') return 0;
  const s = raw.trim();
  if (/^\d+$/.test(s)) return Number(s);
  const m = s.match(/^([\d.]+)\s*(B|KB|MB|GB|KIB|MIB|GIB)$/i);
  if (!m) return 0;
  const num = Number(m[1]);
  if (!Number.isFinite(num)) return 0;
  const unit = m[2].toUpperCase();
  const mul =
    unit === 'GB' || unit === 'GIB'
      ? 1024 ** 3
      : unit === 'MB' || unit === 'MIB'
        ? 1024 ** 2
        : unit === 'KB' || unit === 'KIB'
          ? 1024
          : 1;
  return Math.trunc(num * mul);
}

async function resolveViaTheresavUcDriveApi(params: {
  canonicalUrl: string;
  pwdId: string;
  passcode: string;
  fileIndex?: number;
}): Promise<UcResolvedDownload | null> {
  const apiKey = store.getTheresavApiKey().trim();
  if (!apiKey) return null;

  const targetUrl = params.passcode
    ? `${params.canonicalUrl}?pwd=${encodeURIComponent(params.passcode)}`
    : params.canonicalUrl;
  const endpoint = `https://api.theresav.eu/api/download/ucdrive?url=${encodeURIComponent(targetUrl)}`;

  try {
    const resp = await fetchJsonWithTimeout<Record<string, unknown>>(endpoint, {
      method: 'GET',
      headers: {
        'x-apikey': apiKey,
        accept: 'application/json, */*',
        'user-agent': UC_UA,
      },
      timeoutMs: 25_000,
    });

    if (!resp.ok || !resp.data || typeof resp.data !== 'object') {
      return null;
    }

    const root = resp.data;
    if (root.status === false || root.success === false) {
      return null;
    }

    const payloadNode =
      (root.result && typeof root.result === 'object' ? root.result : undefined) ||
      (root.data && typeof root.data === 'object' ? root.data : undefined) ||
      root;

    const payloadRec = Array.isArray(payloadNode)
      ? undefined
      : (payloadNode as Record<string, unknown>);

    const rawList: Array<Record<string, unknown>> = Array.isArray(payloadNode)
      ? (payloadNode.filter((x) => x && typeof x === 'object') as Array<Record<string, unknown>>)
      : Array.isArray(payloadRec?.files)
        ? (payloadRec.files.filter((x) => x && typeof x === 'object') as Array<Record<string, unknown>>)
        : Array.isArray(payloadRec?.list)
          ? (payloadRec.list.filter((x) => x && typeof x === 'object') as Array<Record<string, unknown>>)
          : [];

    if (rawList.length > 0) {
      const idx =
        typeof params.fileIndex === 'number' && Number.isFinite(params.fileIndex)
          ? Math.trunc(params.fileIndex) - 1
          : 0;
      const clampedIdx = idx >= 0 && idx < rawList.length ? idx : 0;
      const chosen = rawList[clampedIdx];
      const dl = extractUrlCandidate(chosen) || extractUrlCandidate(payloadRec) || extractUrlCandidate(root);
      if (!dl) return null;

      const allFiles: UcShareFileEntry[] = rawList.map((item, i) => ({
        fid: String(item.fid || item.id || `uc_${i + 1}`),
        fileName: String(
          item.fileName || item.file_name || item.filename || item.name || item.title || `ucdrive-file-${i + 1}`,
        ),
        size: parseSizeBytes(item.size ?? item.fileSize ?? item.sizeBytes),
        shareFidToken: String(item.share_fid_token || ''),
        formatType: String(item.mimetype || item.mime || item.formatType || ''),
        isDir: false,
      }));

      const selectedFile = allFiles[clampedIdx];
      return {
        pwdId: params.pwdId,
        title: selectedFile.fileName,
        selectedFile,
        allFiles,
        downloadUrl: validateExternalDownloadUrl(dl),
        cookieHeader: typeof chosen.cookie === 'string' ? chosen.cookie : typeof payloadRec?.cookie === 'string' ? payloadRec.cookie : '',
        provider: 'THERESAV_UCDRIVE',
      };
    }

    const dlUrl = extractUrlCandidate(payloadRec) || extractUrlCandidate(root);
    if (!dlUrl) return null;

    let inferredName = String(
      payloadRec?.fileName ||
        payloadRec?.file_name ||
        payloadRec?.filename ||
        payloadRec?.name ||
        payloadRec?.title ||
        root.title ||
        '',
    ).trim();
    if (!inferredName) {
      try {
        const u = new URL(dlUrl);
        inferredName = decodeURIComponent(path.basename(u.pathname) || '').trim();
      } catch {
        // ignore URL parse error
      }
    }
    if (!inferredName || inferredName === '/') {
      inferredName = `ucdrive-${params.pwdId}`;
    }

    const sizeBytes = parseSizeBytes(
      payloadRec?.size ?? payloadRec?.fileSize ?? payloadRec?.sizeBytes ?? payloadRec?.filesize,
    );
    const mimeHint = String(
      payloadRec?.mimetype || payloadRec?.mime || payloadRec?.contentType || payloadRec?.format || '',
    );
    const entry: UcShareFileEntry = {
      fid: String(payloadRec?.fid || params.pwdId),
      fileName: inferredName,
      size: sizeBytes,
      shareFidToken: '',
      formatType: mimeHint,
      isDir: false,
    };

    return {
      pwdId: params.pwdId,
      title: inferredName,
      selectedFile: entry,
      allFiles: [entry],
      downloadUrl: validateExternalDownloadUrl(dlUrl),
      cookieHeader: typeof payloadRec?.cookie === 'string' ? payloadRec.cookie : '',
      provider: 'THERESAV_UCDRIVE',
    };
  } catch (err) {
    store.addLog(
      'WARN',
      'UC_DOWNLOADER',
      `Theresav UC Drive API fallback for ${params.pwdId}: ${err instanceof Error ? err.message : 'unknown'}`,
    );
    return null;
  }
}

async function resolveViaCustomUcApi(params: {
  customApiBase: string;
  canonicalUrl: string;
  pwdId: string;
  passcode: string;
}): Promise<{ downloadUrl: string; fileName?: string; provider: string } | null> {
  const base = params.customApiBase.trim().replace(/\/+$/, '');
  if (!base) return null;
  let safeApiBase = '';
  try {
    safeApiBase = validateExternalDownloadUrl(base);
  } catch {
    return null;
  }

  try {
    const endpoint = new URL(safeApiBase);
    endpoint.searchParams.set('url', params.canonicalUrl);
    if (params.passcode) endpoint.searchParams.set('pwd', params.passcode);
    const apiKey = store.getTheresavApiKey().trim();
    const resp = await fetchJsonWithTimeout<{
      downloadUrl?: string;
      download_url?: string;
      url?: string;
      fileName?: string;
      file_name?: string;
      title?: string;
      data?: {
        downloadUrl?: string;
        download_url?: string;
        url?: string;
        fileName?: string;
        file_name?: string;
      };
      result?: {
        downloadUrl?: string;
        download_url?: string;
        url?: string;
        fileName?: string;
        file_name?: string;
        filename?: string;
      };
    }>(endpoint.toString(), {
      method: 'GET',
      headers: {
        'user-agent': UC_UA,
        accept: 'application/json',
        ...(apiKey ? { 'x-apikey': apiKey } : {}),
      },
      timeoutMs: 18_000,
    });
    const d = resp.data;
    const rawDl =
      d?.downloadUrl ||
      d?.download_url ||
      d?.url ||
      d?.data?.downloadUrl ||
      d?.data?.download_url ||
      d?.data?.url ||
      d?.result?.downloadUrl ||
      d?.result?.download_url ||
      d?.result?.url;
    if (rawDl && /^https?:\/\//i.test(rawDl)) {
      return {
        downloadUrl: validateExternalDownloadUrl(rawDl),
        fileName:
          d?.fileName ||
          d?.file_name ||
          d?.title ||
          d?.data?.fileName ||
          d?.data?.file_name ||
          d?.result?.fileName ||
          d?.result?.file_name ||
          d?.result?.filename,
        provider: 'UC_CLOUD_CUSTOM_API',
      };
    }
  } catch {
    // fallback to direct UC Cloud API
  }
  return null;
}

async function resolveDownloadViaSavedDriveCookie(params: {
  pwdId: string;
  stoken: string;
  file: UcShareFileEntry;
  cookieHeader: string;
}): Promise<{ downloadUrl: string; cookieHeader: string }> {
  let cookieHeader = params.cookieHeader;
  const savedFids: string[] = [];

  try {
    const saveResp = await fetchJsonWithTimeout<{
      code?: number;
      message?: string;
      data?: { task_id?: string };
    }>(`${UC_API_BASE}/share/sharepage/save?pr=ucpro&fr=pc`, {
      method: 'POST',
      headers: buildUcHeaders(cookieHeader, true),
      body: JSON.stringify({
        fid_list: [params.file.fid],
        fid_token_list: [params.file.shareFidToken],
        to_pdir_fid: '0',
        pwd_id: params.pwdId,
        stoken: params.stoken,
        pdir_fid: '0',
        scene: 'link',
      }),
    });

    if (saveResp.setCookies.length > 0) {
      cookieHeader = mergeCookies(cookieHeader, saveResp.setCookies);
    }

    const taskId = saveResp.data?.data?.task_id;
    if (!saveResp.ok || !taskId || (saveResp.data?.code !== undefined && saveResp.data.code !== 0)) {
      throw new Error(saveResp.data?.message || `UC save task gagal (HTTP ${saveResp.status})`);
    }

    for (let attempt = 0; attempt < 15; attempt += 1) {
      const taskUrl = `${UC_API_BASE}/task?pr=ucpro&fr=pc&task_id=${encodeURIComponent(taskId)}&retry_index=${attempt}`;
      const taskResp = await fetchJsonWithTimeout<{
        code?: number;
        message?: string;
        data?: {
          status?: number;
          save_as?: {
            save_as_top_fids?: string[];
          };
        };
      }>(taskUrl, {
        method: 'GET',
        headers: buildUcHeaders(cookieHeader),
      });

      if (taskResp.setCookies.length > 0) {
        cookieHeader = mergeCookies(cookieHeader, taskResp.setCookies);
      }

      const fids = taskResp.data?.data?.save_as?.save_as_top_fids;
      if (Array.isArray(fids) && fids.length > 0) {
        savedFids.push(...fids);
        break;
      }
      if (taskResp.data?.data?.status === 2) {
        break;
      }
      await new Promise((r) => setTimeout(r, 700));
    }

    if (savedFids.length === 0) {
      throw new Error('UC Cloud gagal menyimpan file sementara untuk mengambil link download.');
    }

    const dlResp = await fetchJsonWithTimeout<{
      code?: number;
      message?: string;
      data?: Array<{ download_url?: string }>;
    }>(`${UC_API_BASE}/file/download?pr=ucpro&fr=pc`, {
      method: 'POST',
      headers: buildUcHeaders(cookieHeader, true),
      body: JSON.stringify({ fids: [savedFids[0]] }),
    });

    if (dlResp.setCookies.length > 0) {
      cookieHeader = mergeCookies(cookieHeader, dlResp.setCookies);
    }

    const rawUrl = dlResp.data?.data?.[0]?.download_url;
    if (!rawUrl) {
      throw new Error(dlResp.data?.message || 'Link download UC Cloud tidak tersedia.');
    }

    return {
      downloadUrl: validateExternalDownloadUrl(rawUrl),
      cookieHeader,
    };
  } finally {
    if (savedFids.length > 0) {
      // Best-effort cleanup of temporary file saved to UC Drive
      void fetchJsonWithTimeout(`${UC_API_BASE}/file/delete?pr=ucpro&fr=pc`, {
        method: 'POST',
        headers: buildUcHeaders(cookieHeader, true),
        body: JSON.stringify({
          action_type: 2,
          filelist: savedFids,
          exclude_fids: [],
        }),
        timeoutMs: 8_000,
      }).catch(() => {});
    }
  }
}

export async function resolveUcCloudShare(params: {
  url: string;
  passcode?: string;
  fileIndex?: number;
}): Promise<UcResolvedDownload> {
  const parsed = parseUcShareUrl(params.url, params.passcode);
  if (!parsed) {
    throw new Error(
      'Link UC Cloud tidak valid. Gunakan link dari drive.uc.cn/s/..., fast.uc.cn/s/..., atau uc-share.com/s/...',
    );
  }

  // Step 0: Primary API provider — Theresav UC Drive API (with x-apikey header)
  const theresavRes = await resolveViaTheresavUcDriveApi({
    canonicalUrl: parsed.canonicalUrl,
    pwdId: parsed.pwdId,
    passcode: parsed.passcode,
    fileIndex: params.fileIndex,
  });
  if (theresavRes) {
    return theresavRes;
  }

  const configuredCookie = store.getUcCloudCookie().trim();
  let cookieHeader = configuredCookie;

  // Step 1: Visit share page to collect initial session/anti-bot cookies
  try {
    const pageResp = await fetch(parsed.canonicalUrl, {
      method: 'GET',
      headers: {
        'user-agent': UC_UA,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        ...(cookieHeader ? { cookie: cookieHeader } : {}),
      },
      redirect: 'follow',
    });
    cookieHeader = mergeCookies(cookieHeader, extractSetCookies(pageResp.headers));
    await pageResp.arrayBuffer().catch(() => {});
  } catch {
    // Non-fatal; continue to API
  }

  // Step 2: Obtain share stoken
  const tokenResp = await fetchJsonWithTimeout<{
    code?: number;
    status?: number;
    message?: string;
    data?: { stoken?: string; title?: string };
  }>(`${UC_API_BASE}/share/sharepage/token?pr=ucpro&fr=pc`, {
    method: 'POST',
    headers: buildUcHeaders(cookieHeader, true),
    body: JSON.stringify({
      pwd_id: parsed.pwdId,
      passcode: parsed.passcode,
    }),
  });

  if (tokenResp.setCookies.length > 0) {
    cookieHeader = mergeCookies(cookieHeader, tokenResp.setCookies);
  }

  const stoken = tokenResp.data?.data?.stoken;
  if (!tokenResp.ok || !stoken || (tokenResp.data?.code !== undefined && tokenResp.data.code !== 0)) {
    const rawMsg = tokenResp.data?.message || `HTTP ${tokenResp.status}`;
    if (tokenResp.data?.code === 41008 || /提取码|密码|passcode/i.test(rawMsg)) {
      throw new Error(
        'Link UC Cloud ini memerlukan passcode/sandi. Kirim: .uc <link> --pwd <kode>',
      );
    }
    if (tokenResp.data?.code === 41006 || tokenResp.status === 404) {
      throw new Error('Link share UC Cloud tidak ditemukan atau sudah kedaluwarsa.');
    }
    throw new Error(`Gagal membuka link UC Cloud: ${rawMsg}`);
  }

  // Step 3: List files in share (recursively handles folders up to depth 2)
  const listed = await listUcShareDirectory({
    pwdId: parsed.pwdId,
    stoken,
    cookieHeader,
    pdirFid: '0',
    depth: 0,
  });
  cookieHeader = listed.cookieHeader;

  if (listed.files.length === 0) {
    throw new Error('Folder/link UC Cloud ini kosong atau tidak berisi file yang bisa diunduh.');
  }

  const requestedIdx =
    typeof params.fileIndex === 'number' && Number.isFinite(params.fileIndex)
      ? Math.trunc(params.fileIndex) - 1
      : 0;
  if (requestedIdx < 0 || requestedIdx >= listed.files.length) {
    throw new Error(
      `Nomor file (--file ${requestedIdx + 1}) di luar jangkauan. Total file tersedia: ${listed.files.length}.`,
    );
  }
  const selectedFile = listed.files[requestedIdx];

  // Step 4A: Optional custom UC Cloud resolver endpoint if owner configured UC_CLOUD_API_URL
  const customApiUrl = store.getUcCloudApiUrl();
  if (customApiUrl) {
    const customRes = await resolveViaCustomUcApi({
      customApiBase: customApiUrl,
      canonicalUrl: parsed.canonicalUrl,
      pwdId: parsed.pwdId,
      passcode: parsed.passcode,
    });
    if (customRes) {
      return {
        pwdId: parsed.pwdId,
        title: customRes.fileName || selectedFile.fileName,
        selectedFile,
        allFiles: listed.files,
        downloadUrl: customRes.downloadUrl,
        cookieHeader,
        provider: customRes.provider,
      };
    }
  }

  // Step 4B: Direct share file/download attempt
  const directDlResp = await fetchJsonWithTimeout<{
    code?: number;
    status?: number;
    message?: string;
    data?:
      | Array<{ download_url?: string }>
      | { download_url?: string; list?: Array<{ download_url?: string }> };
  }>(`${UC_API_BASE}/file/download?pr=ucpro&fr=pc`, {
    method: 'POST',
    headers: buildUcHeaders(cookieHeader, true),
    body: JSON.stringify({
      fids: [selectedFile.fid],
      pwd_id: parsed.pwdId,
      stoken,
      fids_token: [selectedFile.shareFidToken],
    }),
  });

  if (directDlResp.setCookies.length > 0) {
    cookieHeader = mergeCookies(cookieHeader, directDlResp.setCookies);
  }

  const directRawData = directDlResp.data?.data;
  const directUrl = Array.isArray(directRawData)
    ? directRawData[0]?.download_url
    : directRawData?.download_url || directRawData?.list?.[0]?.download_url;

  if (directUrl && /^https?:\/\//i.test(directUrl)) {
    return {
      pwdId: parsed.pwdId,
      title: listed.shareTitle || selectedFile.fileName,
      selectedFile,
      allFiles: listed.files,
      downloadUrl: validateExternalDownloadUrl(directUrl),
      cookieHeader,
      provider: 'UC_CLOUD_DIRECT',
    };
  }

  // Step 4C: Cookie-authenticated Save-to-Drive -> Download -> Delete fallback
  if (configuredCookie) {
    const savedDl = await resolveDownloadViaSavedDriveCookie({
      pwdId: parsed.pwdId,
      stoken,
      file: selectedFile,
      cookieHeader,
    });
    return {
      pwdId: parsed.pwdId,
      title: listed.shareTitle || selectedFile.fileName,
      selectedFile,
      allFiles: listed.files,
      downloadUrl: savedDl.downloadUrl,
      cookieHeader: savedDl.cookieHeader,
      provider: 'UC_CLOUD_COOKIE',
    };
  }

  const reason = directDlResp.data?.message || `HTTP ${directDlResp.status}`;
  throw new Error(
    `UC Cloud menolak unduhan guest untuk "${selectedFile.fileName}" (${reason}). Minta Owner mengisi UC_CLOUD_COOKIE atau UC_CLOUD_API_URL di Settings Dashboard.`,
  );
}

const MIME_BY_EXT: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.rar': 'application/vnd.rar',
  '.7z': 'application/x-7z-compressed',
  '.txt': 'text/plain',
  '.apk': 'application/vnd.android.package-archive',
};

export function inferUcMimeAndKind(
  fileName: string,
  formatType?: string,
  httpContentType?: string | null,
): { mimetype: string; mediaKind: 'video' | 'audio' | 'image' | 'document' } {
  const ext = path.extname(fileName || '').toLowerCase();
  const extMime = MIME_BY_EXT[ext] || '';
  const cleanHttpMime = (httpContentType || '').split(';')[0].trim().toLowerCase();
  const mimetype =
    extMime ||
    (cleanHttpMime && cleanHttpMime !== 'application/octet-stream' ? cleanHttpMime : '') ||
    (formatType && formatType.includes('/') ? formatType.toLowerCase() : '') ||
    'application/octet-stream';

  if (mimetype === 'video/mp4' || ['.mp4', '.mov', '.m4v'].includes(ext)) {
    return { mimetype: 'video/mp4', mediaKind: 'video' };
  }
  if (mimetype.startsWith('audio/') || ['.mp3', '.m4a', '.aac', '.ogg', '.wav', '.flac'].includes(ext)) {
    return { mimetype, mediaKind: 'audio' };
  }
  if (
    mimetype.startsWith('image/') &&
    !mimetype.includes('svg') &&
    ['.jpg', '.jpeg', '.png', '.webp'].includes(ext)
  ) {
    return { mimetype, mediaKind: 'image' };
  }
  return { mimetype, mediaKind: 'document' };
}

export async function downloadUcCloudMedia(params: {
  url: string;
  passcode?: string;
  fileIndex?: number;
  maxSizeMb?: number;
}): Promise<UcDownloadedMedia> {
  const maxSizeMb = Math.min(80, Math.max(10, params.maxSizeMb ?? 60));
  const maxBytes = maxSizeMb * 1024 * 1024;

  const resolved = await resolveUcCloudShare({
    url: params.url,
    passcode: params.passcode,
    fileIndex: params.fileIndex,
  });

  if (resolved.selectedFile.size > maxBytes) {
    const fileMb = (resolved.selectedFile.size / (1024 * 1024)).toFixed(1);
    throw new Error(
      `Ukuran file "${resolved.selectedFile.fileName}" (${fileMb} MB) melebihi batas pengiriman WhatsApp (${maxSizeMb} MB).`,
    );
  }

  const safeUrl = validateExternalDownloadUrl(resolved.downloadUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);

  try {
    let dlHost = '';
    try {
      dlHost = new URL(safeUrl).hostname.toLowerCase();
    } catch {
      dlHost = '';
    }
    const isUcCdnHost =
      dlHost.endsWith('uc.cn') || dlHost.endsWith('quark.cn') || dlHost.endsWith('ucweb.com');
    const resp = await fetch(safeUrl, {
      method: 'GET',
      headers: {
        'user-agent': UC_UA,
        ...(isUcCdnHost || resolved.provider !== 'THERESAV_UCDRIVE'
          ? { referer: 'https://drive.uc.cn/', origin: 'https://drive.uc.cn' }
          : {}),
        accept: '*/*',
        ...(resolved.cookieHeader ? { cookie: resolved.cookieHeader } : {}),
      },
      redirect: 'follow',
      signal: controller.signal,
    });

    if (!resp.ok) {
      throw new Error(`Download UC Cloud gagal (HTTP ${resp.status})`);
    }

    const contentLength = Number(resp.headers.get('content-length') || 0);
    if (contentLength > maxBytes) {
      const mb = (contentLength / (1024 * 1024)).toFixed(1);
      throw new Error(`Ukuran file (${mb} MB) melebihi batas (${maxSizeMb} MB).`);
    }

    const body = resp.body;
    if (!body) {
      throw new Error('Response download UC Cloud kosong.');
    }

    const reader = body.getReader();
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          void reader.cancel().catch(() => {});
          throw new Error(`Ukuran file melebihi batas maksimal ${maxSizeMb} MB.`);
        }
        chunks.push(Buffer.from(value));
      }
    }

    const buffer = Buffer.concat(chunks);
    if (buffer.length === 0) {
      throw new Error('File yang diunduh dari UC Cloud kosong (0 bytes).');
    }

    const httpMime = resp.headers.get('content-type');
    const inferred = inferUcMimeAndKind(
      resolved.selectedFile.fileName,
      resolved.selectedFile.formatType,
      httpMime,
    );

    return {
      buffer,
      fileName: resolved.selectedFile.fileName,
      mimetype: inferred.mimetype,
      mediaKind: inferred.mediaKind,
      sizeBytes: buffer.length,
      allFiles: resolved.allFiles,
      selectedIndex: typeof params.fileIndex === 'number' ? Math.max(1, params.fileIndex) : 1,
      provider: resolved.provider,
    };
  } finally {
    clearTimeout(timer);
  }
}
