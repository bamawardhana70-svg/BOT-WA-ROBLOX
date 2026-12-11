import crypto from 'node:crypto';
import os from 'node:os';
import sharp from 'sharp';
import {
  applyAudioEffectFilter,
  convertBufferToVoiceNoteOgg,
  downloadToTempFile,
  extractMp3FromBuffer,
  type AudioEffectType,
} from '../audio/ffmpeg.js';
import { OWNER_PHONE, normalizeWaPhone, store } from '../database/store.js';
import {
  downloadExternalMediaBuffer,
  resolveTikTokAudio,
  resolveTikTokMedia,
} from '../downloader/tiktok.js';
import { resolveYoutubeAudio, searchYoutubeUnderMaxDuration } from '../downloader/youtube.js';
import { enhanceImageToHd } from '../media/hd.js';
import {
  convertImageToMesh,
  convertObjTextToRobloxMesh,
  looksLikeWavefrontObjText,
} from '../media/mesh.js';
import {
  buildNativeAudioStickerPayload,
  DEFAULT_AUDIO_STICKER_MAX_SEC,
  isVideoOrAnimatedContainer,
  type AudioStickerDurationMode,
  type NativeAudioStickerPayload,
} from '../media/audioStickerNative.js';
import {
  animatedStickerToMp4Buffer,
  createMemeSticker,
  createQuoteChatSticker,
  createWhatsappSticker,
  stickerToPngBuffer,
  videoHasAudio,
} from '../media/sticker.js';
import { cancelUserQueue, enqueueUploadBatch } from '../queue/worker.js';
import {
  pollRobloxOperation,
  resolveRobloxUser,
  uploadImageToRoblox,
  uploadMeshToRoblox,
  validateRobloxApiKey,
} from '../roblox/api.js';
import { validateExternalDownloadUrl, validatePlatformMediaUrl } from '../security/authMiddleware.js';
import { decryptSecret, encryptSecret, maskApiKey } from '../security/encryption.js';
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
  mentions?: string[];
  listButton?: {
    title: string;
    sections: ListSection[];
  };
  buttons?: QuickReplyButton[];
}

export interface GroupParticipantInfo {
  id: string;
  phoneNumber?: string;
  lid?: string;
  admin: string | null;
}

export interface GroupMetadataInfo {
  subject: string;
  owner?: string;
  desc?: string;
  announce?: boolean;
  participants: GroupParticipantInfo[];
}

export type SendWaText = (jid: string, text: string, customImageBuffer?: Buffer) => Promise<void>;
export type SendWaPlainText = (jid: string, text: string) => Promise<void>;
export type SendWaButtons = (jid: string, options: SendButtonsOptions) => Promise<void>;
export type SendWaSticker = (jid: string, stickerBuffer: Buffer, isAnimated?: boolean) => Promise<void>;
export type SendWaAudioSticker = (jid: string, payload: NativeAudioStickerPayload) => Promise<void>;
export type SendWaImage = (jid: string, imageBuffer: Buffer, caption?: string) => Promise<void>;
export type SendWaVideo = (jid: string, videoBuffer: Buffer, caption?: string) => Promise<void>;
export type SendWaAudio = (
  jid: string,
  audioBuffer: Buffer,
  mimetype?: string,
  fileName?: string,
  ptt?: boolean,
) => Promise<void>;
export type GetWaImageBuffer = () => Promise<Buffer | null>;
export type GetWaVideoBuffer = () => Promise<Buffer | null>;
export type GetWaAudioBuffer = () => Promise<Buffer | null>;
export type GetWaStickerBuffer = () => Promise<Buffer | null>;
export interface ShareMediaResult {
  kind: 'image' | 'video' | 'audio' | 'sticker' | 'document';
  buffer: Buffer;
  mimetype: string;
  caption?: string;
  fileName?: string;
  ptt?: boolean;
  isAnimated?: boolean;
}
export type GetShareMedia = () => Promise<ShareMediaResult | null>;
export interface JoinedGroupInfo {
  id: string;
  subject: string;
  announce?: boolean;
}
export type ListJoinedGroups = () => Promise<JoinedGroupInfo[]>;
export interface ViewOnceMediaResult {
  kind: 'image' | 'video' | 'audio' | 'document';
  buffer: Buffer;
  mimetype: string;
  caption?: string;
  fileName?: string;
  isViewOnce: boolean;
  ptt?: boolean;
}
export type GetViewOnceMedia = () => Promise<ViewOnceMediaResult | null>;
export type SendWaDocument = (
  jid: string,
  buffer: Buffer,
  filename: string,
  mimetype: string,
  caption?: string,
) => Promise<void>;
export type GetGroupMetadata = () => Promise<GroupMetadataInfo | null>;
export type KickGroupParticipants = (jids: string[]) => Promise<void>;
export type GroupParticipantsAction = (
  action: 'add' | 'remove' | 'promote' | 'demote',
  jids: string[],
) => Promise<void>;
export type GroupSettingUpdate = (setting: 'announcement' | 'not_announcement') => Promise<void>;
export type GetGroupInviteCode = () => Promise<string>;
export type RevokeGroupInviteCode = () => Promise<string>;
export type SendHidetag = (jid: string, text: string, mentions: string[]) => Promise<void>;
export type CommandOutcome = 'success' | 'failed' | 'deferred';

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
  '.jpm',
  '.setdesc',
  '.mode',
]);

