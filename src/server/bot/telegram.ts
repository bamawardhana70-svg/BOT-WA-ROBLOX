import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { store } from '../database/store.js';
import type {
  BotSendOptions,
  TelegramSessionInfo,
  WaMessageKeyLike,
} from '../types.js';
import {
  checkAndHandleAfkPassive,
  handleIncomingWhatsappCommand,
  hasActiveAfkUsers,
  isBotCommandOrBatchReply,
  type GroupMetadataInfo,
  type GroupParticipantInfo,
  type SendButtonsOptions,
} from './commands.js';
import { canConsumePlainGameReply } from './games.js';
import { canConsumePlainLiveWebReply } from './liveWeb.js';
import {
  fetchPrayerScheduleForDate,
  formatPrayerAnnouncementMessage,
  getTimezoneShortLabel,
  normalizePrayerTimezone,
  type PrayerTimeKey,
} from './prayer.js';

const PREVENTIVE_RECONNECT_INTERVAL_MS = 30 * 60_000;
const TELEGRAM_POLL_TIMEOUT_SEC = 25;
const MAX_TELEGRAM_TEXT_LEN = 3950;
const MAX_TELEGRAM_CAPTION_LEN = 1000;
const MAX_DOWNLOAD_FILE_BYTES = 45 * 1024 * 1024;

interface TelegramUserObj {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

interface TelegramChatObj {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
  description?: string;
  permissions?: {
    can_send_messages?: boolean;
  };
}

interface TelegramPhotoSize {
  file_id: string;
  file_unique_id?: string;
  width?: number;
  height?: number;
  file_size?: number;
}

interface TelegramDocument {
  file_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

interface TelegramAudio {
  file_id: string;
  file_name?: string;
  mime_type?: string;
  duration?: number;
  file_size?: number;
}

interface TelegramVoice {
  file_id: string;
  mime_type?: string;
  duration?: number;
  file_size?: number;
}

interface TelegramVideo {
  file_id: string;
  file_name?: string;
  mime_type?: string;
  duration?: number;
  file_size?: number;
}

interface TelegramSticker {
  file_id: string;
  is_animated?: boolean;
  is_video?: boolean;
  file_size?: number;
}

interface TelegramMessageEntity {
  type: string;
  offset: number;
  length: number;
  user?: TelegramUserObj;
}

interface TelegramMessage {
  message_id: number;
  from?: TelegramUserObj;
  sender_chat?: TelegramChatObj;
  chat: TelegramChatObj;
  date: number;
  text?: string;
  caption?: string;
  entities?: TelegramMessageEntity[];
  caption_entities?: TelegramMessageEntity[];
  reply_to_message?: TelegramMessage;
  photo?: TelegramPhotoSize[];
  video?: TelegramVideo;
  animation?: TelegramVideo;
  video_note?: { file_id: string; file_size?: number };
  audio?: TelegramAudio;
  voice?: TelegramVoice;
  sticker?: TelegramSticker;
  document?: TelegramDocument;
  new_chat_members?: TelegramUserObj[];
  left_chat_member?: TelegramUserObj;
}

interface TelegramCallbackQuery {
  id: string;
  from: TelegramUserObj;
  message?: TelegramMessage;
  data?: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
  my_chat_member?: {
    chat: TelegramChatObj;
    from: TelegramUserObj;
    new_chat_member?: {
      user?: TelegramUserObj;
      status?: string;
    };
  };
}

interface TelegramInlineButton {
  text: string;
  callback_data?: string;
  url?: string;
}

class TelegramApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = 'TelegramApiError';
  }
}

