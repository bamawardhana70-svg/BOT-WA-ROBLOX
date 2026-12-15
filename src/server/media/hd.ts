import crypto from 'node:crypto';
import sharp from 'sharp';

export interface HdImageResult {
  photoBuffer: Buffer;
  documentBuffer: Buffer;
  documentMimeType: string;
  documentExt: string;
  originalWidth: number;
  originalHeight: number;
  hdWidth: number;
  hdHeight: number;
  scaleFactor: number;
  provider: 'iloveimg' | 'sharp-fallback';
  server?: string;
  fallbackReason?: string;
}

export interface HdEnhanceOptions {
  scale?: 2 | 4;
}

const MAX_SHARP_DIMENSION = 3840;
const MAX_DOCUMENT_BYTES = 24 * 1024 * 1024;
const MAX_PHOTO_DIMENSION = 4096;

interface ImageFileInfo {
  ext: 'png' | 'jpg';
  mimeType: 'image/png' | 'image/jpeg';
  filename: string;
}

interface IlovePdfConfig {
  token?: string;
  taskId?: string;
  servers?: string[];
  [key: string]: unknown;
}

export class ILoveImgUpscaler {
  private static readonly PAGE_URL = 'https://www.iloveimg.com/upscale-image';
  private static readonly GENSP_URL = 'https://www.iloveimg.com/b/gensp/upscaleimage';

  private readonly timeout: number;
  private readonly userAgent: string;

  constructor(options: { timeout?: number; userAgent?: string } = {}) {
    this.timeout = options.timeout ?? 90_000;
    this.userAgent =
      options.userAgent ||
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
  }

  private detectImageInfo(buffer: Buffer, filename = ''): ImageFileInfo {
    const isPng =
      buffer.length >= 4 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47;

    const isJpg =
      buffer.length >= 3 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff;

    if (isPng) {
      return {
        ext: 'png',
        mimeType: 'image/png',
        filename: filename || `upscale_${Date.now()}.png`,
      };
    }

    if (isJpg) {
      return {
        ext: 'jpg',
        mimeType: 'image/jpeg',
        filename: filename || `upscale_${Date.now()}.jpg`,
      };
    }

    throw new Error('Only JPG/JPEG and PNG buffers are supported by ILoveImgUpscaler');
  }