export const DOT_COMMANDS = new Set([
  '.start',
  '.menu',
  '.help',
  '.ping',
  '.server',
  '.owner',
  '.calc',
  '.hitung',
  '.roblox',
  '.robloxinfo',
  '.robloxremove',
  '.upload',
  '.obj',
  '.uploadobj',
  '.img',
  '.mesh',
  '.meshobj',
  '.meshtexture',
  '.meshupload',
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
  '.stiker',
  '.sa',
  '.stikeraudio',
  '.smeme',
  '.qc',
  '.toimg',
  '.toimage',
  '.tomp4',
  '.togif',
  '.tomp3',
  '.vn',
  '.toptt',
  '.bass',
  '.bassboost',
  '.nightcore',
  '.slow',
  '.reverb',
  '.rvo',
  '.vo',
  '.brat',
  '.tt',
  '.tiktok',
  '.ttmp3',
  '.tiktokmp3',
  '.yt',
  '.ytmp3',
  '.ytdl',
  '.hd',
  '.hddoc',
  '.kick',
  '.hidetag',
  '.tagall',
  '.infogc',
  '.group',
  '.gc',
  '.promote',
  '.demote',
  '.add',
  '.linkgc',
  '.revoke',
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
    : `${quota.used}/${quota.limit} (${quota.remaining} tersisa)`;

  const robloxText = user
    ? `@${user.robloxUsername} (${user.robloxUserId})`
    : 'Belum tertaut';

  const bodyLines = [
    '╭━━━━━━━━━━━━━━━━━━━━╮',
    '    ✦ *BAXDEV BOT* ✦',
    '  _Roblox Studio & WA Suite_',
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    '',
    '╭─「 *PROFIL PENGGUNA* 」',
    `│ • Nomor  : +${waPhone}`,
    `│ • Paket  : *${planLabel}*`,
    `│ • Kuota  : ${quotaText}`,
    `│ • Roblox : ${robloxText}`,
    `│ • Mode   : ${modeLabel}`,
    '╰────────────────────',
    '',
    '╭─「 *ROBLOX STUDIO* 」',
    '│ ▸ *.roblox* `<user/id> <apikey>` — Tautkan akun',
    '│ ▸ *.robloxinfo* · *.robloxremove* — Profil & hapus key',
    '│ ▸ *.upload* `<link / judul>` — Upload musik (judul < 7 mnt)',
    '│ ▸ *.obj* `[nama]` — Upload mesh file/teks .OBJ ke Roblox',
    '│ ▸ *.img* `[decal] [nama]` — Upload foto ke Roblox',
    '│ ▸ *.mesh* `[tipis] [halus] [upload]` — Cutout 3D mesh',
    '│ ▸ *.queue* · *.cancel* — Cek / batalkan antrean',
    '╰────────────────────',
    '',
    '╭─「 *LIBRARY & KUOTA* 」',
    '│ ▸ *.limit* · *.cekvip* — Cek status VIP & kuota',
    '│ ▸ *.history* · *.library* — Riwayat & Asset ID',
    '│ ▸ *.library txt* — Ekspor seluruh Asset ID (.txt)',
    '╰────────────────────',
    '',
    '╭─「 *STIKER, HD & VIEW ONCE* 」',
    '│ ▸ *.hd* · *.hd doc* — Tingkatkan foto jadi HD (foto/dokumen)',
    '│ ▸ *.s* · *.smeme* `<atas|bawah>` — Stiker & meme',
    '│ ▸ *.sa* `[full|30] [link tiktok]` — Stiker bersuara',
    '│ ▸ *.qc* `<teks>` · *.brat* `<teks>` — Stiker quote & brat',
    '│ ▸ *.toimg* · *.tomp4* — Ubah stiker ke PNG / MP4',
    '│ ▸ *.rvo* · *.vo* — Buka media 1x lihat (View Once)',
    '╰────────────────────',
    '',
    '╭─「 *DOWNLOADER & AUDIO FX* 」',
    '│ ▸ *.tt* `<link>` · *.ttmp3* `<link>` — Video/MP3 TikTok',
    '│ ▸ *.ytmp3* `<link>` — Download MP3 YouTube',
    '│ ▸ *.tomp3* · *.vn* — Ekstrak MP3 / buat Voice Note',
    '│ ▸ *.bass* · *.nightcore* · *.slow* — Efek audio FFmpeg',
    '╰────────────────────',
    '',
    '╭─「 *GRUP & UTILITAS* 」',
    '│ ▸ *.infogc* · *.linkgc* · *.revoke* — Info & link grup',
    '│ ▸ *.tagall* · *.hidetag* `<teks>` — Mention member',
    '│ ▸ *.group* `<open|close>` — Buka / kunci chat grup',
    '│ ▸ *.add* · *.kick* · *.promote* · *.demote* — Kelola member',
    '│ ▸ *.calc* `<rumus>` — Kalkulator cepat',
    '│ ▸ *.ping* · *.server* · *.owner* — Status & kontak',
    '╰────────────────────',
  ];

  if (isOwner) {
    bodyLines.push(
      '',
      '╭─「 *OWNER PANEL* 」',
      '│ ▸ *.jpm* `[teks]` — Share pesan/foto reply ke *SEMUA GRUP*',
      '│ ▸ *.broadcast* `<pesan>` — Kirim ke semua user tertaut',
      '│ ▸ *.addvip* `<no> [hari]` · *.delvip* · *.listvip* — Kelola VIP',
      '│ ▸ *.setlimit* `<angka>` · *.resetlimit* `<no>` — Atur kuota',
      '│ ▸ *.ban* · *.unban* · *.listban* — Moderasi akses user',
      '│ ▸ *.listuser* · *.deluser* · *.clearqueue* — Kelola data',
      '│ ▸ *.mode* `<public|vip|owner>` · *.setdesc* — Konfigurasi',
      '│ ▸ *.stats* · *.logs* `[jml]` — Statistik & log server',
      '╰────────────────────',
    );
  } else {
    bodyLines.push(
      '',
      `_Free Plan: ${quota.limit} upload/hari · Reset 00:00 WIB_`,
      `_Upgrade VIP Unlimited: wa.me/${OWNER_PHONE}_`,
    );
  }

  const sections: ListSection[] = [
    {
      title: 'ROBLOX STUDIO',
      rows: [
        { id: '.obj', title: 'Upload Mesh OBJ (.obj)', description: 'Upload file atau teks Wavefront .OBJ ke Roblox Mesh' },
        { id: '.upload', title: 'Upload Musik (.upload)', description: 'Upload via link YT/TT atau judul lagu (< 7 menit)' },
        { id: '.img', title: 'Upload Image Roblox (.img)', description: 'Kirim / reply foto untuk upload Image / Decal' },
        { id: '.mesh', title: 'Cutout 3D Mesh (.mesh)', description: 'Ekstrusi siluet gambar + OBJ / Texture / Upload' },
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
        { id: '.history', title: 'Riwayat Upload (.history)', description: '15 riwayat upload terbaru' },
        { id: '.library', title: 'Lihat Library (.library)', description: 'Daftar Asset ID yang tersimpan' },
        { id: '.library txt', title: 'Ekspor Library TXT', description: 'Unduh file TXT seluruh Asset ID' },
      ],
    },
    {
      title: 'STIKER, HD & VIEW ONCE',
      rows: [
        { id: '.hd', title: 'Enhance Gambar HD (.hd)', description: 'Kirim / reply foto jadi HD (.hd doc untuk dokumen)' },
        { id: '.s', title: 'Stiker Foto (.s)', description: 'Foto caption .s atau reply foto jadi stiker' },
        { id: '.sa', title: 'Audio Sticker (.sa)', description: 'Stiker bersuara: link TikTok, MP4, atau foto+audio' },
        { id: '.smeme', title: 'Stiker Meme (.smeme)', description: 'Tambahkan teks atas|bawah ke foto/stiker' },
        { id: '.qc', title: 'Quote Chat Sticker (.qc)', description: 'Buat stiker gelembung chat gelap' },
        { id: '.brat', title: 'Stiker Brat (.brat)', description: 'Ubah teks menjadi stiker brat' },
        { id: '.toimg', title: 'Stiker ke PNG (.toimg)', description: 'Ubah stiker kembali jadi gambar PNG' },
        { id: '.tomp4', title: 'Stiker ke Video (.tomp4)', description: 'Ubah stiker animasi menjadi video MP4' },
        { id: '.rvo', title: 'Buka View Once (.rvo)', description: 'Ambil foto, video, atau VN sekali lihat' },
      ],
    },
    {
      title: 'DOWNLOADER & AUDIO FX',
      rows: [
        { id: '.tt', title: 'Download Video TikTok (.tt)', description: 'Unduh video TikTok tanpa watermark' },
        { id: '.ttmp3', title: 'Download Audio TikTok (.ttmp3)', description: 'Unduh audio/MP3 dari link TikTok' },
        { id: '.ytmp3', title: 'Download YouTube MP3 (.ytmp3)', description: 'Unduh audio/MP3 dari link YouTube' },
        { id: '.tomp3', title: 'Video ke MP3 (.tomp3)', description: 'Ekstrak audio MP3 dari video atau VN' },
        { id: '.vn', title: 'Ubah ke Voice Note (.vn)', description: 'Konversi audio/video jadi Voice Note (PTT)' },
        { id: '.bass', title: 'Efek Bass Boost (.bass)', description: 'Tingkatkan bass pada audio/VN/video' },
        { id: '.nightcore', title: 'Efek Nightcore (.nightcore)', description: 'Percepat tempo & naikkan pitch audio' },
        { id: '.slow', title: 'Efek Slowed Reverb (.slow)', description: 'Perlambat audio + efek gema reverb' },
      ],
    },
    {
      title: 'GRUP & UTILITAS',
      rows: [
        { id: '.infogc', title: 'Info Grup (.infogc)', description: 'Lihat detail anggota, admin & deskripsi grup' },
        { id: '.tagall', title: 'Tag Semua Member (.tagall)', description: 'Mention terlihat semua anggota grup (Admin)' },
        { id: '.hidetag', title: 'Hidetag Grup (.hidetag)', description: 'Tag semua member secara tersembunyi (Admin)' },
        { id: '.group', title: 'Buka/Tutup Grup (.group)', description: 'Atur izin chat grup open / close (Admin)' },
        { id: '.linkgc', title: 'Link Grup (.linkgc)', description: 'Ambil tautan undangan grup (Admin)' },
        { id: '.kick', title: 'Kick Member (.kick)', description: 'Keluarkan anggota dari grup (Admin)' },
        { id: '.calc', title: 'Kalkulator (.calc)', description: 'Hitung ekspresi matematika cepat' },
        { id: '.ping', title: 'Cek Ping (.ping)', description: 'Uji kecepatan respons bot' },
        { id: '.server', title: 'Status Server (.server)', description: 'Cek uptime bot & resource server' },
      ],
    },
  ];

  if (isOwner) {
    sections.push(
      {
        title: 'OWNER · SHARE GRUP & VIP',
        rows: [
          { id: '.jpm', title: 'JPM Share Semua Grup (.jpm)', description: 'Share pesan/foto yang direply ke seluruh grup bot' },
          { id: '.broadcast', title: 'Broadcast User (.broadcast)', description: 'Kirim pengumuman ke semua user tertaut' },
          { id: '.stats', title: 'Statistik Server (.stats)', description: 'Ringkasan user, VIP, queue & library' },
          { id: '.listvip', title: 'Daftar VIP (.listvip)', description: 'Lihat semua member VIP aktif' },
          { id: '.addvip', title: 'Tambah VIP (.addvip)', description: 'Beri akses VIP unlimited ke user' },
          { id: '.delvip', title: 'Hapus VIP (.delvip)', description: 'Cabut status VIP user' },
          { id: '.setlimit', title: 'Atur Limit Free (.setlimit)', description: 'Ubah batas harian user Free' },
          { id: '.resetlimit', title: 'Reset Kuota (.resetlimit)', description: 'Reset kuota harian user ke 0' },
          { id: '.listuser', title: 'Daftar User (.listuser)', description: 'Lihat akun Roblox tertaut' },
          { id: '.deluser', title: 'Hapus User (.deluser)', description: 'Hapus tautan user dari sistem' },
        ],
      },
      {
        title: 'OWNER · MODERASI & SISTEM',
        rows: [
          { id: '.ban', title: 'Blokir User (.ban)', description: 'Blokir akses nomor tertentu' },
          { id: '.unban', title: 'Buka Blokir (.unban)', description: 'Pulihkan akses nomor' },
          { id: '.listban', title: 'Daftar Blokir (.listban)', description: 'Lihat user yang sedang diblokir' },
          { id: '.clearqueue', title: 'Bersihkan Antrean (.clearqueue)', description: 'Batalkan antrean aktif' },
          { id: '.mode', title: 'Ubah Mode Bot (.mode)', description: 'Pilih PUBLIC / VIP Only / OWNER Only' },
          { id: '.logs', title: 'Lihat Log (.logs)', description: '10 log sistem terbaru' },
          { id: '.setdesc', title: 'Deskripsi Roblox (.setdesc)', description: 'Ubah deskripsi default upload' },
        ],
      },
    );
  }

  return {
    title: 'BAXDEV BOT · MENU UTAMA',
    subtitle: isOwner ? 'Owner Access · Full Features' : 'Roblox Studio & WhatsApp Tools',
    body: bodyLines.join('\n'),
    footer: 'BAXDEV BOT · Ketik perintah atau pilih dari daftar',
    listButton: {
      title: isOwner ? 'Buka Daftar Menu (+ Owner)' : 'Buka Daftar Menu Bot',
      sections,
    },
    buttons: isOwner
      ? [
          { id: '.obj', text: 'Upload OBJ' },
          { id: '.jpm', text: 'Info JPM' },
          { id: '.stats', text: 'Stats Owner' },
        ]
      : [
          { id: '.obj', text: 'Upload OBJ' },
          { id: '.limit', text: 'Cek Kuota' },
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

function formatDurationLong(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const remSec = sec % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} hari`);
  if (hours > 0 || days > 0) parts.push(`${hours} jam`);
  if (mins > 0 || hours > 0 || days > 0) parts.push(`${mins} menit`);
  parts.push(`${remSec} detik`);
  return parts.join(' ');
}

function jidBareNumber(jid?: string): string {
  if (!jid) return '';
  return jid.replace(/[:@].*$/, '').replace(/\D/g, '');
}

function isParticipantMatch(p: GroupParticipantInfo, targetJid?: string): boolean {
  if (!targetJid) return false;
  const targetClean = targetJid.replace(/:\d+/, '');
  const targetNum = jidBareNumber(targetJid);
  if (p.id.replace(/:\d+/, '') === targetClean) return true;
  if (p.lid && p.lid.replace(/:\d+/, '') === targetClean) return true;
  if (targetNum && (jidBareNumber(p.id) === targetNum || jidBareNumber(p.phoneNumber) === targetNum)) {
    return true;
  }
  return false;
}

interface CachedGeneratedMesh {
  robloxMeshBuffer: Buffer;
  objBuffer: Buffer;
  mtlBuffer: Buffer;
  texturePngBuffer: Buffer;
  meshName: string;
  safeFileBase: string;
  vertexCount: number;
  triangleCount: number;
  gridCols: number;
  gridRows: number;
  modeLabel: string;
  createdAt: number;
}

const pendingMeshCache = new Map<string, CachedGeneratedMesh>();

interface PendingAudioStickerSession {
  audioBuf?: Buffer;
  visualBuf?: Buffer;
  isVideo?: boolean;
  packName?: string;
  durationMode?: AudioStickerDurationMode;
  createdAt: number;
}

const AUDIO_STICKER_SESSION_TTL_MS = 10 * 60_000;
const pendingAudioStickerCache = new Map<string, PendingAudioStickerSession>();

function audioStickerKey(waJid: string, waPhone: string): string {
  return `${waJid}|${normalizeWaPhone(waPhone) || waPhone}`;
}

export function hasPendingAudioStickerSession(waJid: string, waPhone: string): boolean {
  const key = audioStickerKey(waJid, waPhone);
  const entry = pendingAudioStickerCache.get(key);
  if (!entry) return false;
  if (Date.now() - entry.createdAt > AUDIO_STICKER_SESSION_TTL_MS) {
    pendingAudioStickerCache.delete(key);
    return false;
  }
  return true;
}

async function uploadGeneratedMeshToRoblox(params: {
  waJid: string;
  waPhone: string;
  mesh: CachedGeneratedMesh;
  inlineUsernameOrId?: string;
  inlineApiKey?: string;
  sendText: SendWaText;
  sendButtons: SendWaButtons;
}): Promise<boolean> {
  const {
    waJid,
    waPhone,
    mesh,
    inlineUsernameOrId,
    inlineApiKey,
    sendText,
    sendButtons,
  } = params;
  const linkedUser = store.getUserByPhone(waPhone);

  let apiKey = '';
  let robloxUserId = '';
  let robloxLabel = '';
  const ownerId = linkedUser?.ownerId || 'whatsapp-user';

  if (inlineUsernameOrId && inlineApiKey) {
    try {
      const resolved = await resolveRobloxUser(inlineUsernameOrId);
      apiKey = inlineApiKey.trim();
      robloxUserId = resolved.id;
      robloxLabel = `@${resolved.name} (${resolved.id})`;
    } catch (err) {
      await sendText(
        waJid,
        `Gagal memverifikasi akun Roblox "${inlineUsernameOrId}": ${err instanceof Error ? err.message : 'user tidak ditemukan'}`,
      );
      return false;
    }
  } else if (linkedUser && linkedUser.status === 'active') {
    try {
      apiKey = decryptSecret(linkedUser.encryptedApiKey);
      robloxUserId = linkedUser.robloxUserId;
      robloxLabel = `@${linkedUser.robloxUsername} (${linkedUser.robloxUserId})`;
    } catch {
      await sendText(waJid, 'Kunci API Roblox gagal didekripsi. Tautkan ulang lewat .roblox <user> <apikey>.');
      return false;
    }
  } else {
    await sendButtons(waJid, {
      title: 'ROBLOX API KEY DIPERLUKAN',
      body: [
        '┌─❖ UPLOAD MESH & TEXTURE KE ROBLOX',
        '│ Akun Roblox belum tertaut.',
        '│ ▸ Tautkan sekali: .roblox <username/id> <API_KEY>',
        '│ ▸ Atau kirim langsung: .meshupload <username/id> <API_KEY>',
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.roblox', text: 'Cara Tautkan' },
        { id: '.menu', text: 'Menu Utama' },
      ],
    });
    return false;
  }

  const quotaCheck = store.consumeDailyQuota(waPhone, 1);
  if (!quotaCheck.allowed) {
    await sendText(
      waJid,
      `Kuota upload Roblox harian habis (${quotaCheck.status.used}/${quotaCheck.status.limit}). Hubungi Owner (+${OWNER_PHONE}) untuk VIP Unlimited.`,
    );
    return false;
  }

  try {
    await sendText(
      waJid,
      `Mengunggah 3D Mesh + Texture "${mesh.meshName}" ke Roblox (${robloxLabel})...`,
    );

    const textureName = `${mesh.meshName.slice(0, 40)} Texture`;
    const baseDesc = store.getSettings().robloxDescription;

    const [meshUploadRes, texUploadRes] = await Promise.all([
      uploadMeshToRoblox({
        apiKey,
        userId: robloxUserId,
        displayName: mesh.meshName,
        description: baseDesc,
        meshBuffer: mesh.robloxMeshBuffer,
        filename: `${mesh.safeFileBase}.mesh`,
      }),
      uploadImageToRoblox({
        apiKey,
        userId: robloxUserId,
        displayName: textureName,
        description: baseDesc,
        pngBuffer: mesh.texturePngBuffer,
        filename: `${mesh.safeFileBase}_texture.png`,
        assetType: 'Image',
      }),
    ]);

    if (meshUploadRes.error) throw new Error(`Mesh: ${meshUploadRes.error}`);
    if (texUploadRes.error) throw new Error(`Texture: ${texUploadRes.error}`);

    const [meshAssetId, textureAssetId] = await Promise.all([
      meshUploadRes.done && meshUploadRes.assetId
        ? Promise.resolve(meshUploadRes.assetId)
        : pollRobloxOperation(apiKey, meshUploadRes.operationPath).then((r) => r.assetId),
      texUploadRes.done && texUploadRes.assetId
        ? Promise.resolve(texUploadRes.assetId)
        : pollRobloxOperation(apiKey, texUploadRes.operationPath).then((r) => r.assetId),
    ]);

    const now = new Date().toISOString();
    store.addHistoryItem({
      id: `hist_mesh_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`,
      ownerId,
      waPhone,
      title: mesh.meshName,
      assetId: meshAssetId,
      operationPath: meshUploadRes.operationPath,
      sourceUrl: 'https://apis.roblox.com/assets/v1/assets',
      platform: 'mesh',
      speed: '1x',
      robloxUserId,
      status: 'SUCCESS',
      createdAt: now,
      updatedAt: now,
    });
    store.addLibraryItem({
      id: `lib_${meshAssetId}`,
      ownerId,
      waPhone,
      title: mesh.meshName,
      assetId: meshAssetId,
      sourceUrl: `https://create.roblox.com/store/asset/${meshAssetId}`,
      platform: 'mesh',
      speed: '1x',
      robloxUserId,
      moderationStatus: 'Pending Review',
      status: 'SUCCESS',
      createdAt: now,
      updatedAt: now,
    });

    store.addHistoryItem({
      id: `hist_tex_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`,
      ownerId,
      waPhone,
      title: textureName,
      assetId: textureAssetId,
      operationPath: texUploadRes.operationPath,
      sourceUrl: 'https://apis.roblox.com/assets/v1/assets',
      platform: 'image',
      speed: '1x',
      robloxUserId,
      status: 'SUCCESS',
      createdAt: now,
      updatedAt: now,
    });
    store.addLibraryItem({
      id: `lib_${textureAssetId}`,
      ownerId,
      waPhone,
      title: textureName,
      assetId: textureAssetId,
      sourceUrl: `https://create.roblox.com/store/asset/${textureAssetId}`,
      platform: 'image',
      speed: '1x',
      robloxUserId,
      moderationStatus: 'Pending Review',
      status: 'SUCCESS',
      createdAt: now,
      updatedAt: now,
    });

    store.addLog(
      'INFO',
      'ROBLOX_MESH',
      `Uploaded 3D Mesh (${meshAssetId}) + Texture (${textureAssetId}) "${mesh.meshName}"`,
    );
    await sendButtons(waJid, {
      title: 'MESH & TEXTURE TERUPLOAD KE ROBLOX',
      body: [
        '┌─❖ ROBLOX 3D MESH & TEXTURE',
        `│ Nama       : ${mesh.meshName}`,
        `│ Akun       : ${robloxLabel}`,
        `│ Poligon    : ${mesh.triangleCount} triangles (${mesh.gridCols}x${mesh.gridRows})`,
        `│ Mesh ID    : ${meshAssetId}`,
        `│ Link Mesh  : https://create.roblox.com/store/asset/${meshAssetId}`,
        `│ Texture ID : ${textureAssetId}`,
        `│ Link Tex   : https://create.roblox.com/store/asset/${textureAssetId}`,
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.meshobj', text: 'Download OBJ' },
        { id: '.meshtexture', text: 'Download Texture' },
        { id: '.library', text: 'Library' },
      ],
    });
    return true;
  } catch (uploadErr) {
    store.refundDailyQuota(waPhone, 1);
    await sendText(
      waJid,
      `Gagal upload mesh & texture ke Roblox: ${uploadErr instanceof Error ? uploadErr.message : 'kesalahan tidak diketahui'}`,
    );
    return false;
  }
}

export function evaluateMathExpression(rawExpr: string): number {
  const cleaned = rawExpr
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/,/g, '.')
    .replace(/\s+/g, '');
  if (!cleaned || cleaned.length > 120) {
    throw new Error('Ekspresi matematika kosong atau terlalu panjang (maks 120 karakter).');
  }
  if (!/^[0-9+\-*/%^().]+$/.test(cleaned)) {
    throw new Error('Hanya angka dan operator + - * / % ^ ( ) yang didukung.');
  }

  let pos = 0;
  const parseExpr = (): number => {
    let val = parseTerm();
    while (pos < cleaned.length && (cleaned[pos] === '+' || cleaned[pos] === '-')) {
      const op = cleaned[pos++];
      const rhs = parseTerm();
      val = op === '+' ? val + rhs : val - rhs;
    }
    return val;
  };
  const parseTerm = (): number => {
    let val = parsePower();
    while (pos < cleaned.length && (cleaned[pos] === '*' || cleaned[pos] === '/' || cleaned[pos] === '%')) {
      const op = cleaned[pos++];
      const rhs = parsePower();
      if ((op === '/' || op === '%') && rhs === 0) {
        throw new Error('Pembagian dengan nol tidak diizinkan.');
      }
      val = op === '*' ? val * rhs : op === '/' ? val / rhs : val % rhs;
    }
    return val;
  };
  const parsePower = (): number => {
    const base = parseUnary();
    if (pos < cleaned.length && cleaned[pos] === '^') {
      pos++;
      const exp = parsePower();
      return Math.pow(base, exp);
    }
    return base;
  };
  const parseUnary = (): number => {
    if (cleaned[pos] === '+') {
      pos++;
      return parseUnary();
    }
    if (cleaned[pos] === '-') {
      pos++;
      return -parseUnary();
    }
    return parsePrimary();
  };
  const parsePrimary = (): number => {
    if (cleaned[pos] === '(') {
      pos++;
      const inner = parseExpr();
      if (cleaned[pos] !== ')') {
        throw new Error('Tanda kurung tidak seimbang.');
      }
      pos++;
      return inner;
    }
    const start = pos;
    let dots = 0;
    while (pos < cleaned.length && ((cleaned[pos] >= '0' && cleaned[pos] <= '9') || cleaned[pos] === '.')) {
      if (cleaned[pos] === '.') dots++;
      pos++;
    }
    if (pos === start || dots > 1) {
      throw new Error('Format angka tidak valid.');
    }
    const num = Number(cleaned.slice(start, pos));
    if (!Number.isFinite(num)) {
      throw new Error('Angka di luar jangkauan.');
    }
    return num;
  };

  const result = parseExpr();
  if (pos !== cleaned.length || !Number.isFinite(result)) {
    throw new Error('Ekspresi matematika tidak valid.');
  }
  return result;
}

