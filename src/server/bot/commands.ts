import crypto from 'node:crypto';
import { OWNER_PHONE, normalizeWaPhone, store } from '../database/store.js';
import { resolveTikTokAudio } from '../downloader/tiktok.js';
import { resolveYoutubeAudio } from '../downloader/youtube.js';
import { createWhatsappSticker } from '../media/sticker.js';
import { cancelUserQueue, enqueueUploadBatch } from '../queue/worker.js';
import { resolveRobloxUser, validateRobloxApiKey } from '../roblox/api.js';
import { validateExternalDownloadUrl, validatePlatformMediaUrl } from '../security/authMiddleware.js';
import { encryptSecret, maskApiKey } from '../security/encryption.js';
import type {
  BotMode,
  PendingBatchSession,
  PendingTrackDraft,
  PlaybackSpeed,
  UploadQueueItem,
} from '../types.js';

export interface QuickReplyButton {
  id: string;
  text: string;
}

export interface ListSection {
  title: string;
  rows: Array<{
    id: string;
    title: string;
    description?: string;
    header?: string;
  }>;
}

export interface SendButtonsOptions {
  title?: string;
  subtitle?: string;
  body: string;
  footer?: string;
  imageBuffer?: Buffer;
  listButton?: {
    title: string;
    sections: ListSection[];
  };
  buttons?: QuickReplyButton[];
}

export type SendWaText = (jid: string, text: string, customImageBuffer?: Buffer) => Promise<void>;
export type SendWaButtons = (jid: string, options: SendButtonsOptions) => Promise<void>;
export type SendWaSticker = (jid: string, stickerBuffer: Buffer) => Promise<void>;
export type GetWaImageBuffer = () => Promise<Buffer | null>;
export type SendWaDocument = (
  jid: string,
  buffer: Buffer,
  filename: string,
  mimetype: string,
  caption?: string,
) => Promise<void>;

const VALID_SPEEDS: PlaybackSpeed[] = ['1x', '1.25x', '1.5x', '2x', '3x', '4x'];

export const OWNER_COMMANDS = new Set([
  '.addvip',
  '.delvip',
  '.listvip',
  '.setlimit',
  '.resetlimit',
  '.ban',
  '.unban',
  '.listban',
  '.listuser',
  '.deluser',
  '.clearqueue',
  '.stats',
  '.logs',
  '.broadcast',
  '.setdesc',
  '.mode',
]);

export const DOT_COMMANDS = new Set([
  '.start',
  '.menu',
  '.help',
  '.roblox',
  '.robloxinfo',
  '.robloxremove',
  '.upload',
  '.queue',
  '.cancel',
  '.history',
  '.library',
  '.limit',
  '.quota',
  '.status',
  '.cekvip',
  '.s',
  '.sticker',
  '.brat',
  '.bypass',
  ...OWNER_COMMANDS,
]);

const SPEED_OPTIONS_META: Array<{ speed: PlaybackSpeed; title: string; desc: string }> = [
  { speed: '1x', title: '1x · Normal Speed', desc: 'Kecepatan asli tanpa perubahan pitch' },
  { speed: '1.25x', title: '1.25x · Sped Up', desc: 'Sedikit lebih cepat (halus)' },
  { speed: '1.5x', title: '1.5x · Nightcore', desc: 'Tempo cepat untuk audio Roblox' },
  { speed: '2x', title: '2x · Fast', desc: 'Dua kali lipat kecepatan asli' },
  { speed: '3x', title: '3x · Ultra Fast', desc: 'Tiga kali lipat kecepatan asli' },
  { speed: '4x', title: '4x · Max Speed', desc: 'Kecepatan maksimal' },
];