  private parseSetCookies(headers: Headers): string {
    const rawCookies: string[] =
      typeof (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === 'function'
        ? (headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
        : (headers.get('set-cookie') || '')
            .split(/,(?=\s*[^;=,\s]+=[^;,]+)/g)
            .filter(Boolean);

    const jar: string[] = [];
    for (const c of rawCookies) {
      const part = String(c).split(';')[0]?.trim();
      if (part) jar.push(part);
    }
    return jar.join('; ');
  }

  private async request(url: string, options: RequestInit = {}): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeout);

    try {
      return await fetch(url, {
        ...options,
        signal: controller.signal,
        headers: {
          'user-agent': this.userAgent,
          'accept-language': 'en-US,en;q=0.9,id;q=0.8',
          ...(options.headers || {}),
        },
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private extractAssignedJsonObject(html: string, varName: string): string | null {
    const varRegex = new RegExp(`${varName}\\s*=\\s*\\{`);
    const match = varRegex.exec(html);
    if (!match) return null;

    const startIdx = html.indexOf('{', match.index);
    if (startIdx < 0) return null;

    let depth = 0;
    let inString = false;
    let stringChar = '';
    let escaped = false;

    for (let i = startIdx; i < html.length; i += 1) {
      const ch = html[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === stringChar) {
          inString = false;
        }
        continue;
      }

      if (ch === '"' || ch === "'") {
        inString = true;
        stringChar = ch;
        continue;
      }

      if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          return html.slice(startIdx, i + 1);
        }
      }
    }

    return null;
  }

  private async initSession(): Promise<{
    cookies: string;
    token: string;
    taskId: string;
    servers: string[];
    config: IlovePdfConfig;
  }> {
    const res = await this.request(ILoveImgUpscaler.PAGE_URL, {
      method: 'GET',
      headers: {
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    if (!res.ok) {
      throw new Error(`Init session failed: HTTP ${res.status}`);
    }

    const cookies = this.parseSetCookies(res.headers);
    const html = await res.text();

    const rawConfig = this.extractAssignedJsonObject(html, 'ilovepdfConfig');
    if (!rawConfig) {
      throw new Error('Failed to parse ilovepdfConfig from page');
    }

    const config = JSON.parse(rawConfig) as IlovePdfConfig;
    const taskIdMatch = html.match(/ilovepdfConfig\.taskId\s*=\s*['"]([^'"]+)['"]/);
    const taskId = config.taskId || taskIdMatch?.[1];
    const token = config.token;
    const servers = config.servers;

    if (!token || !taskId || !Array.isArray(servers) || servers.length === 0) {
      throw new Error('Incomplete ilovepdfConfig (missing token/taskId/servers)');
    }

    return { cookies, token, taskId, servers, config };
  }

  private async uploadBuffer(params: {
    server: string;
    taskId: string;
    token: string;
    cookies: string;
    buffer: Buffer;
    filename: string;
    mimeType: string;
  }): Promise<{ server_filename: string; [key: string]: unknown }> {
    const { server, taskId, token, cookies, buffer, filename, mimeType } = params;
    const form = new FormData();
    form.append('name', filename);
    form.append('chunk', '0');
    form.append('chunks', '1');
    form.append('task', taskId);
    form.append('preview', '1');
    form.append('v', 'web.0');
    form.append('file', new Blob([new Uint8Array(buffer)], { type: mimeType }), filename);

    const res = await this.request(`https://${server}.iloveimg.com/v1/upload`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        origin: 'https://www.iloveimg.com',
        referer: 'https://www.iloveimg.com/',
        ...(cookies ? { cookie: cookies } : {}),
        'x-requested-with': 'XMLHttpRequest',
      },
      body: form,
    });

    const text = await res.text();
    let json: { server_filename?: string; [key: string]: unknown };
    try {
      json = JSON.parse(text) as { server_filename?: string; [key: string]: unknown };
    } catch {
      throw new Error(`Upload invalid JSON (${res.status}): ${text.slice(0, 200)}`);
    }

    if (!res.ok || !json.server_filename) {
      throw new Error(`Upload failed (${res.status}): ${JSON.stringify(json)}`);
    }

    return { server_filename: json.server_filename, ...json };
  }

  private async fetchSpToken(cookies: string): Promise<string> {
    const res = await this.request(ILoveImgUpscaler.GENSP_URL, {
      method: 'GET',
      headers: {
        accept: 'application/json, text/plain, */*',
        referer: ILoveImgUpscaler.PAGE_URL,
        ...(cookies ? { cookie: cookies } : {}),
        'x-requested-with': 'XMLHttpRequest',
      },
    });

    const text = await res.text();
    let json: { payload?: string; token?: string; error?: string; [key: string]: unknown };
    try {
      json = JSON.parse(text) as { payload?: string; token?: string; error?: string; [key: string]: unknown };
    } catch {
      throw new Error(`gensp invalid JSON (${res.status}): ${text.slice(0, 200)}`);
    }

    const spValue = json.payload || json.token;
    if (!res.ok || !spValue) {
      throw new Error(`gensp failed (${res.status}): ${JSON.stringify(json)}`);
    }

    return spValue;
  }

  private async processTask(params: {
    server: string;
    taskId: string;
    token: string;
    cookies: string;
    serverFilename: string;
    originalFilename: string;
    sp: string;
    multiplier: 2 | 4;
  }): Promise<Record<string, unknown>> {
    const {
      server,
      taskId,
      token,
      cookies,
      serverFilename,
      originalFilename,
      sp,
      multiplier,
    } = params;

    const form = new FormData();
    form.append('task', taskId);
    form.append('tool', 'upscaleimage');
    form.append('v', 'web.0');
    form.append('scale', String(multiplier));
    form.append('multiplier', String(multiplier));
    form.append('sp', sp);
    form.append('files[0][server_filename]', serverFilename);
    form.append('files[0][filename]', originalFilename);

    const res = await this.request(`https://${server}.iloveimg.com/v1/process`, {
      method: 'POST',
      headers: {
        accept: 'application/json, text/plain, */*',
        authorization: `Bearer ${token}`,
        origin: 'https://www.iloveimg.com',
        referer: 'https://www.iloveimg.com/',
        ...(cookies ? { cookie: cookies } : {}),
        'x-requested-with': 'XMLHttpRequest',
      },
      body: form,
    });

    const text = await res.text();
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error(`Process invalid JSON (${res.status}): ${text.slice(0, 200)}`);
    }

    if (!res.ok) {
      throw new Error(`Process failed (${res.status}): ${JSON.stringify(json)}`);
    }

    return json;
  }

  private async downloadResult(params: {
    server: string;
    taskId: string;
    token: string;
    cookies: string;
  }): Promise<{ buffer: Buffer; contentType: string }> {
    const { server, taskId, token, cookies } = params;
    const res = await this.request(`https://${server}.iloveimg.com/v1/download/${taskId}`, {
      method: 'GET',
      headers: {
        accept: '*/*',
        authorization: `Bearer ${token}`,
        origin: 'https://www.iloveimg.com',
        referer: 'https://www.iloveimg.com/',
        ...(cookies ? { cookie: cookies } : {}),
      },
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Download failed (${res.status}): ${errText.slice(0, 200)}`);
    }

    const arrayBuf = await res.arrayBuffer();
    return {
      buffer: Buffer.from(arrayBuf),
      contentType: res.headers.get('content-type') || 'application/octet-stream',
    };
  }

  public async upscale(
    input: Buffer,
    options: { multiplier?: 2 | 4; filename?: string } = {},
  ): Promise<{
    buffer: Buffer;
    contentType: string;
    multiplier: 2 | 4;
    taskId: string;
    server: string;
    processInfo: Record<string, unknown>;
  }> {
    if (!Buffer.isBuffer(input) || input.length === 0) {
      throw new Error('Input must be a non-empty Buffer');
    }

    const multiplier: 2 | 4 = options.multiplier === 4 ? 4 : 2;
    const imgInfo = this.detectImageInfo(input, options.filename);
    const { cookies, token, taskId, servers } = await this.initSession();
    const server = servers[crypto.randomInt(servers.length)];

    const uploaded = await this.uploadBuffer({
      server,
      taskId,
      token,
      cookies,
      buffer: input,
      filename: imgInfo.filename,
      mimeType: imgInfo.mimeType,
    });

    const sp = await this.fetchSpToken(cookies);

    const processInfo = await this.processTask({
      server,
      taskId,
      token,
      cookies,
      serverFilename: uploaded.server_filename,
      originalFilename: imgInfo.filename,
      sp,
      multiplier,
    });

    const downloaded = await this.downloadResult({
      server,
      taskId,
      token,
      cookies,
    });

    return {
      buffer: downloaded.buffer,
      contentType: downloaded.contentType,
      multiplier,
      taskId,
      server,
      processInfo,
    };
  }
}

async function normalizeToPngOrJpgForIloveImg(inputBuffer: Buffer): Promise<Buffer> {
  const isPng =
    inputBuffer.length >= 4 &&
    inputBuffer[0] === 0x89 &&
    inputBuffer[1] === 0x50 &&
    inputBuffer[2] === 0x4e &&
    inputBuffer[3] === 0x47;
  const isJpg =
    inputBuffer.length >= 3 &&
    inputBuffer[0] === 0xff &&
    inputBuffer[1] === 0xd8 &&
    inputBuffer[2] === 0xff;

  if (isPng || isJpg) {
    return inputBuffer;
  }
  return sharp(inputBuffer, { failOn: 'none', pages: 1 }).rotate().png().toBuffer();
}

async function enhanceWithSharpFallback(
  inputBuffer: Buffer,
  origW: number,
  origH: number,
  requestedScale?: 2 | 4,
  fallbackReason?: string,
): Promise<HdImageResult> {
  const maxOrig = Math.max(origW, origH);
  let targetScale = requestedScale || 2;
  if (maxOrig * targetScale > MAX_SHARP_DIMENSION) {
    targetScale = Math.max(1, MAX_SHARP_DIMENSION / maxOrig) as 2 | 4;
  }

  const hdWidth = Math.max(origW, Math.round(origW * targetScale));
  const hdHeight = Math.max(origH, Math.round(origH * targetScale));
  const actualScale = Number((hdWidth / origW).toFixed(2));

  let enhanced = sharp(inputBuffer, { failOn: 'none', pages: 1 }).rotate();
  if (maxOrig < 900) {
    enhanced = enhanced.median(1);
  }
  if (hdWidth > origW || hdHeight > origH) {
    enhanced = enhanced.resize(hdWidth, hdHeight, {
      kernel: sharp.kernel.lanczos3,
      fit: 'fill',
      withoutEnlargement: false,
    });
  }

  enhanced = enhanced
    .modulate({ brightness: 1.01, saturation: 1.06 })
    .sharpen({ sigma: 1.15, m1: 0.8, m2: 2.0, x1: 2, y2: 10, y3: 20 });

  const enhancedRaw = await enhanced.png({ compressionLevel: 6, adaptiveFiltering: true }).toBuffer();

  const photoBuffer = await sharp(enhancedRaw)
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 95, chromaSubsampling: '4:4:4', mozjpeg: true })
    .toBuffer();

  let documentBuffer = enhancedRaw;
  let documentMimeType = 'image/png';
  let documentExt = 'png';
  if (documentBuffer.length > MAX_DOCUMENT_BYTES) {
    documentBuffer = await sharp(enhancedRaw)
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 98, chromaSubsampling: '4:4:4', mozjpeg: true })
      .toBuffer();
    documentMimeType = 'image/jpeg';
    documentExt = 'jpg';
  }

  return {
    photoBuffer,
    documentBuffer,
    documentMimeType,
    documentExt,
    originalWidth: origW,
    originalHeight: origH,
    hdWidth,
    hdHeight,
    scaleFactor: actualScale,
    provider: 'sharp-fallback',
    fallbackReason,
  };
}

export async function enhanceImageToHd(
  inputBuffer: Buffer,
  options: HdEnhanceOptions = {},
): Promise<HdImageResult> {
  if (!inputBuffer || inputBuffer.length === 0) {
    throw new Error('Buffer gambar kosong');
  }

  const base = sharp(inputBuffer, { failOn: 'none', pages: 1 }).rotate();
  const meta = await base.metadata();
  const origW = meta.width || 0;
  const origH = meta.height || 0;
  if (origW <= 0 || origH <= 0) {
    throw new Error('Format gambar tidak valid atau tidak terbaca');
  }

  const maxOrig = Math.max(origW, origH);
  const preferredScale: 2 | 4 = options.scale === 4 ? 4 : options.scale === 2 ? 2 : maxOrig < 700 ? 4 : 2;

  try {
    const normalizedInput = await normalizeToPngOrJpgForIloveImg(inputBuffer);
    const upscaler = new ILoveImgUpscaler({ timeout: 90_000 });
    const res = await upscaler.upscale(normalizedInput, { multiplier: preferredScale });

    const hdMeta = await sharp(res.buffer, { failOn: 'none', pages: 1 }).metadata();
    const hdWidth = hdMeta.width || origW * preferredScale;
    const hdHeight = hdMeta.height || origH * preferredScale;
    const scaleFactor = Number((hdWidth / origW).toFixed(2));

    let photoPipeline = sharp(res.buffer, { failOn: 'none', pages: 1 });
    if (Math.max(hdWidth, hdHeight) > MAX_PHOTO_DIMENSION) {
      photoPipeline = photoPipeline.resize({
        width: MAX_PHOTO_DIMENSION,
        height: MAX_PHOTO_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true,
      });
    }
    const photoBuffer = await photoPipeline
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 95, chromaSubsampling: '4:4:4', mozjpeg: true })
      .toBuffer();

    const isPngOut =
      res.contentType.toLowerCase().includes('png') ||
      (res.buffer.length >= 4 && res.buffer[0] === 0x89 && res.buffer[1] === 0x50);
    let documentBuffer = res.buffer;
    let documentMimeType = isPngOut ? 'image/png' : 'image/jpeg';
    let documentExt = isPngOut ? 'png' : 'jpg';

    if (documentBuffer.length > MAX_DOCUMENT_BYTES) {
      documentBuffer = await sharp(res.buffer, { failOn: 'none', pages: 1 })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 97, chromaSubsampling: '4:4:4', mozjpeg: true })
        .toBuffer();
      documentMimeType = 'image/jpeg';
      documentExt = 'jpg';
    }

    return {
      photoBuffer,
      documentBuffer,
      documentMimeType,
      documentExt,
      originalWidth: origW,
      originalHeight: origH,
      hdWidth,
      hdHeight,
      scaleFactor,
      provider: 'iloveimg',
      server: res.server,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return enhanceWithSharpFallback(inputBuffer, origW, origH, preferredScale, reason);
  }
}