function redactToken(text: string, token: string): string {
  if (!token) return text;
  return text.split(token).join('[TELEGRAM_TOKEN_REDACTED]');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function splitTextChunks(text: string, maxLen = MAX_TELEGRAM_TEXT_LEN): string[] {
  const clean = String(text || '').trim();
  if (!clean) return [''];
  if (clean.length <= maxLen) return [clean];

  const chunks: string[] = [];
  let remaining = clean;
  while (remaining.length > maxLen) {
    let splitIdx = remaining.lastIndexOf('\n', maxLen);
    if (splitIdx < Math.floor(maxLen * 0.4)) {
      splitIdx = remaining.lastIndexOf(' ', maxLen);
    }
    if (splitIdx <= 0) {
      splitIdx = maxLen;
    }
    chunks.push(remaining.slice(0, splitIdx).trimEnd());
    remaining = remaining.slice(splitIdx).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function formatTelegramDisplayName(u?: {
  first_name?: string;
  last_name?: string;
  username?: string;
  firstName?: string;
  lastName?: string;
}): string {
  if (!u) return 'User';
  const full = [u.first_name || u.firstName, u.last_name || u.lastName]
    .filter(Boolean)
    .join(' ')
    .trim();
  if (full) return full;
  if (u.username) return `@${u.username}`;
  return 'User';
}

const REGISTERED_TELEGRAM_COMMANDS = [
  { command: 'menu', description: 'Tampilkan menu utama BAXDEV Bot' },
  { command: 'upload', description: 'Upload musik YouTube/TikTok ke Roblox' },
  { command: 'roblox', description: 'Tautkan akun Roblox & Open Cloud API Key' },
  { command: 'ytmp3', description: 'Download audio MP3 YouTube (single/multi)' },
  { command: 'ytmp4', description: 'Download video MP4 YouTube' },
  { command: 'ytmeta', description: 'Cek metadata & verifikasi link aktif YT/TT' },
  { command: 'ytterbaru', description: 'Cari 5 video YouTube terbaru' },
  { command: 'tt', description: 'Download video TikTok tanpa watermark' },
  { command: 'ttmp3', description: 'Download audio MP3 TikTok' },
  { command: 'song', description: 'Video lirik Apple Music style (.song <judul> [mulai akhir] [9:16])' },
  { command: 'vidlirik', description: 'Video lirik IDE (.vidlirik <judul/link yt> [mulai akhir])' },
  { command: 'uc', description: 'Download file UC Cloud (Private Chat)' },
  { command: 'hd', description: 'Tingkatkan foto menjadi HD' },
  { command: 's', description: 'Ubah foto/video menjadi stiker' },
  { command: 'sa', description: 'Buat stiker bersuara / audio sticker' },
  { command: 'qc', description: 'Buat stiker quote chat' },
  { command: 'brat', description: 'Buat stiker teks brat' },
  { command: 'smeme', description: 'Buat stiker meme teks atas|bawah' },
  { command: 'toimg', description: 'Ubah stiker kembali ke gambar PNG' },
  { command: 'tomp3', description: 'Ekstrak audio MP3 dari video/VN' },
  { command: 'vn', description: 'Ubah audio/video ke Voice Note' },
  { command: 'cut', description: 'Potong audio berdasarkan waktu' },
  { command: 'bass', description: 'Efek audio Bass Boost' },
  { command: 'nightcore', description: 'Efek audio Nightcore' },
  { command: 'slow', description: 'Efek audio Slowed + Reverb' },
  { command: 'obj', description: 'Upload mesh .OBJ ke Roblox' },
  { command: 'img', description: 'Upload gambar/decal ke Roblox' },
  { command: 'mesh', description: 'Generate cutout 3D mesh dari gambar' },
  { command: 'sholat', description: 'Cek jadwal sholat & pengingat otomatis' },
  { command: 'pushkontak', description: 'Kirim PM ke anggota grup dengan delay' },
  { command: 'id', description: 'Cek User ID & Chat ID Telegram Anda' },
  { command: 'ping', description: 'Uji kecepatan respon bot 24/7' },
  { command: 'server', description: 'Status server & uptime 24/7' },
  { command: 'motionjsx', description: 'Render Motion JSX (motion/react) jadi video MP4' },
  { command: 'renderjsx', description: 'Render kode JSX/TSX/React jadi video MP4' },
  { command: 'jsxmp4', description: 'Paksa render kode JSX/Remotion ke MP4' },
  { command: 'nokos', description: 'Gacha nokos fresh Indonesia (+62) & negara lain' },
  { command: 'nokosid', description: 'Gacha cepat nokos fresh Indonesia (+62)' },
  { command: 'nokosapp', description: 'Menu nokos fresh WA, Google, FB, IG, TG, dll' },
  { command: 'nokoslist', description: 'Daftar banyak nomor fresh per negara' },
  { command: 'ceksms', description: 'Cek SMS & OTP masuk (<= 5 menit terakhir)' },
  { command: 'tempmail', description: 'Buat email sementara aktif (inbox live)' },
  { command: 'cekmail', description: 'Cek inbox & OTP email sementara' },
  { command: 'gmailtemp', description: 'Generator dot-trick & alias Gmail sementara' },
  { command: 'tourl', description: 'Upload foto/video/media menjadi link publik' },
  { command: 'qrlink', description: 'Upload media menjadi link sekaligus QR Code' },
  { command: 'blurbg', description: 'Bingkai foto estetik blur background (9:16/1:1)' },
  { command: 'vid2gif', description: 'Ubah video pendek jadi animasi GIF/MP4 looping' },
  { command: 'lacak', description: 'Metadata nomor telepon, operator, area & IP/URL' },
  { command: 'gitclone', description: 'Clone repository GitHub menjadi file ZIP' },
  { command: 'gitfile', description: 'Ambil 1 file raw dari repo GitHub' },
  { command: 'public', description: 'Hosting file HTML/ZIP/GitHub ke domain tes gratis' },
  { command: 'updatesite', description: 'Perbarui isi web .public tanpa ganti URL' },
  { command: 'mysite', description: 'Lihat daftar web .public aktif milikmu' },
  { command: 'delsite', description: 'Hapus web .public berdasarkan slug' },
  { command: 'dracin', description: 'Info, trending, sinopsis & link resmi Drama China' },
  { command: 'stiker', description: 'Buat stiker dari foto atau cari pack Sticker.ly' },
  { command: 'stikerly', description: 'Cari & download sticker pack dari Sticker.ly' },
  { command: 'gachaakun', description: 'Gacha kit lengkap (Nokos + Mail + Identitas)' },
];

export class TelegramBotManager {
  private activeToken = '';
  private running = false;
  private manualStop = false;
  private pollAbortController: AbortController | null = null;
  private pollLoopPromise: Promise<void> | null = null;
  private preventiveReconnectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private commandsSynced = false;
  private updateOffset = 0;
  private callbackMap = new Map<string, { payload: string; createdAt: number }>();
  private botPhotoBuffer: Buffer | null | undefined = undefined;
  private sharedPrayerHandler:
    | ((opts?: {
        prayerKey?: PrayerTimeKey;
        test?: boolean;
        targetJid?: string;
      }) => Promise<{
        sent: number;
        failed: number;
        prayer: string;
        time: string;
        city: string;
        skippedReason?: string;
      }>)
    | null = null;

  public registerSharedPrayerHandler(
    handler: (opts?: {
      prayerKey?: PrayerTimeKey;
      test?: boolean;
      targetJid?: string;
    }) => Promise<{
      sent: number;
      failed: number;
      prayer: string;
      time: string;
      city: string;
      skippedReason?: string;
    }>,
  ): void {
    this.sharedPrayerHandler = handler;
  }

  private getBotPhotoBuffer(): Buffer | null {
    if (this.botPhotoBuffer !== undefined) {
      return this.botPhotoBuffer;
    }
    try {
      const candidates = [
        path.resolve(process.cwd(), 'public/assets/aistudio/file_00000000788c8211a54727a57f355843_bd7f84b8.png'),
        path.resolve(process.cwd(), 'public', 'baxdev-bot.jpg'),
        path.resolve(process.cwd(), 'dist', 'public', 'baxdev-bot.jpg'),
      ];
      for (const p of candidates) {
        if (fs.existsSync(p)) {
          this.botPhotoBuffer = fs.readFileSync(p);
          return this.botPhotoBuffer;
        }
      }
    } catch {
      // ignore local asset read failure
    }
    this.botPhotoBuffer = null;
    return null;
  }

  private async apiCall<T>(
    method: string,
    payload?: Record<string, unknown> | FormData,
    options?: {
      tokenOverride?: string;
      timeoutMs?: number;
      signal?: AbortSignal;
    },
  ): Promise<T> {
    const token = (options?.tokenOverride || this.activeToken || store.getTelegramBotToken()).trim();
    if (!token) {
      throw new TelegramApiError('Token Bot Telegram belum dikonfigurasi.', 400);
    }

    const controller = new AbortController();
    const timeoutMs = options?.timeoutMs ?? 20_000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const onExternalAbort = () => controller.abort();
    if (options?.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const isFormData = typeof FormData !== 'undefined' && payload instanceof FormData;
      const resp = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: isFormData ? undefined : { 'content-type': 'application/json' },
        body: isFormData ? payload : JSON.stringify(payload || {}),
        signal: controller.signal,
      });

      const rawText = await resp.text();
      let parsed: {
        ok?: boolean;
        result?: T;
        description?: string;
        error_code?: number;
      } | null = null;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        // non-JSON response
      }

      if (!resp.ok || !parsed?.ok) {
        const errCode = parsed?.error_code || resp.status;
        const desc = redactToken(
          parsed?.description || `Telegram API HTTP ${resp.status}`,
          token,
        );
        throw new TelegramApiError(desc, errCode);
      }
      return parsed.result as T;
    } catch (err) {
      if (err instanceof TelegramApiError) throw err;
      const msg = redactToken(
        err instanceof Error ? err.message : 'Telegram network error',
        token,
      );
      throw new TelegramApiError(msg, 0);
    } finally {
      clearTimeout(timer);
      if (options?.signal) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  private async downloadFileBuffer(fileId: string): Promise<Buffer> {
    const token = (this.activeToken || store.getTelegramBotToken()).trim();
    if (!token) throw new Error('Token Bot Telegram tidak tersedia');

    const fileMeta = await this.apiCall<{ file_path?: string; file_size?: number }>(
      'getFile',
      { file_id: fileId },
      { timeoutMs: 15_000 },
    );
    if (!fileMeta?.file_path) {
      throw new Error('File path Telegram tidak ditemukan');
    }
    if (fileMeta.file_size && fileMeta.file_size > MAX_TELEGRAM_TEXT_LEN * 12_000) {
      throw new Error('Ukuran file Telegram melebihi batas (>45MB)');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    try {
      const resp = await fetch(
        `https://api.telegram.org/file/bot${token}/${fileMeta.file_path}`,
        { signal: controller.signal },
      );
      if (!resp.ok) {
        throw new Error(`Gagal mengunduh file Telegram (HTTP ${resp.status})`);
      }
      const arr = await resp.arrayBuffer();
      const buf = Buffer.from(arr);
      if (buf.length > MAX_DOWNLOAD_FILE_BYTES) {
        throw new Error('Ukuran file melebihi batas 45 MB');
      }
      return buf;
    } finally {
      clearTimeout(timer);
    }
  }

  private encodeCallbackData(rawCmd: string): string {
    const clean = String(rawCmd || '').trim() || '.menu';
    if (Buffer.byteLength(clean, 'utf8') <= 60) {
      return clean;
    }
    const token = `cb:${crypto.randomBytes(6).toString('hex')}`;
    this.callbackMap.set(token, { payload: clean, createdAt: Date.now() });
    if (this.callbackMap.size > 1000) {
      const entries = Array.from(this.callbackMap.entries()).sort(
        (a, b) => a[1].createdAt - b[1].createdAt,
      );
      for (const [oldKey] of entries.slice(0, this.callbackMap.size - 800)) {
        this.callbackMap.delete(oldKey);
      }
    }
    return token;
  }

  private decodeCallbackData(raw: string): string {
    if (!raw.startsWith('cb:')) return raw;
    const hit = this.callbackMap.get(raw);
    return hit ? hit.payload : raw;
  }

  private buildInlineKeyboard(
    opts: SendButtonsOptions,
  ): { inline_keyboard: TelegramInlineButton[][] } | undefined {
    const rows: TelegramInlineButton[][] = [];

    // Include speed selector grid cleanly if listButton holds playback speeds (1x..4x)
    const firstSectionRows = opts.listButton?.sections?.[0]?.rows || [];
    const looksLikeSpeedGrid =
      firstSectionRows.length > 0 &&
      firstSectionRows.some((r) => /^(1x|1\.25x|1\.5x|2x|3x|4x)$/i.test(r.id));
    if (looksLikeSpeedGrid) {
      const speedBtns: TelegramInlineButton[] = firstSectionRows.map((r) => ({
        text: r.id,
        callback_data: this.encodeCallbackData(r.id),
      }));
      for (let i = 0; i < speedBtns.length; i += 3) {
        rows.push(speedBtns.slice(i, i + 3));
      }
    }

    if (opts.buttons && opts.buttons.length > 0) {
      const btns = opts.buttons.map((b) => ({
        text: b.text.slice(0, 48),
        callback_data: this.encodeCallbackData(b.id),
      }));
      if (btns.length <= 3) {
        rows.push(btns);
      } else {
        for (let i = 0; i < btns.length; i += 2) {
          rows.push(btns.slice(i, i + 2));
        }
      }
    }

    if (opts.urlButtons && opts.urlButtons.length > 0) {
      const urlRow: TelegramInlineButton[] = [];
      for (const ub of opts.urlButtons) {
        try {
          const parsed = new URL(ub.url);
          if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            urlRow.push({
              text: ub.text.slice(0, 48),
              url: parsed.toString(),
            });
          }
        } catch {
          // skip invalid URL
        }
      }
      if (urlRow.length > 0) {
        rows.push(urlRow);
      }
    }

    return rows.length > 0 ? { inline_keyboard: rows } : undefined;
  }

  private buildReplyParams(opts?: BotSendOptions): Record<string, unknown> {
    if (!opts || opts.skipQuote) return {};
    const q = opts.quotedOverride as TelegramMessage | undefined;
    if (q?.message_id) {
      return { reply_to_message_id: q.message_id };
    }
    return {};
  }

  private toMessageKey(chatId: string, msg?: { message_id?: number } | null): WaMessageKeyLike | null {
    if (!msg?.message_id) return null;
    return {
      remoteJid: chatId,
      fromMe: true,
      id: String(msg.message_id),
    };
  }

  public async sendPlainText(
    chatId: string,
    text: string,
    opts?: BotSendOptions,
    replyMarkup?: { inline_keyboard: TelegramInlineButton[][] },
  ): Promise<WaMessageKeyLike | null> {
    const chunks = splitTextChunks(text);
    let firstKey: WaMessageKeyLike | null = null;
    for (let i = 0; i < chunks.length; i += 1) {
      const isFirst = i === 0;
      const isLast = i === chunks.length - 1;
      const sent = await this.apiCall<{ message_id: number }>('sendMessage', {
        chat_id: chatId,
        text: chunks[i],
        disable_web_page_preview: true,
        ...(isFirst ? this.buildReplyParams(opts) : {}),
        ...(isLast && replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
      if (isFirst) firstKey = this.toMessageKey(chatId, sent);
    }
    return firstKey;
  }

  public async sendImageBuffer(
    chatId: string,
    imageBuffer: Buffer,
    caption?: string,
    opts?: BotSendOptions,
    replyMarkup?: { inline_keyboard: TelegramInlineButton[][] },
  ): Promise<WaMessageKeyLike | null> {
    const cleanCaption = caption ? String(caption).trim() : '';
    const canFitCaption = cleanCaption.length <= MAX_TELEGRAM_CAPTION_LEN;

    const form = new FormData();
    form.append('chat_id', chatId);
    form.append('photo', new Blob([new Uint8Array(imageBuffer)], { type: 'image/jpeg' }), 'image.jpg');
    if (canFitCaption && cleanCaption) {
      form.append('caption', cleanCaption);
    }
    const replyParams = this.buildReplyParams(opts);
    if (replyParams.reply_to_message_id) {
      form.append('reply_to_message_id', String(replyParams.reply_to_message_id));
    }
    if (canFitCaption && replyMarkup) {
      form.append('reply_markup', JSON.stringify(replyMarkup));
    }

    const sentPhoto = await this.apiCall<{ message_id: number }>('sendPhoto', form, {
      timeoutMs: 45_000,
    });
    const photoKey = this.toMessageKey(chatId, sentPhoto);

    if (!canFitCaption && cleanCaption) {
      await this.sendPlainText(chatId, cleanCaption, { skipQuote: true }, replyMarkup);
    }
    return photoKey;
  }

  public async sendButtonsMessage(
    chatId: string,
    options: SendButtonsOptions,
    opts?: BotSendOptions,
  ): Promise<WaMessageKeyLike | null> {
    const replyMarkup = this.buildInlineKeyboard(options);
    let fullText = options.body || options.title || '';
    if (options.title && options.body && !options.body.includes(options.title.slice(0, 12))) {
      fullText = `${options.title}\n${options.subtitle ? `${options.subtitle}\n` : ''}\n${options.body}`;
    }

    if (options.imageBuffer && options.imageBuffer.length > 0) {
      try {
        if (fullText.length <= MAX_TELEGRAM_CAPTION_LEN) {
          return await this.sendImageBuffer(
            chatId,
            options.imageBuffer,
            fullText,
            opts,
            replyMarkup,
          );
        }
        const photoKey = await this.sendImageBuffer(
          chatId,
          options.imageBuffer,
          options.title || 'BAXDEV BOT',
          opts,
        );
        const textKey = await this.sendPlainText(
          chatId,
          fullText,
          { skipQuote: true },
          replyMarkup,
        );
        return textKey || photoKey;
      } catch {
        // Fallback to plain text if image payload fails
      }
    }

    return await this.sendPlainText(chatId, fullText, opts, replyMarkup);
  }

  public async sendVideoBuffer(
    chatId: string,
    videoBuffer: Buffer,
    caption?: string,
    opts?: BotSendOptions,
  ): Promise<WaMessageKeyLike | null> {
    const cleanCaption = caption ? String(caption).trim() : '';
    const canFitCaption = cleanCaption.length <= MAX_TELEGRAM_CAPTION_LEN;
    const form = new FormData();
    form.append('chat_id', chatId);
    form.append('video', new Blob([new Uint8Array(videoBuffer)], { type: 'video/mp4' }), 'video.mp4');
    form.append('supports_streaming', 'true');
    if (canFitCaption && cleanCaption) form.append('caption', cleanCaption);
    const replyParams = this.buildReplyParams(opts);
    if (replyParams.reply_to_message_id) {
      form.append('reply_to_message_id', String(replyParams.reply_to_message_id));
    }

    const sent = await this.apiCall<{ message_id: number }>('sendVideo', form, { timeoutMs: 60_000 });
    if (!canFitCaption && cleanCaption) {
      await this.sendPlainText(chatId, cleanCaption, { skipQuote: true });
    }
    return this.toMessageKey(chatId, sent);
  }

  public async sendAudioBuffer(
    chatId: string,
    audioBuffer: Buffer,
    mimetype = 'audio/mpeg',
    fileName = 'audio.mp3',
    ptt = false,
    opts?: BotSendOptions,
  ): Promise<WaMessageKeyLike | null> {
    const form = new FormData();
    form.append('chat_id', chatId);
    const replyParams = this.buildReplyParams(opts);
    if (replyParams.reply_to_message_id) {
      form.append('reply_to_message_id', String(replyParams.reply_to_message_id));
    }

    if (ptt) {
      form.append(
        'voice',
        new Blob([new Uint8Array(audioBuffer)], { type: mimetype || 'audio/ogg' }),
        fileName.endsWith('.ogg') ? fileName : 'voice.ogg',
      );
      const sent = await this.apiCall<{ message_id: number }>('sendVoice', form, { timeoutMs: 45_000 });
      return this.toMessageKey(chatId, sent);
    }

    form.append(
      'audio',
      new Blob([new Uint8Array(audioBuffer)], { type: mimetype || 'audio/mpeg' }),
      fileName || 'audio.mp3',
    );
    const sent = await this.apiCall<{ message_id: number }>('sendAudio', form, { timeoutMs: 60_000 });
    return this.toMessageKey(chatId, sent);
  }

  public async sendDocumentBuffer(
    chatId: string,
    buffer: Buffer,
    fileName: string,
    mimetype: string,
    caption?: string,
    opts?: BotSendOptions,
  ): Promise<WaMessageKeyLike | null> {
    const cleanCaption = caption ? String(caption).trim() : '';
    const canFitCaption = cleanCaption.length <= MAX_TELEGRAM_CAPTION_LEN;
    const form = new FormData();
    form.append('chat_id', chatId);
    form.append(
      'document',
      new Blob([new Uint8Array(buffer)], { type: mimetype || 'application/octet-stream' }),
      fileName || 'file.bin',
    );
    if (canFitCaption && cleanCaption) form.append('caption', cleanCaption);
    const replyParams = this.buildReplyParams(opts);
    if (replyParams.reply_to_message_id) {
      form.append('reply_to_message_id', String(replyParams.reply_to_message_id));
    }

    const sent = await this.apiCall<{ message_id: number }>('sendDocument', form, {
      timeoutMs: 60_000,
    });
    if (!canFitCaption && cleanCaption) {
      await this.sendPlainText(chatId, cleanCaption, { skipQuote: true });
    }
    return this.toMessageKey(chatId, sent);
  }

  public async sendStickerBuffer(
    chatId: string,
    stickerBuffer: Buffer,
    _isAnimated = false,
    opts?: BotSendOptions,
  ): Promise<WaMessageKeyLike | null> {
    const form = new FormData();
    form.append('chat_id', chatId);
    form.append('sticker', new Blob([new Uint8Array(stickerBuffer)], { type: 'image/webp' }), 'sticker.webp');
    const replyParams = this.buildReplyParams(opts);
    if (replyParams.reply_to_message_id) {
      form.append('reply_to_message_id', String(replyParams.reply_to_message_id));
    }
    const sent = await this.apiCall<{ message_id: number }>('sendSticker', form, {
      timeoutMs: 30_000,
    });
    return this.toMessageKey(chatId, sent);
  }

  public async sendStickerPackSet(
    chatId: string,
    ownerUserId: string,
    botUsername: string,
    payload: {
      name: string;
      publisher: string;
      description?: string;
      packId?: string;
      stickers: Array<{ data: Buffer; emojis?: string[] }>;
    },
    opts?: BotSendOptions,
  ): Promise<WaMessageKeyLike | null> {
    const numericOwner = Number.parseInt(ownerUserId, 10);
    const cleanBotUser = botUsername.replace(/^@/, '').trim();
    if (!Number.isFinite(numericOwner) || !cleanBotUser) {
      throw new Error('Username bot atau user Telegram tidak valid untuk membuat sticker pack.');
    }

    const suffix = (payload.packId || crypto.randomBytes(4).toString('hex'))
      .replace(/[^A-Za-z0-9_]/g, '_')
      .replace(/_+/g, '_')
      .slice(0, 20);
    const shortRand = crypto.randomBytes(2).toString('hex');
    const shortName = `bx_${suffix}_${shortRand}_by_${cleanBotUser}`.toLowerCase();
    const title = `${payload.name}`.slice(0, 60);

    // Telegram static sticker sets require 512px PNG/WEBP <= 512 KB
    const prepareTgStickerPng = async (raw: Buffer): Promise<Buffer> => {
      return sharp(raw, { animated: false, page: 0 })
        .resize(512, 512, {
          fit: 'contain',
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        })
        .webp({ quality: 80 })
        .toBuffer();
    };

    const items = payload.stickers.slice(0, 25);
    const preparedStickers: Array<{ buf: Buffer; emoji: string }> = [];
    for (const s of items) {
      try {
        const buf = await prepareTgStickerPng(s.data);
        if (buf.length > 0 && buf.length <= 512 * 1024) {
          preparedStickers.push({ buf, emoji: s.emojis?.[0] || '😄' });
        }
      } catch {
        // skip broken frame
      }
    }
    if (preparedStickers.length === 0) {
      throw new Error('Tidak ada stiker valid untuk dibuat sticker pack Telegram.');
    }

    const first = preparedStickers[0];
    const createForm = new FormData();
    createForm.append('user_id', String(numericOwner));
    createForm.append('name', shortName);
    createForm.append('title', title);
    createForm.append('sticker_format', 'static');
    createForm.append('sticker_0', new Blob([new Uint8Array(first.buf)], { type: 'image/webp' }), 's0.webp');
    createForm.append(
      'stickers',
      JSON.stringify([
        {
          sticker: 'attach://sticker_0',
          format: 'static',
          emoji_list: [first.emoji],
        },
      ]),
    );
    await this.apiCall('createNewStickerSet', createForm, { timeoutMs: 30_000 });

    for (let i = 1; i < preparedStickers.length; i += 1) {
      const item = preparedStickers[i];
      const addForm = new FormData();
      addForm.append('user_id', String(numericOwner));
      addForm.append('name', shortName);
      addForm.append('sticker_file', new Blob([new Uint8Array(item.buf)], { type: 'image/webp' }), `s${i}.webp`);
      addForm.append(
        'sticker',
        JSON.stringify({
          sticker: 'attach://sticker_file',
          format: 'static',
          emoji_list: [item.emoji],
        }),
      );
      await this.apiCall('addStickerToSet', addForm, { timeoutMs: 25_000 }).catch(() => null);
    }

    const packLink = `https://t.me/addstickers/${shortName}`;
    await this.sendPlainText(
      chatId,
      [
        `Sticker Pack siap dipasang (${preparedStickers.length} stiker):`,
        `${payload.name} — ${payload.publisher}`,
        packLink,
      ].join('\n'),
      opts,
    );
    return this.sendStickerBuffer(chatId, first.buf, false, { skipQuote: true });
  }

  private async getGroupMetadataForChat(chatId: string): Promise<GroupMetadataInfo | null> {
    try {
      const chatInfo = await this.apiCall<TelegramChatObj>('getChat', { chat_id: chatId });
      const groupType = chatInfo.type === 'supergroup' ? 'supergroup' : 'group';
      store.recordTelegramGroup({
        chatId,
        title: chatInfo.title || chatId,
        type: groupType,
      });

      const admins = await this.apiCall<
        Array<{ user: TelegramUserObj; status: 'creator' | 'administrator' }>
      >('getChatAdministrators', { chat_id: chatId });

      store.syncTelegramGroupAdmins(
        chatId,
        (Array.isArray(admins) ? admins : [])
          .filter((a) => a?.user?.id)
          .map((a) => ({
            userId: String(a.user.id),
            username: a.user.username,
            firstName: a.user.first_name,
            lastName: a.user.last_name,
            admin: a.status === 'creator' ? 'superadmin' : 'admin',
          })),
      );

      const cached = store.getTelegramGroup(chatId);
      const participants: GroupParticipantInfo[] = Object.values(cached?.members || {}).map((m) => ({
        id: m.userId,
        username: m.username,
        displayName: formatTelegramDisplayName(m),
        admin: m.admin ?? null,
      }));

      const announce =
        chatInfo.permissions && chatInfo.permissions.can_send_messages === false ? true : false;
      const creator = admins.find((a) => a.status === 'creator');
      return {
        subject: chatInfo.title || cached?.title || chatId,
        owner: creator ? String(creator.user.id) : undefined,
        desc: chatInfo.description || '',
        announce,
        participants,
      };
    } catch {
      const cached = store.getTelegramGroup(chatId);
      if (!cached) return null;
      return {
        subject: cached.title,
        desc: '',
        announce: false,
        participants: Object.values(cached.members || {}).map((m) => ({
          id: m.userId,
          username: m.username,
          displayName: formatTelegramDisplayName(m),
          admin: m.admin ?? null,
        })),
      };
    }
  }

  private extractMediaFromMessage(
    msg: TelegramMessage | undefined,
    kind: 'image' | 'video' | 'audio' | 'sticker',
  ): { fileId: string; mimeType?: string; fileName?: string; isAnimated?: boolean; ptt?: boolean } | null {
    if (!msg) return null;
    if (kind === 'image') {
      if (msg.photo && msg.photo.length > 0) {
        const largest = msg.photo[msg.photo.length - 1];
        return { fileId: largest.file_id, mimeType: 'image/jpeg', fileName: 'photo.jpg' };
      }
      if (msg.document?.mime_type?.startsWith('image/')) {
        return {
          fileId: msg.document.file_id,
          mimeType: msg.document.mime_type,
          fileName: msg.document.file_name,
        };
      }
      return null;
    }

    if (kind === 'video') {
      if (msg.video) {
        return {
          fileId: msg.video.file_id,
          mimeType: msg.video.mime_type || 'video/mp4',
          fileName: msg.video.file_name || 'video.mp4',
        };
      }
      if (msg.animation) {
        return {
          fileId: msg.animation.file_id,
          mimeType: msg.animation.mime_type || 'video/mp4',
          fileName: msg.animation.file_name || 'animation.mp4',
        };
      }
      if (msg.video_note) {
        return { fileId: msg.video_note.file_id, mimeType: 'video/mp4', fileName: 'videonote.mp4' };
      }
      if (msg.document?.mime_type?.startsWith('video/')) {
        return {
          fileId: msg.document.file_id,
          mimeType: msg.document.mime_type,
          fileName: msg.document.file_name,
        };
      }
      return null;
    }

    if (kind === 'audio') {
      if (msg.audio) {
        return {
          fileId: msg.audio.file_id,
          mimeType: msg.audio.mime_type || 'audio/mpeg',
          fileName: msg.audio.file_name || 'audio.mp3',
          ptt: false,
        };
      }
      if (msg.voice) {
        return {
          fileId: msg.voice.file_id,
          mimeType: msg.voice.mime_type || 'audio/ogg',
          fileName: 'voice.ogg',
          ptt: true,
        };
      }
      if (msg.document?.mime_type?.startsWith('audio/')) {
        return {
          fileId: msg.document.file_id,
          mimeType: msg.document.mime_type,
          fileName: msg.document.file_name,
        };
      }
      return null;
    }

    if (kind === 'sticker' && msg.sticker) {
      if (msg.sticker.is_animated) {
        // .tgs Lottie JSON cannot be parsed by sharp/ffmpeg directly
        return null;
      }
      return {
        fileId: msg.sticker.file_id,
        mimeType: msg.sticker.is_video ? 'video/webm' : 'image/webp',
        fileName: msg.sticker.is_video ? 'sticker.webm' : 'sticker.webp',
        isAnimated: Boolean(msg.sticker.is_video),
      };
    }

    return null;
  }

  private async dispatchIncomingMessage(
    msg: TelegramMessage,
    overrideText?: string,
    overrideFrom?: TelegramUserObj,
  ): Promise<void> {
    const actor = overrideFrom || msg.from;
    if (!actor || actor.is_bot) return;

    const chat = msg.chat;
    if (!chat || chat.type === 'channel') return;

    const chatId = String(chat.id);
    const userId = String(actor.id);
    const isGroup = chat.type === 'group' || chat.type === 'supergroup';
    const session = store.getTelegramSessionInfo();
    const botId = session.botId || '';
    const botUsername = session.botUsername || '';
    const senderName = formatTelegramDisplayName(actor);

    // Record user & group metadata in encrypted vault for broadcast / pushkontak / prayer
    store.recordTelegramUser({
      userId,
      username: actor.username,
      firstName: actor.first_name,
      lastName: actor.last_name,
    });

    if (isGroup) {
      store.recordTelegramGroup({
        chatId,
        title: chat.title || chatId,
        type: chat.type === 'supergroup' ? 'supergroup' : 'group',
      });
      store.recordTelegramGroupMember(chatId, {
        userId,
        username: actor.username,
        firstName: actor.first_name,
        lastName: actor.last_name,
      });
      if (msg.reply_to_message?.from && !msg.reply_to_message.from.is_bot) {
        const rf = msg.reply_to_message.from;
        store.recordTelegramGroupMember(chatId, {
          userId: String(rf.id),
          username: rf.username,
          firstName: rf.first_name,
          lastName: rf.last_name,
        });
      }
      if (Array.isArray(msg.new_chat_members)) {
        for (const nm of msg.new_chat_members) {
          if (nm.is_bot) continue;
          store.recordTelegramGroupMember(chatId, {
            userId: String(nm.id),
            username: nm.username,
            firstName: nm.first_name,
            lastName: nm.last_name,
          });
        }
      }
    }

    const rawText = (overrideText ?? msg.text ?? msg.caption ?? '').trim();
    if (!rawText) return;

    const mentionedJids: string[] = [];
    const entities = msg.entities || msg.caption_entities || [];
    for (const ent of entities) {
      if (ent.type === 'text_mention' && ent.user?.id) {
        mentionedJids.push(String(ent.user.id));
      } else if (ent.type === 'mention') {
        const mentionSlice = rawText.slice(ent.offset, ent.offset + ent.length).trim();
        if (mentionSlice.startsWith('@')) {
          mentionedJids.push(mentionSlice);
          if (isGroup) {
            const grp = store.getTelegramGroup(chatId);
            if (grp) {
              const uname = mentionSlice.slice(1).toLowerCase();
              const matched = Object.values(grp.members).find(
                (m) => m.username?.toLowerCase() === uname,
              );
              if (matched) mentionedJids.push(matched.userId);
            }
          }
        }
      }
    }

    const quotedParticipant = msg.reply_to_message?.from?.id
      ? String(msg.reply_to_message.from.id)
      : undefined;
    const quotedText =
      msg.reply_to_message?.text || msg.reply_to_message?.caption || undefined;
    const quotedSenderName = msg.reply_to_message?.from
      ? formatTelegramDisplayName(msg.reply_to_message.from)
      : undefined;

    if (hasActiveAfkUsers()) {
      void checkAndHandleAfkPassive({
        waJid: chatId,
        waPhone: userId,
        senderName,
        isGroup,
        text: rawText,
        mentionedJids,
        quotedParticipant,
        sendPlainText: async (jid, textBody, opts) =>
          this.sendPlainText(jid, textBody, opts),
      }).catch(() => {});
    }

    if (
      !isBotCommandOrBatchReply(userId, rawText, botUsername || undefined) &&
      !canConsumePlainGameReply(chatId, userId, rawText) &&
      !canConsumePlainLiveWebReply(chatId, userId, rawText)
    ) {
      return;
    }

    const defaultQuotedOpts: BotSendOptions = overrideText
      ? { skipQuote: true }
      : { quotedOverride: msg };
    const resolveOpts = (opts?: BotSendOptions): BotSendOptions => {
      if (opts?.skipQuote || opts?.quotedOverride) return opts;
      return defaultQuotedOpts;
    };

    const getMediaHelper = async (kind: 'image' | 'video' | 'audio' | 'sticker'): Promise<Buffer | null> => {
      const meta =
        this.extractMediaFromMessage(msg, kind) ||
        this.extractMediaFromMessage(msg.reply_to_message, kind);
      if (!meta) return null;
      return await this.downloadFileBuffer(meta.fileId);
    };

    try {
      await handleIncomingWhatsappCommand({
        platform: 'telegram',
        botUsername: botUsername || undefined,
        waJid: chatId,
        waPhone: userId,
        senderName,
        senderJid: userId,
        botJid: botId,
        isGroup,
        mentionedJids,
        quotedParticipant,
        quotedText,
        quotedSenderName,
        messageTimestampMs: (msg.date || Math.floor(Date.now() / 1000)) * 1000,
        text: rawText,
        rawMessage: msg,
        deleteMessage: async (key) => {
          const targetChat = key?.remoteJid || chatId;
          const targetMsgId = Number.parseInt(key?.id || String(msg.message_id), 10);
          if (!Number.isFinite(targetMsgId)) return false;
          try {
            await this.apiCall('deleteMessage', {
              chat_id: targetChat,
              message_id: targetMsgId,
            });
            return true;
          } catch {
            return false;
          }
        },
        editMessage: async (key, nextText) => {
          const targetChat = key?.remoteJid || chatId;
          const targetMsgId = Number.parseInt(key?.id || '', 10);
          if (!Number.isFinite(targetMsgId)) return false;
          try {
            await this.apiCall('editMessageText', {
              chat_id: targetChat,
              message_id: targetMsgId,
              text: nextText.slice(0, 4000),
              disable_web_page_preview: true,
            });
            return true;
          } catch (err) {
            const msgText = err instanceof Error ? err.message : '';
            if (/message is not modified/i.test(msgText)) return true;
            return false;
          }
        },
        sendText: async (jid, bodyText, customImageBuffer, opts) => {
          const activeOpts = resolveOpts(opts);
          if (customImageBuffer && customImageBuffer.length > 0) {
            return await this.sendImageBuffer(jid, customImageBuffer, bodyText, activeOpts);
          }
          return await this.sendPlainText(jid, bodyText, activeOpts);
        },
        sendPlainText: async (jid, bodyText, opts) =>
          this.sendPlainText(jid, bodyText, resolveOpts(opts)),
        sendButtons: async (jid, options, opts) =>
          this.sendButtonsMessage(jid, options, resolveOpts(opts)),
        sendSticker: async (jid, stickerBuffer, isAnimated, opts) =>
          this.sendStickerBuffer(jid, stickerBuffer, isAnimated, resolveOpts(opts)),
        sendStickerPack: async (jid, payload, opts) =>
          this.sendStickerPackSet(jid, userId, botUsername || '', payload, resolveOpts(opts)),
        sendAudioSticker: async (jid, payload, opts) => {
          const activeOpts = resolveOpts(opts);
          const stickerKey = await this.sendStickerBuffer(
            jid,
            payload.stickerBuffer,
            Boolean(payload.isAnimated),
            activeOpts,
          );
          await this.sendAudioBuffer(
            jid,
            payload.oggBuffer,
            'audio/ogg',
            'audio-sticker.ogg',
            true,
            { skipQuote: true },
          );
          return stickerKey;
        },
        sendImage: async (jid, imageBuffer, caption, opts) =>
          this.sendImageBuffer(jid, imageBuffer, caption, resolveOpts(opts)),
        sendVideo: async (jid, videoBuffer, caption, opts) =>
          this.sendVideoBuffer(jid, videoBuffer, caption, resolveOpts(opts)),
        sendAudio: async (jid, audioBuffer, mimetype, fileName, ptt, opts) =>
          this.sendAudioBuffer(
            jid,
            audioBuffer,
            mimetype,
            fileName,
            ptt,
            resolveOpts(opts),
          ),
        sendDocument: async (jid, buffer, fileName, mimetype, caption, opts) =>
          this.sendDocumentBuffer(
            jid,
            buffer,
            fileName,
            mimetype,
            caption,
            resolveOpts(opts),
          ),
        getImageBuffer: () => getMediaHelper('image'),
        getVideoBuffer: () => getMediaHelper('video'),
        getAudioBuffer: () => getMediaHelper('audio'),
        getStickerBuffer: () => getMediaHelper('sticker'),
        getShareMedia: async () => {
          const targetMsg =
            msg.photo ||
            msg.video ||
            msg.animation ||
            msg.video_note ||
            msg.audio ||
            msg.voice ||
            msg.sticker ||
            msg.document
              ? msg
              : msg.reply_to_message;
          if (!targetMsg) return null;

          if (targetMsg.document) {
            const docMime = (targetMsg.document.mime_type || '').toLowerCase();
            const docName = (targetMsg.document.file_name || '').toLowerCase();
            const isTextOrCodeDoc =
              docMime.startsWith('text/') ||
              docMime === 'image/svg+xml' ||
              docMime.includes('javascript') ||
              docMime.includes('json') ||
              docMime.includes('xml') ||
              /\.(js|mjs|cjs|ts|tsx|jsx|html|htm|css|svg|json|txt|md|xml|csv|py|sh|yml|yaml|sql)$/i.test(
                docName,
              );
            if (isTextOrCodeDoc || (!docMime.startsWith('image/') && !docMime.startsWith('video/') && !docMime.startsWith('audio/'))) {
              return {
                kind: 'document',
                buffer: await this.downloadFileBuffer(targetMsg.document.file_id),
                mimetype: targetMsg.document.mime_type || 'application/octet-stream',
                caption: targetMsg.caption,
                fileName: targetMsg.document.file_name || 'document.bin',
              };
            }
          }

          const img = this.extractMediaFromMessage(targetMsg, 'image');
          if (img) {
            return {
              kind: 'image',
              buffer: await this.downloadFileBuffer(img.fileId),
              mimetype: img.mimeType || 'image/jpeg',
              caption: targetMsg.caption,
              fileName: img.fileName,
            };
          }
          const vid = this.extractMediaFromMessage(targetMsg, 'video');
          if (vid) {
            return {
              kind: 'video',
              buffer: await this.downloadFileBuffer(vid.fileId),
              mimetype: vid.mimeType || 'video/mp4',
              caption: targetMsg.caption,
              fileName: vid.fileName,
            };
          }
          const aud = this.extractMediaFromMessage(targetMsg, 'audio');
          if (aud) {
            return {
              kind: 'audio',
              buffer: await this.downloadFileBuffer(aud.fileId),
              mimetype: aud.mimeType || 'audio/mpeg',
              caption: targetMsg.caption,
              fileName: aud.fileName,
              ptt: aud.ptt,
            };
          }
          const stk = this.extractMediaFromMessage(targetMsg, 'sticker');
          if (stk) {
            return {
              kind: 'sticker',
              buffer: await this.downloadFileBuffer(stk.fileId),
              mimetype: stk.mimeType || 'image/webp',
              isAnimated: stk.isAnimated,
            };
          }
          if (targetMsg.document) {
            return {
              kind: 'document',
              buffer: await this.downloadFileBuffer(targetMsg.document.file_id),
              mimetype: targetMsg.document.mime_type || 'application/octet-stream',
              caption: targetMsg.caption,
              fileName: targetMsg.document.file_name || 'document.bin',
            };
          }
          return null;
        },
        getViewOnceMedia: async () => null,
        sendPoll: async (jid, question, options, selectableCount = 1) => {
          const res = (await this.apiCall('sendPoll', {
            chat_id: jid,
            question,
            options,
            allows_multiple_answers: selectableCount > 1,
          })) as { message_id?: number } | undefined;
          return res?.message_id
            ? { remoteJid: jid, fromMe: true, id: String(res.message_id) }
            : null;
        },
        listJoinedGroups: async () =>
          store.listTelegramGroups().map((g) => ({
            id: g.chatId,
            subject: g.title,
          })),
        getGroupMetadata: isGroup ? () => this.getGroupMetadataForChat(chatId) : undefined,
        kickGroupParticipants: isGroup
          ? async (jids) => {
              for (const uid of jids) {
                const numericId = Number(uid);
                if (!Number.isFinite(numericId)) continue;
                await this.apiCall('banChatMember', {
                  chat_id: chatId,
                  user_id: numericId,
                });
                await this.apiCall('unbanChatMember', {
                  chat_id: chatId,
                  user_id: numericId,
                  only_if_banned: true,
                }).catch(() => {});
              }
            }
          : undefined,
        groupParticipantsAction: isGroup
          ? async (action, jids) => {
              for (const uid of jids) {
                const numericId = Number(uid);
                if (!Number.isFinite(numericId)) continue;
                if (action === 'remove') {
                  await this.apiCall('banChatMember', { chat_id: chatId, user_id: numericId });
                  await this.apiCall('unbanChatMember', {
                    chat_id: chatId,
                    user_id: numericId,
                    only_if_banned: true,
                  }).catch(() => {});
                } else if (action === 'promote') {
                  await this.apiCall('promoteChatMember', {
                    chat_id: chatId,
                    user_id: numericId,
                    can_manage_chat: true,
                    can_delete_messages: true,
                    can_invite_users: true,
                    can_restrict_members: true,
                    can_pin_messages: true,
                    can_manage_topics: true,
                  });
                } else if (action === 'demote') {
                  await this.apiCall('promoteChatMember', {
                    chat_id: chatId,
                    user_id: numericId,
                    can_manage_chat: false,
                    can_delete_messages: false,
                    can_invite_users: false,
                    can_restrict_members: false,
                    can_pin_messages: false,
                    can_manage_topics: false,
                    can_promote_members: false,
                  });
                }
              }
            }
          : undefined,
        groupSettingUpdate: isGroup
          ? async (setting) => {
              const allowSend = setting === 'not_announcement';
              await this.apiCall('setChatPermissions', {
                chat_id: chatId,
                permissions: {
                  can_send_messages: allowSend,
                  can_send_audios: allowSend,
                  can_send_documents: allowSend,
                  can_send_photos: allowSend,
                  can_send_videos: allowSend,
                  can_send_video_notes: allowSend,
                  can_send_voice_notes: allowSend,
                  can_send_polls: allowSend,
                  can_send_other_messages: allowSend,
                  can_add_web_page_previews: allowSend,
                },
              });
            }
          : undefined,
        getGroupInviteCode: isGroup
          ? async () => {
              const link = await this.apiCall<string>('exportChatInviteLink', {
                chat_id: chatId,
              });
              return link;
            }
          : undefined,
        revokeGroupInviteCode: isGroup
          ? async () => {
              const res = await this.apiCall<{ invite_link?: string }>('revokeChatInviteLink', {
                chat_id: chatId,
              });
              if (res?.invite_link) return res.invite_link;
              return await this.apiCall<string>('exportChatInviteLink', { chat_id: chatId });
            }
          : undefined,
        sendHidetag: async (jid, bodyText, mentions, opts) => {
          const cachedGroup = store.getTelegramGroup(jid);
          const cleanIds = mentions.filter((id) => /^\d+$/.test(id)).slice(0, 60);
          if (cleanIds.length === 0) {
            return await this.sendPlainText(jid, bodyText, resolveOpts(opts));
          }
          const hiddenLinks = cleanIds
            .map((uid) => {
              const member = cachedGroup?.members?.[uid];
              const name = member?.username
                ? `@${member.username}`
                : formatTelegramDisplayName(member);
              return `<a href="tg://user?id=${uid}">\u200B${escapeHtml(name)}</a>`;
            })
            .join(' ');
          const htmlBody = `${escapeHtml(bodyText)}\n${hiddenLinks}`;
          if (htmlBody.length <= 4000) {
            const sent = await this.apiCall<{ message_id: number }>('sendMessage', {
              chat_id: jid,
              text: htmlBody,
              parse_mode: 'HTML',
              disable_web_page_preview: true,
              ...this.buildReplyParams(resolveOpts(opts)),
            });
            return this.toMessageKey(jid, sent);
          }
          return await this.sendPlainText(jid, bodyText, resolveOpts(opts));
        },
        triggerPrayerAnnouncement: this.sharedPrayerHandler
          ? this.sharedPrayerHandler
          : (opts) => this.sendPrayerAnnouncementNow(opts),
        triggerReconnect: (reason) => this.reconnectNow(reason || 'owner_cmd'),
      });
    } catch (err) {
      store.addLog(
        'ERROR',
        'TELEGRAM_CMD',
        `Command failed for ${userId}: ${err instanceof Error ? err.message : 'unknown error'}`,
      );
    }
  }

  private async handleUpdate(update: TelegramUpdate): Promise<void> {
    if (update.my_chat_member) {
      const mc = update.my_chat_member;
      const chat = mc.chat;
      const newStatus = mc.new_chat_member?.status || '';
      if (chat && (chat.type === 'group' || chat.type === 'supergroup')) {
        const chatId = String(chat.id);
        if (newStatus === 'left' || newStatus === 'kicked') {
          store.removeTelegramGroup(chatId);
        } else if (newStatus === 'member' || newStatus === 'administrator') {
          store.recordTelegramGroup({
            chatId,
            title: chat.title || chatId,
            type: chat.type === 'supergroup' ? 'supergroup' : 'group',
          });
        }
      }
    }

    if (update.callback_query) {
      const cq = update.callback_query;
      void this.apiCall('answerCallbackQuery', { callback_query_id: cq.id }).catch(() => {});
      if (cq.message && cq.data) {
        const decoded = this.decodeCallbackData(cq.data);
        void this.dispatchIncomingMessage(cq.message, decoded, cq.from);
      }
      return;
    }

    const msg = update.message || update.edited_message;
    if (msg) {
      void this.dispatchIncomingMessage(msg);
    }
  }

  public async sendPrayerAnnouncementNow(opts?: {
    prayerKey?: PrayerTimeKey;
    test?: boolean;
    targetJid?: string;
  }): Promise<{
    sent: number;
    failed: number;
    prayer: string;
    time: string;
    city: string;
    skippedReason?: string;
  }> {
    const info = store.getTelegramSessionInfo();
    if (info.status !== 'CONNECTED' || !this.activeToken) {
      return {
        sent: 0,
        failed: 0,
        prayer: (opts?.prayerKey || 'subuh').toUpperCase(),
        time: '-',
        city: store.getSettings().prayerCityName || 'KOTA JAKARTA',
        skippedReason: 'Telegram bot tidak terhubung',
      };
    }

    const settings = store.getSettings();
    const tz = normalizePrayerTimezone(settings.prayerTimezone);
    const tzLabel = getTimezoneShortLabel(tz);
    const schedule = await fetchPrayerScheduleForDate({
      cityId: settings.prayerCityId,
      cityName: settings.prayerCityName,
      timezone: tz,
    });

    const chosenKey: PrayerTimeKey = opts?.prayerKey || 'subuh';
    const messageText = formatPrayerAnnouncementMessage(
      schedule,
      chosenKey,
      tzLabel,
      Boolean(opts?.test),
    );
    const photoBuf = this.getBotPhotoBuffer();

    const targets: string[] = [];
    if (opts?.targetJid && /^-?\d+$/.test(opts.targetJid)) {
      targets.push(opts.targetJid);
    } else if (!opts?.targetJid) {
      const muted = new Set(Array.isArray(settings.prayerMutedJids) ? settings.prayerMutedJids : []);
      for (const grp of store.listTelegramGroups()) {
        if (!muted.has(grp.chatId) && !targets.includes(grp.chatId)) {
          targets.push(grp.chatId);
        }
      }
      if (settings.prayerTarget === 'all') {
        for (const u of store.listTelegramUsers()) {
          if (!muted.has(u.userId) && !targets.includes(u.userId)) {
            targets.push(u.userId);
          }
        }
      }
    }

    if (targets.length === 0) {
      return {
        sent: 0,
        failed: 0,
        prayer: chosenKey.toUpperCase(),
        time: `${schedule[chosenKey]} ${tzLabel}`,
        city: schedule.cityName,
        skippedReason: 'Tidak ada grup/user Telegram target',
      };
    }

    let sent = 0;
    let failed = 0;
    for (let i = 0; i < targets.length; i += 1) {
      const chatId = targets[i];
      try {
        if (photoBuf && photoBuf.length > 0 && messageText.length <= MAX_TELEGRAM_CAPTION_LEN) {
          await this.sendImageBuffer(chatId, photoBuf, messageText, { skipQuote: true });
        } else {
          await this.sendPlainText(chatId, messageText, { skipQuote: true });
        }
        sent += 1;
      } catch {
        failed += 1;
      }
      if (i < targets.length - 1) {
        await new Promise((r) => setTimeout(r, 350));
      }
    }

    return {
      sent,
      failed,
      prayer: chosenKey.toUpperCase(),
      time: `${schedule[chosenKey]} ${tzLabel}`,
      city: schedule.cityName,
    };
  }

  private clearTimers(): void {
    if (this.preventiveReconnectTimer) {
      clearTimeout(this.preventiveReconnectTimer);
      this.preventiveReconnectTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private schedulePreventiveReconnect(delayMs = PREVENTIVE_RECONNECT_INTERVAL_MS): void {
    if (this.preventiveReconnectTimer) {
      clearTimeout(this.preventiveReconnectTimer);
      this.preventiveReconnectTimer = null;
    }
    const safeDelay = Math.max(30_000, delayMs);
    const nextIso = new Date(Date.now() + safeDelay).toISOString();
    store.updateTelegramSessionInfo({ nextReconnectAt: nextIso });
    this.preventiveReconnectTimer = setTimeout(() => {
      if (this.manualStop) return;
      void this.reconnectNow('scheduled_30m_refresh').catch((err) => {
        store.addLog(
          'WARN',
          'TELEGRAM_24H',
          `Scheduled 30m Telegram reconnect warning: ${err instanceof Error ? err.message : 'unknown'}`,
        );
      });
    }, safeDelay);
  }

  private startPollingLoop(): void {
    if (this.pollLoopPromise) return;
    this.running = true;

    this.pollLoopPromise = (async () => {
      let consecutiveErrors = 0;
      while (this.running && !this.manualStop) {
        const controller = new AbortController();
        this.pollAbortController = controller;
        try {
          const updates = await this.apiCall<TelegramUpdate[]>(
            'getUpdates',
            {
              offset: this.updateOffset,
              limit: 50,
              timeout: TELEGRAM_POLL_TIMEOUT_SEC,
              allowed_updates: ['message', 'edited_message', 'callback_query', 'my_chat_member'],
            },
            {
              timeoutMs: (TELEGRAM_POLL_TIMEOUT_SEC + 15) * 1000,
              signal: controller.signal,
            },
          );

          consecutiveErrors = 0;
          const info = store.getTelegramSessionInfo();
          if (info.status !== 'CONNECTED') {
            store.updateTelegramSessionInfo({
              status: 'CONNECTED',
              lastError: null,
              reconnectAttempts: 0,
              uptimeStartedAt: info.uptimeStartedAt || new Date().toISOString(),
            });
          } else {
            store.updateTelegramSessionInfo({});
          }

          if (Array.isArray(updates) && updates.length > 0) {
            for (const upd of updates) {
              if (upd.update_id >= this.updateOffset) {
                this.updateOffset = upd.update_id + 1;
              }
              await this.handleUpdate(upd);
            }
          }
        } catch (err) {
          if (this.manualStop || !this.running) break;
          if (controller.signal.aborted) {
            continue;
          }

          consecutiveErrors += 1;
          const apiErr = err instanceof TelegramApiError ? err : null;
          const errMsg = err instanceof Error ? err.message : 'Polling error';

          if (apiErr && apiErr.statusCode === 401) {
            store.updateTelegramSessionInfo({
              status: 'INVALID_TOKEN',
              lastError: 'Bot Token Telegram tidak valid (HTTP 401)',
              nextReconnectAt: null,
            });
            store.addLog('ERROR', 'TELEGRAM_BOT', 'Telegram Bot Token rejected (HTTP 401). Polling stopped.');
            this.running = false;
            break;
          }

          if (apiErr && apiErr.statusCode === 409) {
            await this.apiCall('deleteWebhook', { drop_pending_updates: false }).catch(() => {});
          }

          const delayMs = Math.min(30_000, 3_000 * Math.pow(2, Math.min(3, consecutiveErrors - 1)));
          store.updateTelegramSessionInfo({
            status: 'RECONNECTING',
            lastError: errMsg,
            reconnectAttempts: consecutiveErrors,
          });
          await new Promise((r) => setTimeout(r, delayMs));
        } finally {
          if (this.pollAbortController === controller) {
            this.pollAbortController = null;
          }
        }
      }
      this.pollLoopPromise = null;
    })();
  }

  private ensureWatchdogRunning(): void {
    if (this.watchdogTimer) return;
    this.watchdogTimer = setInterval(() => {
      if (this.manualStop) return;
      const token = (this.activeToken || store.getTelegramBotToken()).trim();
      const settings = store.getSettings();
      if (!token || settings.telegramAutoStart === false) return;

      const info = store.getTelegramSessionInfo();
      if (info.status === 'INVALID_TOKEN') return;

      if (this.running && !this.pollLoopPromise) {
        store.addLog('WARN', 'TELEGRAM_WATCHDOG', 'Detected stopped polling loop; restarting 24/7 polling...');
        this.startPollingLoop();
        return;
      }

      if (!this.running && !this.pollLoopPromise && (info.status === 'DISCONNECTED' || info.status === 'RECONNECTING')) {
        store.addLog('WARN', 'TELEGRAM_WATCHDOG', 'Detected disconnected Telegram bot; reconnecting 24/7...');
        void this.connect(token, false).catch(() => {});
      }
    }, 20_000);
  }

  public async connect(tokenOverride?: string, persistToken = true): Promise<TelegramSessionInfo> {
    const token = (tokenOverride?.trim() || store.getTelegramBotToken()).trim();
    if (!token || !/^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(token)) {
      throw new Error('Format Token Bot Telegram tidak valid (contoh: 123456789:AAH...).');
    }

    await this.stopPollingLoop();
    this.manualStop = false;
    this.activeToken = token;
    this.ensureWatchdogRunning();

    store.updateTelegramSessionInfo({
      status: 'CONNECTING',
      lastError: null,
    });

    try {
      const me = await this.apiCall<TelegramUserObj>('getMe', {}, { tokenOverride: token, timeoutMs: 12_000 });
      if (persistToken || !this.commandsSynced) {
        await this.apiCall('deleteWebhook', { drop_pending_updates: false }, { tokenOverride: token }).catch(
          () => {},
        );
        void this.apiCall(
          'setMyCommands',
          { commands: REGISTERED_TELEGRAM_COMMANDS },
          { tokenOverride: token },
        ).catch(() => {});
        this.commandsSynced = true;
      }

      if (persistToken) {
        store.setProviderSecrets({
          telegramBotToken: token,
          telegramBotId: String(me.id),
          telegramBotUsername: me.username || '',
          telegramBotFirstName: me.first_name || 'BAXDEV Bot',
        });
      }

      const existingUptime = store.getTelegramSessionInfo().uptimeStartedAt;
      const nextInfo = store.updateTelegramSessionInfo({
        status: 'CONNECTED',
        botId: String(me.id),
        botUsername: me.username || null,
        botFirstName: me.first_name || 'BAXDEV Bot',
        lastError: null,
        uptimeStartedAt: existingUptime || new Date().toISOString(),
        reconnectAttempts: 0,
      });

      this.schedulePreventiveReconnect(PREVENTIVE_RECONNECT_INTERVAL_MS);
      if (!this.heartbeatTimer) {
        this.heartbeatTimer = setInterval(() => {
          if (this.running && !this.manualStop) {
            if (!this.pollLoopPromise) {
              this.startPollingLoop();
            }
            store.updateTelegramSessionInfo({});
          }
        }, 25_000);
      }

      this.startPollingLoop();
      store.addLog(
        'INFO',
        'TELEGRAM_BOT',
        `Telegram bot connected as @${me.username || me.id} (24/7 polling active, uptime preserved)`,
      );
      return nextInfo;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal menghubungkan bot Telegram';
      const isAuthErr = err instanceof TelegramApiError && err.statusCode === 401;
      const existingUptime = store.getTelegramSessionInfo().uptimeStartedAt;
      store.updateTelegramSessionInfo({
        status: isAuthErr ? 'INVALID_TOKEN' : 'RECONNECTING',
        lastError: msg,
        uptimeStartedAt: isAuthErr ? null : existingUptime,
      });
      store.addLog('ERROR', 'TELEGRAM_BOT', `Telegram connection failed: ${msg}`);
      throw new Error(msg);
    }
  }

  private async stopPollingLoop(): Promise<void> {
    this.running = false;
    this.clearTimers();
    if (this.pollAbortController) {
      this.pollAbortController.abort();
      this.pollAbortController = null;
    }
    if (this.pollLoopPromise) {
      await Promise.race([
        this.pollLoopPromise,
        new Promise((r) => setTimeout(r, 2_000)),
      ]);
      this.pollLoopPromise = null;
    }
  }

  public async disconnect(): Promise<TelegramSessionInfo> {
    this.manualStop = true;
    await this.stopPollingLoop();
    this.activeToken = '';
    return store.updateTelegramSessionInfo({
      status: 'DISCONNECTED',
      uptimeStartedAt: null,
      nextReconnectAt: null,
      reconnectAttempts: 0,
      lastError: 'Disconnected by operator',
    });
  }

  public async reconnectNow(reason = 'manual_reconnect'): Promise<TelegramSessionInfo> {
    const token = (this.activeToken || store.getTelegramBotToken()).trim();
    if (!token) {
      throw new Error('Token Bot Telegram belum dikonfigurasi.');
    }
    store.updateTelegramSessionInfo({
      status: 'RECONNECTING',
      lastAutoReconnectAt: new Date().toISOString(),
      lastError: `Reconnecting (${reason})`,
    });
    await this.stopPollingLoop();
    return await this.connect(token, false);
  }

  public async autoStartIfConfigured(): Promise<void> {
    const token = store.getTelegramBotToken();
    const settings = store.getSettings();
    if (!token || settings.telegramAutoStart === false) return;
    store.addLog(
      'INFO',
      'TELEGRAM_BOOT',
      'Found saved Telegram Bot Token; starting 24/7 Telegram bot automatically',
    );
    try {
      await this.connect(token, true);
    } catch (err) {
      store.addLog(
        'WARN',
        'TELEGRAM_BOOT',
        `Telegram boot auto-start failed: ${err instanceof Error ? err.message : 'unknown'}`,
      );
    }
  }

  public async shutdownGracefully(): Promise<void> {
    this.manualStop = true;
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    await this.stopPollingLoop();
  }
}

export const telegramBot = new TelegramBotManager();