export async function handleIncomingWhatsappCommand(params: {
  waJid: string;
  waPhone: string;
  senderName?: string;
  senderJid?: string;
  botJid?: string;
  botLid?: string;
  isGroup?: boolean;
  mentionedJids?: string[];
  quotedParticipant?: string;
  quotedText?: string;
  quotedSenderName?: string;
  messageTimestampMs?: number;
  text: string;
  sendText: SendWaText;
  sendPlainText?: SendWaPlainText;
  sendButtons?: SendWaButtons;
  sendSticker?: SendWaSticker;
  sendAudioSticker?: SendWaAudioSticker;
  sendImage?: SendWaImage;
  sendVideo?: SendWaVideo;
  sendAudio?: SendWaAudio;
  getImageBuffer?: GetWaImageBuffer;
  getVideoBuffer?: GetWaVideoBuffer;
  getAudioBuffer?: GetWaAudioBuffer;
  getStickerBuffer?: GetWaStickerBuffer;
  getShareMedia?: GetShareMedia;
  getViewOnceMedia?: GetViewOnceMedia;
  sendDocument: SendWaDocument;
  listJoinedGroups?: ListJoinedGroups;
  getGroupMetadata?: GetGroupMetadata;
  kickGroupParticipants?: KickGroupParticipants;
  groupParticipantsAction?: GroupParticipantsAction;
  groupSettingUpdate?: GroupSettingUpdate;
  getGroupInviteCode?: GetGroupInviteCode;
  revokeGroupInviteCode?: RevokeGroupInviteCode;
  sendHidetag?: SendHidetag;
  onDeferredOutcome?: (succeeded: boolean) => Promise<void> | void;
}): Promise<CommandOutcome> {
  const {
    waJid,
    sendText,
    sendPlainText,
    sendSticker,
    sendAudioSticker,
    sendImage,
    sendVideo,
    sendAudio,
    getImageBuffer,
    getVideoBuffer,
    getAudioBuffer,
    getStickerBuffer,
    getShareMedia,
    getViewOnceMedia,
    sendDocument,
    listJoinedGroups,
    isGroup = false,
    senderName,
    senderJid,
    botJid,
    botLid,
    mentionedJids = [],
    quotedParticipant,
    quotedText,
    quotedSenderName,
    messageTimestampMs,
    getGroupMetadata,
    kickGroupParticipants,
    groupParticipantsAction,
    groupSettingUpdate,
    getGroupInviteCode,
    revokeGroupInviteCode,
    sendHidetag,
    onDeferredOutcome,
  } = params;
  const sendButtons: SendWaButtons =
    params.sendButtons || (async (jid, opts) => sendText(jid, opts.body, opts.imageBuffer));
  const waPhone = normalizeWaPhone(params.waPhone) || params.waPhone;
  const rawText = params.text.trim();
  if (!rawText) return 'failed';

  const isOwner = store.isOwner(waPhone);

  if (store.isBanned(waPhone)) {
    await sendText(
      waJid,
      `Akun Anda (+${waPhone}) sedang diblokir oleh Owner. Hubungi +${OWNER_PHONE} jika ini kekeliruan.`,
    );
    return 'failed';
  }

  const botMode = store.getSettings().botMode || 'public';
  if (botMode === 'owner' && !isOwner) {
    await sendText(waJid, 'Bot sedang dalam mode Maintenance (Owner Only). Silakan coba lagi nanti.');
    return 'failed';
  }
  if (botMode === 'vip' && !isOwner && !store.isVip(waPhone)) {
    await sendText(
      waJid,
      `Bot sedang dalam mode VIP Only. Hubungi Owner (+${OWNER_PHONE}) untuk mendapatkan akses VIP.`,
    );
    return 'failed';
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
      return 'success';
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
            const anySuccess = results.some((r) => r.status === 'SUCCESS');
            if (onDeferredOutcome) {
              await onDeferredOutcome(anySuccess);
            }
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
        return 'deferred';
      } catch (err) {
        await sendText(
          waJid,
          `Gagal memulai upload: ${err instanceof Error ? err.message : 'kuota atau antrean tidak valid'}`,
        );
        return 'failed';
      }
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
      return 'success';
    }

    if (lower === 'atur' || lower === 'atur per lagu') {
      pending.mode = 'select_per_track_speed';
      pending.currentTrackIdx = 0;
      store.setPendingBatch(waPhone, pending);
      await sendButtons(
        waJid,
        buildPerTrackSpeedOptions(0, pending.tracks.length, pending.tracks[0].title),
      );
      return 'success';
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
          return 'success';
        }
        pending.mode = 'awaiting_confirm';
        store.setPendingBatch(waPhone, pending);
        await sendButtons(
          waJid,
          buildSpeedMenuOptions(pending, 'Semua lagu telah diatur.'),
        );
        return 'success';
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
      return 'success';
    }
  }

  const [cmdRaw, ...restParts] = rawText.split(/\s+/);
  const cmd = cmdRaw.toLowerCase();

  if (cmd === '.start' || cmd === '.menu' || cmd === '.help') {
    await sendButtons(waJid, buildMainMenuOptions(waPhone));
    return 'success';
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
    return 'success';
  }

  if (OWNER_COMMANDS.has(cmd)) {
    if (!isOwner) {
      await sendText(
        waJid,
        `Akses ditolak. Perintah ${cmd} hanya dapat digunakan oleh Owner Bot (+${OWNER_PHONE}).`,
      );
      return 'failed';
    }

    if (cmd === '.addvip') {
      const mentionedTarget = mentionedJids[0] ? jidBareNumber(mentionedJids[0]) : '';
      const quotedTarget = quotedParticipant ? jidBareNumber(quotedParticipant) : '';
      let targetPhone = '';
      let daysToken = '';

      if (restParts.length === 0 && !mentionedTarget && !quotedTarget) {
        await sendButtons(waJid, {
          title: 'TAMBAH USER VIP',
          body: [
            '┌─❖ TAMBAH USER VIP',
            '│ ▸ .addvip <nomor> [hari]',
            '│    ↳ Contoh: .addvip 6281234567890 30',
            '│    ↳ Gunakan 0 untuk VIP permanen',
            '│    ↳ Bisa juga @mention atau reply pesan user',
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.listvip', text: 'Daftar VIP' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return 'success';
      }

      if (mentionedTarget && restParts[0]?.startsWith('@')) {
        targetPhone = normalizeWaPhone(mentionedTarget);
        daysToken = restParts[1] || '';
      } else if (restParts.length === 0 && quotedTarget) {
        targetPhone = normalizeWaPhone(quotedTarget);
      } else if (restParts.length === 1 && quotedTarget && /^\d{1,4}$/.test(restParts[0])) {
        targetPhone = normalizeWaPhone(quotedTarget);
        daysToken = restParts[0];
      } else {
        targetPhone = normalizeWaPhone(restParts[0] || mentionedTarget || quotedTarget);
        daysToken = restParts[1] || '';
      }

      if (!targetPhone || targetPhone.length < 7) {
        await sendText(waJid, 'Nomor WhatsApp target tidak valid. Gunakan kode negara, misal: .addvip 6281234567890 30');
        return 'failed';
      }
      const daysRaw = daysToken.toLowerCase();
      const days =
        !daysRaw || daysRaw === 'perm' || daysRaw === 'permanen' || daysRaw === '0'
          ? 0
          : Math.max(1, Number.parseInt(daysRaw, 10) || 30);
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
      return 'success';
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
        return 'success';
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
      return removed ? 'success' : 'failed';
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
        return 'success';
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
      return 'success';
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
        return 'success';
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
      return 'success';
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
        return 'success';
      }
      store.resetDailyQuota(targetPhone);
      store.addLog('INFO', 'OWNER_QUOTA', `Owner reset daily quota for +${targetPhone}`);
      await sendButtons(waJid, {
        title: 'KUOTA DIRESET',
        body: `Kuota upload harian untuk +${targetPhone} telah direset ke 0.`,
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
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
        return 'failed';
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
      return 'success';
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
        return 'success';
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
      return ok ? 'success' : 'failed';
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
      return 'success';
    }

    if (cmd === '.listuser') {
      const users = store.listUsers();
      if (users.length === 0) {
        await sendButtons(waJid, {
          title: 'DAFTAR USER',
          body: 'Belum ada user yang menautkan akun Roblox.',
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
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
      return 'success';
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
        return 'success';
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
      return removed ? 'success' : 'failed';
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
        return 'success';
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
      return 'success';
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
      return 'success';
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
      return 'success';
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
        return 'success';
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
      return 'success';
    }

    if (cmd === '.setdesc') {
      const desc = rawText.replace(/^\.setdesc\b/i, '').trim();
      if (!desc) {
        await sendButtons(waJid, {
          title: 'DESKRIPSI UPLOAD ROBLOX',
          body: `Saat ini: ${store.getSettings().robloxDescription}\n\nUntuk mengubah, ketik:\n.setdesc <teks deskripsi baru>`,
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
      }
      store.updateSettings({ robloxDescription: desc.slice(0, 256) });
      store.addLog('INFO', 'OWNER_CONFIG', 'Owner updated Roblox upload description');
      await sendButtons(waJid, {
        title: 'DESKRIPSI DIPERBARUI',
        body: `Deskripsi upload Roblox baru:\n${desc.slice(0, 256)}`,
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    if (cmd === '.broadcast') {
      const msgBody = rawText.replace(/^\.broadcast\b/i, '').trim();
      if (!msgBody) {
        await sendButtons(waJid, {
          title: 'BROADCAST PENGUMUMAN',
          body: 'Kirim pesan broadcast ke semua user dengan format:\n.broadcast <isi pengumuman>',
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
      }
      const recipients = Array.from(
        new Set([
          ...store.listUsers().map((u) => u.waPhone),
          ...store.listVips().map((v) => v.waPhone),
        ]),
      ).filter((p) => p && p !== OWNER_PHONE);

      if (recipients.length === 0) {
        await sendText(waJid, 'Belum ada user tujuan untuk broadcast.');
        return 'failed';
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
      return sentOk > 0 ? 'success' : 'failed';
    }

    if (cmd === '.jpm') {
      const inlineText = rawText.replace(/^\.jpm\b/i, '').trim();
      const media = getShareMedia ? await getShareMedia() : null;
      const textToShare = inlineText || (media ? media.caption || '' : quotedText || '');

      if (!media && !textToShare) {
        await sendButtons(waJid, {
          title: 'JPM · SHARE KE SEMUA GRUP (OWNER ONLY)',
          body: [
            '╭─「 *CARA PENGGUNAAN .JPM* 」',
            '│ ▸ Balas (reply) pesan apa saja (teks, foto,',
            '│   video, stiker, VN, atau dokumen) lalu ketik:',
            '│   *.jpm*  _(memakai caption/isi asli pesan)_',
            '│   *.jpm* `<caption baru>`  _(ubah caption)_',
            '│ ▸ Bisa juga kirim foto langsung + caption *.jpm*',
            '│ ▸ Atau kirim teks langsung: *.jpm* `<isi pesan>`',
            '╰────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
      }

      if (!listJoinedGroups) {
        await sendText(waJid, 'Fungsi daftar grup bot tidak tersedia saat ini.');
        return 'failed';
      }

      let groups: JoinedGroupInfo[] = [];
      try {
        groups = await listJoinedGroups();
      } catch (err) {
        await sendText(
          waJid,
          `Gagal mengambil daftar grup bot: ${err instanceof Error ? err.message : 'kesalahan koneksi'}`,
        );
        return 'failed';
      }

      if (groups.length === 0) {
        await sendText(waJid, 'Bot belum bergabung di grup WhatsApp mana pun.');
        return 'failed';
      }

      const kindLabel = media
        ? media.kind === 'image'
          ? 'Foto + Caption'
          : media.kind === 'video'
            ? 'Video + Caption'
            : media.kind === 'audio'
              ? 'Audio / VN'
              : media.kind === 'sticker'
                ? 'Stiker'
                : 'Dokumen'
        : 'Pesan Teks';

      await sendText(
        waJid,
        `Memulai JPM (*${kindLabel}*) ke *${groups.length} grup* yang diikuti bot...`,
      );

      let sentOk = 0;
      const failedList: Array<{ subject: string; reason: string }> = [];

      for (const grp of groups) {
        try {
          if (media) {
            if (media.kind === 'image' && sendImage) {
              await sendImage(grp.id, media.buffer, textToShare || undefined);
            } else if (media.kind === 'video' && sendVideo) {
              await sendVideo(grp.id, media.buffer, textToShare || undefined);
            } else if (media.kind === 'audio' && sendAudio) {
              await sendAudio(
                grp.id,
                media.buffer,
                media.mimetype || 'audio/mpeg',
                media.fileName || 'jpm-audio.mp3',
                Boolean(media.ptt),
              );
              if (inlineText && sendPlainText) {
                await new Promise((r) => setTimeout(r, 350));
                await sendPlainText(grp.id, inlineText);
              }
            } else if (media.kind === 'sticker' && sendSticker) {
              await sendSticker(grp.id, media.buffer, Boolean(media.isAnimated));
              if (inlineText && sendPlainText) {
                await new Promise((r) => setTimeout(r, 350));
                await sendPlainText(grp.id, inlineText);
              }
            } else {
              await sendDocument(
                grp.id,
                media.buffer,
                media.fileName || `jpm-file-${Date.now()}`,
                media.mimetype || 'application/octet-stream',
                textToShare || undefined,
              );
            }
          } else if (sendPlainText) {
            await sendPlainText(grp.id, textToShare);
          } else {
            await sendText(grp.id, textToShare);
          }
          sentOk += 1;
        } catch (sendErr) {
          failedList.push({
            subject: grp.subject,
            reason: sendErr instanceof Error ? sendErr.message : 'gagal kirim',
          });
        }

        // Rate-safe delay between groups (~1.2s)
        await new Promise((r) => setTimeout(r, 1200));
      }

      store.addLog(
        'INFO',
        'OWNER_JPM',
        `JPM (${kindLabel}) delivered to ${sentOk}/${groups.length} groups by owner +${waPhone}`,
      );

      const summaryLines = [
        '╭─「 *LAPORAN JPM SELESAI* 」',
        `│ • Jenis     : ${kindLabel}`,
        `│ • Berhasil  : ${sentOk} grup`,
        `│ • Gagal     : ${failedList.length} grup`,
        `│ • Total     : ${groups.length} grup`,
        '╰────────────────────',
      ];
      if (failedList.length > 0) {
        summaryLines.push(
          '',
          '*Sebagian gagal (biasanya grup dikunci Admin):*',
          ...failedList.slice(0, 8).map((f) => `• ${f.subject}: ${f.reason.slice(0, 60)}`),
        );
      }

      await sendButtons(waJid, {
        title: 'JPM GROUP BROADCAST SELESAI',
        body: summaryLines.join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return sentOk > 0 ? 'success' : 'failed';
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
      return 'success';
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
        return 'failed';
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
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal menghubungkan akun Roblox: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
      );
      return 'failed';
    }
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
      return 'success';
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
    return 'success';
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
    return removed ? 'success' : 'failed';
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
      return 'failed';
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
      return 'failed';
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
      return 'failed';
    }

    const rawUploadArg = rawText.replace(/^\.upload\b/i, '').trim() || quotedText?.trim() || '';
    const urls = extractUrls(rawUploadArg);
    const maxLinks = store.getSettings().maxLinksPerBatch || 20;
    if (!rawUploadArg) {
      await sendButtons(waJid, {
        title: 'UPLOAD MUSIK KE ROBLOX',
        body: [
          '┌─❖ CARA UPLOAD MUSIK',
          '│ ▸ .upload <link1> <link2> ... (maks 20 link)',
          '│    ↳ Contoh: .upload https://youtu.be/... https://www.tiktok.com/...',
          '│ ▸ .upload <judul lagu> (cari video YouTube durasi < 7 menit)',
          '│    ↳ Contoh: .upload Alan Walker Faded',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.limit', text: 'Cek Kuota' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'success';
    }

    const validTracks: PendingTrackDraft[] = [];
    const rejected: string[] = [];
    const foundNotes: string[] = [];

    if (urls.length > 0) {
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
        return 'failed';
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
        return 'failed';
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
    } else {
      const titleQueries = rawUploadArg
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, maxLinks);

      if (!quota.unlimited && titleQueries.length > quota.remaining) {
        await sendButtons(waJid, {
          title: 'KUOTA TIDAK MENCUKUPI',
          body: [
            '┌─❖ KUOTA TIDAK MENCUKUPI',
            `│ Judul dicari : ${titleQueries.length} lagu`,
            `│ Sisa kuota   : ${quota.remaining}/${quota.limit} lagu hari ini`,
            '│ Kurangi jumlah lagu atau hubungi Owner untuk VIP Unlimited.',
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.limit', text: 'Cek Kuota' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return 'failed';
      }

      await sendText(
        waJid,
        `Mencari ${titleQueries.length} lagu di YouTube (durasi di bawah 7 menit)...`,
      );

      for (const titleQuery of titleQueries) {
        try {
          const found = await searchYoutubeUnderMaxDuration(titleQuery, 420);
          const draftTrack: PendingTrackDraft = {
            index: validTracks.length + 1,
            sourceUrl: found.youtubeUrl,
            platform: 'youtube',
            title: found.title,
            speed: store.getSettings().defaultSpeed,
          };
          try {
            const audioInfo = await resolveYoutubeAudio(found.youtubeUrl);
            draftTrack.resolvedAudioUrl = audioInfo.audioUrl;
          } catch (err) {
            draftTrack.metadataError = err instanceof Error ? err.message : 'metadata unavailable';
          }
          validTracks.push(draftTrack);
          foundNotes.push(`• ${found.title} (${found.durationText})`);
        } catch (err) {
          rejected.push(
            `${titleQuery} (${err instanceof Error ? err.message : 'tidak ditemukan < 7 menit'})`,
          );
        }
      }

      if (validTracks.length === 0) {
        await sendText(
          waJid,
          `Gagal mencari lagu YouTube durasi di bawah 7 menit:\n${rejected.join('\n')}`,
        );
        return 'failed';
      }
    }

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
    const noticeParts: string[] = [];
    if (foundNotes.length > 0) {
      noticeParts.push(`Ditemukan (< 7 menit):\n${foundNotes.join('\n')}`);
    }
    if (rejected.length > 0) {
      noticeParts.push(`Dilewati:\n${rejected.join('\n')}`);
    }
    const notice = noticeParts.length > 0 ? noticeParts.join('\n\n') : undefined;
    await sendButtons(waJid, buildSpeedMenuOptions(draft, notice));
    return 'success';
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
      return 'success';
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
    return 'success';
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
    return 'success';
  }

  if (cmd === '.history') {
    const history = store.getHistory(waPhone).slice(0, 15);
    if (history.length === 0) {
      await sendButtons(waJid, {
        title: 'RIWAYAT UPLOAD',
        body: 'Riwayat upload Anda masih kosong.',
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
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
    return 'success';
  }

  if (cmd === '.library') {
    const lib = store.getLibrary(waPhone);
    if (lib.length === 0) {
      await sendButtons(waJid, {
        title: 'BAXDEV MUSIC LIBRARY',
        body: 'Library musik Anda masih kosong.',
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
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
      return 'success';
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
    return 'success';
  }

  if (cmd === '.s' || cmd === '.sticker' || cmd === '.stiker') {
    if (!sendSticker) {
      await sendText(waJid, 'Pengirim stiker tidak tersedia saat ini.');
      return 'failed';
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
        return 'success';
      }
      const stickerWebp = await createWhatsappSticker(imageBuffer, 'baxdev bot');
      await sendSticker(waJid, stickerWebp);
      store.addLog('INFO', 'WA_STICKER', `Created .s sticker for +${waPhone}`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal membuat stiker: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.sa' || cmd === '.stikeraudio') {
    if (!sendAudioSticker) {
      await sendText(waJid, 'Pengirim audio sticker tidak tersedia saat ini.');
      return 'failed';
    }

    const saKey = audioStickerKey(waJid, waPhone);
    const existingSession = pendingAudioStickerCache.get(saKey);
    const activeSession =
      existingSession && Date.now() - existingSession.createdAt <= AUDIO_STICKER_SESSION_TTL_MS
        ? existingSession
        : undefined;
    if (existingSession && !activeSession) {
      pendingAudioStickerCache.delete(saKey);
    }

    const nonUrlArgs = restParts.filter((p) => !/^https?:\/\//i.test(p));
    let parsedDurationMode: AudioStickerDurationMode | undefined;
    const packTokens: string[] = [];
    for (const tok of nonUrlArgs) {
      const low = tok.toLowerCase();
      if (low === 'full') {
        parsedDurationMode = 'full';
      } else if (/^\d{1,3}s?$/i.test(low)) {
        const secNum = parseInt(low, 10);
        if (secNum >= 1 && secNum <= 300) {
          parsedDurationMode = secNum;
        } else {
          packTokens.push(tok);
        }
      } else {
        packTokens.push(tok);
      }
    }

    const durationMode: AudioStickerDurationMode =
      parsedDurationMode ?? activeSession?.durationMode ?? DEFAULT_AUDIO_STICKER_MAX_SEC;
    const durationLabel = durationMode === 'full' ? 'full' : `${durationMode} detik`;
    const packName = (packTokens.join(' ').trim() || activeSession?.packName || 'baxdev bot').slice(0, 48);

    const urlCandidate = restParts.join(' ').trim() || quotedText || '';
    const extractedUrls = extractUrls(urlCandidate);
    const targetUrl = extractedUrls[0] || '';

    try {
      // Mode 1: Link TikTok (.sa <url> atau .sa full <url> atau reply pesan berisi link TikTok)
      if (targetUrl) {
        const validated = validatePlatformMediaUrl(targetUrl);
        if (!validated.valid || validated.platform !== 'tiktok') {
          await sendText(
            waJid,
            'Link tidak valid. Gunakan link TikTok yang valid (tiktok.com, vt.tiktok.com, atau vm.tiktok.com).',
          );
          return 'failed';
        }

        const media = await resolveTikTokMedia(validated.url);
        let visualBuf: Buffer | null = null;
        let audioBuf: Buffer | null = null;
        let isVideo = false;

        if (media.binaryBuffer && media.binaryKind === 'video') {
          visualBuf = media.binaryBuffer;
          isVideo = true;
        } else {
          const videoCandidates = Array.from(
            new Set([media.videoUrl, media.hdVideoUrl, media.wmVideoUrl].filter((u): u is string => Boolean(u))),
          );
          for (const candidate of videoCandidates) {
            try {
              const dl = await downloadExternalMediaBuffer(candidate, 45);
              visualBuf = dl.buffer;
              isVideo = true;
              break;
            } catch {
              // try next video URL
            }
          }
        }

        if (visualBuf && isVideo) {
          const hasAud = await videoHasAudio(visualBuf);
          if (hasAud) {
            audioBuf = visualBuf;
          } else if (media.audioUrl) {
            const audDl = await downloadExternalMediaBuffer(media.audioUrl, 25);
            audioBuf = audDl.buffer;
          }
        } else if (media.imageUrls && media.imageUrls.length > 0 && media.audioUrl) {
          const [imgDl, audDl] = await Promise.all([
            downloadExternalMediaBuffer(media.imageUrls[0], 15),
            downloadExternalMediaBuffer(media.audioUrl, 25),
          ]);
          visualBuf = imgDl.buffer;
          audioBuf = audDl.buffer;
          isVideo = false;
        }

        if (!visualBuf) {
          throw new Error('Video atau gambar tidak ditemukan dari tautan TikTok tersebut.');
        }

        if (!audioBuf) {
          pendingAudioStickerCache.set(saKey, {
            visualBuf,
            isVideo,
            packName,
            durationMode,
            createdAt: Date.now(),
          });
          await sendText(
            waJid,
            'Video TikTok tersebut tidak memiliki audio. Kirim audio (mp3/ogg/m4a/VN) untuk digabung menjadi Audio Sticker.',
          );
          return 'success';
        }

        const payload = await buildNativeAudioStickerPayload({
          visualBuffer: visualBuf,
          audioBuffer: audioBuf,
          isVideo,
          packAuthor: packName,
          durationMode,
        });
        await sendAudioSticker(waJid, payload);
        pendingAudioStickerCache.delete(saKey);
        store.addLog(
          'INFO',
          'WA_STICKER_AUDIO',
          `Sent native audio sticker from TikTok (${payload.seconds}s [${durationLabel}], ${(payload.stickerBuffer.length / 1024).toFixed(0)}KB) to +${waPhone}`,
        );
        return 'success';
      }

      // Mode 2: Audio / Voice Note (langsung atau reply)
      const audioBuf = getAudioBuffer ? await getAudioBuffer() : null;
      if (audioBuf && audioBuf.length > 0) {
        if (activeSession?.visualBuf) {
          const payload = await buildNativeAudioStickerPayload({
            visualBuffer: activeSession.visualBuf,
            audioBuffer: audioBuf,
            isVideo: Boolean(activeSession.isVideo),
            packAuthor: packName,
            durationMode,
          });
          pendingAudioStickerCache.delete(saKey);
          await sendAudioSticker(waJid, payload);
          store.addLog(
            'INFO',
            'WA_STICKER_AUDIO',
            `Sent native audio sticker (paired media+audio, ${payload.seconds}s [${durationLabel}]) to +${waPhone}`,
          );
          return 'success';
        }

        pendingAudioStickerCache.set(saKey, {
          audioBuf,
          packName,
          durationMode,
          createdAt: Date.now(),
        });
        await sendButtons(waJid, {
          title: 'AUDIO DISIMPAN (.sa)',
          body: [
            '┌─❖ STEP 1 SELESAI · AUDIO DITERIMA',
            `│ ▸ Mode Durasi : ${durationLabel}`,
            '│ ▸ Sekarang kirim / reply gambar, stiker, GIF, atau video MP4.',
            '│ ▸ Bisa langsung kirim media tanpa mengetik .sa lagi.',
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
      }

      // Mode 3: Video MP4 / MOV (langsung atau reply)
      const videoBuf = getVideoBuffer ? await getVideoBuffer() : null;
      if (videoBuf && videoBuf.length > 0) {
        const hasAud = await videoHasAudio(videoBuf);
        if (hasAud && !activeSession?.audioBuf) {
          const payload = await buildNativeAudioStickerPayload({
            visualBuffer: videoBuf,
            audioBuffer: videoBuf,
            isVideo: true,
            packAuthor: packName,
            durationMode,
          });
          pendingAudioStickerCache.delete(saKey);
          await sendAudioSticker(waJid, payload);
          store.addLog(
            'INFO',
            'WA_STICKER_AUDIO',
            `Sent native audio sticker from MP4 (${payload.seconds}s [${durationLabel}], ${(payload.stickerBuffer.length / 1024).toFixed(0)}KB) to +${waPhone}`,
          );
          return 'success';
        }

        if (activeSession?.audioBuf) {
          const payload = await buildNativeAudioStickerPayload({
            visualBuffer: videoBuf,
            audioBuffer: activeSession.audioBuf,
            isVideo: true,
            packAuthor: packName,
            durationMode,
          });
          pendingAudioStickerCache.delete(saKey);
          await sendAudioSticker(waJid, payload);
          store.addLog(
            'INFO',
            'WA_STICKER_AUDIO',
            `Sent native audio sticker (video + saved audio, ${payload.seconds}s [${durationLabel}]) to +${waPhone}`,
          );
          return 'success';
        }

        pendingAudioStickerCache.set(saKey, {
          visualBuf: videoBuf,
          isVideo: true,
          packName,
          durationMode,
          createdAt: Date.now(),
        });
        await sendButtons(waJid, {
          title: 'VIDEO TANPA AUDIO DISIMPAN (.sa)',
          body: [
            '┌─❖ STEP 1 SELESAI · VIDEO DITERIMA',
            `│ ▸ Mode Durasi : ${durationLabel}`,
            '│ ▸ Video ini tidak memiliki audio.',
            '│ ▸ Sekarang kirim / reply audio (MP3, OGG, M4A, atau Voice Note).',
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
      }

      // Mode 4: Gambar / Stiker / GIF (langsung atau reply)
      const visualImgBuf = getImageBuffer ? await getImageBuffer() : null;
      if (visualImgBuf && visualImgBuf.length > 0) {
        const isAnim = isVideoOrAnimatedContainer(visualImgBuf);
        if (activeSession?.audioBuf) {
          const payload = await buildNativeAudioStickerPayload({
            visualBuffer: visualImgBuf,
            audioBuffer: activeSession.audioBuf,
            isVideo: isAnim,
            packAuthor: packName,
            durationMode,
          });
          pendingAudioStickerCache.delete(saKey);
          await sendAudioSticker(waJid, payload);
          store.addLog(
            'INFO',
            'WA_STICKER_AUDIO',
            `Sent native audio sticker (image/sticker + audio, ${payload.seconds}s [${durationLabel}]) to +${waPhone}`,
          );
          return 'success';
        }

        pendingAudioStickerCache.set(saKey, {
          visualBuf: visualImgBuf,
          isVideo: isAnim,
          packName,
          durationMode,
          createdAt: Date.now(),
        });
        await sendButtons(waJid, {
          title: 'MEDIA DITERIMA (.sa)',
          body: [
            '┌─❖ STEP 1 SELESAI · MEDIA DITERIMA',
            `│ ▸ Mode Durasi : ${durationLabel}`,
            '│ ▸ Sekarang kirim / reply audio (MP3, OGG, M4A, atau Voice Note).',
            '│ ▸ Bisa langsung kirim audio tanpa mengetik .sa lagi.',
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
      }

      // Mode 5: Kosong — buka sesi & tampilkan panduan lengkap
      pendingAudioStickerCache.set(saKey, {
        ...(activeSession || {}),
        packName,
        durationMode,
        createdAt: Date.now(),
      });
      await sendButtons(waJid, {
        title: 'AUDIO STICKER NATIVE (.sa / .stikeraudio)',
        body: [
          '┌─❖ CARA BUAT STIKER BERSUARA (IKON SPEAKER 🔊)',
          '│ 1. Link TikTok : .sa <link> · atau .sa full <link>',
          '│ 2. Video MP4   : kirim / reply video dengan caption .sa [full|30]',
          '│    ↳ Auto-crop 1:1 jadi stiker animasi bersuara (default 30 dtk)',
          '│ 3. Gabung manual: kirim audio lalu kirim gambar/stiker/GIF',
          '│    ↳ Sesi aktif — langsung kirim audio atau media sekarang!',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal membuat audio sticker: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.rvo' || cmd === '.vo') {
    try {
      const vo = getViewOnceMedia ? await getViewOnceMedia() : null;
      if (!vo || !vo.buffer || vo.buffer.length === 0) {
        await sendButtons(waJid, {
          title: 'BUKA MEDIA VIEW ONCE (.rvo / .vo)',
          body: [
            '┌─❖ READ VIEW ONCE (.rvo / .vo)',
            '│ ▸ Balas (reply) pesan View Once (foto, video, atau VN 1x lihat)',
            '│   lalu ketik .rvo atau .vo',
            '│ ▸ Bot akan mengunduh dan mengirim ulang media secara permanen.',
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'failed';
      }

      const tagLabel = vo.isViewOnce ? 'VIEW ONCE DIBUKA' : 'MEDIA DARI BALASAN';
      const formattedCaption = vo.caption ? `[${tagLabel}]\n${vo.caption}` : `[${tagLabel}]`;

      if (vo.kind === 'image') {
        if (sendImage) {
          await sendImage(waJid, vo.buffer, formattedCaption);
        } else {
          await sendDocument(waJid, vo.buffer, 'viewonce.jpg', vo.mimetype || 'image/jpeg', formattedCaption);
        }
      } else if (vo.kind === 'video') {
        if (sendVideo) {
          await sendVideo(waJid, vo.buffer, formattedCaption);
        } else {
          await sendDocument(waJid, vo.buffer, 'viewonce.mp4', vo.mimetype || 'video/mp4', formattedCaption);
        }
      } else if (vo.kind === 'audio') {
        const isOgg = (vo.mimetype || '').toLowerCase().includes('ogg');
        const ext = isOgg ? 'ogg' : 'mp3';
        if (sendAudio) {
          await sendAudio(
            waJid,
            vo.buffer,
            vo.mimetype || 'audio/ogg; codecs=opus',
            vo.fileName || `viewonce.${ext}`,
            Boolean(vo.ptt),
          );
        } else {
          await sendDocument(
            waJid,
            vo.buffer,
            vo.fileName || `viewonce.${ext}`,
            vo.mimetype || 'audio/mpeg',
            formattedCaption,
          );
        }
      } else {
        await sendDocument(
          waJid,
          vo.buffer,
          vo.fileName || 'viewonce.bin',
          vo.mimetype || 'application/octet-stream',
          formattedCaption,
        );
      }

      store.addLog(
        'INFO',
        'WA_VIEW_ONCE',
        `Opened View Once (${vo.kind}, viewOnce=${vo.isViewOnce}, ${(vo.buffer.length / 1024).toFixed(0)}KB) for +${waPhone}`,
      );
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal membuka media View Once: ${err instanceof Error ? err.message : 'media mungkin sudah kedaluwarsa atau belum diunduh'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.brat') {
    if (!sendSticker) {
      await sendText(waJid, 'Pengirim stiker tidak tersedia saat ini.');
      return 'failed';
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
      return 'success';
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
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal membuat stiker brat: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
      );
      return 'failed';
    } finally {
      clearTimeout(timer);
    }
  }

  if (cmd === '.ping') {
    const started = Date.now();
    const msgLagMs = messageTimestampMs ? Math.max(1, started - messageTimestampMs) : 1;
    const memMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);
    const session = store.getSessionInfo();
    const procMs = Math.max(1, Date.now() - started);

    await sendButtons(waJid, {
      title: 'PONG! · BAXDEV BOT',
      body: [
        '┌─❖ STATUS LATENSI BOT',
        `│ Speed   : ${procMs} ms (server) · ${msgLagMs} ms (pesan)`,
        `│ Status  : ${session.status}`,
        `│ Memori  : ${memMb} MB RSS`,
        `│ Uptime  : ${formatDurationLong(process.uptime())}`,
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.server', text: 'Info Server' },
        { id: '.menu', text: 'Menu Utama' },
      ],
    });
    return 'success';
  }

  if (cmd === '.server') {
    const session = store.getSessionInfo();
    const serverUptime = formatDurationLong(process.uptime());
    const botSessionUptime = session.uptimeStartedAt
      ? formatDurationLong((Date.now() - new Date(session.uptimeStartedAt).getTime()) / 1000)
      : 'Belum terhubung';
    const mem = process.memoryUsage();
    const rssMb = (mem.rss / (1024 * 1024)).toFixed(1);
    const heapMb = (mem.heapUsed / (1024 * 1024)).toFixed(1);
    const totalRamGb = (os.totalmem() / (1024 * 1024 * 1024)).toFixed(2);
    const freeRamGb = (os.freemem() / (1024 * 1024 * 1024)).toFixed(2);
    const snap = store.getDashboardSnapshot();

    await sendButtons(waJid, {
      title: 'STATUS SERVER & BOT',
      body: [
        '┌─❖ INFORMASI SERVER BAXDEV',
        `│ Server Aktif : ${serverUptime}`,
        `│ Bot WA Aktif : ${botSessionUptime}`,
        `│ Status WA    : ${session.status}`,
        `│ Mode Bot     : ${(snap.settings.botMode || 'public').toUpperCase()}`,
        `│ Node.js      : ${process.version} (${os.platform()}/${os.arch()})`,
        `│ Memori App   : ${rssMb} MB RSS · ${heapMb} MB Heap`,
        `│ RAM Sistem   : ${freeRamGb} GB bebas / ${totalRamGb} GB`,
        `│ Total User   : ${snap.stats.totalUsers} user · ${snap.vipUsers.length} VIP`,
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.ping', text: 'Cek Ping' },
        { id: '.menu', text: 'Menu Utama' },
      ],
    });
    return 'success';
  }

  if (cmd === '.obj' || cmd === '.uploadobj') {
    const rawAfterCmd = rawText.replace(/^\.(obj|uploadobj)\b/i, '').trim();
    const attachedMedia = getShareMedia ? await getShareMedia() : null;

    let objText = '';
    let docBaseName = '';
    let inlineHeaderTokens = restParts;

    if (attachedMedia && attachedMedia.kind === 'document' && attachedMedia.buffer.length > 0) {
      objText = attachedMedia.buffer.toString('utf8');
      if (attachedMedia.fileName) {
        docBaseName = attachedMedia.fileName.replace(/\.(obj|txt)$/i, '').trim();
      }
    } else if (quotedText && looksLikeWavefrontObjText(quotedText)) {
      objText = quotedText;
    } else if (looksLikeWavefrontObjText(rawAfterCmd)) {
      const objLines = rawAfterCmd.split(/\r?\n/);
      const firstObjLineIdx = objLines.findIndex((ln) =>
        /^\s*(v|vt|vn|f|mtllib|usemtl|o|g|s|#)\b/i.test(ln),
      );
      if (firstObjLineIdx > 0) {
        const headerLine = objLines.slice(0, firstObjLineIdx).join(' ').trim();
        inlineHeaderTokens = headerLine ? headerLine.split(/\s+/) : [];
        objText = objLines.slice(firstObjLineIdx).join('\n');
      } else {
        inlineHeaderTokens = [];
        objText = rawAfterCmd;
      }
    }

    if (!objText || !looksLikeWavefrontObjText(objText)) {
      await sendButtons(waJid, {
        title: 'UPLOAD MESH FILE / TEKS .OBJ (.obj)',
        body: [
          '╭─「 *UPLOAD MESH .OBJ KE ROBLOX* 」',
          '│ ▸ *Cara 1 (File .OBJ):*',
          '│   Kirim atau reply file *.obj* / *.txt* dengan caption:',
          '│   *.obj* `[nama mesh]`',
          '│ ▸ *Cara 2 (Teks .OBJ):*',
          '│   Reply pesan berisi teks `.obj` (`v ...` & `f ...`) dengan *.obj*',
          '│   Atau tempel teks `.obj` langsung di bawah perintah *.obj*',
          '│ ▸ *Opsional (tanpa tautan .roblox):*',
          '│   *.obj* `<username/id> <API_KEY> [nama mesh]`',
          '╰────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.roblox', text: 'Tautkan Roblox' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'success';
    }

    let apiKey = '';
    let robloxUserId = '';
    let robloxLabel = '';
    let ownerId = store.getSettings().ownerId;
    let nameTokens = inlineHeaderTokens;

    if (inlineHeaderTokens.length >= 2 && inlineHeaderTokens[1].length >= 16) {
      try {
        const resolved = await resolveRobloxUser(inlineHeaderTokens[0]);
        apiKey = inlineHeaderTokens[1].trim();
        robloxUserId = resolved.id;
        robloxLabel = `@${resolved.name} (${resolved.id})`;
        nameTokens = inlineHeaderTokens.slice(2);
      } catch (err) {
        await sendText(
          waJid,
          `Gagal memverifikasi akun Roblox "${inlineHeaderTokens[0]}": ${err instanceof Error ? err.message : 'user tidak ditemukan'}`,
        );
        return 'failed';
      }
    } else {
      const linkedUser = store.getUserByPhone(waPhone);
      if (!linkedUser || linkedUser.status !== 'active') {
        await sendButtons(waJid, {
          title: 'AKUN ROBLOX BELUM TERTAUT',
          body: [
            '╭─「 *AKUN ROBLOX DIPERLUKAN* 」',
            '│ Untuk mengupload file .OBJ ke Roblox Mesh:',
            '│ ▸ Tautkan sekali: *.roblox* `<username/id> <API_KEY>`',
            '│ ▸ Atau inline: *.obj* `<username/id> <API_KEY> [nama]`',
            '╰────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.roblox', text: 'Cara Tautkan' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return 'failed';
      }
      try {
        apiKey = decryptSecret(linkedUser.encryptedApiKey);
        robloxUserId = linkedUser.robloxUserId;
        robloxLabel = `@${linkedUser.robloxUsername} (${linkedUser.robloxUserId})`;
        ownerId = linkedUser.ownerId;
      } catch {
        await sendText(waJid, 'Kunci API Roblox gagal didekripsi. Tautkan ulang lewat .roblox.');
        return 'failed';
      }
    }

    const quotaCheck = store.consumeDailyQuota(waPhone, 1);
    if (!quotaCheck.allowed) {
      await sendText(
        waJid,
        `Kuota upload Roblox harian habis (${quotaCheck.status.used}/${quotaCheck.status.limit}). Hubungi Owner (+${OWNER_PHONE}) untuk VIP Unlimited.`,
      );
      return 'failed';
    }

    const displayName = (
      nameTokens.join(' ').trim() ||
      docBaseName ||
      `OBJ Mesh ${Date.now().toString().slice(-4)}`
    ).slice(0, 50);
    const safeFileBase =
      displayName.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 32) || 'obj_mesh';

    await sendText(
      waJid,
      `Memproses file/teks .OBJ "*${displayName}*" dan mengunggah ke Roblox Mesh (${robloxLabel})...`,
    );

    const now = new Date().toISOString();
    const jobId = `obj_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;

    try {
      const converted = await convertObjTextToRobloxMesh(objText, displayName);
      const uploadRes = await uploadMeshToRoblox({
        apiKey,
        userId: robloxUserId,
        displayName,
        description: store.getSettings().robloxDescription,
        meshBuffer: converted.robloxMeshBuffer,
        filename: `${safeFileBase}.mesh`,
      });

      if (uploadRes.error) {
        throw new Error(uploadRes.error);
      }

      const assetId =
        uploadRes.done && uploadRes.assetId
          ? uploadRes.assetId
          : (await pollRobloxOperation(apiKey, uploadRes.operationPath)).assetId;

      store.addHistoryItem({
        id: `hist_${jobId}`,
        ownerId,
        waPhone,
        title: displayName,
        assetId,
        operationPath: uploadRes.operationPath,
        sourceUrl: 'https://apis.roblox.com/assets/v1/assets',
        platform: 'mesh',
        speed: '1x',
        robloxUserId,
        status: 'SUCCESS',
        createdAt: now,
        updatedAt: new Date().toISOString(),
      });

      store.addLibraryItem({
        id: `lib_${assetId}`,
        ownerId,
        waPhone,
        title: displayName,
        assetId,
        sourceUrl: `https://create.roblox.com/store/asset/${assetId}`,
        platform: 'mesh',
        speed: '1x',
        robloxUserId,
        moderationStatus: 'Pending Review',
        status: 'SUCCESS',
        createdAt: now,
        updatedAt: new Date().toISOString(),
      });

      store.addLog(
        'INFO',
        'ROBLOX_OBJ_MESH',
        `Uploaded OBJ Mesh "${displayName}" (${converted.vertexCount} verts, ${converted.triangleCount} tris) -> ${assetId}`,
      );

      await sendButtons(waJid, {
        title: 'UPLOAD MESH .OBJ BERHASIL',
        subtitle: `${displayName} · ${converted.triangleCount} triangles`,
        imageBuffer: converted.previewBuffer,
        body: [
          '╭─「 *ROBLOX MESH (.OBJ) TERUPLOAD* 」',
          `│ • Nama       : ${displayName}`,
          `│ • Akun       : ${robloxLabel}`,
          `│ • Geometri   : ${converted.vertexCount} vertices · ${converted.triangleCount} triangles`,
          `│ • Ukuran     : ${(converted.robloxMeshBuffer.length / 1024).toFixed(1)} KB (.mesh v2)`,
          `│ • *Asset ID* : *${assetId}*`,
          `│ • Link Store : https://create.roblox.com/store/asset/${assetId}`,
          '╰────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.library', text: 'Library' },
          { id: '.history', text: 'Riwayat' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'success';
    } catch (err) {
      store.refundDailyQuota(waPhone, 1);
      const errMsg = err instanceof Error ? err.message : 'Gagal mengunggah mesh .OBJ ke Roblox';
      store.addHistoryItem({
        id: `hist_${jobId}`,
        ownerId,
        waPhone,
        title: displayName,
        sourceUrl: 'https://apis.roblox.com/assets/v1/assets',
        platform: 'mesh',
        speed: '1x',
        robloxUserId,
        status: 'FAILED',
        error: errMsg.slice(0, 480),
        createdAt: now,
        updatedAt: new Date().toISOString(),
      });
      store.addLog('ERROR', 'ROBLOX_OBJ_MESH', `OBJ Mesh upload failed for +${waPhone}: ${errMsg}`);
      await sendText(waJid, `Gagal mengunggah mesh .OBJ ke Roblox: ${errMsg}`);
      return 'failed';
    }
  }


  if (cmd === '.img') {
    const user = store.getUserByPhone(waPhone);
    if (!user || user.status !== 'active') {
      await sendButtons(waJid, {
        title: 'AKUN ROBLOX BELUM TERTAUT',
        body: 'Tautkan akun Roblox terlebih dahulu dengan:\n.roblox <username/id> <API_KEY>',
        buttons: [
          { id: '.roblox', text: 'Cara Tautkan' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'failed';
    }

    const imageBuffer = getImageBuffer ? await getImageBuffer() : null;
    if (!imageBuffer || imageBuffer.length === 0) {
      await sendButtons(waJid, {
        title: 'UPLOAD GAMBAR KE ROBLOX (.img)',
        body: [
          '┌─❖ CARA UPLOAD GAMBAR (.img)',
          '│ ▸ Kirim foto dengan caption: .img [nama]',
          '│ ▸ Atau reply foto lalu ketik: .img [nama]',
          '│ ▸ Tambahkan "decal" di awal untuk upload Decal:',
          '│    ↳ Contoh: .img decal Logo Clan',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    const quotaCheck = store.consumeDailyQuota(waPhone, 1);
    if (!quotaCheck.allowed) {
      await sendText(
        waJid,
        `Kuota upload harian habis (${quotaCheck.status.used}/${quotaCheck.status.limit}). Hubungi Owner (+${OWNER_PHONE}) untuk VIP Unlimited.`,
      );
      return 'failed';
    }

    let apiKey = '';
    try {
      apiKey = decryptSecret(user.encryptedApiKey);
    } catch {
      store.refundDailyQuota(waPhone, 1);
      await sendText(waJid, 'Kunci API Roblox gagal didekripsi. Tautkan ulang lewat .roblox.');
      return 'failed';
    }

    const isDecal = restParts[0]?.toLowerCase() === 'decal';
    const nameParts = isDecal ? restParts.slice(1) : restParts;
    const displayName = (nameParts.join(' ').trim() || `BAXDEV Img ${Date.now().toString().slice(-4)}`).slice(0, 50);

    await sendText(waJid, `Mengonversi & mengunggah gambar "${displayName}" ke Roblox Open Cloud...`);
    const now = new Date().toISOString();
    const jobId = `img_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

    try {
      const pngBuffer = await sharp(imageBuffer)
        .rotate()
        .resize({ width: 4096, height: 4096, fit: 'inside', withoutEnlargement: true })
        .png({ compressionLevel: 8 })
        .toBuffer();

      const uploadRes = await uploadImageToRoblox({
        apiKey,
        userId: user.robloxUserId,
        displayName,
        description: store.getSettings().robloxDescription,
        pngBuffer,
        filename: `${displayName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'image'}.png`,
        assetType: isDecal ? 'Decal' : 'Image',
      });

      if (uploadRes.error) {
        throw new Error(uploadRes.error);
      }

      const assetId =
        uploadRes.done && uploadRes.assetId
          ? uploadRes.assetId
          : (await pollRobloxOperation(apiKey, uploadRes.operationPath)).assetId;

      store.addHistoryItem({
        id: `hist_${jobId}`,
        ownerId: user.ownerId,
        waPhone,
        title: displayName,
        assetId,
        operationPath: uploadRes.operationPath,
        sourceUrl: 'https://apis.roblox.com/assets/v1/assets',
        platform: 'image',
        speed: '1x',
        robloxUserId: user.robloxUserId,
        status: 'SUCCESS',
        createdAt: now,
        updatedAt: new Date().toISOString(),
      });

      store.addLibraryItem({
        id: `lib_${assetId}`,
        ownerId: user.ownerId,
        waPhone,
        title: displayName,
        assetId,
        sourceUrl: `https://create.roblox.com/store/asset/${assetId}`,
        platform: 'image',
        speed: '1x',
        robloxUserId: user.robloxUserId,
        moderationStatus: 'Pending Review',
        status: 'SUCCESS',
        createdAt: now,
        updatedAt: new Date().toISOString(),
      });

      store.addLog('INFO', 'ROBLOX_IMAGE', `Uploaded ${isDecal ? 'Decal' : 'Image'} "${displayName}" -> ${assetId}`);
      await sendButtons(waJid, {
        title: 'GAMBAR BERHASIL DIUPLOAD',
        body: [
          '┌─❖ ROBLOX IMAGE UPLOAD',
          `│ Nama     : ${displayName}`,
          `│ Tipe     : ${isDecal ? 'Decal' : 'Image'}`,
          `│ Asset ID : ${assetId}`,
          `│ Link     : https://create.roblox.com/store/asset/${assetId}`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.library', text: 'Library' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'success';
    } catch (err) {
      store.refundDailyQuota(waPhone, 1);
      const errMsg = err instanceof Error ? err.message : 'Gagal upload gambar ke Roblox';
      store.addHistoryItem({
        id: `hist_${jobId}`,
        ownerId: user.ownerId,
        waPhone,
        title: displayName,
        sourceUrl: 'https://apis.roblox.com/assets/v1/assets',
        platform: 'image',
        speed: '1x',
        robloxUserId: user.robloxUserId,
        status: 'FAILED',
        error: errMsg.slice(0, 480),
        createdAt: now,
        updatedAt: new Date().toISOString(),
      });
      store.addLog('ERROR', 'ROBLOX_IMAGE', `Image upload failed for +${waPhone}: ${errMsg}`);
      await sendText(waJid, `Gagal mengunggah gambar ke Roblox: ${errMsg}`);
      return 'failed';
    }
  }

  if (cmd === '.meshobj' || cmd === '.meshtexture') {
    const cached = pendingMeshCache.get(waPhone);
    if (!cached || Date.now() - cached.createdAt > 15 * 60_000) {
      pendingMeshCache.delete(waPhone);
      await sendButtons(waJid, {
        title: 'BELUM ADA MESH TERSEDIA',
        body: [
          '┌─❖ DOWNLOAD MESH / TEXTURE',
          '│ Sesi preview tidak ditemukan atau sudah kedaluwarsa (15 menit).',
          '│ ▸ Kirim / reply foto dengan caption: .mesh',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'failed';
    }

    if (cmd === '.meshobj') {
      await sendDocument(
        waJid,
        cached.objBuffer,
        `${cached.safeFileBase}.obj`,
        'text/plain',
        `Cutout Mesh (.OBJ) · ${cached.vertexCount} vertices · ${cached.triangleCount} triangles · ${cached.modeLabel}`,
      );
      store.addLog('INFO', 'WA_MESH_DL', `Sent ${cached.safeFileBase}.obj to +${waPhone}`);
      return 'success';
    }

    await sendDocument(
      waJid,
      cached.texturePngBuffer,
      `${cached.safeFileBase}_texture.png`,
      'image/png',
      `Texture PNG (${cached.gridCols}x${cached.gridRows}) · ${cached.meshName}`,
    );
    store.addLog('INFO', 'WA_MESH_TEX', `Sent ${cached.safeFileBase}_texture.png to +${waPhone}`);
    return 'success';
  }

  if (cmd === '.meshupload') {
    const cached = pendingMeshCache.get(waPhone);
    if (!cached || Date.now() - cached.createdAt > 15 * 60_000) {
      pendingMeshCache.delete(waPhone);
      await sendButtons(waJid, {
        title: 'BELUM ADA MESH SIAP UPLOAD',
        body: [
          '┌─❖ UPLOAD MESH & TEXTURE KE ROBLOX',
          '│ ▸ Kirim / reply foto dengan .mesh terlebih dahulu',
          '│ ▸ Atau langsung ketik: .mesh upload [nama]',
          '│ ▸ Bisa juga sertakan API Key: .mesh upload <user/id> <API_KEY> [nama]',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'failed';
    }

    const hasInlineCreds = restParts.length >= 2 && restParts[1].length >= 16;
    const inlineUsernameOrId = hasInlineCreds ? restParts[0] : undefined;
    const inlineApiKey = hasInlineCreds ? restParts[1] : undefined;
    const customName = hasInlineCreds ? restParts.slice(2).join(' ').trim() : restParts.join(' ').trim();
    const targetMesh = customName
      ? {
          ...cached,
          meshName: customName.slice(0, 50),
          safeFileBase: customName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || cached.safeFileBase,
        }
      : cached;

    const uploaded = await uploadGeneratedMeshToRoblox({
      waJid,
      waPhone,
      mesh: targetMesh,
      inlineUsernameOrId,
      inlineApiKey,
      sendText,
      sendButtons,
    });
    return uploaded ? 'success' : 'failed';
  }

  if (cmd === '.mesh') {
    const imageBuffer = getImageBuffer ? await getImageBuffer() : null;
    if (!imageBuffer || imageBuffer.length === 0) {
      await sendButtons(waJid, {
        title: 'IMAGE TO CUTOUT MESH (.mesh)',
        body: [
          '┌─❖ KONVERSI FOTO KE CUTOUT MESH (.OBJ)',
          '│ ▸ Kirim atau reply foto dengan caption: .mesh [opsi] [nama]',
          '│ ▸ Gambar hitam-putih: bagian putih jadi mesh, hitam otomatis dibuang.',
          '│ ▸ Opsi tambahan:',
          '│    ↳ tipis   : ketebalan 0.28 (default 0.5)',
          '│    ↳ halus   : smoothing lekukan & bevel maksimal',
          '│    ↳ upload  : langsung upload Mesh & Texture ke Roblox',
          '│ ▸ Di preview tersedia tombol Download OBJ, Download Texture, dan Upload.',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    const wantsTipis = restParts.some((p) => p.toLowerCase() === 'tipis');
    const wantsHalus = restParts.some((p) => p.toLowerCase() === 'halus');
    const filteredArgs = restParts.filter((p) => {
      const low = p.toLowerCase();
      return low !== 'tipis' && low !== 'halus' && low !== 'obj';
    });

    const arg0 = (filteredArgs[0] || '').toLowerCase();
    const hasInlineCredsAtRoot =
      filteredArgs.length >= 2 && filteredArgs[1].length >= 16 && arg0 !== 'upload' && arg0 !== 'rbx';
    const shouldUpload = arg0 === 'upload' || arg0 === 'rbx' || hasInlineCredsAtRoot;

    let inlineUsernameOrId: string | undefined;
    let inlineApiKey: string | undefined;
    let nameParts = filteredArgs;

    if (arg0 === 'upload' || arg0 === 'rbx') {
      const afterUpload = filteredArgs.slice(1);
      if (afterUpload.length >= 2 && afterUpload[1].length >= 16) {
        inlineUsernameOrId = afterUpload[0];
        inlineApiKey = afterUpload[1];
        nameParts = afterUpload.slice(2);
      } else {
        nameParts = afterUpload;
      }
    } else if (hasInlineCredsAtRoot) {
      inlineUsernameOrId = filteredArgs[0];
      inlineApiKey = filteredArgs[1];
      nameParts = filteredArgs.slice(2);
    }

    const meshName = (nameParts.join(' ').trim() || `baxdev_mesh_${Date.now().toString().slice(-4)}`).slice(0, 50);
    const safeFileBase = meshName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'baxdev_mesh';

    try {
      const meshDepth = wantsTipis ? 0.28 : 0.5;
      const mesh = await convertImageToMesh(imageBuffer, {
        removeBg: true,
        tolerance: 30,
        size: 10,
        depth: meshDepth,
        smoothness: wantsHalus ? 1.0 : 0.95,
        bevelSegments: wantsHalus ? 16 : 14,
        mtlFilename: `${safeFileBase}.mtl`,
        textureFilename: `${safeFileBase}_texture.png`,
      });

      const cachedMesh: CachedGeneratedMesh = {
        robloxMeshBuffer: mesh.robloxMeshBuffer,
        objBuffer: mesh.objBuffer,
        mtlBuffer: mesh.mtlBuffer,
        texturePngBuffer: mesh.texturePngBuffer,
        meshName,
        safeFileBase,
        vertexCount: mesh.vertexCount,
        triangleCount: mesh.triangleCount,
        gridCols: mesh.gridCols,
        gridRows: mesh.gridRows,
        modeLabel: mesh.modeLabel,
        createdAt: Date.now(),
      };
      pendingMeshCache.set(waPhone, cachedMesh);

      store.addLog(
        'INFO',
        'WA_MESH',
        `Generated cutout mesh (${mesh.gridCols}x${mesh.gridRows}, ${mesh.triangleCount} tris, ${mesh.modeLabel}) for +${waPhone}`,
      );

      await sendButtons(waJid, {
        title: 'PREVIEW CUTOUT MESH (.OBJ)',
        subtitle: `${meshName} · ${mesh.modeLabel}`,
        imageBuffer: mesh.previewBuffer,
        body: [
          '┌─❖ PREVIEW CUTOUT MESH SIAP',
          `│ Nama      : ${meshName}`,
          `│ Resolusi  : ${mesh.gridCols}x${mesh.gridRows}`,
          `│ Detail    : ${mesh.vertexCount} vertices · ${mesh.triangleCount} triangles`,
          `│ Ketebalan : ${meshDepth} · ${mesh.modeLabel}`,
          '│ ▸ Pilih tombol di bawah:',
          '│   • Download OBJ (.meshobj)',
          '│   • Download Texture (.meshtexture)',
          '│   • Upload ke Roblox Mesh & Texture (.meshupload)',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.meshobj', text: 'Download OBJ' },
          { id: '.meshtexture', text: 'Download Texture' },
          { id: '.meshupload', text: 'Upload' },
        ],
      });

      if (shouldUpload) {
        const uploaded = await uploadGeneratedMeshToRoblox({
          waJid,
          waPhone,
          mesh: cachedMesh,
          inlineUsernameOrId,
          inlineApiKey,
          sendText,
          sendButtons,
        });
        return uploaded ? 'success' : 'failed';
      }
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal mengonversi gambar ke mesh: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.kick') {
    if (!isGroup || !getGroupMetadata || !kickGroupParticipants) {
      await sendText(waJid, 'Perintah .kick hanya dapat digunakan di dalam grup WhatsApp.');
      return 'failed';
    }

    const meta = await getGroupMetadata();
    if (!meta) {
      await sendText(waJid, 'Gagal mengambil metadata grup.');
      return 'failed';
    }

    const senderParticipant = meta.participants.find((p) => isParticipantMatch(p, senderJid));
    const senderIsGroupAdmin =
      senderParticipant?.admin === 'admin' || senderParticipant?.admin === 'superadmin';
    if (!isOwner && !senderIsGroupAdmin) {
      await sendText(waJid, 'Akses ditolak. Hanya Admin Grup atau Owner Bot yang dapat menggunakan .kick.');
      return 'failed';
    }

    const botParticipant = meta.participants.find(
      (p) => isParticipantMatch(p, botJid) || isParticipantMatch(p, botLid),
    );
    const botIsAdmin = botParticipant?.admin === 'admin' || botParticipant?.admin === 'superadmin';
    if (!botIsAdmin) {
      await sendText(waJid, 'Bot harus dijadikan Admin Grup terlebih dahulu agar bisa menggunakan .kick.');
      return 'failed';
    }

    const targetJids = new Set<string>();
    for (const mj of mentionedJids) {
      const matched = meta.participants.find((p) => isParticipantMatch(p, mj));
      if (matched) targetJids.add(matched.id);
    }
    if (quotedParticipant) {
      const matched = meta.participants.find((p) => isParticipantMatch(p, quotedParticipant));
      if (matched) targetJids.add(matched.id);
    }
    for (const part of restParts) {
      const cleanNum = normalizeWaPhone(part);
      if (cleanNum.length >= 7) {
        const matched = meta.participants.find((p) => isParticipantMatch(p, `${cleanNum}@s.whatsapp.net`));
        if (matched) targetJids.add(matched.id);
      }
    }

    if (targetJids.size === 0) {
      await sendText(waJid, 'Tag (@user), balas pesan target, atau ketik nomor target.\nContoh: .kick @member');
      return 'failed';
    }

    const removable: string[] = [];
    for (const tj of targetJids) {
      const p = meta.participants.find((x) => x.id === tj);
      if (!p) continue;
      if (botParticipant && p.id === botParticipant.id) continue;
      if (p.admin === 'superadmin') continue;
      removable.push(p.id);
    }

    if (removable.length === 0) {
      await sendText(waJid, 'Target tidak dapat dikeluarkan (pemilik grup atau bot sendiri).');
      return 'failed';
    }

    try {
      await kickGroupParticipants(removable);
      store.addLog('WARN', 'WA_GROUP_KICK', `Kicked ${removable.length} participant(s) in ${meta.subject} by +${waPhone}`);
      await sendText(waJid, `Berhasil mengeluarkan ${removable.length} anggota dari grup ${meta.subject}.`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal mengeluarkan anggota: ${err instanceof Error ? err.message : 'kesalahan grup'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.hidetag') {
    if (!isGroup || !getGroupMetadata || !sendHidetag) {
      await sendText(waJid, 'Perintah .hidetag hanya dapat digunakan di dalam grup WhatsApp.');
      return 'failed';
    }

    const meta = await getGroupMetadata();
    if (!meta) {
      await sendText(waJid, 'Gagal mengambil daftar anggota grup.');
      return 'failed';
    }

    const senderParticipant = meta.participants.find((p) => isParticipantMatch(p, senderJid));
    const senderIsGroupAdmin =
      senderParticipant?.admin === 'admin' || senderParticipant?.admin === 'superadmin';
    if (!isOwner && !senderIsGroupAdmin) {
      await sendText(waJid, 'Akses ditolak. Hanya Admin Grup atau Owner Bot yang dapat menggunakan .hidetag.');
      return 'failed';
    }

    const bodyMsg =
      rawText.replace(/^\.hidetag\b/i, '').trim() ||
      quotedText ||
      'Perhatian untuk seluruh anggota grup.';
    const mentions = meta.participants.map((p) => p.id).filter(Boolean);

    try {
      await sendHidetag(waJid, bodyMsg, mentions);
      store.addLog('INFO', 'WA_HIDETAG', `Hidetag sent to ${mentions.length} members in ${meta.subject}`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal mengirim hidetag: ${err instanceof Error ? err.message : 'kesalahan grup'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.tt' || cmd === '.tiktok' || cmd === '.ttmp3' || cmd === '.tiktokmp3') {
    const isAudioOnly = cmd === '.ttmp3' || cmd === '.tiktokmp3';
    const rawCandidate = restParts.join(' ').trim() || quotedText || '';
    const extracted = extractUrls(rawCandidate);
    const targetUrl = extracted[0] || '';

    if (!targetUrl) {
      await sendButtons(waJid, {
        title: isAudioOnly ? 'DOWNLOAD AUDIO TIKTOK (.ttmp3)' : 'DOWNLOAD VIDEO TIKTOK (.tt)',
        body: [
          `┌─❖ ${isAudioOnly ? 'TIKTOK MP3 DOWNLOADER' : 'TIKTOK VIDEO DOWNLOADER'}`,
          `│ ▸ ${cmd} <link tiktok>`,
          '│    ↳ Contoh: .tt https://vt.tiktok.com/...',
          '│    ↳ Audio MP3: .ttmp3 https://vt.tiktok.com/...',
          '│    ↳ Bisa juga reply pesan berisi link TikTok',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    const validated = validatePlatformMediaUrl(targetUrl);
    if (!validated.valid || validated.platform !== 'tiktok') {
      await sendText(
        waJid,
        'Link tidak valid. Masukkan tautan TikTok yang valid (tiktok.com, vt.tiktok.com, atau vm.tiktok.com).',
      );
      return 'failed';
    }

    try {
      const media = await resolveTikTokMedia(validated.url);
      const safeFileBase =
        media.title.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 36) || 'tiktok_media';

      if (isAudioOnly) {
        let audioBuffer: Buffer | null = null;
        let audioMime = 'audio/mpeg';

        if (media.binaryBuffer && media.binaryKind === 'audio') {
          audioBuffer = media.binaryBuffer;
          if (media.contentType && !media.contentType.includes('mpeg')) {
            audioBuffer = await extractMp3FromBuffer(media.binaryBuffer, 45);
          }
        } else if (media.audioUrl) {
          const downloaded = await downloadExternalMediaBuffer(media.audioUrl, 40);
          audioBuffer = downloaded.buffer;
          if (downloaded.contentType.includes('video/') || !downloaded.contentType.includes('mpeg')) {
            try {
              audioBuffer = await extractMp3FromBuffer(downloaded.buffer, 40);
              audioMime = 'audio/mpeg';
            } catch {
              audioMime = downloaded.contentType || 'audio/mpeg';
            }
          }
        } else if (media.videoUrl || media.wmVideoUrl || media.binaryBuffer) {
          const vidBuf =
            media.binaryBuffer ||
            (await downloadExternalMediaBuffer(media.videoUrl || media.wmVideoUrl!, 45)).buffer;
          audioBuffer = await extractMp3FromBuffer(vidBuf, 45);
          audioMime = 'audio/mpeg';
        }

        if (!audioBuffer) {
          throw new Error('Audio tidak ditemukan pada tautan TikTok tersebut');
        }

        if (sendAudio) {
          await sendAudio(waJid, audioBuffer, audioMime, `${safeFileBase}.mp3`);
        } else {
          await sendDocument(
            waJid,
            audioBuffer,
            `${safeFileBase}.mp3`,
            audioMime,
            `${media.title}${media.author ? ` · ${media.author}` : ''}`,
          );
        }

        store.addLog('INFO', 'WA_TIKTOK_MP3', `Sent TikTok MP3 "${media.title.slice(0, 50)}" to +${waPhone}`);
        return 'success';
      }

      // Video / Slideshow mode (.tt / .tiktok)
      if (
        media.imageUrls &&
        media.imageUrls.length > 0 &&
        !media.videoUrl &&
        !media.hdVideoUrl &&
        !media.wmVideoUrl &&
        !media.binaryBuffer
      ) {
        const slides = media.imageUrls.slice(0, 10);
        const slideCaption = [
          `┌─❖ TIKTOK SLIDESHOW (${slides.length} foto)`,
          `│ Judul  : ${media.title}`,
          ...(media.author ? [`│ Author : ${media.author}`] : []),
          `│ Sumber : ${media.provider}`,
          '└─────────────────────',
        ].join('\n');

        for (let i = 0; i < slides.length; i += 1) {
          const imgRes = await downloadExternalMediaBuffer(slides[i], 15);
          if (sendImage) {
            await sendImage(waJid, imgRes.buffer, i === 0 ? slideCaption : undefined);
          } else {
            await sendDocument(
              waJid,
              imgRes.buffer,
              `${safeFileBase}_${i + 1}.jpg`,
              imgRes.contentType || 'image/jpeg',
              i === 0 ? slideCaption : undefined,
            );
          }
        }

        if (media.audioUrl && sendAudio) {
          try {
            const aud = await downloadExternalMediaBuffer(media.audioUrl, 25);
            await sendAudio(waJid, aud.buffer, 'audio/mpeg', `${safeFileBase}.mp3`);
          } catch {
            // optional slideshow audio
          }
        }

        store.addLog('INFO', 'WA_TIKTOK', `Sent TikTok slideshow (${slides.length} imgs) to +${waPhone}`);
        return 'success';
      }

      let videoBuffer: Buffer | null =
        media.binaryBuffer && media.binaryKind === 'video' ? media.binaryBuffer : null;

      if (!videoBuffer) {
        const candidates = Array.from(
          new Set([media.videoUrl, media.hdVideoUrl, media.wmVideoUrl].filter((u): u is string => Boolean(u))),
        );
        let lastErr: Error | null = null;
        for (const candidateUrl of candidates) {
          try {
            const downloaded = await downloadExternalMediaBuffer(candidateUrl, 50);
            videoBuffer = downloaded.buffer;
            break;
          } catch (dlErr) {
            lastErr = dlErr instanceof Error ? dlErr : new Error('Download failed');
          }
        }
        if (!videoBuffer) {
          throw lastErr || new Error('Gagal mengunduh file video TikTok');
        }
      }

      const caption = [
        '┌─❖ BAXDEV TIKTOK DOWNLOADER',
        `│ Judul  : ${media.title}`,
        ...(media.author ? [`│ Author : ${media.author}`] : []),
        `│ Ukuran : ${(videoBuffer.length / (1024 * 1024)).toFixed(2)} MB`,
        `│ Sumber : ${media.provider}`,
        '└─────────────────────',
      ].join('\n');

      if (sendVideo && videoBuffer.length <= 45 * 1024 * 1024) {
        try {
          await sendVideo(waJid, videoBuffer, caption);
        } catch {
          await sendDocument(waJid, videoBuffer, `${safeFileBase}.mp4`, 'video/mp4', caption);
        }
      } else {
        await sendDocument(waJid, videoBuffer, `${safeFileBase}.mp4`, 'video/mp4', caption);
      }

      store.addLog('INFO', 'WA_TIKTOK', `Sent TikTok video "${media.title.slice(0, 50)}" to +${waPhone}`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal mengunduh media TikTok: ${err instanceof Error ? err.message : 'kesalahan jaringan'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.yt' || cmd === '.ytmp3' || cmd === '.ytdl') {
    const rawCandidate = restParts.join(' ').trim() || quotedText || '';
    const extracted = extractUrls(rawCandidate);
    const targetUrl = extracted[0] || '';

    if (!targetUrl) {
      await sendButtons(waJid, {
        title: 'DOWNLOAD AUDIO YOUTUBE (.ytmp3)',
        body: [
          '┌─❖ YOUTUBE MP3 DOWNLOADER',
          `│ ▸ ${cmd} <link youtube>`,
          '│    ↳ Contoh: .ytmp3 https://youtu.be/...',
          '│    ↳ Bisa juga reply pesan berisi link YouTube',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    const validated = validatePlatformMediaUrl(targetUrl);
    if (!validated.valid || validated.platform !== 'youtube') {
      await sendText(
        waJid,
        'Link tidak valid. Masukkan tautan YouTube yang valid (youtube.com, youtu.be, atau music.youtube.com).',
      );
      return 'failed';
    }

    try {
      const resolved = await resolveYoutubeAudio(validated.url);
      const safeFileBase =
        resolved.title.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 42) || 'youtube_audio';
      const maxSizeMb = Math.max(25, store.getSettings().maxFileSizeMb || 35);
      const tempPath = await downloadToTempFile({
        url: resolved.audioUrl,
        maxSizeMb,
      });

      const fsMod = await import('node:fs');
      let audioBuffer: Buffer;
      try {
        const rawBuf = fsMod.readFileSync(tempPath);
        const isAlreadyMp3 =
          rawBuf.subarray(0, 3).toString('ascii') === 'ID3' ||
          (rawBuf[0] === 0xff && (rawBuf[1] & 0xe0) === 0xe0);
        audioBuffer = isAlreadyMp3 ? rawBuf : await extractMp3FromBuffer(rawBuf, maxSizeMb);
      } finally {
        try {
          if (fsMod.existsSync(tempPath)) fsMod.unlinkSync(tempPath);
        } catch {
          // ignore temp delete failure
        }
      }

      if (sendAudio) {
        await sendAudio(waJid, audioBuffer, 'audio/mpeg', `${safeFileBase}.mp3`, false);
      } else {
        await sendDocument(
          waJid,
          audioBuffer,
          `${safeFileBase}.mp3`,
          'audio/mpeg',
          `${resolved.title} · ${resolved.provider}`,
        );
      }
      store.addLog('INFO', 'WA_YOUTUBE_MP3', `Sent YouTube MP3 "${resolved.title.slice(0, 50)}" to +${waPhone}`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal mengunduh audio YouTube: ${err instanceof Error ? err.message : 'kesalahan jaringan'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.hd' || cmd === '.hddoc') {
    const rawArgs = rawText.replace(/^\.(hd|hddoc)\b/i, '').trim();
    const sendAsDoc =
      cmd === '.hddoc' || /\b(doc|dokumen|document|--doc)\b/i.test(rawArgs);

    try {
      const imgBuf = getImageBuffer ? await getImageBuffer() : null;
      if (!imgBuf || imgBuf.length === 0) {
        await sendButtons(waJid, {
          title: 'ENHANCE GAMBAR HD (.hd)',
          body: [
            '┌─❖ TINGKATKAN KUALITAS GAMBAR (HD)',
            '│ ▸ Kirim foto dengan caption *.hd* (hasil foto)',
            '│ ▸ Kirim foto dengan caption *.hd doc* (hasil dokumen PNG)',
            '│ ▸ Bisa juga balas (reply) foto orang lain maupun foto sendiri',
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
      }

      const hd = await enhanceImageToHd(imgBuf);
      const caption = [
        '┌─❖ BAXDEV HD IMAGE',
        `│ ▸ Resolusi Awal : ${hd.originalWidth} × ${hd.originalHeight} px`,
        `│ ▸ Resolusi HD   : ${hd.hdWidth} × ${hd.hdHeight} px (${hd.scaleFactor}x)`,
        `│ ▸ Format Kirim  : ${sendAsDoc ? 'Dokumen PNG (Tanpa Kompresi)' : 'Foto HD'}`,
        '└─────────────────────',
      ].join('\n');

      if (sendAsDoc) {
        await sendDocument(
          waJid,
          hd.documentBuffer,
          `baxdev-hd-${hd.hdWidth}x${hd.hdHeight}.png`,
          'image/png',
          caption,
        );
      } else if (sendImage) {
        await sendImage(waJid, hd.photoBuffer, caption);
      } else {
        await sendDocument(
          waJid,
          hd.documentBuffer,
          `baxdev-hd-${hd.hdWidth}x${hd.hdHeight}.png`,
          'image/png',
          caption,
        );
      }

      store.addLog(
        'INFO',
        'WA_HD',
        `Enhanced image ${hd.originalWidth}x${hd.originalHeight} -> ${hd.hdWidth}x${hd.hdHeight} (doc=${sendAsDoc}) for +${waPhone}`,
      );
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal memproses gambar HD: ${err instanceof Error ? err.message : 'kesalahan pemrosesan gambar'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.toimg' || cmd === '.toimage') {
    try {
      const rawBuf = getStickerBuffer
        ? await getStickerBuffer()
        : getImageBuffer
          ? await getImageBuffer()
          : null;
      if (!rawBuf || rawBuf.length === 0) {
        await sendButtons(waJid, {
          title: 'STIKER KE GAMBAR (.toimg)',
          body: [
            '┌─❖ UBAH STIKER JADI GAMBAR PNG',
            '│ ▸ Balas (reply) stiker lalu ketik .toimg',
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
      }
      const pngBuffer = await stickerToPngBuffer(rawBuf);
      if (sendImage) {
        await sendImage(waJid, pngBuffer, 'Stiker berhasil dikonversi ke PNG.');
      } else {
        await sendDocument(waJid, pngBuffer, `sticker-${Date.now()}.png`, 'image/png');
      }
      store.addLog('INFO', 'WA_TOIMG', `Converted sticker to PNG for +${waPhone}`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal mengonversi stiker ke gambar: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.tomp4' || cmd === '.togif') {
    try {
      const rawBuf = getStickerBuffer
        ? await getStickerBuffer()
        : getImageBuffer
          ? await getImageBuffer()
          : null;
      if (!rawBuf || rawBuf.length === 0) {
        await sendButtons(waJid, {
          title: 'STIKER ANIMASI KE VIDEO (.tomp4)',
          body: [
            '┌─❖ UBAH STIKER ANIMASI JADI VIDEO MP4',
            '│ ▸ Balas (reply) stiker bergerak lalu ketik .tomp4',
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
      }
      const mp4Buffer = await animatedStickerToMp4Buffer(rawBuf);
      if (sendVideo) {
        await sendVideo(waJid, mp4Buffer, 'Stiker animasi berhasil dikonversi ke MP4.');
      } else {
        await sendDocument(waJid, mp4Buffer, `sticker-${Date.now()}.mp4`, 'video/mp4');
      }
      store.addLog('INFO', 'WA_TOMP4', `Converted animated sticker to MP4 for +${waPhone}`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal mengonversi stiker ke video: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.smeme') {
    if (!sendSticker) {
      await sendText(waJid, 'Pengirim stiker tidak tersedia saat ini.');
      return 'failed';
    }
    const rawArgs = rawText.replace(/^\.smeme\b/i, '').trim();
    const imgBuf = getImageBuffer ? await getImageBuffer() : null;
    if (!imgBuf || !rawArgs) {
      await sendButtons(waJid, {
        title: 'STIKER MEME (.smeme)',
        body: [
          '┌─❖ BUAT STIKER MEME',
          '│ ▸ Kirim / reply foto atau stiker dengan teks:',
          '│    ↳ .smeme Teks Atas | Teks Bawah',
          '│    ↳ .smeme Teks Bawah Saja',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return imgBuf ? 'failed' : 'success';
    }

    try {
      const parts = rawArgs.split('|');
      const topText = parts.length > 1 ? parts[0].trim() : '';
      const bottomText = parts.length > 1 ? parts.slice(1).join(' ').trim() : parts[0].trim();
      const memeSticker = await createMemeSticker(imgBuf, topText, bottomText, 'baxdev bot');
      await sendSticker(waJid, memeSticker);
      store.addLog('INFO', 'WA_SMEME', `Created .smeme sticker for +${waPhone}`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal membuat stiker meme: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.qc') {
    if (!sendSticker) {
      await sendText(waJid, 'Pengirim stiker tidak tersedia saat ini.');
      return 'failed';
    }
    const inputQuote = rawText.replace(/^\.qc\b/i, '').trim() || quotedText || '';
    if (!inputQuote) {
      await sendButtons(waJid, {
        title: 'QUOTE CHAT STICKER (.qc)',
        body: [
          '┌─❖ STIKER QUOTE CHAT',
          '│ ▸ .qc <teks kutipan>',
          '│ ▸ Atau balas (reply) pesan seseorang lalu ketik .qc',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    try {
      const displayAuthor =
        rawText.replace(/^\.qc\b/i, '').trim()
          ? senderName || `+${waPhone}`
          : quotedSenderName ||
            (quotedParticipant ? `+${jidBareNumber(quotedParticipant)}` : senderName || `+${waPhone}`);
      const stickerWebp = await createQuoteChatSticker(
        {
          text: inputQuote,
          senderName: displayAuthor,
        },
        'baxdev bot',
      );
      await sendSticker(waJid, stickerWebp);
      store.addLog('INFO', 'WA_QC', `Created .qc quote sticker for +${waPhone}`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal membuat quote sticker: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.tomp3' || cmd === '.vn' || cmd === '.toptt') {
    const isVoiceNote = cmd === '.vn' || cmd === '.toptt';
    try {
      const mediaBuf =
        (getAudioBuffer ? await getAudioBuffer() : null) ||
        (getVideoBuffer ? await getVideoBuffer() : null);
      if (!mediaBuf || mediaBuf.length === 0) {
        await sendButtons(waJid, {
          title: isVoiceNote ? 'KONVERSI KE VOICE NOTE (.vn)' : 'EKSTRAK MP3 (.tomp3)',
          body: [
            `┌─❖ ${isVoiceNote ? 'UBAH JADI VOICE NOTE (PTT)' : 'EKSTRAK AUDIO MP3'}`,
            `│ ▸ Kirim atau reply video / audio lalu ketik ${cmd}`,
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
      }

      if (isVoiceNote) {
        const vn = await convertBufferToVoiceNoteOgg(mediaBuf, 30);
        if (sendAudio) {
          await sendAudio(waJid, vn.buffer, 'audio/ogg; codecs=opus', 'voice-note.ogg', true);
        } else {
          await sendDocument(waJid, vn.buffer, 'voice-note.ogg', 'audio/ogg');
        }
        store.addLog('INFO', 'WA_VN', `Converted media to Voice Note (${vn.durationSec}s) for +${waPhone}`);
        return 'success';
      }

      const mp3Buf = await extractMp3FromBuffer(mediaBuf, 45);
      if (sendAudio) {
        await sendAudio(waJid, mp3Buf, 'audio/mpeg', `baxdev-audio-${Date.now()}.mp3`, false);
      } else {
        await sendDocument(waJid, mp3Buf, `baxdev-audio-${Date.now()}.mp3`, 'audio/mpeg');
      }
      store.addLog('INFO', 'WA_TOMP3', `Extracted MP3 for +${waPhone}`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal memproses audio: ${err instanceof Error ? err.message : 'kesalahan FFmpeg'}`,
      );
      return 'failed';
    }
  }

  if (
    cmd === '.bass' ||
    cmd === '.bassboost' ||
    cmd === '.nightcore' ||
    cmd === '.slow' ||
    cmd === '.reverb'
  ) {
    const effect: AudioEffectType =
      cmd === '.nightcore' ? 'nightcore' : cmd === '.slow' || cmd === '.reverb' ? 'slow' : 'bass';
    const effectLabel =
      effect === 'nightcore' ? 'Nightcore' : effect === 'slow' ? 'Slowed + Reverb' : 'Bass Boost';

    try {
      const mediaBuf =
        (getAudioBuffer ? await getAudioBuffer() : null) ||
        (getVideoBuffer ? await getVideoBuffer() : null);
      if (!mediaBuf || mediaBuf.length === 0) {
        await sendButtons(waJid, {
          title: `EFEK AUDIO ${effectLabel.toUpperCase()} (${cmd})`,
          body: [
            `┌─❖ EFEK AUDIO ${effectLabel.toUpperCase()}`,
            `│ ▸ Balas (reply) audio, VN, atau video lalu ketik ${cmd}`,
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
      }

      const processedBuf = await applyAudioEffectFilter(mediaBuf, effect, 35);
      if (sendAudio) {
        await sendAudio(waJid, processedBuf, 'audio/mpeg', `baxdev-${effect}.mp3`, false);
      } else {
        await sendDocument(
          waJid,
          processedBuf,
          `baxdev-${effect}.mp3`,
          'audio/mpeg',
          `Efek Audio: ${effectLabel}`,
        );
      }
      store.addLog('INFO', 'WA_AUDIO_FX', `Applied ${effectLabel} filter for +${waPhone}`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal menerapkan efek ${effectLabel}: ${err instanceof Error ? err.message : 'kesalahan FFmpeg'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.infogc') {
    if (!isGroup || !getGroupMetadata) {
      await sendText(waJid, 'Perintah .infogc hanya dapat digunakan di dalam grup WhatsApp.');
      return 'failed';
    }
    const meta = await getGroupMetadata();
    if (!meta) {
      await sendText(waJid, 'Gagal mengambil informasi grup.');
      return 'failed';
    }
    const adminCount = meta.participants.filter(
      (p) => p.admin === 'admin' || p.admin === 'superadmin',
    ).length;
    const ownerPart = meta.participants.find((p) => p.admin === 'superadmin');
    const ownerDisplay = ownerPart
      ? `+${jidBareNumber(ownerPart.phoneNumber || ownerPart.id)}`
      : meta.owner
        ? `+${jidBareNumber(meta.owner)}`
        : 'Tidak diketahui';
    const descPreview = meta.desc?.trim() ? meta.desc.trim().slice(0, 220) : 'Tidak ada deskripsi';

    await sendButtons(waJid, {
      title: 'INFORMASI GRUP WHATSAPP',
      body: [
        '┌─❖ DETAIL GRUP',
        `│ Nama Grup  : ${meta.subject}`,
        `│ ID Grup    : ${waJid}`,
        `│ Pemilik    : ${ownerDisplay}`,
        `│ Anggota    : ${meta.participants.length} member (${adminCount} admin)`,
        `│ Mode Chat  : ${meta.announce ? 'Hanya Admin (Tertutup)' : 'Semua Anggota (Terbuka)'}`,
        `│ Deskripsi  : ${descPreview}`,
        '└─────────────────────',
      ].join('\n'),
      buttons: [{ id: '.menu', text: 'Menu Utama' }],
    });
    return 'success';
  }

  if (cmd === '.tagall') {
    if (!isGroup || !getGroupMetadata || !sendHidetag) {
      await sendText(waJid, 'Perintah .tagall hanya dapat digunakan di dalam grup WhatsApp.');
      return 'failed';
    }
    const meta = await getGroupMetadata();
    if (!meta) {
      await sendText(waJid, 'Gagal mengambil daftar anggota grup.');
      return 'failed';
    }
    const senderParticipant = meta.participants.find((p) => isParticipantMatch(p, senderJid));
    const senderIsGroupAdmin =
      senderParticipant?.admin === 'admin' || senderParticipant?.admin === 'superadmin';
    if (!isOwner && !senderIsGroupAdmin) {
      await sendText(waJid, 'Akses ditolak. Hanya Admin Grup atau Owner Bot yang dapat menggunakan .tagall.');
      return 'failed';
    }

    const note = rawText.replace(/^\.tagall\b/i, '').trim() || quotedText || 'Perhatian untuk semua anggota!';
    const mentions = meta.participants.map((p) => p.id).filter(Boolean);
    const mentionLines = meta.participants.map((p) => {
      const num = jidBareNumber(p.phoneNumber || p.id) || p.id.replace(/@.*/, '');
      return `│ ▸ @${num}`;
    });
    const textBody = [
      `┌─❖ TAG ALL · ${meta.subject} (${mentions.length})`,
      `│ Pesan: ${note}`,
      '│',
      ...mentionLines,
      '└─────────────────────',
    ].join('\n');

    try {
      await sendHidetag(waJid, textBody, mentions);
      store.addLog('INFO', 'WA_TAGALL', `Tagged ${mentions.length} members in ${meta.subject}`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal mengirim tagall: ${err instanceof Error ? err.message : 'kesalahan grup'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.group' || cmd === '.gc') {
    if (!isGroup || !getGroupMetadata || !groupSettingUpdate) {
      await sendText(waJid, 'Perintah .group hanya dapat digunakan di dalam grup WhatsApp.');
      return 'failed';
    }
    const meta = await getGroupMetadata();
    if (!meta) {
      await sendText(waJid, 'Gagal mengambil metadata grup.');
      return 'failed';
    }
    const senderParticipant = meta.participants.find((p) => isParticipantMatch(p, senderJid));
    const senderIsGroupAdmin =
      senderParticipant?.admin === 'admin' || senderParticipant?.admin === 'superadmin';
    if (!isOwner && !senderIsGroupAdmin) {
      await sendText(waJid, 'Akses ditolak. Hanya Admin Grup atau Owner Bot yang dapat mengatur grup.');
      return 'failed';
    }
    const botParticipant = meta.participants.find(
      (p) => isParticipantMatch(p, botJid) || isParticipantMatch(p, botLid),
    );
    const botIsAdmin = botParticipant?.admin === 'admin' || botParticipant?.admin === 'superadmin';
    if (!botIsAdmin) {
      await sendText(waJid, 'Bot harus dijadikan Admin Grup terlebih dahulu.');
      return 'failed';
    }

    const arg = (restParts[0] || '').toLowerCase();
    if (arg !== 'open' && arg !== 'buka' && arg !== 'close' && arg !== 'tutup') {
      await sendButtons(waJid, {
        title: 'PENGATURAN CHAT GRUP (.group)',
        body: [
          '┌─❖ ATUR IZIN PESAN GRUP',
          '│ ▸ .group open   : Semua anggota bisa kirim pesan',
          '│ ▸ .group close  : Hanya Admin yang bisa kirim pesan',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.group open', text: 'Buka Grup' },
          { id: '.group close', text: 'Tutup Grup' },
        ],
      });
      return 'success';
    }

    const closeMode = arg === 'close' || arg === 'tutup';
    try {
      await groupSettingUpdate(closeMode ? 'announcement' : 'not_announcement');
      await sendText(
        waJid,
        closeMode
          ? `Grup "${meta.subject}" berhasil DITUTUP (hanya Admin yang dapat mengirim pesan).`
          : `Grup "${meta.subject}" berhasil DIBUKA (semua anggota dapat mengirim pesan).`,
      );
      store.addLog('INFO', 'WA_GROUP_SETTING', `Group ${meta.subject} set to ${closeMode ? 'closed' : 'open'} by +${waPhone}`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal mengubah pengaturan grup: ${err instanceof Error ? err.message : 'kesalahan grup'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.promote' || cmd === '.demote' || cmd === '.add') {
    const groupActionFn = groupParticipantsAction;
    if (!isGroup || !getGroupMetadata || !groupActionFn) {
      await sendText(waJid, `Perintah ${cmd} hanya dapat digunakan di dalam grup WhatsApp.`);
      return 'failed';
    }

    const meta = await getGroupMetadata();
    if (!meta) {
      await sendText(waJid, 'Gagal mengambil metadata grup.');
      return 'failed';
    }

    const senderParticipant = meta.participants.find((p) => isParticipantMatch(p, senderJid));
    const senderIsGroupAdmin =
      senderParticipant?.admin === 'admin' || senderParticipant?.admin === 'superadmin';
    if (!isOwner && !senderIsGroupAdmin) {
      await sendText(waJid, `Akses ditolak. Hanya Admin Grup atau Owner Bot yang dapat menggunakan ${cmd}.`);
      return 'failed';
    }

    const botParticipant = meta.participants.find(
      (p) => isParticipantMatch(p, botJid) || isParticipantMatch(p, botLid),
    );
    const botIsAdmin = botParticipant?.admin === 'admin' || botParticipant?.admin === 'superadmin';
    if (!botIsAdmin) {
      await sendText(waJid, `Bot harus dijadikan Admin Grup terlebih dahulu untuk ${cmd}.`);
      return 'failed';
    }

    if (cmd === '.add') {
      const nums = restParts
        .map((p) => normalizeWaPhone(p))
        .filter((n) => n.length >= 7);
      if (nums.length === 0) {
        await sendText(waJid, 'Masukkan nomor yang ingin ditambahkan.\nContoh: .add 6281234567890');
        return 'failed';
      }
      const addJids = nums.map((n) => `${n}@s.whatsapp.net`);
      try {
        await groupActionFn('add', addJids);
        await sendText(waJid, `Permintaan menambahkan ${addJids.length} nomor ke grup ${meta.subject} telah diproses.`);
        store.addLog('INFO', 'WA_GROUP_ADD', `Added ${nums.join(',')} to ${meta.subject} by +${waPhone}`);
        return 'success';
      } catch (err) {
        await sendText(
          waJid,
          `Gagal menambahkan anggota: ${err instanceof Error ? err.message : 'privasi target mungkin membatasi undangan'}`,
        );
        return 'failed';
      }
    }

    const targetJids = new Set<string>();
    for (const mj of mentionedJids) {
      const matched = meta.participants.find((p) => isParticipantMatch(p, mj));
      if (matched) targetJids.add(matched.id);
    }
    if (quotedParticipant) {
      const matched = meta.participants.find((p) => isParticipantMatch(p, quotedParticipant));
      if (matched) targetJids.add(matched.id);
    }
    for (const part of restParts) {
      const cleanNum = normalizeWaPhone(part);
      if (cleanNum.length >= 7) {
        const matched = meta.participants.find((p) => isParticipantMatch(p, `${cleanNum}@s.whatsapp.net`));
        if (matched) targetJids.add(matched.id);
      }
    }

    if (targetJids.size === 0) {
      await sendText(waJid, `Tag (@user), balas pesan target, atau ketik nomor target.\nContoh: ${cmd} @member`);
      return 'failed';
    }

    const targets = Array.from(targetJids).filter((id) => !(botParticipant && id === botParticipant.id));
    if (targets.length === 0) {
      await sendText(waJid, 'Target tidak valid.');
      return 'failed';
    }

    const action = cmd === '.promote' ? 'promote' : 'demote';
    try {
      await groupActionFn(action, targets);
      await sendText(
        waJid,
        action === 'promote'
          ? `Berhasil menaikkan ${targets.length} anggota menjadi Admin di ${meta.subject}.`
          : `Berhasil menurunkan status Admin dari ${targets.length} anggota di ${meta.subject}.`,
      );
      store.addLog('INFO', `WA_GROUP_${action.toUpperCase()}`, `${action} ${targets.length} in ${meta.subject} by +${waPhone}`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal ${action} anggota: ${err instanceof Error ? err.message : 'kesalahan grup'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.linkgc' || cmd === '.revoke') {
    if (!isGroup || !getGroupMetadata || !getGroupInviteCode || !revokeGroupInviteCode) {
      await sendText(waJid, `Perintah ${cmd} hanya dapat digunakan di dalam grup WhatsApp.`);
      return 'failed';
    }
    const meta = await getGroupMetadata();
    if (!meta) {
      await sendText(waJid, 'Gagal mengambil metadata grup.');
      return 'failed';
    }
    const senderParticipant = meta.participants.find((p) => isParticipantMatch(p, senderJid));
    const senderIsGroupAdmin =
      senderParticipant?.admin === 'admin' || senderParticipant?.admin === 'superadmin';
    if (!isOwner && !senderIsGroupAdmin) {
      await sendText(waJid, `Akses ditolak. Hanya Admin Grup atau Owner Bot yang dapat menggunakan ${cmd}.`);
      return 'failed';
    }
    const botParticipant = meta.participants.find(
      (p) => isParticipantMatch(p, botJid) || isParticipantMatch(p, botLid),
    );
    const botIsAdmin = botParticipant?.admin === 'admin' || botParticipant?.admin === 'superadmin';
    if (!botIsAdmin) {
      await sendText(waJid, 'Bot harus dijadikan Admin Grup terlebih dahulu.');
      return 'failed';
    }

    try {
      const code = cmd === '.revoke' ? await revokeGroupInviteCode() : await getGroupInviteCode();
      await sendButtons(waJid, {
        title: cmd === '.revoke' ? 'LINK GRUP DIRESET' : 'LINK UNDANGAN GRUP',
        body: [
          `┌─❖ ${meta.subject}`,
          `│ Link : https://chat.whatsapp.com/${code}`,
          ...(cmd === '.revoke' ? ['│ Status: Link lama sudah dinonaktifkan.'] : []),
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          ...(cmd === '.linkgc' ? [{ id: '.revoke', text: 'Reset Link' }] : []),
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal mengambil/reset link grup: ${err instanceof Error ? err.message : 'kesalahan grup'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.calc' || cmd === '.hitung') {
    const expr = rawText.replace(/^\.(calc|hitung)\b/i, '').trim() || quotedText || '';
    if (!expr) {
      await sendButtons(waJid, {
        title: 'KALKULATOR CEPAT (.calc)',
        body: [
          '┌─❖ KALKULATOR CEPAT',
          '│ ▸ .calc <ekspresi>',
          '│    ↳ Contoh: .calc (125 * 4) + 50 / 2',
          '│    ↳ Operator: +  -  *  /  %  ^  ( )',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }
    try {
      const result = evaluateMathExpression(expr);
      const formatted = Number.isInteger(result) ? String(result) : Number(result.toFixed(8)).toString();
      await sendButtons(waJid, {
        title: 'HASIL PERHITUNGAN',
        body: [
          '┌─❖ KALKULATOR',
          `│ Rumus : ${expr}`,
          `│ Hasil : ${formatted}`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal menghitung: ${err instanceof Error ? err.message : 'ekspresi tidak valid'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.owner') {
    await sendButtons(waJid, {
      title: 'OWNER BAXDEV BOT',
      body: [
        '┌─❖ KONTAK OWNER BOT',
        `│ Nomor WA : +${OWNER_PHONE}`,
        `│ Link WA  : https://wa.me/${OWNER_PHONE}`,
        '│ Layanan  : Upgrade VIP Unlimited & Bantuan Bot',
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.limit', text: 'Cek Kuota' },
        { id: '.menu', text: 'Menu Utama' },
      ],
    });
    return 'success';
  }

  return 'failed';
}
