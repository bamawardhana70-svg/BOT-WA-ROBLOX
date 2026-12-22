import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import sharp from 'sharp';
import {
  applyAudioEffectFilter,
  convertBufferToVoiceNoteOgg,
  downloadToTempFile,
  extractMp3FromBuffer,
  probeAudioFile,
  trimAudioBuffer,
  type AudioEffectType,
} from '../audio/ffmpeg.js';
import { OWNER_PHONE, normalizeWaPhone, store } from '../database/store.js';
import {
  downloadExternalMediaBuffer,
  resolveTikTokAudio,
  resolveTikTokMedia,
} from '../downloader/tiktok.js';
import { downloadUcCloudMedia, parseUcShareUrl } from '../downloader/uccloud.js';
import {
  resolveYoutubeAudio,
  resolveYoutubeVideo,
  searchYoutubeCandidatesUnderMaxDuration,
  searchYoutubeMetadata,
  searchYoutubeMetadataCandidates,
  verifyYoutubeWorkingLinks,
} from '../downloader/youtube.js';
import { generateAiMesh3d } from '../media/aiMesh3d.js';
import {
  VIDLIRIK_MAX_DURATION_SEC,
  pickBestYoutubeSyncCandidates,
  renderVidLirikVideo,
  searchLrcLibTracks,
  type LrcLibTrackResult,
  type VidLirikPreSyncedLyrics,
} from '../media/vidLirik.js';
import {
  SONG_DEFAULT_CLIP_SEC,
  SONG_MAX_DURATION_SEC,
  renderSongLyricsMotion,
  resolveSongTrackAndLyrics,
  type SongMotionRatio,
} from '../media/lyricsMotion/index.js';
import { enhanceImageToHd } from '../media/hd.js';
import { buildFotoLivePayload, type FotoLivePayload } from '../media/fotolive.js';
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
import {
  cancelUserQueue,
  deleteLocalUploadAudio,
  enqueueUploadBatch,
  getActiveBatchProgressForUser,
  storeLocalUploadAudio,
  subscribeBatchProgress,
  type BatchProgressSnapshot,
} from '../queue/worker.js';
import {
  fetchPrayerScheduleForDate,
  formatDailyScheduleMessage,
  getTimezoneShortLabel,
  normalizePrayerTimezone,
  searchPrayerCities,
  type PrayerTimeKey,
} from './prayer.js';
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
  BotPlatform,
  BotSendOptions,
  PendingBatchSession,
  PendingTrackDraft,
  PlaybackSpeed,
  TelegramSessionInfo,
  UploadQueueItem,
  WaMessageKeyLike,
  WhatsappSessionInfo,
} from '../types.js';
import type {
  ActiveMusicCallInfo,
  ClearMusicQueueResult,
  EnqueueMusicTrackParams,
  EnqueueMusicTrackResult,
  SkipMusicTrackResult,
  StartGroupMusicCallParams,
  StartMusicCallParams,
} from './voipCaller.js';
import {
  applyExtraImageEffect,
  calculateAgeInfo,
  calculateBmiInfo,
  checkDomainDnsAndHttp,
  compressImageBuffer,
  compressVideoBuffer,
  convertCurrency,
  convertEpochTimestamp,
  convertUnit,
  decodeJwtToken,
  decodeQrFromImageBuffer,
  editImageBuffer,
  fetchBmkgEarthquake,
  fetchCryptoPrice,
  fetchDictionaryDefinition,
  fetchGithubInfo,
  fetchNpmPackage,
  fetchRandomFactOrQuote,
  fetchWeatherForecast,
  fetchWebpageMetadata,
  fetchWikipediaSummary,
  generateQrPngBuffer,
  generateSecurePassword,
  hashText,
  inspectMediaBuffer,
  inspectTlsCertificate,
  lookupIpGeo,
  muteVideoBuffer,
  parseDurationMs,
  renderColorSwatchPng,
  synthesizeTtsMp3,
  traceShortLink,
} from '../tools/utilities.js';
import {
  NOKOS_MAX_SMS_AGE_MINUTES,
  createLiveTempMail,
  fetchNokosInboxFiltered,
  fetchTempMailInbox,
  gachaLiveNokos,
  gachaNokosForApp,
  generateGmailAliases,
  generateTempIdentityKit,
  getLastNokosAppForUser,
  getLastNokosForUser,
  getLastTempMailForUser,
  listNokosApps,
  listNokosNumbersByCountry,
  listSupportedNokosCountries,
  resolveNokosApp,
} from '../tools/tempAccountGacha.js';
import {
  convertVideoToLoopGifMp4,
  parseBlurAspect,
  renderBlurBackgroundImage,
  uploadMediaToPublicLink,
} from '../tools/mediaTools.js';
import {
  formatPhoneLookupBody,
  lookupPhoneMetadata,
} from '../tools/phoneLookup.js';
import {
  cloneGitHubRepoToZip,
  fetchGitHubRawFile,
  getLastClonedRepoForUser,
} from '../tools/gitClone.js';
import {
  deleteSiteForOwner,
  deployHtmlSite,
  deployZipSite,
  getPublicSiteBaseUrl,
  listSitesForOwner,
} from '../tools/publicHost.js';
import {
  downloadDracinPoster,
  fetchDracinDetail,
  fetchDracinSeasonal,
  formatDracinDetailCaption,
  formatDracinListCaption,
  getLastDracinList,
  rememberDracinList,
  searchDracin,
} from '../tools/dracin.js';
import {
  STICKERLY_DEFAULT_SEND_LIMIT,
  STICKERLY_MAX_SEND_LIMIT,
  buildStickerlyPackBundle,
  downloadStickerlyPack,
  formatStickerlyPreviewCaption,
  getStickerlySession,
  isStickerlyUrl,
  rememberStickerlySession,
  renderStickerlyPreviewGrid,
  searchStickerlyPacks,
} from '../tools/stickerly.js';
import {
  claimDailyCoins,
  createSuitDuel,
  getActiveQuizHint,
  getLeaderboard,
  getOrCreatePlayer,
  giveUpActiveGame,
  handleBlackjackAction,
  makeTttMove,
  playCoinflip,
  playSlot,
  playSuitBot,
  startBlackjack,
  startCakLontong,
  startFamily100,
  startHangman,
  startMathQuiz,
  startSusunKata,
  startTebakAngka,
  startTebakBendera,
  startTebakEmoji,
  startTebakKata,
  startTriviaQuiz,
  startTttGame,
  submitGameReply,
  transferPlayerCoins,
} from './games.js';
import {
  getRvoListenerStatus,
  logoutRvoListener,
  startRvoAndroidSocket,
} from './rvoListener.js';
import {
  answerApakah,
  answerKapankah,
  checkJodoh,
  checkKhodam,
  checkTraitMeter,
  createAttpStickerBuffer,
  createTtpStickerBuffer,
  fetchRandomAnimalPhoto,
  fetchRandomAnimeSfw,
  fetchRandomMeme,
  gachaCharacter,
  getRandomGalau,
  getRandomGombal,
  getRandomJoke,
  getRandomMotivasiAbsurd,
  getRandomPantun,
  getRandomRoast,
  getRandomTruthOrDare,
  rateAnything,
  renderKtpGabutPng,
  renderSertifikatLucuPng,
  renderTulisBukuPng,
  transformAlayText,
  transformEmojifyText,
  transformHalahText,
  transformReverseText,
  transformSpongebobText,
  type TraitMeterKind,
} from './fun.js';
import {
  captureWebsiteMedia,
  cloneWebsiteToHtml,
  getBrowserEnvironmentStatus,
  installBrowserEngine,
  lookupWhoisDomain,
  readWebPageContent,
  RENDER_JS_DEMOS,
  renderCodeCardImage,
  renderHtmlFileToMedia,
  renderHtmlToPdf,
  renderJsToMedia,
  renderWebPageToPdf,
  type HtmlFileRenderMode,
  type InstallableBrowserTarget,
  type RenderJsFormat,
  type SsWebMode,
} from './webRender.js';

import {
  canConsumePlainLiveWebReply,
  clickLiveWebCoordinates,
  closeLiveWebSession,
  controlLiveWeb,
  getActiveLiveWebSummary,
  openLiveWebHtmlSession,
  openLiveWebSession,
  recordLiveWebClip,
  tapLiveWebElement,
  typeIntoLiveWebElement,
  type LiveWebFrameResult,
  type LiveWebMode,
} from './liveWeb.js';
import {
  getAiChatTurnCount,
  resetAiChatSession,
  sendAiChatMessage,
} from './aiChat.js';

export interface QuickReplyButton {
  id: string;
  text: string;
}

export interface UrlButton {
  text: string;
  url: string;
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
  urlButtons?: UrlButton[];
}

export interface GroupParticipantInfo {
  id: string;
  phoneNumber?: string;
  lid?: string;
  username?: string;
  displayName?: string;
  admin: string | null;
}

export interface GroupMetadataInfo {
  subject: string;
  owner?: string;
  desc?: string;
  announce?: boolean;
  participants: GroupParticipantInfo[];
}

export type SendWaText = (
  jid: string,
  text: string,
  customImageBuffer?: Buffer,
  opts?: BotSendOptions,
) => Promise<WaMessageKeyLike | null | void>;
export type SendWaPlainText = (
  jid: string,
  text: string,
  opts?: BotSendOptions,
) => Promise<WaMessageKeyLike | null | void>;
export type SendWaButtons = (
  jid: string,
  options: SendButtonsOptions,
  opts?: BotSendOptions,
) => Promise<WaMessageKeyLike | null | void>;
export type SendWaSticker = (
  jid: string,
  stickerBuffer: Buffer,
  isAnimated?: boolean,
  opts?: BotSendOptions,
) => Promise<WaMessageKeyLike | null | void>;
export interface StickerPackPayload {
  name: string;
  publisher: string;
  description?: string;
  coverPng: Buffer;
  stickers: Array<{ data: Buffer; emojis?: string[] }>;
  packId?: string;
}
export type SendWaStickerPack = (
  jid: string,
  payload: StickerPackPayload,
  opts?: BotSendOptions,
) => Promise<WaMessageKeyLike | null | void>;
export type SendWaAudioSticker = (
  jid: string,
  payload: NativeAudioStickerPayload,
  opts?: BotSendOptions,
) => Promise<WaMessageKeyLike | null | void>;
export type SendWaImage = (
  jid: string,
  imageBuffer: Buffer,
  caption?: string,
  opts?: BotSendOptions,
) => Promise<WaMessageKeyLike | null | void>;
export type SendWaVideo = (
  jid: string,
  videoBuffer: Buffer,
  caption?: string,
  opts?: BotSendOptions,
) => Promise<WaMessageKeyLike | null | void>;
export type SendWaLivePhoto = (
  jid: string,
  payload: FotoLivePayload,
  caption?: string,
  opts?: BotSendOptions,
) => Promise<WaMessageKeyLike | null | void>;
export type SendWaAudio = (
  jid: string,
  audioBuffer: Buffer,
  mimetype?: string,
  fileName?: string,
  ptt?: boolean,
  opts?: BotSendOptions,
) => Promise<WaMessageKeyLike | null | void>;
export type DeleteWaMessage = (key?: WaMessageKeyLike | null) => Promise<boolean>;
export type EditWaMessage = (key: WaMessageKeyLike, text: string) => Promise<boolean>;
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
  kind: 'image' | 'video' | 'audio' | 'sticker' | 'document' | 'text';
  buffer: Buffer;
  mimetype: string;
  caption?: string;
  fileName?: string;
  textContent?: string;
  isViewOnce: boolean;
  ptt?: boolean;
}
export type GetViewOnceMedia = () => Promise<ViewOnceMediaResult | null>;
export type SendWaPoll = (
  jid: string,
  question: string,
  options: string[],
  selectableCount?: number,
) => Promise<WaMessageKeyLike | null | void>;
export type SendWaDocument = (
  jid: string,
  buffer: Buffer,
  filename: string,
  mimetype: string,
  caption?: string,
  opts?: BotSendOptions,
) => Promise<WaMessageKeyLike | null | void>;
export type GetGroupMetadata = () => Promise<GroupMetadataInfo | null>;
export type KickGroupParticipants = (jids: string[]) => Promise<void>;
export type GroupParticipantsAction = (
  action: 'add' | 'remove' | 'promote' | 'demote',
  jids: string[],
) => Promise<void>;
export type GroupSettingUpdate = (setting: 'announcement' | 'not_announcement') => Promise<void>;
export type GetGroupInviteCode = () => Promise<string>;
export type RevokeGroupInviteCode = () => Promise<string>;
export type SendHidetag = (
  jid: string,
  text: string,
  mentions: string[],
  opts?: BotSendOptions,
) => Promise<WaMessageKeyLike | null | void>;
export type CommandOutcome = 'success' | 'failed' | 'deferred';

const VALID_SPEEDS: PlaybackSpeed[] = ['1x', '1.25x', '1.5x', '2x', '3x', '4x'];

export const OWNER_COMMANDS = new Set([
  '.addvip',
  '.delvip',
  '.listvip',
  '.addadmin',
  '.deladmin',
  '.listadmin',
  '.setlimit',
  '.addlimit',
  '.dellimit',
  '.removelimit',
  '.hapuslimit',
  '.resetlimit',
  '.antispam',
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
  '.reconnect',
  '.installchrome',
  '.installbrowser',
  '.cekbrowser',
  '.browser',
  '.rvopair',
  '.rvostatus',
  '.rvologout',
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
  '.stickerly',
  '.stikerly',
  '.stikerlypick',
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
  '.ytmp4',
  '.ytvid',
  '.ytvideo',
  '.ytdl',
  '.ytmeta',
  '.meta',
  '.ytinfo',
  '.ytsearch',
  '.yts',
  '.ytterbaru',
  '.menumusic',
  '.musicmenu',
  '.music',
  '.musicgc',
  '.playgc',
  '.addmusic',
  '.qadd',
  '.antri',
  '.qmusic',
  '.antrian',
  '.musicqueue',
  '.mq',
  '.listmusic',
  '.skip',
  '.skipmusic',
  '.next',
  '.nextmusic',
  '.clearmusic',
  '.hapusantrian',
  '.clearmq',
  '.stopmusic',
  '.endcall',
  '.mutecall',
  '.unmutecall',
  '.uc',
  '.ucdl',
  '.uccloud',
  '.hd',
  '.hddoc',
  '.lyrics',
  '.lirik',
  '.short',
  '.tinyurl',
  '.tr',
  '.translate',
  '.cut',
  '.potong',
  '.afk',
  '.pushkontak',
  '.push',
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
  '.sholat',
  '.jadwalsholat',
  '.autosholat',
  '.id',
  '.myid',
  '.cekid',
  '.qr',
  '.qrcode',
  '.cuaca',
  '.weather',
  '.gempa',
  '.infogempa',
  '.kurs',
  '.currency',
  '.kripto',
  '.crypto',
  '.convert',
  '.konversi',
  '.wiki',
  '.wikipedia',
  '.unshort',
  '.ceklink',
  '.cekweb',
  '.dns',
  '.kompres',
  '.compress',
  '.kompresvid',
  '.compressvid',
  '.mutevid',
  '.nosound',
  '.mediainfo',
  '.imginfo',
  '.blur',
  '.bw',
  '.grayscale',
  '.rotate',
  '.putar',
  '.flip',
  '.remind',
  '.ingatkan',
  '.listremind',
  '.delremind',
  '.pass',
  '.password',
  '.base64',
  '.hash',
  '.pilih',
  '.choose',
  '.roll',
  '.dadu',
  '.rvo2',
  '.vv',
  '.readviewonce',
  '.upscale',
  '.game',
  '.games',
  '.susunkata',
  '.tebakkata',
  '.caklontong',
  '.tekateki',
  '.tebakbendera',
  '.tebakemoji',
  '.family100',
  '.f100',
  '.math',
  '.hitungcepat',
  '.trivia',
  '.hangman',
  '.huruf',
  '.tebakangka',
  '.suit',
  '.rps',
  '.ttt',
  '.tictactoe',
  '.bj',
  '.blackjack',
  '.hit',
  '.stand',
  '.double',
  '.slot',
  '.cf',
  '.coinflip',
  '.jawab',
  '.hint',
  '.clue',
  '.nyerah',
  '.skipgame',
  '.daily',
  '.claim',
  '.dompet',
  '.saldo',
  '.transfer',
  '.topgame',
  '.lb',
  '.leaderboard',
  '.tts',
  '.readqr',
  '.scanqr',
  '.cekssl',
  '.ssl',
  '.cekip',
  '.ip',
  '.kbbi',
  '.kamus',
  '.github',
  '.gh',
  '.npm',
  '.webmeta',
  '.preview',
  '.jwt',
  '.epoch',
  '.waktu',
  '.color',
  '.warna',
  '.invert',
  '.sepia',
  '.pixelate',
  '.circle',
  '.bulat',
  '.resize',
  '.bmi',
  '.diskon',
  '.splitbill',
  '.umur',
  '.uuid',
  '.regex',
  '.json',
  '.fakta',
  '.quotes',
  '.poll',
  '.fun',
  '.hiburan',
  '.lucu',
  '.jokes',
  '.joke',
  '.lawak',
  '.gombal',
  '.bucin',
  '.pantun',
  '.roast',
  '.roasting',
  '.truth',
  '.dare',
  '.tod',
  '.galau',
  '.baper',
  '.motivasi',
  '.bijak',
  '.alay',
  '.halah',
  '.hilih',
  '.huluh',
  '.heleh',
  '.holoh',
  '.balik',
  '.reverse',
  '.kocak',
  '.spongebob',
  '.emojify',
  '.khodam',
  '.cekkhodam',
  '.cekjodoh',
  '.jodoh',
  '.cekganteng',
  '.cekcantik',
  '.cekbucin',
  '.cekwibu',
  '.cekgabut',
  '.cekpintar',
  '.cekalay',
  '.ceksabar',
  '.cekhoki',
  '.kapankah',
  '.kapan',
  '.apakah',
  '.siapa',
  '.siapakah',
  '.rate',
  '.nilai',
  '.gacha',
  '.karakter',
  '.meme',
  '.memelucu',
  '.kucing',
  '.cat',
  '.anjing',
  '.dog',
  '.waifu',
  '.neko',
  '.tulis',
  '.nulis',
  '.sertifikat',
  '.ktp',
  '.ttp',
  '.attp',
  '.fotolive',
  '.livephoto',
  '.livepic',
  '.tofotolive',
  '.ai',
  '.ask',
  '.aichat',
  '.tanya',
  '.play',
  '.liveweb',
  '.weblive',
  '.browserplay',
  '.renderhtml',
  '.html',
  '.htmlrender',
  '.playhtml',
  '.cloneweb',
  '.clone',
  '.saveweb',
  '.grabweb',
  '.ssweb',
  '.ss',
  '.ssmobile',
  '.ssfull',
  '.ssvid',
  '.ssmp4',
  '.renderjs',
  '.renderjsx',
  '.jsx',
  '.jsximg',
  '.jsxmp4',
  '.motionjsx',
  '.motionmp4',
  '.jsxmotion',
  '.framermp4',
  '.tsx',
  '.tsximg',
  '.tsxmp4',
  '.reactmp4',
  '.remotion',
  '.remotionimg',
  '.remotionmp4',
  '.song',
  '.songmotion',
  '.lyricsmotion',
  '.lirikmotion',
  '.runjs',
  '.jsimg',
  '.jsmp4',
  '.html2img',
  '.html2mp4',
  '.web2img',
  '.web2mp4',
  '.codeimg',
  '.carbon',
  '.readweb',
  '.scrape',
  '.whois',
  '.rdap',
  '.web2pdf',
  '.pdfweb',
  '.html2pdf',
  '.vidlirik',
  '.lyricvid',
  '.codelirik',
  '.gachanokos',
  '.gachanokosid',
  '.nokos',
  '.nokosid',
  '.nokosapp',
  '.nokosapps',
  '.appnokos',
  '.menunokos',
  '.nokoslist',
  '.listnokos',
  '.gachawa',
  '.ceksms',
  '.ceknokos',
  '.tempmail',
  '.gachamail',
  '.emailtemp',
  '.cekmail',
  '.cekemail',
  '.gmailtemp',
  '.gmailalias',
  '.gachaakun',
  '.tempkit',
  '.gachaotp',
  '.tourl',
  '.tolink',
  '.img2link',
  '.vid2link',
  '.imglink',
  '.vidlink',
  '.linkmedia',
  '.qrlink',
  '.link2qr',
  '.blurbg',
  '.storybg',
  '.vid2gif',
  '.lacak',
  '.lacakno',
  '.lacaknomor',
  '.cekno',
  '.ceknomor',
  '.phonelookup',
  '.gitclone',
  '.clone',
  '.ghclone',
  '.githubdl',
  '.gitfile',
  '.ghfile',
  '.ghraw',
  '.public',
  '.host',
  '.hosting',
  '.deploy',
  '.pubhtml',
  '.webhost',
  '.updatesite',
  '.mysite',
  '.mysites',
  '.listsites',
  '.delsite',
  '.dracin',
  '.cdrama',
  '.dramachina',
  '.img3d',
  '.mesh3d',
  '.ai3d',
  '.meshrbx',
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
  const failedCount = results.length - successCount;
  const lines: string[] = [
    '╭━━━━━━━━━━━━━━━━━━━━━━━╮',
    '     BAXDEV UPLOAD RESULT',
    '╰━━━━━━━━━━━━━━━━━━━━━━━╯',
    '',
    `┌─❖ RINGKASAN (${successCount} Berhasil · ${failedCount} Gagal · Total ${results.length})`,
  ];

  const compact = results.length > 25;
  for (let idx = 0; idx < results.length; idx += 1) {
    const r = results[idx];
    if (compact) {
      if (r.status === 'SUCCESS' && r.assetId) {
        lines.push(`│ ${idx + 1}. ${r.title.slice(0, 42)} (${r.speed}) ➔ ✅ ${r.assetId}`);
      } else {
        lines.push(
          `│ ${idx + 1}. ${r.title.slice(0, 42)} (${r.speed}) ➔ ❌ ${(r.error || 'FAILED').slice(0, 48)}`,
        );
      }
    } else {
      lines.push(`│ ▸ ${r.title}`);
      lines.push(`│    ↳ Speed: ${r.speed} | Status: ${r.status}`);
      if (r.status === 'SUCCESS' && r.assetId) {
        lines.push(`│    ↳ Asset ID: ${r.assetId}`);
        lines.push(`│    ↳ Link: https://create.roblox.com/store/asset/${r.assetId}`);
      } else if (r.error) {
        lines.push(`│    ↳ Alasan: ${r.error}`);
      }
    }
  }
  lines.push('└─────────────────────');
  const joined = lines.join('\n').trim();
  if (joined.length > 18_000) {
    return `${joined.slice(0, 17_900)}\n... (terpotong, cek .library / .history untuk lengkapnya)`;
  }
  return joined;
}

function formatWibClockTime(): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jakarta',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(11, 19);
  }
}

function renderProgressBar(percent: number, width = 16): string {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const filled = Math.round((clamped / 100) * width);
  const empty = Math.max(0, width - filled);
  return `[${'█'.repeat(filled)}${'░'.repeat(empty)}]`;
}

function formatQueueStageProgress(status: UploadQueueItem['status']): {
  label: string;
  pct: number;
} {
  switch (status) {
    case 'DOWNLOADING':
      return { label: 'Unduh', pct: 25 };
    case 'PROCESSING SPEED':
      return { label: 'FFmpeg', pct: 55 };
    case 'UPLOADING':
      return { label: 'Upload', pct: 80 };
    case 'ROBLOX PROCESSING':
      return { label: 'Roblox', pct: 92 };
    case 'SUCCESS':
      return { label: 'Selesai', pct: 100 };
    case 'FAILED':
      return { label: 'Gagal', pct: 100 };
    default:
      return { label: 'Antre', pct: 0 };
  }
}

function formatUploadBatchProgressMessage(snapshot: BatchProgressSnapshot): string {
  const bar = renderProgressBar(snapshot.percent, 16);
  const header = snapshot.done ? 'UPLOAD SELESAI (100%)' : 'PROSES UPLOAD AUDIO';
  const lines: string[] = [
    `┌─❖ ${header}`,
    `│ Progres : ${bar} *${snapshot.percent}%*`,
    `│ Selesai : *${snapshot.completed}/${snapshot.total}* lagu`,
    `│ Status  : ${snapshot.successCount} sukses | ${snapshot.failedCount} gagal | ${snapshot.activeCount} proses | ${snapshot.waitingCount} antre`,
    '└─────────────────────',
  ];

  const activeItems = snapshot.items.filter(
    (it) =>
      it.status === 'DOWNLOADING' ||
      it.status === 'PROCESSING SPEED' ||
      it.status === 'UPLOADING' ||
      it.status === 'ROBLOX PROCESSING',
  );

  if (!snapshot.done && activeItems.length > 0) {
    lines.push('', '*Sedang Diproses:*');
    for (const item of activeItems.slice(0, 5)) {
      const stage = formatQueueStageProgress(item.status);
      const shortTitle =
        item.title.length > 34 ? `${item.title.slice(0, 33)}…` : item.title;
      lines.push(`- ${shortTitle} (${item.speed}) - ${stage.label} (${stage.pct}%)`);
    }
    if (activeItems.length > 5) {
      lines.push(`- ... dan ${activeItems.length - 5} lagu lainnya sedang berjalan`);
    }
  } else if (!snapshot.done && snapshot.waitingCount > 0) {
    lines.push('', `Menunggu giliran (${snapshot.waitingCount} lagu dalam antrean)...`);
  }

  const visibleLogs = snapshot.logs.slice(-10);
  if (visibleLogs.length > 0) {
    lines.push('', '*Log Proses:*');
    for (const entry of visibleLogs) {
      lines.push(entry);
    }
  }

  if (!snapshot.done) {
    lines.push('', '_Pesan ini diperbarui otomatis. Ketik .cancel untuk batalkan._');
  }

  const output = lines.join('\n');
  return output.length > 3800 ? `${output.slice(0, 3780)}\n…` : output;
}

function formatMetadataSearchProgressMessage(params: {
  title: string;
  completed: number;
  total: number;
  logs: string[];
}): string {
  const { title, completed, total, logs } = params;
  const percent = total <= 0 ? 100 : Math.min(100, Math.round((completed / total) * 100));
  const lines: string[] = [
    '┌─❖ MEMPROSES DAFTAR LAGU',
    `│ ${title}`,
    `│ Progres : ${renderProgressBar(percent, 16)} *${percent}%* (${completed}/${total})`,
    '└─────────────────────',
  ];
  const visibleLogs = logs.slice(-8);
  if (visibleLogs.length > 0) {
    lines.push('', '*Log Proses:*');
    for (const entry of visibleLogs) {
      lines.push(entry);
    }
  }
  const output = lines.join('\n');
  return output.length > 3800 ? `${output.slice(0, 3780)}\n…` : output;
}

function createLiveProgressEditor(opts: {
  sendInitial: (text: string) => Promise<WaMessageKeyLike | null | void>;
  editMessage?: EditWaMessage;
  minIntervalMs?: number;
}) {
  const minIntervalMs = opts.minIntervalMs ?? 1500;
  let msgKey: WaMessageKeyLike | null = null;
  let latestText = '';
  let lastSentText = '';
  let lastEditAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let chain: Promise<void> = Promise.resolve();
  let closed = false;
  let started = false;

  const enqueueEdit = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (closed || !opts.editMessage) return;
    chain = chain.then(async () => {
      if (closed || !msgKey?.id || !opts.editMessage) return;
      const targetText = latestText;
      if (!targetText || targetText === lastSentText) return;
      const ok = await opts.editMessage(msgKey, targetText).catch(() => false);
      if (ok) {
        lastSentText = targetText;
        lastEditAt = Date.now();
      }
    });
  };

  const scheduleEdit = () => {
    if (closed || !started || !msgKey?.id || !opts.editMessage) return;
    if (!latestText || latestText === lastSentText) return;
    const elapsed = Date.now() - lastEditAt;
    if (elapsed >= minIntervalMs) {
      enqueueEdit();
    } else if (!timer) {
      timer = setTimeout(() => {
        timer = null;
        enqueueEdit();
      }, minIntervalMs - elapsed);
    }
  };

  return {
    start: (initialText: string): Promise<WaMessageKeyLike | null> => {
      started = true;
      if (!latestText) {
        latestText = initialText;
      }
      const p = chain.then(async () => {
        const textToSend = latestText || initialText;
        const key = await opts.sendInitial(textToSend).catch(() => null);
        if (key && key.id) {
          msgKey = key;
          lastSentText = textToSend;
          lastEditAt = Date.now();
          if (!closed && latestText && latestText !== lastSentText) {
            scheduleEdit();
          }
        }
      });
      chain = p;
      return p.then(() => msgKey);
    },
    update: (nextText: string): void => {
      if (closed) return;
      latestText = nextText;
      scheduleEdit();
    },
    flushFinal: async (finalText?: string): Promise<WaMessageKeyLike | null> => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (finalText !== undefined) {
        latestText = finalText;
      }
      await chain.catch(() => {});
      closed = true;
      if (msgKey?.id && opts.editMessage && latestText && latestText !== lastSentText) {
        const ok = await opts.editMessage(msgKey, latestText).catch(() => false);
        if (ok) {
          lastSentText = latestText;
          lastEditAt = Date.now();
        }
      }
      return msgKey;
    },
    stopAndGetKey: async (): Promise<WaMessageKeyLike | null> => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      closed = true;
      await chain.catch(() => {});
      return msgKey;
    },
  };
}

function buildSpeedMenuOptions(batch: PendingBatchSession, extraNotice?: string): SendButtonsOptions {
  const maxPreviewRows = 30;
  const visibleTracks = batch.tracks.slice(0, maxPreviewRows);
  const trackLines = visibleTracks.map(
    (t, i) => `│ ${i + 1}. ${t.title.slice(0, 56)} [${t.platform.toUpperCase()}] · ${t.speed}`,
  );
  if (batch.tracks.length > maxPreviewRows) {
    trackLines.push(`│ ... dan ${batch.tracks.length - maxPreviewRows} lagu lainnya`);
  }
  const bodyLines = [
    '╭━━━━━━━━━━━━━━━━━━━━━━━╮',
    '     BAXDEV SPEED SELECTOR',
    '╰━━━━━━━━━━━━━━━━━━━━━━━╯',
    '',
    `┌─❖ DAFTAR LAGU (${batch.tracks.length})`,
    ...trackLines,
    '└─────────────────────',
    '',
    'Pilih speed di bawah untuk langsung memulai upload, atau pilih Atur Per Lagu.',
  ];
  if (extraNotice) {
    bodyLines.push('', extraNotice.slice(0, 1800));
  }

  return {
    title: 'BAXDEV SPEED SELECTOR',
    subtitle: `${batch.tracks.length} Lagu Terdeteksi`,
    body: bodyLines.join('\n'),
    footer: 'BAXDEV MUSIC BOT',
    listButton: {
      title: 'Pilih Speed (Langsung Upload)',
      sections: [
        {
          title: 'Playback Speed (Langsung Upload)',
          rows: SPEED_OPTIONS_META.map((opt) => ({
            id: opt.speed,
            title: opt.title,
            description: opt.desc,
          })),
        },
      ],
    },
    buttons: [
      { id: 'konfirmasi', text: 'Langsung Upload (1x)' },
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

function buildMainMenuOptions(waPhone: string, platform: BotPlatform = 'whatsapp'): SendButtonsOptions {
  const isOwner = store.isOwner(waPhone);
  const isAdmin = store.isBotAdmin(waPhone);
  const quota = store.getQuotaStatus(waPhone);
  const user = store.getUserByPhone(waPhone);
  const settings = store.getSettings();
  const modeLabel = (settings.botMode || 'public').toUpperCase();

  const planLabel = isOwner
    ? 'OWNER'
    : isAdmin
      ? quota.isVip
        ? 'ADMIN + VIP'
        : 'ADMIN BOT'
      : quota.isVip
        ? 'VIP UNLIMITED'
        : 'FREE PLAN';
  const quotaText = quota.unlimited
    ? 'Unlimited'
    : quota.bonusRemaining > 0
      ? `${quota.used}/${quota.limit} + ${quota.bonusRemaining} bonus (${quota.remaining} tersisa)`
      : `${quota.used}/${quota.limit} (${quota.remaining} tersisa)`;

  const robloxText = user
    ? `@${user.robloxUsername} (${user.robloxUserId})`
    : 'Belum tertaut';

  const accountLabel = platform === 'telegram' ? 'User ID' : 'Nomor  ';
  const accountValue = platform === 'telegram' ? waPhone : `+${waPhone}`;
  const subtitleSuite = platform === 'telegram' ? '_Roblox Studio & Telegram Suite_' : '_Roblox Studio & WA Suite_';

  const bodyLines = [
    '╭━━━━━━━━━━━━━━━━━━━━╮',
    '    ✦ *BAXDEV BOT* ✦',
    `  ${subtitleSuite}`,
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    '',
    '╭─「 *PROFIL PENGGUNA* 」',
    `│ • ${accountLabel}: ${accountValue}`,
    `│ • Paket  : *${planLabel}*`,
    `│ • Kuota  : ${quotaText}`,
    `│ • Roblox : ${robloxText}`,
    `│ • Mode   : ${modeLabel}`,
    '╰────────────────────',
    '',
    '╭─「 *ROBLOX STUDIO* 」',
    '│ ▸ *.roblox* `<user/id> <apikey>` — Tautkan akun *(auto-hapus di grup)*',
    '│ ▸ *.robloxinfo* · *.robloxremove* — Profil & hapus key',
    '│ ▸ *.upload* `<link / judul / reply audio-video>` — Upload musik *(VIP/Owner maks 100)*',
    '│ ▸ *.obj* `[nama]` — Upload mesh file/teks .OBJ ke Roblox',
    '│ ▸ *.img* `[decal] [nama]` — Upload foto ke Roblox',
    '│ ▸ *.img3d* `<prompt / foto>` — Create Mesh 3D AI dari foto atau prompt',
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
    '│ ▸ *.hd* `[2x|4x] [doc]` · *.upscale* — Tingkatkan foto jadi HD (iLoveIMG HD)',
    '│ ▸ *.s* · *.smeme* `<atas|bawah>` — Stiker & meme',
    '│ ▸ *.stiker* `<nama stiker>` · *.stikerly* — Cari pack Sticker.ly + preview & download',
    '│ ▸ *.sa* `[full|30] [link tiktok]` — Stiker bersuara',
    '│ ▸ *.qc* `<teks>` · *.brat* `<teks>` — Stiker quote & brat',
    '│ ▸ *.toimg* · *.tomp4* — Ubah stiker ke PNG / MP4',
    '│ ▸ *.rvo* · *.rvo2* · *.vv* · *.vo* — Buka media View Once (Android Listener)',
    '╰────────────────────',
    '',
    '╭─「 *GAME HUB & KOIN* 」',
    '│ ▸ *.game* — Daftar semua game seru & hadiah Koin',
    '│ ▸ *.susunkata* · *.tebakkata* · *.caklontong* · *.tekateki*',
    '│ ▸ *.tebakbendera* · *.tebakemoji* · *.family100* · *.trivia*',
    '│ ▸ *.math* · *.hangman* · *.tebakangka* · *.ttt* `[@tag]`',
    '│ ▸ *.suit* `<batu|gunting|kertas>` · *.bj* · *.slot* · *.cf*',
    '│ ▸ *.daily* · *.dompet* · *.topgame* · *.hint* · *.nyerah*',
    '╰────────────────────',
    '',
    '╭─「 *SS WEB, RENDER JS & DEVELOPER* 」',
    '│ ▸ *.ai* `<pertanyaan>` · *.ai reset* — Chat AI pintar (bisa reply gambar)',
    '│ ▸ *.play* `<url>` — Live Web interaktif bisa disentuh langsung di pesan WA',
    '│ ▸ *.renderhtml* `[mobile|full|mp4|pdf|live]` — Reply file HTML/SVG/TXT jadi gambar, video, PDF, atau Live Web',
    '│ ▸ *.playhtml* — Reply file HTML untuk langsung dibuka sebagai Live Web interaktif',
    '│ ▸ *.cloneweb* `<url>` — Clone tampilan & CSS website jadi file `.html` siap pakai',
    '│ ▸ *.ssweb* `<url>` `[mobile|full|mp4]` — Screenshot website / video scroll MP4',
    '│ ▸ *.ssmobile* · *.ssfull* · *.ssvid* `<url>` — SS HP, Full Page, atau Video',
    '│ ▸ *.renderjs* `[img|mp4]` `<kode>` — Render JS / Remotion / JSX / HTML ke IMG atau MP4',
    '│ ▸ *.renderjsx* / *.jsxmp4* `[5s]` `<kode>` — Render kode JSX / TSX / React jadi MP4',
    '│ ▸ *.motionjsx* / *.motionmp4* `[5s]` `<kode>` — Render Motion JSX (`motion/react`) jadi MP4',
    '│ ▸ *.remotion* · *.jsimg* · *.jsmp4* · *.html2img* · *.html2mp4* — Shortcut IMG/MP4',
    '│ ▸ *.codeimg* `<kode>` / *.carbon* — Render kode jadi gambar estetik',
    '│ ▸ *.web2pdf* `<url>` · *.html2pdf* `<html/teks>` — Simpan web/HTML ke PDF A4',
    '│ ▸ *.readweb* `<url>` · *.whois* `<domain>` — Baca isi web & cek WHOIS domain',
    '╰────────────────────',
    '',
    '╭─「 *FITUR LUCU & HIBURAN* 」',
    '│ ▸ *.fun* — Menu lengkap fitur lucu, meme & hiburan',
    '│ ▸ *.cekkhodam* · *.cekjodoh* · *.cekganteng* · *.cekcantik* · *.cekwibu*',
    '│ ▸ *.jokes* · *.gombal* · *.pantun* · *.roast* · *.truth* · *.dare* · *.galau*',
    '│ ▸ *.apakah* · *.kapankah* · *.siapa* · *.rate* · *.gacha*',
    '│ ▸ *.meme* · *.kucing* · *.anjing* · *.waifu* · *.neko*',
    '│ ▸ *.sertifikat* · *.ktp* · *.tulis* · *.ttp* · *.attp* · *.hilih* · *.alay*',
    '╰────────────────────',
    '',
    '╭─「 *DOWNLOADER & AUDIO FX* 」',
    '│ ▸ *.uc* `<link uc>` — Download UC Cloud *(Khusus Private Chat)*',
    '│ ▸ *.tt* `<link>` · *.ttmp3* `<link>` — Video/MP3 TikTok',
    '│ ▸ *.song* `<judul/link yt> [mulai akhir] [9:16]` — Video lirik Apple Music style (lyrics-motion)',
    '│ ▸ *.vidlirik* `<judul/link yt> [mulai akhir]` — Video lirik motion grafik IDE (MP4)',
    '│ ▸ *.ytmp3* `<link/judul>` — Download MP3 YouTube (bisa multi)',
    '│ ▸ *.ytmp4* `<link/judul>` — Download Video MP4 YouTube',
    '│ ▸ *.ytmeta* `<link/judul>` — Cek metadata terbaru & link aktif YT/TT',
    '│ ▸ *.ytsearch* / *.ytterbaru* `<judul>` — Cari 5 video YouTube terbaru',
    '│ ▸ *.cut* `<awal> [akhir]` — Potong audio/video jadi MP3',
    '│ ▸ *.tomp3* · *.vn* — Ekstrak MP3 / buat Voice Note',
    '│ ▸ *.bass* · *.nightcore* · *.slow* — Efek audio FFmpeg',
    '╰────────────────────',
    '',
    '╭─「 *GRUP & TOOLS BERGUNA* 」',
    '│ ▸ *.id* / *.myid* — Cek ID akun & ID chat/grup Anda',
    '│ ▸ *.sholat* `[kota]` — Jadwal sholat hari ini & auto pengingat',
    '│ ▸ *.tts* `[kode] <teks>` — Ubah teks jadi suara (VN/MP3)',
    '│ ▸ *.qr* `<teks>` · *.readqr* — Buat & scan QR Code dari foto',
    '│ ▸ *.cuaca* `<kota>` · *.gempa* — Prakiraan cuaca & info gempa BMKG',
    '│ ▸ *.kurs* `<jml> <dari> <ke>` · *.kripto* `<koin>` — Kurs & kripto',
    '│ ▸ *.convert* `<nilai> <dari> <ke>` · *.kbbi* `<kata>` · *.wiki*',
    '│ ▸ *.fotolive* · *.kompres* · *.kompresvid* · *.mutevid* · *.mediainfo*',
    '│ ▸ *.tourl* / *.img2link* / *.vid2link* — Ubah foto/video/media jadi link publik',
    '│ ▸ *.qrlink* — Upload media jadi link sekaligus kirim QR Code',
    '│ ▸ *.blurbg* `[9:16|1:1|4:5|16:9]` — Bingkai foto estetik blur background',
    '│ ▸ *.vid2gif* — Ubah video pendek jadi GIF/MP4 looping halus',
    '│ ▸ *.lacak* `<nomor|ip|url>` — Metadata nomor telepon, operator, area & cek IP/URL',
    '│ ▸ *.gitclone* `<link repo github>` · *.gitfile* `<repo> <path>` — Clone ZIP & ambil file raw',
    '│ ▸ *.public* `[nama-web]` · *.updatesite* `<slug>` — Reply HTML/ZIP → domain web live',
    '│ ▸ *.mysite* · *.delsite* `<slug>` — Lihat statistik view & hapus web yang di-host',
    '│ ▸ *.dracin* `[judul|baru|top]` — Info, sinopsis, rating & link resmi Drama China',
    '│ ▸ *.blur* · *.bw* · *.rotate* · *.flip* · *.invert* · *.sepia* · *.pixelate* · *.circle* · *.resize*',
    '│ ▸ *.unshort* · *.cekweb* · *.cekssl* · *.cekip* · *.webmeta*',
    '│ ▸ *.github* · *.npm* · *.jwt* · *.epoch* · *.json* · *.regex* · *.uuid*',
    '│ ▸ *.color* `<#hex|random>` · *.bmi* · *.diskon* · *.splitbill* · *.umur*',
    '│ ▸ *.fakta* · *.quotes* · *.poll* `<tanya|opsi1|opsi2>`',
    '│ ▸ *.remind* `<durasi> <pesan>` · *.pass* · *.base64* · *.hash*',
    '│ ▸ *.pilih* `<a|b|c>` · *.dadu* · *.lyrics* · *.short* · *.tr* · *.calc*',
    '│ ▸ *.afk* · *.infogc* · *.linkgc* · *.pushkontak* · *.tagall* · *.hidetag* · *.group*',
    '│ ▸ *.add* · *.kick* · *.promote* · *.demote* · *.ping* · *.server* · *.owner*',
    '╰────────────────────',
    '',
    '╭─「 *GACHA NOKOS WA, TEMP MAIL & AKUN* 」',
    '│ ▸ *.nokosapp* `[wa|google|fb|ig|tg|...]` — Menu & gacha nokos fresh khusus aplikasi',
    '│ ▸ *.gachanokos* / *.nokos* `[negara|list]` — Gacha nokos fresh (+62 & dunia)',
    '│ ▸ *.nokosid* — Gacha cepat nomor fresh *Indonesia (+62)*',
    '│ ▸ *.nokoslist* `[negara] [hal]` — Daftar banyak nomor fresh per negara',
    '│ ▸ *.ceksms* `[nomor]` — Cek SMS & OTP masuk *(khusus <= 5 menit lalu)*',
    '│ ▸ *.tempmail* / *.gachamail* — Buat email sementara aktif (inbox live)',
    '│ ▸ *.cekmail* — Cek kotak masuk & ekstrak OTP email sementara',
    '│ ▸ *.gmailtemp* `[email/nama]` — Generator dot-trick & alias Gmail sementara',
    '│ ▸ *.gachaakun* / *.tempkit* — Gacha kit lengkap (Nokos + Mail + Identitas)',
    '╰────────────────────',
  ];

  if (isAdmin) {
    bodyLines.push(
      '',
      '╭─「 *MENU MUSIK (OWNER / ADMIN)* 」',
      '│ ▸ *.menumusic* — Panel kontrol cepat panggilan musik',
      '│ ▸ *.music* `<@tag/no> <judul>` — Telepon target & putar lagu',
      '│ ▸ *.musicgc* `<judul>` — Putar musik di Voice Chat Grup (+ antrean)',
      '│ ▸ *.addmusic* · *.qmusic* · *.skip* — Tambah/cek/skip antrean lagu',
      '│ ▸ *.clearmusic* · *.stopmusic* · *.mutecall* — Kontrol call musik',
      '╰────────────────────',
    );
  }

  if (isOwner) {
    bodyLines.push(
      '',
      '╭─「 *OWNER PANEL* 」',
      '│ ▸ *.addadmin* `<no/@tag>` · *.deladmin* · *.listadmin* — Admin Menu Musik',
      '│ ▸ *.rvopair* `<nomor>` · *.rvostatus* · *.rvologout* — Dedicated RVO Android',
      '│ ▸ *.jpm* `[teks]` — Share pesan/foto reply ke *SEMUA GRUP*',
      '│ ▸ *.broadcast* `<pesan>` — Kirim ke semua user tertaut',
      '│ ▸ *.autosholat* `<on|off|kota|tz|test>` — Pengumuman sholat otomatis',
      '│ ▸ *.addvip* `<no1,no2,...> [hari]` · *.delvip* · *.listvip* — VIP s/d 100',
      '│ ▸ *.addlimit* `<no/@tag/reply> <jml>` · *.dellimit* — Tambah/kurangi bonus limit',
      '│ ▸ *.setlimit* `<angka>` · *.resetlimit* `<no>` — Atur kuota harian',
      '│ ▸ *.antispam* `[on|off|maks detik cooldown]` — Proteksi anti-spam perintah',
      '│ ▸ *.ban* · *.unban* · *.listban* — Moderasi akses user',
      '│ ▸ *.listuser* · *.deluser* · *.clearqueue* — Kelola data',
      '│ ▸ *.mode* `<public|vip|owner>` · *.setdesc* — Konfigurasi',
      '│ ▸ *.reconnect* · *.stats* · *.logs* `[jml]` — Reconnect 24/7 & log',
      '│ ▸ *.cekbrowser* · *.installchrome* `[chromium|firefox]` — Kelola Chrome/Browser',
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
        { id: '.upload', title: 'Upload Musik (.upload)', description: 'Upload via link YT/TT, judul, atau reply audio/video (< 7 menit)' },
        { id: '.img', title: 'Upload Image Roblox (.img)', description: 'Kirim / reply foto untuk upload Image / Decal' },
        { id: '.img3d', title: 'AI 3D Mesh Creator (.img3d)', description: 'Buat Mesh 3D AI dari foto atau prompt teks (+ OBJ & Roblox)' },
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
        { id: '.stikerly', title: 'Cari Pack Sticker.ly (.stiker)', description: 'Ketik .stiker <nama> → preview foto → pilih & kirim pack' },
        { id: '.sa', title: 'Audio Sticker (.sa)', description: 'Stiker bersuara: link TikTok, MP4, atau foto+audio' },
        { id: '.smeme', title: 'Stiker Meme (.smeme)', description: 'Tambahkan teks atas|bawah ke foto/stiker' },
        { id: '.qc', title: 'Quote Chat Sticker (.qc)', description: 'Buat stiker gelembung chat gelap' },
        { id: '.brat', title: 'Stiker Brat (.brat)', description: 'Ubah teks menjadi stiker brat' },
        { id: '.toimg', title: 'Stiker ke PNG (.toimg)', description: 'Ubah stiker kembali jadi gambar PNG' },
        { id: '.tomp4', title: 'Stiker ke Video (.tomp4)', description: 'Ubah stiker animasi menjadi video MP4' },
        { id: '.fotolive', title: 'Video ke Foto Live (.fotolive)', description: 'Ubah video menjadi WhatsApp Motion Photo (Live Photo)' },
        { id: '.rvo', title: 'Buka View Once (.rvo)', description: 'Ambil foto, video, atau VN sekali lihat' },
      ],
    },
    {
      title: 'DOWNLOADER, METADATA & AUDIO',
      rows: [
        { id: '.ytmeta', title: 'Metadata & Link Aktif (.ytmeta)', description: 'Ambil metadata YT/TT lengkap + uji link aktif' },
        { id: '.ytterbaru', title: 'Cari YouTube Terbaru (.ytterbaru)', description: 'Cari 5 video YouTube terbaru berdasarkan kata kunci' },
        { id: '.uc', title: 'Download UC Cloud (.uc)', description: 'Unduh file/video/dokumen UC Drive (Khusus Private Chat)' },
        { id: '.tt', title: 'Download Video TikTok (.tt)', description: 'Unduh video TikTok tanpa watermark' },
        { id: '.ttmp3', title: 'Download Audio TikTok (.ttmp3)', description: 'Unduh audio/MP3 dari link TikTok' },
        { id: '.song', title: 'Lyrics Motion (.song)', description: 'Video lirik gaya Apple Music (16:9 / 9:16, word-synced)' },
        { id: '.vidlirik', title: 'Video Lirik IDE (.vidlirik)', description: 'Video lirik motion grafik IDE dari judul lagu / link YouTube' },
        { id: '.ytmp3', title: 'Download YouTube MP3 (.ytmp3)', description: 'Unduh 1 atau banyak audio/MP3 YouTube sekaligus' },
        { id: '.ytmp4', title: 'Download YouTube MP4 (.ytmp4)', description: 'Unduh video YouTube MP4 (link atau judul)' },
        { id: '.cut', title: 'Potong Audio/Video (.cut)', description: 'Cut audio berdasarkan detik/menit ke MP3' },
        { id: '.tomp3', title: 'Video ke MP3 (.tomp3)', description: 'Ekstrak audio MP3 dari video atau VN' },
        { id: '.vn', title: 'Ubah ke Voice Note (.vn)', description: 'Konversi audio/video jadi Voice Note (PTT)' },
        { id: '.bass', title: 'Efek Bass Boost (.bass)', description: 'Tingkatkan bass pada audio/VN/video' },
        { id: '.nightcore', title: 'Efek Nightcore (.nightcore)', description: 'Percepat tempo & naikkan pitch audio' },
        { id: '.slow', title: 'Efek Slowed Reverb (.slow)', description: 'Perlambat audio + efek gema reverb' },
      ],
    },
    {
      title: 'GAMES & HIBURAN',
      rows: [
        { id: '.fun', title: 'Menu Fitur Lucu (.fun)', description: 'Khodam, meme, jokes, roast, sertifikat, KTP & stiker ATTP' },
        { id: '.cekkhodam', title: 'Cek Khodam (.cekkhodam)', description: 'Lihat khodam absurd kamu atau temanmu hari ini!' },
        { id: '.cekjodoh', title: 'Cek Jodoh (.cekjodoh)', description: 'Ukur kecocokan & ramalan cinta dua nama / @tag' },
        { id: '.meme', title: 'Random Meme (.meme)', description: 'Kirim meme lucu segar langsung ke chat' },
        { id: '.sertifikat', title: 'Buat Sertifikat Lucu (.sertifikat)', description: 'Cetak gambar sertifikat penghargaan kocak' },
        { id: '.ktp', title: 'Buat KTP Gabut (.ktp)', description: 'Bikin kartu identitas parody KTP Gabut' },
        { id: '.attp', title: 'Stiker Teks RGB (.attp)', description: 'Ubah teks menjadi stiker bergerak warna-warni!' },
        { id: '.game', title: 'Menu Game Hub (.game)', description: 'Lihat semua mini game, kuis & saldo koin Anda' },
        { id: '.susunkata', title: 'Susun Kata (.susunkata)', description: 'Susun huruf acak menjadi kata bermakna (+120 Koin)' },
        { id: '.caklontong', title: 'Kuis Cak Lontong (.caklontong)', description: 'Teka-teki logika kocak berhadiah Koin' },
        { id: '.tebakbendera', title: 'Tebak Bendera (.tebakbendera)', description: 'Tebak negara dari emoji bendera dunia' },
        { id: '.family100', title: 'Family 100 (.family100)', description: 'Game survei multi-jawaban seru untuk grup' },
        { id: '.trivia', title: 'Trivia Quiz (.trivia)', description: 'Kuis pilihan ganda pengetahuan umum' },
        { id: '.ttt', title: 'Tic-Tac-Toe (.ttt)', description: 'Lawan Bot atau @tag teman di papan 3x3' },
        { id: '.bj', title: 'Blackjack 21 (.bj)', description: 'Main kartu Blackjack melawan Dealer Bot' },
        { id: '.slot', title: 'Slot Machine (.slot)', description: 'Putar mesin slot emoji berhadiah hingga 10x!' },
        { id: '.daily', title: 'Klaim Koin Harian (.daily)', description: 'Ambil bonus koin harian + streak' },
        { id: '.topgame', title: 'Leaderboard Game (.topgame)', description: 'Top 10 pemain terkaya & tersering menang' },
      ],
    },
    {
      title: 'SS WEB, RENDER JS & WEB TOOLS',
      rows: [
        { id: '.ai', title: 'Chat AI Pintar (.ai)', description: 'Tanya jawab AI multi-turn & analisis foto via Gemini' },
        { id: '.play', title: 'Live Web Interaktif (.play)', description: 'Buka & sentuh website live langsung di dalam pesan WA' },
        { id: '.renderhtml', title: 'Render File HTML (.renderhtml)', description: 'Reply file HTML jadi IMG, MP4, PDF, atau Live Web' },
        { id: '.cloneweb', title: 'Clone Website (.cloneweb)', description: 'Ambil tampilan HTML & CSS website menjadi file .html' },
        { id: '.ssweb', title: 'Screenshot Web (.ssweb)', description: 'Tangkap layar website Desktop, Mobile, Full, atau Video MP4' },
        { id: '.ssmobile', title: 'Screenshot Web HP (.ssmobile)', description: 'Capture tampilan website dalam mode layar smartphone' },
        { id: '.ssvid', title: 'Video Scroll Web (.ssvid)', description: 'Rekam scroll halaman web langsung menjadi video MP4' },
        { id: '.renderjs', title: 'Render JS / HTML (.renderjs)', description: 'Eksekusi kode JS/Canvas/HTML ke gambar PNG atau video MP4' },
        { id: '.renderjsx', title: 'Render JSX ke MP4 (.renderjsx)', description: 'Render kode React JSX / TSX / Remotion langsung jadi MP4' },
        { id: '.motionjsx', title: 'Motion JSX ke MP4 (.motionjsx)', description: 'Render animasi Framer Motion / motion/react JSX ke MP4' },
        { id: '.jsimg', title: 'Render JS ke IMG (.jsimg)', description: 'Render kode JS / HTML statis menjadi gambar PNG HD' },
        { id: '.jsmp4', title: 'Render JS ke MP4 (.jsmp4)', description: 'Render animasi Canvas/JS/CSS menjadi video MP4 24fps' },
        { id: '.codeimg', title: 'Kode ke Gambar (.codeimg)', description: 'Buat gambar snippet kode estetik bergaya macOS dark' },
        { id: '.web2pdf', title: 'Website ke PDF (.web2pdf)', description: 'Konversi halaman web langsung menjadi dokumen PDF A4' },
        { id: '.html2pdf', title: 'HTML / Teks ke PDF (.html2pdf)', description: 'Cetak HTML, catatan, atau kode menjadi file PDF A4' },
        { id: '.readweb', title: 'Baca Teks Web (.readweb)', description: 'Ambil teks bersih artikel & jumlah link dari website mana saja' },
        { id: '.whois', title: 'Cek WHOIS Domain (.whois)', description: 'Lihat registrar, tanggal terdaftar, kadaluarsa & NS domain' },
      ],
    },
    {
      title: 'TOOLS PINTAR & DEVELOPER',
      rows: [
        { id: '.tts', title: 'Text to Speech (.tts)', description: 'Ubah teks menjadi suara Voice Note / MP3' },
        { id: '.qr', title: 'Buat QR Code (.qr)', description: 'Ubah URL, teks, atau Wi-Fi menjadi gambar QR Code PNG' },
        { id: '.readqr', title: 'Scan QR Code (.readqr)', description: 'Baca isi teks/link dari gambar QR Code' },
        { id: '.cuaca', title: 'Prakiraan Cuaca (.cuaca)', description: 'Cek cuaca saat ini & 3 hari ke depan di kota mana saja' },
        { id: '.gempa', title: 'Info Gempa BMKG (.gempa)', description: 'Pantau gempa terkini resmi BMKG + peta guncangan' },
        { id: '.kurs', title: 'Konversi Kurs (.kurs)', description: 'Hitung nilai tukar mata uang real-time (USD, IDR, dll)' },
        { id: '.kripto', title: 'Harga Kripto (.kripto)', description: 'Cek harga BTC, ETH, SOL, dll dalam IDR & USD' },
        { id: '.convert', title: 'Konverter Satuan (.convert)', description: 'Konversi panjang, berat, suhu, data, kecepatan & volume' },
        { id: '.kbbi', title: 'Kamus KBBI / EN (.kbbi)', description: 'Cari arti kata Bahasa Indonesia & Bahasa Inggris' },
        { id: '.wiki', title: 'Cari Wikipedia (.wiki)', description: 'Ringkasan ensiklopedia Wikipedia ID/EN cepat' },
        { id: '.cekssl', title: 'Cek SSL & TLS (.cekssl)', description: 'Periksa masa berlaku sertifikat HTTPS domain' },
        { id: '.cekip', title: 'Lacak IP & ISP (.cekip)', description: 'Cek lokasi, negara, ASN, dan provider IP/domain' },
        { id: '.github', title: 'Info GitHub (.github)', description: 'Cek statistik repo atau profil developer GitHub' },
        { id: '.npm', title: 'Info Paket NPM (.npm)', description: 'Cek versi terbaru & download mingguan paket npm' },
        { id: '.color', title: 'Preview Warna (.color)', description: 'Render kartu warna HEX, RGB, HSL & komplementernya' },
        { id: '.bmi', title: 'Kalkulator BMI (.bmi)', description: 'Hitung indeks massa tubuh & berat badan ideal' },
        { id: '.kompres', title: 'Kompres Gambar (.kompres)', description: 'Perkecil ukuran file foto dengan kualitas terjaga' },
        { id: '.kompresvid', title: 'Kompres Video (.kompresvid)', description: 'Perkecil ukuran video agar ringan dikirim' },
        { id: '.mutevid', title: 'Bisukan Video (.mutevid)', description: 'Hapus suara/audio dari video secara instan' },
        { id: '.mediainfo', title: 'Info Detail Media (.mediainfo)', description: 'Cek resolusi, codec, durasi & bitrate foto/video/audio' },
        { id: '.tourl', title: 'Img / Video to Link (.tourl)', description: 'Upload foto/video/audio/dokumen menjadi link publik siap bagikan' },
        { id: '.qrlink', title: 'Media to Link + QR (.qrlink)', description: 'Upload media menjadi link publik sekaligus gambar QR Code' },
        { id: '.blurbg', title: 'Blur Background Story (.blurbg)', description: 'Jadikan foto rasio 9:16/1:1/4:5 dengan background blur estetik' },
        { id: '.vid2gif', title: 'Video ke GIF Loop (.vid2gif)', description: 'Ubah video pendek jadi animasi MP4/GIF looping tanpa suara' },
        { id: '.lacak', title: 'Lacak Metadata Nomor (.lacak)', description: 'Cek operator, kode area, zona waktu, link WA/TG & IP/URL' },
        { id: '.gitclone', title: 'Git Clone Repo (.gitclone)', description: 'Download repository GitHub langsung menjadi file ZIP' },
        { id: '.gitfile', title: 'Ambil File GitHub (.gitfile)', description: 'Unduh 1 file raw dari repo GitHub tanpa clone penuh' },
        { id: '.public', title: 'Hosting Web Free (.public)', description: 'Reply file HTML/ZIP atau link GitHub jadi domain live tes' },
        { id: '.mysite', title: 'Daftar Web Hosted (.mysite)', description: 'Lihat semua link website .public aktif & jumlah view' },
        { id: '.dracin', title: 'Info Drama China (.dracin)', description: 'Trending, rilis baru, cari judul, sinopsis & link resmi' },
        { id: '.unshort', title: 'Lacak Link Asli (.unshort)', description: 'Cek tujuan asli shortlink mencurigakan + judul situs' },
        { id: '.cekweb', title: 'Cek DNS & Web (.cekweb)', description: 'Cek IP, MX, NS domain & status HTTPS' },
        { id: '.remind', title: 'Pengingat Timer (.remind)', description: 'Pasang alarm pengingat di chat (misal .remind 15m ...)' },
        { id: '.pass', title: 'Generator Password (.pass)', description: 'Buat kata sandi acak super kuat secara kriptografis' },
      ],
    },
    {
      title: 'GACHA NOKOS, TEMP MAIL & AKUN',
      rows: [
        { id: '.nokosapp', title: 'Menu Nokos App (.nokosapp)', description: 'Nokos fresh untuk WA, Google, Facebook, IG, Telegram, dll' },
        { id: '.nokosid', title: 'Nokos Indonesia (+62)', description: 'Gacha nomor fresh Indonesia (+62) + daftar alternatif' },
        { id: '.nokoslist indonesia', title: 'Daftar Banyak Nomor (.nokoslist)', description: 'Tampilkan banyak nomor fresh per negara (halaman)' },
        { id: '.gachanokos', title: 'Gacha Nokos Fresh (Dunia)', description: 'Putar gacha nomor fresh dari pool Indonesia & dunia' },
        { id: '.ceksms', title: 'Cek SMS OTP <= 5 Menit (.ceksms)', description: 'Baca SMS masuk terbaru (5 menit terakhir saja)' },
        { id: '.tempmail', title: 'Buat Temp Mail (.tempmail)', description: 'Buat email sementara aktif dengan inbox live' },
        { id: '.cekmail', title: 'Cek Inbox Email (.cekmail)', description: 'Baca pesan masuk & OTP di email sementara Anda' },
        { id: '.gmailtemp', title: 'Gmail Alias / Dot-Trick (.gmailtemp)', description: 'Generate variasi dot-trick & +tag Gmail sementara' },
        { id: '.gachaakun', title: 'Gacha Kit Lengkap (.gachaakun)', description: 'Spin Nokos + Temp Mail + Gmail Alias + Identitas lengkap' },
      ],
    },
    {
      title: 'GRUP & UTILITAS',
      rows: [
        { id: '.sholat', title: 'Jadwal Sholat (.sholat)', description: 'Cek jadwal sholat hari ini & status auto pengingat' },
        { id: '.lyrics', title: 'Cari Lirik Lagu (.lyrics)', description: 'Ambil lirik lagu lengkap berdasarkan judul/artis' },
        { id: '.short', title: 'Shortlink URL (.short)', description: 'Persingkat URL panjang via TinyURL' },
        { id: '.tr', title: 'Terjemahkan Teks (.tr)', description: 'Terjemahkan kalimat ke berbagai bahasa' },
        { id: '.afk', title: 'Status AFK (.afk)', description: 'Aktifkan status AFK dengan balasan otomatis' },
        { id: '.infogc', title: 'Info Grup (.infogc)', description: 'Lihat detail anggota, admin & deskripsi grup' },
        { id: '.pushkontak', title: 'Push Kontak Grup (.pushkontak)', description: 'Kirim pesan ke semua member grup dengan delay (Group Only)' },
        { id: '.tagall', title: 'Tag Semua Member (.tagall)', description: 'Mention terlihat semua anggota grup (Admin)' },
        { id: '.hidetag', title: 'Hidetag Grup (.hidetag)', description: 'Tag semua member secara tersembunyi (Admin)' },
        { id: '.group', title: 'Buka/Tutup Grup (.group)', description: 'Atur izin chat grup open / close (Admin)' },
        { id: '.linkgc', title: 'Link Grup (.linkgc)', description: 'Ambil tautan undangan grup (Admin)' },
        { id: '.kick', title: 'Kick Member (.kick)', description: 'Keluarkan anggota dari grup (Admin)' },
        { id: '.calc', title: 'Kalkulator (.calc)', description: 'Hitung ekspresi matematika cepat' },
        { id: '.ping', title: 'Cek Ping (.ping)', description: 'Uji kecepatan respons bot 24/7' },
        { id: '.server', title: 'Status Server 24/7 (.server)', description: 'Cek uptime bot, jadwal auto-reconnect & RAM' },
      ],
    },
  ];

  if (isAdmin) {
    sections.push({
      title: 'MENU MUSIK (OWNER / ADMIN)',
      rows: [
        { id: '.menumusic', title: 'Menu Musik (.menumusic)', description: 'Buka panduan & kontrol lengkap panggilan musik' },
        { id: '.music', title: 'Telepon & Putar Musik (.music)', description: 'Bot menelpon @tag/nomor lalu memutar lagu di call' },
        { id: '.musicgc', title: 'Voice Chat Grup (.musicgc)', description: 'Putar musik via Voice Chat di grup WhatsApp + antrean' },
        { id: '.addmusic', title: 'Tambah Antrean (.addmusic)', description: 'Tambahkan lagu ke antrean panggilan yang sedang aktif' },
        { id: '.qmusic', title: 'Antrean Musik (.qmusic)', description: 'Lihat daftar antrean lagu yang sedang diputar di call' },
        { id: '.skip', title: 'Skip Lagu (.skip)', description: 'Lompat ke lagu berikutnya dalam antrean panggilan' },
        { id: '.clearmusic', title: 'Hapus Antrean (.clearmusic)', description: 'Kosongkan seluruh antrean lagu panggilan musik' },
        { id: '.stopmusic', title: 'Stop Panggilan Musik (.stopmusic)', description: 'Akhiri panggilan suara musik yang sedang aktif' },
      ],
    });
  }

  if (isOwner) {
    sections.push(
      {
        title: 'OWNER · ADMIN, SHARE GRUP & VIP',
        rows: [
          { id: '.addadmin', title: 'Tambah Admin Musik (.addadmin)', description: 'Beri akses Menu Musik (.music / .musicgc) ke user' },
          { id: '.deladmin', title: 'Hapus Admin Musik (.deladmin)', description: 'Cabut akses Admin Menu Musik user' },
          { id: '.listadmin', title: 'Daftar Admin Musik (.listadmin)', description: 'Lihat daftar Owner & Admin yang diizinkan' },
          { id: '.jpm', title: 'JPM Share Semua Grup (.jpm)', description: 'Share pesan/foto yang direply ke seluruh grup bot' },
          { id: '.broadcast', title: 'Broadcast User (.broadcast)', description: 'Kirim pengumuman ke semua user tertaut' },
          { id: '.stats', title: 'Statistik Server (.stats)', description: 'Ringkasan user, VIP, queue & library' },
          { id: '.listvip', title: 'Daftar VIP (.listvip)', description: 'Lihat semua member VIP aktif' },
          { id: '.addvip', title: 'Tambah VIP (.addvip)', description: 'Beri akses VIP unlimited ke user' },
          { id: '.delvip', title: 'Hapus VIP (.delvip)', description: 'Cabut status VIP user' },
          { id: '.addlimit', title: 'Tambah Limit User (.addlimit)', description: 'Tambahkan bonus kuota upload ke user' },
          { id: '.dellimit', title: 'Kurangi Limit User (.dellimit)', description: 'Kurangi / hapus bonus limit user' },
          { id: '.setlimit', title: 'Atur Limit Free (.setlimit)', description: 'Ubah batas harian user Free' },
          { id: '.resetlimit', title: 'Reset Kuota (.resetlimit)', description: 'Reset kuota harian user ke 0' },
          { id: '.antispam', title: 'Anti-Spam Bot (.antispam)', description: 'Atur tunda & cooldown anti-spam perintah' },
          { id: '.listuser', title: 'Daftar User (.listuser)', description: 'Lihat akun Roblox tertaut' },
          { id: '.deluser', title: 'Hapus User (.deluser)', description: 'Hapus tautan user dari sistem' },
        ],
      },
      {
        title: 'OWNER · MODERASI & SISTEM',
        rows: [
          { id: '.reconnect', title: 'Reconnect Bot (.reconnect)', description: 'Refresh socket WhatsApp bot sekarang juga' },
          { id: '.ban', title: 'Blokir User (.ban)', description: 'Blokir akses nomor tertentu' },
          { id: '.unban', title: 'Buka Blokir (.unban)', description: 'Pulihkan akses nomor' },
          { id: '.listban', title: 'Daftar Blokir (.listban)', description: 'Lihat user yang sedang diblokir' },
          { id: '.clearqueue', title: 'Bersihkan Antrean (.clearqueue)', description: 'Batalkan antrean aktif' },
          { id: '.mode', title: 'Ubah Mode Bot (.mode)', description: 'Pilih PUBLIC / VIP Only / OWNER Only' },
          { id: '.logs', title: 'Lihat Log (.logs)', description: '10 log sistem terbaru' },
          { id: '.cekbrowser', title: 'Cek Browser (.cekbrowser)', description: 'Cek Chrome/Chromium, FFmpeg & RAM server' },
          { id: '.installchrome', title: 'Install Chrome/Chromium (.installchrome)', description: 'Pasang engine Chrome/Chromium/Firefox otomatis' },
          { id: '.setdesc', title: 'Deskripsi Roblox (.setdesc)', description: 'Ubah deskripsi default upload' },
        ],
      },
    );
  }

  return {
    title: 'BAXDEV BOT · MENU UTAMA',
    subtitle: isOwner
      ? 'Owner Access · Full Features'
      : isAdmin
        ? 'Admin Access · Music & Tools'
        : 'Roblox Studio & WhatsApp Tools',
    body: bodyLines.join('\n'),
    footer: 'BAXDEV BOT · Ketik perintah atau pilih dari daftar',
    listButton: {
      title: isOwner
        ? 'Buka Daftar Menu (+ Owner)'
        : isAdmin
          ? 'Buka Daftar Menu (+ Admin)'
          : 'Buka Daftar Menu Bot',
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
  const matches = text.match(/https?:\/\/[^\s<>"{}|\\^`[\],;]+/gi) || [];
  return Array.from(new Set(matches.map((u) => u.trim())));
}

export interface ParsedUploadInputItem {
  kind: 'url' | 'title';
  rawUrl?: string;
  titleQuery?: string;
}

export function parseUploadInputs(rawArg: string, maxItems: number): ParsedUploadInputItem[] {
  const cap = Math.max(1, maxItems);
  const rawChunks = rawArg
    .split(/[\r\n|;]+/)
    .flatMap((line) => {
      const trimmed = line.trim();
      if (!trimmed) return [];
      // Split by comma when user supplies comma-separated titles/links
      return trimmed.includes(',') ? trimmed.split(',') : [trimmed];
    })
    .map((s) => s.trim())
    .filter(Boolean);

  const items: ParsedUploadInputItem[] = [];
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();

  for (const chunk of rawChunks) {
    if (items.length >= cap) break;
    const chunkUrls = extractUrls(chunk);
    if (chunkUrls.length > 0) {
      for (const u of chunkUrls) {
        if (items.length >= cap) break;
        if (!seenUrls.has(u)) {
          seenUrls.add(u);
          items.push({ kind: 'url', rawUrl: u });
        }
      }
      // Also capture leftover non-URL title text on same line if separated clearly
      const leftover = chunk
        .replace(/https?:\/\/[^\s<>"{}|\\^`[\],;]+/gi, ' ')
        .replace(/^\s*(?:\d+[.)]\s+|[-•*]+\s+)/, '')
        .trim();
      if (leftover.length >= 2 && items.length < cap) {
        const key = leftover.toLowerCase();
        if (!seenTitles.has(key)) {
          seenTitles.add(key);
          items.push({ kind: 'title', titleQuery: leftover });
        }
      }
    } else {
      const cleanTitle = chunk
        .replace(/^\s*(?:\d+[.)]\s+|[-•*]+\s+)/, '')
        .trim();
      if (!cleanTitle) continue;
      const key = cleanTitle.toLowerCase();
      if (!seenTitles.has(key)) {
        seenTitles.add(key);
        items.push({ kind: 'title', titleQuery: cleanTitle });
      }
    }
  }

  return items;
}

function parseSpeedToken(raw: string): PlaybackSpeed | null {
  const norm = raw.trim().toLowerCase();
  const found = VALID_SPEEDS.find((s) => s.toLowerCase() === norm);
  return found || null;
}

export function normalizeBotCommandText(rawText: string, botUsername?: string): string {
  let trimmed = String(rawText || '').trim();
  if (!trimmed) return '';

  const match = trimmed.match(/^\/([A-Za-z][A-Za-z0-9_]{0,31})(?:@([A-Za-z0-9_]{3,64}))?(?=[\s\r\n]|$)/);
  if (!match) return trimmed;

  const cmdName = match[1].toLowerCase();
  const mentionedBot = match[2]?.toLowerCase();
  if (mentionedBot && botUsername && mentionedBot !== botUsername.toLowerCase()) {
    return trimmed;
  }

  const dotCmd = `.${cmdName}`;
  if (!DOT_COMMANDS.has(dotCmd)) {
    return trimmed;
  }

  const rest = trimmed.slice(match[0].length);
  return `${dotCmd}${rest}`;
}

export function isBotCommandOrBatchReply(
  waPhone: string,
  text: string,
  botUsername?: string,
): boolean {
  const normalized = normalizeBotCommandText(text, botUsername);
  if (!normalized) return false;
  const firstToken = normalized.split(/\s+/)[0].toLowerCase();
  if (DOT_COMMANDS.has(firstToken)) {
    return true;
  }
  if (store.getPendingBatch(waPhone)) {
    const lower = normalized.toLowerCase();
    if (
      lower === 'batal' ||
      lower === 'cancel' ||
      lower === 'batalkan' ||
      lower === 'konfirmasi' ||
      lower === 'confirm' ||
      lower === 'konfirmasi upload' ||
      lower === 'atur' ||
      lower === 'atur per lagu' ||
      parseSpeedToken(normalized) !== null ||
      /(\d+)\s*=\s*(1\.25x|1\.5x|1x|2x|3x|4x)/i.test(normalized)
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
  if (
    p.username &&
    targetClean.replace(/^@/, '').toLowerCase() === p.username.replace(/^@/, '').toLowerCase()
  ) {
    return true;
  }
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

const activeUploadMessageKeys = new Map<string, WaMessageKeyLike[]>();
const activeUploadOriginMessages = new Map<string, unknown>();

function pushUploadMessageKey(waPhone: string, key?: WaMessageKeyLike | null | void): void {
  if (!key || !key.id) return;
  const arr = activeUploadMessageKeys.get(waPhone) || [];
  if (!arr.some((k) => k.id === key.id)) {
    arr.push(key);
  }
  activeUploadMessageKeys.set(waPhone, arr);
}

async function cleanupUploadIntermediateMessages(
  waPhone: string,
  deleteMessage?: DeleteWaMessage,
  extraKeys?: WaMessageKeyLike[],
): Promise<void> {
  const stored = activeUploadMessageKeys.get(waPhone) || [];
  const merged = [...stored, ...(extraKeys || [])];
  activeUploadMessageKeys.delete(waPhone);
  if (!deleteMessage || merged.length === 0) return;

  const seen = new Set<string>();
  const targets: WaMessageKeyLike[] = [];
  for (const k of merged) {
    if (!k?.id || seen.has(k.id)) continue;
    seen.add(k.id);
    targets.push(k);
  }
  await Promise.allSettled(targets.map((k) => deleteMessage(k)));
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const count = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (cursor < items.length) {
        const idx = cursor;
        cursor += 1;
        await worker(items[idx], idx);
      }
    }),
  );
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

interface AfkEntry {
  reason: string;
  since: number;
  name: string;
}

const afkUsers = new Map<string, AfkEntry>();

export function hasActiveAfkUsers(): boolean {
  return afkUsers.size > 0;
}

export function clearAfkForPhone(waPhone: string): AfkEntry | null {
  const norm = normalizeWaPhone(waPhone) || waPhone;
  const entry = afkUsers.get(norm) || null;
  if (entry) afkUsers.delete(norm);
  return entry;
}

function parseTimestampToSeconds(raw: string): number | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
    const val = Number(cleaned);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  const parts = cleaned.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return null;
}

function parsePushkontakArgs(
  rawArg: string,
  quotedText?: string,
): { message: string; delaySec: number } {
  const trimmed = rawArg.trim();
  const clampDelay = (val: number): number => {
    if (!Number.isFinite(val) || val < 1) return 1;
    return Math.min(60, Math.round(val * 10) / 10);
  };

  let delaySec = 2;
  let message = trimmed;

  // Format: "<pesan> delay <angka>" or "<pesan> delay=<angka>" (supports trailing "detik"/"d"/"s")
  const trailingDelayMatch = trimmed.match(
    /^(?:([\s\S]*?)\s+)?delay(?:\s*[:=]\s*|\s+)(\d+(?:[.,]\d+)?)\s*(?:detik|dtk|sec|s|d)?$/i,
  );
  if (trailingDelayMatch) {
    delaySec = clampDelay(Number(trailingDelayMatch[2].replace(',', '.')));
    message = (trailingDelayMatch[1] || '').trim();
  } else {
    // Format: "delay <angka> <pesan>"
    const leadingDelayKeyword = trimmed.match(
      /^delay(?:\s*[:=]\s*|\s+)(\d+(?:[.,]\d+)?)\s*(?:detik|dtk|sec|s|d)?(?:\s+([\s\S]+))?$/i,
    );
    if (leadingDelayKeyword) {
      delaySec = clampDelay(Number(leadingDelayKeyword[1].replace(',', '.')));
      message = (leadingDelayKeyword[2] || '').trim();
    } else if (trimmed.includes('|')) {
      const pipeParts = trimmed.split('|').map((s) => s.trim());
      const last = pipeParts[pipeParts.length - 1] || '';
      const first = pipeParts[0] || '';
      const lastNum = last.match(/^(?:delay\s*)?(\d+(?:[.,]\d+)?)\s*(?:detik|dtk|sec|s|d)?$/i);
      const firstNum = first.match(/^(?:delay\s*)?(\d+(?:[.,]\d+)?)\s*(?:detik|dtk|sec|s|d)?$/i);
      if (lastNum && pipeParts.length >= 2) {
        delaySec = clampDelay(Number(lastNum[1].replace(',', '.')));
        message = pipeParts.slice(0, -1).join(' | ').trim();
      } else if (firstNum && pipeParts.length >= 2) {
        delaySec = clampDelay(Number(firstNum[1].replace(',', '.')));
        message = pipeParts.slice(1).join(' | ').trim();
      }
    } else {
      // Format: "<angka> <pesan>" or "<angka>" (when replying)
      const leadingNum = trimmed.match(/^(\d+(?:[.,]\d+)?)(?:\s+([\s\S]+))?$/);
      if (leadingNum && (leadingNum[2] || quotedText)) {
        delaySec = clampDelay(Number(leadingNum[1].replace(',', '.')));
        message = (leadingNum[2] || '').trim();
      }
    }
  }

  if (!message && quotedText?.trim()) {
    message = quotedText.trim();
  }

  return { message, delaySec };
}

function formatReconnectEta(iso?: string | null): string {
  if (!iso) return 'Aktif setiap 30 menit';
  const diffMs = new Date(iso).getTime() - Date.now();
  if (!Number.isFinite(diffMs)) return 'Aktif setiap 30 menit';
  if (diffMs <= 0) return 'Segera diproses';
  const mins = Math.floor(diffMs / 60_000);
  const secs = Math.floor((diffMs % 60_000) / 1000);
  return mins > 0 ? `${mins}m ${secs}d lagi` : `${secs}d lagi`;
}

export async function checkAndHandleAfkPassive(params: {
  waJid: string;
  waPhone: string;
  senderName?: string;
  isGroup: boolean;
  text: string;
  mentionedJids?: string[];
  quotedParticipant?: string;
  sendPlainText?: SendWaPlainText;
}): Promise<void> {
  if (afkUsers.size === 0 || !params.sendPlainText) return;
  const normSender = normalizeWaPhone(params.waPhone) || params.waPhone;
  const firstToken = normalizeBotCommandText(params.text).split(/\s+/)[0]?.toLowerCase() || '';

  let returnedPhone = '';
  if (firstToken !== '.afk' && afkUsers.has(normSender)) {
    const entry = afkUsers.get(normSender)!;
    afkUsers.delete(normSender);
    returnedPhone = normSender;
    const durSec = Math.max(1, Math.floor((Date.now() - entry.since) / 1000));
    await params.sendPlainText(
      params.waJid,
      `👋 *${params.senderName || entry.name || `+${normSender}`}* telah kembali dari AFK (selama ${formatDurationLong(durSec)}).`,
    );
  }

  if (!params.isGroup || afkUsers.size === 0) return;

  const targetPhones = new Set<string>();
  for (const jid of params.mentionedJids || []) {
    const bare = jidBareNumber(jid);
    if (bare) targetPhones.add(normalizeWaPhone(bare) || bare);
  }
  if (params.quotedParticipant) {
    const qBare = jidBareNumber(params.quotedParticipant);
    if (qBare) targetPhones.add(normalizeWaPhone(qBare) || qBare);
  }

  for (const target of targetPhones) {
    if (!target || target === returnedPhone) continue;
    const afk = afkUsers.get(target);
    if (!afk) continue;
    const durSec = Math.max(1, Math.floor((Date.now() - afk.since) / 1000));
    await params.sendPlainText(
      params.waJid,
      `💤 *${afk.name || `+${target}`}* sedang AFK (${formatDurationLong(durSec)} yang lalu).\n📝 Alasan: ${afk.reason}`,
    );
  }
}

interface AntiSpamUserState {
  timestamps: number[];
  cooldownUntil: number;
  warnedUntil: number;
  strikes: number;
  lastViolationAt: number;
  inFlight: number;
}

const antiSpamUserStates = new Map<string, AntiSpamUserState>();

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

async function guardCommandAntiSpam(params: {
  platform: BotPlatform;
  waPhone: string;
  waJid: string;
  isOwner: boolean;
  rawText: string;
  sendText: SendWaText;
}): Promise<{ allowed: boolean; release?: () => void }> {
  const { platform, waPhone, waJid, isOwner, rawText, sendText } = params;
  if (isOwner || !rawText.startsWith('.')) {
    return { allowed: true };
  }

  const cfg = store.getAntiSpamConfig();
  if (!cfg.enabled) {
    return { allowed: true };
  }

  const key = `${platform}:${waPhone}`;
  const now = Date.now();
  let state = antiSpamUserStates.get(key);
  if (!state) {
    state = {
      timestamps: [],
      cooldownUntil: 0,
      warnedUntil: 0,
      strikes: 0,
      lastViolationAt: 0,
      inFlight: 0,
    };
    antiSpamUserStates.set(key, state);
  }

  if (antiSpamUserStates.size > 2000) {
    for (const [k, s] of antiSpamUserStates.entries()) {
      if (s.inFlight <= 0 && now > s.cooldownUntil + 300_000 && (s.timestamps[s.timestamps.length - 1] || 0) + 300_000 < now) {
        antiSpamUserStates.delete(k);
      }
    }
  }

  if (state.lastViolationAt > 0 && now - state.lastViolationAt > 300_000) {
    state.strikes = 0;
  }

  const windowMs = cfg.windowSec * 1000;
  state.timestamps = state.timestamps.filter((t) => now - t <= windowMs);

  // If user is currently in cooldown from burst spam, delay message & send anti-spam reply at most once per cooldown window
  if (now < state.cooldownUntil) {
    const remainingSec = Math.max(1, Math.ceil((state.cooldownUntil - now) / 1000));
    await sleepMs(cfg.delayMs);
    const shouldWarn = Date.now() >= state.warnedUntil;
    if (shouldWarn) {
      state.warnedUntil = state.cooldownUntil;
      await sendText(
        waJid,
        [
          '⏳ *ANTI-SPAM AKTIF*',
          'Terlalu banyak perintah dikirim beruntun dari 1 akun.',
          `Pesan ditunda sementara — tunggu *${remainingSec} detik* lagi sebelum mengirim perintah baru.`,
        ].join('\n'),
      );
    }
    return { allowed: false };
  }

  state.timestamps.push(now);

  if (state.timestamps.length > cfg.maxCommands) {
    state.strikes = Math.min(4, state.strikes + 1);
    state.lastViolationAt = now;
    const cooldownDurationMs = cfg.cooldownSec * 1000 * state.strikes;
    state.cooldownUntil = now + cooldownDurationMs;
    state.warnedUntil = state.cooldownUntil;
    const waitSec = Math.ceil(cooldownDurationMs / 1000);

    store.addLog(
      'WARN',
      'ANTI_SPAM',
      `Anti-spam triggered for ${platform}:${waPhone} (${state.timestamps.length} cmd/${cfg.windowSec}s, strike ${state.strikes}, cooldown ${waitSec}s)`,
    );

    await sleepMs(cfg.delayMs);
    await sendText(
      waJid,
      [
        '⏳ *ANTI-SPAM AKTIF*',
        `Anda mengirim terlalu banyak perintah (${state.timestamps.length} perintah dalam ${cfg.windowSec} detik).`,
        `Pesan Anda ditunda sementara — silakan tunggu *${waitSec} detik* sebelum mengirim perintah berikutnya.`,
      ].join('\n'),
    );
    return { allowed: false };
  }

  // If the same user still has a previous command running, gently stagger/delay execution
  if (state.inFlight > 0) {
    await sleepMs(Math.min(cfg.delayMs, 1200));
  }

  state.inFlight += 1;
  let released = false;
  return {
    allowed: true,
    release: () => {
      if (released) return;
      released = true;
      state.inFlight = Math.max(0, state.inFlight - 1);
    },
  };
}

export async function handleIncomingWhatsappCommand(
  params: Parameters<typeof executeIncomingWhatsappCommand>[0],
): Promise<CommandOutcome> {
  const platform = params.platform || 'whatsapp';
  const waPhone = normalizeWaPhone(params.waPhone) || params.waPhone;
  const rawText = normalizeBotCommandText(params.text, params.botUsername);
  if (!rawText) return 'failed';

  const guard = await guardCommandAntiSpam({
    platform,
    waPhone,
    waJid: params.waJid,
    isOwner: store.isOwner(waPhone),
    rawText,
    sendText: params.sendText,
  });

  if (!guard.allowed) {
    return 'failed';
  }

  try {
    return await executeIncomingWhatsappCommand(params);
  } finally {
    guard.release?.();
  }
}

async function executeIncomingWhatsappCommand(params: {
  platform?: BotPlatform;
  botUsername?: string;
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
  rawMessage?: unknown;
  deleteMessage?: DeleteWaMessage;
  editMessage?: EditWaMessage;
  sendText: SendWaText;
  sendPlainText?: SendWaPlainText;
  sendButtons?: SendWaButtons;
  sendSticker?: SendWaSticker;
  sendStickerPack?: SendWaStickerPack;
  sendAudioSticker?: SendWaAudioSticker;
  sendImage?: SendWaImage;
  sendVideo?: SendWaVideo;
  sendLivePhoto?: SendWaLivePhoto;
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
  sendPoll?: SendWaPoll;
  triggerPrayerAnnouncement?: (opts?: {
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
  }>;
  triggerReconnect?: (reason?: string) => Promise<WhatsappSessionInfo | TelegramSessionInfo>;
  callMusic?: (params: StartMusicCallParams) => Promise<ActiveMusicCallInfo>;
  callMusicGroup?: (params: StartGroupMusicCallParams) => Promise<ActiveMusicCallInfo>;
  enqueueMusicTrack?: (params: EnqueueMusicTrackParams) => EnqueueMusicTrackResult;
  skipMusicTrack?: () => SkipMusicTrackResult;
  clearMusicQueue?: () => ClearMusicQueueResult;
  stopMusicCall?: (reason?: string) => boolean;
  muteMusicCall?: (muted: boolean) => boolean;
  getMusicCallStatus?: () => ActiveMusicCallInfo | null;
  warmupVoip?: () => Promise<void>;
  onDeferredOutcome?: (succeeded: boolean) => Promise<void> | void;
}): Promise<CommandOutcome> {
  const {
    platform = 'whatsapp',
    botUsername,
    waJid,
    rawMessage,
    deleteMessage,
    editMessage,
    sendText,
    sendPlainText,
    sendSticker,
    sendStickerPack,
    sendAudioSticker,
    sendImage,
    sendVideo,
    sendLivePhoto,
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
    sendPoll,
    triggerPrayerAnnouncement,
    triggerReconnect,
    callMusic,
    callMusicGroup,
    enqueueMusicTrack,
    skipMusicTrack,
    clearMusicQueue,
    stopMusicCall,
    muteMusicCall,
    getMusicCallStatus,
    warmupVoip,
    onDeferredOutcome,
  } = params;
  const sendButtons: SendWaButtons =
    params.sendButtons || (async (jid, opts) => sendText(jid, opts.body, opts.imageBuffer));
  const waPhone = normalizeWaPhone(params.waPhone) || params.waPhone;
  const rawText = normalizeBotCommandText(params.text, botUsername);
  if (!rawText) return 'failed';

  const formatUserId = (id: string) => (platform === 'telegram' ? id : `+${id}`);
  const platformLabel = platform === 'telegram' ? 'Telegram' : 'WhatsApp';
  const isOwner = store.isOwner(waPhone);
  const isAdmin = store.isBotAdmin(waPhone);

  let cachedShareMediaPromise: ReturnType<NonNullable<typeof getShareMedia>> | null = null;
  const readSharedMediaOnce = async () => {
    if (!getShareMedia) return null;
    if (!cachedShareMediaPromise) {
      cachedShareMediaPromise = getShareMedia().catch(() => null);
    }
    return cachedShareMediaPromise;
  };

  const resolveTextOrRepliedFile = async (
    inlineText: string,
    maxBytes = 100_000,
  ): Promise<{ text: string; fileName?: string; binaryRejected?: string }> => {
    const direct = inlineText.trim();
    if (direct) return { text: direct };

    const shared = await readSharedMediaOnce();
    if (
      shared &&
      (shared.kind === 'document' ||
        (shared.mimetype || '').toLowerCase() === 'image/svg+xml' ||
        /\.svg$/i.test(shared.fileName || ''))
    ) {
      if (shared.buffer.length > maxBytes) {
        return {
          text: '',
          fileName: shared.fileName,
          binaryRejected: `Ukuran file terlalu besar (${Math.round(shared.buffer.length / 1024)} KB). Maksimal ${Math.round(maxBytes / 1024)} KB.`,
        };
      }
      const sample = shared.buffer.subarray(0, Math.min(shared.buffer.length, 4096));
      if (sample.includes(0)) {
        return {
          text: '',
          fileName: shared.fileName,
          binaryRejected: `File *${shared.fileName || 'lampiran'}* adalah file biner/media, bukan file teks/kode.`,
        };
      }
      const decoded = shared.buffer.toString('utf8').trim();
      if (decoded) {
        return { text: decoded, fileName: shared.fileName };
      }
    }

    return { text: quotedText?.trim() || '' };
  };

  if (store.isBanned(waPhone)) {
    await sendText(
      waJid,
      `Akun Anda (${formatUserId(waPhone)}) sedang diblokir oleh Owner. Hubungi +${OWNER_PHONE} jika ini kekeliruan.`,
    );
    return 'failed';
  }

  const botMode = store.getSettings().botMode || 'public';
  if (botMode === 'owner' && !isOwner) {
    await sendText(waJid, 'Bot sedang dalam mode Maintenance (Owner Only). Silakan coba lagi nanti.');
    return 'failed';
  }
  if (botMode === 'vip' && !isOwner && !isAdmin && !store.isVip(waPhone)) {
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
    const originMsg = pending.originMessage || activeUploadOriginMessages.get(waPhone);

    if (lower === 'batal' || lower === 'cancel' || lower === 'batalkan') {
      for (const t of pending.tracks) deleteLocalUploadAudio(t.sourceUrl);
      store.clearPendingBatch(waPhone);
      activeUploadOriginMessages.delete(waPhone);
      await cleanupUploadIntermediateMessages(waPhone, deleteMessage, pending.botMessageKeys);
      if (isGroup) void deleteMessage?.().catch(() => {});
      await sendButtons(
        waJid,
        {
          title: 'UPLOAD DIBATALKAN',
          body: [
            '┌─❖ STATUS',
            '│ ▸ Batch upload berhasil dibatalkan.',
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        },
        originMsg ? { quotedOverride: originMsg } : undefined,
      );
      return 'success';
    }

    const startPendingBatchUpload = async (): Promise<CommandOutcome> => {
      store.clearPendingBatch(waPhone);
      await cleanupUploadIntermediateMessages(waPhone, deleteMessage, pending.botMessageKeys);
      if (isGroup) void deleteMessage?.().catch(() => {});
      const batchOriginMsg = originMsg;
      const sendProgressOpts = batchOriginMsg ? { quotedOverride: batchOriginMsg } : undefined;
      const liveEditor = createLiveProgressEditor({
        sendInitial: (txt) =>
          sendPlainText
            ? sendPlainText(waJid, txt, sendProgressOpts)
            : sendText(waJid, txt, undefined, sendProgressOpts),
        editMessage,
        minIntervalMs: 1500,
      });
      let latestSnapshot: BatchProgressSnapshot | null = null;

      try {
        const { batchId, items } = await enqueueUploadBatch({
          waPhone,
          waJid,
          ownerId: pending.ownerId,
          allowMax100: isOwner || store.isVip(waPhone),
          tracks: pending.tracks.map((t) => ({
            sourceUrl: t.sourceUrl,
            fallbackSourceUrls: t.fallbackSourceUrls,
            platform: t.platform,
            title: t.title,
            speed: t.speed,
            resolvedAudioUrl: t.resolvedAudioUrl,
          })),
          onProgress: (snapshot) => {
            latestSnapshot = snapshot;
            if (snapshot.done) return;
            liveEditor.update(formatUploadBatchProgressMessage(snapshot));
          },
          onBatchComplete: async (results) => {
            const anySuccess = results.some((r) => r.status === 'SUCCESS');
            if (onDeferredOutcome) {
              await onDeferredOutcome(anySuccess);
            }
            const okCount = results.filter((r) => r.status === 'SUCCESS').length;
            const failCount = results.length - okCount;
            const finalSnapshot: BatchProgressSnapshot = latestSnapshot
              ? {
                  ...latestSnapshot,
                  total: results.length,
                  completed: results.length,
                  successCount: okCount,
                  failedCount: failCount,
                  waitingCount: 0,
                  activeCount: 0,
                  percent: 100,
                  done: true,
                  items: results,
                }
              : {
                  batchId,
                  total: results.length,
                  completed: results.length,
                  successCount: okCount,
                  failedCount: failCount,
                  waitingCount: 0,
                  activeCount: 0,
                  percent: 100,
                  done: true,
                  items: results,
                  logs: [`[${formatWibClockTime()}] Upload selesai (${okCount} sukses, ${failCount} gagal)`],
                };
            await liveEditor.flushFinal(formatUploadBatchProgressMessage(finalSnapshot));
            if (!store.getPendingBatch(waPhone)) {
              activeUploadOriginMessages.delete(waPhone);
            }
            await sendButtons(
              waJid,
              {
                title: 'UPLOAD SELESAI',
                body: formatBatchResultMessage(results),
                buttons: [
                  { id: '.library', text: 'Library' },
                  { id: '.history', text: 'Riwayat' },
                  { id: '.menu', text: 'Menu Utama' },
                ],
              },
              sendProgressOpts,
            );
          },
        });

        const initialSnapshot: BatchProgressSnapshot = {
          batchId,
          total: items.length,
          completed: 0,
          successCount: 0,
          failedCount: 0,
          waitingCount: items.length,
          activeCount: 0,
          percent: 0,
          done: false,
          items,
          logs: [`[${formatWibClockTime()}] Antrean dimulai (${items.length} lagu)`],
        };
        await liveEditor.start(formatUploadBatchProgressMessage(initialSnapshot));
        return 'deferred';
      } catch (err) {
        await liveEditor.stopAndGetKey();
        activeUploadOriginMessages.delete(waPhone);
        await cleanupUploadIntermediateMessages(waPhone, deleteMessage);
        await sendText(
          waJid,
          `Gagal memulai upload: ${err instanceof Error ? err.message : 'kuota atau antrean tidak valid'}`,
          undefined,
          originMsg ? { quotedOverride: originMsg } : undefined,
        );
        return 'failed';
      }
    };

    if (lower === 'konfirmasi' || lower === 'confirm' || lower === 'konfirmasi upload') {
      return await startPendingBatchUpload();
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
      return await startPendingBatchUpload();
    }

    if (lower === 'atur' || lower === 'atur per lagu') {
      await cleanupUploadIntermediateMessages(waPhone, deleteMessage, pending.botMessageKeys);
      if (isGroup) void deleteMessage?.().catch(() => {});
      const sentKey = await sendButtons(
        waJid,
        buildPerTrackSpeedOptions(0, pending.tracks.length, pending.tracks[0].title),
        originMsg ? { quotedOverride: originMsg } : undefined,
      );
      pending.mode = 'select_per_track_speed';
      pending.currentTrackIdx = 0;
      pending.botMessageKeys = sentKey ? [sentKey] : [];
      if (sentKey) pushUploadMessageKey(waPhone, sentKey);
      store.setPendingBatch(waPhone, pending);
      return 'success';
    }

    const globalSpeed = parseSpeedToken(rawText);
    if (globalSpeed) {
      if (pending.mode === 'select_per_track_speed') {
        const idx = pending.currentTrackIdx;
        pending.tracks[idx].speed = globalSpeed;
        if (idx + 1 < pending.tracks.length) {
          await cleanupUploadIntermediateMessages(waPhone, deleteMessage, pending.botMessageKeys);
          if (isGroup) void deleteMessage?.().catch(() => {});
          pending.currentTrackIdx = idx + 1;
          const sentKey = await sendButtons(
            waJid,
            buildPerTrackSpeedOptions(
              idx + 1,
              pending.tracks.length,
              pending.tracks[idx + 1].title,
              `Lagu #${idx + 1} diset ke ${globalSpeed}`,
            ),
            originMsg ? { quotedOverride: originMsg } : undefined,
          );
          pending.botMessageKeys = sentKey ? [sentKey] : [];
          if (sentKey) pushUploadMessageKey(waPhone, sentKey);
          store.setPendingBatch(waPhone, pending);
          return 'success';
        }
        return await startPendingBatchUpload();
      }

      for (const t of pending.tracks) {
        t.speed = globalSpeed;
      }
      return await startPendingBatchUpload();
    }
  }

  let effectiveRawText = rawText;
  if (!rawText.startsWith('.')) {
    const gameReply = submitGameReply(waJid, waPhone, senderName || formatUserId(waPhone), rawText);
    if (gameReply.matched && gameReply.replyText) {
      await sendText(waJid, gameReply.replyText);
      return 'success';
    }
    if (canConsumePlainLiveWebReply(waJid, waPhone, rawText)) {
      effectiveRawText = `.play ${rawText.trim()}`;
    }
  }

  const [cmdRaw, ...restParts] = effectiveRawText.split(/\s+/);
  const cmd = cmdRaw.toLowerCase();

  if (cmd === '.start' || cmd === '.menu' || cmd === '.help') {
    await sendButtons(waJid, buildMainMenuOptions(waPhone, platform));
    return 'success';
  }

  if (cmd === '.id' || cmd === '.myid' || cmd === '.cekid') {
    const quota = store.getQuotaStatus(waPhone);
    await sendButtons(waJid, {
      title: `CEK ID AKUN & CHAT (${platformLabel.toUpperCase()})`,
      body: [
        `┌─❖ IDENTITAS ${platformLabel.toUpperCase()}`,
        `│ Platform  : ${platformLabel}`,
        `│ User ID   : ${waPhone}`,
        `│ Chat ID   : ${waJid}`,
        `│ Tipe Chat : ${isGroup ? 'Grup' : 'Private Chat (DM)'}`,
        `│ Akses     : ${quota.isOwner ? 'OWNER BOT' : isAdmin ? (quota.isVip ? 'ADMIN + VIP' : 'ADMIN BOT') : quota.isVip ? 'VIP UNLIMITED' : 'FREE PLAN'}`,
        ...(platform === 'telegram' && !quota.isOwner
          ? ['│ Tip Owner : Masukkan User ID di pengaturan Telegram Owner IDs dashboard.']
          : []),
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.limit', text: 'Cek Kuota' },
        { id: '.menu', text: 'Menu Utama' },
      ],
    });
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
        `│ ${platform === 'telegram' ? 'User ID' : 'Nomor  '}: ${formatUserId(waPhone)}`,
        `│ Paket  : ${quota.isOwner ? 'OWNER' : quota.isVip ? 'VIP UNLIMITED' : 'FREE PLAN'}`,
        `│ VIP    : ${quota.isVip ? expText : 'Belum VIP'}`,
        `│ Harian : ${quota.unlimited ? 'Unlimited' : `${quota.used}/${quota.limit} terpakai (sisa ${quota.dailyRemaining})`}`,
        ...(!quota.unlimited && quota.bonusRemaining > 0
          ? [`│ Bonus  : +${quota.bonusRemaining} limit ekstra (tidak hangus harian)`]
          : []),
        `│ Total  : ${quota.unlimited ? 'Unlimited' : `${quota.remaining} upload tersisa`}`,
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
      const rawAfterAddVip = rawText.replace(/^\.addvip\b/i, '').trim();
      const tokens = rawAfterAddVip ? rawAfterAddVip.split(/[\s,;]+/).filter(Boolean) : [];
      const phoneTokens: string[] = [];
      let daysToken = '';

      for (const jid of mentionedJids) {
        const bare = jidBareNumber(jid);
        if (bare && bare.length >= 7) {
          phoneTokens.push(bare);
        }
      }

      for (const tok of tokens) {
        const stripped = tok.replace(/^@/, '').trim();
        if (!stripped) continue;
        const low = stripped.toLowerCase();
        if (/^(perm|permanen|permanent)$/i.test(low)) {
          daysToken = '0';
          continue;
        }
        const daySuffixMatch = low.match(/^(\d{1,4})(d|h|hari|day|days)$/i);
        if (daySuffixMatch) {
          daysToken = daySuffixMatch[1];
          continue;
        }
        const digits = stripped.replace(/\D/g, '');
        if (digits.length >= 7 && digits.length <= 20) {
          phoneTokens.push(digits);
        } else if (/^\d{1,4}$/.test(stripped)) {
          daysToken = stripped;
        } else if (!tok.startsWith('@')) {
          phoneTokens.push(tok);
        }
      }

      const quotedTarget = quotedParticipant ? jidBareNumber(quotedParticipant) : '';
      if (phoneTokens.length === 0 && quotedTarget && quotedTarget.length >= 7) {
        phoneTokens.push(quotedTarget);
      }

      if (phoneTokens.length === 0) {
        await sendButtons(waJid, {
          title: 'TAMBAH USER VIP (BATCH S/D 100)',
          body: [
            '┌─❖ TAMBAH USER VIP',
            '│ ▸ .addvip <nomor> [hari]',
            '│ ▸ Batch (maks 100 orang):',
            '│   .addvip 6281111,6282222,6283333 30',
            '│   atau pisahkan dengan spasi / baris baru',
            '│ ▸ Gunakan 0 / perm untuk VIP permanen',
            '│ ▸ Bisa juga @mention banyak user atau reply pesan user',
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.listvip', text: 'Daftar VIP' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return 'success';
      }

      const daysRaw = daysToken.toLowerCase();
      const days =
        !daysRaw || daysRaw === 'perm' || daysRaw === 'permanen' || daysRaw === '0'
          ? 0
          : Math.max(1, Number.parseInt(daysRaw, 10) || 30);

      try {
        const result = store.addVipBatch(phoneTokens, days, waPhone, 100);
        if (result.added.length === 1) {
          const rec = result.added[0];
          store.addLog('INFO', 'OWNER_VIP', `Added VIP +${rec.waPhone} (${days === 0 ? 'permanent' : `${days}d`})`);
          await sendButtons(waJid, {
            title: 'VIP DITAMBAHKAN',
            body: [
              '┌─❖ VIP BERHASIL DITAMBAHKAN',
              `│ Nomor   : +${rec.waPhone}`,
              `│ Durasi  : ${rec.expiresAt ? `${days} hari` : 'Permanen'}`,
              `│ Expired : ${rec.expiresAt ? new Date(rec.expiresAt).toLocaleString('id-ID') : 'Tidak ada'}`,
              '│ Kuota   : Unlimited · Batch 100 Lagu',
              '└─────────────────────',
            ].join('\n'),
            buttons: [
              { id: '.listvip', text: 'Daftar VIP' },
              { id: '.menu', text: 'Menu Utama' },
            ],
          });
          return 'success';
        }

        store.addLog(
          'INFO',
          'OWNER_VIP_BATCH',
          `Batch added ${result.added.length} VIPs (${days === 0 ? 'permanent' : `${days}d`}) by owner +${waPhone}`,
        );
        const previewList = result.added.slice(0, 20).map((r, i) => `│ ${i + 1}. +${r.waPhone}`);
        if (result.added.length > 20) {
          previewList.push(`│ ... dan ${result.added.length - 20} nomor lainnya`);
        }
        const extraWarnings: string[] = [];
        if (result.skippedOverflow > 0) {
          extraWarnings.push(`│ ⚠️ ${result.skippedOverflow} nomor dilewati (batas batch maks 100)`);
        }
        if (result.invalid.length > 0) {
          extraWarnings.push(`│ ⚠️ ${result.invalid.length} format tidak valid dilewati`);
        }

        await sendButtons(waJid, {
          title: `VIP BATCH DITAMBAHKAN (${result.added.length})`,
          body: [
            '┌─❖ VIP BATCH BERHASIL DITAMBAHKAN',
            `│ Total   : ${result.added.length} user (maks 100/batch)`,
            `│ Durasi  : ${days === 0 ? 'Permanen' : `${days} hari`}`,
            '│ Kuota   : Unlimited · Batch Upload 100 Lagu',
            ...previewList,
            ...extraWarnings,
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.listvip', text: 'Daftar VIP' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return 'success';
      } catch (err) {
        await sendText(
          waJid,
          err instanceof Error
            ? err.message
            : 'Nomor WhatsApp target tidak valid. Gunakan kode negara, misal: .addvip 6281234567890 30',
        );
        return 'failed';
      }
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

    if (cmd === '.addadmin') {
      const rawAfterAddAdmin = rawText.replace(/^\.addadmin\b/i, '').trim();
      const tokens = rawAfterAddAdmin ? rawAfterAddAdmin.split(/[\s,;]+/).filter(Boolean) : [];
      const phoneTokens: string[] = [];

      for (const jid of mentionedJids) {
        const bare = jidBareNumber(jid);
        if (bare && bare.length >= 6) {
          phoneTokens.push(bare);
        }
      }

      for (const tok of tokens) {
        const stripped = tok.replace(/^@/, '').trim();
        if (!stripped) continue;
        const digits = stripped.replace(/\D/g, '');
        if (digits.length >= 6 && digits.length <= 20) {
          phoneTokens.push(digits);
        } else if (!tok.startsWith('@')) {
          phoneTokens.push(tok);
        }
      }

      const quotedTarget = quotedParticipant ? jidBareNumber(quotedParticipant) : '';
      if (phoneTokens.length === 0 && quotedTarget && quotedTarget.length >= 6) {
        phoneTokens.push(quotedTarget);
      }

      if (phoneTokens.length === 0) {
        await sendButtons(waJid, {
          title: 'TAMBAH ADMIN MENU MUSIK',
          body: [
            '┌─❖ TAMBAH ADMIN (.addadmin)',
            '│ ▸ .addadmin <nomor/@tag/reply>',
            '│ ▸ Bisa batch: .addadmin 6281111,6282222',
            '│ ▸ Bisa reply pesan target atau @mention di grup',
            '│ ▸ Akses Admin: Menu Musik (.music, .musicgc, .addmusic, .skip, .stopmusic)',
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.listadmin', text: 'Daftar Admin' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return 'success';
      }

      try {
        const result = store.addBotAdminBatch(phoneTokens, waPhone, 100);
        store.addLog(
          'INFO',
          'OWNER_ADMIN',
          `Added ${result.added.length} bot admin(s) by owner +${waPhone}`,
        );
        const listLines = result.added.slice(0, 20).map((r, i) => `│ ${i + 1}. ${formatUserId(r.waPhone)}`);
        if (result.added.length > 20) {
          listLines.push(`│ ... dan ${result.added.length - 20} lainnya`);
        }
        const extraWarnings: string[] = [];
        if (result.invalid.length > 0) {
          extraWarnings.push(`│ ⚠️ ${result.invalid.length} format tidak valid dilewati`);
        }
        await sendButtons(waJid, {
          title: `ADMIN MUSIK DITAMBAHKAN (${result.added.length})`,
          body: [
            '┌─❖ AKSES MENU MUSIK DIBERIKAN',
            ...listLines,
            ...extraWarnings,
            '│ Hak Akses : *.menumusic*, *.music*, *.musicgc*, *.addmusic*, *.skip*, *.stopmusic*',
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.listadmin', text: 'Daftar Admin' },
            { id: '.menumusic', text: 'Menu Musik' },
          ],
        });
        return 'success';
      } catch (err) {
        await sendText(
          waJid,
          err instanceof Error
            ? err.message
            : 'Nomor target tidak valid. Contoh: .addadmin 6281234567890',
        );
        return 'failed';
      }
    }

    if (cmd === '.deladmin') {
      const mentionedTarget = mentionedJids[0] ? jidBareNumber(mentionedJids[0]) : '';
      const quotedTarget = quotedParticipant ? jidBareNumber(quotedParticipant) : '';
      const targetPhone = normalizeWaPhone(restParts[0] || mentionedTarget || quotedTarget || '');
      if (!targetPhone) {
        await sendButtons(waJid, {
          title: 'HAPUS ADMIN MUSIK',
          body: [
            '┌─❖ HAPUS ADMIN (.deladmin)',
            '│ ▸ .deladmin <nomor/@tag/reply>',
            '│    ↳ Contoh: .deladmin 6281234567890',
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.listadmin', text: 'Daftar Admin' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return 'success';
      }
      if (store.isOwner(targetPhone)) {
        await sendText(waJid, 'Owner utama tidak dapat dihapus dari akses admin.');
        return 'failed';
      }
      const removed = store.removeBotAdmin(targetPhone);
      store.addLog('INFO', 'OWNER_ADMIN', `Removed bot admin ${targetPhone}: ${removed}`);
      await sendButtons(waJid, {
        title: 'STATUS ADMIN DIPERBARUI',
        body: removed
          ? `Akses Admin Menu Musik untuk ${formatUserId(targetPhone)} telah dicabut.`
          : `Nomor ${formatUserId(targetPhone)} tidak terdaftar sebagai Admin.`,
        buttons: [
          { id: '.listadmin', text: 'Daftar Admin' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return removed ? 'success' : 'failed';
    }

    if (cmd === '.listadmin') {
      const admins = store.listBotAdmins();
      const lines = [
        `┌─❖ OWNER & ADMIN MENU MUSIK (${admins.length + 1})`,
        `│ 👑 Owner : +${OWNER_PHONE} (Full Akses)`,
        ...(admins.length > 0
          ? admins.map(
              (a, i) =>
                `│ ${i + 1}. ${formatUserId(a.waPhone)} · Admin (Menu Musik)`,
            )
          : ['│ _(Belum ada admin tambahan — pakai .addadmin <nomor/@tag>)_']),
        '└─────────────────────',
      ];
      await sendButtons(waJid, {
        title: `DAFTAR ADMIN MUSIK (${admins.length})`,
        body: lines.join('\n'),
        buttons: [
          { id: '.addadmin', text: 'Tambah Admin' },
          { id: '.deladmin', text: 'Hapus Admin' },
          { id: '.menumusic', text: 'Menu Musik' },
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

    if (cmd === '.addlimit') {
      const rawAfter = rawText.replace(/^\.addlimit\b/i, '').trim();
      const tokens = rawAfter ? rawAfter.split(/[\s,;]+/).filter(Boolean) : [];
      const phoneTokens: string[] = [];
      let amountValue: number | null = null;

      for (const jid of mentionedJids) {
        const bare = jidBareNumber(jid);
        if (bare && bare.length >= 6) {
          phoneTokens.push(bare);
        }
      }

      for (const tok of tokens) {
        const stripped = tok.replace(/^@/, '').trim();
        if (!stripped) continue;
        const amountMatch = stripped.match(/^(?:\+|limit[:=])?(\d{1,5})$/i);
        if (amountMatch && stripped.length <= 5) {
          const parsedAmt = Number.parseInt(amountMatch[1], 10);
          if (parsedAmt >= 1 && parsedAmt <= 10000) {
            amountValue = parsedAmt;
            continue;
          }
        }
        const digits = stripped.replace(/\D/g, '');
        if (digits.length >= 6 && digits.length <= 20) {
          phoneTokens.push(digits);
        } else if (!tok.startsWith('@')) {
          phoneTokens.push(tok);
        }
      }

      const quotedTarget = quotedParticipant ? jidBareNumber(quotedParticipant) : '';
      if (phoneTokens.length === 0 && quotedTarget && quotedTarget.length >= 6) {
        phoneTokens.push(quotedTarget);
      }

      if (phoneTokens.length === 0 || !amountValue) {
        await sendButtons(waJid, {
          title: 'TAMBAH BONUS LIMIT USER',
          body: [
            '┌─❖ TAMBAH BONUS LIMIT (.addlimit)',
            '│ ▸ .addlimit <nomor/@tag/reply> <jumlah>',
            '│    ↳ Contoh: .addlimit 6281234567890 20',
            '│    ↳ Reply chat user: .addlimit 15',
            '│    ↳ Batch: .addlimit 6281111,6282222 10',
            '│ ▸ Bonus limit tidak hangus saat reset harian 00:00 WIB.',
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.dellimit', text: 'Kurangi Limit' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return 'success';
      }

      try {
        const result = store.addBonusLimitBatch(phoneTokens, amountValue, 100);
        store.addLog(
          'INFO',
          'OWNER_QUOTA',
          `Owner +${waPhone} added +${amountValue} bonus limit to ${result.updated.length} user(s)`,
        );
        if (result.updated.length === 1) {
          const entry = result.updated[0];
          const q = store.getQuotaStatus(entry.waPhone);
          await sendButtons(waJid, {
            title: 'BONUS LIMIT DITAMBAHKAN',
            body: [
              '┌─❖ LIMIT BERHASIL DITAMBAHKAN',
              `│ Target      : ${formatUserId(entry.waPhone)}`,
              `│ Ditambahkan : +${entry.added} limit`,
              `│ Total Bonus : ${entry.totalBonus} limit`,
              `│ Sisa Kuota  : ${q.unlimited ? 'Unlimited (VIP/Owner)' : `${q.remaining} upload (${q.dailyRemaining} harian + ${q.bonusRemaining} bonus)`}`,
              '└─────────────────────',
            ].join('\n'),
            buttons: [
              { id: '.listuser', text: 'Daftar User' },
              { id: '.menu', text: 'Menu Utama' },
            ],
          });
          return 'success';
        }

        const listLines = result.updated
          .slice(0, 20)
          .map((u, i) => `│ ${i + 1}. ${formatUserId(u.waPhone)} (total bonus: ${u.totalBonus})`);
        if (result.updated.length > 20) {
          listLines.push(`│ ... dan ${result.updated.length - 20} user lainnya`);
        }
        await sendButtons(waJid, {
          title: `BONUS LIMIT BATCH (+${amountValue})`,
          body: [
            '┌─❖ LIMIT BATCH DITAMBAHKAN',
            `│ Target      : ${result.updated.length} user`,
            `│ Ditambahkan : +${amountValue} limit/orang`,
            ...listLines,
            ...(result.invalid.length > 0 ? [`│ ⚠️ ${result.invalid.length} format tidak valid dilewati`] : []),
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.listuser', text: 'Daftar User' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return 'success';
      } catch (err) {
        await sendText(
          waJid,
          err instanceof Error ? err.message : 'Gagal menambahkan limit user.',
        );
        return 'failed';
      }
    }

    if (cmd === '.dellimit' || cmd === '.removelimit' || cmd === '.hapuslimit') {
      const rawAfter = rawText.replace(/^\.(?:dellimit|removelimit|hapuslimit)\b/i, '').trim();
      const tokens = rawAfter ? rawAfter.split(/[\s,;]+/).filter(Boolean) : [];
      const mentionedTarget = mentionedJids[0] ? jidBareNumber(mentionedJids[0]) : '';
      const quotedTarget = quotedParticipant ? jidBareNumber(quotedParticipant) : '';
      let targetPhone = '';
      let amountToRemove: number | undefined;

      for (const tok of tokens) {
        const stripped = tok.replace(/^@/, '').trim();
        if (!stripped) continue;
        if (/^\d{1,5}$/.test(stripped)) {
          const num = Number.parseInt(stripped, 10);
          if (num >= 1 && num <= 10000) {
            amountToRemove = num;
            continue;
          }
        }
        const digits = stripped.replace(/\D/g, '');
        if (!targetPhone && digits.length >= 6 && digits.length <= 20) {
          targetPhone = normalizeWaPhone(digits);
        }
      }

      if (!targetPhone) {
        targetPhone = normalizeWaPhone(mentionedTarget || quotedTarget || '');
      }

      if (!targetPhone) {
        await sendButtons(waJid, {
          title: 'KURANGI / HAPUS BONUS LIMIT',
          body: [
            '┌─❖ KURANGI LIMIT (.dellimit)',
            '│ ▸ .dellimit <nomor/@tag/reply> [jumlah]',
            '│    ↳ Hapus semua bonus: .dellimit 6281234567890',
            '│    ↳ Kurangi sebagian: .dellimit 6281234567890 5',
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
      }

      const res = store.removeBonusLimit(targetPhone, amountToRemove);
      store.addLog(
        'INFO',
        'OWNER_QUOTA',
        `Owner ${amountToRemove ? `removed ${amountToRemove}` : 'cleared'} bonus limit for ${targetPhone} -> remaining=${res.remainingBonus}`,
      );
      await sendButtons(waJid, {
        title: 'BONUS LIMIT DIPERBARUI',
        body: res.removed
          ? amountToRemove
            ? `Bonus limit untuk ${formatUserId(res.waPhone)} dikurangi. Sisa bonus: ${res.remainingBonus}.`
            : `Semua bonus limit untuk ${formatUserId(res.waPhone)} telah dihapus.`
          : `User ${formatUserId(res.waPhone)} tidak memiliki bonus limit aktif.`,
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return res.removed ? 'success' : 'failed';
    }

    if (cmd === '.antispam') {
      const arg0 = (restParts[0] || '').trim().toLowerCase();
      if (!arg0 || arg0 === 'status') {
        const cfg = store.getAntiSpamConfig();
        await sendButtons(waJid, {
          title: 'PENGATURAN ANTI-SPAM',
          body: [
            '┌─❖ STATUS ANTI-SPAM PERINTAH',
            `│ Status   : ${cfg.enabled ? 'AKTIF ✅' : 'NONAKTIF ❌'}`,
            `│ Batas    : Maks ${cfg.maxCommands} perintah per ${cfg.windowSec} detik`,
            `│ Cooldown : ${cfg.cooldownSec} detik (naik otomatis jika spam ulang)`,
            `│ Tunda    : ${cfg.delayMs} ms sebelum membalas anti-spam`,
            '│',
            '│ ▸ .antispam on / off',
            '│ ▸ .antispam <maksCmd> <windowDetik> <cooldownDetik> [delayMs]',
            '│    ↳ Contoh: .antispam 3 8 15 1800',
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: cfg.enabled ? '.antispam off' : '.antispam on', text: cfg.enabled ? 'Matikan Anti-Spam' : 'Aktifkan Anti-Spam' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return 'success';
      }

      if (arg0 === 'on' || arg0 === 'aktif' || arg0 === 'enable') {
        const cfg = store.updateAntiSpamConfig({ enabled: true });
        store.addLog('INFO', 'ANTI_SPAM', `Owner +${waPhone} enabled anti-spam`);
        await sendButtons(waJid, {
          title: 'ANTI-SPAM DIAKTIFKAN',
          body: `Anti-spam aktif ✅ (maks ${cfg.maxCommands} perintah/${cfg.windowSec}s, tunda ${cfg.delayMs}ms, cooldown ${cfg.cooldownSec}s).`,
          buttons: [
            { id: '.antispam status', text: 'Cek Status' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return 'success';
      }

      if (arg0 === 'off' || arg0 === 'nonaktif' || arg0 === 'disable') {
        store.updateAntiSpamConfig({ enabled: false });
        store.addLog('WARN', 'ANTI_SPAM', `Owner +${waPhone} disabled anti-spam`);
        await sendButtons(waJid, {
          title: 'ANTI-SPAM DINONAKTIFKAN',
          body: 'Anti-spam perintah telah dimatikan ❌.',
          buttons: [
            { id: '.antispam on', text: 'Aktifkan Lagi' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return 'success';
      }

      const maxCmd = Number.parseInt(restParts[0] || '', 10);
      const winSec = Number.parseInt(restParts[1] || '', 10);
      const cdSec = Number.parseInt(restParts[2] || '', 10);
      const delayMs = restParts[3] ? Number.parseInt(restParts[3], 10) : undefined;
      if (!Number.isFinite(maxCmd) || maxCmd < 2) {
        await sendText(
          waJid,
          'Format: *.antispam on*, *.antispam off*, atau *.antispam <maksCmd 2-20> <windowDetik 3-60> <cooldownDetik 5-300> [delayMs]*',
        );
        return 'failed';
      }

      const nextCfg = store.updateAntiSpamConfig({
        enabled: true,
        maxCommands: maxCmd,
        ...(Number.isFinite(winSec) ? { windowSec: winSec } : {}),
        ...(Number.isFinite(cdSec) ? { cooldownSec: cdSec } : {}),
        ...(typeof delayMs === 'number' && Number.isFinite(delayMs) ? { delayMs } : {}),
      });
      store.addLog(
        'INFO',
        'ANTI_SPAM',
        `Owner updated anti-spam: max=${nextCfg.maxCommands}/${nextCfg.windowSec}s cooldown=${nextCfg.cooldownSec}s delay=${nextCfg.delayMs}ms`,
      );
      await sendButtons(waJid, {
        title: 'ANTI-SPAM DIPERBARUI',
        body: [
          '┌─❖ KONFIGURASI ANTI-SPAM BARU',
          `│ Status   : AKTIF ✅`,
          `│ Batas    : ${nextCfg.maxCommands} perintah / ${nextCfg.windowSec} detik`,
          `│ Cooldown : ${nextCfg.cooldownSec} detik`,
          `│ Tunda    : ${nextCfg.delayMs} ms`,
          '└─────────────────────',
        ].join('\n'),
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
            const tag = q.isOwner
              ? 'OWNER'
              : store.isBotAdmin(u.waPhone)
                ? 'ADMIN'
                : q.isVip
                  ? 'VIP'
                  : q.bonusRemaining > 0
                    ? `${q.used}/${q.limit} +${q.bonusRemaining}`
                    : `${q.used}/${q.limit}`;
            const idBadge = u.platform === 'telegram' ? `TG:${u.waPhone}` : `+${u.waPhone}`;
            return `│ ${i + 1}. ${idBadge} (@${u.robloxUsername}) [${tag}]`;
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
      const admins = store.listBotAdmins().length;
      const banned = store.listBanned().length;
      const settings = store.getSettings();
      await sendButtons(waJid, {
        title: 'BAXDEV OWNER STATS',
        body: [
          '┌─❖ STATISTIK SERVER',
          `│ Status WA      : ${snap.session.status}`,
          `│ Status TG      : ${snap.telegram.status}${snap.telegram.botUsername ? ` (@${snap.telegram.botUsername})` : ''}`,
          `│ Mode 24/7      : Aktif (Auto-Reconnect 30 menit)`,
          `│ Next Reconnect : ${formatReconnectEta(platform === 'telegram' ? snap.telegram.nextReconnectAt : snap.session.nextReconnectAt)}`,
          `│ Mode Bot       : ${(settings.botMode || 'public').toUpperCase()}`,
          `│ Limit Free     : ${settings.freeDailyLimit ?? 10} musik/hari`,
          `│ Total User     : ${snap.stats.totalUsers}`,
          `│ Grup Telegram  : ${snap.telegram.knownGroupsCount} grup · ${snap.telegram.knownUsersCount} user`,
          `│ Admin Musik    : ${admins} · User VIP: ${vips}`,
          `│ Diblokir       : ${banned}`,
          `│ Antrean        : ${snap.stats.activeQueueCount} aktif`,
          `│ Upload OK      : ${snap.stats.successUploads} / ${snap.stats.totalUploads}`,
          `│ Library        : ${snap.stats.libraryCount} musik`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.reconnect', text: 'Reconnect Now' },
          { id: '.mode', text: 'Ubah Mode' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'success';
    }

    if (cmd === '.reconnect') {
      if (!triggerReconnect) {
        await sendText(waJid, 'Fitur reconnect internal belum tersedia di sesi ini.');
        return 'failed';
      }
      await sendText(waJid, `🔄 Memulai ulang koneksi ${platformLabel} bot (refresh sesi 24/7)...`);
      try {
        const nextSession = await triggerReconnect('owner_cmd');
        const accountLine =
          'botUsername' in nextSession
            ? `│ Bot Telegram   : ${nextSession.botUsername ? `@${nextSession.botUsername}` : nextSession.botId || '-'}`
            : `│ Nomor Bot      : +${nextSession.phoneNumber || waPhone}`;
        await sendButtons(waJid, {
          title: `RECONNECT ${platformLabel.toUpperCase()} DIPROSES`,
          body: [
            '┌─❖ STATUS RECONNECT BOT',
            `│ Status         : ${nextSession.status}`,
            '│ Auto-Reconnect : Aktif setiap 30 menit (Uptime terjaga)',
            accountLine,
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.server', text: 'Info Server' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return 'success';
      } catch (err) {
        await sendText(
          waJid,
          `Gagal melakukan reconnect ${platformLabel}: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
        );
        return 'failed';
      }
    }

    if (cmd === '.cekbrowser' || cmd === '.browser') {
      const status = getBrowserEnvironmentStatus();
      const browserListText = status.installedBrowsers.length
        ? status.installedBrowsers.map((b, i) => `│ ${i + 1}. \`${b}\``).join('\n')
        : '│ (Belum ada Chrome/Chromium terdeteksi — akan otomatis terinstall saat dipakai)';

      await sendButtons(waJid, {
        title: 'STATUS BROWSER & RENDER ENGINE',
        body: [
          '┌─❖ LINGKUNGAN SERVER',
          `│ OS / Arch   : ${status.platform} (${status.arch})`,
          `│ RAM Bebas   : ${status.freeMemMb} MB / ${status.totalMemMb} MB`,
          `│ FFmpeg      : ${status.ffmpegReady ? '✅ Siap' : '❌ Belum ada'} (\`${status.ffmpegPath}\`)`,
          `│ Browser Aktif: ${status.activeBrowser ? '✅ Terpasang' : '⚠️ Belum terpasang'}`,
          '└─────────────────────',
          '',
          '╭─「 *BINARY BROWSER TERDETEKSI* 」',
          browserListText,
          '╰────────────────────',
          '',
          '💡 *Perintah Install:*',
          '• *.installchrome* — Pasang Chromium Headless (ringan & cepat)',
          '• *.installchrome full* — Pasang full Chromium Browser',
          '• *.installchrome firefox* — Pasang Mozilla Firefox Playwright',
        ].join('\n'),
        buttons: [
          { id: '.installchrome', text: 'Install Chromium' },
          { id: '.installchrome full', text: 'Install Chrome Full' },
          { id: '.ssweb https://github.com', text: 'Tes SS Web' },
        ],
      });
      return 'success';
    }

    if (cmd === '.installchrome' || cmd === '.installbrowser') {
      const arg = rawText.replace(/^\.(installchrome|installbrowser)\b/i, '').trim().toLowerCase();
      let target: InstallableBrowserTarget = 'chromium-headless-shell';
      if (arg.includes('full') || arg === 'chrome' || arg === 'chromium') {
        target = 'chromium';
      } else if (arg.includes('firefox')) {
        target = 'firefox';
      }
      const withDeps = arg.includes('deps');

      const waitKey = await sendText(
        waJid,
        `⬇️ Sedang mengunduh & memasang *${target}*${withDeps ? ' (+ system deps)' : ''}...\nMohon tunggu 30–120 detik.`,
      );
      try {
        const res = await installBrowserEngine(target, { withDeps });
        await sendButtons(waJid, {
          title: 'INSTALASI BROWSER SELESAI',
          body: [
            `✅ Target   : *${res.target}*`,
            `📁 Cache    : \`${res.cacheDir}\``,
            `🧭 Binary   : ${res.executablePath ? `\`${res.executablePath}\`` : 'Terpasang di cache Playwright'}`,
            `⏱️ Waktu    : ${(res.elapsedMs / 1000).toFixed(1)}s`,
          ].join('\n'),
          buttons: [
            { id: '.cekbrowser', text: 'Cek Browser' },
            { id: '.ssweb https://github.com', text: 'Tes SS Web' },
            { id: '.renderjs demo galaxy', text: 'Tes Render JS' },
          ],
        });
        store.addLog('INFO', 'OWNER_INSTALL_BROWSER', `[${platformLabel}] Installed ${res.target} in ${res.elapsedMs}ms`);
        return 'success';
      } catch (err) {
        await sendText(
          waJid,
          `❌ Gagal menginstall *${target}*: ${err instanceof Error ? err.message : 'kesalahan sistem'}`,
        );
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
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

    if (cmd === '.rvopair') {
      const targetPhone = normalizeWaPhone(restParts[0] || '');
      try {
        const res = await startRvoAndroidSocket(targetPhone || undefined, {
          forceFresh: Boolean(targetPhone),
        });
        await sendButtons(waJid, {
          title: 'RVO ANDROID LISTENER (.rvopair)',
          body: [
            '┌─❖ DEDICATED ANDROID RVO',
            `│ Status : ${res.alreadyRegistered ? 'Sudah Terdaftar' : 'Menunggu Pairing'}`,
            res.pairingCode ? `│ Kode   : *${res.pairingCode}*` : '',
            res.phoneNumber ? `│ Nomor  : +${res.phoneNumber}` : '',
            res.connectedJid ? `│ JID    : ${res.connectedJid}` : '',
            '│',
            `│ 💬 ${res.message}`,
            '└─────────────────────',
          ]
            .filter(Boolean)
            .join('\n'),
          buttons: [
            { id: '.rvostatus', text: 'Cek Status RVO' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return 'success';
      } catch (err) {
        await sendText(
          waJid,
          `Gagal memulai RVO Android Listener: ${err instanceof Error ? err.message : 'error'}`,
        );
        return 'failed';
      }
    }

    if (cmd === '.rvostatus') {
      const st = getRvoListenerStatus();
      await sendButtons(waJid, {
        title: 'STATUS RVO ANDROID LISTENER',
        body: [
          '┌─❖ RVO-ELAINA SNAPSHOT',
          `│ Koneksi      : ${st.connected ? '🟢 TERHUBUNG' : st.starting ? '🟡 MENGHUBUNGKAN' : '⚪ STANDBY / BELUM PAIR'}`,
          `│ Mode Browser : ${st.browserMode}`,
          `│ Sesi Tersimpan: ${st.hasSavedSession ? 'Ya (session-rvo)' : 'Belum'}`,
          `│ JID Tertaut  : ${st.connectedJid || '-'}`,
          `│ Cache Pesan  : ${st.cachedMessages} (VO: ${st.cachedViewOnceCount} · Media: ${st.cachedMediaCount})`,
          st.lastPairingCode ? `│ Kode Pairing : *${st.lastPairingCode}*` : '',
          st.lastError ? `│ Error Terakhir: ${st.lastError}` : '',
          '└─────────────────────',
        ]
          .filter(Boolean)
          .join('\n'),
        buttons: [
          { id: '.rvopair', text: 'Pair / Reconnect' },
          { id: '.rvologout', text: 'Logout RVO' },
        ],
      });
      return 'success';
    }

    if (cmd === '.rvologout') {
      await logoutRvoListener();
      await sendText(waJid, '🔌 Sesi RVO Android Listener berhasil di-logout dan dihapus.');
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
      const recipients =
        platform === 'telegram'
          ? Array.from(
              new Set([
                ...store.listTelegramUsers().map((u) => u.userId),
                ...store
                  .listUsers()
                  .filter((u) => u.platform === 'telegram')
                  .map((u) => u.waPhone),
              ]),
            ).filter((id) => id && id !== waPhone)
          : Array.from(
              new Set([
                ...store
                  .listUsers()
                  .filter((u) => u.platform !== 'telegram')
                  .map((u) => u.waPhone),
                ...store.listVips().map((v) => v.waPhone),
              ]),
            ).filter((p) => p && p !== OWNER_PHONE && !store.getTelegramOwnerIds().includes(p));

      if (recipients.length === 0) {
        await sendText(waJid, 'Belum ada user tujuan untuk broadcast.');
        return 'failed';
      }

      await sendText(waJid, `Mengirim broadcast (${platformLabel}) ke ${recipients.length} user...`);
      let sentOk = 0;
      const formattedBroadcast = [
        '┌─❖ PENGUMUMAN BAXDEV BOT',
        msgBody,
        '└─────────────────────',
      ].join('\n');

      for (const recipientId of recipients) {
        try {
          const targetChatId =
            platform === 'telegram' ? recipientId : `${recipientId}@s.whatsapp.net`;
          await sendText(targetChatId, formattedBroadcast);
          sentOk += 1;
          await new Promise((r) => setTimeout(r, 250));
        } catch {
          // skip failed recipient
        }
      }
      store.addLog('INFO', 'OWNER_BROADCAST', `Broadcast (${platformLabel}) delivered to ${sentOk}/${recipients.length} users`);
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
        await sendText(waJid, `Bot belum bergabung di grup ${platformLabel} mana pun.`);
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
    const hasCredentialsArg = restParts.length >= 2;
    let deletedInGroup = false;
    if (isGroup && deleteMessage) {
      deletedInGroup = await deleteMessage();
    }
    const groupDeleteNotice = isGroup
      ? deletedInGroup
        ? '🔒 Pesan .roblox Anda di grup telah dihapus otomatis demi keamanan API Key.'
        : '⚠️ Gagal menghapus pesan Anda otomatis (jadikan bot Admin Grup!). Segera hapus pesan .roblox Anda secara manual agar API Key aman.'
      : '';
    const replyOpts: BotSendOptions | undefined =
      isGroup && (deletedInGroup || hasCredentialsArg) ? { skipQuote: true } : undefined;

    if (!hasCredentialsArg) {
      await sendButtons(
        waJid,
        {
          title: 'TAUTKAN AKUN ROBLOX',
          body: [
            '┌─❖ TAUTKAN AKUN ROBLOX',
            '│ ▸ .roblox <username/id> <API_KEY>',
            '│    ↳ Contoh: .roblox BamaWardhana rbx_...',
            ...(isGroup
              ? ['│ ▸ 🔒 Pesan .roblox di grup akan dihapus otomatis oleh bot.']
              : []),
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.robloxinfo', text: 'Cek Profil' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        },
        replyOpts,
      );
      return 'success';
    }

    const usernameOrId = restParts[0];
    const apiKey = restParts.slice(1).join(' ').trim();

    const verifyingKey = await sendText(
      waJid,
      [
        'Memverifikasi akun Roblox dan izin API Key...',
        ...(groupDeleteNotice ? [groupDeleteNotice] : []),
      ].join('\n'),
      undefined,
      replyOpts,
    );
    try {
      const profile = await resolveRobloxUser(usernameOrId);
      const validation = await validateRobloxApiKey(apiKey);
      if (verifyingKey && deleteMessage) {
        void deleteMessage(verifyingKey).catch(() => {});
      }
      if (!validation.valid) {
        await sendText(
          waJid,
          [
            'Validasi Roblox API Key gagal.',
            `Detail: ${validation.detail}`,
            'Pastikan API Key aktif dan memiliki izin Assets Read & Write.',
            ...(groupDeleteNotice ? ['', groupDeleteNotice] : []),
          ].join('\n'),
          undefined,
          replyOpts,
        );
        return 'failed';
      }

      const now = new Date().toISOString();
      const masked = maskApiKey(apiKey);
      store.upsertUser({
        id: `${platform === 'telegram' ? 'tg' : 'wa'}_${waPhone}`,
        ownerId: store.getSettings().ownerId,
        waPhone,
        platform,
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
      store.addLog('INFO', `${platform === 'telegram' ? 'TELEGRAM' : 'WHATSAPP'}_ROBLOX`, `Linked ${platformLabel} ${waPhone} to Roblox ${profile.name} (${profile.id})`);
      await sendButtons(
        waJid,
        {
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
            ...(groupDeleteNotice ? [`│ Keamanan     : ${groupDeleteNotice}`] : []),
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.upload', text: 'Upload Musik' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        },
        replyOpts,
      );
      return 'success';
    } catch (err) {
      if (verifyingKey && deleteMessage) {
        void deleteMessage(verifyingKey).catch(() => {});
      }
      await sendText(
        waJid,
        [
          `Gagal menghubungkan akun Roblox: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
          ...(groupDeleteNotice ? ['', groupDeleteNotice] : []),
        ].join('\n'),
        undefined,
        replyOpts,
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

    const quota = store.getQuotaStatus(waPhone);
    if (!quota.unlimited && quota.remaining <= 0) {
      await sendButtons(waJid, {
        title: 'KUOTA HARIAN HABIS',
        body: [
          '┌─❖ KUOTA HARIAN HABIS',
          `│ Batas Free Plan (${quota.limit} musik/hari) sudah terpakai.`,
          '│ Kuota direset otomatis pukul 00:00 WIB.',
          `│ Hubungi Owner (+${OWNER_PHONE}) untuk tambah limit / upgrade VIP.`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.limit', text: 'Cek Kuota' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'failed';
    }

    const customTitleArg = rawText.replace(/^\.upload\b/i, '').trim();
    const isPrivilegedBatch = isOwner || quota.isVip;
    const settings = store.getSettings();
    const maxLinks = isPrivilegedBatch
      ? 100
      : Math.min(100, Math.max(1, settings.maxLinksPerBatch || 20));
    const maxDurationSec = settings.maxAudioDurationSec || 420;
    const maxInputMb = Math.max(settings.maxFileSizeMb || 20, 45);

    // Check for sent or replied audio/VN or video file first
    let incomingAudioBuf: Buffer | null = null;
    let incomingVideoBuf: Buffer | null = null;
    let mediaDownloadErr: string | null = null;
    try {
      if (getAudioBuffer) {
        incomingAudioBuf = await getAudioBuffer();
      }
      if (!incomingAudioBuf && getVideoBuffer) {
        incomingVideoBuf = await getVideoBuffer();
      }
    } catch (err) {
      mediaDownloadErr =
        err instanceof Error ? err.message : 'Gagal mengunduh media yang di-reply.';
    }

    if (mediaDownloadErr) {
      await sendText(waJid, `Gagal mengunduh file audio/video: ${mediaDownloadErr}`);
      return 'failed';
    }

    if (incomingAudioBuf || incomingVideoBuf) {
      if (!quota.unlimited && quota.remaining < 1) {
        await sendButtons(waJid, {
          title: 'KUOTA TIDAK MENCUKUPI',
          body: [
            '┌─❖ KUOTA TIDAK MENCUKUPI',
            `│ Sisa kuota : ${quota.remaining} lagu`,
            '│ Hubungi Owner untuk tambah limit / VIP.',
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.limit', text: 'Cek Kuota' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return 'failed';
      }

      const isFromVideo = Boolean(incomingVideoBuf && !incomingAudioBuf);
      const waitKey = await (sendPlainText
        ? sendPlainText(
            waJid,
            isFromVideo
              ? '⏳ Mengekstrak audio dari video yang dikirim/di-reply...'
              : '⏳ Memeriksa file audio yang dikirim/di-reply...',
          )
        : sendText(
            waJid,
            isFromVideo
              ? '⏳ Mengekstrak audio dari video yang dikirim/di-reply...'
              : '⏳ Memeriksa file audio yang dikirim/di-reply...',
          ));
      const cleanupWait = async () => {
        if (waitKey) {
          await cleanupUploadIntermediateMessages(waPhone, deleteMessage, [waitKey]);
        }
      };

      let uploadAudioBuf: Buffer;
      try {
        if (isFromVideo && incomingVideoBuf) {
          uploadAudioBuf = await extractMp3FromBuffer(incomingVideoBuf, maxInputMb);
        } else {
          uploadAudioBuf = incomingAudioBuf!;
        }
      } catch (err) {
        await cleanupWait();
        const reason = err instanceof Error ? err.message : 'tidak diketahui';
        await sendText(
          waJid,
          isFromVideo
            ? `Gagal mengekstrak audio dari video (${reason}). Pastikan video memiliki suara/trek audio dan ukuran di bawah ${maxInputMb} MB.`
            : `Gagal membaca file audio (${reason}).`,
        );
        return 'failed';
      }

      let durationSec = 0;
      let probeTmpPath = '';
      try {
        probeTmpPath = await downloadToTempFile({
          buffer: uploadAudioBuf,
          maxSizeMb: maxInputMb,
        });
        const info = await probeAudioFile(probeTmpPath);
        durationSec = Number(info.durationSec || 0);
      } catch (err) {
        await cleanupWait();
        const reason = err instanceof Error ? err.message : 'stream audio tidak valid';
        await sendText(waJid, `File audio tidak valid atau rusak (${reason}).`);
        return 'failed';
      } finally {
        if (probeTmpPath) {
          try {
            if (fs.existsSync(probeTmpPath)) fs.unlinkSync(probeTmpPath);
          } catch {
            // ignore cleanup error
          }
        }
      }

      if (!durationSec || durationSec <= 0) {
        await cleanupWait();
        await sendText(waJid, 'File audio tidak memiliki durasi suara yang valid.');
        return 'failed';
      }

      if (durationSec > maxDurationSec) {
        await cleanupWait();
        const mins = Math.floor(durationSec / 60);
        const secs = Math.round(durationSec % 60);
        const maxMins = Math.floor(maxDurationSec / 60);
        await sendText(
          waJid,
          `Durasi audio terlalu panjang (${mins}:${String(secs).padStart(2, '0')}). Maksimal ${maxMins} menit (${maxDurationSec} detik).`,
        );
        return 'failed';
      }

      await cleanupWait();

      const prevPending = store.getPendingBatch(waPhone);
      if (prevPending) {
        for (const t of prevPending.tracks) deleteLocalUploadAudio(t.sourceUrl);
        store.clearPendingBatch(waPhone);
        await cleanupUploadIntermediateMessages(waPhone, deleteMessage, prevPending.botMessageKeys);
      }

      const localRef = storeLocalUploadAudio(uploadAudioBuf);
      const clockTag = formatWibClockTime().replace(/:/g, '');
      const trackTitle = (
        customTitleArg || (isFromVideo ? `Video Audio ${clockTag}` : `Audio Upload ${clockTag}`)
      ).slice(0, 100);
      const durLabel = `${Math.floor(durationSec / 60)}:${String(Math.round(durationSec % 60)).padStart(2, '0')}`;
      const sizeKb = (uploadAudioBuf.length / 1024).toFixed(uploadAudioBuf.length > 1024 * 1024 ? 0 : 1);
      const sizeLabel =
        uploadAudioBuf.length > 1024 * 1024
          ? `${(uploadAudioBuf.length / (1024 * 1024)).toFixed(2)} MB`
          : `${sizeKb} KB`;

      const draft: PendingBatchSession = {
        batchId: `draft_${crypto.randomUUID().slice(0, 8)}`,
        waPhone,
        waJid,
        ownerId: user.ownerId,
        tracks: [
          {
            index: 1,
            sourceUrl: localRef,
            platform: 'local',
            title: trackTitle,
            speed: settings.defaultSpeed || '1x',
          },
        ],
        mode: 'select_mode',
        currentTrackIdx: 0,
        originMessage: rawMessage,
        botMessageKeys: [],
        createdAt: new Date().toISOString(),
      };

      const notice = isFromVideo
        ? `Sumber: Ekstrak audio dari Video (MP3)\nDurasi: ${durLabel} · Ukuran: ${sizeLabel}`
        : `Sumber: File Audio / Voice Note\nDurasi: ${durLabel} · Ukuran: ${sizeLabel}`;

      const selectorKey = await sendButtons(waJid, buildSpeedMenuOptions(draft, notice));
      if (selectorKey) {
        draft.botMessageKeys = [selectorKey];
        pushUploadMessageKey(waPhone, selectorKey);
      }
      if (rawMessage) {
        activeUploadOriginMessages.set(waPhone, rawMessage);
      }
      store.setPendingBatch(waPhone, draft);
      return 'success';
    }

    const rawUploadArg = customTitleArg || quotedText?.trim() || '';
    if (!rawUploadArg) {
      await sendButtons(waJid, {
        title: 'UPLOAD MUSIK KE ROBLOX',
        body: [
          '┌─❖ CARA UPLOAD MUSIK (LINK, JUDUL & FILE)',
          `│ ▸ .upload <link1> <link2> ... (maks ${maxLinks} lagu · VIP/Owner 100)`,
          '│ ▸ .upload <judul1> | <judul2> | <judul3> (bisa baris baru, "|", ";", ",")',
          '│ ▸ Reply file *Audio / VN / Video* lalu ketik:',
          '│       .upload [judul lagu opsional]',
          '│       _(video otomatis diekstrak menjadi audio MP3)_',
          '│    ↳ Contoh Multi Judul:',
          '│       .upload Alan Walker Faded | Marshmello Alone | Tulus Monokrom',
          '│    ↳ Atau per baris (Enter):',
          '│       .upload',
          '│       Alan Walker Faded',
          '│       DJ Slow Bass',
          '│ ▸ Bisa juga campur link & judul sekaligus dalam 1 perintah.',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.limit', text: 'Cek Kuota' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'success';
    }

    const parsedInputs = parseUploadInputs(rawUploadArg, maxLinks);
    if (parsedInputs.length === 0) {
      await sendText(waJid, 'Masukkan minimal 1 link YouTube/TikTok, judul lagu, atau reply file audio/video.');
      return 'failed';
    }

    if (!quota.unlimited && parsedInputs.length > quota.remaining) {
      await sendButtons(waJid, {
        title: 'KUOTA TIDAK MENCUKUPI',
        body: [
          '┌─❖ KUOTA TIDAK MENCUKUPI',
          `│ Jumlah diminta : ${parsedInputs.length} lagu`,
          `│ Sisa kuota     : ${quota.remaining} lagu (${quota.dailyRemaining} harian${quota.bonusRemaining > 0 ? ` + ${quota.bonusRemaining} bonus` : ''})`,
          '│ Kurangi jumlah lagu/link atau hubungi Owner untuk tambah limit / VIP.',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.limit', text: 'Cek Kuota' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'failed';
    }

    const prevPending = store.getPendingBatch(waPhone);
    if (prevPending) {
      for (const t of prevPending.tracks) deleteLocalUploadAudio(t.sourceUrl);
      store.clearPendingBatch(waPhone);
      await cleanupUploadIntermediateMessages(waPhone, deleteMessage, prevPending.botMessageKeys);
    }

    const validTracks: PendingTrackDraft[] = [];
    const rejected: string[] = [];
    const foundNotes: string[] = [];
    const intermediateKeys: WaMessageKeyLike[] = [];

    const urlEntriesCount = parsedInputs.filter((i) => i.kind === 'url').length;
    const titleEntriesCount = parsedInputs.filter((i) => i.kind === 'title').length;
    const progressLabel =
      urlEntriesCount > 0 && titleEntriesCount > 0
        ? `Mengambil ${urlEntriesCount} link & mencari ${titleEntriesCount} judul lagu di YouTube...`
        : titleEntriesCount > 0
          ? `Mencari ${titleEntriesCount} lagu di YouTube (durasi di bawah 7 menit)...`
          : `Mengambil judul untuk ${urlEntriesCount} link...`;

    const searchLogs: string[] = [
      `[${formatWibClockTime()}] Memulai pencarian ${parsedInputs.length} lagu...`,
    ];
    let searchedCount = 0;
    const searchEditor = createLiveProgressEditor({
      sendInitial: (txt) =>
        sendPlainText ? sendPlainText(waJid, txt) : sendText(waJid, txt),
      editMessage,
      minIntervalMs: 1400,
    });
    await searchEditor.start(
      formatMetadataSearchProgressMessage({
        title: progressLabel,
        completed: 0,
        total: parsedInputs.length,
        logs: searchLogs,
      }),
    );

    const pushSearchLog = (logLine: string) => {
      searchedCount += 1;
      searchLogs.push(`[${formatWibClockTime()}] ${logLine}`);
      if (searchLogs.length > 12) {
        searchLogs.splice(0, searchLogs.length - 12);
      }
      searchEditor.update(
        formatMetadataSearchProgressMessage({
          title: progressLabel,
          completed: searchedCount,
          total: parsedInputs.length,
          logs: searchLogs,
        }),
      );
    };

    const orderedResults: Array<{ draft?: PendingTrackDraft; note?: string; error?: string }> =
      new Array(parsedInputs.length);

    await runWithConcurrency(parsedInputs, 6, async (entry, idx) => {
      if (entry.kind === 'url' && entry.rawUrl) {
        const check = validatePlatformMediaUrl(entry.rawUrl);
        if (!check.valid) {
          orderedResults[idx] = { error: `${entry.rawUrl} (${check.reason})` };
          pushSearchLog(`[GAGAL] #${idx + 1} Link ditolak: ${check.reason}`);
          return;
        }
        const draftTrack: PendingTrackDraft = {
          index: idx + 1,
          sourceUrl: check.url,
          platform: check.platform,
          title: `${check.platform === 'youtube' ? 'YouTube' : 'TikTok'} Track ${idx + 1}`,
          speed: store.getSettings().defaultSpeed,
        };
        try {
          if (check.platform === 'youtube') {
            const meta = await searchYoutubeMetadata(check.url, { fastDirectOnly: true });
            draftTrack.title = meta.title;
            draftTrack.sourceUrl = meta.youtubeUrl;
          } else {
            const info = await resolveTikTokAudio(check.url);
            draftTrack.title = info.title;
            draftTrack.resolvedAudioUrl = info.audioUrl;
          }
          const shortTitle =
            draftTrack.title.length > 34 ? `${draftTrack.title.slice(0, 33)}…` : draftTrack.title;
          pushSearchLog(`[OK] #${idx + 1} ${shortTitle}`);
        } catch (err) {
          draftTrack.metadataError = err instanceof Error ? err.message : 'metadata unavailable';
          pushSearchLog(`[INFO] #${idx + 1} Metadata fallback (${draftTrack.platform})`);
        }
        orderedResults[idx] = { draft: draftTrack };
        return;
      }

      const titleQuery = entry.titleQuery || '';
      try {
        const candidates = await searchYoutubeCandidatesUnderMaxDuration(titleQuery, 420, 5);
        const chosen = candidates[0];
        const fallbackSourceUrls = candidates.slice(1).map((c) => c.youtubeUrl);

        const draftTrack: PendingTrackDraft = {
          index: idx + 1,
          sourceUrl: chosen.youtubeUrl,
          ...(fallbackSourceUrls.length > 0 ? { fallbackSourceUrls } : {}),
          platform: 'youtube',
          title: chosen.title,
          speed: store.getSettings().defaultSpeed,
        };
        orderedResults[idx] = {
          draft: draftTrack,
          note: `• ${chosen.title} (${chosen.durationText})`,
        };
        const shortTitle =
          chosen.title.length > 32 ? `${chosen.title.slice(0, 31)}…` : chosen.title;
        pushSearchLog(`[OK] #${idx + 1} ${shortTitle} (${chosen.durationText})`);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'tidak ditemukan < 7 menit';
        orderedResults[idx] = {
          error: `${titleQuery} (${errMsg})`,
        };
        const shortQuery =
          titleQuery.length > 26 ? `${titleQuery.slice(0, 25)}…` : titleQuery;
        pushSearchLog(`[GAGAL] #${idx + 1} ${shortQuery}: ${errMsg.slice(0, 36)}`);
      }
    });

    for (const res of orderedResults) {
      if (res?.draft) {
        res.draft.index = validTracks.length + 1;
        validTracks.push(res.draft);
        if (res.note) foundNotes.push(res.note);
      } else if (res?.error) {
        rejected.push(res.error);
      }
    }

    // Delete search progress prompt before showing Speed Selector or error
    const searchProgressKey = await searchEditor.stopAndGetKey();
    if (searchProgressKey) intermediateKeys.push(searchProgressKey);
    await cleanupUploadIntermediateMessages(waPhone, deleteMessage, intermediateKeys);

    if (validTracks.length === 0) {
      await sendText(
        waJid,
        `Gagal memproses lagu yang diminta:\n${rejected.join('\n')}`,
      );
      return 'failed';
    }

    const draft: PendingBatchSession = {
      batchId: `draft_${crypto.randomUUID().slice(0, 8)}`,
      waPhone,
      waJid,
      ownerId: user.ownerId,
      tracks: validTracks,
      mode: 'select_mode',
      currentTrackIdx: 0,
      originMessage: rawMessage,
      botMessageKeys: [],
      createdAt: new Date().toISOString(),
    };

    const noticeParts: string[] = [];
    if (foundNotes.length > 0) {
      const shownNotes = foundNotes.slice(0, 15);
      if (foundNotes.length > 15) {
        shownNotes.push(`• ... dan ${foundNotes.length - 15} lagu lainnya`);
      }
      noticeParts.push(`Ditemukan (< 7 menit):\n${shownNotes.join('\n')}`);
    }
    if (rejected.length > 0) {
      noticeParts.push(`Dilewati:\n${rejected.slice(0, 15).join('\n')}`);
    }
    const notice = noticeParts.length > 0 ? noticeParts.join('\n\n') : undefined;
    const selectorKey = await sendButtons(waJid, buildSpeedMenuOptions(draft, notice));
    if (selectorKey) {
      draft.botMessageKeys = [selectorKey];
      pushUploadMessageKey(waPhone, selectorKey);
    }
    if (rawMessage) {
      activeUploadOriginMessages.set(waPhone, rawMessage);
    }
    store.setPendingBatch(waPhone, draft);
    return 'success';
  }

  if (cmd === '.queue') {
    const activeSnapshot = getActiveBatchProgressForUser(waPhone);
    if (activeSnapshot) {
      const queueEditor = createLiveProgressEditor({
        sendInitial: (txt) =>
          sendPlainText ? sendPlainText(waJid, txt) : sendText(waJid, txt),
        editMessage,
        minIntervalMs: 1500,
      });
      if (!activeSnapshot.done) {
        let unsubscribe: () => void = () => {};
        unsubscribe = subscribeBatchProgress(activeSnapshot.batchId, (snap) => {
          if (snap.done) {
            unsubscribe();
            void queueEditor.flushFinal(formatUploadBatchProgressMessage(snap));
            return;
          }
          queueEditor.update(formatUploadBatchProgressMessage(snap));
        });
      }
      await queueEditor.start(formatUploadBatchProgressMessage(activeSnapshot));
      return 'success';
    }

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
    const visibleActive = active.slice(0, 30);
    await sendButtons(waJid, {
      title: `ANTREAN UPLOAD AKTIF (${active.length})`,
      body: [
        `┌─❖ ANTREAN AKTIF (${active.length})`,
        ...visibleActive.map((q, i) => `│ ${i + 1}. ${q.title.slice(0, 50)} (${q.speed}) · ${q.status}`),
        ...(active.length > 30 ? [`│ ... dan ${active.length - 30} lagu lainnya`] : []),
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.cancel', text: 'Batalkan' },
        { id: '.menu', text: 'Menu Utama' },
      ],
    });
    return 'success';
  }

  if (cmd === '.cancel') {
    let clearedDraft = false;
    const pendingDraft = store.getPendingBatch(waPhone);
    if (pendingDraft) {
      for (const t of pendingDraft.tracks) deleteLocalUploadAudio(t.sourceUrl);
      store.clearPendingBatch(waPhone);
      clearedDraft = true;
    }
    activeUploadOriginMessages.delete(waPhone);
    await cleanupUploadIntermediateMessages(waPhone, deleteMessage, pendingDraft?.botMessageKeys);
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

  if (
    cmd === '.s' ||
    cmd === '.sticker' ||
    cmd === '.stiker' ||
    cmd === '.stikerly' ||
    cmd === '.stickerly' ||
    cmd === '.stikerlypick'
  ) {
    if (!sendSticker) {
      await sendText(waJid, 'Pengirim stiker tidak tersedia saat ini.');
      return 'failed';
    }

    const stickerQuery = restParts.join(' ').trim();
    const isStickerlyExplicit =
      cmd === '.stikerly' || cmd === '.stickerly' || cmd === '.stikerlypick';
    const shouldRunStickerly = isStickerlyExplicit || stickerQuery.length > 0;

    if (shouldRunStickerly) {
      const sessionKey = `${waJid}:${waPhone}`;
      const sendPackFromUrl = async (packUrl: string, sendAll: boolean): Promise<'success' | 'failed'> => {
        const waitKey = await sendText(waJid, 'Mengemas stiker pack dari Sticker.ly...').catch(() => null);
        try {
          const pack = await downloadStickerlyPack(packUrl);
          const limit = sendAll ? STICKERLY_MAX_SEND_LIMIT : STICKERLY_DEFAULT_SEND_LIMIT;
          const bundle = await buildStickerlyPackBundle(pack, limit);
          if (!sendStickerPack) {
            throw new Error('Fitur kirim Sticker Pack native tidak tersedia pada sesi ini.');
          }

          await sendStickerPack(waJid, {
            packId: bundle.packId,
            name: bundle.name,
            publisher: bundle.publisher,
            description: bundle.description,
            coverPng: bundle.coverPng,
            stickers: bundle.stickers.map((s) => ({
              data: s.data,
              emojis: s.emojis,
            })),
          });

          const animCount = bundle.stickers.filter((s) => s.isAnimated).length;
          const moreNote =
            bundle.totalInPack > bundle.stickers.length
              ? `│ Catatan : ${bundle.stickers.length} dari ${bundle.totalInPack} stiker (tambah \`all\` untuk hingga ${STICKERLY_MAX_SEND_LIMIT}).`
              : `│ Isi     : Semua *${bundle.stickers.length}* stiker lengkap`;
          await sendButtons(waJid, {
            title: 'STICKER PACK TERKIRIM',
            body: [
              `┌─❖ *${bundle.name}*`,
              `│ Pembuat : @${bundle.authorUsername}`,
              `│ Tipe    : ${animCount > 0 ? `Animasi (${animCount}/${bundle.stickers.length})` : 'Statis'}`,
              moreNote,
              `│ Link    : ${bundle.url}`,
              '└─────────────────────',
            ].join('\n'),
            buttons: [
              { id: '.stikerly', text: 'Cari Pack Lain' },
              { id: '.menu', text: 'Menu Utama' },
            ],
          });
          store.addLog(
            'INFO',
            'STICKERLY',
            `Sent native stickerPack "${bundle.name}" (${bundle.stickers.length} stickers) to +${waPhone}`,
          );
          return 'success';
        } catch (err) {
          await sendText(
            waJid,
            `Gagal mengirim stiker pack Sticker.ly: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
          );
          return 'failed';
        } finally {
          if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
        }
      };

      // Usage guide when .stikerly is sent without query
      if (!stickerQuery) {
        await sendButtons(waJid, {
          title: 'STICKER.LY SEARCH (.stiker)',
          body: [
            '┌─❖ *CARA PAKAI*',
            '│ ▸ `.stiker <nama stiker>` — Cari + foto preview pack',
            '│ ▸ `.stiker <nomor>` — Unduh & kirim sebagai 1 stiker pack',
            '│ ▸ `.stiker <nomor> all` — Masukkan hingga 60 stiker dalam 1 pack',
            '│ ▸ `.stiker https://sticker.ly/s/...` — Download langsung',
            '│',
            '│ Contoh: `.stiker cat memes` atau `.stiker kucing lucu`',
            '│ (Reply foto + `.s` / `.stiker` tetap untuk buat stiker sendiri)',
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.stiker cat memes', text: 'Contoh: Cat' },
            { id: '.stiker anime', text: 'Contoh: Anime' },
            { id: '.stiker lucu', text: 'Contoh: Lucu' },
          ],
        });
        return 'success';
      }

      // Direct Sticker.ly pack URL download
      const urlMatch = stickerQuery.match(/https?:\/\/(?:www\.)?sticker\.ly\/s\/[A-Za-z0-9_-]+/i);
      if (urlMatch && isStickerlyUrl(urlMatch[0])) {
        const sendAll = /\ball\b/i.test(stickerQuery);
        return sendPackFromUrl(urlMatch[0], sendAll);
      }

      // Numeric selection from last search preview (e.g. ".stiker 2" or ".stiker 2 all" or ".stikerlypick 2")
      const pickMatch = stickerQuery.match(/^(\d{1,2})(?:\s+(all|semua))?$/i);
      if (pickMatch) {
        const idx = Number(pickMatch[1]) - 1;
        const sendAll = Boolean(pickMatch[2]);
        const session = getStickerlySession(sessionKey);
        if (!session || session.packs.length === 0) {
          await sendText(
            waJid,
            'Belum ada hasil pencarian Sticker.ly aktif. Ketik `.stiker <nama stiker>` dulu (contoh: `.stiker cat memes`).',
          );
          return 'failed';
        }
        const chosen = session.packs[idx];
        if (!chosen) {
          await sendText(waJid, `Nomor pack tidak valid. Pilih antara 1 sampai ${session.packs.length}.`);
          return 'failed';
        }
        return sendPackFromUrl(chosen.url, sendAll);
      }

      // Search Sticker.ly + render visual contact-sheet preview image
      const waitKey = await sendText(waJid, `Mencari stiker *${stickerQuery}* di Sticker.ly...`).catch(() => null);
      try {
        const { packs, total } = await searchStickerlyPacks(stickerQuery, 6);
        if (packs.length === 0) {
          await sendText(waJid, `Pack stiker *${stickerQuery}* tidak ditemukan. Coba kata kunci lain.`);
          return 'failed';
        }
        rememberStickerlySession(sessionKey, stickerQuery, packs);
        const caption = formatStickerlyPreviewCaption(stickerQuery, packs, total);

        if (sendImage) {
          try {
            const previewPng = await renderStickerlyPreviewGrid(stickerQuery, packs);
            await sendImage(waJid, previewPng, caption);
          } catch {
            await sendText(waJid, caption);
          }
        } else {
          await sendText(waJid, caption);
        }

        // Send interactive picker list so user can tap directly without typing
        await sendButtons(waJid, {
          title: 'PILIH STIKER PACK',
          body: `Bebas pilih 1–${packs.length} untuk langsung dikirim sebagai stiker pack:`,
          listButton: {
            title: 'Pilih Pack Sticker.ly',
            sections: [
              {
                title: `HASIL: ${stickerQuery.toUpperCase().slice(0, 24)}`,
                rows: packs.map((p, i) => ({
                  id: `.stikerlypick ${i + 1}`,
                  title: `${i + 1}. ${p.name}`.slice(0, 24),
                  description: `${p.isAnimated ? '[ANIM] ' : ''}@${p.author} · ${p.stickerCount} stiker`.slice(0, 60),
                })),
              },
            ],
          },
          buttons: packs.slice(0, 3).map((p, i) => ({
            id: `.stikerlypick ${i + 1}`,
            text: `Pack ${i + 1}${p.isAnimated ? ' ✨' : ''}`,
          })),
        });
        return 'success';
      } catch (err) {
        await sendText(
          waJid,
          `Gagal mencari Sticker.ly: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
        );
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
    }

    // Default photo-to-sticker behavior when replying/attaching an image without text query
    try {
      const imageBuffer = getImageBuffer ? await getImageBuffer() : null;
      if (!imageBuffer || imageBuffer.length === 0) {
        await sendButtons(waJid, {
          title: 'STIKER & STICKER.LY (.stiker)',
          body: [
            '┌─❖ *BUAT STIKER FOTO*',
            '│ ▸ Kirim / reply foto dengan `.s` atau `.stiker`',
            '├─────────────────────',
            '│ *CARI PACK STICKER.LY*',
            '│ ▸ `.stiker <nama stiker>` — Muncul foto preview & pilih pack',
            '│ ▸ `.stiker <nomor>` — Download & kirim stiker pack',
            '│ ▸ `.stiker https://sticker.ly/s/...` — Download dari link',
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.stiker cat memes', text: 'Cari Cat' },
            { id: '.stiker anime', text: 'Cari Anime' },
            { id: '.menu', text: 'Menu Utama' },
          ],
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

  if (
    cmd === '.rvo' ||
    cmd === '.rvo2' ||
    cmd === '.vv' ||
    cmd === '.vo' ||
    cmd === '.readviewonce'
  ) {
    try {
      const vo = getViewOnceMedia ? await getViewOnceMedia() : null;
      if (!vo || !vo.buffer || vo.buffer.length === 0) {
        await sendButtons(waJid, {
          title: 'BUKA MEDIA VIEW ONCE (.rvo / .vv)',
          body: [
            '┌─❖ READ VIEW ONCE (ANDROID LISTENER)',
            '│ ▸ Balas (reply) pesan View Once (foto, video, stiker, atau VN 1x lihat)',
            '│   lalu ketik *.rvo*, *.rvo2*, *.vv*, atau *.vo*',
            '│ ▸ Bot menggunakan snapshot Android RVO + fallback stream dekripsi.',
            isOwner ? '│ ▸ Owner: ketik *.rvopair <nomor>* untuk pair listener Android khusus.' : '',
            '└─────────────────────',
          ]
            .filter(Boolean)
            .join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'failed';
      }

      const tagLabel = vo.isViewOnce ? 'VIEW ONCE DIBUKA' : 'MEDIA DARI BALASAN';
      const formattedCaption = vo.caption ? `[${tagLabel}]\n${vo.caption}` : `[${tagLabel}]`;

      if (vo.kind === 'text') {
        await sendText(waJid, `[${tagLabel}]\n\n${vo.textContent || vo.buffer.toString('utf8')}`);
      } else if (vo.kind === 'sticker') {
        if (sendSticker) {
          await sendSticker(waJid, vo.buffer, false);
        } else if (sendImage) {
          await sendImage(waJid, vo.buffer, formattedCaption);
        } else {
          await sendDocument(waJid, vo.buffer, 'viewonce.webp', vo.mimetype || 'image/webp', formattedCaption);
        }
      } else if (vo.kind === 'image') {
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
    const tgSession = store.getTelegramSessionInfo();
    const activeNextReconnect = platform === 'telegram' ? tgSession.nextReconnectAt : session.nextReconnectAt;
    const procMs = Math.max(1, Date.now() - started);

    await sendButtons(waJid, {
      title: 'PONG! · BAXDEV BOT 24/7',
      body: [
        '┌─❖ STATUS LATENSI BOT',
        `│ Speed          : ${procMs} ms (server) · ${msgLagMs} ms (pesan)`,
        `│ WhatsApp       : ${session.status}`,
        `│ Telegram       : ${tgSession.status}${tgSession.botUsername ? ` (@${tgSession.botUsername})` : ''}`,
        `│ Auto-Reconnect : Tiap 30m (${formatReconnectEta(activeNextReconnect)} · Uptime terjaga)`,
        `│ Memori         : ${memMb} MB RSS`,
        `│ Uptime         : ${formatDurationLong(process.uptime())}`,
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
    const tgSession = store.getTelegramSessionInfo();
    const serverUptime = formatDurationLong(process.uptime());
    const botSessionUptime = session.uptimeStartedAt
      ? formatDurationLong((Date.now() - new Date(session.uptimeStartedAt).getTime()) / 1000)
      : 'Belum terhubung';
    const tgSessionUptime = tgSession.uptimeStartedAt
      ? formatDurationLong((Date.now() - new Date(tgSession.uptimeStartedAt).getTime()) / 1000)
      : 'Belum terhubung';
    const mem = process.memoryUsage();
    const rssMb = (mem.rss / (1024 * 1024)).toFixed(1);
    const heapMb = (mem.heapUsed / (1024 * 1024)).toFixed(1);
    const totalRamGb = (os.totalmem() / (1024 * 1024 * 1024)).toFixed(2);
    const freeRamGb = (os.freemem() / (1024 * 1024 * 1024)).toFixed(2);
    const snap = store.getDashboardSnapshot();
    const activeNextReconnect = platform === 'telegram' ? tgSession.nextReconnectAt : session.nextReconnectAt;

    await sendButtons(waJid, {
      title: 'STATUS SERVER & BOT 24/7',
      body: [
        '┌─❖ INFORMASI SERVER BAXDEV',
        `│ Server Aktif   : ${serverUptime}`,
        `│ Bot WA Aktif   : ${botSessionUptime} (${session.status})`,
        `│ Bot TG Aktif   : ${tgSessionUptime} (${tgSession.status}${tgSession.botUsername ? ` · @${tgSession.botUsername}` : ''})`,
        `│ Mode 24/7      : Aktif (Tanpa perlu buka web)`,
        `│ Auto-Reconnect : Tiap 30m (${formatReconnectEta(activeNextReconnect)} · Tanpa reset uptime)`,
        `│ Mode Bot       : ${(snap.settings.botMode || 'public').toUpperCase()}`,
        `│ Node.js        : ${process.version} (${os.platform()}/${os.arch()})`,
        `│ Memori App     : ${rssMb} MB RSS · ${heapMb} MB Heap`,
        `│ RAM Sistem     : ${freeRamGb} GB bebas / ${totalRamGb} GB`,
        `│ Total User     : ${snap.stats.totalUsers} user · ${snap.vipUsers.length} VIP`,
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
      if (isGroup && deleteMessage) {
        void deleteMessage().catch(() => {});
      }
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
          undefined,
          isGroup ? { skipQuote: true } : undefined,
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

  if (cmd === '.meshobj' || cmd === '.meshtexture' || cmd === '.meshrbx') {
    const cached = pendingMeshCache.get(waPhone);
    if (!cached || Date.now() - cached.createdAt > 15 * 60_000) {
      pendingMeshCache.delete(waPhone);
      await sendButtons(waJid, {
        title: 'BELUM ADA MESH TERSEDIA',
        body: [
          '┌─❖ DOWNLOAD MESH / TEXTURE',
          '│ Sesi preview tidak ditemukan atau sudah kedaluwarsa (15 menit).',
          '│ ▸ Kirim / reply foto dengan .mesh atau .img3d [prompt]',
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
        `Mesh 3D (.OBJ) · ${cached.vertexCount} vertices · ${cached.triangleCount} triangles · ${cached.modeLabel}`,
      );
      store.addLog('INFO', 'WA_MESH_DL', `Sent ${cached.safeFileBase}.obj to +${waPhone}`);
      return 'success';
    }

    if (cmd === '.meshrbx') {
      await sendDocument(
        waJid,
        cached.robloxMeshBuffer,
        `${cached.safeFileBase}.mesh`,
        'application/octet-stream',
        `Roblox FileMesh v2 (.mesh) · ${cached.vertexCount} vertices · ${cached.triangleCount} triangles`,
      );
      store.addLog('INFO', 'WA_MESH_RBX', `Sent ${cached.safeFileBase}.mesh to +${waPhone}`);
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
    if (hasInlineCreds && isGroup && deleteMessage) {
      void deleteMessage().catch(() => {});
    }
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
      sendText: (j, t, img) => sendText(j, t, img, hasInlineCreds && isGroup ? { skipQuote: true } : undefined),
      sendButtons: (j, o) => sendButtons(j, o, hasInlineCreds && isGroup ? { skipQuote: true } : undefined),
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

    if (inlineApiKey && isGroup && deleteMessage) {
      void deleteMessage().catch(() => {});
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
          sendText: (j, t, img) =>
            sendText(j, t, img, inlineApiKey && isGroup ? { skipQuote: true } : undefined),
          sendButtons: (j, o) =>
            sendButtons(j, o, inlineApiKey && isGroup ? { skipQuote: true } : undefined),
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

  if (cmd === '.img3d' || cmd === '.mesh3d' || cmd === '.ai3d') {
    const imageBuffer = getImageBuffer ? await getImageBuffer() : null;
    const rawArgs = rawText.replace(/^\.(img3d|mesh3d|ai3d)\b/i, '').trim();
    const argTokens = rawArgs ? rawArgs.split(/\s+/).filter(Boolean) : [];
    const wantsUpload = argTokens.some((t) => /^(upload|rbx)$/i.test(t));
    const wantsTipis = argTokens.some((t) => /^tipis$/i.test(t));
    const wantsTebal = argTokens.some((t) => /^tebal$/i.test(t));
    const cleanedTokens = argTokens.filter((t) => !/^(upload|rbx|tipis|tebal)$/i.test(t));
    const textInput = cleanedTokens.join(' ').trim() || (quotedText || '').trim();

    if ((!imageBuffer || imageBuffer.length === 0) && !textInput) {
      await sendButtons(waJid, {
        title: 'AI 3D MESH CREATOR (.img3d)',
        body: [
          '┌─❖ CREATE MESH 3D AI (FOTO / PROMPT)',
          '│ ▸ Mode Foto   : Kirim atau reply foto dengan caption .img3d [nama]',
          '│ ▸ Mode Prompt : .img3d <deskripsi objek 3D>',
          '│    ↳ Contoh: .img3d pedang kristal biru futuristik',
          '│    ↳ Contoh: .img3d helm ksatria emas cyberpunk',
          '│ ▸ Opsi tambahan:',
          '│    ↳ tebal / tipis : atur ketebalan volume 3D',
          '│    ↳ upload        : langsung upload Mesh & Texture ke Roblox',
          '│ ▸ Output: Preview 3D PNG + .OBJ + .MESH (Roblox v2) + Texture PNG',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.mesh', text: 'Cutout .mesh' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'success';
    }

    const mode: 'photo' | 'prompt' = imageBuffer && imageBuffer.length > 0 ? 'photo' : 'prompt';
    const progressMsgKey = await sendText(
      waJid,
      mode === 'prompt'
        ? `[AI 3D] Membuat konsep gambar & sculpting mesh 3D untuk "${textInput.slice(0, 60)}"...`
        : '[AI 3D] Menganalisis foto & membentuk volume mesh 3D...',
    ).catch(() => null);

    try {
      const depthVal = wantsTipis ? 1.05 : wantsTebal ? 2.25 : 1.65;
      const aiResult = await generateAiMesh3d({
        mode,
        prompt: textInput || undefined,
        imageBuffer: imageBuffer || undefined,
        depth: depthVal,
        removeBg: true,
        tolerance: 32,
        size: 10,
      });

      const finalTitle =
        (mode === 'photo' && cleanedTokens.length > 0
          ? cleanedTokens.join(' ')
          : aiResult.detectedName || textInput || `ai3d_${Date.now().toString().slice(-4)}`
        ).slice(0, 50);
      const safeFileBase =
        finalTitle.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 32) || 'baxdev_ai3d';

      const cachedMesh: CachedGeneratedMesh = {
        robloxMeshBuffer: aiResult.robloxMeshBuffer,
        objBuffer: aiResult.objBuffer,
        mtlBuffer: aiResult.mtlBuffer,
        texturePngBuffer: aiResult.texturePngBuffer,
        meshName: finalTitle,
        safeFileBase,
        vertexCount: aiResult.vertexCount,
        triangleCount: aiResult.triangleCount,
        gridCols: aiResult.gridCols,
        gridRows: aiResult.gridRows,
        modeLabel: aiResult.modeLabel,
        createdAt: Date.now(),
      };
      pendingMeshCache.set(waPhone, cachedMesh);

      if (progressMsgKey?.id) {
        void deleteMessage?.(progressMsgKey).catch(() => false);
      }

      store.addLog(
        'INFO',
        'AI_MESH_3D',
        `Generated AI 3D mesh (${mode}, ${aiResult.profileUsed}, ${aiResult.triangleCount} tris) for ${formatUserId(waPhone)}`,
      );

      await sendButtons(waJid, {
        title: 'AI 3D MESH SIAP (.img3d)',
        subtitle: `${finalTitle} · ${aiResult.profileUsed}`,
        imageBuffer: aiResult.previewBuffer,
        body: [
          '┌─❖ HASIL CREATE MESH 3D AI',
          `│ Sumber    : ${mode === 'prompt' ? 'Text Prompt AI' : 'Foto + Sculpt 3D'}`,
          `│ Objek     : ${finalTitle}`,
          `│ Profil 3D : ${aiResult.aiSummary}`,
          `│ Resolusi  : ${aiResult.gridCols}x${aiResult.gridRows}`,
          `│ Geometri  : ${aiResult.vertexCount} vertices · ${aiResult.triangleCount} triangles`,
          '│ ▸ File siap unduh / upload:',
          '│   • .meshobj (Wavefront .OBJ)',
          '│   • .meshrbx (Roblox FileMesh v2 .mesh)',
          '│   • .meshtexture (UV Texture PNG)',
          '│   • .meshupload (Upload langsung ke Roblox)',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.meshobj', text: 'Download OBJ' },
          { id: '.meshtexture', text: 'Download Texture' },
          { id: '.meshupload', text: 'Upload Roblox' },
        ],
      });

      if (wantsUpload) {
        const uploaded = await uploadGeneratedMeshToRoblox({
          waJid,
          waPhone,
          mesh: cachedMesh,
          sendText: (j, t, img) => sendText(j, t, img),
          sendButtons: (j, o) => sendButtons(j, o),
        });
        return uploaded ? 'success' : 'failed';
      }
      return 'success';
    } catch (err) {
      if (progressMsgKey?.id) {
        void deleteMessage?.(progressMsgKey).catch(() => false);
      }
      await sendText(
        waJid,
        `Gagal membuat mesh 3D AI: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.kick') {
    if (!isGroup || !getGroupMetadata || !kickGroupParticipants) {
      await sendText(waJid, `Perintah .kick hanya dapat digunakan di dalam grup ${platformLabel}.`);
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
      if (part.startsWith('@')) {
        const matched = meta.participants.find((p) => isParticipantMatch(p, part));
        if (matched) targetJids.add(matched.id);
      }
      const cleanNum = normalizeWaPhone(part);
      if (cleanNum.length >= 5) {
        const matched = meta.participants.find(
          (p) => isParticipantMatch(p, cleanNum) || isParticipantMatch(p, `${cleanNum}@s.whatsapp.net`),
        );
        if (matched) targetJids.add(matched.id);
      }
    }

    if (targetJids.size === 0) {
      await sendText(waJid, 'Tag (@user), balas pesan target, atau ketik nomor/ID target.\nContoh: .kick @member');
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
      store.addLog('WARN', `${platform === 'telegram' ? 'TG' : 'WA'}_GROUP_KICK`, `Kicked ${removable.length} participant(s) in ${meta.subject} by ${formatUserId(waPhone)}`);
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
      await sendText(waJid, `Perintah .hidetag hanya dapat digunakan di dalam grup ${platformLabel}.`);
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

  if (
    cmd === '.song' ||
    cmd === '.songmotion' ||
    cmd === '.lyricsmotion' ||
    cmd === '.lirikmotion'
  ) {
    let bodyAfterSong = rawText.replace(/^\.(song|songmotion|lyricsmotion|lirikmotion)\b/i, '').trim();

    const parseSongClock = (tok: string): number | null => {
      const clean = tok.trim().replace(/^[[(]+|[\]),;]+$/g, '');
      if (!clean) return null;
      const secOnly = clean.match(/^(\d{1,4})s$/i);
      if (secOnly) return Math.max(0, Number.parseInt(secOnly[1], 10));
      const parts = clean.split(/[:.]/);
      if (parts.length === 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
        const m = Number.parseInt(parts[0], 10);
        const s = Number.parseInt(parts[1], 10);
        if (s >= 60) return null;
        return m * 60 + s;
      }
      if (
        parts.length === 3 &&
        /^\d+$/.test(parts[0]) &&
        /^\d+$/.test(parts[1]) &&
        /^\d+$/.test(parts[2])
      ) {
        const h = Number.parseInt(parts[0], 10);
        const m = Number.parseInt(parts[1], 10);
        const s = Number.parseInt(parts[2], 10);
        if (m >= 60 || s >= 60) return null;
        return h * 3600 + m * 60 + s;
      }
      return null;
    };

    const formatSongClock = (sec: number): string => {
      const total = Math.max(0, Math.round(sec));
      const h = Math.floor(total / 3600);
      const m = Math.floor((total % 3600) / 60);
      const s = total % 60;
      if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
      return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    };

    let ratio: SongMotionRatio = '16:9';
    let fps = 30;
    let startSec: number | undefined;
    let endSec: number | undefined;

    // Extract CLI-style flags: --start, --end, --ratio, --fps
    bodyAfterSong = bodyAfterSong.replace(/--start(?:=|\s+)(\S+)/gi, (_m, val: string) => {
      const parsed = parseSongClock(val);
      if (parsed !== null) startSec = parsed;
      return ' ';
    });
    bodyAfterSong = bodyAfterSong.replace(/--end(?:=|\s+)(\S+)/gi, (_m, val: string) => {
      const parsed = parseSongClock(val);
      if (parsed !== null) endSec = parsed;
      return ' ';
    });
    bodyAfterSong = bodyAfterSong.replace(/--ratio(?:=|\s+)(16:9|9:16|16x9|9x16|portrait|landscape)/gi, (_m, val: string) => {
      const norm = val.toLowerCase();
      ratio = norm === '9:16' || norm === '9x16' || norm === 'portrait' ? '9:16' : '16:9';
      return ' ';
    });
    bodyAfterSong = bodyAfterSong.replace(/--fps(?:=|\s+)(\d{1,2})/gi, (_m, val: string) => {
      const parsed = Number.parseInt(val, 10);
      if (Number.isFinite(parsed)) fps = Math.max(15, Math.min(60, parsed));
      return ' ';
    });

    // Extract trailing shorthand tokens: 9:16 / 16:9 / portrait / landscape / 30fps / 00:48-01:18 / 00:48 01:18
    const tokens = bodyAfterSong.trim().split(/\s+/).filter(Boolean);
    const trailingTimes: number[] = [];
    for (let pass = 0; pass < 4 && tokens.length > 0; pass += 1) {
      const last = tokens[tokens.length - 1];
      const lower = last.toLowerCase();
      if (lower === '9:16' || lower === '9x16' || lower === 'portrait' || lower === 'vertikal') {
        ratio = '9:16';
        tokens.pop();
        continue;
      }
      if (lower === '16:9' || lower === '16x9' || lower === 'landscape') {
        ratio = '16:9';
        tokens.pop();
        continue;
      }
      const fpsShort = lower.match(/^(\d{2})fps$/);
      if (fpsShort) {
        fps = Math.max(15, Math.min(60, Number.parseInt(fpsShort[1], 10) || 30));
        tokens.pop();
        continue;
      }
      const rangeMatch = last.match(/^([0-9:.s]+)[-–—]([0-9:.s]+)$/i);
      if (rangeMatch && startSec === undefined && endSec === undefined) {
        const a = parseSongClock(rangeMatch[1]);
        const b = parseSongClock(rangeMatch[2]);
        if (a !== null && b !== null) {
          startSec = a;
          endSec = b;
          tokens.pop();
          continue;
        }
      }
      const ts = parseSongClock(last);
      if (ts !== null && trailingTimes.length < 2 && tokens.length > 1) {
        trailingTimes.unshift(ts);
        tokens.pop();
        continue;
      }
      break;
    }

    if (trailingTimes.length === 2 && startSec === undefined && endSec === undefined) {
      startSec = trailingTimes[0];
      endSec = trailingTimes[1];
    } else if (trailingTimes.length === 1 && startSec === undefined) {
      startSec = trailingTimes[0];
      if (endSec === undefined) endSec = trailingTimes[0] + SONG_DEFAULT_CLIP_SEC;
    }

    const queryText = tokens.join(' ').trim();
    if (!queryText) {
      await sendButtons(waJid, {
        title: 'LYRICS MOTION (.song)',
        body: [
          'Buat video lirik bergaya *Apple Music* lengkap dengan cover art resmi, blur vignette, dan *word-synced lyrics* (BetterLyrics / YTM / Unison / LRCLIB)!',
          '',
          '📌 *Cara Pakai:*',
          '• *.song <judul lagu>*',
          '• *.song <judul lagu> 00:48 01:18*',
          '• *.song <judul lagu> 00:48-01:18 9:16*',
          '• *.song <link youtube> --start 00:40 --end 01:15 --ratio 9:16*',
          '',
          `⏱️ Default durasi: *${SONG_DEFAULT_CLIP_SEC}s* (maks *${SONG_MAX_DURATION_SEC}s / 3 menit*).`,
          '📐 Rasio: *16:9* (`1024×576`, default) atau *9:16* (`1080×1920`).',
        ].join('\n'),
        buttons: [
          { id: '.song Lloyd You feat Lil Wayne 00:00 00:35', text: 'Contoh 16:9' },
          { id: '.song Lloyd You feat Lil Wayne 00:48 01:18 9:16', text: 'Contoh 9:16' },
        ],
      });
      return 'failed';
    }

    const waitKey = await sendText(
      waJid,
      `🎵 Memulai *lyrics-motion* untuk *${queryText}* (${ratio}, ${fps}fps)...`,
    );
    let lastStatusSentAt = 0;
    const startedAt = Date.now();
    try {
      const res = await renderSongLyricsMotion({
        query: queryText,
        startSec,
        endSec,
        ratio,
        fps,
        onProgress: async (status) => {
          const now = Date.now();
          if (waitKey?.id && editMessage && now - lastStatusSentAt >= 3000) {
            lastStatusSentAt = now;
            await editMessage(waitKey, `🎵 *LYRICS MOTION (${ratio})*\n⏳ ${status}`).catch(() => false);
          }
        },
      });

      const syncLabel = res.hasWordTiming ? 'Word-synced' : 'Line-synced (sweep per kata)';
      const rangeText = `${formatSongClock(res.startSec)} – ${formatSongClock(res.endSec)}${res.wasClampedToEnd ? ' _(batas akhir lagu)_' : ''}`;
      const caption = [
        '🎵 *LYRICS MOTION -> MP4*',
        `🎶 Lagu     : *${res.title}*`,
        `👤 Artis    : ${res.artist}`,
        `⏱️ Rentang  : ${rangeText} (${Math.round(res.durationSec)}s)`,
        `📐 Format   : ${res.ratio} (${res.width}×${res.height} · ${res.fps}fps)`,
        `📝 Lirik    : ${res.lyricsSource} · ${syncLabel} (${res.lineCount} baris)`,
        `⚡ Proses   : ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
      ].join('\n');

      if (sendVideo) {
        await sendVideo(waJid, res.buffer, caption);
      } else {
        await sendText(waJid, caption);
      }
      store.addLog(
        'INFO',
        'BOT_SONG',
        `[${platformLabel}] Rendered .song "${res.artist} - ${res.title}" (${res.ratio}, ${Math.round(res.durationSec)}s, ${res.lyricsSource}/${res.hasWordTiming ? 'word' : 'line'}) for +${waPhone}`,
      );
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `❌ Gagal membuat video *.song*: ${err instanceof Error ? err.message : 'kesalahan render'}`,
      );
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.vidlirik' || cmd === '.lyricvid' || cmd === '.codelirik') {
    const bodyAfterCmd = rawText.replace(/^\.(vidlirik|lyricvid|codelirik)\b/i, '').trim();
    const pipeIdx = bodyAfterCmd.indexOf('|');
    const headPart = (pipeIdx >= 0 ? bodyAfterCmd.slice(0, pipeIdx) : bodyAfterCmd).trim();
    const pipeLyricsPart = pipeIdx >= 0 ? bodyAfterCmd.slice(pipeIdx + 1).trim() : '';

    // Flexible timestamp parser: supports 03.00, 03:00, 1:02:03, 1.02.03, 90s, 1m30s, 2m
    const parseFlexTimestamp = (tok: string): number | null => {
      const t = tok.trim().replace(/^[[(]+|[\]),;]+$/g, '');
      if (!t) return null;
      const secMatch = t.match(/^(\d{1,4})s$/i);
      if (secMatch) {
        const n = Number(secMatch[1]);
        return Number.isFinite(n) && n >= 0 ? n : null;
      }
      const minSecMatch = t.match(/^(\d{1,2})m(?:(\d{1,2})s?)?$/i);
      if (minSecMatch) {
        const mins = Number(minSecMatch[1]);
        const secs = minSecMatch[2] ? Number(minSecMatch[2]) : 0;
        if (!Number.isFinite(mins) || !Number.isFinite(secs) || secs >= 60) return null;
        return mins * 60 + secs;
      }
      if (/^\d{1,2}[:.]\d{2}(?:[:.]\d{2})?$/.test(t)) {
        const nums = t.split(/[:.]/).map((p) => Number(p));
        if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
        if (nums.length === 2) {
          if (nums[1] >= 60) return null;
          return nums[0] * 60 + nums[1];
        }
        if (nums.length === 3) {
          if (nums[1] >= 60 || nums[2] >= 60) return null;
          return nums[0] * 3600 + nums[1] * 60 + nums[2];
        }
      }
      return null;
    };

    const formatClock = (sec: number): string => {
      const s = Math.max(0, Math.round(sec));
      return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    };

    const headUrls = extractUrls(headPart);
    const quotedUrls = extractUrls(quotedText || '');
    const targetUrl = headUrls[0] || (!headPart ? quotedUrls[0] : '') || '';

    // Extract optional start/end timestamps or range (e.g. "negoro angin 03.00 04.30", "03:00-04:30", "03:00 sd 04:30")
    let startSec: number | undefined;
    let endSec: number | undefined;
    let requestedDurationSec: number | undefined;

    // Strip URL from token scanning so numbers inside URLs aren't treated as timestamps
    const textForParsing = (headPart.includes('\n') ? headPart.split('\n')[0] : headPart)
      .replace(targetUrl, ' ')
      .trim();
    const tokens = textForParsing.split(/\s+/).filter(Boolean);
    const isRangeSeparator = (tok: string): boolean =>
      /^(-|–|—|sd|s\/d|sampai|to|ke)$/i.test(tok.trim());

    // 1. Check trailing inline range token like "03.00-04.30" or "03:00–04:30"
    if (tokens.length >= 1) {
      const last = tokens[tokens.length - 1].replace(/^[[(]+|[\]),;]+$/g, '');
      const rangeParts = last.split(/[-–—]/);
      if (rangeParts.length === 2) {
        const a = parseFlexTimestamp(rangeParts[0]);
        const b = parseFlexTimestamp(rangeParts[1]);
        if (a !== null && b !== null) {
          startSec = a;
          endSec = b;
          tokens.pop();
        }
      }
    }

    // 2. Check trailing three tokens with separator like "01:00 - 02:30" or "01.00 sd 02.30"
    if (startSec === undefined && endSec === undefined && tokens.length >= 3) {
      const tEnd = parseFlexTimestamp(tokens[tokens.length - 1]);
      const sep = tokens[tokens.length - 2];
      const tStart = parseFlexTimestamp(tokens[tokens.length - 3]);
      if (tStart !== null && tEnd !== null && isRangeSeparator(sep)) {
        startSec = tStart;
        endSec = tEnd;
        tokens.pop();
        tokens.pop();
        tokens.pop();
      }
    }

    // 3. Check trailing two timestamp tokens like "03.00 04.30" or "01:10 02:40"
    if (startSec === undefined && endSec === undefined && tokens.length >= 2) {
      const tEnd = parseFlexTimestamp(tokens[tokens.length - 1]);
      const tStart = parseFlexTimestamp(tokens[tokens.length - 2]);
      if (tStart !== null && tEnd !== null) {
        startSec = tStart;
        endSec = tEnd;
        tokens.pop();
        tokens.pop();
      }
    }

    // 4. Check single leading or trailing duration token like "90s" or "2m"
    if (startSec === undefined && endSec === undefined && tokens.length >= 1) {
      const leadRaw = tokens[0].replace(/^[[(]+|[\]),;]+$/g, '');
      const trailRaw = tokens[tokens.length - 1].replace(/^[[(]+|[\]),;]+$/g, '');
      const parseDurationTok = (raw: string): number | null => {
        if (/^(\d{1,3})s$/i.test(raw) || /^(\d{1,2})m(?:(\d{1,2})s?)?$/i.test(raw)) {
          return parseFlexTimestamp(raw);
        }
        return null;
      };
      const leadDur = parseDurationTok(leadRaw);
      const trailDur = parseDurationTok(trailRaw);
      if (leadDur !== null && (targetUrl || tokens.length >= 2)) {
        requestedDurationSec = Math.max(6, Math.min(VIDLIRIK_MAX_DURATION_SEC, leadDur));
        tokens.shift();
      } else if (trailDur !== null && (targetUrl || tokens.length >= 2)) {
        requestedDurationSec = Math.max(6, Math.min(VIDLIRIK_MAX_DURATION_SEC, trailDur));
        tokens.pop();
      }
    }

    const searchQuery = targetUrl ? '' : tokens.join(' ').trim();
    const maxMinutesLabel = Math.round(VIDLIRIK_MAX_DURATION_SEC / 60);

    if (!targetUrl && !searchQuery) {
      await sendButtons(waJid, {
        title: 'VIDEO LIRIK MOTION GRAFIK (.vidlirik)',
        body: [
          '┌─❖ *BAXDEV VIDLIRIK · ANTIGRAVITY IDE*',
          '│ Ubah lagu YouTube menjadi video',
          '│ *MP4 9:16* motion grafik IDE 3D!',
          '│ *(30fps · kamera smooth)*',
          '│ Audio & lirik sama dengan *.song* (BetterLyrics / YTM / Unison / LRCLIB).',
          '│',
          '│ 📌 *Cara Pakai:*',
          `│ ▸ *.vidlirik negoro angin 01.00 02.30*`,
          `│   ↳ Cari judul + potong menit mulai & akhir (maks ${maxMinutesLabel} menit)`,
          '│ ▸ *.vidlirik negoro angin 01:10-02:40*',
          '│   ↳ Format `01.00`, `01:00`, `-`, `–`, atau `sd`',
          '│ ▸ *.vidlirik <link youtube> [00.10 01.40]*',
          '│   ↳ Hanya mendukung judul lagu / link YouTube',
          '│ ▸ *... | baris 1 / baris 2 / baris 3*',
          '│   ↳ Lirik manual (atau reply teks lirik)',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    if (startSec !== undefined && endSec !== undefined) {
      if (endSec <= startSec + 1) {
        await sendText(
          waJid,
          `Rentang waktu tidak valid (${formatClock(startSec)} – ${formatClock(endSec)}). Waktu akhir harus lebih besar dari waktu mulai.`,
        );
        return 'failed';
      }
      if (endSec - startSec > VIDLIRIK_MAX_DURATION_SEC) {
        await sendText(
          waJid,
          `Durasi maksimal video lirik adalah *${maxMinutesLabel} menit (${VIDLIRIK_MAX_DURATION_SEC} detik)*. Rentang Anda ${Math.round(endSec - startSec)} detik.`,
        );
        return 'failed';
      }
    }

    // Parse optional manual lyrics (after "|", multi-line body, or quoted text)
    let manualLyrics: string[] | undefined;
    let rawLyricsCandidate = pipeLyricsPart;
    if (!rawLyricsCandidate && headPart.includes('\n')) {
      const restLines = headPart.split(/\r?\n/).slice(1).join('\n').trim();
      if (restLines.length > 0) rawLyricsCandidate = restLines;
    }
    if (!rawLyricsCandidate && (headUrls[0] || searchQuery) && quotedText && quotedUrls.length === 0) {
      rawLyricsCandidate = quotedText.trim();
    }
    if (rawLyricsCandidate) {
      const splitLines = rawLyricsCandidate
        .split(/\r?\n|\s*\/\s*/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !/^https?:\/\//i.test(l));
      if (splitLines.length > 0) {
        manualLyrics = splitLines;
      }
    }

    const waitRange =
      startSec !== undefined && endSec !== undefined
        ? ` (${formatClock(startSec)}–${formatClock(endSec)})`
        : '';
    const startedAtMs = Date.now();
    let currentPercent = 5;
    let currentStage = targetUrl
      ? 'Menyiapkan link & mengambil metadata...'
      : `Mencari lagu "${searchQuery}" di YouTube...`;
    let displayTargetTitle = (searchQuery || targetUrl || 'Audio').slice(0, 48);
    const liveLogs: string[] = [`[${formatWibClockTime()}] Memulai proses .vidlirik...`];

    const buildVidLirikLiveText = (statusHeader?: string, pctOverride?: number): string => {
      const pct = Math.max(0, Math.min(100, Math.round(pctOverride ?? currentPercent)));
      const barLen = 14;
      const filled = Math.round((pct / 100) * barLen);
      const bar = `${'█'.repeat(filled)}${'░'.repeat(barLen - filled)}`;
      const elapsedSec = ((Date.now() - startedAtMs) / 1000).toFixed(1);
      const header = statusHeader || '🎬 *VIDLIRIK LIVE PROGRESS*';
      return [
        header,
        '─────────────────────',
        `🎵 Target : *${displayTargetTitle}*${waitRange}`,
        `📊 Status : [${bar}] *${pct}%*`,
        `⚙️ Tahap  : ${currentStage}`,
        `⏱️ Waktu  : ${elapsedSec}s`,
        '',
        '*Log Proses:*',
        ...liveLogs.slice(-6),
      ].join('\n');
    };

    const progressEditor = createLiveProgressEditor({
      sendInitial: (txt) =>
        sendPlainText ? sendPlainText(waJid, txt) : sendText(waJid, txt),
      editMessage,
      minIntervalMs: 1800,
    });

    let lastLoggedStageKey = '';
    const pushProgress = (stage: string, pct?: number, forceLog = false) => {
      currentStage = stage;
      if (typeof pct === 'number' && Number.isFinite(pct)) {
        currentPercent = Math.max(currentPercent, Math.min(99, pct));
      }
      // Keep the log trail clean while updating frame progress in place
      const isFrameTick = /^Merender\s+\d+fps:/i.test(stage);
      if (isFrameTick) {
        const existingIdx = liveLogs.findIndex((l) => /Merender\s+\d+fps:/i.test(l));
        const entry = `[${formatWibClockTime()}] ${stage}`;
        if (existingIdx >= 0) {
          liveLogs[existingIdx] = entry;
        } else {
          liveLogs.push(entry);
        }
        lastLoggedStageKey = 'frame_render';
      } else if (forceLog || stage !== lastLoggedStageKey) {
        lastLoggedStageKey = stage;
        liveLogs.push(`[${formatWibClockTime()}] ${stage}`);
      }
      if (liveLogs.length > 10) {
        liveLogs.splice(0, liveLogs.length - 10);
      }
      progressEditor.update(buildVidLirikLiveText());
    };

    await progressEditor.start(buildVidLirikLiveText());

    let tempDownloadPath = '';
    try {
      let audioBuffer: Buffer | null = null;
      let resolvedTitle = searchQuery || 'unity';
      let matchedArtistHint: string | undefined;
      let preSyncedLyrics: VidLirikPreSyncedLyrics | undefined;
      let sourceLabel = 'YouTube Music';

      if (targetUrl) {
        const validated = validatePlatformMediaUrl(targetUrl);
        if (!validated.valid) {
          throw new Error('Link tidak valid. Gunakan link YouTube atau ketik judul lagu langsung.');
        }
        if (validated.platform === 'tiktok') {
          throw new Error(
            'Link TikTok sudah tidak didukung pada .vidlirik. Gunakan judul lagu atau link YouTube (contoh: .vidlirik negoro angin 01:00 02:30).',
          );
        }
      }

      const songQuery = targetUrl || searchQuery;
      const resolvedSong = await resolveSongTrackAndLyrics({
        query: songQuery,
        skipLyrics: Boolean(manualLyrics && manualLyrics.length > 0),
        requireSyncedLyrics: false,
        onProgress: (status) => {
          pushProgress(status, status.includes('lirik') ? 16 : status.includes('audio') ? 13 : 9, true);
        },
      });

      audioBuffer = resolvedSong.audioBuffer;
      resolvedTitle = resolvedSong.title || songQuery;
      matchedArtistHint = resolvedSong.artist !== 'Unknown Artist' ? resolvedSong.artist : undefined;
      sourceLabel = `YTM · ${resolvedSong.audioProvider}`;
      displayTargetTitle = resolvedTitle.slice(0, 48);

      if (resolvedSong.structuredLyrics?.lines?.length) {
        preSyncedLyrics = {
          lines: resolvedSong.structuredLyrics.lines.map((l) => ({
            start: l.start,
            end: l.end,
            text: l.text,
          })),
          source: resolvedSong.lyricsSource || 'lyrics-motion',
          hasWordTiming: Boolean(resolvedSong.hasWordTiming),
          songTitle:
            resolvedSong.artist && resolvedSong.artist !== 'Unknown Artist'
              ? `${resolvedSong.artist} - ${resolvedSong.title}`
              : resolvedSong.title,
        };
      }

      if (!audioBuffer || audioBuffer.length < 1024) {
        throw new Error('Audio tidak ditemukan atau gagal diunduh.');
      }

      displayTargetTitle = resolvedTitle.slice(0, 48);
      pushProgress('Audio & lirik siap, memulai proses render...', 20, true);

      const result = await renderVidLirikVideo({
        audioMp3Buffer: audioBuffer,
        metaTitle: resolvedTitle,
        searchQueryHint: searchQuery || undefined,
        artistHint: matchedArtistHint,
        preSyncedLyrics,
        manualLyrics,
        requestedDurationSec,
        startSec,
        endSec,
        onProgress: (stage, pct) => pushProgress(stage, pct),
      });

      const safeFileBase =
        result.plan.slug.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 28) || 'vidlirik';

      const actualStartSec = result.trimStartSec ?? startSec ?? 0;
      const actualEndSec = result.actualEndSec ?? actualStartSec + result.durationSec;
      const rangeLine =
        (startSec !== undefined && endSec !== undefined) || actualStartSec > 0
          ? `\n│ Potongan : ${formatClock(actualStartSec)} – ${formatClock(actualEndSec)}${
              result.wasClampedToEnd ? ' (batas akhir lagu)' : ''
            }`
          : '';
      const lyricSourceLabel =
        result.plan.source === 'lyrics-motion'
          ? `${result.plan.lyricsProvider || 'lyrics-motion'} · ${
              result.plan.hasWordTiming ? 'Word-synced' : 'Line-synced'
            } (sama dgn .song)`
          : result.plan.source === 'lrclib'
            ? 'LRCLIB · Synced LRC (Fallback)'
            : result.plan.source === 'lrclib-plain'
              ? 'LRCLIB · Beat Sync (Estimasi)'
              : 'Lirik Manual + Beat Sync';
      const syncWarningLine =
        result.plan.source === 'lrclib' &&
        typeof result.plan.durationDiffSec === 'number' &&
        result.plan.durationDiffSec > 10
          ? `\n│ Catatan  : ⚠️ Durasi audio beda ${Math.round(result.plan.durationDiffSec)}s dari LRC (cek intro MV)`
          : result.plan.source === 'lyrics-motion'
            ? `\n│ Sync     : Sinkron (pipeline .song)`
            : result.plan.source === 'lrclib' &&
                typeof result.plan.durationDiffSec === 'number' &&
                result.plan.durationDiffSec <= 3
              ? `\n│ Sync     : Akurat (selisih ±${result.plan.durationDiffSec.toFixed(1)}s)`
              : '';
      const formatMiniClock = (sec: number) => {
        const s = Math.max(0, sec);
        const mins = Math.floor(s / 60);
        const rem = (s - mins * 60).toFixed(1).padStart(4, '0');
        return `${String(mins).padStart(2, '0')}:${rem}`;
      };
      const startCheckLine =
        result.plan.source === 'lrclib' &&
        typeof result.plan.audioStartSec === 'number' &&
        typeof result.plan.firstLyricAlignedSec === 'number'
          ? `\n│ Mulai    : Audio ${formatMiniClock(result.plan.audioStartSec)} · Lirik ${formatMiniClock(result.plan.firstLyricAlignedSec)}${
              Math.abs(result.plan.appliedOffsetSec || 0) >= 0.1
                ? ` (${(result.plan.appliedOffsetSec || 0) > 0 ? '+' : ''}${(result.plan.appliedOffsetSec || 0).toFixed(1)}s auto)`
                : ' (Pas)'
            }`
          : '';
      const caption = [
        '┌─❖ *VIDLIRIK · ANTIGRAVITY IDE*',
        `│ Lagu     : ${result.plan.songTitle}`,
        `│ File     : ${result.plan.slug}.ts`,
        `│ Baris    : ${result.plan.lines.length} baris kode lirik${rangeLine}`,
        `│ Resolusi : ${result.width}×${result.height} · ${result.fps}fps · ${result.durationSec.toFixed(1)}s`,
        `│ Audio    : ${sourceLabel}`,
        `│ Lirik    : ${lyricSourceLabel}${startCheckLine}${syncWarningLine}`,
        `│ Proses   : ${(result.elapsedMs / 1000).toFixed(1)}s`,
        '└─────────────────────',
      ].join('\n');

      pushProgress('Mengirim video MP4 ke chat...', 98, true);

      if (sendVideo && result.buffer.length <= 45 * 1024 * 1024) {
        try {
          await sendVideo(waJid, result.buffer, caption);
        } catch {
          await sendDocument(waJid, result.buffer, `vidlirik_${safeFileBase}.mp4`, 'video/mp4', caption);
        }
      } else {
        await sendDocument(waJid, result.buffer, `vidlirik_${safeFileBase}.mp4`, 'video/mp4', caption);
      }

      displayTargetTitle = result.plan.songTitle.slice(0, 48);
      currentStage = `Selesai! ${result.width}×${result.height} · ${result.fps}fps · ${result.durationSec.toFixed(1)}s`;
      liveLogs.push(`[${formatWibClockTime()}] Video MP4 terkirim (${(result.buffer.length / (1024 * 1024)).toFixed(2)} MB)`);
      await progressEditor.flushFinal(buildVidLirikLiveText('✅ *VIDLIRIK SELESAI*', 100));

      store.addLog(
        'INFO',
        'BOT_VIDLIRIK',
        `[${platformLabel}] Rendered .vidlirik "${result.plan.slug}.ts" (${sourceLabel}, ${result.durationSec}s, ${result.plan.lines.length} lines, ${result.plan.source}) for +${waPhone} in ${result.elapsedMs}ms`,
      );
      return 'success';
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal membuat video lirik.';
      currentStage = `Gagal: ${msg.slice(0, 260)}`;
      liveLogs.push(`[${formatWibClockTime()}] Error: ${msg.slice(0, 80)}`);
      await progressEditor.flushFinal(buildVidLirikLiveText('❌ *VIDLIRIK GAGAL*'));
      return 'failed';
    } finally {
      if (tempDownloadPath) {
        try {
          const fsMod = await import('node:fs');
          if (fsMod.existsSync(tempDownloadPath)) fsMod.unlinkSync(tempDownloadPath);
        } catch {
          // ignore cleanup error
        }
      }
    }
  }

  if (cmd === '.yt' || cmd === '.ytmp3' || cmd === '.ytdl') {
    const rawCandidate = rawText.replace(/^\.(ytmp3|ytdl|yt)\b/i, '').trim() || quotedText?.trim() || '';
    const maxYtItems =
      isOwner || store.isVip(waPhone)
        ? 100
        : Math.min(100, Math.max(1, store.getSettings().maxLinksPerBatch || 20));

    if (!rawCandidate) {
      await sendButtons(waJid, {
        title: 'DOWNLOAD AUDIO YOUTUBE (.ytmp3)',
        body: [
          '┌─❖ YOUTUBE MP3 DOWNLOADER (MULTI REQUEST)',
          `│ ▸ ${cmd} <link/judul> (maks ${maxYtItems} lagu sekaligus)`,
          '│    ↳ Satu lagu: .ytmp3 https://youtu.be/...',
          '│    ↳ Multi link/judul: pisahkan spasi, baris baru, "|", ";", atau ","',
          '│    ↳ Contoh: .ytmp3 Alan Walker Faded | Tulus Monokrom',
          '│    ↳ Bisa juga reply pesan berisi link/judul YouTube',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    const parsedYtInputs = parseUploadInputs(rawCandidate, maxYtItems);
    if (parsedYtInputs.length === 0) {
      await sendText(
        waJid,
        'Masukkan minimal 1 link YouTube atau judul lagu. Contoh: .ytmp3 https://youtu.be/...',
      );
      return 'failed';
    }

    const isMultiYt = parsedYtInputs.length > 1;
    let progressKey: WaMessageKeyLike | null | void = null;
    if (isMultiYt) {
      progressKey = await sendText(
        waJid,
        `⏳ Memproses ${parsedYtInputs.length} permintaan YouTube MP3 secara bersamaan...`,
      );
    }

    const fsMod = await import('node:fs');
    const maxSizeMb = Math.max(25, store.getSettings().maxFileSizeMb || 35);
    const maxInputDownloadMb = Math.max(45, maxSizeMb);
    const errors: string[] = [];
    let sentCount = 0;

    await runWithConcurrency(parsedYtInputs, 4, async (entry, idx) => {
      const label = entry.rawUrl || entry.titleQuery || `Track #${idx + 1}`;
      let tempPath = '';
      try {
        let resolved: Awaited<ReturnType<typeof resolveYoutubeAudio>> | null = null;
        let resolvedWatchUrl = '';
        if (entry.kind === 'url' && entry.rawUrl) {
          const validated = validatePlatformMediaUrl(entry.rawUrl);
          if (!validated.valid || validated.platform !== 'youtube') {
            throw new Error('Link bukan YouTube yang valid');
          }
          resolvedWatchUrl = validated.url;
          resolved = await resolveYoutubeAudio(validated.url);
        } else {
          const candidates = await searchYoutubeMetadataCandidates(entry.titleQuery || '', 5);
          let lastErr: unknown = null;
          for (const cand of candidates) {
            try {
              resolvedWatchUrl = cand.youtubeUrl;
              resolved = await resolveYoutubeAudio(cand.youtubeUrl);
              if (!resolved.title || resolved.title === 'YouTube Audio') {
                resolved = { ...resolved, title: cand.title };
              }
              break;
            } catch (err) {
              lastErr = err;
            }
          }
          if (!resolved) {
            throw lastErr instanceof Error ? lastErr : new Error('Gagal mengunduh kandidat YouTube');
          }
        }

        const safeFileBase =
          resolved.title.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 42) ||
          `youtube_audio_${idx + 1}`;

        try {
          tempPath = await downloadToTempFile({
            url: resolved.audioUrl,
            maxSizeMb: maxInputDownloadMb,
          });
        } catch {
          if (!resolvedWatchUrl) throw new Error('Gagal mengunduh stream audio YouTube');
          resolved = await resolveYoutubeAudio(resolvedWatchUrl, { bypassCache: true });
          tempPath = await downloadToTempFile({
            url: resolved.audioUrl,
            maxSizeMb: maxInputDownloadMb,
          });
        }

        const rawBuf = fsMod.readFileSync(tempPath);
        const isAlreadyMp3 =
          !resolved.provider.includes('YTMP4') &&
          (rawBuf.subarray(0, 3).toString('ascii') === 'ID3' ||
            (rawBuf[0] === 0xff && (rawBuf[1] & 0xe0) === 0xe0));
        const audioBuffer = isAlreadyMp3 ? rawBuf : await extractMp3FromBuffer(rawBuf, maxSizeMb);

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
        sentCount += 1;
        store.addLog('INFO', 'WA_YOUTUBE_MP3', `Sent YouTube MP3 "${resolved.title.slice(0, 50)}" to +${waPhone}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'kesalahan jaringan';
        errors.push(`• ${label.slice(0, 48)}: ${msg}`);
      } finally {
        if (tempPath) {
          try {
            if (fsMod.existsSync(tempPath)) fsMod.unlinkSync(tempPath);
          } catch {
            // ignore temp delete failure
          }
        }
      }
    });

    if (progressKey?.id) {
      await deleteMessage?.(progressKey).catch(() => false);
    }

    if (sentCount === 0) {
      await sendText(
        waJid,
        isMultiYt
          ? `Gagal mengunduh semua permintaan YouTube MP3:\n${errors.slice(0, 10).join('\n')}`
          : `Gagal mengunduh audio YouTube: ${errors[0]?.replace(/^• [^:]+:\s*/, '') || 'kesalahan jaringan'}`,
      );
      return 'failed';
    }

    if (errors.length > 0) {
      await sendText(
        waJid,
        `✅ Terkirim *${sentCount}/${parsedYtInputs.length}* MP3 YouTube.\n\n⚠️ Gagal (${errors.length}):\n${errors.slice(0, 10).join('\n')}`,
      );
    }
    return 'success';
  }

  if (cmd === '.ytmp4' || cmd === '.ytvid' || cmd === '.ytvideo') {
    const rawCandidate = rawText.replace(/^\.(ytmp4|ytvid|ytvideo)\b/i, '').trim() || quotedText?.trim() || '';
    if (!rawCandidate) {
      await sendButtons(waJid, {
        title: 'DOWNLOAD VIDEO YOUTUBE (.ytmp4)',
        body: [
          '┌─❖ YOUTUBE VIDEO DOWNLOADER (MP4)',
          '│ ▸ .ytmp4 <link/judul>',
          '│    ↳ Contoh: .ytmp4 https://youtu.be/...',
          '│    ↳ Bisa juga mencari lewat judul: .ytmp4 Alan Walker Faded',
          '│    ↳ Opsional kualitas: .ytmp4 360p <link> / .ytmp4 720p <link>',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    const qualityMatch = rawCandidate.match(/^(1080p|720p|480p|360p|240p|144p)\s+(.+)$/i);
    const preferredQuality = qualityMatch ? qualityMatch[1].toUpperCase() : undefined;
    const cleanTarget = (qualityMatch ? qualityMatch[2] : rawCandidate).trim();
    const maxVideoMb = Math.min(60, Math.max(30, store.getSettings().maxFileSizeMb || 45));

    const waitKey = await sendText(waJid, `⏳ Mengunduh video YouTube (${preferredQuality || 'Auto'})...`).catch(
      () => null,
    );

    const fsMod = await import('node:fs');
    let tempPath = '';
    try {
      const urls = extractUrls(cleanTarget);
      let resolved: Awaited<ReturnType<typeof resolveYoutubeVideo>> | null = null;

      if (urls.length > 0) {
        const validated = validatePlatformMediaUrl(urls[0]);
        if (!validated.valid || validated.platform !== 'youtube') {
          throw new Error('Link bukan URL YouTube yang valid.');
        }
        resolved = await resolveYoutubeVideo(validated.url, {
          preferredQuality,
          maxSizeMb: maxVideoMb,
        });
      } else {
        const candidates = await searchYoutubeMetadataCandidates(cleanTarget, 4);
        let lastErr: unknown = null;
        for (const cand of candidates) {
          try {
            resolved = await resolveYoutubeVideo(cand.youtubeUrl, {
              preferredQuality,
              maxSizeMb: maxVideoMb,
            });
            if (!resolved.title || resolved.title === 'YouTube Video') {
              resolved = { ...resolved, title: cand.title };
            }
            break;
          } catch (err) {
            lastErr = err;
          }
        }
        if (!resolved) {
          throw lastErr instanceof Error ? lastErr : new Error('Gagal mengunduh video YouTube.');
        }
      }

      tempPath = await downloadToTempFile({
        url: resolved.videoUrl,
        maxSizeMb: maxVideoMb,
      });
      const videoBuffer = fsMod.readFileSync(tempPath);
      const sizeMbText = (videoBuffer.length / (1024 * 1024)).toFixed(1);
      const caption = [
        `🎬 *${resolved.title}*`,
        `📺 Kualitas: *${resolved.quality || 'MP4'}* · ${sizeMbText} MB`,
        `⚡ Sumber  : ${resolved.provider}`,
      ].join('\n');

      if (sendVideo && videoBuffer.length <= 50 * 1024 * 1024) {
        await sendVideo(waJid, videoBuffer, caption);
      } else {
        const safeName =
          resolved.title.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 42) || 'youtube_video';
        await sendDocument(waJid, videoBuffer, `${safeName}.mp4`, 'video/mp4', caption);
      }
      store.addLog('INFO', 'WA_YOUTUBE_MP4', `Sent YouTube MP4 "${resolved.title.slice(0, 50)}" to +${waPhone}`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal mengunduh video YouTube: ${err instanceof Error ? err.message : 'kesalahan jaringan'}`,
      );
      return 'failed';
    } finally {
      if (waitKey?.id) {
        await deleteMessage?.(waitKey).catch(() => false);
      }
      if (tempPath) {
        try {
          if (fsMod.existsSync(tempPath)) fsMod.unlinkSync(tempPath);
        } catch {
          // ignore temp delete failure
        }
      }
    }
  }

  const MUSIC_MENU_COMMANDS = new Set([
    '.menumusic',
    '.musicmenu',
    '.music',
    '.musicgc',
    '.playgc',
    '.addmusic',
    '.qadd',
    '.antri',
    '.qmusic',
    '.antrian',
    '.musicqueue',
    '.mq',
    '.listmusic',
    '.skip',
    '.skipmusic',
    '.next',
    '.nextmusic',
    '.clearmusic',
    '.hapusantrian',
    '.clearmq',
    '.stopmusic',
    '.endcall',
    '.mutecall',
    '.unmutecall',
  ]);

  if (MUSIC_MENU_COMMANDS.has(cmd) && !isAdmin) {
    await sendText(
      waJid,
      `⛔ Akses ditolak. Menu Musik (${cmd}) hanya dapat digunakan oleh Owner Bot (+${OWNER_PHONE}) atau Admin yang sudah ditambahkan oleh Owner (.addadmin).`,
    );
    return 'failed';
  }

  if (cmd === '.menumusic' || cmd === '.musicmenu') {
    const active = getMusicCallStatus?.();
    await sendButtons(waJid, {
      title: 'MENU MUSIK (OWNER / ADMIN)',
      body: [
        '┌─❖ PANEL MUSIK CALL & VOICE CHAT',
        `│ Status Akses : ${isOwner ? 'OWNER BOT' : 'ADMIN MUSIK'}`,
        ...(active
          ? [
              `│ Sedang Aktif : *${active.trackTitle}* (${active.phase.toUpperCase()})`,
              `│ Target       : ${active.targetLabel} · Antrean: ${active.queue.length}`,
            ]
          : ['│ Status Call  : Tidak ada panggilan musik aktif']),
        '│',
        '│ ▸ *.music* `<@tag/no> <judul>` — Telepon target & putar lagu',
        '│ ▸ *.musicgc* `<judul>` — Putar musik di Voice Chat Grup',
        '│ ▸ *.addmusic* `<judul>` — Tambah lagu ke antrean call aktif',
        '│ ▸ *.qmusic* — Cek daftar antrean musik',
        '│ ▸ *.skip* — Lompat ke lagu berikutnya',
        '│ ▸ *.clearmusic* — Kosongkan antrean lagu',
        '│ ▸ *.mutecall* / *.unmutecall* — Mute/Unmute audio call',
        '│ ▸ *.stopmusic* — Hentikan panggilan musik',
        ...(isOwner
          ? ['│ ▸ *.addadmin* / *.deladmin* / *.listadmin* — Kelola admin musik']
          : []),
        '└─────────────────────',
      ].join('\n'),
      buttons: active
        ? [
            { id: '.qmusic', text: 'Antrean' },
            { id: '.skip', text: 'Skip Lagu' },
            { id: '.stopmusic', text: 'Stop Call' },
          ]
        : [
            ...(isOwner ? [{ id: '.listadmin', text: 'Daftar Admin' }] : []),
            { id: '.menu', text: 'Menu Utama' },
          ],
    });
    return 'success';
  }

  if (cmd === '.stopmusic' || cmd === '.endcall') {
    if (platform !== 'whatsapp' || !stopMusicCall) {
      await sendText(waJid, 'Fitur panggilan suara musik hanya tersedia di WhatsApp.');
      return 'failed';
    }
    const active = getMusicCallStatus?.();
    const stopped = stopMusicCall('stopped_by_user');
    if (!stopped) {
      await sendText(waJid, 'Tidak ada panggilan musik yang sedang aktif saat ini.');
      return 'failed';
    }
    await sendText(
      waJid,
      `📵 Panggilan musik dihentikan${active ? `: *${active.trackTitle}* (${active.targetLabel})` : ''}.`,
    );
    return 'success';
  }

  if (cmd === '.mutecall' || cmd === '.unmutecall') {
    if (platform !== 'whatsapp' || !muteMusicCall) {
      await sendText(waJid, 'Fitur panggilan suara musik hanya tersedia di WhatsApp.');
      return 'failed';
    }
    const shouldMute = cmd === '.mutecall';
    const ok = muteMusicCall(shouldMute);
    if (!ok) {
      await sendText(waJid, 'Tidak ada panggilan musik yang sedang aktif.');
      return 'failed';
    }
    await sendText(
      waJid,
      shouldMute ? '🔇 Audio panggilan di-mute.' : '🔊 Audio panggilan dibuka kembali (unmute).',
    );
    return 'success';
  }

  if (cmd === '.qmusic' || cmd === '.antrian' || cmd === '.musicqueue' || cmd === '.mq' || cmd === '.listmusic') {
    if (platform !== 'whatsapp' || !getMusicCallStatus) {
      await sendText(waJid, 'Fitur antrean panggilan musik hanya tersedia di WhatsApp.');
      return 'failed';
    }
    const active = getMusicCallStatus();
    if (!active) {
      await sendButtons(waJid, {
        title: 'ANTREAN MUSIK CALL (.qmusic)',
        body: [
          '┌─❖ BELUM ADA PANGGILAN AKTIF',
          '│ ▸ Mulai di grup : *.musicgc <judul / link YT>*',
          '│ ▸ Telepon 1:1   : *.music <@tag/nomor> <judul>*',
          '│ ▸ Tambah lagu   : *.addmusic <judul / link YT>*',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    const queueLines =
      active.queue.length > 0
        ? active.queue.map(
            (q, idx) =>
              `│ ${idx + 1}. *${q.title.slice(0, 52)}* (${q.durationSec}s)${q.requestedBy ? ` · _${q.requestedBy}_` : ''}`,
          )
        : ['│ _(Belum ada lagu dalam antrean)_'];

    await sendButtons(waJid, {
      title: 'ANTREAN MUSIK CALL',
      body: [
        `┌─❖ ${active.isGroup ? 'VOICE CHAT GRUP' : 'PANGGILAN 1:1'}: ${active.targetLabel}`,
        `│ ▸ Diputar : *${active.trackTitle}* (${active.durationSec}s)`,
        `│ ▸ Status  : ${active.phase.toUpperCase()}${active.muted ? ' · MUTED' : ''}`,
        `│ ▸ Antrean : ${active.queue.length} lagu`,
        ...queueLines,
        '│',
        '│ ▸ Tambah lagu: *.addmusic <judul>* atau *.musicgc <judul>*',
        '└─────────────────────',
      ].join('\n'),
      buttons:
        active.queue.length > 0
          ? [
              { id: '.skip', text: 'Skip Lagu' },
              { id: '.clearmusic', text: 'Hapus Antrean' },
              { id: '.stopmusic', text: 'Stop Call' },
            ]
          : [
              { id: '.stopmusic', text: 'Stop Call' },
              { id: '.menu', text: 'Menu Utama' },
            ],
    });
    return 'success';
  }

  if (cmd === '.skip' || cmd === '.skipmusic' || cmd === '.next' || cmd === '.nextmusic') {
    if (platform !== 'whatsapp' || !skipMusicTrack) {
      await sendText(waJid, 'Fitur skip musik panggilan hanya tersedia di WhatsApp.');
      return 'failed';
    }
    const result = skipMusicTrack();
    if (!result.ok) {
      if (result.reason === 'no_active_call') {
        await sendText(waJid, 'Tidak ada panggilan musik yang sedang aktif saat ini.');
      } else {
        await sendText(
          waJid,
          `⚠️ Antrean lagu kosong (sedang memutar *${result.currentTitle || 'lagu'}*). Ketik *.addmusic <judul>* untuk menambah lagu atau *.stopmusic* untuk berhenti.`,
        );
      }
      return 'failed';
    }
    await sendText(
      waJid,
      `⏭️ Melewati *${result.skippedTitle}*\n🎵 Sekarang memutar: *${result.nextTitle}* (${result.nextDurationSec}s)\n📋 Sisa antrean: ${result.remainingQueue} lagu.`,
    );
    return 'success';
  }

  if (cmd === '.clearmusic' || cmd === '.hapusantrian' || cmd === '.clearmq') {
    if (platform !== 'whatsapp' || !clearMusicQueue) {
      await sendText(waJid, 'Fitur antrean musik panggilan hanya tersedia di WhatsApp.');
      return 'failed';
    }
    const result = clearMusicQueue();
    if (!result.ok) {
      await sendText(waJid, 'Tidak ada panggilan musik yang sedang aktif.');
      return 'failed';
    }
    await sendText(
      waJid,
      result.clearedCount > 0
        ? `🗑️ Berhasil menghapus *${result.clearedCount}* lagu dari antrean. Lagu aktif (*${result.currentTitle}*) tetap berjalan.`
        : `Antrean lagu sudah kosong. Lagu aktif (*${result.currentTitle}*) tetap berjalan.`,
    );
    return 'success';
  }

  if (
    cmd === '.music' ||
    cmd === '.musicgc' ||
    cmd === '.playgc' ||
    cmd === '.addmusic' ||
    cmd === '.qadd' ||
    cmd === '.antri'
  ) {
    if (platform !== 'whatsapp' || !callMusic || !callMusicGroup) {
      await sendText(waJid, 'Fitur panggilan musik WhatsApp (.music / .musicgc) hanya tersedia di WhatsApp.');
      return 'failed';
    }

    const cleanupTempAudio = async (filePath: string) => {
      try {
        const fsMod = await import('node:fs');
        if (filePath && fsMod.existsSync(filePath)) {
          fsMod.unlinkSync(filePath);
        }
      } catch {
        // ignore cleanup error
      }
    };

    const resolveAndDownloadMusicTrack = async (
      query: string,
    ): Promise<{ title: string; provider: string; filePath: string; durationSec: number }> => {
      const fsMod = await import('node:fs');
      const maxSizeMb = Math.max(25, store.getSettings().maxFileSizeMb || 45);
      const urls = extractUrls(query);

      const downloadAndValidate = async (
        audioUrl: string,
        fallbackDurationSec?: number,
      ): Promise<{ filePath: string; durationSec: number }> => {
        const filePath = await downloadToTempFile({
          url: audioUrl,
          maxSizeMb,
        });
        if (!fsMod.existsSync(filePath) || fsMod.statSync(filePath).size < 1024) {
          await cleanupTempAudio(filePath);
          throw new Error('File audio hasil unduhan kosong atau terlalu kecil.');
        }
        try {
          const probed = await probeAudioFile(filePath);
          const probedDuration =
            Number.isFinite(probed.durationSec) && probed.durationSec > 0 ? Math.ceil(probed.durationSec) : 0;
          if (!probedDuration && (!fallbackDurationSec || fallbackDurationSec <= 0)) {
            throw new Error('Audio stream tidak memiliki durasi yang valid.');
          }
          return {
            filePath,
            durationSec: probedDuration || fallbackDurationSec || 180,
          };
        } catch (probeErr) {
          await cleanupTempAudio(filePath);
          throw probeErr instanceof Error ? probeErr : new Error('File audio korup atau tidak terbaca FFmpeg.');
        }
      };

      const tryDownloadCandidate = async (
        youtubeUrl: string,
        fallbackTitle?: string,
        fallbackDurationSec?: number,
      ): Promise<{ title: string; provider: string; filePath: string; durationSec: number }> => {
        let resolved = await resolveYoutubeAudio(youtubeUrl, { skipProbe: true });
        let verified: { filePath: string; durationSec: number };
        try {
          verified = await downloadAndValidate(resolved.audioUrl, resolved.durationSec || fallbackDurationSec);
        } catch {
          resolved = await resolveYoutubeAudio(youtubeUrl, { skipProbe: false, bypassCache: true });
          verified = await downloadAndValidate(resolved.audioUrl, resolved.durationSec || fallbackDurationSec);
        }

        const title =
          resolved.title && resolved.title !== 'YouTube Audio'
            ? resolved.title
            : fallbackTitle || 'YouTube Audio';

        return {
          title,
          provider: resolved.provider,
          filePath: verified.filePath,
          durationSec: verified.durationSec,
        };
      };

      if (urls.length > 0) {
        const validated = validatePlatformMediaUrl(urls[0]);
        if (!validated.valid || validated.platform !== 'youtube') {
          throw new Error('Link harus berupa URL YouTube yang valid.');
        }
        return tryDownloadCandidate(validated.url);
      }

      const candidates = await searchYoutubeMetadataCandidates(query, 4);
      let lastErr: unknown = null;
      for (const cand of candidates) {
        try {
          return await tryDownloadCandidate(cand.youtubeUrl, cand.title, cand.durationSec);
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error('Lagu tidak ditemukan atau gagal diunduh.');
    };

    const enqueueIntoActiveCall = async (songQuery: string): Promise<CommandOutcome> => {
      if (!enqueueMusicTrack) {
        await sendText(waJid, 'Fitur antrean musik belum siap.');
        return 'failed';
      }
      const existingCall = getMusicCallStatus?.();
      if (!existingCall) {
        await sendText(
          waJid,
          'Tidak ada panggilan musik aktif saat ini. Gunakan *.musicgc <judul>* (di grup) atau *.music <@tag/no> <judul>* terlebih dahulu.',
        );
        return 'failed';
      }
      const prepPromise = sendText(
        waJid,
        `🔍 Mengunduh *${songQuery.slice(0, 60)}* untuk ditambahkan ke antrean...`,
      ).catch(() => null);
      let downloaded: { title: string; provider: string; filePath: string; durationSec: number } | null = null;
      try {
        downloaded = await resolveAndDownloadMusicTrack(songQuery);
        const queued = enqueueMusicTrack({
          title: downloaded.title,
          audioFilePath: downloaded.filePath,
          durationSec: downloaded.durationSec,
          requestedBy: senderName || `+${waPhone}`,
          onCleanup: () => {
            if (downloaded?.filePath) {
              void cleanupTempAudio(downloaded.filePath);
            }
          },
        });
        void prepPromise.then((k) => {
          if (k?.id) void deleteMessage?.(k).catch(() => false);
        });
        await sendButtons(waJid, {
          title: 'DITAMBAHKAN KE ANTREAN MUSIK',
          body: [
            `┌─❖ ANTREAN #${queued.position}`,
            `│ 🎵 Lagu    : *${downloaded.title}* (${downloaded.durationSec}s · ${downloaded.provider})`,
            `│ ▶️ Diputar : *${queued.call.trackTitle}*`,
            `│ 📋 Total   : ${queued.call.queue.length} lagu menunggu`,
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: '.qmusic', text: 'Lihat Antrean' },
            { id: '.skip', text: 'Skip Lagu' },
            { id: '.stopmusic', text: 'Stop Call' },
          ],
        });
        return 'success';
      } catch (err) {
        if (downloaded?.filePath) {
          await cleanupTempAudio(downloaded.filePath);
        }
        void prepPromise.then((k) => {
          if (k?.id) void deleteMessage?.(k).catch(() => false);
        });
        await sendText(
          waJid,
          `❌ Gagal menambah antrean musik: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
        );
        return 'failed';
      }
    };

    if (cmd === '.addmusic' || cmd === '.qadd' || cmd === '.antri') {
      const songQuery = rawText.replace(/^\.(addmusic|qadd|antri)\b/i, '').trim() || quotedText?.trim() || '';
      if (!songQuery) {
        await sendText(
          waJid,
          'Format: *.addmusic <judul lagu / link YouTube>*\nContoh: *.addmusic Tulus Monokrom*\nCek antrean: *.qmusic* · Skip: *.skip*',
        );
        return 'failed';
      }
      return enqueueIntoActiveCall(songQuery);
    }

    if (cmd === '.musicgc' || cmd === '.playgc') {
      if (!isGroup || !getGroupMetadata) {
        await sendButtons(waJid, {
          title: 'KHUSUS GRUP WHATSAPP (.musicgc)',
          body: [
            '┌─❖ PLAY MUSIC VIA VOICE CHAT GRUP',
            '│ ▸ Perintah *.musicgc <judul>* hanya bisa dijalankan di dalam *Grup WhatsApp*.',
            '│ ▸ Di private chat atau untuk menelpon nomor tertentu, gunakan:',
            '│   *.music <nomer/@tag> <judul>*',
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'failed';
      }

      const songQuery = rawText.replace(/^\.(musicgc|playgc)\b/i, '').trim() || quotedText?.trim() || '';
      if (!songQuery) {
        const active = getMusicCallStatus?.();
        await sendButtons(waJid, {
          title: 'VOICE CHAT GRUP (.musicgc)',
          body: [
            '┌─❖ PUTAR MUSIK DI VOICE CHAT GRUP',
            '│ ▸ *.musicgc* `<judul lagu / link YouTube>`',
            '│ ▸ Contoh: *.musicgc Alan Walker Faded*',
            '│ ▸ Tambah antrean saat call aktif: *.musicgc <judul>* / *.addmusic <judul>*',
            '│ ▸ Kontrol: *.qmusic* · *.skip* · *.mutecall* · *.stopmusic*',
            ...(active
              ? [
                  '│',
                  `│ 🔊 Aktif: *${active.trackTitle}* (${active.phase.toUpperCase()} · Antrean: ${active.queue.length})`,
                ]
              : []),
            '└─────────────────────',
          ].join('\n'),
          buttons: active
            ? [
                { id: '.qmusic', text: 'Antrean' },
                { id: '.skip', text: 'Skip Lagu' },
                { id: '.stopmusic', text: 'Stop Call' },
              ]
            : [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
      }

      const existingCall = getMusicCallStatus?.();
      if (existingCall) {
        if (existingCall.isGroup && existingCall.targetJid === waJid && enqueueMusicTrack) {
          return enqueueIntoActiveCall(songQuery);
        }
        await sendText(
          waJid,
          `⚠️ Masih ada panggilan aktif (*${existingCall.trackTitle}* ke ${existingCall.targetLabel}). Ketik *.stopmusic* terlebih dahulu.`,
        );
        return 'failed';
      }

      const prepPromise = sendText(
        waJid,
        `🔍 Mencari *${songQuery.slice(0, 60)}* & membuat Voice Chat Grup...`,
      ).catch(() => null);
      let downloaded: { title: string; provider: string; filePath: string; durationSec: number } | null = null;
      try {
        const [trackResult, meta] = await Promise.all([
          resolveAndDownloadMusicTrack(songQuery),
          getGroupMetadata(),
          warmupVoip ? warmupVoip() : Promise.resolve(),
        ]);
        downloaded = trackResult;
        if (!meta || !meta.participants.length) {
          throw new Error('Gagal membaca daftar anggota grup.');
        }

        let reachedConnected = false;
        const callInfo = await callMusicGroup({
          groupJid: waJid,
          groupName: meta.subject || 'WhatsApp Group',
          participants: meta.participants.map((p) => ({
            id: p.id,
            phoneNumber: p.phoneNumber,
            lid: p.lid,
          })),
          trackTitle: downloaded.title,
          audioFilePath: downloaded.filePath,
          durationSec: downloaded.durationSec,
          onCleanup: () => {
            if (downloaded?.filePath) {
              void cleanupTempAudio(downloaded.filePath);
            }
          },
          onTrackChanged: async (ev) => {
            await sendText(
              waJid,
              `${ev.reason === 'skip' ? '⏭️' : '🎶'} Memutar lagu berikutnya dari antrean: *${ev.title}* (${ev.durationSec}s)${ev.remainingQueue > 0 ? `\n📋 Sisa antrean: ${ev.remainingQueue} lagu.` : ''}`,
            );
          },
          onStatus: async (phase, detail) => {
            if (phase === 'connected') {
              reachedConnected = true;
              const live = getMusicCallStatus?.();
              await sendText(
                waJid,
                `🔊 Voice Chat Grup terhubung! Sedang memutar *${live?.trackTitle || downloaded?.title || songQuery}* (${live?.durationSec || downloaded?.durationSec || 0}s).\nKetik *.addmusic <judul>* untuk antrean · *.skip* untuk lompat · *.stopmusic* untuk berhenti.`,
              );
            } else if (phase === 'ended') {
              if (!reachedConnected && detail !== 'stopped_by_user') {
                await sendText(
                  waJid,
                  `📵 Voice Chat Grup ditutup (${detail || 'ended'}) sebelum ada peserta bergabung.`,
                );
              } else {
                await sendText(waJid, `📵 Pemutaran musik di Voice Chat Grup selesai (${detail || 'ended'}).`);
              }
            }
          },
        });

        void prepPromise.then((k) => {
          if (k?.id) void deleteMessage?.(k).catch(() => false);
        });
        await sendButtons(waJid, {
          title: 'VOICE CHAT GRUP DIMULAI',
          body: [
            `🎙️ Voice Chat *${meta.subject || 'Grup'}* (${meta.participants.length} anggota)`,
            `🎵 Lagu: *${callInfo.trackTitle}* (${downloaded.durationSec}s · ${downloaded.provider})`,
            '⏳ Ketuk banner *Voice Chat* di atas chat grup untuk bergabung & mendengarkan musik.',
            '➕ Tambah antrean lagu: *.addmusic <judul>* atau *.musicgc <judul>*',
          ].join('\n'),
          buttons: [
            { id: '.qmusic', text: 'Antrean' },
            { id: '.skip', text: 'Skip Lagu' },
            { id: '.stopmusic', text: 'Stop Call' },
          ],
        });
        return 'success';
      } catch (err) {
        if (downloaded?.filePath) {
          await cleanupTempAudio(downloaded.filePath);
        }
        void prepPromise.then((k) => {
          if (k?.id) void deleteMessage?.(k).catch(() => false);
        });
        await sendText(
          waJid,
          `❌ Gagal memulai Voice Chat Grup: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
        );
        return 'failed';
      }
    }

    // cmd === '.music'
    const rawMusicBody = rawText.replace(/^\.music\b/i, '').trim();
    const existingCall = getMusicCallStatus?.();
    let targetRaw = '';
    let targetPnHint = '';
    let targetLidHint = '';
    let targetDisplayLabel = '';
    let songQuery = rawMusicBody;

    if (mentionedJids.length > 0) {
      targetRaw = mentionedJids[0];
      const mentionBare = jidBareNumber(targetRaw);
      songQuery = rawMusicBody
        .replace(new RegExp(`@${mentionBare}\\b`, 'gi'), ' ')
        .replace(/^@\S+\s*/, '')
        .trim();
      targetDisplayLabel = mentionBare ? `@${mentionBare}` : targetRaw;
    } else {
      const leadingPhoneMatch = rawMusicBody.match(
        /^\s*(\+\d{1,3}[\s-]\d{2,5}(?:[\s-]\d{3,6}){1,3}|@?\+?\d[\d()-]{6,18}\d)(?:\s+([\s\S]+))?$/,
      );
      if (leadingPhoneMatch) {
        const cleanedCand = leadingPhoneMatch[1].replace(/^@/, '');
        const normalizedCandidate = normalizeWaPhone(cleanedCand);
        if (normalizedCandidate && normalizedCandidate.length >= 8 && normalizedCandidate.length <= 15) {
          targetRaw = normalizedCandidate;
          targetDisplayLabel = `+${normalizedCandidate}`;
          songQuery = (leadingPhoneMatch[2] || '').trim();
        }
      }
    }

    // If a call is already active and user ran `.music <judul>` without targeting someone else, add to queue!
    if (existingCall && enqueueMusicTrack) {
      const bareExistingTarget = jidBareNumber(existingCall.targetJid);
      const bareInputTarget = targetRaw ? jidBareNumber(targetRaw) : '';
      const sameTarget =
        !targetRaw ||
        existingCall.targetJid === waJid ||
        (bareExistingTarget && bareInputTarget && bareExistingTarget === bareInputTarget);
      const candidateQuery = (songQuery || quotedText?.trim() || '').trim();
      if (sameTarget && candidateQuery) {
        return enqueueIntoActiveCall(candidateQuery);
      }
    }

    if (!targetRaw && quotedParticipant) {
      targetRaw = quotedParticipant;
      targetDisplayLabel = quotedSenderName || `+${jidBareNumber(quotedParticipant)}`;
    } else if (!targetRaw && !isGroup && senderJid && rawMusicBody) {
      targetRaw = senderJid;
      targetDisplayLabel = senderName || `+${waPhone}`;
    }

    if (!songQuery && quotedText?.trim()) {
      songQuery = quotedText.trim();
    }

    if (!targetRaw || !songQuery) {
      const active = getMusicCallStatus?.();
      await sendButtons(waJid, {
        title: 'PLAY MUSIC VIA CALL (.music)',
        body: [
          '┌─❖ TELEPON & PUTAR MUSIK',
          '│ ▸ *.music* `<@tag atau nomor> <judul / link YT>`',
          '│ ▸ Contoh nomor : *.music 081234567890 Alan Walker Faded*',
          '│ ▸ Contoh tag   : *.music @user Tulus Monokrom*',
          '│ ▸ Bisa reply pesan target: *.music Judul Lagu*',
          '│ ▸ Voice Chat grup : *.musicgc <judul lagu>*',
          '│ ▸ Antrean lagu    : *.addmusic <judul>* · *.qmusic* · *.skip*',
          '│ ▸ Kontrol call    : *.stopmusic* · *.mutecall* · *.unmutecall*',
          ...(active
            ? [
                '│',
                `│ 🔊 Aktif: *${active.trackTitle}* ➔ ${active.targetLabel} (${active.phase.toUpperCase()} · Antrean: ${active.queue.length})`,
              ]
            : []),
          '└─────────────────────',
        ].join('\n'),
        buttons: active
          ? [
              { id: '.qmusic', text: 'Antrean' },
              { id: '.skip', text: 'Skip Lagu' },
              { id: '.stopmusic', text: 'Stop Call' },
            ]
          : [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    if (existingCall) {
      await sendText(
        waJid,
        `⚠️ Masih ada panggilan aktif (*${existingCall.trackTitle}* ke ${existingCall.targetLabel}). Ketik *.addmusic <judul>* untuk antrean atau *.stopmusic* terlebih dahulu.`,
      );
      return 'failed';
    }

    const prepPromise = sendText(
      waJid,
      `🔍 Mencari *${songQuery.slice(0, 60)}* & menyiapkan telepon ke ${targetDisplayLabel}...`,
    ).catch(() => null);
    let downloaded: { title: string; provider: string; filePath: string; durationSec: number } | null = null;
    try {
      const [trackResult, groupMeta] = await Promise.all([
        resolveAndDownloadMusicTrack(songQuery),
        isGroup && getGroupMetadata ? getGroupMetadata().catch(() => null) : Promise.resolve(null),
        warmupVoip ? warmupVoip() : Promise.resolve(),
      ]);
      downloaded = trackResult;

      if (groupMeta) {
        const found = groupMeta.participants.find((p) => isParticipantMatch(p, targetRaw));
        if (found) {
          if (found.phoneNumber) {
            targetPnHint = found.phoneNumber;
            const barePn = jidBareNumber(found.phoneNumber);
            if (barePn) targetDisplayLabel = `+${barePn}`;
          }
          if (found.lid) {
            targetLidHint = found.lid;
          }
        }
      }

      const callInfo = await callMusic({
        targetJid: targetRaw,
        targetPnHint: targetPnHint || undefined,
        targetLidHint: targetLidHint || undefined,
        targetLabel: targetDisplayLabel,
        trackTitle: downloaded.title,
        audioFilePath: downloaded.filePath,
        durationSec: downloaded.durationSec,
        onCleanup: () => {
          if (downloaded?.filePath) {
            void cleanupTempAudio(downloaded.filePath);
          }
        },
        onTrackChanged: async (ev) => {
          await sendText(
            waJid,
            `${ev.reason === 'skip' ? '⏭️' : '🎶'} Memutar lagu berikutnya dari antrean: *${ev.title}* (${ev.durationSec}s)${ev.remainingQueue > 0 ? `\n📋 Sisa antrean: ${ev.remainingQueue} lagu.` : ''}`,
          );
        },
        onStatus: async (phase, detail) => {
          if (phase === 'ringing') {
            store.addLog('INFO', 'WA_MUSIC_CALL', `Ringing ${targetDisplayLabel} (${downloaded?.title || songQuery})`);
          } else if (phase === 'connected') {
            const live = getMusicCallStatus?.();
            await sendText(
              waJid,
              `🔊 Panggilan ke *${targetDisplayLabel}* tersambung! Sedang memutar *${live?.trackTitle || downloaded?.title || songQuery}* (${live?.durationSec || downloaded?.durationSec || 0}s).\nKetik *.addmusic <judul>* untuk antrean · *.skip* untuk lompat · *.stopmusic* untuk berhenti.`,
            );
          } else if (phase === 'ended') {
            const reasonText =
              detail === 'track_finished'
                ? 'lagu selesai diputar'
                : detail === 'no_answer'
                  ? 'tidak dijawab'
                  : detail === 'remote_end'
                    ? 'ditutup oleh penerima'
                    : detail === 'stopped_by_user'
                      ? 'dihentikan'
                      : detail || 'selesai';
            await sendText(waJid, `📵 Panggilan ke *${targetDisplayLabel}* berakhir (${reasonText}).`);
          }
        },
      });

      void prepPromise.then((k) => {
        if (k?.id) void deleteMessage?.(k).catch(() => false);
      });
      await sendButtons(waJid, {
        title: 'MEMULAI PANGGILAN MUSIK',
        body: [
          `📞 Sedang menelpon *${callInfo.targetLabel}*...`,
          `🎵 Lagu: *${callInfo.trackTitle}* (${downloaded.durationSec}s · ${downloaded.provider})`,
          '⏳ Musik otomatis diputar begitu panggilan diangkat.',
          '➕ Tambah antrean lagu: *.addmusic <judul>*',
        ].join('\n'),
        buttons: [
          { id: '.qmusic', text: 'Antrean' },
          { id: '.skip', text: 'Skip Lagu' },
          { id: '.stopmusic', text: 'Stop Call' },
        ],
      });
      return 'success';
    } catch (err) {
      if (downloaded?.filePath) {
        await cleanupTempAudio(downloaded.filePath);
      }
      void prepPromise.then((k) => {
        if (k?.id) void deleteMessage?.(k).catch(() => false);
      });
      await sendText(
        waJid,
        `❌ Gagal menelpon ${targetDisplayLabel}: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.uc' || cmd === '.ucdl' || cmd === '.uccloud') {
    if (isGroup) {
      await sendButtons(waJid, {
        title: 'FITUR KHUSUS PRIVATE CHAT',
        body: [
          '┌─❖ UC CLOUD DOWNLOADER (.uc)',
          '│ ▸ Perintah *.uc* / *.ucdl* hanya bisa digunakan di *Private Chat (DM Bot)*.',
          `│ ▸ Tidak diperbolehkan di dalam grup ${platformLabel}.`,
          '│ ▸ Silakan chat bot secara pribadi lalu kirim link UC Cloud Anda.',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'failed';
    }

    const rawCandidate = restParts.join(' ').trim() || quotedText || '';
    const extracted = extractUrls(rawCandidate);
    const targetUrl = extracted[0] || '';

    if (!targetUrl || !parseUcShareUrl(targetUrl)) {
      await sendButtons(waJid, {
        title: 'UC CLOUD DOWNLOADER (.uc) · PRIVATE',
        body: [
          '┌─❖ DOWNLOAD FILE UC CLOUD (PRIVATE ONLY)',
          '│ ▸ *.uc* `<link uc cloud>`',
          '│ ▸ Domain didukung: drive.uc.cn/s/..., fast.uc.cn/s/..., uc-share.com/s/...',
          '│ ▸ Opsi sandi: *.uc* `<link> --pwd <kode>`',
          '│ ▸ Pilih file folder: *.uc* `<link> --file <nomor>`',
          '│ ▸ Bisa juga reply pesan yang berisi link UC Cloud.',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    let passcode = '';
    let fileIndex = 1;
    const argsTokens = rawCandidate.split(/\s+/).filter(Boolean);
    for (let i = 0; i < argsTokens.length; i += 1) {
      const tok = argsTokens[i];
      if (/^(--pwd|-p|--pass|--passcode)$/i.test(tok) && argsTokens[i + 1]) {
        passcode = argsTokens[i + 1];
        i += 1;
      } else if (/^(--file|--idx|-f)$/i.test(tok) && argsTokens[i + 1]) {
        const parsedIdx = Number.parseInt(argsTokens[i + 1], 10);
        if (Number.isFinite(parsedIdx) && parsedIdx >= 1) fileIndex = parsedIdx;
        i += 1;
      }
    }

    const loadingKey = await sendText(waJid, 'Mengambil info file dari UC Cloud dan mengunduh...');
    try {
      const downloaded = await downloadUcCloudMedia({
        url: targetUrl,
        passcode: passcode || undefined,
        fileIndex,
        maxSizeMb: 60,
      });

      if (loadingKey && deleteMessage) {
        void deleteMessage(loadingKey).catch(() => {});
      }

      const sizeMb = (downloaded.sizeBytes / (1024 * 1024)).toFixed(2);
      const captionLines = [
        '┌─❖ UC CLOUD DOWNLOAD SELESAI',
        `│ File   : ${downloaded.fileName}`,
        `│ Ukuran : ${sizeMb} MB`,
      ];
      if (downloaded.allFiles.length > 1) {
        captionLines.push(
          `│ Daftar : File ${downloaded.selectedIndex}/${downloaded.allFiles.length} (pakai --file <no> untuk file lain)`,
        );
        downloaded.allFiles.slice(0, 6).forEach((f, idx) => {
          const fMb = (f.size / (1024 * 1024)).toFixed(1);
          captionLines.push(`│   ${idx + 1}. ${f.fileName.slice(0, 42)} (${fMb} MB)`);
        });
      }
      captionLines.push('└─────────────────────');
      const caption = captionLines.join('\n');

      if (downloaded.mediaKind === 'video' && sendVideo && downloaded.sizeBytes <= 45 * 1024 * 1024) {
        await sendVideo(waJid, downloaded.buffer, caption);
      } else if (
        downloaded.mediaKind === 'audio' &&
        sendAudio &&
        downloaded.sizeBytes <= 45 * 1024 * 1024
      ) {
        await sendAudio(waJid, downloaded.buffer, downloaded.mimetype, downloaded.fileName, false);
        await sendText(waJid, caption);
      } else if (
        downloaded.mediaKind === 'image' &&
        sendImage &&
        downloaded.sizeBytes <= 15 * 1024 * 1024
      ) {
        await sendImage(waJid, downloaded.buffer, caption);
      } else {
        await sendDocument(
          waJid,
          downloaded.buffer,
          downloaded.fileName,
          downloaded.mimetype,
          caption,
        );
      }

      store.addLog(
        'INFO',
        'WA_UC_CLOUD',
        `Sent UC Cloud file "${downloaded.fileName.slice(0, 50)}" (${sizeMb} MB, ${downloaded.provider}) to +${waPhone}`,
      );
      return 'success';
    } catch (err) {
      if (loadingKey && deleteMessage) {
        void deleteMessage(loadingKey).catch(() => {});
      }
      await sendText(
        waJid,
        `Gagal mengunduh dari UC Cloud: ${err instanceof Error ? err.message : 'kesalahan jaringan'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.sholat' || cmd === '.jadwalsholat') {
    const cityArg = rawText.replace(/^\.(sholat|jadwalsholat)\b/i, '').trim();
    const settings = store.getSettings();
    const tz = normalizePrayerTimezone(settings.prayerTimezone);
    const tzLabel = getTimezoneShortLabel(tz);

    try {
      let targetCityId = settings.prayerCityId || '1301';
      let targetCityName = settings.prayerCityName || 'KOTA JAKARTA';

      if (cityArg) {
        const matches = await searchPrayerCities(cityArg);
        if (matches.length === 0) {
          await sendText(
            waJid,
            `Kota "${cityArg}" tidak ditemukan di database jadwal sholat Kemenag RI.\nContoh: .sholat Jakarta, .sholat Bandung, .sholat Surabaya`,
          );
          return 'failed';
        }
        targetCityId = matches[0].id;
        targetCityName = matches[0].lokasi;
      }

      const schedule = await fetchPrayerScheduleForDate({
        cityId: targetCityId,
        cityName: targetCityName,
        timezone: tz,
      });
      const mutedList = Array.isArray(settings.prayerMutedJids) ? settings.prayerMutedJids : [];
      const mutedHere = isGroup && mutedList.includes(waJid);

      await sendButtons(waJid, {
        title: `JADWAL SHOLAT · ${schedule.cityName}`,
        body: formatDailyScheduleMessage(
          schedule,
          tzLabel,
          settings.prayerEnabled !== false,
          mutedHere,
        ),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal mengambil jadwal sholat: ${err instanceof Error ? err.message : 'kesalahan jaringan'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.autosholat') {
    const argStr = rawText.replace(/^\.autosholat\b/i, '').trim();
    const argParts = argStr.split(/\s+/).filter(Boolean);
    const sub = (argParts[0] || '').toLowerCase();
    const rest = argParts.slice(1).join(' ').trim();
    const settings = store.getSettings();

    // In-group mute toggle for Group Admins (or Owner)
    if (isGroup && !isOwner && (sub === 'off' || sub === 'on' || sub === 'mute' || sub === 'unmute')) {
      const meta = getGroupMetadata ? await getGroupMetadata().catch(() => null) : null;
      const participant = meta?.participants.find((p) => isParticipantMatch(p, senderJid));
      const senderIsGroupAdmin = Boolean(participant?.admin);
      if (!senderIsGroupAdmin) {
        await sendText(waJid, 'Hanya Admin Grup atau Owner yang bisa mematikan/mengaktifkan pengingat sholat di grup ini.');
        return 'failed';
      }
      const muted = new Set(Array.isArray(settings.prayerMutedJids) ? settings.prayerMutedJids : []);
      if (sub === 'off' || sub === 'mute') {
        muted.add(waJid);
        store.updateSettings({ prayerMutedJids: Array.from(muted) });
        await sendText(waJid, '🔕 Pengingat waktu sholat otomatis untuk grup ini *DIMATIKAN*. Ketik *.autosholat on* untuk mengaktifkan kembali.');
      } else {
        muted.delete(waJid);
        store.updateSettings({ prayerMutedJids: Array.from(muted) });
        await sendText(waJid, '🔔 Pengingat waktu sholat otomatis untuk grup ini *DIAKTIFKAN*.');
      }
      return 'success';
    }

    if (!isOwner) {
      await sendText(
        waJid,
        'Pengaturan global *.autosholat* hanya bisa diubah oleh Owner.\nAdmin Grup dapat mengetik *.autosholat off* / *.autosholat on* di grup, atau cek jadwal dengan *.sholat*.',
      );
      return 'failed';
    }

    if (!sub) {
      const tzLabel = getTimezoneShortLabel(settings.prayerTimezone);
      await sendButtons(waJid, {
        title: 'AUTO PENGUMUMAN SHOLAT (.autosholat)',
        body: [
          '┌─❖ STATUS SAAT INI',
          `│ ▸ Status   : ${settings.prayerEnabled !== false ? 'AKTIF (otomatis tiap waktu)' : 'NONAKTIF'}`,
          `│ ▸ Kota     : ${settings.prayerCityName || 'KOTA JAKARTA'} (ID ${settings.prayerCityId || '1301'})`,
          `│ ▸ Zona     : ${tzLabel} (${normalizePrayerTimezone(settings.prayerTimezone)})`,
          `│ ▸ Target   : ${settings.prayerTarget === 'all' ? 'Semua Grup + User Tertaut' : 'Semua Grup'}`,
          '├─────────────────────',
          '│ ▸ *.autosholat on* / *off* — Aktifkan / matikan global',
          '│ ▸ *.autosholat kota <nama>* — Ubah kota jadwal sholat',
          '│ ▸ *.autosholat tz <wib|wita|wit>* — Ubah zona waktu',
          '│ ▸ *.autosholat target <groups|all>* — Pilih target kirim',
          '│ ▸ *.autosholat test* — Kirim test pengumuman sekarang',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.sholat', text: 'Cek Jadwal' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'success';
    }

    if (sub === 'on' || sub === 'enable' || sub === 'aktif') {
      store.updateSettings({ prayerEnabled: true });
      await sendText(
        waJid,
        `🕌 Pengumuman sholat otomatis tiap waktu *DIAKTIFKAN* untuk *${settings.prayerCityName || 'KOTA JAKARTA'}* (${getTimezoneShortLabel(settings.prayerTimezone)}).`,
      );
      return 'success';
    }

    if (sub === 'off' || sub === 'disable' || sub === 'nonaktif') {
      store.updateSettings({ prayerEnabled: false });
      await sendText(waJid, '🔕 Pengumuman sholat otomatis global *DIMATIKAN*.');
      return 'success';
    }

    if (sub === 'kota' || sub === 'city') {
      if (!rest) {
        await sendText(waJid, 'Format: *.autosholat kota <nama kota>*\nContoh: .autosholat kota Bandung');
        return 'failed';
      }
      const matches = await searchPrayerCities(rest);
      if (matches.length === 0) {
        await sendText(waJid, `Kota "${rest}" tidak ditemukan di database Kemenag RI.`);
        return 'failed';
      }
      const chosen = matches[0];
      store.updateSettings({
        prayerCityId: chosen.id,
        prayerCityName: chosen.lokasi,
      });
      await sendText(
        waJid,
        `✅ Kota jadwal sholat diubah ke *${chosen.lokasi}* (ID ${chosen.id}).${matches.length > 1 ? `\n\nHasil lain:\n${matches.slice(1, 6).map((m) => `• ${m.lokasi} (${m.id})`).join('\n')}` : ''}`,
      );
      return 'success';
    }

    if (sub === 'tz' || sub === 'timezone' || sub === 'zona') {
      const tzNorm = normalizePrayerTimezone(rest);
      const label = getTimezoneShortLabel(tzNorm);
      store.updateSettings({ prayerTimezone: tzNorm });
      await sendText(waJid, `✅ Zona waktu jadwal sholat diubah ke *${label}* (${tzNorm}).`);
      return 'success';
    }

    if (sub === 'target') {
      const tgt = rest.toLowerCase();
      if (tgt !== 'groups' && tgt !== 'all' && tgt !== 'grup') {
        await sendText(waJid, 'Format: *.autosholat target groups* atau *.autosholat target all*');
        return 'failed';
      }
      const mapped = tgt === 'all' ? 'all' : 'groups';
      store.updateSettings({ prayerTarget: mapped });
      await sendText(
        waJid,
        `✅ Target pengumuman sholat: *${mapped === 'all' ? 'Semua Grup + User Tertaut' : 'Semua Grup'}*.`,
      );
      return 'success';
    }

    if (sub === 'test') {
      if (!triggerPrayerAnnouncement) {
        await sendText(waJid, 'Scheduler pengumuman sholat belum tersedia di sesi ini.');
        return 'failed';
      }
      try {
        const res = await triggerPrayerAnnouncement({ test: true, targetJid: waJid });
        await sendText(
          waJid,
          `🕌 Test pengumuman sholat (${res.prayer} · ${res.time}) selesai.\nTerkirim: *${res.sent}* chat · Gagal: *${res.failed}* · Wilayah: *${res.city}*`,
        );
        return 'success';
      } catch (err) {
        await sendText(
          waJid,
          `Gagal menjalankan test pengumuman sholat: ${err instanceof Error ? err.message : 'unknown'}`,
        );
        return 'failed';
      }
    }

    await sendText(
      waJid,
      'Sub-perintah *.autosholat* tidak dikenali. Gunakan: on, off, kota <nama>, tz <wib|wita|wit>, target <groups|all>, atau test.',
    );
    return 'failed';
  }

  if (cmd === '.hd' || cmd === '.hddoc' || cmd === '.upscale') {
    const rawArgs = rawText.replace(/^\.(hd|hddoc|upscale)\b/i, '').trim();
    const sendAsDoc =
      cmd === '.hddoc' || /\b(doc|dokumen|document|--doc)\b/i.test(rawArgs);
    const requestedScale: 2 | 4 | undefined = /\b4x?\b/i.test(rawArgs)
      ? 4
      : /\b2x?\b/i.test(rawArgs)
        ? 2
        : undefined;

    try {
      const imgBuf = getImageBuffer ? await getImageBuffer() : null;
      if (!imgBuf || imgBuf.length === 0) {
        await sendButtons(waJid, {
          title: 'ENHANCE GAMBAR HD (.hd / .upscale)',
          body: [
            '┌─❖ AI IMAGE UPSCALER HD',
            '│ ▸ Kirim / reply foto dengan *.hd* (AI 2x/4x otomatis)',
            '│ ▸ *.hd 4x* — Upscale resolusi 4x lipat',
            '│ ▸ *.hd doc* / *.hddoc 4x* — Hasil dokumen tanpa kompresi WA',
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
      }

      const waitKey = await sendText(
        waJid,
        `✨ Meningkatkan resolusi gambar ke HD${requestedScale ? ` (${requestedScale}x)` : ''}...`,
      );
      const hd = await enhanceImageToHd(imgBuf, { scale: requestedScale });
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);

      const engineLabel =
        hd.provider === 'iloveimg'
          ? `iLoveIMG AI${hd.server ? ` (${hd.server})` : ''}`
          : 'Local Sharp HD';
      const caption = [
        '┌─❖ BAXDEV HD IMAGE',
        `│ ▸ Mesin         : ${engineLabel}`,
        `│ ▸ Resolusi Awal : ${hd.originalWidth} × ${hd.originalHeight} px`,
        `│ ▸ Resolusi HD   : ${hd.hdWidth} × ${hd.hdHeight} px (${hd.scaleFactor}x)`,
        `│ ▸ Format Kirim  : ${sendAsDoc ? `Dokumen ${hd.documentExt.toUpperCase()} (Tanpa Kompresi)` : 'Foto HD'}`,
        '└─────────────────────',
      ].join('\n');

      if (sendAsDoc) {
        await sendDocument(
          waJid,
          hd.documentBuffer,
          `baxdev-hd-${hd.hdWidth}x${hd.hdHeight}.${hd.documentExt}`,
          hd.documentMimeType,
          caption,
        );
      } else if (sendImage) {
        await sendImage(waJid, hd.photoBuffer, caption);
      } else {
        await sendDocument(
          waJid,
          hd.documentBuffer,
          `baxdev-hd-${hd.hdWidth}x${hd.hdHeight}.${hd.documentExt}`,
          hd.documentMimeType,
          caption,
        );
      }

      store.addLog(
        'INFO',
        'WA_HD',
        `Enhanced image (${hd.provider}) ${hd.originalWidth}x${hd.originalHeight} -> ${hd.hdWidth}x${hd.hdHeight} (doc=${sendAsDoc}) for +${waPhone}`,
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
          ? senderName || formatUserId(waPhone)
          : quotedSenderName ||
            (quotedParticipant ? formatUserId(jidBareNumber(quotedParticipant) || quotedParticipant) : senderName || formatUserId(waPhone));
      const stickerWebp = await createQuoteChatSticker(
        {
          text: inputQuote,
          senderName: displayAuthor,
        },
        'baxdev bot',
      );
      await sendSticker(waJid, stickerWebp);
      store.addLog('INFO', `${platform === 'telegram' ? 'TG' : 'WA'}_QC`, `Created .qc quote sticker for ${formatUserId(waPhone)}`);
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
      await sendText(waJid, `Perintah .infogc hanya dapat digunakan di dalam grup ${platformLabel}.`);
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
      ? ownerPart.displayName || formatUserId(jidBareNumber(ownerPart.phoneNumber || ownerPart.id) || ownerPart.id)
      : meta.owner
        ? formatUserId(jidBareNumber(meta.owner) || meta.owner)
        : 'Tidak diketahui';
    const descPreview = meta.desc?.trim() ? meta.desc.trim().slice(0, 220) : 'Tidak ada deskripsi';

    await sendButtons(waJid, {
      title: `INFORMASI GRUP ${platformLabel.toUpperCase()}`,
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
      await sendText(waJid, `Perintah .tagall hanya dapat digunakan di dalam grup ${platformLabel}.`);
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
      if (platform === 'telegram') {
        const label = p.username ? `@${p.username}` : p.displayName || p.id;
        return `│ ▸ ${label}`;
      }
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
      store.addLog('INFO', `${platform === 'telegram' ? 'TG' : 'WA'}_TAGALL`, `Tagged ${mentions.length} members in ${meta.subject}`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal mengirim tagall: ${err instanceof Error ? err.message : 'kesalahan grup'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.pushkontak' || cmd === '.push') {
    if (!isGroup || !getGroupMetadata) {
      await sendText(
        waJid,
        `Perintah *.pushkontak* hanya dapat digunakan di dalam grup ${platformLabel} (Group Only).`,
      );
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
      await sendText(
        waJid,
        'Akses ditolak. Hanya Admin Grup atau Owner Bot yang dapat menggunakan .pushkontak.',
      );
      return 'failed';
    }

    const rawArg = rawText.replace(/^\.(pushkontak|push)\b/i, '').trim();
    const media = getShareMedia ? await getShareMedia() : null;
    const { message: pushMessage, delaySec } = parsePushkontakArgs(
      rawArg,
      media ? media.caption || quotedText : quotedText,
    );

    if (!pushMessage && !media) {
      await sendButtons(waJid, {
        title: 'PUSH KONTAK GRUP (.pushkontak)',
        body: [
          '┌─❖ PUSH KONTAK ANGGOTA GRUP (GROUP ONLY)',
          '│ ▸ Format utama:',
          '│   .pushkontak <pesan> delay <detik>',
          '│ ▸ Keterangan delay: 1 = 1 detik, 2 = 2 detik, dst (1-60s)',
          '│ ▸ Contoh:',
          '│   • .pushkontak Halo kak save nomor ya delay 1',
          '│   • .pushkontak Promo spesial hari ini | 3',
          '│   • .pushkontak 2 Halo kak salam kenal',
          '│ ▸ Bisa juga kirim/reply foto+caption dengan .pushkontak delay 2',
          ...(platform === 'telegram'
            ? ['│ ▸ Catatan TG: Bot hanya bisa DM member yang pernah chat /start ke bot.']
            : []),
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    const targetJids: string[] = [];
    const seenKeys = new Set<string>();
    for (const p of meta.participants) {
      if (isParticipantMatch(p, botJid) || isParticipantMatch(p, botLid)) continue;
      if (isParticipantMatch(p, senderJid)) continue;

      let targetJid = '';
      if (platform === 'telegram') {
        targetJid = p.id;
      } else {
        const phoneDigits = p.phoneNumber ? jidBareNumber(p.phoneNumber) : '';
        if (phoneDigits.length >= 7) {
          targetJid = `${normalizeWaPhone(phoneDigits) || phoneDigits}@s.whatsapp.net`;
        } else if (p.id && p.id.endsWith('@s.whatsapp.net')) {
          targetJid = p.id;
        } else if (p.id) {
          targetJid = p.id;
        }
      }
      if (!targetJid) continue;

      const dedupKey = jidBareNumber(targetJid) || targetJid;
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
      targetJids.push(targetJid);
    }

    if (targetJids.length === 0) {
      await sendText(
        waJid,
        platform === 'telegram'
          ? 'Belum ada data anggota grup lain di cache Telegram (member perlu pernah kirim pesan di grup ini).'
          : 'Tidak ada anggota grup lain yang dapat dikirimi pesan.',
      );
      return 'failed';
    }

    const estSec = Math.round((targetJids.length - 1) * delaySec);
    await sendText(
      waJid,
      [
        `🚀 Memulai *Push Kontak* dari grup *${meta.subject}*`,
        `👥 Target : ${targetJids.length} anggota`,
        `⏱️ Delay  : ${delaySec} detik per pesan (estimasi ±${formatDurationLong(estSec)})`,
      ].join('\n'),
    );

    let sentOk = 0;
    let failedCount = 0;
    const delayMs = Math.round(delaySec * 1000);

    for (let i = 0; i < targetJids.length; i += 1) {
      const targetJid = targetJids[i];
      try {
        if (media) {
          if (media.kind === 'image' && sendImage) {
            await sendImage(targetJid, media.buffer, pushMessage || undefined, { skipQuote: true });
          } else if (media.kind === 'video' && sendVideo) {
            await sendVideo(targetJid, media.buffer, pushMessage || undefined, { skipQuote: true });
          } else if (media.kind === 'audio' && sendAudio) {
            await sendAudio(
              targetJid,
              media.buffer,
              media.mimetype || 'audio/mpeg',
              media.fileName || 'push-audio.mp3',
              Boolean(media.ptt),
              { skipQuote: true },
            );
            if (pushMessage && sendPlainText) {
              await new Promise((r) => setTimeout(r, 300));
              await sendPlainText(targetJid, pushMessage, { skipQuote: true });
            }
          } else if (media.kind === 'sticker' && sendSticker) {
            await sendSticker(targetJid, media.buffer, Boolean(media.isAnimated), { skipQuote: true });
            if (pushMessage && sendPlainText) {
              await new Promise((r) => setTimeout(r, 300));
              await sendPlainText(targetJid, pushMessage, { skipQuote: true });
            }
          } else {
            await sendDocument(
              targetJid,
              media.buffer,
              media.fileName || `file-${Date.now()}`,
              media.mimetype || 'application/octet-stream',
              pushMessage || undefined,
              { skipQuote: true },
            );
          }
        } else if (sendPlainText) {
          await sendPlainText(targetJid, pushMessage, { skipQuote: true });
        } else {
          await sendText(targetJid, pushMessage, undefined, { skipQuote: true });
        }
        sentOk += 1;
      } catch {
        failedCount += 1;
      }

      if (i < targetJids.length - 1) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }

    store.addLog(
      'INFO',
      'WA_PUSHKONTAK',
      `Pushkontak from ${meta.subject} (+${waPhone}): ${sentOk} sent, ${failedCount} failed (delay ${delaySec}s)`,
    );

    await sendButtons(waJid, {
      title: 'PUSH KONTAK SELESAI',
      body: [
        `┌─❖ RINGKASAN PUSH KONTAK · ${meta.subject}`,
        `│ ✅ Berhasil : ${sentOk} member`,
        `│ ❌ Gagal    : ${failedCount} member`,
        `│ ⏱️ Delay    : ${delaySec} detik/pesan`,
        '└─────────────────────',
      ].join('\n'),
      buttons: [{ id: '.menu', text: 'Menu Utama' }],
    });
    return sentOk > 0 ? 'success' : 'failed';
  }

  if (cmd === '.group' || cmd === '.gc') {
    if (!isGroup || !getGroupMetadata || !groupSettingUpdate) {
      await sendText(waJid, `Perintah .group hanya dapat digunakan di dalam grup ${platformLabel}.`);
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
      store.addLog('INFO', `${platform === 'telegram' ? 'TG' : 'WA'}_GROUP_SETTING`, `Group ${meta.subject} set to ${closeMode ? 'closed' : 'open'} by ${formatUserId(waPhone)}`);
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
      await sendText(waJid, `Perintah ${cmd} hanya dapat digunakan di dalam grup ${platformLabel}.`);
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
      if (platform === 'telegram') {
        await sendText(
          waJid,
          'Bot Telegram tidak diizinkan menambahkan user secara paksa oleh API Telegram. Gunakan *.linkgc* untuk membagikan link undangan grup.',
        );
        return 'failed';
      }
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
      if (part.startsWith('@')) {
        const matched = meta.participants.find((p) => isParticipantMatch(p, part));
        if (matched) targetJids.add(matched.id);
      }
      const cleanNum = normalizeWaPhone(part);
      if (cleanNum.length >= 5) {
        const matched = meta.participants.find(
          (p) => isParticipantMatch(p, cleanNum) || isParticipantMatch(p, `${cleanNum}@s.whatsapp.net`),
        );
        if (matched) targetJids.add(matched.id);
      }
    }

    if (targetJids.size === 0) {
      await sendText(waJid, `Tag (@user), balas pesan target, atau ketik nomor/ID target.\nContoh: ${cmd} @member`);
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
      store.addLog('INFO', `${platform === 'telegram' ? 'TG' : 'WA'}_GROUP_${action.toUpperCase()}`, `${action} ${targets.length} in ${meta.subject} by ${formatUserId(waPhone)}`);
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
      await sendText(waJid, `Perintah ${cmd} hanya dapat digunakan di dalam grup ${platformLabel}.`);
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
      const inviteUrl = /^https?:\/\//i.test(code) ? code : `https://chat.whatsapp.com/${code}`;
      await sendButtons(waJid, {
        title: cmd === '.revoke' ? 'LINK GRUP DIRESET' : 'LINK UNDANGAN GRUP',
        body: [
          `┌─❖ ${meta.subject}`,
          `│ Link : ${inviteUrl}`,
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

  if (cmd === '.ytmeta' || cmd === '.meta' || cmd === '.ytinfo') {
    const rawCandidate =
      rawText.replace(/^\.(ytmeta|meta|ytinfo)\b/i, '').trim() || quotedText?.trim() || '';
    if (!rawCandidate) {
      await sendButtons(waJid, {
        title: 'CEK METADATA & LINK AKTIF (.ytmeta)',
        body: [
          '┌─❖ METADATA YOUTUBE & TIKTOK TERBARU',
          '│ ▸ .ytmeta <link youtube/tiktok atau judul lagu>',
          '│ ▸ Mengambil judul, channel, durasi, views, tanggal upload,',
          '│   link watch + youtu.be, serta mengecek link stream aktif.',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.ytterbaru', text: 'Cari YT Terbaru' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'success';
    }

    const firstUrl = extractUrls(rawCandidate)[0] || '';
    if (firstUrl) {
      const check = validatePlatformMediaUrl(firstUrl);
      if (check.valid && check.platform === 'tiktok') {
        try {
          const tt = await resolveTikTokMedia(check.url);
          const thumbBuf = await fetchSafeImageBuffer(tt.thumbnailUrl);
          await sendButtons(waJid, {
            title: 'METADATA TIKTOK AKTIF',
            body: [
              '┌─❖ TIKTOK METADATA & LINK WORK',
              `│ Judul   : ${tt.title}`,
              `│ Pembuat : ${tt.author}`,
              `│ Provider: ${tt.provider}`,
              `│ Video   : ${tt.videoUrl ? '✅ Aktif' : '❌ Tidak ada'}`,
              `│ Audio   : ${tt.audioUrl ? '✅ Aktif' : '❌ Tidak ada'}`,
              `│ Link    : ${check.url}`,
              '└─────────────────────',
            ].join('\n'),
            imageBuffer: thumbBuf,
            buttons: [
              { id: `.tt ${check.url}`, text: 'Download Video' },
              { id: `.ttmp3 ${check.url}`, text: 'Download MP3' },
              { id: `.upload ${check.url}`, text: 'Upload Roblox' },
            ],
          });
          return 'success';
        } catch (err) {
          await sendText(
            waJid,
            `Gagal mengambil metadata TikTok: ${err instanceof Error ? err.message : 'kesalahan jaringan'}`,
          );
          return 'failed';
        }
      }
    }

    try {
      const verified = await verifyYoutubeWorkingLinks(firstUrl || rawCandidate);
      const { meta } = verified;
      const thumbBuf = await fetchSafeImageBuffer(meta.thumbnailUrl);
      const lines = [
        '┌─❖ METADATA YOUTUBE TERBARU & VERIFIKASI LINK',
        `│ Judul     : ${meta.title}`,
        `│ Channel   : ${meta.channel}`,
        `│ Durasi    : ${meta.durationText}`,
        `│ Views     : ${meta.viewsText}`,
        ...(meta.publishedText ? [`│ Diupload  : ${meta.publishedText}`] : []),
        `│ Sumber    : ${meta.metadataSource}`,
        `│ Link Full : ${verified.watchOk ? '✅' : '⚠️'} ${meta.youtubeUrl}`,
        `│ Shortlink : ${verified.watchOk ? '✅' : '⚠️'} ${meta.shortUrl}`,
        `│ Thumbnail : ${verified.thumbnailOk ? '✅' : '⚠️'} ${meta.thumbnailUrl}`,
        `│ Audio API : ${verified.streamOk ? `✅ WORK (${verified.provider || 'MP3'})` : `⚠️ ${verified.streamError || 'Tidak tersedia'}`}`,
        ...(verified.streamOk && verified.streamUrl
          ? [`│ Link MP3  : ${verified.streamUrl}`]
          : []),
        '└─────────────────────',
      ];

      await sendButtons(waJid, {
        title: 'METADATA YOUTUBE TERBARU',
        subtitle: `${meta.channel} · ${meta.durationText}`,
        body: lines.join('\n'),
        imageBuffer: thumbBuf,
        buttons: [
          { id: `.ytmp3 ${meta.youtubeUrl}`, text: 'Download MP3' },
          { id: `.ytmp4 ${meta.youtubeUrl}`, text: 'Download MP4' },
          { id: `.upload ${meta.youtubeUrl}`, text: 'Upload Roblox' },
        ],
      });
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal mengambil metadata YouTube: ${err instanceof Error ? err.message : 'kesalahan jaringan'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.ytsearch' || cmd === '.yts' || cmd === '.ytterbaru') {
    const rawQuery =
      rawText.replace(/^\.(ytsearch|yts|ytterbaru)\b/i, '').trim() || quotedText?.trim() || '';
    if (!rawQuery) {
      await sendButtons(waJid, {
        title: 'PENCARIAN YOUTUBE TERBARU (.ytsearch)',
        body: [
          '┌─❖ CARI VIDEO / LAGU YOUTUBE',
          '│ ▸ .ytsearch <kata kunci>  — Relevansi terbaik',
          '│ ▸ .ytterbaru <kata kunci> — Diurutkan paling baru rilis',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    const sortByLatest = cmd === '.ytterbaru' || /^terbaru\s+/i.test(rawQuery);
    const cleanQuery = sortByLatest && /^terbaru\s+/i.test(rawQuery)
      ? rawQuery.replace(/^terbaru\s+/i, '').trim()
      : rawQuery;

    try {
      const results = await searchYoutubeMetadataCandidates(cleanQuery, 5, {
        sortByLatest,
      });
      const lines = [
        `┌─❖ HASIL PENCARIAN YOUTUBE${sortByLatest ? ' TERBARU' : ''} (${results.length})`,
        `│ Kata Kunci: ${cleanQuery}`,
        '│',
        ...results.flatMap((r, i) => [
          `│ ${i + 1}. *${r.title}*`,
          `│    ↳ ${r.channel} · ${r.durationText} · ${r.viewsText}${r.publishedText ? ` · ${r.publishedText}` : ''}`,
          `│    ↳ ${r.shortUrl}`,
        ]),
        '└─────────────────────',
        '💡 Gunakan *.ytmp3 <link>* atau *.ytmeta <link>* untuk unduh & cek stream.',
      ];

      await sendButtons(waJid, {
        title: sortByLatest ? 'YOUTUBE TERBARU' : 'HASIL PENCARIAN YOUTUBE',
        body: lines.join('\n'),
        buttons: results[0]
          ? [
              { id: `.ytmp3 ${results[0].youtubeUrl}`, text: 'Download #1 MP3' },
              { id: `.ytmp4 ${results[0].youtubeUrl}`, text: 'Download #1 MP4' },
              { id: `.upload ${results[0].youtubeUrl}`, text: 'Upload #1' },
            ]
          : [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Pencarian YouTube gagal: ${err instanceof Error ? err.message : 'kesalahan jaringan'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.lyrics' || cmd === '.lirik') {
    const query = rawText.replace(/^\.(lyrics|lirik)\b/i, '').trim() || quotedText?.trim() || '';
    if (!query) {
      await sendButtons(waJid, {
        title: 'CARI LIRIK LAGU (.lyrics)',
        body: [
          '┌─❖ PENCARI LIRIK LAGU',
          '│ ▸ .lyrics <judul lagu atau penyanyi>',
          '│ ▸ Contoh: .lyrics Denny Caknan Kartonyono Medot Janji',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const endpoint = `https://lrclib.net/api/search?q=${encodeURIComponent(query)}`;
      const resp = await fetch(endpoint, {
        headers: { accept: 'application/json', 'user-agent': 'BAXDEV-Bot/1.0' },
        signal: controller.signal,
      });
      if (!resp.ok) {
        throw new Error(`Server lirik mengembalikan HTTP ${resp.status}`);
      }
      const items = (await resp.json()) as Array<{
        trackName?: string;
        artistName?: string;
        albumName?: string;
        plainLyrics?: string;
        syncedLyrics?: string;
      }>;
      const pick = (Array.isArray(items) ? items : []).find(
        (item) => (item.plainLyrics && item.plainLyrics.trim()) || (item.syncedLyrics && item.syncedLyrics.trim()),
      );
      if (!pick) {
        await sendText(waJid, `Lirik lagu tidak ditemukan untuk "${query}".`);
        return 'failed';
      }

      const rawLyrics = (
        pick.plainLyrics?.trim() ||
        pick.syncedLyrics?.replace(/\[\d{2}:\d{2}(?:\.\d+)?\]\s*/g, '').trim() ||
        ''
      ).slice(0, 3500);

      await sendButtons(waJid, {
        title: `${pick.trackName || query} · LIRIK`,
        subtitle: pick.artistName || 'Artis tidak diketahui',
        body: [
          `🎵 *${pick.trackName || query}*`,
          `🎤 ${pick.artistName || '-'}${pick.albumName ? ` · 💿 ${pick.albumName}` : ''}`,
          '',
          rawLyrics,
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal mencari lirik: ${err instanceof Error ? err.message : 'kesalahan jaringan'}`,
      );
      return 'failed';
    } finally {
      clearTimeout(timer);
    }
  }

  if (cmd === '.short' || cmd === '.tinyurl') {
    const candidate = rawText.replace(/^\.(short|tinyurl)\b/i, '').trim() || quotedText?.trim() || '';
    const extracted = extractUrls(candidate)[0] || candidate;
    if (!extracted || !/^https?:\/\//i.test(extracted)) {
      await sendButtons(waJid, {
        title: 'SHORTLINK URL (.short)',
        body: [
          '┌─❖ PERSINGKAT TAUTAN VIA TINYURL',
          '│ ▸ .short <https://link-panjang-anda.com/...>',
          '│ ▸ Bisa juga reply pesan berisi link dengan .short',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    let safeTarget = '';
    try {
      safeTarget = validateExternalDownloadUrl(extracted);
    } catch (err) {
      await sendText(
        waJid,
        `URL tidak valid atau tidak diizinkan: ${err instanceof Error ? err.message : 'URL ditolak'}`,
      );
      return 'failed';
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const resp = await fetch(
        `https://tinyurl.com/api-create.php?url=${encodeURIComponent(safeTarget)}`,
        { signal: controller.signal },
      );
      const shortUrl = (await resp.text()).trim();
      if (!resp.ok || !/^https?:\/\/tinyurl\.com\//i.test(shortUrl)) {
        throw new Error(`TinyURL error (HTTP ${resp.status})`);
      }

      await sendButtons(waJid, {
        title: 'SHORTLINK BERHASIL DIBUAT',
        body: [
          '┌─❖ TINYURL SHORTENER',
          `│ Link Asli : ${safeTarget}`,
          `│ Shortlink : ${shortUrl}`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal membuat shortlink: ${err instanceof Error ? err.message : 'kesalahan jaringan'}`,
      );
      return 'failed';
    } finally {
      clearTimeout(timer);
    }
  }

  if (cmd === '.tr' || cmd === '.translate') {
    const rawBody = rawText.replace(/^\.(tr|translate)\b/i, '').trim();
    const tokens = rawBody ? rawBody.split(/\s+/) : [];
    let targetLang = 'id';
    let sourceText = rawBody;

    if (tokens.length >= 1 && /^[a-z]{2}(?:-[a-z]{2})?$/i.test(tokens[0])) {
      targetLang = tokens[0].toLowerCase();
      sourceText = rawBody.slice(tokens[0].length).trim();
    }
    if (!sourceText && quotedText?.trim()) {
      sourceText = quotedText.trim();
    }

    if (!sourceText) {
      await sendButtons(waJid, {
        title: 'TERJEMAHKAN TEKS (.tr)',
        body: [
          '┌─❖ GOOGLE TRANSLATE CEPAT',
          '│ ▸ .tr <kode_bahasa> <teks>',
          '│ ▸ Contoh: .tr en Selamat pagi semua!',
          '│ ▸ Contoh default (ke Indonesia): .tr Hello world',
          '│ ▸ Atau reply pesan teks dengan: .tr id / .tr en / .tr ja',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const endpoint = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(sourceText.slice(0, 2500))}`;
      const resp = await fetch(endpoint, { signal: controller.signal });
      if (!resp.ok) {
        throw new Error(`Translate API HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as [Array<[string, string]>, unknown, string];
      const translated = Array.isArray(data?.[0])
        ? data[0].map((part) => part?.[0] || '').join('')
        : '';
      const detectedLang = typeof data?.[2] === 'string' ? data[2] : 'auto';
      if (!translated.trim()) {
        throw new Error('Hasil terjemahan kosong');
      }

      await sendButtons(waJid, {
        title: `TRANSLATE (${detectedLang.toUpperCase()} → ${targetLang.toUpperCase()})`,
        body: [
          '┌─❖ HASIL TERJEMAHAN',
          `│ Dari : ${detectedLang.toUpperCase()}`,
          `│ Ke   : ${targetLang.toUpperCase()}`,
          '└─────────────────────',
          '',
          translated.trim(),
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal menerjemahkan teks: ${err instanceof Error ? err.message : 'kesalahan jaringan'}`,
      );
      return 'failed';
    } finally {
      clearTimeout(timer);
    }
  }

  if (cmd === '.cut' || cmd === '.potong') {
    const startSec = restParts[0] ? parseTimestampToSeconds(restParts[0]) : null;
    const rawEndSec = restParts[1] ? parseTimestampToSeconds(restParts[1]) : undefined;

    if (startSec === null || (restParts[1] && rawEndSec === null)) {
      await sendButtons(waJid, {
        title: 'POTONG AUDIO / VIDEO (.cut)',
        body: [
          '┌─❖ AUDIO CUTTER FFmpeg (.cut)',
          '│ ▸ Reply audio/VN/video lalu ketik:',
          '│   • .cut 00:15 00:45  (dari detik 15 sampai 45)',
          '│   • .cut 10 35       (dari detik 10 sampai 35)',
          '│   • .cut 01:00       (dari menit 1 sampai selesai)',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }

    const endSec = rawEndSec ?? undefined;
    if (endSec !== undefined && endSec <= startSec) {
      await sendText(waJid, 'Waktu akhir harus lebih besar dari waktu mulai (contoh: .cut 00:10 00:40).');
      return 'failed';
    }

    let mediaBuf: Buffer | null = null;
    if (getAudioBuffer) mediaBuf = await getAudioBuffer();
    if (!mediaBuf && getVideoBuffer) mediaBuf = await getVideoBuffer();
    if (!mediaBuf && getShareMedia) {
      const shared = await getShareMedia();
      if (shared && (shared.kind === 'audio' || shared.kind === 'video' || shared.kind === 'document')) {
        mediaBuf = shared.buffer;
      }
    }

    if (!mediaBuf) {
      await sendText(waJid, 'Reply atau kirim audio/VN/video yang ingin dipotong dengan perintah *.cut <awal> [akhir]*.');
      return 'failed';
    }

    try {
      const trimmed = await trimAudioBuffer(mediaBuf, startSec, endSec ?? undefined, 35);
      const outName = `cut_${Math.floor(startSec)}s.mp3`;
      if (sendAudio) {
        await sendAudio(waJid, trimmed.buffer, 'audio/mpeg', outName, false);
      } else {
        await sendDocument(
          waJid,
          trimmed.buffer,
          outName,
          'audio/mpeg',
          `Audio dipotong (${restParts[0]}${restParts[1] ? ` → ${restParts[1]}` : ''}, durasi ${trimmed.durationSec}s)`,
        );
      }
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `Gagal memotong audio: ${err instanceof Error ? err.message : 'kesalahan FFmpeg'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.qr' || cmd === '.qrcode') {
    const resolvedQr = await resolveTextOrRepliedFile(rawText.replace(/^\.(qr|qrcode)\b/i, ''), 8_000);
    if (resolvedQr.binaryRejected) {
      await sendText(waJid, `❌ ${resolvedQr.binaryRejected}`);
      return 'failed';
    }
    const qrContent = resolvedQr.text;
    if (!qrContent) {
      await sendButtons(waJid, {
        title: 'GENERATOR QR CODE (.qr)',
        body: [
          '┌─❖ UBAH TEKS / LINK JADI QR CODE',
          '│ ▸ *.qr* `<link atau teks>`',
          '│ ▸ Contoh: *.qr https://create.roblox.com*',
          '│ ▸ Contoh Wi-Fi: *.qr WIFI:S:NamaWifi;T:WPA;P:katasandi;;*',
          '│ ▸ Bisa juga reply pesan teks dengan *.qr*',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }
    try {
      const pngBuf = await generateQrPngBuffer(qrContent);
      const caption = `✅ *QR Code Berhasil Dibuat*\nIsi: ${qrContent.slice(0, 120)}${qrContent.length > 120 ? '...' : ''}`;
      if (sendImage) {
        await sendImage(waJid, pngBuf, caption);
      } else {
        await sendDocument(waJid, pngBuf, 'qrcode.png', 'image/png', caption);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal membuat QR Code: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.cuaca' || cmd === '.weather') {
    const city = rawText.replace(/^\.(cuaca|weather)\b/i, '').trim() || quotedText?.trim() || '';
    if (!city) {
      await sendButtons(waJid, {
        title: 'PRAKIRAAN CUACA (.cuaca)',
        body: [
          '┌─❖ CEK CUACA REAL-TIME & 3 HARI',
          '│ ▸ *.cuaca* `<nama kota>`',
          '│ ▸ Contoh: *.cuaca Jakarta* · *.cuaca Surabaya* · *.cuaca Tokyo*',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.cuaca Jakarta', text: 'Cuaca Jakarta' },
          { id: '.cuaca Bandung', text: 'Cuaca Bandung' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'success';
    }
    try {
      const wx = await fetchWeatherForecast(city);
      const dailyLines = wx.daily.map(
        (d) => `│ • ${d.date}: ${d.conditionLabel} (${d.minC.toFixed(0)}°–${d.maxC.toFixed(0)}°C · Hujan ${d.rainProbPct}%)`,
      );
      await sendButtons(waJid, {
        title: `CUACA · ${wx.locationName.toUpperCase()}`,
        subtitle: `${wx.country} (${wx.timezone})`,
        body: [
          `┌─❖ SAAT INI: ${wx.conditionLabel}`,
          `│ 🌡️ Suhu       : *${wx.temperatureC.toFixed(1)}°C* (Terasa ${wx.feelsLikeC.toFixed(1)}°C)`,
          `│ 💧 Kelembapan : ${wx.humidityPct}%`,
          `│ 💨 Angin      : ${wx.windKmh.toFixed(1)} km/j`,
          `│ 🌧️ Curah Hujan: ${wx.precipitationMm} mm`,
          '│',
          '│ 📅 *Prakiraan Harian:*',
          ...dailyLines,
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal mengambil data cuaca: ${err instanceof Error ? err.message : 'kesalahan jaringan'}`);
      return 'failed';
    }
  }

  if (cmd === '.gempa' || cmd === '.infogempa') {
    try {
      const g = await fetchBmkgEarthquake();
      const body = [
        '┌─❖ INFO GEMPA TERKINI (BMKG)',
        `│ 📅 Waktu      : ${g.tanggal} · ${g.jam}`,
        `│ 💥 Magnitudo  : *${g.magnitude}*`,
        `│ 📏 Kedalaman  : ${g.kedalaman}`,
        `│ 📍 Wilayah    : *${g.wilayah}*`,
        `│ 🧭 Koordinat  : ${g.coordinates} (${g.lintang}, ${g.bujur})`,
        `│ 🌊 Potensi    : ${g.potensi}`,
        `│ 📳 Dirasakan  : ${g.dirasakan}`,
        '└─────────────────────',
      ].join('\n');
      if (g.shakemapBuffer && sendImage) {
        await sendImage(waJid, g.shakemapBuffer, body);
      } else {
        await sendButtons(waJid, {
          title: 'BMKG INFO GEMPA',
          body,
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal mengambil info gempa BMKG: ${err instanceof Error ? err.message : 'kesalahan jaringan'}`);
      return 'failed';
    }
  }

  if (cmd === '.kurs' || cmd === '.currency') {
    const tokens = restParts.map((t) => t.trim()).filter(Boolean);
    if (tokens.length < 2) {
      await sendButtons(waJid, {
        title: 'KONVERSI KURS MATA UANG (.kurs)',
        body: [
          '┌─❖ NILAI TUKAR REAL-TIME',
          '│ ▸ *.kurs* `<jumlah> <dari> <ke>`',
          '│ ▸ Contoh: *.kurs 100 usd idr*',
          '│ ▸ Contoh: *.kurs 500000 idr jpy*',
          '│ ▸ Tanpa jumlah (1 unit): *.kurs usd idr*',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.kurs 1 usd idr', text: '1 USD → IDR' },
          { id: '.kurs 1 sgd idr', text: '1 SGD → IDR' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'success';
    }

    let amount = 1;
    let from = tokens[0];
    let to = tokens[1] || 'IDR';
    const parsedNum = Number(tokens[0].replace(/,/g, '.'));
    if (Number.isFinite(parsedNum) && tokens.length >= 3) {
      amount = parsedNum;
      from = tokens[1];
      to = tokens[2];
    } else if (Number.isFinite(parsedNum) && tokens.length === 2) {
      amount = parsedNum;
      from = tokens[1];
      to = from.toUpperCase() === 'IDR' ? 'USD' : 'IDR';
    }

    try {
      const res = await convertCurrency(amount, from, to);
      const formattedIn = res.amount.toLocaleString('id-ID', { maximumFractionDigits: 4 });
      const formattedOut = res.converted.toLocaleString('id-ID', { maximumFractionDigits: 2 });
      const formattedRate = res.rate.toLocaleString('id-ID', { maximumFractionDigits: 6 });
      await sendButtons(waJid, {
        title: `KURS ${res.from} → ${res.to}`,
        body: [
          '┌─❖ HASIL KONVERSI MATA UANG',
          `│ 💰 Input : *${formattedIn} ${res.from}*`,
          `│ 💵 Hasil : *${formattedOut} ${res.to}*`,
          `│ 📊 Kurs  : 1 ${res.from} = ${formattedRate} ${res.to}`,
          `│ 🕒 Update: ${res.updatedAt}`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal mengonversi kurs: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.kripto' || cmd === '.crypto') {
    const coinQuery = restParts.join(' ').trim();
    if (!coinQuery) {
      await sendButtons(waJid, {
        title: 'CEK HARGA KRIPTO (.kripto)',
        body: [
          '┌─❖ HARGA CRYPTO REAL-TIME',
          '│ ▸ *.kripto* `<simbol atau nama koin>`',
          '│ ▸ Contoh: *.kripto btc* · *.kripto eth* · *.kripto sol*',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.kripto btc', text: 'Bitcoin (BTC)' },
          { id: '.kripto eth', text: 'Ethereum (ETH)' },
          { id: '.kripto sol', text: 'Solana (SOL)' },
        ],
      });
      return 'success';
    }
    try {
      const c = await fetchCryptoPrice(coinQuery);
      const chg =
        c.change24hPct === null
          ? '-'
          : `${c.change24hPct >= 0 ? '📈 +' : '📉 '}${c.change24hPct.toFixed(2)}%`;
      await sendButtons(waJid, {
        title: `${c.name.toUpperCase()} (${c.symbol})`,
        body: [
          '┌─❖ HARGA KRIPTO TERKINI',
          `│ 🪙 Aset   : *${c.name}* (${c.symbol})`,
          `│ 🇮🇩 IDR    : *Rp ${c.priceIdr.toLocaleString('id-ID', { maximumFractionDigits: 2 })}*`,
          `│ 🇺🇸 USD    : *$${c.priceUsd.toLocaleString('en-US', { maximumFractionDigits: 6 })}*`,
          `│ ⏱️ 24 Jam : ${chg}`,
          ...(c.marketCapUsd
            ? [`│ 🏦 M.Cap  : $${Math.round(c.marketCapUsd).toLocaleString('en-US')}`]
            : []),
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal mengecek harga kripto: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.convert' || cmd === '.konversi') {
    const cleanArgs = restParts.filter((t) => t.toLowerCase() !== 'ke' && t.toLowerCase() !== 'to');
    if (cleanArgs.length < 3) {
      await sendButtons(waJid, {
        title: 'KONVERTER SATUAN (.convert)',
        body: [
          '┌─❖ KONVERSI SATUAN LENGKAP',
          '│ ▸ *.convert* `<angka> <dari> <ke>`',
          '│ ▸ Panjang : km, m, cm, mm, mi, yd, ft, in',
          '│ ▸ Berat   : ton, kg, ons, g, mg, lb, oz',
          '│ ▸ Suhu    : c, f, k',
          '│ ▸ Data    : tb, gb, mb, kb, b',
          '│ ▸ Lainnya : kmh/mph/ms/knot · l/ml/gal · jam/menit/detik',
          '│ ▸ Contoh  : *.convert 36.5 c f* · *.convert 5 gb mb*',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }
    const num = Number(cleanArgs[0].replace(/,/g, '.'));
    try {
      const res = convertUnit(num, cleanArgs[1], cleanArgs[2]);
      const formattedResult = Number.isInteger(res.result)
        ? String(res.result)
        : res.result.toLocaleString('id-ID', { maximumFractionDigits: 6 });
      await sendButtons(waJid, {
        title: `KONVERSI ${res.category.toUpperCase()}`,
        body: [
          '┌─❖ HASIL KONVERSI SATUAN',
          `│ Kategori : ${res.category}`,
          `│ Hasil    : *${res.value} ${res.from}* = *${formattedResult} ${res.to}*`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Konversi gagal: ${err instanceof Error ? err.message : 'satuan tidak cocok'}`);
      return 'failed';
    }
  }

  if (cmd === '.wiki' || cmd === '.wikipedia') {
    const query = rawText.replace(/^\.(wiki|wikipedia)\b/i, '').trim() || quotedText?.trim() || '';
    if (!query) {
      await sendButtons(waJid, {
        title: 'WIKIPEDIA CEPAT (.wiki)',
        body: [
          '┌─❖ CARI RINGKASAN WIKIPEDIA',
          '│ ▸ *.wiki* `<topik / tokoh / istilah>`',
          '│ ▸ Contoh: *.wiki Borobudur* · *.wiki Fotosintesis*',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }
    try {
      const wiki = await fetchWikipediaSummary(query);
      await sendButtons(waJid, {
        title: `WIKIPEDIA (${wiki.lang.toUpperCase()})`,
        subtitle: wiki.title,
        body: [
          `📚 *${wiki.title}*${wiki.description ? ` — _${wiki.description}_` : ''}`,
          '',
          wiki.extract.slice(0, 2600),
          '',
          `🔗 ${wiki.url}`,
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Pencarian Wikipedia gagal: ${err instanceof Error ? err.message : 'tidak ditemukan'}`);
      return 'failed';
    }
  }

  if (cmd === '.unshort' || cmd === '.ceklink') {
    const candidate = rawText.replace(/^\.(unshort|ceklink)\b/i, '').trim() || quotedText?.trim() || '';
    const targetUrl = extractUrls(candidate)[0] || candidate;
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
      await sendButtons(waJid, {
        title: 'LACAK TUJUAN LINK (.unshort)',
        body: [
          '┌─❖ INSPEKTUR REDIRECT SHORTLINK',
          '│ ▸ *.unshort* `<https://bit.ly/...>`',
          '│ ▸ Bisa juga reply pesan berisi link mencurigakan.',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }
    try {
      const traced = await traceShortLink(targetUrl);
      const hopLines = traced.hops.map((h, i) => `│ ${i + 1}. [${h.status}] ${h.url}`);
      await sendButtons(waJid, {
        title: 'HASIL PELACAKAN LINK',
        body: [
          '┌─❖ INSPEKSI URL AMAN',
          `│ Tujuan Akhir : *${traced.finalUrl}*`,
          `│ Status HTTP  : ${traced.finalStatus}`,
          ...(traced.title ? [`│ Judul Situs  : ${traced.title}`] : []),
          `│ Rute (${traced.hops.length} hop):`,
          ...hopLines,
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal melacak link: ${err instanceof Error ? err.message : 'URL ditolak/timeout'}`);
      return 'failed';
    }
  }

  if (cmd === '.cekweb' || cmd === '.dns') {
    const domainInput = rawText.replace(/^\.(cekweb|dns)\b/i, '').trim() || quotedText?.trim() || '';
    if (!domainInput) {
      await sendButtons(waJid, {
        title: 'CEK DNS & STATUS WEB (.cekweb)',
        body: [
          '┌─❖ DIAGNOSTIK DOMAIN & HTTPS',
          '│ ▸ *.cekweb* `<domain>`',
          '│ ▸ Contoh: *.cekweb google.com* · *.cekweb roblox.com*',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }
    try {
      const info = await checkDomainDnsAndHttp(domainInput);
      await sendButtons(waJid, {
        title: `DNS & WEB · ${info.domain.toUpperCase()}`,
        body: [
          '┌─❖ HASIL PEMERIKSAAN DOMAIN',
          `│ 🌐 Domain  : *${info.domain}*`,
          `│ 🔒 HTTPS   : ${info.httpStatus !== null ? `Online (HTTP ${info.httpStatus} · ${info.latencyMs}ms)` : 'Tidak merespons / Timeout'}`,
          `│ 🔢 IPv4    : ${info.ipv4.length ? info.ipv4.join(', ') : '-'}`,
          `│ 🧬 IPv6    : ${info.ipv6.length ? info.ipv6.join(', ') : '-'}`,
          `│ 📧 MX Mail : ${info.mx.length ? info.mx.join(', ') : '-'}`,
          `│ 🧭 NS      : ${info.ns.length ? info.ns.join(', ') : '-'}`,
          `│ 📝 TXT Rec : ${info.txtCount} record`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal memeriksa domain: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.kompres' || cmd === '.compress') {
    let imgBuf: Buffer | null = getImageBuffer ? await getImageBuffer() : null;
    if (!imgBuf && getShareMedia) {
      const shared = await getShareMedia();
      if (shared && (shared.kind === 'image' || shared.kind === 'document')) imgBuf = shared.buffer;
    }
    if (!imgBuf) {
      await sendText(
        waJid,
        'Kirim atau reply foto dengan caption *.kompres* [kualitas 10-95 atau target KB, misal: *.kompres 100kb*].',
      );
      return 'failed';
    }
    try {
      const res = await compressImageBuffer(imgBuf, restParts[0]);
      const savedPct = Math.max(0, Math.round((1 - res.afterBytes / res.beforeBytes) * 100));
      const caption = `✅ *Foto Dikompres*\nSebelum: ${(res.beforeBytes / 1024).toFixed(1)} KB → Sesudah: *${(res.afterBytes / 1024).toFixed(1)} KB* (Hemat ${savedPct}% · Q${res.qualityUsed})`;
      if (sendImage) {
        await sendImage(waJid, res.buffer, caption);
      } else {
        await sendDocument(waJid, res.buffer, 'compressed.jpg', 'image/jpeg', caption);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal mengompres gambar: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.blur' || cmd === '.bw' || cmd === '.grayscale' || cmd === '.rotate' || cmd === '.putar' || cmd === '.flip') {
    let imgBuf: Buffer | null = getImageBuffer ? await getImageBuffer() : null;
    if (!imgBuf && getShareMedia) {
      const shared = await getShareMedia();
      if (shared && (shared.kind === 'image' || shared.kind === 'document')) imgBuf = shared.buffer;
    }
    if (!imgBuf) {
      await sendText(
        waJid,
        `Kirim atau reply foto dengan *${cmd}*${cmd === '.blur' ? ' [tingkat 2-40]' : cmd === '.rotate' || cmd === '.putar' ? ' [90|180|270]' : cmd === '.flip' ? ' [h|v]' : ''}.`,
      );
      return 'failed';
    }
    const op =
      cmd === '.blur'
        ? 'blur'
        : cmd === '.bw' || cmd === '.grayscale'
          ? 'bw'
          : cmd === '.rotate' || cmd === '.putar'
            ? 'rotate'
            : 'flip';
    try {
      const out = await editImageBuffer(imgBuf, op, restParts[0]);
      const labelMap = {
        blur: 'Efek Blur',
        bw: 'Hitam Putih (Grayscale)',
        rotate: `Diputar ${[90, 180, 270, -90].includes(Number(restParts[0])) ? restParts[0] : '90'}°`,
        flip: /^(v|vertikal|vertical|atas|bawah)$/i.test(restParts[0] || '') ? 'Flip Vertikal' : 'Mirror Horizontal',
      };
      if (sendImage) {
        await sendImage(waJid, out, `✅ *${labelMap[op]}*`);
      } else {
        await sendDocument(waJid, out, `edited_${op}.png`, 'image/png', `✅ ${labelMap[op]}`);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal memproses gambar: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.kompresvid' || cmd === '.compressvid') {
    let vidBuf: Buffer | null = getVideoBuffer ? await getVideoBuffer() : null;
    if (!vidBuf && getShareMedia) {
      const shared = await getShareMedia();
      if (shared && (shared.kind === 'video' || shared.kind === 'document')) vidBuf = shared.buffer;
    }
    if (!vidBuf) {
      await sendText(waJid, 'Kirim atau reply video dengan caption *.kompresvid* untuk memperkecil ukuran file.');
      return 'failed';
    }
    const waitKey = await sendText(waJid, '⏳ Mengompres video dengan FFmpeg (maks 720p)...');
    try {
      const crf = restParts[0] ? Number.parseInt(restParts[0], 10) || 30 : 30;
      const res = await compressVideoBuffer(vidBuf, crf);
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      const savedPct = Math.max(0, Math.round((1 - res.afterBytes / res.beforeBytes) * 100));
      const caption = `✅ *Video Dikompres*\nSebelum: ${(res.beforeBytes / (1024 * 1024)).toFixed(2)} MB → Sesudah: *${(res.afterBytes / (1024 * 1024)).toFixed(2)} MB* (Hemat ${savedPct}%)`;
      if (sendVideo) {
        await sendVideo(waJid, res.buffer, caption);
      } else {
        await sendDocument(waJid, res.buffer, 'compressed.mp4', 'video/mp4', caption);
      }
      return 'success';
    } catch (err) {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      await sendText(waJid, `Gagal mengompres video: ${err instanceof Error ? err.message : 'error FFmpeg'}`);
      return 'failed';
    }
  }

  if (cmd === '.mutevid' || cmd === '.nosound') {
    let vidBuf: Buffer | null = getVideoBuffer ? await getVideoBuffer() : null;
    if (!vidBuf && getShareMedia) {
      const shared = await getShareMedia();
      if (shared && (shared.kind === 'video' || shared.kind === 'document')) vidBuf = shared.buffer;
    }
    if (!vidBuf) {
      await sendText(waJid, 'Kirim atau reply video dengan caption *.mutevid* untuk menghapus suaranya.');
      return 'failed';
    }
    try {
      const mutedBuf = await muteVideoBuffer(vidBuf);
      if (sendVideo) {
        await sendVideo(waJid, mutedBuf, '🔇 Audio video berhasil dihapus.');
      } else {
        await sendDocument(waJid, mutedBuf, 'muted.mp4', 'video/mp4', '🔇 Audio video berhasil dihapus.');
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal membisukan video: ${err instanceof Error ? err.message : 'error FFmpeg'}`);
      return 'failed';
    }
  }

  if (cmd === '.fotolive' || cmd === '.livephoto' || cmd === '.livepic' || cmd === '.tofotolive') {
    if (!sendLivePhoto) {
      await sendText(
        waJid,
        '⚠️ Fitur *Foto Live (.fotolive)* menggunakan format Motion Photo native WhatsApp dan hanya tersedia di bot WhatsApp.',
      );
      return 'failed';
    }

    let vidBuf: Buffer | null = getVideoBuffer ? await getVideoBuffer() : null;
    if (!vidBuf && getShareMedia) {
      const shared = await getShareMedia();
      if (shared && (shared.kind === 'video' || shared.kind === 'document')) {
        vidBuf = shared.buffer;
      }
    }

    if (!vidBuf || vidBuf.length === 0) {
      await sendText(
        waJid,
        `⚠️ Kirim atau balas video dengan caption *${cmd}*`,
      );
      return 'failed';
    }

    const waitKey = await sendText(waJid, '⏳ Memproses video menjadi Foto Live...');
    try {
      const payload = await buildFotoLivePayload(vidBuf);
      const optionalCaption = restParts.join(' ').trim() || undefined;
      await sendLivePhoto(waJid, payload, optionalCaption);
      store.addLog(
        'INFO',
        'WA_FOTOLIVE',
        `Sent Foto Live (${payload.width || '?'}x${payload.height || '?'}, ${payload.durationSec.toFixed(1)}s) to +${waPhone}`,
      );
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `❌ Terjadi kesalahan saat memproses Foto Live:\n\n_${err instanceof Error ? err.message : 'error FFmpeg'}_`,
      );
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.mediainfo' || cmd === '.imginfo') {
    let targetBuf: Buffer | null = null;
    let kind: 'image' | 'video' | 'audio' | 'sticker' | 'document' = 'document';

    if (getImageBuffer) {
      targetBuf = await getImageBuffer();
      if (targetBuf) kind = 'image';
    }
    if (!targetBuf && getVideoBuffer) {
      targetBuf = await getVideoBuffer();
      if (targetBuf) kind = 'video';
    }
    if (!targetBuf && getAudioBuffer) {
      targetBuf = await getAudioBuffer();
      if (targetBuf) kind = 'audio';
    }
    if (!targetBuf && getStickerBuffer) {
      targetBuf = await getStickerBuffer();
      if (targetBuf) kind = 'sticker';
    }
    if (!targetBuf && getShareMedia) {
      const shared = await getShareMedia();
      if (shared) {
        targetBuf = shared.buffer;
        kind = shared.kind;
      }
    }

    if (!targetBuf) {
      await sendText(waJid, 'Reply foto, video, audio, stiker, atau dokumen lalu ketik *.mediainfo*.');
      return 'failed';
    }

    try {
      const detailLines = await inspectMediaBuffer(targetBuf, kind);
      await sendButtons(waJid, {
        title: 'DETAIL MEDIA (.mediainfo)',
        body: ['┌─❖ INFORMASI FILE MEDIA', ...detailLines, '└─────────────────────'].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal membaca info media: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.remind' || cmd === '.ingatkan' || cmd === '.listremind' || cmd === '.delremind') {
    const remindStore = ((globalThis as Record<string, unknown>).__baxdevReminders ??= new Map<
      string,
      Array<{
        id: string;
        waPhone: string;
        waJid: string;
        message: string;
        dueAt: number;
        timer: NodeJS.Timeout;
      }>
    >()) as Map<
      string,
      Array<{
        id: string;
        waPhone: string;
        waJid: string;
        message: string;
        dueAt: number;
        timer: NodeJS.Timeout;
      }>
    >;

    const userReminders = remindStore.get(waPhone) || [];

    if (cmd === '.listremind') {
      if (userReminders.length === 0) {
        await sendText(waJid, 'Anda tidak memiliki pengingat aktif saat ini. Buat dengan: *.remind 15m Cek cucian*');
        return 'success';
      }
      const lines = userReminders.map((r, i) => {
        const leftMin = Math.max(1, Math.ceil((r.dueAt - Date.now()) / 60_000));
        return `│ ${i + 1}. [${r.id}] *${r.message}* (~${leftMin} menit lagi)`;
      });
      await sendButtons(waJid, {
        title: 'DAFTAR PENGINGAT AKTIF',
        body: [
          '┌─❖ PENGINGAT ANDA',
          ...lines,
          '│',
          '│ ▸ Hapus pengingat: *.delremind <id/all>*',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.delremind all', text: 'Hapus Semua' }],
      });
      return 'success';
    }

    if (cmd === '.delremind') {
      const targetId = (restParts[0] || '').trim().toLowerCase();
      if (!targetId) {
        await sendText(waJid, 'Format: *.delremind <id>* atau *.delremind all* (lihat ID lewat *.listremind*).');
        return 'failed';
      }
      if (targetId === 'all' || targetId === 'semua') {
        const count = userReminders.length;
        for (const r of userReminders) clearTimeout(r.timer);
        remindStore.delete(waPhone);
        await sendText(waJid, `🗑️ Menghapus *${count}* pengingat aktif Anda.`);
        return 'success';
      }
      const idx = userReminders.findIndex((r) => r.id.toLowerCase() === targetId);
      if (idx < 0) {
        await sendText(waJid, `ID pengingat "${targetId}" tidak ditemukan. Cek *.listremind*.`);
        return 'failed';
      }
      const [removed] = userReminders.splice(idx, 1);
      clearTimeout(removed.timer);
      if (userReminders.length === 0) remindStore.delete(waPhone);
      await sendText(waJid, `🗑️ Pengingat *${removed.message}* (${removed.id}) dibatalkan.`);
      return 'success';
    }

    const durationExpr = restParts[0] || '';
    const msgBody = restParts.slice(1).join(' ').trim() || quotedText?.trim() || '';
    const ms = parseDurationMs(durationExpr);
    if (!ms || !msgBody) {
      await sendButtons(waJid, {
        title: 'PENGINGAT TIMER (.remind)',
        body: [
          '┌─❖ ATUR PENGINGAT OTOMATIS',
          '│ ▸ *.remind* `<durasi> <pesan>`',
          '│ ▸ Durasi : 30s (detik), 10m (menit), 2h (jam), 1h30m (maks 24 jam)',
          '│ ▸ Contoh : *.remind 15m Angkat jemuran!*',
          '│ ▸ Kelola : *.listremind* · *.delremind <id/all>*',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.listremind', text: 'Daftar Pengingat' }],
      });
      return 'success';
    }

    if (userReminders.length >= 5) {
      await sendText(waJid, 'Maksimal 5 pengingat aktif per user. Hapus dulu lewat *.delremind all*.');
      return 'failed';
    }

    const remindId = crypto.randomBytes(2).toString('hex');
    const dueAt = Date.now() + ms;
    const mentionTag = senderJid || (platform === 'whatsapp' ? `${waPhone}@s.whatsapp.net` : '');
    const displayUser = senderName || formatUserId(waPhone);

    const timer = setTimeout(() => {
      const list = remindStore.get(waPhone) || [];
      const nextList = list.filter((r) => r.id !== remindId);
      if (nextList.length > 0) remindStore.set(waPhone, nextList);
      else remindStore.delete(waPhone);

      const alertText = [
        `⏰ *PENGINGAT WAKTU HABIS!*`,
        `👤 Untuk : ${platform === 'whatsapp' && waPhone ? `@${waPhone}` : displayUser}`,
        `📝 Pesan : *${msgBody}*`,
      ].join('\n');

      if (sendHidetag && isGroup && mentionTag) {
        void sendHidetag(waJid, alertText, [mentionTag]).catch(() =>
          sendText(waJid, alertText).catch(() => {}),
        );
      } else {
        void sendText(waJid, alertText).catch(() => {});
      }
    }, ms);
    if (typeof timer.unref === 'function') timer.unref();

    userReminders.push({
      id: remindId,
      waPhone,
      waJid,
      message: msgBody.slice(0, 300),
      dueAt,
      timer,
    });
    remindStore.set(waPhone, userReminders);

    const mins = Math.floor(ms / 60_000);
    const secs = Math.round((ms % 60_000) / 1000);
    const label = mins >= 60 ? `${(ms / 3_600_000).toFixed(1)} jam` : mins > 0 ? `${mins} menit${secs ? ` ${secs} detik` : ''}` : `${secs} detik`;
    await sendButtons(waJid, {
      title: 'PENGINGAT DIJADWALKAN',
      body: [
        `⏰ Pengingat diset untuk *${label}* ke depan`,
        `🆔 ID    : ${remindId}`,
        `📝 Pesan : *${msgBody.slice(0, 300)}*`,
      ].join('\n'),
      buttons: [
        { id: '.listremind', text: 'Lihat Pengingat' },
        { id: `.delremind ${remindId}`, text: 'Batalkan' },
      ],
    });
    return 'success';
  }

  if (cmd === '.pass' || cmd === '.password') {
    const reqLen = restParts[0] ? Number.parseInt(restParts[0], 10) : 16;
    const len = Number.isFinite(reqLen) ? Math.min(64, Math.max(8, reqLen)) : 16;
    const pw = generateSecurePassword(len);
    await sendText(
      waJid,
      `🔐 *Password Acak (${len} karakter)*\n\n\`${pw}\`\n\n_Dibuat secara lokal menggunakan crypto.randomInt._`,
    );
    return 'success';
  }

  if (cmd === '.base64') {
    const mode = (restParts[0] || '').toLowerCase();
    const resolvedB64 = await resolveTextOrRepliedFile(rawText.replace(/^\.base64\s+\S+\s*/i, ''), 80_000);
    if (resolvedB64.binaryRejected) {
      await sendText(waJid, `❌ ${resolvedB64.binaryRejected}`);
      return 'failed';
    }
    const payload = resolvedB64.text;
    if (!['enc', 'encode', 'dec', 'decode'].includes(mode) || !payload) {
      await sendButtons(waJid, {
        title: 'BASE64 ENCODER / DECODER (.base64)',
        body: [
          '┌─❖ KONVERSI TEKS BASE64',
          '│ ▸ *.base64 enc* `<teks>` — Encode ke Base64',
          '│ ▸ *.base64 dec* `<base64>` — Decode ke teks asli',
          '│ ▸ Bisa reply pesan teks atau file *.txt*',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }
    try {
      const isEncode = mode === 'enc' || mode === 'encode';
      const output = isEncode
        ? Buffer.from(payload, 'utf8').toString('base64')
        : Buffer.from(payload, 'base64').toString('utf8');
      await sendText(
        waJid,
        `🧩 *Base64 ${isEncode ? 'Encode' : 'Decode'}*\n\n${output.slice(0, 3500)}`,
      );
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal memproses Base64: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.hash') {
    const rawAlg = (restParts[0] || '').toLowerCase();
    const validAlgs = ['md5', 'sha1', 'sha256', 'sha512'] as const;
    const hasAlg = (validAlgs as readonly string[]).includes(rawAlg);
    const alg = (hasAlg ? rawAlg : 'sha256') as 'md5' | 'sha1' | 'sha256' | 'sha512';
    const inlineHashText = hasAlg
      ? rawText.replace(/^\.hash\s+\S+\s*/i, '').trim()
      : rawText.replace(/^\.hash\b/i, '').trim();

    if (!inlineHashText) {
      const shared = await readSharedMediaOnce();
      if (shared && shared.buffer.length > 0) {
        const digest = crypto.createHash(alg).update(shared.buffer).digest('hex');
        const sizeKb = (shared.buffer.length / 1024).toFixed(1);
        await sendText(
          waJid,
          `🔑 *${alg.toUpperCase()} File Hash*\n📄 File: *${shared.fileName || shared.kind}* (${sizeKb} KB)\n\n\`${digest}\``,
        );
        return 'success';
      }
    }

    const textInput = inlineHashText || quotedText?.trim() || '';
    if (!textInput) {
      await sendButtons(waJid, {
        title: 'HASH GENERATOR (.hash)',
        body: [
          '┌─❖ HITUNG HASH TEKS / FILE',
          '│ ▸ *.hash* `[md5|sha1|sha256|sha512] <teks>`',
          '│ ▸ Reply file apa saja dengan *.hash [sha256]* untuk cek checksum!',
          '│ ▸ Contoh: *.hash sha256 Halo Dunia*',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }
    const digest = hashText(alg, textInput);
    await sendText(waJid, `🔑 *${alg.toUpperCase()} Hash*\n\n\`${digest}\``);
    return 'success';
  }

  if (cmd === '.pilih' || cmd === '.choose') {
    const body = rawText.replace(/^\.(pilih|choose)\b/i, '').trim();
    const options = body
      .split(/[|\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (options.length < 2) {
      await sendText(
        waJid,
        'Format: *.pilih opsi1 | opsi2 | opsi3*\nContoh: *.pilih Bakso | Mie Ayam | Nasi Goreng*',
      );
      return 'failed';
    }
    const picked = options[crypto.randomInt(options.length)];
    await sendButtons(waJid, {
      title: 'PEMILIH ACAK (.pilih)',
      body: `🎲 Dari *${options.length}* pilihan (${options.slice(0, 6).join(', ')}):\n\n✨ Pilihan jatuh pada: *${picked}*`,
      buttons: [{ id: rawText, text: 'Acak Lagi' }],
    });
    return 'success';
  }

  if (cmd === '.roll' || cmd === '.dadu') {
    const sidesRaw = restParts[0] ? Number.parseInt(restParts[0], 10) : 6;
    const sides = Number.isFinite(sidesRaw) && sidesRaw >= 2 && sidesRaw <= 10_000 ? sidesRaw : 6;
    const result = crypto.randomInt(1, sides + 1);
    await sendButtons(waJid, {
      title: `LEMPAR DADU (1–${sides})`,
      body: `🎲 Hasil lemparan Anda: *${result}*`,
      buttons: [{ id: `${cmd} ${sides}`, text: 'Lempar Lagi' }],
    });
    return 'success';
  }

  // ==================== GAMES HUB ====================

  if (cmd === '.game' || cmd === '.games') {
    const profile = getOrCreatePlayer(waPhone, senderName || formatUserId(waPhone));
    await sendButtons(waJid, {
      title: 'BAXDEV GAME HUB',
      subtitle: `Saldo: ${profile.coins} Koin · Menang: ${profile.wins}x`,
      body: [
        '╭─「 *KUIS & TEBAK-TEBAKAN* 」',
        '│ ▸ *.susunkata* — Susun huruf acak (+120 Koin)',
        '│ ▸ *.tebakkata* · *.tekateki* — Tebak kata & teka-teki',
        '│ ▸ *.caklontong* — Kuis logika kocak (+150 Koin)',
        '│ ▸ *.tebakbendera* · *.tebakemoji* — Tebak negara & emoji',
        '│ ▸ *.family100* — Survei multi-jawaban bareng grup',
        '│ ▸ *.math* `[easy|medium|hard]` — Hitung cepat',
        '│ ▸ *.trivia* — Kuis pengetahuan pilihan ganda',
        '│ ▸ *.hangman* — Tebak kata per huruf · *.tebakangka*',
        '│ ▸ *.hint* / *.clue* · *.nyerah* — Bantuan / menyerah',
        '╰────────────────────',
        '',
        '╭─「 *ARCADE, PVP & EKONOMI* 」',
        '│ ▸ *.ttt* `[@tag]` — Tic-Tac-Toe 3x3 (vs Bot / PvP)',
        '│ ▸ *.suit* `<batu|gunting|kertas>` atau `[@tag]`',
        '│ ▸ *.bj* `[taruhan]` — Kartu Blackjack 21 (`.hit`/`.stand`)',
        '│ ▸ *.slot* `[taruhan]` · *.cf* `<head|tail> [taruhan]`',
        '│ ▸ *.daily* · *.dompet* · *.transfer @tag jml* · *.topgame*',
        '╰────────────────────',
      ].join('\n'),
      listButton: {
        title: 'Pilih Game Sekarang',
        sections: [
          {
            title: 'MULAI GAME CEPAT',
            rows: [
              { id: '.susunkata', title: 'Susun Kata', description: 'Susun huruf acak jadi kata benar' },
              { id: '.caklontong', title: 'Kuis Cak Lontong', description: 'Teka-teki kocak berhadiah 150 Koin' },
              { id: '.tebakbendera', title: 'Tebak Bendera', description: 'Tebak negara dari bendera dunia' },
              { id: '.family100', title: 'Family 100', description: 'Tebak 6 jawaban populer bersama' },
              { id: '.trivia', title: 'Trivia Quiz', description: 'Kuis pilihan ganda A/B/C/D' },
              { id: '.hangman', title: 'Hangman', description: 'Tebak kata huruf demi huruf' },
              { id: '.ttt', title: 'Tic-Tac-Toe vs Bot', description: 'Main papan 3x3 lawan AI' },
              { id: '.bj 100', title: 'Blackjack (100 Koin)', description: 'Main kartu 21 lawan dealer' },
              { id: '.slot 50', title: 'Spin Slot (50 Koin)', description: 'Menangkan jackpot hingga 10x!' },
              { id: '.daily', title: 'Klaim Daily Bonus', description: 'Ambil koin gratis harianmu' },
            ],
          },
        ],
      },
      buttons: [
        { id: '.daily', text: 'Klaim Daily' },
        { id: '.dompet', text: 'Dompet Saya' },
        { id: '.topgame', text: 'Leaderboard' },
      ],
    });
    return 'success';
  }

  if (cmd === '.susunkata') {
    const s = startSusunKata(waJid);
    await sendButtons(waJid, {
      title: 'SUSUN KATA',
      body: s.promptText,
      buttons: [
        { id: '.hint', text: 'Hint' },
        { id: '.nyerah', text: 'Nyerah' },
      ],
    });
    return 'success';
  }

  if (cmd === '.tebakkata' || cmd === '.tekateki') {
    const s = startTebakKata(waJid, cmd === '.tekateki' ? 'tekateki' : 'tebakkata');
    await sendButtons(waJid, {
      title: cmd === '.tekateki' ? 'TEKA-TEKI' : 'TEBAK KATA',
      body: s.promptText,
      buttons: [
        { id: '.hint', text: 'Hint' },
        { id: '.nyerah', text: 'Nyerah' },
      ],
    });
    return 'success';
  }

  if (cmd === '.caklontong') {
    const s = startCakLontong(waJid);
    await sendButtons(waJid, {
      title: 'CAK LONTONG',
      body: s.promptText,
      buttons: [
        { id: '.hint', text: 'Hint' },
        { id: '.nyerah', text: 'Nyerah' },
      ],
    });
    return 'success';
  }

  if (cmd === '.tebakbendera') {
    const s = startTebakBendera(waJid);
    await sendButtons(waJid, {
      title: 'TEBAK BENDERA',
      body: s.promptText,
      buttons: [
        { id: '.hint', text: 'Hint' },
        { id: '.nyerah', text: 'Nyerah' },
      ],
    });
    return 'success';
  }

  if (cmd === '.tebakemoji') {
    const s = startTebakEmoji(waJid);
    await sendButtons(waJid, {
      title: 'TEBAK EMOJI',
      body: s.promptText,
      buttons: [
        { id: '.hint', text: 'Hint' },
        { id: '.nyerah', text: 'Nyerah' },
      ],
    });
    return 'success';
  }

  if (cmd === '.family100' || cmd === '.f100') {
    const f = startFamily100(waJid);
    await sendButtons(waJid, {
      title: 'FAMILY 100',
      body: f.message,
      buttons: [
        { id: '.hint', text: 'Hint' },
        { id: '.nyerah', text: 'Nyerah' },
      ],
    });
    return 'success';
  }

  if (cmd === '.math' || cmd === '.hitungcepat') {
    const s = startMathQuiz(waJid, restParts[0]);
    await sendButtons(waJid, {
      title: 'HITUNG CEPAT',
      body: s.promptText,
      buttons: [{ id: '.nyerah', text: 'Nyerah' }],
    });
    return 'success';
  }

  if (cmd === '.trivia') {
    const s = await startTriviaQuiz(waJid);
    await sendButtons(waJid, {
      title: 'TRIVIA QUIZ',
      body: s.promptText,
      buttons: [
        { id: 'A', text: 'A' },
        { id: 'B', text: 'B' },
        { id: 'C', text: 'C' },
      ],
    });
    return 'success';
  }

  if (cmd === '.hangman') {
    const h = startHangman(waJid);
    await sendButtons(waJid, {
      title: 'HANGMAN',
      body: h.message,
      buttons: [
        { id: '.hint', text: 'Buka 1 Huruf' },
        { id: '.nyerah', text: 'Nyerah' },
      ],
    });
    return 'success';
  }

  if (cmd === '.huruf') {
    const ch = (restParts[0] || '').trim();
    if (!ch) {
      await sendText(waJid, 'Format: *.huruf <a-z>* atau langsung kirim 1 huruf di chat.');
      return 'failed';
    }
    const r = submitGameReply(waJid, waPhone, senderName || formatUserId(waPhone), ch);
    await sendText(
      waJid,
      r.matched && r.replyText
        ? r.replyText
        : 'Belum ada game Hangman aktif. Mulai lewat *.hangman*',
    );
    return r.matched ? 'success' : 'failed';
  }

  if (cmd === '.tebakangka') {
    const s = startTebakAngka(waJid);
    await sendButtons(waJid, {
      title: 'TEBAK ANGKA (1–100)',
      body: s.promptText,
      buttons: [
        { id: '.hint', text: 'Hint' },
        { id: '.nyerah', text: 'Nyerah' },
      ],
    });
    return 'success';
  }

  if (cmd === '.jawab') {
    const ans = rawText.replace(/^\.jawab\b/i, '').trim();
    if (!ans) {
      await sendText(waJid, 'Format: *.jawab <jawaban>* (atau ketik jawaban langsung di chat).');
      return 'failed';
    }
    const res = submitGameReply(waJid, waPhone, senderName || formatUserId(waPhone), ans);
    if (res.matched && res.replyText) {
      await sendText(waJid, res.replyText);
      return 'success';
    }
    await sendText(waJid, '❌ Jawaban kurang tepat atau belum ada game kuis yang aktif di chat ini.');
    return 'failed';
  }

  if (cmd === '.hint' || cmd === '.clue') {
    const hintText = getActiveQuizHint(waJid);
    if (!hintText) {
      await sendText(waJid, 'Tidak ada kuis aktif yang membutuhkan hint di chat ini.');
      return 'failed';
    }
    await sendText(waJid, hintText);
    return 'success';
  }

  if (cmd === '.nyerah' || cmd === '.skipgame') {
    const gaveUp = giveUpActiveGame(waJid);
    if (!gaveUp) {
      await sendText(waJid, 'Tidak ada game kuis aktif di chat ini.');
      return 'failed';
    }
    await sendText(waJid, gaveUp);
    return 'success';
  }

  if (cmd === '.suit' || cmd === '.rps') {
    const targetMention = mentionedJids[0];
    if (targetMention) {
      const targetNum = jidBareNumber(targetMention);
      const betVal = Number.parseInt(restParts.find((x) => /^\d+$/.test(x)) || '50', 10) || 50;
      const msgOut = createSuitDuel(
        waJid,
        waPhone,
        senderName || formatUserId(waPhone),
        targetNum,
        betVal,
      );
      await sendButtons(waJid, {
        title: 'DUEL SUIT PVP',
        body: msgOut,
        buttons: [
          { id: 'batu', text: '🪨 Batu' },
          { id: 'gunting', text: '✂️ Gunting' },
          { id: 'kertas', text: '📄 Kertas' },
        ],
      });
      return 'success';
    }
    const choice = restParts[0] || '';
    const betVal = Number.parseInt(restParts[1] || '0', 10) || 0;
    const out = playSuitBot(waPhone, senderName || formatUserId(waPhone), choice, betVal);
    await sendButtons(waJid, {
      title: 'SUIT vs BOT',
      body: out,
      buttons: [
        { id: '.suit batu', text: '🪨 Batu' },
        { id: '.suit gunting', text: '✂️ Gunting' },
        { id: '.suit kertas', text: '📄 Kertas' },
      ],
    });
    return 'success';
  }

  if (cmd === '.ttt' || cmd === '.tictactoe') {
    const arg0 = (restParts[0] || '').trim();
    if (/^[1-9]$/.test(arg0)) {
      const moveText = makeTttMove(waJid, waPhone, Number(arg0));
      await sendText(waJid, moveText);
      return 'success';
    }
    const opponentJid = mentionedJids[0] || quotedParticipant;
    const opponentId = opponentJid ? jidBareNumber(opponentJid) : undefined;
    const opponentName = quotedSenderName || (opponentId ? `+${opponentId}` : undefined);
    const startText = startTttGame(
      waJid,
      waPhone,
      senderName || formatUserId(waPhone),
      opponentId,
      opponentName,
    );
    await sendText(waJid, startText);
    return 'success';
  }

  if (cmd === '.bj' || cmd === '.blackjack') {
    const out = startBlackjack(waJid, waPhone, senderName || formatUserId(waPhone), restParts[0]);
    await sendButtons(waJid, {
      title: 'BLACKJACK 21',
      body: out,
      buttons: [
        { id: '.hit', text: 'Hit (+Kartu)' },
        { id: '.stand', text: 'Stand (Tahan)' },
        { id: '.double', text: 'Double' },
      ],
    });
    return 'success';
  }

  if (cmd === '.hit' || cmd === '.stand' || cmd === '.double') {
    const action = cmd.slice(1) as 'hit' | 'stand' | 'double';
    const out = handleBlackjackAction(waJid, waPhone, senderName || formatUserId(waPhone), action);
    await sendText(waJid, out);
    return 'success';
  }

  if (cmd === '.slot') {
    const out = playSlot(waPhone, senderName || formatUserId(waPhone), restParts[0]);
    await sendButtons(waJid, {
      title: 'SLOT MACHINE',
      body: out,
      buttons: [{ id: `.slot ${restParts[0] || '50'}`, text: 'Spin Lagi 🎰' }],
    });
    return 'success';
  }

  if (cmd === '.cf' || cmd === '.coinflip') {
    const out = playCoinflip(waPhone, senderName || formatUserId(waPhone), restParts[0], restParts[1]);
    await sendButtons(waJid, {
      title: 'COINFLIP',
      body: out,
      buttons: [
        { id: `.cf head ${restParts[1] || '50'}`, text: 'Head 👑' },
        { id: `.cf tail ${restParts[1] || '50'}`, text: 'Tail 🦅' },
      ],
    });
    return 'success';
  }

  if (cmd === '.daily' || cmd === '.claim') {
    const res = claimDailyCoins(waPhone, senderName || formatUserId(waPhone));
    if (!res.claimed) {
      await sendText(
        waJid,
        `⏳ Kamu sudah mengklaim bonus harian hari ini! Kembali lagi besok.\n🪙 Saldo saat ini: *${res.profile.coins} Koin* (Streak: ${res.profile.dailyStreak} hari)`,
      );
      return 'failed';
    }
    await sendButtons(waJid, {
      title: 'DAILY BONUS DIKLAIM!',
      body: [
        `🎁 Kamu mendapatkan *+${res.reward} Koin*!`,
        `🔥 Daily Streak : *${res.profile.dailyStreak} hari*`,
        `🪙 Total Saldo  : *${res.profile.coins} Koin*`,
      ].join('\n'),
      buttons: [
        { id: '.game', text: 'Main Game' },
        { id: '.topgame', text: 'Leaderboard' },
      ],
    });
    return 'success';
  }

  if (cmd === '.dompet' || cmd === '.saldo') {
    const p = getOrCreatePlayer(waPhone, senderName || formatUserId(waPhone));
    await sendButtons(waJid, {
      title: 'DOMPET GAME ANDA',
      body: [
        '┌─❖ PROFIL PEMAIN',
        `│ 👤 Nama         : *${p.name}*`,
        `│ 🪙 Saldo Koin   : *${p.coins.toLocaleString('id-ID')} Koin*`,
        `│ 🏆 Menang       : *${p.wins}x* (${p.gamesPlayed} game)`,
        `│ 🔥 Win Streak   : *${p.streak}* (Terbaik: ${p.bestStreak})`,
        `│ 📅 Daily Streak : *${p.dailyStreak} hari*`,
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.daily', text: 'Klaim Daily' },
        { id: '.game', text: 'Daftar Game' },
      ],
    });
    return 'success';
  }

  if (cmd === '.transfer') {
    const targetJid = mentionedJids[0] || quotedParticipant;
    const rawTarget = targetJid ? jidBareNumber(targetJid) : restParts[0] || '';
    const amountArg = targetJid ? restParts.find((x) => /^\d+$/.test(x)) : restParts[1];
    const amount = Number.parseInt(amountArg || '0', 10);
    const res = transferPlayerCoins(
      waPhone,
      senderName || formatUserId(waPhone),
      rawTarget,
      amount,
    );
    if (!res.ok) {
      await sendText(
        waJid,
        `${res.error}\nFormat: *.transfer <@tag/nomor> <jumlah>*`,
      );
      return 'failed';
    }
    await sendText(
      waJid,
      `💸 Berhasil mentransfer *${amount} Koin* ke *+${res.receiver!.id}*!\n🪙 Sisa saldomu: *${res.sender.coins} Koin*`,
    );
    return 'success';
  }

  if (cmd === '.topgame' || cmd === '.lb' || cmd === '.leaderboard') {
    const top = getLeaderboard(10);
    if (top.length === 0) {
      await sendText(waJid, 'Belum ada pemain di leaderboard. Mulai bermain lewat *.game*!');
      return 'success';
    }
    const medals = ['🥇', '🥈', '🥉'];
    const lines = top.map(
      (p, idx) =>
        `│ ${medals[idx] || `${idx + 1}.`} *${p.name.slice(0, 22)}* — 🪙 ${p.coins.toLocaleString('id-ID')} (${p.wins}W)`,
    );
    await sendButtons(waJid, {
      title: 'TOP 10 LEADERBOARD GAME',
      body: ['┌─❖ PERINGKAT KOIN TERTINGGI', ...lines, '└─────────────────────'].join('\n'),
      buttons: [
        { id: '.dompet', text: 'Dompet Saya' },
        { id: '.game', text: 'Main Game' },
      ],
    });
    return 'success';
  }

  // ==================== EXTRA USEFUL TOOLS ====================

  if (cmd === '.tts') {
    let lang = 'id';
    let textBody = rawText.replace(/^\.tts\b/i, '').trim();
    if (restParts.length >= 2 && /^[a-z]{2}(?:-[A-Z]{2})?$/i.test(restParts[0])) {
      lang = restParts[0].toLowerCase();
      textBody = rawText.replace(/^\.tts\s+\S+\s*/i, '').trim();
    }
    if (!textBody && quotedText?.trim()) {
      textBody = quotedText.trim();
    }
    if (!textBody) {
      await sendButtons(waJid, {
        title: 'TEXT TO SPEECH (.tts)',
        body: [
          '┌─❖ UBAH TEKS MENJADI SUARA',
          '│ ▸ *.tts* `<teks>` (Bahasa Indonesia)',
          '│ ▸ *.tts en* `<teks>` (Bahasa Inggris, ja=Jepang, ar=Arab, ko=Korea, jv=Jawa)',
          '│ ▸ Bisa juga reply pesan teks orang lain dengan *.tts*',
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    }
    try {
      const tts = await synthesizeTtsMp3(textBody, lang);
      if (sendAudio) {
        try {
          const ogg = await convertBufferToVoiceNoteOgg(tts.buffer);
          await sendAudio(waJid, ogg.buffer, 'audio/ogg; codecs=opus', `tts-${tts.lang}.ogg`, true);
        } catch {
          await sendAudio(waJid, tts.buffer, 'audio/mpeg', `tts-${tts.lang}.mp3`, false);
        }
      } else {
        await sendDocument(waJid, tts.buffer, `tts-${tts.lang}.mp3`, 'audio/mpeg');
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal membuat suara TTS: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.readqr' || cmd === '.scanqr') {
    let imgBuf: Buffer | null = getImageBuffer ? await getImageBuffer() : null;
    if (!imgBuf && getStickerBuffer) imgBuf = await getStickerBuffer();
    if (!imgBuf && getShareMedia) {
      const shared = await getShareMedia();
      if (shared && (shared.kind === 'image' || shared.kind === 'sticker' || shared.kind === 'document')) {
        imgBuf = shared.buffer;
      }
    }
    if (!imgBuf) {
      await sendText(waJid, 'Kirim atau reply foto/stiker QR Code dengan caption *.readqr*.');
      return 'failed';
    }
    try {
      const decoded = await decodeQrFromImageBuffer(imgBuf);
      await sendButtons(waJid, {
        title: 'HASIL SCAN QR CODE (.readqr)',
        body: `┌─❖ ISI QR CODE\n│ ${decoded.slice(0, 3500)}\n└─────────────────────`,
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal membaca QR Code: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.cekssl' || cmd === '.ssl') {
    const domain = restParts[0] || '';
    if (!domain) {
      await sendText(waJid, 'Format: *.cekssl <domain>*\nContoh: *.cekssl google.com*');
      return 'failed';
    }
    try {
      const ssl = await inspectTlsCertificate(domain);
      await sendButtons(waJid, {
        title: 'PEMERIKSAAN SERTIFIKAT SSL',
        body: [
          '┌─❖ DETAIL TLS/SSL DOMAIN',
          `│ 🌐 Domain    : *${ssl.domain}*`,
          `│ 🛡️ Status    : ${ssl.valid ? '✅ VALID & TERPERCAYA' : '⚠️ TIDAK VALID / EXPIRED'}`,
          `│ 🏢 Penerbit  : ${ssl.issuer}`,
          `│ 🔐 Protokol  : ${ssl.protocol}`,
          `│ 📅 Berlaku   : ${ssl.validFrom} s/d ${ssl.validTo}`,
          `│ ⏳ Sisa Hari : *${ssl.daysRemaining} hari*`,
          ssl.sanList.length ? `│ 📋 SAN       : ${ssl.sanList.join(', ')}` : '',
          '└─────────────────────',
        ]
          .filter(Boolean)
          .join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal memeriksa SSL: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.cekip' || cmd === '.ip') {
    const target = restParts[0] || '';
    if (!target) {
      await sendText(waJid, 'Format: *.cekip <ip|domain>*\nContoh: *.cekip 1.1.1.1* atau *.cekip github.com*');
      return 'failed';
    }
    try {
      const info = await lookupIpGeo(target);
      await sendButtons(waJid, {
        title: 'IP GEOLOCATION (.cekip)',
        body: [
          '┌─❖ HASIL PELACAKAN IP',
          `│ 🎯 Target   : ${info.query}`,
          `│ 🔢 IP       : *${info.ip}*`,
          `│ 🌍 Negara   : ${info.country} (${info.countryCode || '-'})`,
          `│ 🏙️ Kota     : ${info.city}, ${info.region}`,
          `│ 📡 ISP/Org  : ${info.isp} (${info.asn})`,
          `│ 🕒 Timezone : ${info.timezone}`,
          `│ 📍 Maps     : https://maps.google.com/?q=${info.lat},${info.lon}`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal melacak IP: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.kbbi' || cmd === '.kamus') {
    const lang: 'id' | 'en' =
      restParts[0]?.toLowerCase() === 'en' && restParts.length > 1 ? 'en' : 'id';
    const word =
      lang === 'en'
        ? rawText.replace(/^\.(kbbi|kamus)\s+en\s+/i, '').trim()
        : rawText.replace(/^\.(kbbi|kamus)\b/i, '').trim();
    if (!word) {
      await sendText(
        waJid,
        'Format:\n• *.kbbi <kata Indonesia>*\n• *.kamus en <english word>*',
      );
      return 'failed';
    }
    try {
      const def = await fetchDictionaryDefinition(word, lang);
      await sendButtons(waJid, {
        title: `KAMUS · ${def.word.toUpperCase()}`,
        body: [
          `┌─❖ ${def.word}${def.phonetic ? ` (${def.phonetic})` : ''}`,
          ...def.definitions.map((d, i) => `│ ${i + 1}. ${d}`),
          `│ 📚 Sumber: ${def.source}`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Kata tidak ditemukan: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.github' || cmd === '.gh') {
    const query = rawText.replace(/^\.(github|gh)\b/i, '').trim();
    try {
      const gh = await fetchGithubInfo(query);
      await sendButtons(waJid, {
        title: `GITHUB ${gh.kind.toUpperCase()}`,
        body: [
          `┌─❖ *${gh.title}*`,
          `│ 📝 ${gh.description.slice(0, 300)}`,
          ...gh.lines,
          `│ 🔗 ${gh.url}`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal mengambil info GitHub: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.npm') {
    const pkg = rawText.replace(/^\.npm\b/i, '').trim();
    try {
      const info = await fetchNpmPackage(pkg);
      await sendButtons(waJid, {
        title: `NPM PACKAGE · ${info.name}`,
        body: [
          '┌─❖ INFORMASI PAKET NPM',
          `│ 📦 Nama     : *${info.name}*`,
          `│ 🏷️ Versi    : v${info.version}`,
          `│ 📜 Lisensi  : ${info.license}`,
          `│ ⬇️ Download : ${info.weeklyDownloads !== null ? `${info.weeklyDownloads.toLocaleString('id-ID')}/minggu` : '-'}`,
          `│ 🔗 Deps     : ${info.depsCount} paket`,
          `│ 📝 Deskripsi: ${info.description.slice(0, 300)}`,
          `│ 🌐 Link     : ${info.homepage}`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal cek npm: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.webmeta' || cmd === '.preview') {
    const targetUrl = restParts[0] || extractUrls(quotedText || '')[0] || '';
    if (!targetUrl) {
      await sendText(waJid, 'Format: *.webmeta <url>*\nContoh: *.webmeta https://github.com*');
      return 'failed';
    }
    try {
      const meta = await fetchWebpageMetadata(targetUrl);
      const thumb = meta.ogImage ? await fetchSafeImageBuffer(meta.ogImage) : undefined;
      await sendButtons(waJid, {
        title: 'WEB PREVIEW & METADATA',
        imageBuffer: thumb,
        body: [
          '┌─❖ HASIL INSPEKSI LINK',
          `│ 🌐 URL     : ${meta.finalUrl}`,
          `│ 📶 Status  : HTTP ${meta.status}`,
          `│ 🏷️ Judul   : *${meta.title.slice(0, 200)}*`,
          `│ 📝 Deskripsi: ${meta.description.slice(0, 400)}`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal membaca metadata web: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.jwt') {
    const resolvedJwt = await resolveTextOrRepliedFile(rawText.replace(/^\.jwt\b/i, ''), 32_000);
    if (resolvedJwt.binaryRejected) {
      await sendText(waJid, `❌ ${resolvedJwt.binaryRejected}`);
      return 'failed';
    }
    const token = resolvedJwt.text;
    if (!token) {
      await sendText(waJid, 'Format: *.jwt <token>* (atau reply token JWT / file teks).');
      return 'failed';
    }
    try {
      const dec = decodeJwtToken(token);
      await sendText(
        waJid,
        [
          '🔐 *JWT DECODER*',
          `⏳ Status: *${dec.expiryStatus}*`,
          '',
          '*Header:*',
          '```json',
          JSON.stringify(dec.header, null, 2).slice(0, 800),
          '```',
          '*Payload:*',
          '```json',
          JSON.stringify(dec.payload, null, 2).slice(0, 2200),
          '```',
        ].join('\n'),
      );
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal decode JWT: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.epoch' || cmd === '.waktu') {
    const arg = rawText.replace(/^\.(epoch|waktu)\b/i, '').trim();
    try {
      const res = convertEpochTimestamp(arg);
      await sendButtons(waJid, {
        title: 'KONVERTER WAKTU & UNIX EPOCH',
        body: [
          '┌─❖ DETAIL WAKTU',
          `│ ⏱️ Unix (detik) : \`${res.unixSec}\``,
          `│ ⏱️ Unix (ms)    : \`${res.unixMs}\``,
          `│ 🌐 ISO 8601     : \`${res.iso}\``,
          `│ 🇮🇩 WIB          : ${res.wib}`,
          `│ 🇮🇩 WITA         : ${res.wita}`,
          `│ 🇮🇩 WIT          : ${res.wit}`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.epoch now', text: 'Waktu Sekarang' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Error waktu: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.color' || cmd === '.warna') {
    const colorArg = rawText.replace(/^\.(color|warna)\b/i, '').trim() || 'random';
    try {
      const swatch = await renderColorSwatchPng(colorArg);
      const caption = [
        '🎨 *BAXDEV COLOR PICKER*',
        `• HEX : *${swatch.hex}*`,
        `• RGB : \`${swatch.rgb}\``,
        `• HSL : \`${swatch.hsl}\``,
        `• Komplementer : *${swatch.complementaryHex}*`,
      ].join('\n');
      if (sendImage) {
        await sendImage(waJid, swatch.png, caption);
      } else {
        await sendDocument(waJid, swatch.png, `color-${swatch.hex.slice(1)}.png`, 'image/png', caption);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal membuat warna: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (
    cmd === '.invert' ||
    cmd === '.sepia' ||
    cmd === '.pixelate' ||
    cmd === '.circle' ||
    cmd === '.bulat' ||
    cmd === '.resize'
  ) {
    let imgBuf: Buffer | null = getImageBuffer ? await getImageBuffer() : null;
    if (!imgBuf && getShareMedia) {
      const shared = await getShareMedia();
      if (shared && (shared.kind === 'image' || shared.kind === 'document')) imgBuf = shared.buffer;
    }
    if (!imgBuf) {
      await sendText(
        waJid,
        `Kirim atau reply foto dengan *${cmd}*${cmd === '.resize' ? ' <lebar>x<tinggi>' : ''}.`,
      );
      return 'failed';
    }
    const op =
      cmd === '.invert'
        ? 'invert'
        : cmd === '.sepia'
          ? 'sepia'
          : cmd === '.pixelate'
            ? 'pixelate'
            : cmd === '.resize'
              ? 'resize'
              : 'circle';
    try {
      const out = await applyExtraImageEffect(imgBuf, op, restParts[0]);
      if (sendImage) {
        await sendImage(waJid, out.buffer, `✅ *${out.label}*`);
      } else {
        await sendDocument(waJid, out.buffer, `edited_${op}.png`, 'image/png', `✅ ${out.label}`);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal mengedit gambar: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.bmi') {
    const w = Number.parseFloat((restParts[0] || '').replace(',', '.'));
    const h = Number.parseFloat((restParts[1] || '').replace(',', '.'));
    try {
      const res = calculateBmiInfo(w, h);
      await sendButtons(waJid, {
        title: 'KALKULATOR BMI IDEAL',
        body: [
          '┌─❖ HASIL PEMERIKSAAN BMI',
          `│ ⚖️ Berat / Tinggi : ${w} kg / ${h} cm`,
          `│ 📊 Skor BMI       : *${res.bmi}*`,
          `│ 🏷️ Kategori       : *${res.category}*`,
          `│ 💚 Berat Ideal    : ${res.idealMinKg} – ${res.idealMaxKg} kg`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, err instanceof Error ? err.message : 'Format: .bmi <berat_kg> <tinggi_cm>');
      return 'failed';
    }
  }

  if (cmd === '.diskon') {
    const price = Number.parseFloat((restParts[0] || '').replace(/[^\d.,]/g, '').replace(',', '.'));
    const d1 = Number.parseFloat((restParts[1] || '').replace('%', '').replace(',', '.'));
    const d2 = restParts[2]
      ? Number.parseFloat(restParts[2].replace('%', '').replace(',', '.'))
      : 0;
    if (!Number.isFinite(price) || !Number.isFinite(d1) || price <= 0 || d1 < 0 || d1 > 100) {
      await sendText(
        waJid,
        'Format: *.diskon <harga> <diskon%> [diskon_tambahan%]*\nContoh: *.diskon 250000 30 10*',
      );
      return 'failed';
    }
    const afterD1 = price * (1 - d1 / 100);
    const finalPrice = d2 > 0 && d2 <= 100 ? afterD1 * (1 - d2 / 100) : afterD1;
    const saved = price - finalPrice;
    await sendButtons(waJid, {
      title: 'KALKULATOR DISKON',
      body: [
        '┌─❖ RINCIAN HARGA DISKON',
        `│ 🏷️ Harga Awal  : Rp ${Math.round(price).toLocaleString('id-ID')}`,
        `│ ✂️ Diskon      : ${d1}%${d2 > 0 ? ` + ${d2}%` : ''}`,
        `│ 💰 Hemat       : *Rp ${Math.round(saved).toLocaleString('id-ID')}*`,
        `│ ✅ Harga Akhir : *Rp ${Math.round(finalPrice).toLocaleString('id-ID')}*`,
        '└─────────────────────',
      ].join('\n'),
      buttons: [{ id: '.menu', text: 'Menu Utama' }],
    });
    return 'success';
  }

  if (cmd === '.splitbill') {
    const total = Number.parseFloat((restParts[0] || '').replace(/[^\d.,]/g, '').replace(',', '.'));
    const people = Number.parseInt(restParts[1] || '0', 10);
    const taxPct = restParts[2]
      ? Number.parseFloat(restParts[2].replace('%', '').replace(',', '.'))
      : 0;
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(people) || people < 2) {
      await sendText(
        waJid,
        'Format: *.splitbill <total_tagihan> <jumlah_orang> [pajak%]*\nContoh: *.splitbill 350000 5 11*',
      );
      return 'failed';
    }
    const grandTotal = taxPct > 0 && taxPct <= 100 ? total * (1 + taxPct / 100) : total;
    const perPerson = Math.ceil(grandTotal / people);
    await sendButtons(waJid, {
      title: 'PATUNGAN / SPLIT BILL',
      body: [
        '┌─❖ PEMBAGIAN TAGIHAN',
        `│ 🧾 Subtotal   : Rp ${Math.round(total).toLocaleString('id-ID')}`,
        taxPct > 0 ? `│ 🏛️ Pajak/Tip  : ${taxPct}%` : '',
        `│ 💵 Total Akhir: *Rp ${Math.round(grandTotal).toLocaleString('id-ID')}*`,
        `│ 👥 Jumlah Org : ${people} orang`,
        `│ 👉 Per Orang  : *Rp ${perPerson.toLocaleString('id-ID')}*`,
        '└─────────────────────',
      ]
        .filter(Boolean)
        .join('\n'),
      buttons: [{ id: '.menu', text: 'Menu Utama' }],
    });
    return 'success';
  }

  if (cmd === '.umur') {
    const dateArg = restParts[0] || '';
    if (!dateArg) {
      await sendText(waJid, 'Format: *.umur <YYYY-MM-DD>* atau *<DD-MM-YYYY>*\nContoh: *.umur 2002-08-17*');
      return 'failed';
    }
    try {
      const res = calculateAgeInfo(dateArg);
      await sendButtons(waJid, {
        title: 'KALKULATOR UMUR DETAIL',
        body: [
          '┌─❖ INFORMASI USIA',
          `│ 📅 Tanggal Lahir : ${res.birthDateFormatted} (${res.dayName})`,
          `│ 🎂 Usia Sekarang : *${res.years} tahun, ${res.months} bulan, ${res.days} hari*`,
          `│ 📆 Total Hidup   : ${res.totalDaysLived.toLocaleString('id-ID')} hari`,
          `│ 🎉 Ultah Berikut : ${res.daysUntilNextBirthday === 0 ? 'HARI INI! Selamat Ulang Tahun! 🥳' : `${res.daysUntilNextBirthday} hari lagi`}`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, err instanceof Error ? err.message : 'Tanggal tidak valid');
      return 'failed';
    }
  }

  if (cmd === '.uuid') {
    const count = Math.min(10, Math.max(1, Number.parseInt(restParts[0] || '1', 10) || 1));
    const list = Array.from({ length: count }, () => crypto.randomUUID());
    await sendText(
      waJid,
      `🆔 *UUID v4 Generator (${count})*\n\n${list.map((u) => `\`${u}\``).join('\n')}`,
    );
    return 'success';
  }

  if (cmd === '.json') {
    const resolvedJson = await resolveTextOrRepliedFile(rawText.replace(/^\.json\b/i, ''), 120_000);
    if (resolvedJson.binaryRejected) {
      await sendText(waJid, `❌ ${resolvedJson.binaryRejected}`);
      return 'failed';
    }
    const body = resolvedJson.text;
    if (!body) {
      await sendText(waJid, 'Format: *.json <teks json>* (atau reply teks/file .json untuk dirapikan/validasi).');
      return 'failed';
    }
    try {
      const parsed = JSON.parse(body);
      const pretty = JSON.stringify(parsed, null, 2);
      await sendText(
        waJid,
        `✅ *JSON Valid*\n\`\`\`json\n${pretty.slice(0, 3500)}\n\`\`\``,
      );
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `❌ *JSON Tidak Valid:*\n${err instanceof Error ? err.message : 'Syntax error'}`,
      );
      return 'failed';
    }
  }

  if (cmd === '.regex') {
    const body = rawText.replace(/^\.regex\b/i, '').trim();
    const sepIdx = body.indexOf('|');
    if (sepIdx <= 0) {
      await sendText(
        waJid,
        'Format: *.regex <pola> | <teks uji>*\nContoh: *.regex \\d+ | Harga 25000 diskon 1000*',
      );
      return 'failed';
    }
    const patternRaw = body.slice(0, sepIdx).trim();
    const testStr = body.slice(sepIdx + 1).trim();
    if (patternRaw.length > 120 || testStr.length > 1500) {
      await sendText(waJid, 'Pola atau teks uji terlalu panjang.');
      return 'failed';
    }
    try {
      const re = new RegExp(patternRaw, 'g');
      const matches = [...testStr.matchAll(re)].slice(0, 20).map((m) => m[0]);
      await sendButtons(waJid, {
        title: 'REGEX TESTER (.regex)',
        body: [
          `🔍 Pola  : \`/${patternRaw}/g\``,
          `📊 Cocok : *${matches.length} hasil*`,
          matches.length > 0 ? `📋 Hasil : ${matches.map((x) => `\`${x}\``).join(', ')}` : '📋 Hasil : _(tidak ada yang cocok)_',
        ].join('\n'),
        buttons: [{ id: '.menu', text: 'Menu Utama' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Regex error: ${err instanceof Error ? err.message : 'invalid pattern'}`);
      return 'failed';
    }
  }

  if (cmd === '.fakta' || cmd === '.quotes') {
    try {
      const res = await fetchRandomFactOrQuote(cmd === '.fakta' ? 'fakta' : 'quotes');
      const title = cmd === '.fakta' ? 'FAKTA UNIK DUNIA' : 'KATA BIJAK / QUOTES';
      const body =
        cmd === '.fakta'
          ? `💡 *Tahukah Kamu?*\n\n${res.textId}`
          : `✨ _"${res.textId}"_\n\n— *${res.author || 'Anonim'}*`;
      await sendButtons(waJid, {
        title,
        body,
        buttons: [{ id: cmd, text: cmd === '.fakta' ? 'Fakta Lainnya' : 'Quote Lainnya' }],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal memuat konten: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.poll') {
    const body = rawText.replace(/^\.poll\b/i, '').trim();
    const parts = body
      .split('|')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length < 3 || parts.length > 13) {
      await sendText(
        waJid,
        'Format: *.poll <pertanyaan> | <opsi1> | <opsi2> [| opsi3...]*\nContoh: *.poll Makan siang apa? | Bakso | Mie Ayam | Nasi Padang*',
      );
      return 'failed';
    }
    const [question, ...options] = parts;
    try {
      if (sendPoll) {
        await sendPoll(waJid, question.slice(0, 255), options.slice(0, 12), 1);
      } else {
        const list = options.map((o, i) => `${i + 1}. ${o}`).join('\n');
        await sendText(waJid, `📊 *POLLING: ${question}*\n\n${list}`);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal membuat polling: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  // ====================================================================
  // FITUR LUCU, MEME, KHODAM, RAMALAN & KREATOR KOCAK
  // ====================================================================
  if (cmd === '.fun' || cmd === '.hiburan' || cmd === '.lucu') {
    await sendButtons(waJid, {
      title: 'MENU FITUR LUCU & HIBURAN',
      body: [
        '┌─❖ KUMPULAN FITUR KOCAK BAXDEV',
        '│ 🎭 *Teks & Candaan:*',
        '│ ▸ *.jokes* — Jokes receh & tebak-tebakan bapak',
        '│ ▸ *.gombal* `[@tag]` · *.pantun* · *.galau* · *.motivasi*',
        '│ ▸ *.roast* `[@tag/nama]` — Roasting kocak & ramah',
        '│ ▸ *.truth* · *.dare* · *.tod* — Truth or Dare seru di grup',
        '│ ▸ *.hilih* / *.halah* / *.alay* / *.kocak* / *.balik* / *.emojify* `<teks>`',
        '│',
        '│ 🔮 *Meteran & Ramalan Absurd:*',
        '│ ▸ *.cekkhodam* `[@tag/nama]` — Cek khodam penunggu kamu!',
        '│ ▸ *.cekjodoh* `<nama1> & <nama2>` / `@tag1 @tag2`',
        '│ ▸ *.cekganteng* · *.cekcantik* · *.cekbucin* · *.cekwibu*',
        '│ ▸ *.cekgabut* · *.cekpintar* · *.cekalay* · *.ceksabar* · *.cekhoki*',
        '│ ▸ *.apakah* `<tanya>` · *.kapankah* `<tanya>` · *.siapa* `<tanya>`',
        '│ ▸ *.rate* `<sesuatu>` · *.gacha* — Gacha karakter kocak',
        '│',
        '│ 🖼️ *Meme, Hewan, Kartu & Stiker:*',
        '│ ▸ *.meme* · *.kucing* · *.anjing* · *.waifu* · *.neko*',
        '│ ▸ *.sertifikat* `<nama | judul>` — Cetak sertifikat parody',
        '│ ▸ *.ktp* `<nama | kota | kerja>` — Bikin KTP Warga Gabut',
        '│ ▸ *.tulis* `<teks>` — Tulis catatan di kertas buku',
        '│ ▸ *.ttp* `<teks>` · *.attp* `<teks>` — Stiker teks RGB bergerak',
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.cekkhodam', text: 'Cek Khodam' },
        { id: '.jokes', text: 'Jokes Receh' },
        { id: '.meme', text: 'Random Meme' },
      ],
    });
    return 'success';
  }

  const resolveFunTarget = (): { display: string; mentions: string[] } => {
    const rawArg = rawText.replace(/^\.\S+\s*/, '').trim();
    if (mentionedJids.length > 0) {
      const bare = jidBareNumber(mentionedJids[0]);
      const cleanExtra = rawArg.replace(/@\S+/g, '').trim();
      return {
        display: cleanExtra || (bare ? `@${bare}` : senderName || formatUserId(waPhone)),
        mentions: [mentionedJids[0]],
      };
    }
    if (rawArg) {
      return { display: rawArg.slice(0, 48), mentions: [] };
    }
    if (quotedParticipant) {
      const bare = jidBareNumber(quotedParticipant);
      return {
        display: quotedSenderName || (bare ? `@${bare}` : 'Kamu'),
        mentions: [quotedParticipant],
      };
    }
    return { display: senderName || formatUserId(waPhone), mentions: [] };
  };

  if (cmd === '.jokes' || cmd === '.joke' || cmd === '.lawak') {
    const joke = await getRandomJoke();
    await sendButtons(waJid, {
      title: `JOKES RECEH (${joke.source.toUpperCase()})`,
      body: `😂 ${joke.text}`,
      buttons: [
        { id: '.jokes', text: 'Jokes Lagi' },
        { id: '.pantun', text: 'Pantun Kocak' },
        { id: '.fun', text: 'Menu Lucu' },
      ],
    });
    return 'success';
  }

  if (cmd === '.gombal' || cmd === '.bucin') {
    const arg = rawText.replace(/^\.(gombal|bucin)\b/i, '').trim();
    const target = arg || mentionedJids.length > 0 || quotedParticipant ? resolveFunTarget() : null;
    await sendButtons(waJid, {
      title: 'GOMBALAN MAUT (.gombal)',
      body: getRandomGombal(target?.display),
      mentions: target?.mentions,
      buttons: [
        { id: '.gombal', text: 'Gombal Lagi' },
        { id: '.pantun', text: 'Pantun' },
        { id: '.galau', text: 'Mode Galau' },
      ],
    });
    return 'success';
  }

  if (cmd === '.pantun') {
    await sendButtons(waJid, {
      title: 'PANTUN JENAKA (.pantun)',
      body: `🎋 _${getRandomPantun().split('\n').join('_\n_')}_`,
      buttons: [
        { id: '.pantun', text: 'Pantun Lagi' },
        { id: '.jokes', text: 'Jokes Receh' },
      ],
    });
    return 'success';
  }

  if (cmd === '.roast' || cmd === '.roasting') {
    const target = resolveFunTarget();
    await sendButtons(waJid, {
      title: 'ROASTING SANTAI (.roast)',
      body: `🔥 ${getRandomRoast(target.display)}`,
      mentions: target.mentions,
      buttons: [
        { id: '.roast', text: 'Roast Lagi' },
        { id: '.gombal', text: 'Gombal Balik' },
      ],
    });
    return 'success';
  }

  if (cmd === '.truth' || cmd === '.dare' || cmd === '.tod') {
    const kind: 'truth' | 'dare' =
      cmd === '.truth'
        ? 'truth'
        : cmd === '.dare'
          ? 'dare'
          : crypto.randomInt(0, 2) === 0
            ? 'truth'
            : 'dare';
    const prompt = getRandomTruthOrDare(kind);
    await sendButtons(waJid, {
      title: kind === 'truth' ? 'TRUTH · KEJUJURAN' : 'DARE · TANTANGAN',
      body: `${kind === 'truth' ? '🤫 *TRUTH:*' : '⚡ *DARE:*'}\n${prompt}`,
      buttons: [
        { id: '.truth', text: 'Pilih Truth' },
        { id: '.dare', text: 'Pilih Dare' },
        { id: '.tod', text: 'Acak TOD' },
      ],
    });
    return 'success';
  }

  if (cmd === '.galau' || cmd === '.baper') {
    await sendButtons(waJid, {
      title: 'KATA GALAU (.galau)',
      body: `🌧️ _"${getRandomGalau()}"_`,
      buttons: [
        { id: '.galau', text: 'Galau Lagi' },
        { id: '.motivasi', text: 'Motivasi Kocak' },
      ],
    });
    return 'success';
  }

  if (cmd === '.motivasi' || cmd === '.bijak') {
    await sendButtons(waJid, {
      title: 'MOTIVASI ABSURD (.motivasi)',
      body: `💡 ${getRandomMotivasiAbsurd()}`,
      buttons: [
        { id: '.motivasi', text: 'Motivasi Lagi' },
        { id: '.jokes', text: 'Jokes' },
      ],
    });
    return 'success';
  }

  if (
    cmd === '.alay' ||
    cmd === '.halah' ||
    cmd === '.hilih' ||
    cmd === '.huluh' ||
    cmd === '.heleh' ||
    cmd === '.holoh' ||
    cmd === '.balik' ||
    cmd === '.reverse' ||
    cmd === '.kocak' ||
    cmd === '.spongebob' ||
    cmd === '.emojify'
  ) {
    const inputText = rawText.replace(/^\.\S+\b/i, '').trim() || quotedText?.trim() || '';
    if (!inputText) {
      await sendText(waJid, `Format: *${cmd} <teks>* (atau reply pesan teks).\nContoh: *${cmd} Aku lagi gabut banget hari ini*`);
      return 'failed';
    }
    let out = '';
    if (cmd === '.alay') out = transformAlayText(inputText);
    else if (cmd === '.hilih') out = transformHalahText(inputText, 'i');
    else if (cmd === '.huluh') out = transformHalahText(inputText, 'u');
    else if (cmd === '.heleh') out = transformHalahText(inputText, 'e');
    else if (cmd === '.holoh') out = transformHalahText(inputText, 'o');
    else if (cmd === '.halah') {
      const first = restParts[0]?.toLowerCase() || '';
      if (['a', 'i', 'u', 'e', 'o'].includes(first) && restParts.length > 1) {
        out = transformHalahText(inputText.slice(first.length).trim(), first);
      } else {
        out = transformHalahText(inputText, 'i');
      }
    } else if (cmd === '.balik' || cmd === '.reverse') out = transformReverseText(inputText);
    else if (cmd === '.kocak' || cmd === '.spongebob') out = transformSpongebobText(inputText);
    else out = transformEmojifyText(inputText);

    await sendText(waJid, out);
    return 'success';
  }

  if (cmd === '.khodam' || cmd === '.cekkhodam') {
    const target = resolveFunTarget();
    const res = checkKhodam(target.display);
    await sendButtons(waJid, {
      title: 'CEK KHODAM HARIAN (.cekkhodam)',
      body: [
        '┌─❖ TERAWANGAN KHODAM',
        `│ 👤 Nama    : *${res.name}*`,
        `│ 👻 Khodam  : *${res.khodam}*`,
        `│ ✨ Elemen  : ${res.element}`,
        `│ ⚡ Power   : ${res.power}%`,
        `│ 💬 Sifat   : _${res.desc}_`,
        '└─────────────────────',
      ].join('\n'),
      mentions: target.mentions,
      buttons: [
        { id: '.cekkhodam', text: 'Cek Lagi' },
        { id: '.gacha', text: 'Gacha Karakter' },
        { id: '.fun', text: 'Menu Lucu' },
      ],
    });
    return 'success';
  }

  if (cmd === '.cekjodoh' || cmd === '.jodoh') {
    const body = rawText.replace(/^\.(cekjodoh|jodoh)\b/i, '').trim();
    let name1 = '';
    let name2 = '';
    const mentions: string[] = [];

    if (mentionedJids.length >= 2) {
      mentions.push(mentionedJids[0], mentionedJids[1]);
      name1 = `@${jidBareNumber(mentionedJids[0]) || 'Dia1'}`;
      name2 = `@${jidBareNumber(mentionedJids[1]) || 'Dia2'}`;
    } else if (mentionedJids.length === 1) {
      mentions.push(mentionedJids[0]);
      name1 = senderName || formatUserId(waPhone);
      name2 = `@${jidBareNumber(mentionedJids[0]) || 'Dia'}`;
    } else if (body.includes('&') || body.includes('|') || /\bdan\b/i.test(body)) {
      const split = body.split(/&|\||\bdan\b/i).map((s) => s.trim()).filter(Boolean);
      name1 = split[0] || senderName || formatUserId(waPhone);
      name2 = split[1] || '';
    } else if (body && quotedParticipant) {
      mentions.push(quotedParticipant);
      name1 = body;
      name2 = quotedSenderName || `@${jidBareNumber(quotedParticipant)}`;
    } else if (body) {
      name1 = senderName || formatUserId(waPhone);
      name2 = body;
    }

    if (!name1 || !name2) {
      await sendText(
        waJid,
        'Format: *.cekjodoh <nama1> & <nama2>* atau *.cekjodoh @tag1 @tag2*\nContoh: *.cekjodoh Budi & Siti*',
      );
      return 'failed';
    }

    const res = checkJodoh(name1, name2);
    await sendButtons(waJid, {
      title: 'RAMALAN JODOH (.cekjodoh)',
      body: [
        '┌─❖ HASIL KECOCOKAN CINTA',
        `│ 💞 Pasangan : *${res.name1}* ❤️ *${res.name2}*`,
        `│ 📊 Skor     : *${res.percent}%* [${res.bar}]`,
        `│ 🏷️ Status   : *${res.status}*`,
        `│ 💬 Saran    : _${res.advice}_`,
        '└─────────────────────',
      ].join('\n'),
      mentions,
      buttons: [
        { id: '.gombal', text: 'Kasih Gombal' },
        { id: '.fun', text: 'Menu Lucu' },
      ],
    });
    return 'success';
  }

  const METER_CMD_MAP: Record<string, TraitMeterKind> = {
    '.cekganteng': 'ganteng',
    '.cekcantik': 'cantik',
    '.cekbucin': 'bucin',
    '.cekwibu': 'wibu',
    '.cekgabut': 'gabut',
    '.cekpintar': 'pintar',
    '.cekalay': 'alay',
    '.ceksabar': 'sabar',
    '.cekhoki': 'hoki',
  };
  if (METER_CMD_MAP[cmd]) {
    const kind = METER_CMD_MAP[cmd];
    const target = resolveFunTarget();
    const res = checkTraitMeter(kind, target.display);
    await sendButtons(waJid, {
      title: `${res.label.toUpperCase()} (${cmd})`,
      body: [
        `┌─❖ RADAR ${res.label.toUpperCase()}`,
        `│ 👤 Target : *${res.name}*`,
        `│ ${res.emoji} Skor   : *${res.percent}%* [${res.bar}]`,
        `│ 💬 Vonis  : _${res.verdict}_`,
        '└─────────────────────',
      ].join('\n'),
      mentions: target.mentions,
      buttons: [
        { id: '.cekkhodam', text: 'Cek Khodam' },
        { id: '.fun', text: 'Menu Lucu' },
      ],
    });
    return 'success';
  }

  if (cmd === '.kapankah' || cmd === '.kapan' || cmd === '.apakah') {
    const q = rawText.replace(/^\.(kapankah|kapan|apakah)\b/i, '').trim() || quotedText?.trim() || '';
    if (!q) {
      await sendText(
        waJid,
        cmd === '.apakah'
          ? 'Contoh: *.apakah hari ini aku bakal dapet rezeki?*'
          : 'Contoh: *.kapankah aku bisa beli rumah?*',
      );
      return 'failed';
    }
    const ans = cmd === '.apakah' ? answerApakah(q) : answerKapankah(q);
    await sendText(waJid, ans);
    return 'success';
  }

  if (cmd === '.siapa' || cmd === '.siapakah') {
    const q = rawText.replace(/^\.(siapa|siapakah)\b/i, '').trim() || 'paling keren hari ini?';
    if (isGroup && getGroupMetadata) {
      try {
        const meta = await getGroupMetadata();
        if (meta && meta.participants.length > 0) {
          const picked = meta.participants[crypto.randomInt(0, meta.participants.length)];
          const bare = jidBareNumber(picked.phoneNumber || picked.id);
          const tag = bare ? `@${bare}` : picked.displayName || 'Member Terpilih';
          await sendButtons(waJid, {
            title: 'DETEKTOR GRUP (.siapa)',
            body: `🔎 *Pertanyaan:* ${q}\n🎯 *Menurut radar bot, yang paling cocok adalah:* ${tag}! 😂`,
            mentions: [picked.id],
            buttons: [{ id: `${cmd} ${q}`, text: 'Putar Ulang' }],
          });
          return 'success';
        }
      } catch {
        // fallback below
      }
    }
    const candidates = [senderName || formatUserId(waPhone), 'Tetangga Sebelah', 'Admin Grup', 'Tukang Bakso', 'Dia yang di hatimu'];
    await sendText(
      waJid,
      `🔎 *Pertanyaan:* ${q}\n🎯 *Jawabannya adalah:* *${candidates[crypto.randomInt(0, candidates.length)]}*! 😂`,
    );
    return 'success';
  }

  if (cmd === '.rate' || cmd === '.nilai') {
    const subj = rawText.replace(/^\.(rate|nilai)\b/i, '').trim() || quotedText?.trim() || '';
    if (!subj) {
      await sendText(waJid, 'Format: *.rate <hal/nama/makanan>*\nContoh: *.rate Indomie Goreng jam 2 pagi*');
      return 'failed';
    }
    const res = rateAnything(subj);
    await sendText(
      waJid,
      `📝 *Penilaian untuk:* *${subj}*\n${res.stars} (*${res.score}/100*)\n💬 _${res.comment}_`,
    );
    return 'success';
  }

  if (cmd === '.gacha' || cmd === '.karakter') {
    const card = gachaCharacter();
    await sendButtons(waJid, {
      title: 'GACHA KARAKTER KOCAK (.gacha)',
      body: [
        '┌─❖ HASIL TARIKAN GACHA',
        `│ Rarity    : *${card.rarity}*`,
        `│ Karakter  : *${card.title}*`,
        `│ Role      : ${card.role}`,
        `│ Jurus     : ${card.power}`,
        `│ Kelemahan : ${card.weakness}`,
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.gacha', text: 'Gacha Lagi' },
        { id: '.cekkhodam', text: 'Cek Khodam' },
        { id: '.fun', text: 'Menu Lucu' },
      ],
    });
    return 'success';
  }

  if (cmd === '.meme' || cmd === '.memelucu') {
    const waitKey = await sendText(waJid, '😂 Mencari meme lucu...').catch(() => null);
    try {
      const meme = await fetchRandomMeme();
      const cap = `😂 *${meme.title}*${meme.isFallback ? '' : `\n📌 r/${meme.subreddit}`}`;
      if (sendImage) {
        await sendImage(waJid, meme.imageBuffer, cap);
      } else {
        await sendText(waJid, cap, meme.imageBuffer);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal memuat meme: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.kucing' || cmd === '.cat' || cmd === '.anjing' || cmd === '.dog') {
    const kind = cmd === '.anjing' || cmd === '.dog' ? 'anjing' : 'kucing';
    try {
      const res = await fetchRandomAnimalPhoto(kind);
      if (sendImage) {
        await sendImage(waJid, res.buffer, res.caption);
      } else {
        await sendText(waJid, res.caption, res.buffer);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal mengambil foto ${kind}: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.waifu' || cmd === '.neko') {
    const kind = cmd === '.neko' ? 'neko' : 'waifu';
    try {
      const res = await fetchRandomAnimeSfw(kind);
      if (sendImage) {
        await sendImage(waJid, res.buffer, res.caption);
      } else {
        await sendText(waJid, res.caption, res.buffer);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal mengambil gambar ${kind}: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.tulis' || cmd === '.nulis') {
    const resolvedTulis = await resolveTextOrRepliedFile(rawText.replace(/^\.(tulis|nulis)\b/i, ''), 16_000);
    if (resolvedTulis.binaryRejected) {
      await sendText(waJid, `❌ ${resolvedTulis.binaryRejected}`);
      return 'failed';
    }
    const textBody = resolvedTulis.text;
    if (!textBody) {
      await sendText(waJid, 'Format: *.tulis <teks catatan>* (atau reply pesan/file .txt).\nContoh: *.tulis Jangan lupa bahagia hari ini!*');
      return 'failed';
    }
    try {
      const png = await renderTulisBukuPng(textBody);
      if (sendImage) {
        await sendImage(waJid, png, '📓 Selesai ditulis di buku catatan!');
      } else {
        await sendText(waJid, '📓 Selesai ditulis di buku catatan!', png);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal membuat gambar buku tulis: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.sertifikat') {
    const body = rawText.replace(/^\.sertifikat\b/i, '').trim() || quotedText?.trim() || '';
    if (!body) {
      await sendText(
        waJid,
        'Format: *.sertifikat <nama> | [gelar lucu] | [alasan]*\nContoh: *.sertifikat Budi | Juara 1 Tidur Siang | Karena bisa tidur 12 jam nonstop*',
      );
      return 'failed';
    }
    const parts = body.split('|').map((s) => s.trim()).filter(Boolean);
    const name = parts[0] || senderName || 'Warga Santai';
    const title = parts[1];
    const reason = parts[2];
    try {
      const png = await renderSertifikatLucuPng(name, title, reason);
      if (sendImage) {
        await sendImage(waJid, png, `🏆 Sertifikat resmi untuk *${name}*!`);
      } else {
        await sendText(waJid, `🏆 Sertifikat resmi untuk *${name}*!`, png);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal mencetak sertifikat: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.ktp') {
    const body = rawText.replace(/^\.ktp\b/i, '').trim() || quotedText?.trim() || '';
    const parts = body.split('|').map((s) => s.trim());
    const nama = parts[0] || senderName || formatUserId(waPhone);
    try {
      const png = await renderKtpGabutPng({
        nama,
        kota: parts[1] || undefined,
        pekerjaan: parts[2] || undefined,
        status: parts[3] || undefined,
        hobi: parts[4] || undefined,
      });
      if (sendImage) {
        await sendImage(
          waJid,
          png,
          `🪪 *KTP Gabut* untuk *${nama}*\nTip custom: *.ktp Nama | Kota | Profesi | Status | Keahlian*`,
        );
      } else {
        await sendText(waJid, `🪪 KTP Gabut untuk *${nama}*`, png);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal membuat KTP Gabut: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (cmd === '.ttp' || cmd === '.attp') {
    const textBody = rawText.replace(/^\.(ttp|attp)\b/i, '').trim() || quotedText?.trim() || '';
    if (!textBody) {
      await sendText(
        waJid,
        `Format: *${cmd} <teks pendek>*\nContoh: *${cmd} Halo Bestie!*`,
      );
      return 'failed';
    }
    if (!sendSticker) {
      await sendText(waJid, `Fitur stiker ${cmd} belum didukung di sesi ini.`);
      return 'failed';
    }
    try {
      if (cmd === '.attp') {
        const webp = await createAttpStickerBuffer(textBody);
        await sendSticker(waJid, webp, true);
      } else {
        const webp = await createTtpStickerBuffer(textBody);
        await sendSticker(waJid, webp, false);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal membuat stiker ${cmd}: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    }
  }

  if (
    cmd === '.ai' ||
    cmd === '.ask' ||
    cmd === '.aichat' ||
    cmd === '.tanya'
  ) {
    const inlinePrompt = effectiveRawText.replace(/^\.(ai|ask|aichat|tanya)\b/i, '').trim();
    const lowArg = inlinePrompt.toLowerCase();

    if (lowArg === 'reset' || lowArg === 'clear' || lowArg === 'baru' || lowArg === 'hapus') {
      const hadHistory = resetAiChatSession(waJid, waPhone);
      await sendText(
        waJid,
        hadHistory
          ? '✅ Riwayat percakapan AI kamu sudah direset. Mulai obrolan baru dengan *.ai <pertanyaan>*.'
          : 'ℹ️ Belum ada riwayat percakapan AI yang tersimpan.',
      );
      return 'success';
    }

    const imageBuffer = getImageBuffer ? await getImageBuffer().catch(() => null) : null;
    const promptText =
      inlinePrompt ||
      quotedText?.trim() ||
      (imageBuffer ? 'Jelaskan gambar ini secara singkat dan jelas dalam Bahasa Indonesia.' : '');

    if (!promptText) {
      const turnCount = getAiChatTurnCount(waJid, waPhone);
      await sendButtons(waJid, {
        title: 'BAXDEV AI CHAT (.ai)',
        body: [
          'Asisten AI pintar langsung di chat WhatsApp/Telegram! Mendukung percakapan nyambung (multi-turn hingga 8 giliran) dan analisis foto.',
          '',
          `💬 Riwayat aktif : ${turnCount} pesan`,
          '',
          '📌 *Cara Pakai:*',
          '• *.ai Jelaskan apa itu API secara singkat*',
          '• Reply foto + *.ai Ini gambar apa?*',
          '• *.ai reset* — Hapus riwayat obrolan',
        ].join('\n'),
        footer: 'BAXDEV AI · Powered by Gemini',
        buttons: [
          { id: '.ai Jelaskan secara singkat apa itu API?', text: '🤖 Apa itu API?' },
          { id: '.ai Buatkan pantun lucu 4 baris', text: '😄 Pantun Lucu' },
          { id: '.ai reset', text: '🧹 Reset Chat' },
        ],
      });
      return 'failed';
    }

    const waitKey = await sendText(waJid, '🤖 AI sedang berpikir...');
    try {
      let jpegImage: Buffer | null = null;
      if (imageBuffer && imageBuffer.length > 0) {
        jpegImage = await sharp(imageBuffer)
          .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 82 })
          .toBuffer();
      }
      const res = await sendAiChatMessage({
        waJid,
        waPhone,
        prompt: promptText,
        imageBuffer: jpegImage,
        imageMimeType: 'image/jpeg',
      });

      const body = res.reply.slice(0, 3600);
      await sendButtons(waJid, {
        title: 'BAXDEV AI CHAT',
        subtitle: `Riwayat ${res.turnCount}/8 · Reply untuk lanjut ngobrol`,
        body,
        footer: 'BAXDEV AI · Ketik .ai <lanjutan>',
        buttons: [{ id: '.ai reset', text: '🧹 Reset Chat' }],
      });
      store.addLog('INFO', 'BOT_AI_CHAT', `[${platformLabel}] Answered .ai (${res.turnCount} turns, img=${Boolean(jpegImage)}) for ${waPhone}`);
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `❌ ${err instanceof Error ? err.message : 'Gagal menghubungi AI'}`,
      );
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  const truncateSafe = (input: string, maxChars: number): string => {
    const chars = Array.from(input);
    return chars.length <= maxChars ? input : chars.slice(0, maxChars).join('');
  };

  const extractFirstHttpUrl = (text: string): string => {
    const match = text.match(/https?:\/\/[^\s<>"']+/i);
    if (!match) return '';
    return match[0].replace(/[.,;:)>\]]+$/, '');
  };

  const sendLiveWebCard = async (frame: LiveWebFrameResult): Promise<void> => {
    let hostLabel = frame.isLocalHtml ? 'HTML PREVIEW' : 'WEB';
    if (!frame.isLocalHtml) {
      try {
        hostLabel = new URL(frame.url).hostname.replace(/^www\./i, '');
      } catch {
        // ignore hostname parse error
      }
    }
    const maxScroll = Math.max(0, frame.scrollHeight - frame.viewportHeight);
    const scrollPct = maxScroll > 0 ? Math.min(100, Math.round((frame.scrollY / maxScroll) * 100)) : 100;

    const elementPreviewLines = frame.elements.slice(0, 6).map((el) => {
      const icon = el.tag === 'input' || el.tag === 'textarea' ? '⌨️' : el.tag === 'a' ? '🔗' : '🔘';
      return `${icon} *[${el.index}]* ${truncateSafe(el.label, 34)}`;
    });

    const canOpenExternal = !frame.isLocalHtml && /^https?:\/\//i.test(frame.url);
    const bodyLines = [
      `🌐 *${truncateSafe(frame.title, 72)}*`,
      canOpenExternal
        ? `🔗 ${truncateSafe(frame.url, 120)}`
        : '📄 Sumber: File HTML Lokal (Sandboxed)',
      `📱 ${frame.mode === 'mobile' ? 'HP' : 'Desktop'} · 📜 Scroll ${scrollPct}% · ⏱️ ${(frame.elapsedMs / 1000).toFixed(1)}s`,
      `✨ ${frame.actionNote}`,
      ...(elementPreviewLines.length > 0
        ? ['', '*Elemen Sentuh Cepat:*', ...elementPreviewLines]
        : []),
      '',
      canOpenExternal
        ? `💡 Sentuh menu/tombol di bawah, balas angka *1–${Math.max(1, frame.elements.length)}*, ketik *.play type <no> <teks>*, atau klik *Buka Web Live*.`
        : `💡 Sentuh menu/tombol di bawah, balas angka *1–${Math.max(1, frame.elements.length)}*, atau ketik *.play type <no> <teks>*.`,
    ];

    const elementRows = frame.elements.map((el) => {
      const icon = el.tag === 'input' || el.tag === 'textarea' ? '⌨️' : el.tag === 'a' ? '🔗' : '🔘';
      return {
        id: `.play tap ${el.index}`,
        title: truncateSafe(`[${el.index}] ${icon} ${el.label}`, 24),
        description:
          el.tag === 'input' || el.tag === 'textarea'
            ? `Kolom input · ketik .play type ${el.index} <teks>`
            : truncateSafe(el.href || el.role || el.tag, 70),
      };
    });

    const controlRows = [
      { id: '.play down', title: '⬇️ Scroll Bawah', description: 'Geser halaman live ke bawah' },
      { id: '.play up', title: '⬆️ Scroll Atas', description: 'Geser halaman live ke atas' },
      ...(frame.canGoBack
        ? [{ id: '.play back', title: '⬅️ Kembali (Back)', description: 'Kembali ke halaman sebelumnya' }]
        : []),
      { id: '.play reload', title: '🔄 Refresh Halaman', description: 'Muat ulang halaman web live' },
      { id: '.play anim 4', title: '🎬 Rekam Live MP4', description: 'Rekam animasi web berjalan (4 detik MP4)' },
      {
        id: frame.mode === 'mobile' ? '.play desktop' : '.play mobile',
        title: frame.mode === 'mobile' ? '🖥️ Mode Desktop' : '📱 Mode HP',
        description: 'Ganti ukuran layar web live',
      },
      {
        id: frame.showPins ? '.play clean' : '.play pins',
        title: frame.showPins ? '🧼 Sembunyikan Pin' : '📍 Tampilkan Pin',
        description: 'Aktifkan/matikan angka sentuh di layar',
      },
      { id: '.play stop', title: '❌ Tutup Sesi Web', description: 'Hentikan browser live & bebaskan memori' },
    ];

    await sendButtons(waJid, {
      title: truncateSafe(`LIVE WEB · ${hostLabel.toUpperCase()}`, 48),
      subtitle: `${frame.mode.toUpperCase()} · ${frame.elements.length} elemen sentuh`,
      body: bodyLines.join('\n'),
      footer: 'BAXDEV LIVE WEB · Sentuh langsung di WA',
      imageBuffer: frame.imageBuffer,
      listButton: {
        title: '👆 Sentuh & Kontrol',
        sections: [
          ...(elementRows.length > 0
            ? [{ title: 'Sentuh Elemen di Layar', rows: elementRows.slice(0, 18) }]
            : []),
          { title: 'Kontrol Browser Live', rows: controlRows },
        ],
      },
      // Keep max 3 native_flow buttons total (1 single_select + 1 quick_reply + 1 cta_url/refresh)
      buttons: canOpenExternal
        ? [{ id: '.play down', text: '⬇️ Scroll' }]
        : [
            { id: '.play down', text: '⬇️ Scroll' },
            { id: '.play reload', text: '🔄 Refresh' },
          ],
      ...(canOpenExternal
        ? { urlButtons: [{ text: '🌐 Buka Web Live', url: frame.url }] }
        : {}),
    });
  };

  if (
    cmd === '.renderhtml' ||
    cmd === '.html' ||
    cmd === '.htmlrender' ||
    cmd === '.playhtml'
  ) {
    const rawBody = effectiveRawText.replace(/^\.(renderhtml|html|htmlrender|playhtml)\b/i, '').trim();
    const isPlayShortcut = cmd === '.playhtml';
    const renderOpts: {
      mode: HtmlFileRenderMode | 'live';
      liveViewport: LiveWebMode;
      durationSec: number;
    } = {
      mode: isPlayShortcut ? 'live' : 'desktop',
      liveViewport: 'mobile',
      durationSec: 4,
    };
    let remainingInline = rawBody;

    const consumeFlagToken = (tok: string): boolean => {
      const low = tok.toLowerCase();
      if (low === 'mobile' || low === '--mobile' || low === 'hp') {
        if (renderOpts.mode === 'live') renderOpts.liveViewport = 'mobile';
        else renderOpts.mode = 'mobile';
        return true;
      }
      if (low === 'desktop' || low === '--desktop' || low === 'pc') {
        if (renderOpts.mode === 'live') renderOpts.liveViewport = 'desktop';
        else renderOpts.mode = 'desktop';
        return true;
      }
      if (low === 'full' || low === '--full' || low === 'fullpage') {
        renderOpts.mode = 'full';
        return true;
      }
      if (low === 'mp4' || low === '--mp4' || low === 'video' || low === 'vid') {
        renderOpts.mode = 'mp4';
        return true;
      }
      if (low === 'pdf' || low === '--pdf') {
        renderOpts.mode = 'pdf';
        return true;
      }
      if (low === 'live' || low === '--live' || low === 'play' || low === 'interaktif') {
        renderOpts.mode = 'live';
        return true;
      }
      const durMatch = low.match(/^([2-8])s$/);
      if (durMatch) {
        renderOpts.durationSec = Number.parseInt(durMatch[1], 10);
        return true;
      }
      return false;
    };

    if (rawBody) {
      const codeStartIdx = rawBody.search(/<|```/);
      if (codeStartIdx === -1) {
        const toks = rawBody.split(/\s+/).filter(Boolean);
        const kept: string[] = [];
        for (const t of toks) {
          if (!consumeFlagToken(t)) kept.push(t);
        }
        remainingInline = kept.join(' ').trim();
      } else {
        const prefix = rawBody.slice(0, codeStartIdx).trim();
        const codePart = rawBody.slice(codeStartIdx).trim();
        if (prefix) {
          const toks = prefix.split(/\s+/).filter(Boolean);
          const kept: string[] = [];
          for (const t of toks) {
            if (!consumeFlagToken(t)) kept.push(t);
          }
          remainingInline = [kept.join(' ').trim(), codePart].filter(Boolean).join('\n').trim();
        } else {
          remainingInline = codePart;
        }
      }
    }

    const resolvedHtml = await resolveTextOrRepliedFile(remainingInline, 500_000);
    if (resolvedHtml.binaryRejected) {
      await sendText(waJid, `❌ ${resolvedHtml.binaryRejected}`);
      return 'failed';
    }

    let htmlInput = resolvedHtml.text.trim();
    const fenceMatch = htmlInput.match(/^```(?:html|htm|svg|xml|txt)?\s*\n([\s\S]*?)\n?```$/i);
    if (fenceMatch) {
      htmlInput = fenceMatch[1].trim();
    }

    if (!htmlInput) {
      await sendButtons(waJid, {
        title: 'RENDER FILE HTML (.renderhtml)',
        body: [
          'Reply file *.html / .htm / .svg / .txt* (maks 500 KB) atau tempel kode HTML langsung untuk dirender jadi Gambar, Video MP4, PDF A4, atau *Live Web Interaktif* yang bisa disentuh di WA!',
          '',
          '📌 *Cara Pakai (Reply File HTML):*',
          '• *.renderhtml* — Screenshot Desktop HD',
          '• *.renderhtml mobile* — Screenshot tampilan HP',
          '• *.renderhtml full* — Screenshot Full Page panjang',
          '• *.renderhtml mp4 5s* — Rekam animasi HTML jadi MP4 (2–8d)',
          '• *.renderhtml pdf* — Cetak HTML jadi file PDF A4',
          '• *.renderhtml live* / *.playhtml* — Buka HTML jadi *Live Web* bisa diklik!',
          '',
          '💡 Bisa juga langsung ketik: *.renderhtml <h1>Halo Dunia!</h1>*',
        ].join('\n'),
        footer: 'BAXDEV HTML ENGINE',
        buttons: [
          {
            id: '.renderhtml <div style="padding:48px;background:linear-gradient(135deg,#0f172a,#1e293b);color:#fff;font-family:sans-serif;text-align:center;min-height:100vh;display:flex;flex-direction:column;justify-content:center;align-items:center"><h1 style="font-size:48px;margin:0;color:#8cfe00">BAXDEV HTML LIVE</h1><p style="font-size:20px;opacity:.85">Contoh render HTML langsung dari WhatsApp</p></div>',
            text: '🖼️ Tes Render HTML',
          },
          {
            id: '.playhtml <div style="padding:36px;background:#0f172a;color:#fff;font-family:sans-serif;text-align:center;min-height:100vh"><h2>Demo HTML Interaktif</h2><p id="cnt" style="font-size:28px;color:#8cfe00">Klik: 0</p><button onclick="window.c=(window.c||0)+1;document.getElementById(\'cnt\').textContent=\'Klik: \'+window.c" style="padding:16px 28px;font-size:18px;border:none;border-radius:12px;background:#8cfe00;color:#000;font-weight:700">Sentuh Saya</button></div>',
            text: '👆 Tes Live HTML',
          },
        ],
      });
      return 'failed';
    }

    if (renderOpts.mode === 'live') {
      const waitKey = await sendText(
        waJid,
        `👆 Membuka *HTML Live Interaktif* (${renderOpts.liveViewport.toUpperCase()})${resolvedHtml.fileName ? ` dari *${resolvedHtml.fileName}*` : ''}...`,
      );
      try {
        const frame = await openLiveWebHtmlSession(
          waJid,
          waPhone,
          htmlInput,
          resolvedHtml.fileName || 'HTML Live Preview',
          renderOpts.liveViewport,
        );
        await sendLiveWebCard(frame);
        store.addLog(
          'INFO',
          'BOT_RENDERHTML',
          `[${platformLabel}] Opened HTML live preview (${renderOpts.liveViewport}, ${frame.elements.length} pins) for ${waPhone}`,
        );
        return 'success';
      } catch (err) {
        await sendText(
          waJid,
          `❌ Gagal membuka HTML live: ${err instanceof Error ? err.message : 'terjadi kesalahan'}`,
        );
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
    }

    const waitKey = await sendText(
      waJid,
      renderOpts.mode === 'mp4'
        ? `🎬 Merender HTML menjadi video MP4 (${renderOpts.durationSec}d)...`
        : renderOpts.mode === 'pdf'
          ? `📄 Mencetak HTML menjadi dokumen PDF A4...`
          : `🖼️ Merender HTML (${renderOpts.mode.toUpperCase()})${resolvedHtml.fileName ? ` · *${resolvedHtml.fileName}*` : ''}...`,
    );

    try {
      const res = await renderHtmlFileToMedia(htmlInput, {
        mode: renderOpts.mode,
        durationSec: renderOpts.durationSec,
      });
      const caption = [
        res.kind === 'mp4'
          ? '🎬 *RENDER HTML → MP4*'
          : res.kind === 'pdf'
            ? '📄 *RENDER HTML → PDF*'
            : '🖼️ *RENDER HTML → GAMBAR*',
        `📝 Judul : *${truncateSafe(res.title || resolvedHtml.fileName || 'HTML Preview', 80)}*`,
        ...(resolvedHtml.fileName ? [`📎 File  : ${resolvedHtml.fileName}`] : []),
        `📐 Mode  : ${res.mode.toUpperCase()} (${res.width}×${res.height}) · ⏱️ ${(res.elapsedMs / 1000).toFixed(1)}s`,
        ...(res.consoleErrors.length > 0
          ? [`⚠️ Catatan: ${res.consoleErrors.length} pesan error script di halaman`]
          : []),
      ].join('\n');

      if (res.kind === 'pdf') {
        const baseName = (resolvedHtml.fileName || 'render-html')
          .replace(/\.(html?|svg|txt)$/i, '')
          .replace(/[^a-z0-9._-]/gi, '_')
          .slice(0, 48) || 'render-html';
        await sendDocument(waJid, res.buffer, `${baseName}.pdf`, 'application/pdf', caption);
      } else if (res.kind === 'mp4') {
        if (sendVideo) {
          await sendVideo(waJid, res.buffer, caption);
        } else {
          await sendDocument(waJid, res.buffer, 'render-html.mp4', 'video/mp4', caption);
        }
      } else if (sendImage) {
        await sendImage(waJid, res.buffer, caption);
      } else {
        await sendDocument(waJid, res.buffer, 'render-html.png', 'image/png', caption);
      }
      store.addLog(
        'INFO',
        'BOT_RENDERHTML',
        `[${platformLabel}] Rendered HTML (${res.mode}/${res.kind}) in ${res.elapsedMs}ms for ${waPhone}`,
      );
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `❌ Gagal merender HTML: ${err instanceof Error ? err.message : 'terjadi kesalahan'}`,
      );
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (
    cmd === '.cloneweb' ||
    cmd === '.clone' ||
    cmd === '.saveweb' ||
    cmd === '.grabweb'
  ) {
    const inlineCloneArg = effectiveRawText.replace(/^\.(cloneweb|clone|saveweb|grabweb)\b/i, '').trim();
    const resolvedClone = inlineCloneArg
      ? { text: inlineCloneArg, binaryRejected: false }
      : await resolveTextOrRepliedFile('', 16_000);
    const cloneText = resolvedClone.binaryRejected ? '' : resolvedClone.text.trim();
    const targetCloneUrl = extractFirstHttpUrl(cloneText) || (cloneText.split(/\s+/)[0] || '');

    if (!targetCloneUrl) {
      await sendButtons(waJid, {
        title: 'CLONE WEBSITE (.cloneweb)',
        body: [
          'Ambil halaman website publik beserta tampilan DOM & stylesheet CSS yang bisa di-inline menjadi satu file *.html* siap dibuka atau dirender ulang dengan *.renderhtml*.',
          '',
          '📌 *Cara Pakai:*',
          '• *.cloneweb https://example.com*',
          '• *.clone https://news.ycombinator.com*',
          '• Atau reply pesan berisi link lalu ketik *.cloneweb*',
          '',
          '💡 Hasil berupa file *.html* + gambar preview + tombol cepat ke *.play*, *.ssfull*, dan *.web2pdf*.',
        ].join('\n'),
        footer: 'BAXDEV WEB CLONER',
        buttons: [
          { id: '.cloneweb https://example.com', text: '🧪 Tes example.com' },
          { id: '.cloneweb https://news.ycombinator.com', text: '📰 Tes Hacker News' },
        ],
      });
      return 'failed';
    }

    const waitKey = await sendText(
      waJid,
      `🧬 Meng-clone tampilan & CSS dari *${targetCloneUrl}*...`,
    );
    try {
      const res = await cloneWebsiteToHtml(targetCloneUrl);
      const sizeKb = (res.sizeBytes / 1024).toFixed(1);
      const docCaption = [
        '🧬 *CLONE WEBSITE (.html)*',
        `🌐 Judul  : *${truncateSafe(res.title, 80)}*`,
        `🔗 Sumber : ${res.finalUrl}`,
        `📦 Ukuran : ${sizeKb} KB · 🎨 ${res.inlinedStyles} CSS di-inline · 🧩 ${res.elementCount} elemen`,
        `⏱️ Waktu  : ${(res.elapsedMs / 1000).toFixed(1)}s`,
        '',
        '💡 Reply file ini dengan *.renderhtml mobile* / *.renderhtml pdf* / *.playhtml* untuk melihat atau menyentuh hasilnya!',
      ].join('\n');

      await sendDocument(
        waJid,
        res.htmlBuffer,
        res.fileName,
        'text/html; charset=utf-8',
        docCaption,
      );

      await sendButtons(waJid, {
        title: truncateSafe(`PREVIEW CLONE · ${res.title}`, 48),
        subtitle: `${sizeKb} KB · ${res.inlinedStyles} CSS di-inline`,
        body: `✅ Berhasil meng-clone *${truncateSafe(res.title, 70)}*\n🔗 ${res.finalUrl}\n📎 File *${res.fileName}* sudah dikirim di atas.`,
        footer: 'BAXDEV WEB CLONER',
        imageBuffer: res.previewBuffer,
        buttons: [
          { id: `.play ${res.finalUrl}`, text: '👆 Live Web' },
          { id: `.ssfull ${res.finalUrl}`, text: '📸 SS Full' },
          { id: `.web2pdf ${res.finalUrl}`, text: '📄 PDF' },
        ],
      });

      store.addLog(
        'INFO',
        'BOT_CLONEWEB',
        `[${platformLabel}] Cloned ${res.finalUrl} (${sizeKb} KB, ${res.inlinedStyles} styles) in ${res.elapsedMs}ms for ${waPhone}`,
      );
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `❌ Gagal clone website: ${err instanceof Error ? err.message : 'URL gagal diakses'}`,
      );
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (
    cmd === '.play' ||
    cmd === '.liveweb' ||
    cmd === '.weblive' ||
    cmd === '.browserplay'
  ) {
    const inlinePlayArg = effectiveRawText.replace(/^\.(play|liveweb|weblive|browserplay)\b/i, '').trim();
    const resolvedPlay = inlinePlayArg
      ? { text: inlinePlayArg, fileName: undefined, binaryRejected: false }
      : await resolveTextOrRepliedFile('', 500_000);
    const argStr = resolvedPlay.binaryRejected ? '' : resolvedPlay.text.trim();
    const activeSummary = getActiveLiveWebSummary(waJid, waPhone);

    // If user replied to an HTML/SVG file directly with ".play", open it in sandboxed live mode
    const repliedLooksHtml =
      !inlinePlayArg &&
      Boolean(argStr) &&
      (/\.(html?|svg)$/i.test(resolvedPlay.fileName || '') ||
        /^<!doctype\s+html/i.test(argStr) ||
        /^<html[\s>]/i.test(argStr));

    if (repliedLooksHtml) {
      const waitKey = await sendText(
        waJid,
        `👆 Membuka file HTML *${resolvedPlay.fileName || 'HTML Preview'}* dalam mode *Live Web*...`,
      );
      try {
        const frame = await openLiveWebHtmlSession(
          waJid,
          waPhone,
          argStr,
          resolvedPlay.fileName || 'HTML Live Preview',
          'mobile',
        );
        await sendLiveWebCard(frame);
        store.addLog(
          'INFO',
          'BOT_LIVEWEB',
          `[${platformLabel}] Opened replied HTML live (${frame.elements.length} pins) for ${waPhone}`,
        );
        return 'success';
      } catch (err) {
        await sendText(
          waJid,
          `❌ Gagal membuka HTML live: ${err instanceof Error ? err.message : 'error'}`,
        );
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
    }

    if (!argStr) {
      if (activeSummary) {
        try {
          const frame = await controlLiveWeb(waJid, waPhone, 'reload');
          await sendLiveWebCard(frame);
          return 'success';
        } catch (err) {
          await sendText(waJid, `❌ Gagal menyegarkan sesi web: ${err instanceof Error ? err.message : 'error'}`);
          return 'failed';
        }
      }
      await sendButtons(waJid, {
        title: 'LIVE WEB INTERAKTIF (.play)',
        body: [
          'Tampilkan & *sentuh langsung* halaman web live di dalam pesan WhatsApp — lengkap dengan pin sentuh, klik link/tombol, ketik input, scroll, animasi MP4, dan tombol *Buka Web Live* di browser in-app WA!',
          '',
          '📌 *Cara Pakai:*',
          '• *.play https://wikipedia.org* — Buka web live mode HP',
          '• *.play https://github.com desktop* — Mode layar Desktop',
          '• Reply file *.html* lalu ketik *.play* — Buka HTML lokal live!',
          '• *.play tap 3* (atau balas *3*) — Sentuh elemen nomor 3',
          '• *.play type 1 jakarta* — Ketik teks ke kolom input 1',
          '• *.play search 1 berita* — Ketik + tekan Enter otomatis',
          '• *.play down* / *up* / *back* / *reload* — Navigasi halaman',
          '• *.play click 50% 35%* — Sentuh titik koordinat layar',
          '• *.play anim 4* — Rekam web berjalan jadi MP4 (2–6d)',
          '• *.play stop* — Tutup sesi browser live',
        ].join('\n'),
        footer: 'BAXDEV LIVE WEB',
        buttons: [
          { id: '.play https://id.wikipedia.org', text: '🌐 Wikipedia Live' },
          { id: '.play https://github.com', text: '💻 GitHub Live' },
          { id: '.play https://news.ycombinator.com', text: '📰 Hacker News' },
        ],
      });
      return 'failed';
    }

    // If user replied to a text message with ".play" (no inline arg), extract first URL from quoted text
    const effectivePlayArg = !inlinePlayArg ? extractFirstHttpUrl(argStr) || argStr : argStr;
    const parts = effectivePlayArg.split(/\s+/).filter(Boolean);
    const firstLow = (parts[0] || '').toLowerCase();

    // Stop / close session
    if (firstLow === 'stop' || firstLow === 'close' || firstLow === 'tutup' || firstLow === 'keluar') {
      const closed = await closeLiveWebSession(waJid, waPhone);
      await sendText(
        waJid,
        closed
          ? '✅ Sesi *Live Web* ditutup dan memori browser sudah dibersihkan.'
          : 'ℹ️ Tidak ada sesi Live Web yang sedang aktif.',
      );
      return 'success';
    }

    // Record live animation MP4 clip
    if (firstLow === 'anim' || firstLow === 'live' || firstLow === 'video' || firstLow === 'mp4') {
      const sec = Number.parseInt(parts[1] || '4', 10) || 4;
      const waitKey = await sendText(waJid, `🎬 Merekam tampilan live web berjalan (${Math.max(2, Math.min(6, sec))} detik MP4)...`);
      try {
        const clip = await recordLiveWebClip(waJid, waPhone, sec);
        const caption = [
          '🎬 *LIVE WEB CLIP (MP4)*',
          `🌐 ${truncateSafe(clip.title, 80)}`,
          `🔗 ${clip.url}`,
          `⏱️ Durasi ${clip.durationSec}s · ${clip.mode.toUpperCase()}`,
        ].join('\n');
        if (sendVideo) {
          await sendVideo(waJid, clip.videoBuffer, caption);
        } else {
          await sendText(waJid, caption);
        }
        return 'success';
      } catch (err) {
        await sendText(waJid, `❌ Gagal merekam live web: ${err instanceof Error ? err.message : 'error'}`);
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
    }

    // Navigation / display actions on active session
    const controlMap: Record<string, Parameters<typeof controlLiveWeb>[2]> = {
      down: 'down',
      scroll: 'down',
      bawah: 'down',
      up: 'up',
      atas: 'up',
      top: 'top',
      bottom: 'bottom',
      back: 'back',
      kembali: 'back',
      fwd: 'fwd',
      forward: 'fwd',
      maju: 'fwd',
      reload: 'reload',
      refresh: 'reload',
      pins: 'pins',
      pin: 'pins',
      clean: 'clean',
      bersih: 'clean',
      mobile: 'mobile',
      hp: 'mobile',
      desktop: 'desktop',
      pc: 'desktop',
    };

    const normalizedTwoWord = `${firstLow} ${(parts[1] || '').toLowerCase()}`.trim();
    const mappedControl =
      normalizedTwoWord === 'scroll down' || normalizedTwoWord === 'scroll bawah'
        ? 'down'
        : normalizedTwoWord === 'scroll up' || normalizedTwoWord === 'scroll atas'
          ? 'up'
          : normalizedTwoWord === 'muat ulang'
            ? 'reload'
            : controlMap[firstLow];

    if (mappedControl && !(firstLow === 'mobile' || firstLow === 'desktop' ? parts.length >= 2 && /[./]/.test(parts[1]) : false)) {
      const waitKey = await sendText(waJid, '⏳ Memperbarui layar web live...');
      try {
        const frame = await controlLiveWeb(waJid, waPhone, mappedControl);
        await sendLiveWebCard(frame);
        return 'success';
      } catch (err) {
        await sendText(waJid, `❌ ${err instanceof Error ? err.message : 'Gagal mengontrol sesi web live'}`);
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
    }

    // Tap numbered element: ".play tap 3" or ".play 3"
    if (firstLow === 'tap' || firstLow === 'klik' || /^\d{1,2}$/.test(firstLow)) {
      const idxRaw = /^\d{1,2}$/.test(firstLow) ? firstLow : parts[1] || '';
      const idx = Number.parseInt(idxRaw, 10);
      if (!Number.isFinite(idx) || idx < 1) {
        await sendText(waJid, 'Format: *.play tap <nomor>*\nContoh: *.play tap 3*');
        return 'failed';
      }
      const waitKey = await sendText(waJid, `👆 Menyentuh elemen *[${idx}]* di web live...`);
      try {
        const frame = await tapLiveWebElement(waJid, waPhone, idx);
        await sendLiveWebCard(frame);
        return 'success';
      } catch (err) {
        await sendText(waJid, `❌ ${err instanceof Error ? err.message : 'Gagal menyentuh elemen'}`);
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
    }

    // Click coordinates: ".play click 200 350" or ".play click 50% 30%"
    if (firstLow === 'click' || firstLow === 'xy') {
      if (parts.length < 3) {
        await sendText(waJid, 'Format: *.play click <x> <y>*\nContoh: *.play click 50% 40%* atau *.play click 200 320*');
        return 'failed';
      }
      const waitKey = await sendText(waJid, `👆 Menyentuh titik (${parts[1]}, ${parts[2]})...`);
      try {
        const frame = await clickLiveWebCoordinates(waJid, waPhone, parts[1], parts[2]);
        await sendLiveWebCard(frame);
        return 'success';
      } catch (err) {
        await sendText(waJid, `❌ ${err instanceof Error ? err.message : 'Gagal menyentuh koordinat'}`);
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
    }

    // Type / search into input element
    if (firstLow === 'type' || firstLow === 'ketik' || firstLow === 'isi' || firstLow === 'search' || firstLow === 'cari') {
      const pressEnter = firstLow === 'search' || firstLow === 'cari';
      let targetIdx: number | undefined;
      let textPayload = '';
      if (parts.length >= 3 && /^\d{1,2}$/.test(parts[1])) {
        targetIdx = Number.parseInt(parts[1], 10);
        textPayload = parts.slice(2).join(' ');
      } else {
        textPayload = parts.slice(1).join(' ');
      }
      if (!textPayload) {
        await sendText(waJid, `Format: *.play ${firstLow} [nomor] <teks>*\nContoh: *.play search 1 cuaca hari ini*`);
        return 'failed';
      }
      const waitKey = await sendText(waJid, `⌨️ Mengetik "${truncateSafe(textPayload, 32)}" di web live...`);
      try {
        const frame = await typeIntoLiveWebElement(waJid, waPhone, textPayload, {
          index: targetIdx,
          pressEnter,
        });
        await sendLiveWebCard(frame);
        return 'success';
      } catch (err) {
        await sendText(waJid, `❌ ${err instanceof Error ? err.message : 'Gagal mengetik ke input'}`);
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
    }

    // Open a new URL (supports optional "desktop"/"mobile" flag or "go"/"url"/"open" prefix)
    const strippedParts =
      firstLow === 'url' || firstLow === 'go' || firstLow === 'open' || firstLow === 'buka'
        ? parts.slice(1)
        : parts;

    let openMode: LiveWebMode = 'mobile';
    let targetUrl = '';
    for (const tok of strippedParts) {
      const low = tok.toLowerCase();
      if (low === 'desktop' || low === '--desktop' || low === 'pc') {
        openMode = 'desktop';
      } else if (low === 'mobile' || low === '--mobile' || low === 'hp') {
        openMode = 'mobile';
      } else if (!targetUrl) {
        targetUrl = tok;
      }
    }

    if (!targetUrl) {
      await sendText(waJid, 'Format: *.play <link web>* `[mobile|desktop]`\nContoh: *.play https://wikipedia.org*');
      return 'failed';
    }

    const waitKey = await sendText(
      waJid,
      `🌐 Membuka *Live Web Interaktif* (${openMode.toUpperCase()}) untuk *${targetUrl}*...`,
    );
    try {
      const frame = await openLiveWebSession(waJid, waPhone, targetUrl, openMode);
      await sendLiveWebCard(frame);
      store.addLog(
        'INFO',
        'BOT_LIVEWEB',
        `[${platformLabel}] Opened live web ${frame.url} (${frame.mode}, ${frame.elements.length} pins) for ${waPhone}`,
      );
      return 'success';
    } catch (err) {
      await sendText(
        waJid,
        `❌ Gagal membuka live web: ${err instanceof Error ? err.message : 'URL gagal diakses'}`,
      );
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (
    cmd === '.ssweb' ||
    cmd === '.ss' ||
    cmd === '.ssmobile' ||
    cmd === '.ssfull' ||
    cmd === '.ssvid' ||
    cmd === '.ssmp4'
  ) {
    const inlineSsArg = rawText.replace(/^\.[a-z0-9_-]+\b/i, '').trim();
    const resolvedSs = await resolveTextOrRepliedFile(inlineSsArg, 16_000);
    const argText = resolvedSs.binaryRejected ? '' : resolvedSs.text;
    const tokens = argText.split(/\s+/).filter(Boolean);

    let mode: SsWebMode =
      cmd === '.ssmobile'
        ? 'mobile'
        : cmd === '.ssfull'
          ? 'full'
          : cmd === '.ssvid' || cmd === '.ssmp4'
            ? 'mp4'
            : 'desktop';

    let targetUrl = '';
    for (const tok of tokens) {
      const low = tok.toLowerCase();
      if (low === 'mobile' || low === '--mobile' || low === 'hp') {
        mode = 'mobile';
      } else if (low === 'full' || low === '--full' || low === 'fullpage') {
        mode = 'full';
      } else if (low === 'mp4' || low === '--mp4' || low === 'video' || low === 'vid') {
        mode = 'mp4';
      } else if (low === 'desktop' || low === '--desktop' || low === 'pc') {
        mode = 'desktop';
      } else if (!targetUrl) {
        targetUrl = tok;
      }
    }

    if (!targetUrl) {
      await sendButtons(waJid, {
        title: 'SCREENSHOT WEBSITE & VIDEO WEB',
        body: [
          'Tangkap tampilan website apapun dalam resolusi HD — mode Desktop, Mobile, Full Page, atau Video Scroll MP4!',
          '',
          '📌 *Cara Pakai:*',
          '• *.ssweb https://google.com* (Screenshot Desktop)',
          '• *.ssmobile https://tiktok.com* (Tampilan HP)',
          '• *.ssfull https://wikipedia.org* (Screenshot Halaman Penuh)',
          '• *.ssvid https://github.com* / *.ssweb github.com mp4* (Video Scroll MP4)',
        ].join('\n'),
        buttons: [
          { id: '.ssweb https://github.com', text: 'Tes SS Desktop' },
          { id: '.ssmobile https://wikipedia.org', text: 'Tes SS Mobile' },
          { id: '.ssvid https://github.com', text: 'Tes Video MP4' },
        ],
      });
      return 'failed';
    }

    const waitKey = await sendText(
      waJid,
      mode === 'mp4'
        ? `🎬 Sedang merekam video scroll halaman *${targetUrl}* menjadi MP4...`
        : `📸 Sedang mengambil screenshot web *${targetUrl}* (${mode})...`,
    );

    try {
      const res = await captureWebsiteMedia(targetUrl, mode);
      const caption = [
        res.kind === 'mp4' ? '🎬 *SS WEB VIDEO (MP4)*' : '📸 *SCREENSHOT WEBSITE*',
        `🌐 Judul : *${res.title.slice(0, 90)}*`,
        `🔗 URL   : ${res.finalUrl}`,
        `📐 Mode  : ${res.mode.toUpperCase()} (${res.width}×${res.height}) · ⏱️ ${(res.elapsedMs / 1000).toFixed(1)}s`,
      ].join('\n');

      if (res.kind === 'mp4') {
        if (sendVideo) {
          await sendVideo(waJid, res.buffer, caption);
        } else {
          await sendText(waJid, caption);
        }
      } else if (sendImage) {
        await sendImage(waJid, res.buffer, caption);
      } else {
        await sendText(waJid, caption, res.buffer);
      }
      store.addLog('INFO', 'BOT_SSWEB', `[${platformLabel}] Captured ${res.mode} (${res.kind}) ${res.finalUrl} in ${res.elapsedMs}ms`);
      return 'success';
    } catch (err) {
      await sendText(waJid, `❌ Gagal screenshot web: ${err instanceof Error ? err.message : 'URL gagal diakses'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (
    cmd === '.renderjs' ||
    cmd === '.renderjsx' ||
    cmd === '.motionjsx' ||
    cmd === '.motionmp4' ||
    cmd === '.jsxmotion' ||
    cmd === '.framermp4' ||
    cmd === '.jsx' ||
    cmd === '.jsximg' ||
    cmd === '.jsxmp4' ||
    cmd === '.tsx' ||
    cmd === '.tsximg' ||
    cmd === '.tsxmp4' ||
    cmd === '.reactmp4' ||
    cmd === '.remotion' ||
    cmd === '.remotionimg' ||
    cmd === '.remotionmp4' ||
    cmd === '.runjs' ||
    cmd === '.jsimg' ||
    cmd === '.jsmp4' ||
    cmd === '.html2img' ||
    cmd === '.html2mp4' ||
    cmd === '.web2img' ||
    cmd === '.web2mp4'
  ) {
    let bodyAfterCmd = rawText.replace(/^\.[a-z0-9_-]+\b/i, '').trim();
    const isMotionCommand =
      cmd === '.motionjsx' ||
      cmd === '.motionmp4' ||
      cmd === '.jsxmotion' ||
      cmd === '.framermp4';
    const isJsxCommand =
      isMotionCommand ||
      cmd === '.renderjsx' ||
      cmd === '.jsx' ||
      cmd === '.jsximg' ||
      cmd === '.jsxmp4' ||
      cmd === '.tsx' ||
      cmd === '.tsximg' ||
      cmd === '.tsxmp4' ||
      cmd === '.reactmp4';

    let format: RenderJsFormat =
      cmd === '.jsimg' ||
      cmd === '.html2img' ||
      cmd === '.web2img' ||
      cmd === '.remotionimg' ||
      cmd === '.jsximg' ||
      cmd === '.tsximg'
        ? 'img'
        : isMotionCommand ||
            cmd === '.jsmp4' ||
            cmd === '.html2mp4' ||
            cmd === '.web2mp4' ||
            cmd === '.remotionmp4' ||
            cmd === '.renderjsx' ||
            cmd === '.jsxmp4' ||
            cmd === '.tsxmp4' ||
            cmd === '.reactmp4'
          ? 'mp4'
          : 'auto';

    let width: number | undefined;
    let height: number | undefined;
    let durationSec: number | undefined;

    // Parse optional leading mode/size/duration flags e.g. ".motionjsx 6s 9:16 ..." or ".renderjs mp4 5s ..."
    for (let pass = 0; pass < 4; pass += 1) {
      const mFlag = bodyAfterCmd.match(/^(?:--)?(img|png|jpg|mp4|video|16:9|9:16|1:1|([1-9]|1[0-9]|20)s)\b\s*/i);
      if (!mFlag) break;
      const tok = mFlag[1].toLowerCase();
      if (tok === 'img' || tok === 'png' || tok === 'jpg') {
        format = 'img';
      } else if (tok === 'mp4' || tok === 'video') {
        format = 'mp4';
      } else if (tok === '16:9') {
        width = 960;
        height = 540;
      } else if (tok === '9:16') {
        width = 540;
        height = 960;
      } else if (tok === '1:1') {
        width = 720;
        height = 720;
      } else if (tok.endsWith('s')) {
        durationSec = Math.max(1, Math.min(20, Number.parseInt(tok, 10) || 4));
        format = 'mp4';
      }
      bodyAfterCmd = bodyAfterCmd.slice(mFlag[0].length);
    }

    // Support demo preset: ".motionjsx demo", ".renderjsx demo jsx", or ".renderjs demo galaxy"
    const demoMatch = bodyAfterCmd.match(/^demo(?:\s+([a-z0-9_-]+))?$/i);
    if (demoMatch) {
      const demoKey = (
        demoMatch[1] || (isMotionCommand ? 'motion' : isJsxCommand ? 'jsx' : 'galaxy')
      ).toLowerCase();
      const demo = RENDER_JS_DEMOS[demoKey];
      if (!demo) {
        await sendText(
          waJid,
          `Demo *${demoKey}* tidak ditemukan.\nPilihan demo: ${Object.keys(RENDER_JS_DEMOS).map((k) => `\`${k}\``).join(', ')}`,
        );
        return 'failed';
      }
      bodyAfterCmd = demo.code;
      if (format === 'auto') format = demo.format;
    }

    // Prioritize replied/attached code file (.js/.jsx/.tsx/.html/.svg/.txt) over quoted caption text
    const resolvedRender = await resolveTextOrRepliedFile(bodyAfterCmd, 100_000);
    if (resolvedRender.binaryRejected) {
      await sendText(waJid, `❌ ${resolvedRender.binaryRejected}`);
      return 'failed';
    }
    let codeInput = resolvedRender.text;

    // Strip markdown code fences if user pasted ```jsx ... ```
    const fenceMatch = codeInput.match(/^```[a-z0-9_-]*[ \t]*(?:\r?\n)?([\s\S]*?)(?:\r?\n)?```$/i);
    if (fenceMatch) {
      codeInput = fenceMatch[1].trim();
    }

    if (!codeInput) {
      await sendButtons(waJid, {
        title: isMotionCommand
          ? 'BAXDEV MOTION JSX -> VIDEO MP4'
          : 'BAXDEV RENDER JSX, REMOTION, JS & HTML ENGINE',
        body: [
          'Jalankan & render kode *Motion JSX (`motion/react` / `framer-motion`) / React / Remotion / Canvas 2D / HTML+CSS* menjadi *Video MP4* atau *Gambar PNG*!',
          '',
          '📌 *Cara Pakai:*',
          '• *.motionjsx [5s] [9:16|16:9|1:1] <kode>* — Render animasi `motion/react` / `framer-motion` ke *MP4*',
          '• *.renderjsx [5s] [9:16|16:9|1:1] <kode jsx>* — Render JSX langsung ke *MP4* (1–20 detik)',
          '• *.jsxmp4 <kode>* / *.tsxmp4 <kode>* / *.reactmp4 <kode>* — Paksa output MP4',
          '• *.jsx <kode>* / *.jsximg <kode>* — Auto atau paksa output PNG',
          '• *.renderjs <kode>* / *.remotion <kode>* — Support JS, Canvas & Remotion',
          '• Reply pesan/file *.jsx / .tsx / .js / .html* dengan *.motionjsx* atau *.renderjsx*',
          '',
          '🎬 *Support Motion & Remotion API:* `motion.div`, `initial`, `animate`, `transition` (spring, delay, repeat, keyframes), `AnimatePresence`, `AbsoluteFill`, `useCurrentFrame`, `useVideoConfig`, `interpolate`, `spring`, `Sequence`, atau snippet `<div style={{...}}>Halo</div>` langsung!',
          '🎨 *Variabel Canvas siap pakai:* `canvas`, `ctx`, `W`, `H`, serta `function draw(t, frame, ctx)`!',
        ].join('\n'),
        listButton: {
          title: 'Coba Demo Motion / JSX / JS',
          sections: [
            {
              title: 'PRESET DEMO INTERAKTIF (IMG & MP4)',
              rows: Object.entries(RENDER_JS_DEMOS).map(([key, d]) => ({
                id: `.renderjs demo ${key}`,
                title: `${d.label}`,
                description: `Jalankan demo ${key} -> output ${d.format.toUpperCase()}`,
              })),
            },
          ],
        },
        buttons: [
          { id: '.motionjsx demo motion', text: 'Demo Motion MP4' },
          { id: '.renderjsx demo jsx', text: 'Demo JSX MP4' },
          { id: '.renderjs demo remotion', text: 'Demo Remotion MP4' },
        ],
      });
      return 'failed';
    }

    const waitKey = await sendText(
      waJid,
      format === 'img'
        ? '🖼️ Sedang merender kode JSX/JS/HTML menjadi gambar PNG...'
        : isMotionCommand
          ? '🎬 Sedang merender Motion JSX (`motion/react` / `framer-motion`) menjadi video MP4...'
          : isJsxCommand
            ? '🎬 Sedang mengompilasi & merender JSX/TSX menjadi video MP4...'
            : '⚙️ Sedang mengeksekusi & merender kode JS/JSX/HTML (IMG / MP4)...',
    );

    try {
      const res = await renderJsToMedia(codeInput, { format, width, height, durationSec });
      const logsLine = res.consoleLogs.length
        ? `\n💬 Log : _${res.consoleLogs.slice(0, 3).join(' | ').slice(0, 180)}_`
        : '';
      const headerLabel =
        res.kind === 'mp4'
          ? isMotionCommand
            ? '🎬 *MOTION JSX -> VIDEO MP4*'
            : isJsxCommand
              ? '🎬 *RENDER JSX -> VIDEO MP4*'
              : '🎬 *RENDER JS -> VIDEO MP4*'
          : isJsxCommand
            ? '🖼️ *RENDER JSX -> GAMBAR PNG*'
            : '🖼️ *RENDER JS -> GAMBAR PNG*';
      const caption = [
        headerLabel,
        `📐 Resolusi : ${res.width}×${res.height}${res.kind === 'mp4' ? ` · ${res.durationSec}s` : ''}`,
        `⏱️ Proses   : ${(res.elapsedMs / 1000).toFixed(1)}s${logsLine}`,
      ].join('\n');

      if (res.kind === 'mp4') {
        if (sendVideo) {
          await sendVideo(waJid, res.buffer, caption);
        } else {
          await sendText(waJid, caption);
        }
      } else if (sendImage) {
        await sendImage(waJid, res.buffer, caption);
      } else {
        await sendText(waJid, caption, res.buffer);
      }
      store.addLog('INFO', 'BOT_RENDERJS', `[${platformLabel}] Rendered ${isMotionCommand ? 'MotionJSX->' : isJsxCommand ? 'JSX->' : ''}${res.kind} (${res.width}x${res.height}) for +${waPhone} in ${res.elapsedMs}ms`);
      return 'success';
    } catch (err) {
      await sendText(waJid, `❌ Gagal merender ${isMotionCommand ? 'Motion JSX' : isJsxCommand ? 'JSX' : 'JS'}: ${err instanceof Error ? err.message : 'error eksekusi'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.codeimg' || cmd === '.carbon') {
    const resolvedCode = await resolveTextOrRepliedFile(rawText.replace(/^\.(codeimg|carbon)\b/i, ''), 60_000);
    if (resolvedCode.binaryRejected) {
      await sendText(waJid, `❌ ${resolvedCode.binaryRejected}`);
      return 'failed';
    }
    let rawCode = resolvedCode.text;
    let docTitle = resolvedCode.fileName || 'snippet.ts';
    const fenceMatch = rawCode.match(/^```([a-zA-Z0-9_-]*)[ \t]*(?:\r?\n)?([\s\S]*?)(?:\r?\n)?```$/);
    if (fenceMatch) {
      if (fenceMatch[1] && !resolvedCode.fileName) docTitle = `snippet.${fenceMatch[1]}`;
      rawCode = fenceMatch[2].trim();
    }

    if (!rawCode) {
      await sendText(
        waJid,
        'Format: *.codeimg <kode>* (atau reply teks/file kode dengan *.codeimg*).\nContoh: *.codeimg console.log("Halo BaxDev!");*',
      );
      return 'failed';
    }

    const waitKey = await sendText(waJid, '💻 Sedang membuat gambar kartu kode...');
    try {
      const pngBuffer = await renderCodeCardImage(rawCode, docTitle);
      if (sendImage) {
        await sendImage(waJid, pngBuffer, `💻 *CODE SNIPPET* · _${docTitle}_`);
      } else {
        await sendText(waJid, `💻 *CODE SNIPPET* · _${docTitle}_`, pngBuffer);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `❌ Gagal membuat gambar kode: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.readweb' || cmd === '.scrape') {
    const resolvedRead = await resolveTextOrRepliedFile(rawText.replace(/^\.(readweb|scrape)\b/i, ''), 16_000);
    const targetUrl = resolvedRead.binaryRejected ? '' : resolvedRead.text;
    if (!targetUrl) {
      await sendText(waJid, 'Format: *.readweb <url>*\nContoh: *.readweb https://wikipedia.org/wiki/Indonesia*');
      return 'failed';
    }
    const waitKey = await sendText(waJid, `🔎 Membaca isi halaman *${targetUrl}*...`);
    try {
      const res = await readWebPageContent(targetUrl);
      const body = [
        `🌐 *${res.title.slice(0, 120)}*`,
        `🔗 ${res.finalUrl}`,
        res.description ? `📝 _${res.description.slice(0, 220)}_` : '',
        `🔗 Total link di halaman: ${res.linksCount} · ⏱️ ${(res.elapsedMs / 1000).toFixed(1)}s`,
        '',
        res.textContent || '(Halaman tidak memiliki teks yang dapat dibaca)',
      ]
        .filter(Boolean)
        .join('\n');
      await sendText(waJid, body.slice(0, 3900));
      return 'success';
    } catch (err) {
      await sendText(waJid, `❌ Gagal membaca web: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.whois' || cmd === '.rdap') {
    const domainArg = rawText.replace(/^\.(whois|rdap)\b/i, '').trim();
    if (!domainArg) {
      await sendText(waJid, 'Format: *.whois <domain>*\nContoh: *.whois google.com*');
      return 'failed';
    }
    const waitKey = await sendText(waJid, `🔍 Mengecek data WHOIS untuk *${domainArg}*...`);
    try {
      const info = await lookupWhoisDomain(domainArg);
      await sendButtons(waJid, {
        title: `WHOIS DOMAIN · ${info.domain.toUpperCase()}`,
        body: [
          `🌐 Domain     : *${info.domain}*`,
          `🏢 Registrar  : ${info.registrar}`,
          `📅 Dibuat     : ${info.createdAt}`,
          `🔄 Diperbarui : ${info.updatedAt}`,
          `⏳ Kadaluarsa : ${info.expiresAt}`,
          `🛡️ Status     : ${info.status.join(', ') || '-'}`,
          `🧭 NameServer : ${info.nameservers.join(', ') || '-'}`,
        ].join('\n'),
        buttons: [
          { id: `.ssweb https://${info.domain}`, text: 'Screenshot Web' },
          { id: `.cekweb ${info.domain}`, text: 'Cek DNS' },
        ],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `❌ Gagal cek WHOIS: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.web2pdf' || cmd === '.pdfweb') {
    const resolvedPdfUrl = await resolveTextOrRepliedFile(rawText.replace(/^\.(web2pdf|pdfweb)\b/i, ''), 16_000);
    const targetUrl = resolvedPdfUrl.binaryRejected ? '' : resolvedPdfUrl.text;
    if (!targetUrl) {
      await sendText(waJid, 'Format: *.web2pdf <url>*\nContoh: *.web2pdf https://wikipedia.org/wiki/Indonesia*');
      return 'failed';
    }
    const waitKey = await sendText(waJid, `📄 Mengonversi halaman *${targetUrl}* ke PDF A4...`);
    try {
      const res = await renderWebPageToPdf(targetUrl);
      const safeName = `${res.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40) || 'webpage'}.pdf`;
      await sendDocument(
        waJid,
        res.buffer,
        safeName,
        'application/pdf',
        `📄 *WEB TO PDF*\n🌐 *${res.title.slice(0, 90)}*\n🔗 ${res.finalUrl}\n⏱️ ${(res.elapsedMs / 1000).toFixed(1)}s`,
      );
      return 'success';
    } catch (err) {
      await sendText(waJid, `❌ Gagal mengonversi web ke PDF: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.html2pdf') {
    const resolvedHtmlPdf = await resolveTextOrRepliedFile(rawText.replace(/^\.html2pdf\b/i, ''), 80_000);
    if (resolvedHtmlPdf.binaryRejected) {
      await sendText(waJid, `❌ ${resolvedHtmlPdf.binaryRejected}`);
      return 'failed';
    }
    let rawContent = resolvedHtmlPdf.text;
    const fenceMatch = rawContent.match(/^```[a-z0-9_-]*[ \t]*(?:\r?\n)?([\s\S]*?)(?:\r?\n)?```$/i);
    if (fenceMatch) rawContent = fenceMatch[1].trim();

    if (!rawContent) {
      await sendText(
        waJid,
        'Format: *.html2pdf <kode html atau teks>* (atau reply teks/file .html).\nContoh: *.html2pdf <h1>Laporan BaxDev</h1><p>Siap cetak PDF!</p>*',
      );
      return 'failed';
    }
    const waitKey = await sendText(waJid, '📄 Membuat dokumen PDF A4...');
    try {
      const res = await renderHtmlToPdf(rawContent);
      await sendDocument(
        waJid,
        res.buffer,
        `baxdev-${Date.now()}.pdf`,
        'application/pdf',
        `📄 *HTML / TEKS TO PDF* · ⏱️ ${(res.elapsedMs / 1000).toFixed(1)}s`,
      );
      return 'success';
    } catch (err) {
      await sendText(waJid, `❌ Gagal membuat PDF: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.afk') {
    const reason = rawText.replace(/^\.afk\b/i, '').trim() || 'Sedang ada urusan sebentar';
    const displayName = senderName || formatUserId(waPhone);
    afkUsers.set(waPhone, {
      reason: reason.slice(0, 200),
      since: Date.now(),
      name: displayName,
    });
    await sendButtons(waJid, {
      title: 'MODE AFK DIAKTIFKAN',
      body: [
        '┌─❖ STATUS AFK AKTIF',
        `│ Pengguna : ${displayName}`,
        `│ Alasan   : ${reason.slice(0, 200)}`,
        '│ Info     : Bot akan memberi tahu otomatis jika ada yang mention/reply Anda.',
        '└─────────────────────',
      ].join('\n'),
      buttons: [{ id: '.menu', text: 'Menu Utama' }],
    });
    return 'success';
  }

  const sendNokosAppMenu = async () => {
    const apps = listNokosApps();
    const byCat = {
      chat: apps.filter((a) => a.category === 'chat' || a.category === 'google'),
      social: apps.filter((a) => a.category === 'social'),
      market: apps.filter((a) => a.category === 'market' || a.category === 'ewallet'),
      other: apps.filter((a) => a.category === 'gaming' || a.category === 'other'),
    };
    const fmt = (list: typeof apps) =>
      list.map((a) => `│ ▸ *${a.name}* — \`.nokosapp ${a.aliases[0]}\``);

    await sendButtons(waJid, {
      title: 'MENU NOKOS APP FRESH (.nokosapp)',
      subtitle: 'WhatsApp · Google · Facebook · IG · TG · Dll',
      body: [
        '┌─❖ *CHAT, GOOGLE & SOSMED*',
        ...fmt(byCat.chat),
        ...fmt(byCat.social),
        '├─────────────────────',
        '│ *MARKETPLACE & E-WALLET*',
        ...fmt(byCat.market),
        '├─────────────────────',
        '│ *GAMING & LAINNYA*',
        ...fmt(byCat.other),
        '├─────────────────────',
        '│ Tip negara spesifik: `.nokosapp wa indonesia`',
        '│ Daftar banyak nomor  : `.nokoslist indonesia`',
        `│ Filter SMS otomatis  : *hanya <= ${NOKOS_MAX_SMS_AGE_MINUTES} menit terakhir*`,
        '└─────────────────────',
      ].join('\n'),
      listButton: {
        title: 'Pilih Aplikasi Nokos',
        sections: [
          {
            title: 'CHAT, GOOGLE & SOSMED',
            rows: [...byCat.chat, ...byCat.social].map((a) => ({
              id: `.nokosapp ${a.aliases[0]}`,
              title: `${a.name} (.nokosapp ${a.aliases[0]})`,
              description: a.tip,
            })),
          },
          {
            title: 'MARKETPLACE, E-WALLET & LAINNYA',
            rows: [...byCat.market, ...byCat.other].map((a) => ({
              id: `.nokosapp ${a.aliases[0]}`,
              title: `${a.name} (.nokosapp ${a.aliases[0]})`,
              description: a.tip,
            })),
          },
        ],
      },
      buttons: [
        { id: '.nokosapp wa', text: 'WhatsApp' },
        { id: '.nokosapp google', text: 'Google' },
        { id: '.nokosapp fb', text: 'Facebook' },
      ],
    });
  };

  const sendNokosGachaCard = async (res: Awaited<ReturnType<typeof gachaLiveNokos>>) => {
    const {
      picked,
      messages,
      hiddenOldCount,
      hiddenUndatedCount,
      totalAvailable,
      freshCount,
      countriesScanned,
      app,
      alternatives,
    } = res;

    const freshTag = picked.freshLabel ? ` [${picked.freshLabel}]` : '';
    const msgStat =
      typeof picked.totalMessages === 'number' ? ` · ${picked.totalMessages} SMS total` : '';
    const smsLines =
      messages.length > 0
        ? messages.slice(0, 5).map((m, i) => {
            const otpPart = m.otp ? ` | OTP: *${m.otp}*` : '';
            const appTag = m.matchedApp ? `[${m.matchedApp}] ` : '';
            return `│ ${i + 1}. ${appTag}${m.sender} (${m.time})${otpPart}\n│    ${m.text.slice(0, 100)}`;
          })
        : [
            `│ Belum ada SMS masuk dalam *${NOKOS_MAX_SMS_AGE_MINUTES} menit terakhir*.` +
              (hiddenOldCount + hiddenUndatedCount > 0
                ? `\n│ (${hiddenOldCount + hiddenUndatedCount} SMS lama disembunyikan)`
                : ''),
          ];

    const altLines =
      alternatives.length > 0
        ? [
            '├─────────────────────',
            `│ Alternatif Fresh Lain (${alternatives.length} dari ${totalAvailable}):`,
            ...alternatives.slice(0, 5).map((n, i) => {
              const badge = n.freshLabel ? ` [${n.freshLabel}]` : '';
              return `│ ${i + 1}. ${n.displayNumber}${badge} (${n.country})`;
            }),
          ]
        : [];

    const fallbackNote =
      res.requestedCountry && res.requestedCountryMatched === false
        ? `\n│ Negara "${res.requestedCountry}" kosong, dialihkan ke pool fresh aktif.`
        : '';
    const scannedLine =
      countriesScanned.length > 1
        ? `\n│ Pool Negara: ${countriesScanned.slice(0, 5).join(', ')}`
        : '';
    const listCmd = `.nokoslist ${picked.countrySlug}`;

    const headerTitle = app
      ? `NOKOS ${app.shortName.toUpperCase()} · ${picked.country.toUpperCase()}`
      : `NOKOS FRESH ${picked.country.toUpperCase()}`;

    await sendButtons(waJid, {
      title: headerTitle,
      body: [
        `┌─❖ ${app ? `OPTIMAL UNTUK ${app.name.toUpperCase()}` : 'HASIL GACHA NOMOR FRESH LIVE'}`,
        `│ Nomor     : *${picked.displayNumber}*${freshTag}`,
        `│ Negara    : *${picked.country}*`,
        `│ Provider  : ${picked.provider}${msgStat}`,
        `│ Cek WA    : ${picked.waCheckUrl}`,
        `│ Pool Aktif: *${totalAvailable} nomor* (${freshCount} fresh)${scannedLine}${fallbackNote}`,
        ...(app ? [`│ Tip ${app.shortName}: ${app.tip}`] : []),
        '├─────────────────────',
        `│ Inbox SMS (<= ${NOKOS_MAX_SMS_AGE_MINUTES} menit lalu saja):`,
        ...smsLines,
        ...altLines,
        '├─────────────────────',
        `│ List lengkap: \`${listCmd}\` | Menu app: \`.nokosapp\``,
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.ceksms', text: 'Cek SMS (5 Mnt)' },
        { id: app ? `.nokosapp ${app.aliases[0]}` : '.nokosid', text: app ? `Gacha ${app.shortName} Lagi` : 'Nokos Indonesia' },
        { id: listCmd, text: 'List Banyak Nomor' },
      ],
    });
  };

  if (
    cmd === '.nokosapp' ||
    cmd === '.nokosapps' ||
    cmd === '.appnokos' ||
    cmd === '.menunokos'
  ) {
    if (restParts.length === 0 || /^(list|menu|help)$/i.test(restParts[0])) {
      await sendNokosAppMenu();
      return 'success';
    }
    const appQuery = restParts[0];
    const countryQuery = restParts.slice(1).join(' ').trim();
    const waitKey = await sendText(
      waJid,
      `Mencari nokos fresh untuk *${appQuery}*${countryQuery ? ` (${countryQuery})` : ''}...`,
    ).catch(() => null);
    try {
      const res = await gachaNokosForApp(waPhone, appQuery, countryQuery || undefined);
      await sendNokosGachaCard(res);
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal gacha nokos app: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.nokoslist' || cmd === '.listnokos') {
    const tokens = restParts.filter(Boolean);
    let page = 1;
    if (tokens.length > 0 && /^\d+$/.test(tokens[tokens.length - 1])) {
      page = Math.max(1, Number(tokens.pop()));
    }
    const countryFilter = tokens.join(' ').trim() || 'indonesia';
    const waitKey = await sendText(
      waJid,
      `Memuat daftar banyak nomor fresh (${countryFilter}) halaman ${page}...`,
    ).catch(() => null);
    try {
      const listRes = await listNokosNumbersByCountry(countryFilter, page, 15);
      const numLines = listRes.numbers.map((n, idx) => {
        const no = (listRes.page - 1) * listRes.pageSize + idx + 1;
        const badge = n.freshLabel ? ` [${n.freshLabel}]` : '';
        const smsInfo = typeof n.totalMessages === 'number' ? ` · ${n.totalMessages} SMS` : '';
        return `│ ${no}. *${n.displayNumber}*${badge}${smsInfo}`;
      });
      const nextPage = listRes.page < listRes.totalPages ? listRes.page + 1 : 1;
      await sendButtons(waJid, {
        title: `DAFTAR NOKOS ${listRes.countryLabel.toUpperCase()} (HAL ${listRes.page}/${listRes.totalPages})`,
        body: [
          `┌─❖ TOTAL *${listRes.totalAvailable} NOMOR* (${listRes.freshCount} FRESH)`,
          ...numLines,
          '├─────────────────────',
          `│ Cek SMS (<= 5 mnt): \`.ceksms <nomor>\``,
          `│ Halaman lain      : \`.nokoslist ${countryFilter} ${nextPage}\``,
          '│ Ganti negara      : `.nokos list` | App: `.nokosapp`',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: `.nokoslist ${countryFilter} ${nextPage}`, text: nextPage === 1 ? 'Kembali Hal 1' : `Halaman ${nextPage}` },
          { id: `.nokos ${countryFilter}`, text: 'Gacha Acak Fresh' },
          { id: '.nokosapp', text: 'Menu Nokos App' },
        ],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal memuat daftar nokos: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (
    cmd === '.gachanokos' ||
    cmd === '.gachanokosid' ||
    cmd === '.nokos' ||
    cmd === '.nokosid' ||
    cmd === '.gachawa'
  ) {
    const rawFilter = restParts.join(' ').trim();
    const isCountryList = /^(list|negara|countries|help)$/i.test(rawFilter);
    const isAppMenu = /^apps?$/i.test(rawFilter);

    if (isAppMenu) {
      await sendNokosAppMenu();
      return 'success';
    }

    if (isCountryList) {
      const countries = listSupportedNokosCountries();
      const lines = countries.map((c) => `│ ▸ *${c.name}* (${c.dial}) — \`.nokos ${c.code}\` | \`.nokoslist ${c.code}\``);
      await sendButtons(waJid, {
        title: 'DAFTAR NEGARA NOKOS (.nokos)',
        body: [
          '┌─❖ *NEGARA NOKOS FRESH LIVE TERSEDIA*',
          ...lines,
          '├─────────────────────',
          '│ Ketik *.nokoslist <negara>* untuk banyak nomor sekaligus,',
          '│ *.nokosid* untuk *Indonesia (+62)*, atau *.nokosapp* untuk WA/Google/FB.',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.nokoslist indonesia', text: 'List +62 Fresh' },
          { id: '.nokosapp', text: 'Menu Nokos App' },
          { id: '.nokos', text: 'Gacha Fresh' },
        ],
      });
      return 'success';
    }

    // Shortcut: ".nokos <negara> list [page]"
    const listSubMatch = rawFilter.match(/^(.+?)\s+list(?:\s+(\d+))?$/i);
    if (listSubMatch) {
      const cFilter = listSubMatch[1].trim();
      const pg = listSubMatch[2] ? Math.max(1, Number(listSubMatch[2])) : 1;
      const waitKey = await sendText(waJid, `Memuat daftar banyak nomor fresh (${cFilter})...`).catch(() => null);
      try {
        const listRes = await listNokosNumbersByCountry(cFilter, pg, 15);
        const numLines = listRes.numbers.map((n, idx) => {
          const no = (listRes.page - 1) * listRes.pageSize + idx + 1;
          const badge = n.freshLabel ? ` [${n.freshLabel}]` : '';
          return `│ ${no}. *${n.displayNumber}*${badge}`;
        });
        const nextPage = listRes.page < listRes.totalPages ? listRes.page + 1 : 1;
        await sendButtons(waJid, {
          title: `DAFTAR NOKOS ${listRes.countryLabel.toUpperCase()} (${listRes.page}/${listRes.totalPages})`,
          body: [
            `┌─❖ TOTAL *${listRes.totalAvailable} NOMOR* (${listRes.freshCount} FRESH)`,
            ...numLines,
            '├─────────────────────',
            `│ Cek SMS (<= 5 mnt): \`.ceksms <nomor>\``,
            '└─────────────────────',
          ].join('\n'),
          buttons: [
            { id: `.nokoslist ${cFilter} ${nextPage}`, text: nextPage === 1 ? 'Hal 1' : `Halaman ${nextPage}` },
            { id: `.nokos ${cFilter}`, text: 'Gacha Fresh' },
            { id: '.nokosapp', text: 'Menu App' },
          ],
        });
        return 'success';
      } catch (err) {
        await sendText(waJid, `Gagal memuat daftar: ${err instanceof Error ? err.message : 'error'}`);
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
    }

    // Shortcut: ".nokos app <app> [country]" or ".nokos wa/google/fb"
    if (restParts.length > 0 && /^app$/i.test(restParts[0]) && restParts[1]) {
      const waitKey = await sendText(waJid, `Mencari nokos fresh untuk *${restParts[1]}*...`).catch(() => null);
      try {
        const res = await gachaNokosForApp(waPhone, restParts[1], restParts.slice(2).join(' ') || undefined);
        await sendNokosGachaCard(res);
        return 'success';
      } catch (err) {
        await sendText(waJid, `Gagal gacha nokos app: ${err instanceof Error ? err.message : 'error'}`);
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
    }
    const maybeDirectApp =
      cmd === '.gachawa'
        ? resolveNokosApp('whatsapp')
        : restParts.length >= 1 && !['id', 'indo', 'indonesia'].includes(restParts[0].toLowerCase())
          ? resolveNokosApp(restParts[0])
          : null;
    if (maybeDirectApp) {
      const cArg = cmd === '.gachawa' ? rawFilter : restParts.slice(1).join(' ');
      const waitKey = await sendText(waJid, `Mencari nokos fresh untuk *${maybeDirectApp.name}*...`).catch(() => null);
      try {
        const res = await gachaNokosForApp(waPhone, maybeDirectApp.key, cArg || undefined);
        await sendNokosGachaCard(res);
        return 'success';
      } catch (err) {
        await sendText(waJid, `Gagal gacha nokos: ${err instanceof Error ? err.message : 'error'}`);
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
    }

    const countryFilter =
      cmd === '.nokosid' || cmd === '.gachanokosid' ? 'indonesia' : rawFilter;
    const waitKey = await sendText(
      waJid,
      `Memutar gacha nokos fresh${countryFilter ? ` (${countryFilter})` : ' (Indonesia & dunia)'}...`,
    ).catch(() => null);
    try {
      const res = await gachaLiveNokos(waPhone, countryFilter);
      await sendNokosGachaCard(res);
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal gacha nokos: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.ceksms' || cmd === '.ceknokos') {
    const rawNum = restParts.join('').replace(/\D/g, '');
    const saved = getLastNokosForUser(waPhone);
    const lastApp = getLastNokosAppForUser(waPhone);
    const targetNumber = rawNum || saved?.number || '';

    if (!targetNumber) {
      await sendButtons(waJid, {
        title: 'CEK INBOX SMS NOKOS (.ceksms)',
        body: [
          '┌─❖ BELUM ADA NOKOS AKTIF',
          '│ Putar .nokosid / .nokosapp / .gachanokos terlebih dahulu atau ketik:',
          '│ ▸ .ceksms <nomor> (contoh: .ceksms 6287744913415)',
          `│ Catatan: Hanya SMS *<= ${NOKOS_MAX_SMS_AGE_MINUTES} menit terakhir* yang ditampilkan.`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.nokosid', text: 'Nokos Indonesia' },
          { id: '.nokosapp', text: 'Menu Nokos App' },
          { id: '.gachanokos', text: 'Gacha Fresh' },
        ],
      });
      return 'failed';
    }

    const waitKey = await sendText(
      waJid,
      `Mengambil SMS <= ${NOKOS_MAX_SMS_AGE_MINUTES} menit terakhir untuk +${targetNumber}...`,
    ).catch(() => null);
    try {
      const matchesSaved = !rawNum || (saved && saved.number === rawNum);
      const inbox = await fetchNokosInboxFiltered(
        {
          number: targetNumber,
          provider: matchesSaved && saved ? saved.provider : undefined,
          inboxUrl: matchesSaved && saved ? saved.inboxUrl : undefined,
        },
        NOKOS_MAX_SMS_AGE_MINUTES,
      );
      const hiddenTotal = inbox.hiddenOldCount + inbox.hiddenUndatedCount;
      const lines =
        inbox.messages.length > 0
          ? inbox.messages.slice(0, 8).map((m, idx) => {
              const otpBadge = m.otp ? ` | OTP: *${m.otp}*` : '';
              const appTag = m.matchedApp ? `[${m.matchedApp}] ` : '';
              return `│ ${idx + 1}. ${appTag}[${m.sender}] (${m.time})${otpBadge}\n│    ${m.text.slice(0, 140)}`;
            })
          : [
              `│ Belum ada SMS masuk dalam *${NOKOS_MAX_SMS_AGE_MINUTES} menit terakhir*.`,
              hiddenTotal > 0
                ? `│ (${hiddenTotal} SMS lama disembunyikan agar OTP tetap fresh)`
                : '│ Kirim OTP sekarang lalu tekan Refresh SMS dalam 10–15 detik.',
            ];

      await sendButtons(waJid, {
        title: `INBOX <= ${NOKOS_MAX_SMS_AGE_MINUTES} MNT · +${targetNumber}`,
        body: [
          `┌─❖ INBOX FRESH +${targetNumber}${lastApp && matchesSaved ? ` (${lastApp.shortName})` : ''}`,
          ...lines,
          ...(inbox.messages.length > 0 && hiddenTotal > 0
            ? [`│ (${hiddenTotal} SMS lama > ${NOKOS_MAX_SMS_AGE_MINUTES} mnt disembunyikan)`]
            : []),
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.ceksms', text: 'Refresh SMS' },
          { id: '.nokosapp', text: 'Menu Nokos App' },
          { id: '.gachanokos', text: 'Ganti Nomor Fresh' },
        ],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal mengambil SMS: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.tempmail' || cmd === '.gachamail' || cmd === '.emailtemp') {
    const waitKey = await sendText(waJid, 'Membuat inbox email sementara live...').catch(() => null);
    try {
      const session = await createLiveTempMail(waPhone);
      await sendButtons(waJid, {
        title: 'EMAIL SEMENTARA AKTIF (.tempmail)',
        body: [
          '┌─❖ INBOX TEMP MAIL SIAP DIPAKAI',
          `│ Alamat   : *${session.email}*`,
          `│ Provider : ${session.provider}`,
          '│ Status   : Aktif menerima email & kode OTP secara live',
          '│ Cara Cek : Tekan tombol Cek Inbox Email atau ketik .cekmail',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.cekmail', text: 'Cek Inbox Email' },
          { id: '.tempmail', text: 'Gacha Email Baru' },
          { id: '.gachanokos', text: 'Gacha Nokos WA' },
        ],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal membuat temp mail: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.cekmail' || cmd === '.cekemail') {
    const session = getLastTempMailForUser(waPhone);
    if (!session) {
      await sendButtons(waJid, {
        title: 'BELUM ADA TEMP MAIL AKTIF',
        body: [
          '┌─❖ INBOX EMAIL SEMENTARA',
          '│ Anda belum membuat alamat email sementara pada sesi ini.',
          '│ ▸ Ketik .tempmail untuk membuat inbox baru.',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.tempmail', text: 'Buat Temp Mail' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'failed';
    }

    const waitKey = await sendText(waJid, `Mengecek inbox ${session.email}...`).catch(() => null);
    try {
      const mails = await fetchTempMailInbox(session);
      const lines =
        mails.length > 0
          ? mails.slice(0, 5).map((m, idx) => {
              const otpTag = m.otp ? ` | OTP: *${m.otp}*` : '';
              return `│ ${idx + 1}. Dari: ${m.from}${otpTag}\n│    Subjek: ${m.subject}\n│    Isi: ${m.preview.slice(0, 140)}`;
            })
          : ['│ Inbox masih kosong. Kirim email/OTP ke alamat di atas lalu refresh.'];

      await sendButtons(waJid, {
        title: 'INBOX TEMP MAIL LIVE',
        body: [
          `┌─❖ ${session.email} (${session.provider})`,
          ...lines,
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.cekmail', text: 'Refresh Inbox' },
          { id: '.tempmail', text: 'Email Baru' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal memeriksa inbox email: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.gmailtemp' || cmd === '.gmailalias') {
    const inputBase = restParts.join(' ').trim();
    const res = generateGmailAliases(inputBase, 8);
    await sendButtons(waJid, {
      title: 'GMAIL SEMENTARA / ALIAS (.gmailtemp)',
      body: [
        '┌─❖ VARIASI ALIAS & DOT-TRICK GMAIL',
        `│ Base Gmail : *${res.baseEmail}*${res.isCustomBase ? '' : ' (gacha random)'}`,
        '│ Semua variasi di bawah otomatis masuk ke inbox Gmail utama:',
        ...res.aliases.map((a, i) => `│ ${i + 1}. ${a}`),
        '├─────────────────────',
        '│ Tip: Ketik .gmailtemp namaanda@gmail.com untuk pakai Gmail Anda sendiri,',
        '│ atau ketik .tempmail untuk inbox sekali pakai tanpa akun Gmail.',
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.gmailtemp', text: 'Gacha Gmail Alias' },
        { id: '.tempmail', text: 'Buat Temp Mail' },
        { id: '.gachaakun', text: 'Gacha Kit Lengkap' },
      ],
    });
    return 'success';
  }

  if (cmd === '.gachaakun' || cmd === '.tempkit' || cmd === '.gachaotp') {
    const waitKey = await sendText(waJid, 'Memutar gacha kit lengkap (Nokos + Temp Mail + Identitas)...').catch(() => null);
    try {
      const [nokosRes, mailRes] = await Promise.allSettled([
        gachaLiveNokos(waPhone),
        createLiveTempMail(waPhone),
      ]);
      const kit = generateTempIdentityKit();

      const nokosLine =
        nokosRes.status === 'fulfilled'
          ? `${nokosRes.value.picked.displayNumber} (${nokosRes.value.picked.country} · ${nokosRes.value.picked.provider})`
          : 'Gagal memuat server nokos (coba .gachanokos)';
      const mailLine =
        mailRes.status === 'fulfilled'
          ? `${mailRes.value.email} (${mailRes.value.provider})`
          : 'Gagal memuat temp-mail (coba .tempmail)';

      await sendButtons(waJid, {
        title: 'GACHA TEMP ACCOUNT KIT (.gachaakun)',
        body: [
          '┌─❖ PAKET AKUN & IDENTITAS SEMENTARA',
          `│ Nokos OTP : *${nokosLine}*`,
          `│ Temp Mail : *${mailLine}*`,
          `│ Gmail Dot : ${kit.gmailAliases[0]}`,
          '├─────────────────────',
          `│ Nama      : ${kit.fullName}`,
          `│ Username  : ${kit.username}`,
          `│ Password  : ${kit.password}`,
          `│ Tgl Lahir : ${kit.birthDate}`,
          `│ Kota      : ${kit.city}`,
          `│ Bio       : ${kit.bio}`,
          `│ UA        : ${kit.userAgent.slice(0, 72)}...`,
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.ceksms', text: 'Cek SMS OTP' },
          { id: '.cekmail', text: 'Cek Temp Mail' },
          { id: '.gachaakun', text: 'Gacha Kit Lagi' },
        ],
      });
      return 'success';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (
    cmd === '.tourl' ||
    cmd === '.tolink' ||
    cmd === '.img2link' ||
    cmd === '.vid2link' ||
    cmd === '.imglink' ||
    cmd === '.vidlink' ||
    cmd === '.linkmedia' ||
    cmd === '.qrlink' ||
    cmd === '.link2qr'
  ) {
    const wantsQr = cmd === '.qrlink' || cmd === '.link2qr';
    let targetBuf: Buffer | null = null;
    let hintKind = 'media';

    if (getImageBuffer) {
      targetBuf = await getImageBuffer();
      if (targetBuf) hintKind = 'image';
    }
    if (!targetBuf && getVideoBuffer) {
      targetBuf = await getVideoBuffer();
      if (targetBuf) hintKind = 'video';
    }
    if (!targetBuf && getAudioBuffer) {
      targetBuf = await getAudioBuffer();
      if (targetBuf) hintKind = 'audio';
    }
    if (!targetBuf && getStickerBuffer) {
      targetBuf = await getStickerBuffer();
      if (targetBuf) hintKind = 'sticker';
    }
    if (!targetBuf && getShareMedia) {
      const shared = await getShareMedia();
      if (shared) {
        targetBuf = shared.buffer;
        hintKind = shared.kind;
      }
    }

    if (!targetBuf) {
      await sendButtons(waJid, {
        title: wantsQr ? 'MEDIA KE LINK + QR (.qrlink)' : 'IMG / VIDEO TO LINK (.tourl)',
        body: [
          '┌─❖ CARA PAKAI',
          `│ Reply foto, video, audio, stiker, atau dokumen lalu ketik *${cmd}*`,
          '│ atau kirim media langsung dengan caption *' + cmd + '*.',
          '│ Batas ukuran file: maksimal *25 MB*.',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.blurbg', text: 'Blur BG Foto' },
          { id: '.vid2gif', text: 'Video ke GIF' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'failed';
    }

    const waitKey = await sendText(waJid, `Mengupload ${hintKind} ke link publik...`).catch(() => null);
    try {
      const customName = restParts.join('_').trim() || undefined;
      const uploaded = await uploadMediaToPublicLink(targetBuf, { hintKind, filename: customName });
      const bodyLines = [
        '┌─❖ *MEDIA BERHASIL DIUPLOAD*',
        `│ Jenis    : ${uploaded.kindLabel}`,
        `│ Ukuran   : ${uploaded.sizeLabel}`,
        `│ MIME     : ${uploaded.mime}`,
        `│ Server   : ${uploaded.host}`,
        `│ Masa     : ${uploaded.expiryNote}`,
        '├─────────────────────',
        `│ Link     : ${uploaded.url}`,
        ...(uploaded.directUrl !== uploaded.url ? [`│ Direct   : ${uploaded.directUrl}`] : []),
        '└─────────────────────',
      ];

      if (wantsQr && sendImage) {
        const qrBuf = await generateQrPngBuffer(uploaded.directUrl);
        await sendImage(waJid, qrBuf, bodyLines.join('\n'));
      } else {
        await sendButtons(waJid, {
          title: 'MEDIA TO LINK (.tourl)',
          body: bodyLines.join('\n'),
          buttons: [
            { id: `.qr ${uploaded.directUrl}`, text: 'Buat QR Code' },
            { id: `.short ${uploaded.directUrl}`, text: 'Perpendek Link' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal upload media ke link: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.blurbg' || cmd === '.storybg') {
    const imgBuf = getImageBuffer ? await getImageBuffer() : null;
    if (!imgBuf) {
      await sendText(
        waJid,
        'Reply foto atau kirim foto dengan caption *.blurbg* `[9:16|1:1|4:5|16:9]`.',
      );
      return 'failed';
    }
    const aspect = parseBlurAspect(restParts[0]);
    const waitKey = await sendText(waJid, `Membuat foto blur background (${aspect})...`).catch(() => null);
    try {
      const rendered = await renderBlurBackgroundImage(imgBuf, aspect);
      if (sendImage) {
        await sendImage(
          waJid,
          rendered.buffer,
          `Foto Blur Background (${rendered.aspect} · ${rendered.width}x${rendered.height})\nWatermark: BAXDEV`,
        );
      } else {
        const fallbackUp = await uploadMediaToPublicLink(rendered.buffer, { hintKind: 'image', filename: 'blurbg' });
        await sendText(waJid, `Foto Blur Background (${rendered.aspect}): ${fallbackUp.url}`);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal memproses foto blurbg: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.vid2gif') {
    const vidBuf = getVideoBuffer ? await getVideoBuffer() : null;
    if (!vidBuf) {
      await sendText(waJid, 'Reply video pendek atau kirim video dengan caption *.vid2gif* (maks 12 detik).');
      return 'failed';
    }
    const waitKey = await sendText(waJid, 'Mengubah video menjadi animasi looping (GIF/MP4)...').catch(() => null);
    try {
      const gifMp4 = await convertVideoToLoopGifMp4(vidBuf, 12);
      if (sendVideo) {
        await sendVideo(
          waJid,
          gifMp4,
          'Video berhasil diubah ke animasi looping tanpa suara (.vid2gif).',
        );
      } else {
        const fallbackUp = await uploadMediaToPublicLink(gifMp4, { hintKind: 'video', filename: 'vid2gif' });
        await sendText(waJid, `Animasi looping (.vid2gif): ${fallbackUp.url}`);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal mengubah video ke GIF: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (
    cmd === '.lacak' ||
    cmd === '.lacakno' ||
    cmd === '.lacaknomor' ||
    cmd === '.cekno' ||
    cmd === '.ceknomor' ||
    cmd === '.phonelookup'
  ) {
    const query = restParts.join(' ').trim();
    if (!query) {
      await sendButtons(waJid, {
        title: 'LACAK METADATA NOMOR (.lacak)',
        body: [
          '┌─❖ *PENGGUNAAN*',
          '│ ▸ `.lacak 081234567890` — Metadata nomor telepon Indonesia',
          '│ ▸ `.lacak +14155550199` — Metadata nomor internasional',
          '│ ▸ `.lacak 8.8.8.8` — Lacak geolokasi IP / domain',
          '│ ▸ `.lacak https://...` — Lacak redirect link asli',
          '├─────────────────────',
          '│ Menampilkan: format E.164, validitas, negara, jenis nomor,',
          '│ operator prefix, kode area (PSTN), zona waktu & link publik.',
          '│ *Catatan:* Lokasi GPS real-time & akun pribadi tidak dapat dilacak.',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.nokosid', text: 'Nokos Indonesia' },
          { id: '.tourl', text: 'Img/Vid to Link' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'failed';
    }

    // Smart delegation: URL -> redirect trace
    if (cmd === '.lacak' && /^https?:\/\//i.test(query)) {
      const waitKey = await sendText(waJid, 'Melacak tujuan asli URL...').catch(() => null);
      try {
        const traced = await traceShortLink(query);
        const hopLines = traced.hops.map((h, i) => `│ ${i + 1}. [${h.status}] ${h.url}`);
        await sendButtons(waJid, {
          title: 'LACAK URL (.lacak)',
          body: [
            '┌─❖ HASIL PELACAKAN LINK',
            `│ Tujuan Akhir: ${traced.finalUrl}`,
            ...(traced.title ? [`│ Judul Situs : ${traced.title}`] : []),
            ...hopLines,
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
      } catch (err) {
        await sendText(waJid, `Gagal melacak URL: ${err instanceof Error ? err.message : 'error'}`);
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
    }

    // Smart delegation: IPv4 address -> IP geo lookup
    if (cmd === '.lacak' && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(query)) {
      const waitKey = await sendText(waJid, `Melacak metadata IP ${query}...`).catch(() => null);
      try {
        const geo = await lookupIpGeo(query);
        await sendButtons(waJid, {
          title: `LACAK IP ${geo.ip}`,
          body: [
            '┌─❖ *GEOLOKASI & ISP*',
            `│ IP     : *${geo.ip}*`,
            `│ Negara : ${geo.country}`,
            `│ Kota   : ${geo.city}`,
            `│ Region : ${geo.region}`,
            `│ ISP    : ${geo.isp}`,
            `│ Org    : ${geo.org}`,
            `│ ASN    : ${geo.asn}`,
            `│ Zona   : ${geo.timezone}`,
            ...(geo.lat !== undefined && geo.lon !== undefined ? [`│ Koord. : ${geo.lat}, ${geo.lon}`] : []),
            '└─────────────────────',
          ].join('\n'),
          buttons: [{ id: '.menu', text: 'Menu Utama' }],
        });
        return 'success';
      } catch (err) {
        await sendText(waJid, `Gagal melacak IP: ${err instanceof Error ? err.message : 'error'}`);
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
    }

    try {
      const info = lookupPhoneMetadata(query);
      await sendButtons(waJid, {
        title: `METADATA ${info.e164}`,
        body: formatPhoneLookupBody(info),
        buttons: [
          { id: `.ceksms ${info.digits}`, text: 'Cek SMS (Nokos)' },
          { id: `.qr ${info.quickLinks.whatsapp}`, text: 'QR WhatsApp' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal membaca metadata nomor: ${err instanceof Error ? err.message : 'format tidak valid'}`);
      return 'failed';
    }
  }

  if (cmd === '.gitclone' || cmd === '.clone' || cmd === '.ghclone' || cmd === '.githubdl') {
    const repoArg = restParts[0]?.trim() || '';
    const branchArg = restParts[1]?.trim() || undefined;
    if (!repoArg) {
      await sendButtons(waJid, {
        title: 'GIT CLONE GITHUB (.gitclone)',
        body: [
          '┌─❖ *CARA PAKAI*',
          '│ ▸ `.gitclone https://github.com/owner/repo`',
          '│ ▸ `.gitclone owner/repo`',
          '│ ▸ `.gitclone owner/repo main` (branch spesifik)',
          '│ Hasil berupa file *.zip* + metadata repo lengkap.',
          '│ Jika repo berisi `index.html`, langsung bisa di-deploy ke *.public*!',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.public', text: 'Info Hosting .public' },
          { id: '.mysite', text: 'Web Saya' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'failed';
    }

    const waitKey = await sendText(waJid, `Meng-clone repository GitHub \`${repoArg}\`...`).catch(() => null);
    try {
      const cloned = await cloneGitHubRepoToZip(waPhone, repoArg, branchArg);
      const sizeLabel = cloned.zipSizeBytes > 0
        ? `${(cloned.zipSizeBytes / (1024 * 1024)).toFixed(2)} MB`
        : `~${(cloned.repoSizeKb / 1024).toFixed(2)} MB`;

      const infoBody = [
        '┌─❖ *GITHUB CLONE BERHASIL*',
        `│ Repo     : *${cloned.fullName}*`,
        `│ Branch   : ${cloned.branch}`,
        `│ Bahasa   : ${cloned.language}`,
        `│ Bintang  : ${cloned.stars.toLocaleString('id-ID')} | Fork: ${cloned.forks.toLocaleString('id-ID')}`,
        `│ Update   : ${cloned.pushedAt}`,
        `│ Ukuran   : ${sizeLabel}`,
        `│ Static   : ${cloned.hasIndexHtml ? 'Ya (ada index.html, siap .public!)' : 'Tidak / Backend'}`,
        `│ Deskripsi: ${cloned.description.slice(0, 140)}`,
        `│ Link     : ${cloned.htmlUrl}`,
        '└─────────────────────',
      ].join('\n');

      if (cloned.tooLarge || !cloned.zipBuffer) {
        await sendButtons(waJid, {
          title: `REPO ${cloned.fullName}`,
          body: [
            infoBody,
            '',
            'Ukuran repo terlalu besar untuk dikirim via chat (batas 35 MB).',
            `Unduh langsung ZIP: ${cloned.downloadUrl}`,
          ].join('\n'),
          buttons: [
            { id: `.github ${cloned.fullName}`, text: 'Info Repo' },
            { id: '.menu', text: 'Menu Utama' },
          ],
        });
        return 'success';
      }

      await sendDocument(waJid, cloned.zipBuffer, cloned.zipFileName, 'application/zip', infoBody);
      await sendButtons(waJid, {
        title: `AKSI CEPAT · ${cloned.repo}`,
        body: cloned.hasIndexHtml
          ? 'Repo ini memiliki *index.html*. Tekan tombol di bawah untuk langsung hosting gratis di *.public*!'
          : 'File ZIP sudah dikirim. Ingin cek info repo atau hosting file HTML/ZIP lain?',
        buttons: [
          { id: `.public gitlast`, text: 'Deploy ke .public' },
          { id: `.github ${cloned.fullName}`, text: 'Info GitHub' },
          { id: '.mysite', text: 'Web Hosted Saya' },
        ],
      });
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal gitclone: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.gitfile' || cmd === '.ghfile' || cmd === '.ghraw') {
    const firstArg = restParts[0]?.trim() || '';
    const secondArg = restParts[1]?.trim() || undefined;
    const thirdArg = restParts[2]?.trim() || undefined;
    if (!firstArg) {
      await sendText(
        waJid,
        [
          'Format `.gitfile`:',
          '▸ `.gitfile owner/repo path/file.ext [branch]`',
          '▸ `.gitfile https://github.com/owner/repo/blob/main/index.html`',
        ].join('\n'),
      );
      return 'failed';
    }
    const waitKey = await sendText(waJid, 'Mengambil file raw dari GitHub...').catch(() => null);
    try {
      const file = await fetchGitHubRawFile(firstArg, secondArg, thirdArg);
      const caption = [
        `📄 *${file.owner}/${file.repo}* (${file.branch})`,
        `Path: \`${file.filePath}\` · ${(file.sizeBytes / 1024).toFixed(1)} KB`,
        `Raw: ${file.rawUrl}`,
      ].join('\n');
      await sendDocument(waJid, file.buffer, file.fileName, file.isText ? 'text/plain' : 'application/octet-stream', caption);
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal mengambil file GitHub: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
    }
  }

  if (cmd === '.mysite' || cmd === '.mysites' || cmd === '.listsites') {
    const sites = listSitesForOwner(waPhone);
    if (sites.length === 0) {
      await sendButtons(waJid, {
        title: 'WEB HOSTING SAYA (.mysite)',
        body: [
          '┌─❖ BELUM ADA WEB AKTIF',
          '│ Reply file *.html* atau *.zip* dengan perintah *.public [nama-web]*',
          '│ untuk mendapatkan domain tes gratis secara instan!',
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: '.public', text: 'Cara Pakai .public' },
          { id: '.gitclone', text: 'Git Clone' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'success';
    }
    const lines = sites.slice(0, 12).map((s, i) => {
      const kb = (s.site.totalBytes / 1024).toFixed(1);
      const exp = new Date(s.site.expiresAt).toLocaleDateString('id-ID');
      const views = s.site.views ?? 0;
      return `│ ${i + 1}. *${s.site.slug}* (${s.site.fileCount} file · ${kb} KB · ${views} view · exp ${exp})\n│    ${s.url}`;
    });
    await sendButtons(waJid, {
      title: `WEB HOSTED SAYA (${sites.length})`,
      body: [
        '┌─❖ *DAFTAR DOMAIN TES AKTIF*',
        ...lines,
        '├─────────────────────',
        '│ Hapus site: `.delsite <slug>`',
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: `.delsite ${sites[0].site.slug}`, text: 'Hapus Terbaru' },
        { id: `.qr ${sites[0].url}`, text: 'QR Web Terbaru' },
        { id: '.menu', text: 'Menu Utama' },
      ],
    });
    return 'success';
  }

  if (cmd === '.delsite') {
    const slug = restParts.join(' ').trim();
    if (!slug) {
      await sendText(waJid, 'Format: `.delsite <slug>` — Cek slug dengan `.mysite`.');
      return 'failed';
    }
    const res = deleteSiteForOwner(waPhone, slug, isOwner || isAdmin);
    if (!res.deleted) {
      await sendText(waJid, `Gagal menghapus site: ${res.reason || 'tidak ditemukan'}`);
      return 'failed';
    }
    await sendButtons(waJid, {
      title: 'SITE DIHAPUS (.delsite)',
      body: `Site *${slug}* berhasil dihapus dari hosting.`,
      buttons: [
        { id: '.mysite', text: 'Web Hosted Saya' },
        { id: '.menu', text: 'Menu Utama' },
      ],
    });
    return 'success';
  }

  if (
    cmd === '.public' ||
    cmd === '.host' ||
    cmd === '.hosting' ||
    cmd === '.deploy' ||
    cmd === '.pubhtml' ||
    cmd === '.webhost' ||
    cmd === '.updatesite'
  ) {
    const arg0 = (restParts[0] || '').trim().toLowerCase();
    const isUpdateCmd = cmd === '.updatesite' || arg0 === 'update' || arg0 === 'replace';
    const updateSlug =
      cmd === '.updatesite'
        ? restParts[0]?.trim() || ''
        : arg0 === 'update' || arg0 === 'replace'
          ? restParts[1]?.trim() || ''
          : '';
    if (isUpdateCmd && !updateSlug) {
      await sendText(waJid, 'Format update: reply file `.html`/`.zip` lalu ketik `.updatesite <slug>`. Cek slug di `.mysite`.');
      return 'failed';
    }

    // Subcommand: .public list
    if (!isUpdateCmd && (arg0 === 'list' || arg0 === 'ls' || arg0 === 'mysite')) {
      const sites = listSitesForOwner(waPhone);
      if (sites.length === 0) {
        await sendText(waJid, 'Belum ada web aktif. Reply file `.html`/`.zip` lalu ketik `.public [nama-web]`.');
        return 'success';
      }
      const lines = sites.slice(0, 12).map((s, i) => `│ ${i + 1}. *${s.site.slug}* (${s.site.views ?? 0} view)\n│    ${s.url}`);
      await sendButtons(waJid, {
        title: `DAFTAR WEB (.public list)`,
        body: ['┌─❖ *WEB AKTIF MILIKMU*', ...lines, '└─────────────────────'].join('\n'),
        buttons: [
          { id: `.delsite ${sites[0].site.slug}`, text: 'Hapus Terbaru' },
          { id: '.menu', text: 'Menu Utama' },
        ],
      });
      return 'success';
    }

    // Subcommand: .public del <slug>
    if (!isUpdateCmd && (arg0 === 'del' || arg0 === 'delete' || arg0 === 'rm' || arg0 === 'hapus')) {
      const targetSlug = restParts.slice(1).join(' ').trim();
      if (!targetSlug) {
        await sendText(waJid, 'Format: `.public del <slug>`');
        return 'failed';
      }
      const delRes = deleteSiteForOwner(waPhone, targetSlug, isOwner || isAdmin);
      await sendText(
        waJid,
        delRes.deleted
          ? `Site *${targetSlug}* berhasil dihapus.`
          : `Gagal menghapus site: ${delRes.reason || 'tidak ditemukan'}`,
      );
      return delRes.deleted ? 'success' : 'failed';
    }

    const sendDeploySuccess = async (deployed: Awaited<ReturnType<typeof deployHtmlSite>>) => {
      const expDate = new Date(deployed.site.expiresAt).toLocaleDateString('id-ID', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
      const sizeKb = (deployed.site.totalBytes / 1024).toFixed(1);
      const previewNotice = deployed.isPreviewDomain
        ? [
            '├─────────────────────',
            '│ ⚠️ *Catatan:* Server sedang di domain preview privat (`ais-dev-`).',
            '│ Set env `PUBLIC_SITE_URL` ke domain publik/deploy agar terbuka',
            '│ langsung tanpa login dari HP mana pun.',
          ]
        : [];
      await sendButtons(waJid, {
        title: isUpdateCmd ? `WEB DIPERBARUI · ${deployed.site.slug}` : `WEB LIVE · ${deployed.site.slug}`,
        body: [
          `┌─❖ *${isUpdateCmd ? 'UPDATE SITE BERHASIL' : 'HOSTING BERHASIL (DOMAIN GRATIS TES)'}*`,
          `│ Judul   : *${deployed.site.title.slice(0, 60)}*`,
          `│ Slug    : \`${deployed.site.slug}\``,
          `│ Sumber  : ${deployed.site.sourceType.toUpperCase()} (${deployed.site.fileCount} file · ${sizeKb} KB)`,
          `│ View    : ${deployed.site.views ?? 0} kunjungan`,
          `│ Aktif   : hingga *${expDate}* (7 hari)`,
          '├─────────────────────',
          `│ URL Web : *${deployed.url}*`,
          `│ Short   : ${deployed.shortUrl}`,
          ...previewNotice,
          '├─────────────────────',
          `│ Update  : \`.updatesite ${deployed.site.slug}\` | Hapus: \`.delsite ${deployed.site.slug}\``,
          '└─────────────────────',
        ].join('\n'),
        buttons: [
          { id: `.qr ${deployed.url}`, text: 'QR Code Web' },
          { id: `.ss ${deployed.url}`, text: 'Screenshot Web' },
          { id: '.mysite', text: 'List Web Saya' },
        ],
      });
    };

    // Subcommand: .public gitlast [slug]
    if (!isUpdateCmd && arg0 === 'gitlast') {
      const last = getLastClonedRepoForUser(waPhone);
      if (!last || !last.zipBuffer) {
        await sendText(waJid, 'Belum ada repo hasil `.gitclone` yang tersimpan. Jalankan `.gitclone <url>` dulu.');
        return 'failed';
      }
      const slugHint = restParts.slice(1).join('-').trim() || last.repo;
      const waitKey = await sendText(waJid, `Deploying repo *${last.fullName}* ke hosting...`).catch(() => null);
      try {
        const deployed = await deployZipSite({
          ownerId: waPhone,
          zipBuffer: last.zipBuffer,
          slugHint,
          fileName: last.zipFileName,
          sourceType: 'github',
          sourceLabel: last.fullName,
        });
        await sendDeploySuccess(deployed);
        return 'success';
      } catch (err) {
        await sendText(waJid, `Gagal deploy repo: ${err instanceof Error ? err.message : 'error'}`);
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
    }

    // Subcommand: .public https://github.com/owner/repo [slug]
    if (!isUpdateCmd && restParts[0] && /(?:^https?:\/\/(?:www\.)?github\.com\/|^github\.com\/)/i.test(restParts[0])) {
      const repoUrl = restParts[0];
      const slugHint = restParts.slice(1).join('-').trim() || undefined;
      const waitKey = await sendText(waJid, `Mengambil & men-deploy repo GitHub \`${repoUrl}\`...`).catch(() => null);
      try {
        const cloned = await cloneGitHubRepoToZip(waPhone, repoUrl);
        if (!cloned.zipBuffer || cloned.tooLarge) {
          throw new Error('Repo terlalu besar untuk di-host otomatis (maksimal 15 MB ZIP).');
        }
        const deployed = await deployZipSite({
          ownerId: waPhone,
          zipBuffer: cloned.zipBuffer,
          slugHint: slugHint || cloned.repo,
          fileName: cloned.zipFileName,
          sourceType: 'github',
          sourceLabel: cloned.fullName,
        });
        await sendDeploySuccess(deployed);
        return 'success';
      } catch (err) {
        await sendText(waJid, `Gagal deploy GitHub ke .public: ${err instanceof Error ? err.message : 'error'}`);
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
    }

    // Primary flow: reply/attach .html or .zip document
    const slugHint = isUpdateCmd ? undefined : restParts.join('-').trim() || undefined;
    const shared = getShareMedia ? await getShareMedia() : null;
    if (shared && shared.buffer && shared.buffer.length > 0) {
      const fname = (shared.fileName || '').toLowerCase();
      const mime = (shared.mimetype || '').toLowerCase();
      const isZip =
        fname.endsWith('.zip') ||
        mime.includes('zip') ||
        (shared.buffer.length >= 4 &&
          shared.buffer[0] === 0x50 &&
          shared.buffer[1] === 0x4b &&
          (shared.buffer[2] === 0x03 || shared.buffer[2] === 0x05));
      const isHtml =
        fname.endsWith('.html') ||
        fname.endsWith('.htm') ||
        mime.includes('html') ||
        (!isZip && /<!doctype|<html\b|<body\b|<head\b/i.test(shared.buffer.subarray(0, 1024).toString('utf8')));

      if (isZip || isHtml) {
        const waitKey = await sendText(
          waJid,
          `${isUpdateCmd ? 'Memperbarui' : 'Meng-upload & men-deploy'} ${isZip ? 'ZIP website' : 'file HTML'} ke hosting...`,
        ).catch(() => null);
        try {
          const deployed = isZip
            ? await deployZipSite({
                ownerId: waPhone,
                zipBuffer: shared.buffer,
                slugHint: slugHint || shared.fileName,
                updateSlug: updateSlug || undefined,
                isAdmin: isOwner || isAdmin,
                fileName: shared.fileName,
                sourceType: 'zip',
                sourceLabel: shared.fileName,
              })
            : await deployHtmlSite({
                ownerId: waPhone,
                html: shared.buffer.toString('utf8'),
                slugHint: slugHint || shared.fileName,
                updateSlug: updateSlug || undefined,
                isAdmin: isOwner || isAdmin,
                fileName: shared.fileName,
                sourceLabel: shared.fileName,
              });
          await sendDeploySuccess(deployed);
          return 'success';
        } catch (err) {
          await sendText(waJid, `Gagal deploy ke .public: ${err instanceof Error ? err.message : 'error'}`);
          return 'failed';
        } finally {
          if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
        }
      }
    }

    // Fallback: raw HTML pasted directly in args or replied message text
    const rawHtmlCandidate = (quotedText || (isUpdateCmd ? '' : restParts.join(' ')) || '').trim();
    if (/<!doctype|<html\b|<body\b|<div\b|<style\b|<script\b|<h1\b/i.test(rawHtmlCandidate)) {
      const waitKey = await sendText(waJid, 'Men-deploy kode HTML ke hosting...').catch(() => null);
      try {
        const deployed = await deployHtmlSite({
          ownerId: waPhone,
          html: rawHtmlCandidate,
          slugHint: quotedText ? slugHint : undefined,
          updateSlug: updateSlug || undefined,
          isAdmin: isOwner || isAdmin,
          fileName: 'index.html',
          sourceLabel: 'HTML Paste',
        });
        await sendDeploySuccess(deployed);
        return 'success';
      } catch (err) {
        await sendText(waJid, `Gagal deploy HTML: ${err instanceof Error ? err.message : 'error'}`);
        return 'failed';
      } finally {
        if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
      }
    }

    const baseUrl = getPublicSiteBaseUrl();
    await sendButtons(waJid, {
      title: 'HOSTING & DOMAIN GRATIS (.public)',
      body: [
        '┌─❖ *CARA PAKAI*',
        '│ 1. Reply file *.html* atau *.zip* → ketik `.public [nama-web]`',
        '│ 2. Reply teks/kode HTML → ketik `.public [nama-web]`',
        '│ 3. Deploy repo GitHub → `.public https://github.com/user/repo`',
        '│ 4. Deploy hasil clone terakhir → `.public gitlast`',
        '│ 5. Kelola web: `.mysite` | `.delsite <slug>`',
        '├─────────────────────',
        `│ Format URL : ${baseUrl}/site/<nama-web>/`,
        '│ Batas      : HTML 5 MB · ZIP 15 MB (ekstrak 25 MB, 250 file)',
        '│ Masa aktif : 7 hari (otomatis bersih setelah expired)',
        '└─────────────────────',
      ].join('\n'),
      buttons: [
        { id: '.mysite', text: 'Web Hosted Saya' },
        { id: '.gitclone', text: 'Git Clone Repo' },
        { id: '.menu', text: 'Menu Utama' },
      ],
    });
    return 'failed';
  }

  if (cmd === '.dracin' || cmd === '.cdrama' || cmd === '.dramachina') {
    const query = restParts.join(' ').trim();
    const qLower = query.toLowerCase();

    const sendDracinCard = async (caption: string, posterUrl: string | null | undefined) => {
      if (posterUrl && sendImage) {
        const posterBuf = await downloadDracinPoster(posterUrl);
        if (posterBuf) {
          await sendImage(waJid, posterBuf, caption);
          return;
        }
      }
      await sendText(waJid, caption);
    };

    const waitKey = await sendText(
      waJid,
      query ? `Mencari Drama China *${query}*...` : 'Mengambil daftar Drama China populer...',
    ).catch(() => null);

    try {
      // .dracin (empty) | .dracin top | .dracin populer | .dracin trending
      if (!query || /^(top|populer|popular|trending|hot)$/i.test(qLower)) {
        const { items, seasonLabel } = await fetchDracinSeasonal('popular', 10);
        if (items.length === 0) {
          await sendText(waJid, 'Belum ada data Drama China saat ini. Coba lagi sebentar.');
          return 'failed';
        }
        rememberDracinList(waPhone, items);
        const caption = formatDracinListCaption(
          `DRAMA CHINA POPULER (${seasonLabel})`,
          `Menampilkan ${items.length} judul terpopuler pilihan musim ini`,
          items,
        );
        await sendDracinCard(caption, items[0]?.posterUrl);
        return 'success';
      }

      // .dracin baru | .dracin terbaru | .dracin rilis | .dracin new
      if (/^(baru|terbaru|rilis|new|latest|update)$/i.test(qLower)) {
        const { items, seasonLabel } = await fetchDracinSeasonal('new', 10);
        if (items.length === 0) {
          await sendText(waJid, 'Belum ada data rilis terbaru Drama China.');
          return 'failed';
        }
        rememberDracinList(waPhone, items);
        const caption = formatDracinListCaption(
          `DRAMA CHINA TERBARU (${seasonLabel})`,
          `Menampilkan ${items.length} rilis terbaru musim ini`,
          items,
        );
        await sendDracinCard(caption, items[0]?.posterUrl);
        return 'success';
      }

      // .dracin detail <slug|tvmaze:id>
      if (qLower.startsWith('detail ')) {
        const slug = query.slice('detail '.length).trim();
        const detail = await fetchDracinDetail(slug);
        await sendDracinCard(formatDracinDetailCaption(detail), detail.posterUrl);
        return 'success';
      }

      // .dracin <angka> → open item from user's last .dracin list
      if (/^\d{1,2}$/.test(qLower)) {
        const idx = Number(qLower) - 1;
        const lastItems = getLastDracinList(waPhone);
        const picked = lastItems[idx];
        if (!picked) {
          await sendText(
            waJid,
            lastItems.length === 0
              ? 'Belum ada daftar `.dracin` tersimpan. Ketik `.dracin` dulu atau `.dracin <judul>`.'
              : `Nomor tidak valid. Pilih antara 1 sampai ${lastItems.length}.`,
          );
          return 'failed';
        }
        const detail = await fetchDracinDetail(picked.slug);
        await sendDracinCard(formatDracinDetailCaption(detail), detail.posterUrl || picked.posterUrl);
        return 'success';
      }

      // .dracin <judul> → search + auto-open top match with other candidates listed
      const matches = await searchDracin(query, 8);
      if (matches.length === 0) {
        await sendText(waJid, `Drama China dengan judul *${query}* tidak ditemukan. Coba kata kunci lain.`);
        return 'failed';
      }
      rememberDracinList(waPhone, matches);
      const top = matches[0];
      try {
        const detail = await fetchDracinDetail(top.slug);
        await sendDracinCard(
          formatDracinDetailCaption(detail, matches.slice(1, 5)),
          detail.posterUrl || top.posterUrl,
        );
      } catch {
        const caption = formatDracinListCaption(
          `HASIL CARI DRACIN: ${query.toUpperCase()}`,
          `Ditemukan ${matches.length} hasil cocok`,
          matches,
        );
        await sendDracinCard(caption, top.posterUrl);
      }
      return 'success';
    } catch (err) {
      await sendText(waJid, `Gagal mengambil data Drama China: ${err instanceof Error ? err.message : 'error'}`);
      return 'failed';
    } finally {
      if (waitKey?.id) void deleteMessage?.(waitKey).catch(() => false);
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