async function fetchSafeImageBuffer(rawUrl?: string): Promise<Buffer | undefined> {
  if (!rawUrl || !rawUrl.trim()) return undefined;
  let safeUrl = '';
  try {
    safeUrl = validateExternalDownloadUrl(rawUrl);
  } catch {
    return undefined;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const resp = await fetch(safeUrl, {
      method: 'GET',
      headers: { accept: 'image/*' },
      signal: controller.signal,
    });
    if (!resp.ok) return undefined;
    const ctype = (resp.headers.get('content-type') || '').toLowerCase();
    if (!ctype.startsWith('image/')) return undefined;
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length < 128 || buf.length > 5 * 1024 * 1024) return undefined;
    return buf;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export function formatBatchResultMessage(results: UploadQueueItem[]): string {
  const successCount = results.filter((r) => r.status === 'SUCCESS').length;
  const lines: string[] = [
    '╭━━━━━━━━━━━━━━━━━━━━━━━╮',
    '     BAXDEV UPLOAD RESULT',
    '╰━━━━━━━━━━━━━━━━━━━━━━━╯',
    '',
    `┌─❖ RINGKASAN (${successCount}/${results.length})`,
  ];

  for (const r of results) {
    lines.push(`│ ▸ ${r.title}`);
    lines.push(`│    ↳ Speed: ${r.speed} | Status: ${r.status}`);
    if (r.status === 'SUCCESS' && r.assetId) {
      lines.push(`│    ↳ Asset ID: ${r.assetId}`);
      lines.push(`│    ↳ Link: https://create.roblox.com/store/asset/${r.assetId}`);
    } else if (r.error) {
      lines.push(`│    ↳ Alasan: ${r.error}`);
    }
  }
  lines.push('└─────────────────────');
  return lines.join('\n').trim();
}

function buildSpeedMenuOptions(batch: PendingBatchSession, extraNotice?: string): SendButtonsOptions {
  const trackLines = batch.tracks.map(
    (t, i) => `│ ${i + 1}. ${t.title} [${t.platform.toUpperCase()}] · ${t.speed}`,
  );
  const bodyLines = [
    '╭━━━━━━━━━━━━━━━━━━━━━━━╮',
    '     BAXDEV SPEED SELECTOR',
    '╰━━━━━━━━━━━━━━━━━━━━━━━╯',
    '',
    `┌─❖ DAFTAR LAGU (${batch.tracks.length})`,
    ...trackLines,
    '└─────────────────────',
    '',
    'Pilih speed lewat tombol di bawah, lalu tekan Konfirmasi Upload.',
  ];
  if (extraNotice) {
    bodyLines.push('', extraNotice);
  }

  return {
    title: 'BAXDEV SPEED SELECTOR',
    subtitle: `${batch.tracks.length} Lagu Terdeteksi`,
    body: bodyLines.join('\n'),
    footer: 'BAXDEV MUSIC BOT',
    listButton: {
      title: 'Pilih Speed Semua Lagu',
      sections: [
        {
          title: 'Playback Speed (Semua Lagu)',
          rows: SPEED_OPTIONS_META.map((opt) => ({
            id: opt.speed,
            title: opt.title,
            description: opt.desc,
          })),
        },
      ],
    },
    buttons: [
      { id: 'konfirmasi', text: 'Konfirmasi Upload' },
      { id: 'atur', text: 'Atur Per Lagu' },
      { id: 'batal', text: 'Batalkan' },
    ],
  };
}

function buildPerTrackSpeedOptions(
  trackIndex: number,
  totalTracks: number,
  trackTitle: string,
  prevInfo?: string,
): SendButtonsOptions {
  const prefix = prevInfo ? `${prevInfo}\n\n` : '';
  return {
    title: `ATUR SPEED LAGU #${trackIndex + 1}/${totalTracks}`,
    subtitle: trackTitle.slice(0, 48),
    body: [
      prefix,
      `┌─❖ LAGU #${trackIndex + 1} DARI ${totalTracks}`,
      `│ ▸ ${trackTitle}`,
      '│    ↳ Pilih speed lewat tombol di bawah',
      '└─────────────────────',
    ]
      .filter(Boolean)
      .join('\n'),
    footer: 'BAXDEV MUSIC BOT',
    listButton: {
      title: `Pilih Speed Lagu #${trackIndex + 1}`,
      sections: [
        {
          title: `Speed Lagu #${trackIndex + 1}`,
          rows: SPEED_OPTIONS_META.map((opt) => ({
            id: opt.speed,
            title: opt.title,
            description: opt.desc,
          })),
        },
      ],
    },
    buttons: [{ id: 'batal', text: 'Batalkan' }],
  };
}

function buildMainMenuOptions(waPhone: string): SendButtonsOptions {
  const isOwner = store.isOwner(waPhone);
  const quota = store.getQuotaStatus(waPhone);
  const user = store.getUserByPhone(waPhone);
  const settings = store.getSettings();
  const modeLabel = (settings.botMode || 'public').toUpperCase();

  const planLabel = isOwner ? 'OWNER' : quota.isVip ? 'VIP UNLIMITED' : 'FREE PLAN';
  const quotaText = quota.unlimited
    ? 'Unlimited'
    : `${quota.used}/${quota.limit} lagu (sisa ${quota.remaining})`;

  const robloxText = user
    ? `@${user.robloxUsername} · ${user.robloxDisplayName} (${user.robloxUserId})`
    : 'Belum tertaut';

  const bodyLines = [
    '╭━━━━━━━━━━━━━━━━━━━━━━━╮',
    '       BAXDEV MUSIC BOT',
    '╰━━━━━━━━━━━━━━━━━━━━━━━╯',
    '',
    '┌─❖ PROFIL & KUOTA',
    `│ Nomor   : +${waPhone}`,
    `│ Status  : ${planLabel}`,
    `│ Kuota   : ${quotaText}`,
    `│ Roblox  : ${robloxText}`,
    `│ Mode    : ${modeLabel}`,
    '└─────────────────────',
    '',
    '┌─❖ ROBLOX & MUSIC',
    '│ ▸ .roblox <user/id> <apikey>',
    '│    ↳ Tautkan akun Roblox Open Cloud',
    '│ ▸ .robloxinfo · .robloxremove',
    '│    ↳ Cek profil / hapus API Key',
    '│ ▸ .upload <link1> <link2> ...',
    '│    ↳ Upload musik YouTube & TikTok (maks 20)',
    '│ ▸ .queue · .cancel',
    '│    ↳ Cek progres atau batalkan antrean',
    '└─────────────────────',
    '',
    '┌─❖ LIBRARY & KUOTA',
    '│ ▸ .limit / .quota / .cekvip',
    '│    ↳ Cek status VIP & sisa kuota harian',
    '│ ▸ .history',
    '│    ↳ Lihat riwayat upload terbaru',
    '│ ▸ .library · .library txt',
    '│    ↳ Daftar Asset ID & ekspor file TXT',
    '└─────────────────────',
    '',
    '┌─❖ TOOLS & STIKER',
    '│ ▸ .s',
    '│    ↳ Foto (caption .s / reply) ➔ stiker',
    '│ ▸ .brat <teks>',
    '│    ↳ Buat stiker brat',
    '│ ▸ .bypass <url>',
    '│    ↳ Bypass link delta',
    '└─────────────────────',
  ];

  if (isOwner) {
    bodyLines.push(
      '',
      '┌─❖ MENU OWNER KHUSUS',
      '│ ▸ .addvip <nomor> [hari]',
      '│    ↳ Tambah akses VIP unlimited (0 = permanen)',
      '│ ▸ .delvip <nomor> · .listvip',
      '│    ↳ Hapus / lihat daftar user VIP',
      '│ ▸ .setlimit <angka> · .resetlimit <nomor>',
      '│    ↳ Atur batas harian Free / reset kuota user',
      '│ ▸ .ban <nomor> · .unban <nomor> · .listban',
      '│    ↳ Blokir / buka blokir / daftar blokir',
      '│ ▸ .listuser · .deluser <nomor>',
      '│    ↳ Kelola daftar user Roblox tertaut',
      '│ ▸ .clearqueue [nomor] · .stats · .logs [jml]',
      '│    ↳ Bersihkan antrean, cek statistik & log',
      '│ ▸ .mode <public|vip|owner>',
      '│    ↳ Ubah mode akses bot',
      '│ ▸ .setdesc <teks> · .broadcast <pesan>',
      '│    ↳ Ubah deskripsi Roblox / broadcast ke user',
      '└─────────────────────',
    );
  } else {
    bodyLines.push(
      '',
      `Free Plan: ${quota.limit} upload musik/hari (reset 00:00 WIB)`,
      `Hubungi Owner (+${OWNER_PHONE}) untuk akses VIP Unlimited`,
    );
  }

  const sections: ListSection[] = [
    {
      title: 'ROBLOX & MUSIC',
      rows: [
        { id: '.upload', title: 'Upload Musik (.upload)', description: 'Cara upload hingga 20 link YT / TikTok' },
        { id: '.roblox', title: 'Tautkan Roblox (.roblox)', description: 'Hubungkan akun & Open Cloud API Key' },
        { id: '.robloxinfo', title: 'Profil Roblox (.robloxinfo)', description: 'Lihat profil Roblox yang tertaut' },
        { id: '.robloxremove', title: 'Hapus Kredensial (.robloxremove)', description: 'Putuskan tautan API Key Roblox' },
        { id: '.queue', title: 'Cek Antrean (.queue)', description: 'Pantau progres upload yang berjalan' },
        { id: '.cancel', title: 'Batalkan Antrean (.cancel)', description: 'Hentikan batch upload aktif' },
      ],
    },
    {
      title: 'LIBRARY & KUOTA',
      rows: [
        { id: '.limit', title: 'Cek Kuota & VIP (.limit)', description: 'Lihat sisa kuota harian Anda' },
        { id: '.history', title: 'Riwayat Upload (.history)', description: '15 upload musik terakhir' },
        { id: '.library', title: 'Lihat Library (.library)', description: 'Daftar Asset ID yang tersimpan' },
        { id: '.library txt', title: 'Ekspor Library TXT', description: 'Kirim file TXT seluruh Asset ID' },
      ],
    },
    {
      title: 'TOOLS & STIKER',
      rows: [
        { id: '.s', title: 'Stiker Foto (.s)', description: 'Foto caption .s atau reply foto' },
        { id: '.brat', title: 'Stiker Brat (.brat)', description: 'Ubah teks menjadi stiker brat' },
        { id: '.bypass', title: 'Bypass Delta (.bypass)', description: 'Bypass link delta' },
      ],
    },
  ];

  if (isOwner) {
    sections.push({
      title: 'MENU OWNER KHUSUS',
      rows: [
        { id: '.stats', title: 'Statistik Server (.stats)', description: 'Ringkasan user, VIP, queue & library' },
        { id: '.listvip', title: 'Daftar VIP (.listvip)', description: 'Lihat semua member VIP aktif' },
        { id: '.addvip', title: 'Tambah VIP (.addvip)', description: 'Beri akses VIP unlimited ke user' },
        { id: '.delvip', title: 'Hapus VIP (.delvip)', description: 'Cabut status VIP user' },
        { id: '.setlimit', title: 'Atur Limit Free (.setlimit)', description: 'Ubah batas harian user Free' },
        { id: '.resetlimit', title: 'Reset Kuota (.resetlimit)', description: 'Reset kuota harian user ke 0' },
        { id: '.listuser', title: 'Daftar User (.listuser)', description: 'Lihat akun Roblox tertaut' },
        { id: '.deluser', title: 'Hapus User (.deluser)', description: 'Hapus tautan user dari sistem' },
        { id: '.ban', title: 'Blokir User (.ban)', description: 'Blokir akses nomor tertentu' },
        { id: '.unban', title: 'Buka Blokir (.unban)', description: 'Pulihkan akses nomor' },
        { id: '.listban', title: 'Daftar Blokir (.listban)', description: 'Lihat user yang sedang diblokir' },
        { id: '.clearqueue', title: 'Bersihkan Antrean (.clearqueue)', description: 'Batalkan antrean aktif' },
        { id: '.mode', title: 'Ubah Mode Bot (.mode)', description: 'Pilih PUBLIC / VIP Only / OWNER Only' },
        { id: '.logs', title: 'Lihat Log (.logs)', description: '10 log sistem terbaru' },
        { id: '.setdesc', title: 'Deskripsi Roblox (.setdesc)', description: 'Ubah deskripsi default audio' },
        { id: '.broadcast', title: 'Broadcast (.broadcast)', description: 'Kirim pengumuman ke semua user' },
      ],
    });
  }

  return {
    title: 'BAXDEV MUSIC BOT',
    subtitle: isOwner ? 'Owner Access' : 'Roblox Open Cloud Uploader',
    body: bodyLines.join('\n'),
    footer: 'BAXDEV MUSIC BOT',
    listButton: {
      title: isOwner ? 'Pilih Menu (+ Owner)' : 'Pilih Menu Bot',
      sections,
    },
    buttons: isOwner
      ? [
          { id: '.stats', text: 'Stats Owner' },
          { id: '.listvip', text: 'Daftar VIP' },
          { id: '.mode', text: 'Mode Bot' },
        ]
      : [
          { id: '.limit', text: 'Cek Kuota' },
          { id: '.queue', text: 'Cek Antrean' },
          { id: '.library', text: 'Library' },
        ],
  };
}

function extractUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/gi) || [];
  return Array.from(new Set(matches.map((u) => u.trim())));
}

function parseSpeedToken(raw: string): PlaybackSpeed | null {
  const norm = raw.trim().toLowerCase();
  const found = VALID_SPEEDS.find((s) => s.toLowerCase() === norm);
  return found || null;
}

export function isBotCommandOrBatchReply(waPhone: string, text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const firstToken = trimmed.split(/\s+/)[0].toLowerCase();
  if (DOT_COMMANDS.has(firstToken)) {
    return true;
  }
  if (store.getPendingBatch(waPhone)) {
    const lower = trimmed.toLowerCase();
    if (
      lower === 'batal' ||
      lower === 'cancel' ||
      lower === 'batalkan' ||
      lower === 'konfirmasi' ||
      lower === 'confirm' ||
      lower === 'konfirmasi upload' ||
      lower === 'atur' ||
      lower === 'atur per lagu' ||
      parseSpeedToken(trimmed) !== null ||
      /(\d+)\s*=\s*(1\.25x|1\.5x|1x|2x|3x|4x)/i.test(trimmed)
    ) {
      return true;
    }
  }
  return false;
}

export async function handleIncomingWhatsappCommand(params: {
  waJid: string;
  waPhone: string;
  text: string;
  sendText: SendWaText;
  sendButtons?: SendWaButtons;
  sendSticker?: SendWaSticker;
  getImageBuffer?: GetWaImageBuffer;
  sendDocument: SendWaDocument;
}): Promise<void> {
  const { waJid, sendText, sendSticker, getImageBuffer, sendDocument } = params;
  const sendButtons: SendWaButtons =
    params.sendButtons || (async (jid, opts) => sendText(jid, opts.body, opts.imageBuffer));
  const waPhone = normalizeWaPhone(params.waPhone) || params.waPhone;
  const rawText = params.text.trim();
  if (!rawText) return;

  const isOwner = store.isOwner(waPhone);

  if (store.isBanned(waPhone)) {
    await sendText(
      waJid,
      `Akun Anda (+${waPhone}) sedang diblokir oleh Owner. Hubungi +${OWNER_PHONE} jika ini kekeliruan.`,
    );
    return;
  }

  const botMode = store.getSettings().botMode || 'public';
  if (botMode === 'owner' && !isOwner) {
    await sendText(waJid, 'Bot sedang dalam mode Maintenance (Owner Only). Silakan coba lagi nanti.');
    return;
  }
  if (botMode === 'vip' && !isOwner && !store.isVip(waPhone)) {
    await sendText(
      waJid,
      `Bot sedang dalam mode VIP Only. Hubungi Owner (+${OWNER_PHONE}) untuk mendapatkan akses VIP.`,
    );
    return;
  }

  const lower = rawText.toLowerCase();

  // Check if user is interacting with a pending multi-link speed menu
  const pending = store.getPendingBatch(waPhone);
  if (pending && !rawText.startsWith('.')) {
    if (lower === 'batal' || lower === 'cancel' || lower === 'batalkan') {
      store.clearPendingBatch(waPhone);
      await sendButtons(waJid, {
        title: 'UPLOAD DIBATALKAN',
        body: [
          '┌─❖ STATUS',
          '│ ▸ Batch upload berhasil dibatalkan.',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return;
    }

    if (lower === 'konfirmasi' || lower === 'confirm' || lower === 'konfirmasi upload') {
      store.clearPendingBatch(waPhone);
      try {
        await enqueueUploadBatch({
          waPhone,
          waJid,
          ownerId: pending.ownerId,
          tracks: pending.tracks.map((t) => ({
            sourceUrl: t.sourceUrl,
            platform: t.platform,
            title: t.title,
            speed: t.speed,
            resolvedAudioUrl: t.resolvedAudioUrl,
          })),
          onBatchComplete: async (results) => {
            await sendButtons(waJid, {
              title: 'UPLOAD SELESAI',
              body: formatBatchResultMessage(results),
              buttons: [
                { id: '.library', text: 'Library' },
                { id: '.history', text: 'Riwayat' },
                { id: '.menu', text: 'Menu Utama' },
              ],
            });
          },
        });
        await sendButtons(waJid, {
          title: 'UPLOAD DIMULAI',
          body: [
            '┌─❖ PROSES UPLOAD',
            `│ ▸ Memulai upload ${pending.tracks.length} lagu ke Roblox Open Cloud.`,
            '│    ↳ Gunakan tombol di bawah untuk memantau progres.',
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.queue', text: 'Cek Antrean' },
            { id: '.cancel', text: 'Batalkan' },
          ],
        });
      } catch (err) {
        await sendText(
          waJid,
          `Gagal memulai upload: ${err instanceof Error ? err.message : 'kuota atau antrean tidak valid'}`,
        );
      }
      return;
    }

    const assignmentMatches = Array.from(
      rawText.matchAll(/(\d+)\s*=\s*(1\.25x|1\.5x|1x|2x|3x|4x)/gi),
    );
    if (assignmentMatches.length > 0) {
      for (const m of assignmentMatches) {
        const idx = Number(m[1]) - 1;
        const sp = parseSpeedToken(m[2]);
        if (idx >= 0 && idx < pending.tracks.length && sp) {
          pending.tracks[idx].speed = sp;
        }
      }
      pending.mode = 'awaiting_confirm';
      store.setPendingBatch(waPhone, pending);
      await sendButtons(waJid, buildSpeedMenuOptions(pending));
      return;
    }

    if (lower === 'atur' || lower === 'atur per lagu') {
      pending.mode = 'select_per_track_speed';
      pending.currentTrackIdx = 0;
      store.setPendingBatch(waPhone, pending);
      await sendButtons(
        waJid,
        buildPerTrackSpeedOptions(0, pending.tracks.length, pending.tracks[0].title),
      );
      return;
    }

    const globalSpeed = parseSpeedToken(rawText);
    if (globalSpeed) {
      if (pending.mode === 'select_per_track_speed') {
        const idx = pending.currentTrackIdx;
        pending.tracks[idx].speed = globalSpeed;
        if (idx + 1 < pending.tracks.length) {
          pending.currentTrackIdx = idx + 1;
          store.setPendingBatch(waPhone, pending);
          await sendButtons(
            waJid,
            buildPerTrackSpeedOptions(
              idx + 1,
              pending.tracks.length,
              pending.tracks[idx + 1].title,
              `Lagu #${idx + 1} diset ke ${globalSpeed}`,
            ),
          );
          return;
        }
        pending.mode = 'awaiting_confirm';
        store.setPendingBatch(waPhone, pending);
        await sendButtons(
          waJid,
          buildSpeedMenuOptions(pending, 'Semua lagu telah diatur.'),
        );
        return;
      }

      for (const t of pending.tracks) {
        t.speed = globalSpeed;
      }
      pending.mode = 'awaiting_confirm';
      store.setPendingBatch(waPhone, pending);
      await sendButtons(
        waJid,
        buildSpeedMenuOptions(pending, `Semua lagu diset ke ${globalSpeed}.`),
      );
      return;
    }
  }

  const [cmdRaw, ...restParts] = rawText.split(/\s+/);
  const cmd = cmdRaw.toLowerCase();

  if (cmd === '.start' || cmd === '.menu' || cmd === '.help') {
    await sendButtons(waJid, buildMainMenuOptions(waPhone));
    return;
  }

  if (cmd === '.limit' || cmd === '.quota' || cmd === '.status' || cmd === '.cekvip') {
    const quota = store.getQuotaStatus(waPhone);
    const vips = store.listVips();
    const vipRec = vips.find((v) => v.waPhone === waPhone);
    const expText = vipRec
      ? vipRec.expiresAt
        ? `Aktif s/d ${new Date(vipRec.expiresAt).toLocaleDateString('id-ID')}`
        : 'Permanen'
      : '-';

    await sendButtons(waJid, {
      title: 'STATUS KUOTA & AKSES',
      body: [
        '┌─❖ STATUS KUOTA & AKSES',
        `│ Nomor  : +${waPhone}`,
        `│ Paket  : ${quota.isOwner ? 'OWNER' : quota.isVip ? 'VIP UNLIMITED' : 'FREE PLAN'}`,
        `│ VIP    : ${quota.isVip ? expText : 'Belum VIP'}`,
        `│ Kuota  : ${quota.unlimited ? 'Unlimited' : `${quota.used}/${quota.limit} lagu (sisa ${quota.remaining})`}`,
        `│ Reset  : 00:00 WIB (${quota.date})`,
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.upload', text: 'Upload Musik' },
        { id: '.library', text: 'Library' },
        { id: '.menu', text: 'Menu Utama' },
      ],
    });
    return;
  }

  if (OWNER_COMMANDS.has(cmd)) {
    if (!isOwner) {
      await sendText(
        waJid,
        `Akses ditolak. Perintah ${cmd} hanya dapat digunakan oleh Owner Bot (+${OWNER_PHONE}).`,
      );
      return;
    }

    if (cmd === '.addvip') {
      if (restParts.length === 0) {
        await sendButtons(waJid, {
          title: 'TAMBAH USER VIP',
          body: [
            '┌─❖ TAMBAH USER VIP',
            '│ ▸ .addvip <nomor> [hari]',
            '│    ↳ Contoh: .addvip 6281234567890 30',
            '│    ↳ Gunakan 0 untuk VIP permanen',
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.listvip', text: 'Daftar VIP' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return;
      }
      const targetPhone = normalizeWaPhone(restParts[0]);
      if (!targetPhone || targetPhone.length < 7) {
        await sendText(waJid, 'Nomor WhatsApp target tidak valid.');
        return;
      }
      const daysRaw = restParts[1]?.toLowerCase();
      const days =
        daysRaw === 'perm' || daysRaw === 'permanen' || daysRaw === '0'
          ? 0
          : daysRaw
            ? Math.max(1, Number.parseInt(daysRaw, 10) || 30)
            : 30;
      const rec = store.addVip(targetPhone, days, waPhone);
      store.addLog('INFO', 'OWNER_VIP', `Added VIP +${rec.waPhone} (${days === 0 ? 'permanent' : `${days}d`})`);
      await sendButtons(waJid, {
        title: 'VIP DITAMBAHKAN',
        body: [
          '┌─❖ VIP BERHASIL DITAMBAHKAN',
          `│ Nomor   : +${rec.waPhone}`,
          `│ Durasi  : ${rec.expiresAt ? `${days} hari` : 'Permanen'}`,
          `│ Expired : ${rec.expiresAt ? new Date(rec.expiresAt).toLocaleString('id-ID') : 'Tidak ada'}`,
          '│ Kuota   : Unlimited',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.listvip', text: 'Daftar VIP' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }

    if (cmd === '.delvip') {
      const targetPhone = normalizeWaPhone(restParts[0] || '');
      if (!targetPhone) {
        await sendButtons(waJid, {
          title: 'HAPUS USER VIP',
          body: [
            '┌─❖ HAPUS USER VIP',
            '│ ▸ .delvip <nomor>',
            '│    ↳ Contoh: .delvip 6281234567890',
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.listvip', text: 'Daftar VIP' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return;
      }
      const removed = store.removeVip(targetPhone);
      store.addLog('INFO', 'OWNER_VIP', `Removed VIP +${targetPhone}: ${removed}`);
      await sendButtons(waJid, {
        title: 'STATUS VIP DIPERBARUI',
        body: removed
          ? `Status VIP untuk +${targetPhone} telah dicabut (kembali ke Free Plan).`
          : `Nomor +${targetPhone} tidak terdaftar di daftar VIP.`,
        buttons: [
          { id: '.listvip', text: 'Daftar VIP' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }

    if (cmd === '.listvip') {
      const vips = store.listVips();
      if (vips.length === 0) {
        await sendButtons(waJid, {
          title: 'DAFTAR VIP',
          body: 'Daftar user VIP saat ini masih kosong.',
          buttons: [
            { id: '.addvip', text: 'Tambah VIP' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return;
      }
      await sendButtons(waJid, {
        title: `DAFTAR VIP (${vips.length})`,
        body: [
          `┌─❖ DAFTAR VIP (${vips.length})`,
          ...vips.map((v, i) => {
            const exp = v.expiresAt ? new Date(v.expiresAt).toLocaleDateString('id-ID') : 'Permanen';
            return `│ ${i + 1}. +${v.waPhone} · ${exp}`;
          }),
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.addvip', text: 'Tambah VIP' },
          { id: '.delvip', text: 'Hapus VIP' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }

    if (cmd === '.setlimit') {
      const val = Number.parseInt(restParts[0] || '', 10);
      if (!Number.isFinite(val) || val < 1 || val > 500) {
        await sendButtons(waJid, {
          title: 'ATUR LIMIT FREE HARIAN',
          body: [
            '┌─❖ LIMIT FREE SAAT INI',
            `│ Batas : ${store.getSettings().freeDailyLimit ?? 10} musik/hari`,
            '│ ▸ Pilih lewat tombol atau ketik: .setlimit <angka 1-500>',
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.setlimit 10', text: '10 / Hari' },
            { id: '.setlimit 20', text: '20 / Hari' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return;
      }
      store.updateSettings({ freeDailyLimit: val });
      store.addLog('INFO', 'OWNER_QUOTA', `Owner updated free daily limit to ${val}`);
      await sendButtons(waJid, {
        title: 'LIMIT DIPERBARUI',
        body: `Batas upload gratis harian berhasil diubah menjadi ${val} musik/hari.`,
        buttons: [
          { id: '.stats', text: 'Stats Owner' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }

    if (cmd === '.resetlimit') {
      const targetPhone = normalizeWaPhone(restParts[0] || '');
      if (!targetPhone) {
        await sendButtons(waJid, {
          title: 'RESET KUOTA HARIAN',
          body: [
            '┌─❖ RESET KUOTA HARIAN',
            '│ ▸ .resetlimit <nomor>',
            '│    ↳ Contoh: .resetlimit 6281234567890',
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return;
      }
      store.resetDailyQuota(targetPhone);
      store.addLog('INFO', 'OWNER_QUOTA', `Owner reset daily quota for +${targetPhone}`);
      await sendButtons(waJid, {
        title: 'KUOTA DIRESET',
        body: `Kuota upload harian untuk +${targetPhone} telah direset ke 0.`,
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return;
    }

    if (cmd === '.ban') {
      const targetPhone = normalizeWaPhone(restParts[0] || '');
      if (!targetPhone || targetPhone === OWNER_PHONE) {
        await sendButtons(waJid, {
          title: 'BLOKIR USER',
          body: 'Masukkan nomor valid (bukan Owner).\nFormat: .ban <nomor>',
          buttons: [
            { id: '.listban', text: 'Daftar Blokir' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return;
      }
      const ok = store.banUser(targetPhone);
      store.addLog('WARN', 'OWNER_MOD', `Owner banned +${targetPhone}`);
      await sendButtons(waJid, {
        title: 'STATUS BLOKIR',
        body: ok
          ? `Nomor +${targetPhone} berhasil diblokir.`
          : `Nomor +${targetPhone} sudah berada di daftar blokir.`,
        buttons: [
          { id: '.listban', text: 'Daftar Blokir' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }

    if (cmd === '.unban') {
      const targetPhone = normalizeWaPhone(restParts[0] || '');
      if (!targetPhone) {
        await sendButtons(waJid, {
          title: 'BUKA BLOKIR USER',
          body: 'Format: .unban <nomor>',
          buttons: [
            { id: '.listban', text: 'Daftar Blokir' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return;
      }
      const ok = store.unbanUser(targetPhone);
      store.addLog('INFO', 'OWNER_MOD', `Owner unbanned +${targetPhone}`);
      await sendButtons(waJid, {
        title: 'BUKA BLOKIR',
        body: ok
          ? `Blokir untuk +${targetPhone} telah dibuka.`
          : `Nomor +${targetPhone} tidak ada dalam daftar blokir.`,
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return;
    }

    if (cmd === '.listban') {
      const banned = store.listBanned();
      await sendButtons(waJid, {
        title: `DAFTAR BLOKIR (${banned.length})`,
        body:
          banned.length === 0
            ? 'Tidak ada nomor yang diblokir saat ini.'
            : [
                `┌─❖ DAFTAR BLOKIR (${banned.length})`,
                ...banned.map((p, i) => `│ ${i + 1}. +${p}`),
                '└─────────────────────',
              ].join('\n'),
        buttons: [
          { id: '.unban', text: 'Buka Blokir' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }

    if (cmd === '.listuser') {
      const users = store.listUsers();
      if (users.length === 0) {
        await sendButtons(waJid, {
          title: 'DAFTAR USER',
          body: 'Belum ada user yang menautkan akun Roblox.',
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return;
      }
      await sendButtons(waJid, {
        title: `USER TERDAFTAR (${users.length})`,
        body: [
          `┌─❖ USER TERDAFTAR (${users.length})`,
          ...users.slice(0, 25).map((u, i) => {
            const q = store.getQuotaStatus(u.waPhone);
            const tag = q.isOwner ? 'OWNER' : q.isVip ? 'VIP' : `${q.used}/${q.limit}`;
            return `│ ${i + 1}. +${u.waPhone} (@${u.robloxUsername}) [${tag}]`;
          }),
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.stats', text: 'Stats Owner' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }

    if (cmd === '.deluser') {
      const targetPhone = normalizeWaPhone(restParts[0] || '');
      if (!targetPhone) {
        await sendButtons(waJid, {
          title: 'HAPUS USER',
          body: 'Format: .deluser <nomor>',
          buttons: [
            { id: '.listuser', text: 'Daftar User' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return;
      }
      const removed = store.removeUser(targetPhone);
      store.addLog('WARN', 'OWNER_USER', `Owner removed user +${targetPhone}: ${removed}`);
      await sendButtons(waJid, {
        title: 'HAPUS USER',
        body: removed
          ? `Akun Roblox untuk +${targetPhone} telah dihapus.`
          : `User +${targetPhone} tidak ditemukan.`,
        buttons: [
          { id: '.listuser', text: 'Daftar User' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }

    if (cmd === '.clearqueue') {
      const target = restParts[0] ? normalizeWaPhone(restParts[0]) : '';
      if (target) {
        const count = cancelUserQueue(target);
        await sendButtons(waJid, {
          title: 'ANTREAN DIBERSIHKAN',
          body: `Antrean dibatalkan untuk +${target}: ${count} item.`,
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return;
      }
      const activePhones = Array.from(
        new Set(
          store
            .getQueueItems()
            .filter((q) => q.status !== 'SUCCESS' && q.status !== 'FAILED')
            .map((q) => q.waPhone),
        ),
      );
      let total = 0;
      for (const p of activePhones) {
        total += cancelUserQueue(p);
      }
      await sendButtons(waJid, {
        title: 'ANTREAN DIBERSIHKAN',
        body: `Berhasil membersihkan ${total} item antrean aktif.`,
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return;
    }

    if (cmd === '.stats') {
      const snap = store.getDashboardSnapshot();
      const vips = store.listVips().length;
      const banned = store.listBanned().length;
      const settings = store.getSettings();
      await sendButtons(waJid, {
        title: 'BAXDEV OWNER STATS',
        body: [
          '┌─❖ STATISTIK SERVER',
          `│ Status WA   : ${snap.session.status}`,
          `│ Mode Bot    : ${(settings.botMode || 'public').toUpperCase()}`,
          `│ Limit Free  : ${settings.freeDailyLimit ?? 10} musik/hari`,
          `│ Total User  : ${snap.stats.totalUsers}`,
          `│ User VIP    : ${vips}`,
          `│ Diblokir    : ${banned}`,
          `│ Antrean     : ${snap.stats.activeQueueCount} aktif`,
          `│ Upload OK   : ${snap.stats.successUploads} / ${snap.stats.totalUploads}`,
          `│ Library     : ${snap.stats.libraryCount} musik`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.stats', text: 'Refresh Stats' },
          { id: '.mode', text: 'Ubah Mode' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }

    if (cmd === '.logs') {
      const limit = Math.min(20, Math.max(1, Number.parseInt(restParts[0] || '10', 10) || 10));
      const logs = store.getLogs(limit);
      await sendButtons(waJid, {
        title: `LOG TERBARU (${logs.length})`,
        body:
          logs.length === 0
            ? 'Log aktivitas masih kosong.'
            : [
                `┌─❖ LOG TERBARU (${logs.length})`,
                ...logs.map((l) => `│ [${l.level}] ${l.category}: ${l.message.slice(0, 70)}`),
                '└─────────────────────',
              ].join('\n'),
        buttons: [
          { id: '.logs', text: 'Refresh Log' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }

    if (cmd === '.mode') {
      const modeArg = (restParts[0] || '').toLowerCase() as BotMode;
      if (modeArg !== 'public' && modeArg !== 'vip' && modeArg !== 'owner') {
        const currentMode = (store.getSettings().botMode || 'public').toUpperCase();
        await sendButtons(waJid, {
          title: 'PILIH MODE BOT',
          subtitle: `Mode Aktif: ${currentMode}`,
          body: [
            '┌─❖ MODE AKSES BOT',
            '│ ▸ PUBLIC : Semua user (Free 10/hari + VIP)',
            '│ ▸ VIP    : Khusus VIP & Owner',
            '│ ▸ OWNER  : Maintenance (Owner saja)',
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.mode public', text: 'Mode PUBLIC' },
            { id: '.mode vip', text: 'Mode VIP Only' },
            { id: '.mode owner', text: 'Mode OWNER Only' },
          ],
        });
        return;
      }
      store.setBotMode(modeArg);
      store.addLog('INFO', 'OWNER_MODE', `Owner switched bot mode to ${modeArg}`);
      await sendButtons(waJid, {
        title: 'MODE BOT DIPERBARUI',
        body: `Mode bot berhasil diubah ke ${modeArg.toUpperCase()}.`,
        buttons: [
          { id: '.stats', text: 'Stats Owner' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }

    if (cmd === '.setdesc') {
      const desc = rawText.replace(/^\.setdesc\b/i, '').trim();
      if (!desc) {
        await sendButtons(waJid, {
          title: 'DESKRIPSI UPLOAD ROBLOX',
          body: `Saat ini: ${store.getSettings().robloxDescription}\n\nUntuk mengubah, ketik:\n.setdesc <teks deskripsi baru>`,
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return;
      }
      store.updateSettings({ robloxDescription: desc.slice(0, 256) });
      store.addLog('INFO', 'OWNER_CONFIG', 'Owner updated Roblox upload description');
      await sendButtons(waJid, {
        title: 'DESKRIPSI DIPERBARUI',
        body: `Deskripsi upload Roblox baru:\n${desc.slice(0, 256)}`,
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return;
    }

    if (cmd === '.broadcast') {
      const msgBody = rawText.replace(/^\.broadcast\b/i, '').trim();
      if (!msgBody) {
        await sendButtons(waJid, {
          title: 'BROADCAST PENGUMUMAN',
          body: 'Kirim pesan broadcast ke semua user dengan format:\n.broadcast <isi pengumuman>',
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return;
      }
      const recipients = Array.from(
        new Set([
          ...store.listUsers().map((u) => u.waPhone),
          ...store.listVips().map((v) => v.waPhone),
        ]),
      ).filter((p) => p && p !== OWNER_PHONE);

      if (recipients.length === 0) {
        await sendText(waJid, 'Belum ada user tujuan untuk broadcast.');
        return;
      }

      await sendText(waJid, `Mengirim broadcast ke ${recipients.length} user...`);
      let sentOk = 0;
      const formattedBroadcast = [
        '┌─❖ PENGUMUMAN BAXDEV BOT',
        msgBody,
        '└─────────────────────',
      ].join('\n');

      for (const phone of recipients) {
        try {
          await sendText(`${phone}@s.whatsapp.net`, formattedBroadcast);
          sentOk += 1;
          await new Promise((r) => setTimeout(r, 250));
        } catch {
          // skip failed recipient
        }
      }
      store.addLog('INFO', 'OWNER_BROADCAST', `Broadcast delivered to ${sentOk}/${recipients.length} users`);
      await sendButtons(waJid, {
        title: 'BROADCAST SELESAI',
        body: `Terkirim ke ${sentOk}/${recipients.length} user.`,
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return;
    }
  }

  if (cmd === '.roblox') {
    if (restParts.length < 2) {
      await sendButtons(waJid, {
        title: 'TAUTKAN AKUN ROBLOX',
        body: [
          '┌─❖ TAUTKAN AKUN ROBLOX',
          '│ ▸ .roblox <username/id> <API_KEY>',
          '│    ↳ Contoh: .roblox BamaWardhana rbx_...',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.robloxinfo', text: 'Cek Profil' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }

    const usernameOrId = restParts[0];
    const apiKey = restParts.slice(1).join(' ').trim();

    await sendText(waJid, 'Memverifikasi akun Roblox dan izin API Key...');
    try {
      const profile = await resolveRobloxUser(usernameOrId);
      const validation = await validateRobloxApiKey(apiKey);
      if (!validation.valid) {
        await sendText(
          waJid,
          `Validasi Roblox API Key gagal.\nDetail: ${validation.detail}\nPastikan API Key aktif dan memiliki izin Assets Read & Write.`,
        );
        return;
      }

      const now = new Date().toISOString();
      const masked = maskApiKey(apiKey);
      store.upsertUser({
        id: `wa_${waPhone}`,
        ownerId: store.getSettings().ownerId,
        waPhone,
        robloxUserId: profile.id,
        robloxUsername: profile.name,
        robloxDisplayName: profile.displayName,
        robloxAvatarUrl: profile.avatarUrl,
        encryptedApiKey: encryptSecret(apiKey),
        keyMasked: masked,
        scopesVerified: validation.canRead && validation.canWrite,
        validationDetail: validation.detail,
        status: 'active',
        createdAt: store.getUserByPhone(waPhone)?.createdAt || now,
        updatedAt: now,
      });

      const avatarBuf = await fetchSafeImageBuffer(profile.avatarUrl);
      store.addLog('INFO', 'WHATSAPP_ROBLOX', `Linked WA ${waPhone} to Roblox ${profile.name} (${profile.id})`);
      await sendButtons(waJid, {
        title: 'AKUN ROBLOX TERTAUT',
        subtitle: `${profile.displayName} (@${profile.name})`,
        imageBuffer: avatarBuf,
        body: [
          '┌─❖ AKUN ROBLOX TERTAUT',
          `│ Username     : @${profile.name}`,
          `│ Display Name : ${profile.displayName}`,
          `│ User ID      : ${profile.id}`,
          `│ API Key      : ${masked} (terenkripsi)`,
          `│ Validasi     : ${validation.detail}`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.upload', text: 'Upload Musik' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
    } catch (err) {
      await sendText(
        waJid,
        `Gagal menghubungkan akun Roblox: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
      );
    }
    return;
  }

  if (cmd === '.robloxinfo') {
    const user = store.getUserByPhone(waPhone);
    if (!user) {
      await sendButtons(waJid, {
        title: 'PROFIL ROBLOX',
        body: 'Belum ada akun Roblox tertaut. Gunakan .roblox <username> <API_KEY>.',
        buttons: [
          { id: '.roblox', text: 'Cara Tautkan' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }
    const avatarBuf = await fetchSafeImageBuffer(user.robloxAvatarUrl);
    await sendButtons(waJid, {
      title: 'PROFIL ROBLOX TERTAUT',
      subtitle: `${user.robloxDisplayName} (@${user.robloxUsername})`,
      imageBuffer: avatarBuf,
      body: [
        '┌─❖ PROFIL ROBLOX TERTAUT',
        `│ Username     : @${user.robloxUsername}`,
        `│ Display Name : ${user.robloxDisplayName}`,
        `│ User ID      : ${user.robloxUserId}`,
        `│ API Key      : ${user.keyMasked}`,
        `│ Status       : ${user.status.toUpperCase()}`,
        `│ Validasi     : ${user.validationDetail}`,
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.upload', text: 'Upload Musik' },
        { id: '.robloxremove', text: 'Hapus Akun' },
        { id: '.menu', text: 'Menu Utama' },
      ],
    });
    return;
  }

  if (cmd === '.robloxremove') {
    const removed = store.removeUser(waPhone);
    await sendButtons(waJid, {
      title: 'KREDENSIAL ROBLOX',
      body: removed
        ? 'Kredensial Roblox Anda telah dihapus dari sistem.'
        : 'Tidak ada akun Roblox yang tertaut dengan nomor Anda.',
      buttons: [{ id: '.menu', text: 'Menu Utama' }],
    });
    return;
  }

  if (cmd === '.upload') {
    const user = store.getUserByPhone(waPhone);
    if (!user || user.status !== 'active') {
      await sendButtons(waJid, {
        title: 'AKUN ROBLOX BELUM TERTAUT',
        body: 'Silakan tautkan akun Roblox terlebih dahulu dengan .roblox <username> <API_KEY>.',
        buttons: [
          { id: '.roblox', text: 'Cara Tautkan' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }

    if (store.getActiveBatchForUser(waPhone).length > 0) {
      await sendButtons(waJid, {
        title: 'ANTREAN MASIH BERJALAN',
        body: 'Anda masih memiliki batch upload yang sedang berjalan.',
        buttons: [
          { id: '.queue', text: 'Cek Antrean' },
          { id: '.cancel', text: 'Batalkan' },
        ],
      });
      return;
    }

    const quota = store.getQuotaStatus(waPhone);
    if (!quota.unlimited && quota.remaining <= 0) {
      await sendButtons(waJid, {
        title: 'KUOTA HARIAN HABIS',
        body: [
          '┌─❖ KUOTA HARIAN HABIS',
          `│ Batas Free Plan (${quota.limit} musik/hari) sudah terpakai.`,
          '│ Kuota direset otomatis pukul 00:00 WIB.',
          `│ Hubungi Owner (+${OWNER_PHONE}) untuk upgrade VIP Unlimited.`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.limit', text: 'Cek Kuota' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }

    const urls = extractUrls(rawText);
    const maxLinks = store.getSettings().maxLinksPerBatch || 20;
    if (urls.length === 0) {
      await sendButtons(waJid, {
        title: 'UPLOAD MUSIK KE ROBLOX',
        body: [
          '┌─❖ CARA UPLOAD MUSIK',
          '│ ▸ .upload <link1> <link2> ... (maks 20 link)',
          '│    ↳ Contoh: .upload https://youtu.be/... https://www.tiktok.com/...',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.limit', text: 'Cek Kuota' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }

    const validTracks: PendingTrackDraft[] = [];
    const rejected: string[] = [];

    for (const u of urls.slice(0, maxLinks)) {
      const check = validatePlatformMediaUrl(u);
      if (!check.valid) {
        rejected.push(`${u} (${check.reason})`);
        continue;
      }
      validTracks.push({
        index: validTracks.length + 1,
        sourceUrl: check.url,
        platform: check.platform,
        title: `${check.platform === 'youtube' ? 'YouTube' : 'TikTok'} Track ${validTracks.length + 1}`,
        speed: store.getSettings().defaultSpeed,
      });
    }

    if (validTracks.length === 0) {
      await sendText(waJid, `Tidak ada URL valid:\n${rejected.join('\n')}`);
      return;
    }

    if (!quota.unlimited && validTracks.length > quota.remaining) {
      await sendButtons(waJid, {
        title: 'KUOTA TIDAK MENCUKUPI',
        body: [
          '┌─❖ KUOTA TIDAK MENCUKUPI',
          `│ Link dikirim : ${validTracks.length} lagu`,
          `│ Sisa kuota   : ${quota.remaining}/${quota.limit} lagu hari ini`,
          '│ Kurangi jumlah link atau hubungi Owner untuk VIP Unlimited.',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.limit', text: 'Cek Kuota' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }

    await sendText(waJid, `Mengambil judul untuk ${validTracks.length} link...`);

    await Promise.all(
      validTracks.map(async (track) => {
        try {
          if (track.platform === 'youtube') {
            const info = await resolveYoutubeAudio(track.sourceUrl);
            track.title = info.title;
            track.resolvedAudioUrl = info.audioUrl;
          } else {
            const info = await resolveTikTokAudio(track.sourceUrl);
            track.title = info.title;
            track.resolvedAudioUrl = info.audioUrl;
          }
        } catch (err) {
          track.metadataError = err instanceof Error ? err.message : 'metadata unavailable';
        }
      }),
    );

    const draft: PendingBatchSession = {
      batchId: `draft_${crypto.randomUUID().slice(0, 8)}`,
      waPhone,
      waJid,
      ownerId: user.ownerId,
      tracks: validTracks,
      mode: 'select_mode',
      currentTrackIdx: 0,
      createdAt: new Date().toISOString(),
    };

    store.setPendingBatch(waPhone, draft);
    const notice = rejected.length > 0 ? `Link dilewati:\n${rejected.join('\n')}` : undefined;
    await sendButtons(waJid, buildSpeedMenuOptions(draft, notice));
    return;
  }

  if (cmd === '.queue') {
    const active = store.getActiveBatchForUser(waPhone);
    if (active.length === 0) {
      await sendButtons(waJid, {
        title: 'ANTREAN UPLOAD',
        body: 'Tidak ada antrean upload aktif untuk nomor Anda.',
        buttons: [
          { id: '.history', text: 'Riwayat' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return;
    }
    await sendButtons(waJid, {
      title: `ANTREAN UPLOAD AKTIF (${active.length})`,
      body: [
        `┌─❖ ANTREAN AKTIF (${active.length})`,
        ...active.map((q, i) => `│ ${i + 1}. ${q.title} (${q.speed}) · ${q.status}`),
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.queue', text: 'Refresh' },
        { id: '.cancel', text: 'Batalkan' },
        { id: '.menu', text: 'Menu Utama' },
      ],
    });
    return;
  }

  if (cmd === '.cancel') {
    let clearedDraft = false;
    if (store.getPendingBatch(waPhone)) {
      store.clearPendingBatch(waPhone);
      clearedDraft = true;
    }
    const cancelledCount = cancelUserQueue(waPhone);
    await sendButtons(waJid, {
      title: 'PEMBATALAN ANTREAN',
      body:
        clearedDraft || cancelledCount > 0
          ? `Berhasil membatalkan draft (${clearedDraft ? 1 : 0}) dan antrean aktif (${cancelledCount}).`
          : 'Tidak ada antrean atau draft aktif untuk dibatalkan.',
      buttons: [{ id: '.menu', text: 'Menu Utama' }],
    });
    return;
  }

  if (cmd === '.history') {
    const history = store.getHistory(waPhone).slice(0, 15);
    if (history.length === 0) {
      await sendButtons(waJid, {
        title: 'RIWAYAT UPLOAD',
        body: 'Riwayat upload Anda masih kosong.',
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return;
    }
    await sendButtons(waJid, {
      title: 'RIWAYAT UPLOAD ANDA',
      body: [
        '┌─❖ RIWAYAT UPLOAD TERBARU',
        ...history.map((h, i) =>
          h.status === 'SUCCESS'
            ? `│ ${i + 1}. ${h.title} (${h.speed}) ➔ ${h.assetId}`
            : `│ ${i + 1}. ${h.title} (${h.speed}) ➔ FAILED (${h.error || 'Error'})`,
        ),
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.library', text: 'Library' },
        { id: '.menu', text: 'Menu Utama' },
      ],
    });
    return;
  }

  if (cmd === '.library') {
    const lib = store.getLibrary(waPhone);
    if (lib.length === 0) {
      await sendButtons(waJid, {
        title: 'BAXDEV MUSIC LIBRARY',
        body: 'Library musik Anda masih kosong.',
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return;
    }

    const txtLines = lib.map((item) => `${item.title} = ${item.assetId} | speed ${item.speed}`);
    if (restParts[0]?.toLowerCase() === 'txt') {
      await sendDocument(
        waJid,
        Buffer.from(txtLines.join('\n'), 'utf8'),
        `baxdev-library-${waPhone}.txt`,
        'text/plain',
        `BAXDEV Library (${lib.length} audio)`,
      );
      return;
    }

    const preview = txtLines.slice(0, 20).map((l) => `│ ${l}`);
    await sendButtons(waJid, {
      title: `BAXDEV LIBRARY (${lib.length})`,
      body: [
        `┌─❖ BAXDEV MUSIC LIBRARY (${lib.length})`,
        ...preview,
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.library txt', text: 'Unduh File TXT' },
        { id: '.history', text: 'Riwayat' },
        { id: '.menu', text: 'Menu Utama' },
      ],
    });
    return;
  }

  if (cmd === '.s' || cmd === '.sticker') {
    if (!sendSticker) {
      await sendText(waJid, 'Pengirim stiker tidak tersedia saat ini.');
      return;
    }
    try {
      const imageBuffer = getImageBuffer ? await getImageBuffer() : null;
      if (!imageBuffer || imageBuffer.length === 0) {
        await sendButtons(waJid, {
          title: 'BUAT STIKER (.s)',
          body: [
            '┌─❖ BUAT STIKER (.s)',
            '│ ▸ Kirim foto dengan caption .s',
            '│ ▸ Atau balas (reply) foto lalu ketik .s',
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return;
      }
      const stickerWebp = await createWhatsappSticker(imageBuffer, 'baxdev bot');
      await sendSticker(waJid, stickerWebp);
      store.addLog('INFO', 'WA_STICKER', `Created .s sticker for +${waPhone}`);
    } catch (err) {
      await sendText(
        waJid,
        `Gagal membuat stiker: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
      );
    }
    return;
  }

  if (cmd === '.brat') {
    if (!sendSticker) {
      await sendText(waJid, 'Pengirim stiker tidak tersedia saat ini.');
      return;
    }
    const bratText = rawText.replace(/^\.brat\b/i, '').trim();
    if (!bratText) {
      await sendButtons(waJid, {
        title: 'STIKER BRAT (.brat)',
        body: [
          '┌─❖ STIKER BRAT',
          '│ ▸ .brat <teks>',
          '│    ↳ Contoh: .brat baxdev bot',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const resp = await fetch(
        `https://api.theresav.eu/api/maker/brat?text=${encodeURIComponent(bratText)}`,
        {
          method: 'GET',
          headers: { accept: 'image/*,*/*' },
          signal: controller.signal,
        },
      );
      if (!resp.ok) {
        throw new Error(`API brat mengembalikan HTTP ${resp.status}`);
      }
      const imgBuf = Buffer.from(await resp.arrayBuffer());
      if (imgBuf.length < 100) {
        throw new Error('Gambar brat kosong atau tidak valid');
      }
      const stickerWebp = await createWhatsappSticker(imgBuf, 'baxdev bot');
      await sendSticker(waJid, stickerWebp);
      store.addLog('INFO', 'WA_BRAT', `Created .brat sticker "${bratText.slice(0, 40)}" for +${waPhone}`);
    } catch (err) {
      await sendText(
        waJid,
        `Gagal membuat stiker brat: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
      );
    } finally {
      clearTimeout(timer);
    }
    return;
  }

  if (cmd === '.bypass') {
    const rawTarget = restParts.join(' ').trim();
    if (!rawTarget) {
      await sendButtons(waJid, {
        title: 'BYPASS DELTA LINK',
        body: [
          '┌─❖ BYPASS DELTA LINK',
          '│ ▸ .bypass <url>',
          '│    ↳ Contoh: .bypass https://gateway.platoboost.com/...',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return;
    }

    let safeUrl: string;
    try {
      safeUrl = validateExternalDownloadUrl(rawTarget);
    } catch (err) {
      await sendText(
        waJid,
        `URL tidak valid: ${err instanceof Error ? err.message : 'format URL salah'}`,
      );
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    try {
      const apiKey = store.getTheresavApiKey();
      const resp = await fetch(
        `https://api.theresav.eu/api/bypass/delta?url=${encodeURIComponent(safeUrl)}`,
        {
          method: 'GET',
          headers: {
            'x-apikey': apiKey,
            accept: 'application/json',
          },
          signal: controller.signal,
        },
      );

      const rawBody = await resp.text();
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        // non-JSON response
      }

      if (!resp.ok && !parsed) {
        throw new Error(`API bypass mengembalikan HTTP ${resp.status}`);
      }

      if (parsed) {
        const errMsg = parsed.error || parsed.message;
        const dataObj =
          parsed.data && typeof parsed.data === 'object'
            ? (parsed.data as Record<string, unknown>)
            : null;
        const resultVal =
          parsed.result ??
          parsed.key ??
          parsed.url ??
          parsed.link ??
          (typeof parsed.data === 'string'
            ? parsed.data
            : dataObj?.result ?? dataObj?.key ?? dataObj?.url ?? dataObj?.link);

        if (parsed.status === false && !resultVal) {
          await sendButtons(waJid, {
            title: 'BAXDEV BYPASS GAGAL',
            body: [
              '┌─❖ BYPASS GAGAL',
              `│ Target : ${safeUrl}`,
              `│ Alasan : ${String(errMsg || 'Gagal memproses link')}`,
              '└─────────────────────',
            ].join('\n'),
            buttons: [{ id: '.menu', text: 'Menu Utama' }],
          });
          return;
        }

        const timeTaken = parsed.time_taken ? `\n│ Waktu  : ${String(parsed.time_taken)}` : '';
        const outputText =
          typeof resultVal === 'string'
            ? resultVal
            : resultVal
              ? JSON.stringify(resultVal, null, 2)
              : rawBody.slice(0, 500);

        await sendButtons(waJid, {
          title: 'BAXDEV BYPASS DELTA',
          body: [
            '┌─❖ BYPASS DELTA',
            `│ Target : ${safeUrl}`,
            `│ Hasil  : ${outputText}${timeTaken}`,
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        store.addLog('INFO', 'WA_BYPASS', `Bypassed link for +${waPhone}`);
        return;
      }

      await sendButtons(waJid, {
        title: 'BAXDEV BYPASS DELTA',
        body: [
          '┌─❖ BYPASS DELTA',
          `│ Target : ${safeUrl}`,
          `│ Hasil  : ${rawBody.slice(0, 600)}`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      store.addLog('INFO', 'WA_BYPASS', `Bypassed link for +${waPhone}`);
    } catch (err) {
      await sendText(
        waJid,
        `Gagal melakukan bypass: ${err instanceof Error ? err.message : 'kesalahan jaringan'}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
