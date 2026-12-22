import crypto from 'node:crypto';

const HTTP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export const NOKOS_MAX_SMS_AGE_MINUTES = 5;
const NOKOS_POOL_CACHE_TTL_MS = 3 * 60 * 1000;
const MYTEMPSMS_MAX_PAGES_PER_COUNTRY = 6;
const ANONYMSMS_NEW_MAX_PAGES = 3;

export type NokosProvider = 'mytempsms' | 'smss.net' | 'anonymsms' | 'asms.ai';

export interface LiveNokosNumber {
  number: string; // digits only e.g. 6287744913415
  displayNumber: string; // e.g. +6287744913415
  country: string;
  countrySlug: string;
  provider: NokosProvider;
  inboxUrl: string;
  waCheckUrl: string;
  isFresh?: boolean;
  freshScore?: number; // higher = fresher / less burned
  freshLabel?: string; // e.g. "FRESH", "LOW SMS", "ONLINE", "AKTIF"
  totalMessages?: number | null;
  isOnline?: boolean;
  addedFromFeed?: 'recently-added' | 'recently-received' | 'new-numbers';
}

export interface LiveSmsMessage {
  sender: string;
  text: string;
  time: string;
  otp: string | null;
  receivedAtMs?: number | null;
  ageMinutes?: number | null;
  matchedApp?: string | null;
}

export interface NokosInboxResult {
  messages: LiveSmsMessage[]; // strictly filtered (<= maxAgeMinutes)
  hiddenOldCount: number;
  hiddenUndatedCount: number;
  maxAgeMinutes: number;
  totalScanned: number;
}

export interface NokosAppDef {
  key: string;
  name: string;
  shortName: string;
  category: 'social' | 'chat' | 'market' | 'ewallet' | 'gaming' | 'google' | 'other';
  aliases: string[];
  senderPattern: string; // regex source
  recommendedCountries: string[]; // slugs/aliases prioritized
  tip: string;
}

export const NOKOS_APPS: NokosAppDef[] = [
  {
    key: 'whatsapp',
    name: 'WhatsApp',
    shortName: 'WA',
    category: 'chat',
    aliases: ['wa', 'whatsapp', 'wangsap', 'whatsap', 'wabi', 'wab'],
    senderPattern: 'whatsapp|\\bwa\\b',
    recommendedCountries: ['indonesia', 'malaysia', 'philippines', 'netherlands', 'belgium', 'uk', 'usa'],
    tip: 'Pilih nomor bertanda FRESH/LOW SMS & cek kode 6 digit dalam 5 menit.',
  },
  {
    key: 'google',
    name: 'Google / Gmail',
    shortName: 'Google',
    category: 'google',
    aliases: ['google', 'goggle', 'gmail', 'youtube', 'yt', 'gsuite', 'goog'],
    senderPattern: 'google|gmail|youtube|\\bg-\\d{6}\\b',
    recommendedCountries: ['indonesia', 'netherlands', 'belgium', 'usa', 'uk', 'malaysia', 'sweden'],
    tip: 'Format OTP Google biasanya diawali "G-123456".',
  },
  {
    key: 'facebook',
    name: 'Facebook / Meta',
    shortName: 'FB',
    category: 'social',
    aliases: ['fb', 'facebook', 'meta', 'messenger', 'fbm'],
    senderPattern: 'facebook|\\bfb\\b|\\bmeta\\b|messenger',
    recommendedCountries: ['indonesia', 'usa', 'uk', 'philippines', 'netherlands', 'belgium', 'france'],
    tip: 'OTP Facebook biasanya 5–8 digit dengan prefix "FB-".',
  },
  {
    key: 'instagram',
    name: 'Instagram',
    shortName: 'IG',
    category: 'social',
    aliases: ['ig', 'instagram', 'insta', 'threads'],
    senderPattern: 'instagram|\\big\\b|threads',
    recommendedCountries: ['indonesia', 'netherlands', 'uk', 'usa', 'malaysia', 'belgium'],
    tip: 'Gunakan nomor FRESH agar tidak terkena limit verifikasi Instagram.',
  },
  {
    key: 'telegram',
    name: 'Telegram',
    shortName: 'TG',
    category: 'chat',
    aliases: ['tg', 'tele', 'telegram'],
    senderPattern: 'telegram',
    recommendedCountries: ['indonesia', 'malaysia', 'philippines', 'thailand', 'netherlands', 'usa', 'uk'],
    tip: 'Cari kode login Telegram 5 digit pada SMS masuk <= 5 menit.',
  },
  {
    key: 'tiktok',
    name: 'TikTok',
    shortName: 'TikTok',
    category: 'social',
    aliases: ['tt', 'tiktok', 'tik-tok', 'douyin'],
    senderPattern: 'tiktok|tik\\s?tok|bytedance',
    recommendedCountries: ['indonesia', 'malaysia', 'philippines', 'thailand', 'uk', 'usa'],
    tip: 'Kode OTP TikTok biasanya 6 digit (berlaku singkat).',
  },
  {
    key: 'twitter',
    name: 'X / Twitter',
    shortName: 'X',
    category: 'social',
    aliases: ['x', 'twitter', 'tw', 'twt'],
    senderPattern: 'twitter|\\bx\\.com\\b|confirmation code',
    recommendedCountries: ['netherlands', 'belgium', 'usa', 'uk', 'sweden', 'indonesia'],
    tip: 'Nomor Eropa (+31/+32) & US/UK fresh sering lancar untuk X/Twitter.',
  },
  {
    key: 'discord',
    name: 'Discord',
    shortName: 'Discord',
    category: 'chat',
    aliases: ['dc', 'discord'],
    senderPattern: 'discord',
    recommendedCountries: ['netherlands', 'belgium', 'uk', 'usa', 'sweden', 'france', 'indonesia'],
    tip: 'Kode verifikasi Discord dikirim sebagai 6 digit angka.',
  },
  {
    key: 'shopee',
    name: 'Shopee',
    shortName: 'Shopee',
    category: 'market',
    aliases: ['shopee', 'shp', 'shopeepay'],
    senderPattern: 'shopee',
    recommendedCountries: ['indonesia', 'malaysia', 'philippines', 'thailand'],
    tip: 'Prioritas nomor +62/+60/+63/+66 FRESH untuk verifikasi Shopee.',
  },
  {
    key: 'tokopedia',
    name: 'Tokopedia',
    shortName: 'Tokped',
    category: 'market',
    aliases: ['tokped', 'tokopedia', 'toped'],
    senderPattern: 'tokopedia|tokped',
    recommendedCountries: ['indonesia'],
    tip: 'Tokopedia membutuhkan nomor Indonesia (+62) aktif & fresh.',
  },
  {
    key: 'gojek',
    name: 'Gojek / GoPay',
    shortName: 'Gojek',
    category: 'ewallet',
    aliases: ['gojek', 'gopay', 'gotjek', 'gj'],
    senderPattern: 'gojek|gopay',
    recommendedCountries: ['indonesia'],
    tip: 'Gunakan pool Indonesia (+62) fresh untuk OTP Gojek/GoPay.',
  },
  {
    key: 'dana',
    name: 'DANA',
    shortName: 'DANA',
    category: 'ewallet',
    aliases: ['dana', 'ewallet'],
    senderPattern: '\\bdana\\b',
    recommendedCountries: ['indonesia'],
    tip: 'Prioritas nomor Indonesia (+62) fresh.',
  },
  {
    key: 'grab',
    name: 'Grab / OVO',
    shortName: 'Grab',
    category: 'ewallet',
    aliases: ['grab', 'ovo'],
    senderPattern: '\\bgrab\\b|\\bovo\\b',
    recommendedCountries: ['indonesia', 'malaysia', 'philippines', 'thailand'],
    tip: 'Prioritas Asia Tenggara (+62/+60/+63/+66) fresh.',
  },
  {
    key: 'roblox',
    name: 'Roblox',
    shortName: 'Roblox',
    category: 'gaming',
    aliases: ['rbx', 'roblox'],
    senderPattern: 'roblox',
    recommendedCountries: ['indonesia', 'usa', 'uk', 'netherlands', 'belgium', 'canada'],
    tip: 'Cocok untuk verifikasi 2FA / phone check akun Roblox.',
  },
  {
    key: 'microsoft',
    name: 'Microsoft / Outlook',
    shortName: 'MSFT',
    category: 'other',
    aliases: ['ms', 'microsoft', 'outlook', 'hotmail', 'live', 'xbox'],
    senderPattern: 'microsoft|outlook|hotmail|xbox',
    recommendedCountries: ['netherlands', 'belgium', 'usa', 'uk', 'sweden', 'germany', 'indonesia'],
    tip: 'Nomor Eropa/US fresh sangat stabil untuk OTP Microsoft.',
  },
  {
    key: 'netflix',
    name: 'Netflix / Spotify',
    shortName: 'Stream',
    category: 'other',
    aliases: ['netflix', 'nf', 'spotify', 'apple', 'icloud'],
    senderPattern: 'netflix|spotify|apple|icloud',
    recommendedCountries: ['netherlands', 'belgium', 'uk', 'usa', 'sweden', 'indonesia'],
    tip: 'Gunakan nomor fresh dan segera refresh SMS dalam <= 5 menit.',
  },
];

export function listNokosApps(): NokosAppDef[] {
  return NOKOS_APPS;
}

export function resolveNokosApp(query?: string): NokosAppDef | null {
  const q = (query || '').trim().toLowerCase();
  if (!q) return null;
  const exact = NOKOS_APPS.find(
    (app) => app.key === q || app.aliases.includes(q) || app.name.toLowerCase() === q,
  );
  if (exact) return exact;
  if (q.length < 4) return null;
  return (
    NOKOS_APPS.find(
      (app) =>
        app.name.toLowerCase().includes(q) ||
        app.aliases.some((a) => a.length >= 4 && a.includes(q)),
    ) || null
  );
}

export function detectAppFromSms(sender: string, text: string): string | null {
  const hay = `${sender} ${text}`.toLowerCase();
  for (const app of NOKOS_APPS) {
    const re = new RegExp(app.senderPattern, 'i');
    if (re.test(hay)) return app.shortName;
  }
  return null;
}

export interface NokosGachaResult {
  picked: LiveNokosNumber;
  messages: LiveSmsMessage[]; // strictly <= 5 min
  hiddenOldCount: number;
  hiddenUndatedCount: number;
  maxAgeMinutes: number;
  totalAvailable: number;
  freshCount: number;
  countriesScanned: string[];
  requestedCountry?: string;
  requestedCountryMatched?: boolean;
  app?: NokosAppDef | null;
  alternatives: LiveNokosNumber[];
}

export interface NokosCountryListResult {
  countryLabel: string;
  countrySlug: string;
  numbers: LiveNokosNumber[];
  totalAvailable: number;
  freshCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type TempMailProvider = 'mail.tm' | 'temp-mail.io' | 'guerrillamail';

export interface TempMailSession {
  provider: TempMailProvider;
  email: string;
  token: string;
  password?: string;
  createdAt: number;
}

export interface TempEmailMessage {
  id: string;
  from: string;
  subject: string;
  preview: string;
  date: string;
  otp: string | null;
}

export interface TempIdentityKit {
  fullName: string;
  username: string;
  password: string;
  birthDate: string;
  city: string;
  bio: string;
  userAgent: string;
  gmailAliases: string[];
}

interface UserGachaState {
  nokos?: LiveNokosNumber;
  mail?: TempMailSession;
  recentPicked?: string[];
  lastAppKey?: string;
}

const userGachaState = new Map<string, UserGachaState>();
const nokosInboxCache = new Map<string, { provider: NokosProvider; inboxUrl: string }>();
const poolCache = new Map<string, { fetchedAt: number; items: LiveNokosNumber[] }>();

function rememberNokosInbox(digits: string, provider: NokosProvider, inboxUrl: string): void {
  if (!digits || !inboxUrl) return;
  if (nokosInboxCache.size > 2000) {
    const firstKey = nokosInboxCache.keys().next().value;
    if (firstKey) nokosInboxCache.delete(firstKey);
  }
  nokosInboxCache.set(digits, { provider, inboxUrl });
}

interface NokosCountryDef {
  slug: string;
  name: string;
  dial: string;
  aliases: string[];
}

const MYTEMPSMS_COUNTRIES: NokosCountryDef[] = [
  { slug: 'indonesia', name: 'Indonesia', dial: '+62', aliases: ['id', 'indo', 'indonesia', '62', '+62', 'ina'] },
  { slug: 'malaysia', name: 'Malaysia', dial: '+60', aliases: ['my', 'malaysia', 'malay', '60', '+60'] },
  { slug: 'philippines', name: 'Philippines', dial: '+63', aliases: ['ph', 'filipina', 'philippines', 'pinoy', '63', '+63'] },
  { slug: 'thailand', name: 'Thailand', dial: '+66', aliases: ['th', 'thai', 'thailand', '66', '+66'] },
  { slug: 'usa', name: 'United States', dial: '+1', aliases: ['us', 'usa', 'amerika', 'united-states', '1', '+1'] },
  { slug: 'uk', name: 'United Kingdom', dial: '+44', aliases: ['uk', 'gb', 'inggris', 'united-kingdom', '44', '+44'] },
  { slug: 'germany', name: 'Germany', dial: '+49', aliases: ['de', 'jerman', 'germany', '49', '+49'] },
  { slug: 'france', name: 'France', dial: '+33', aliases: ['fr', 'prancis', 'perancis', 'france', '33', '+33'] },
  { slug: 'canada', name: 'Canada', dial: '+1', aliases: ['ca', 'kanada', 'canada'] },
  { slug: 'sweden', name: 'Sweden', dial: '+46', aliases: ['se', 'swedia', 'sweden', '46', '+46'] },
  { slug: 'portugal', name: 'Portugal', dial: '+351', aliases: ['pt', 'portugal', '351', '+351'] },
  { slug: 'australia', name: 'Australia', dial: '+61', aliases: ['au', 'aus', 'australia', '61', '+61'] },
  { slug: 'hongkong', name: 'Hong Kong', dial: '+852', aliases: ['hk', 'hongkong', 'hong-kong', '852', '+852'] },
  { slug: 'china', name: 'China', dial: '+86', aliases: ['cn', 'china', 'tiongkok', '86', '+86'] },
];

const SMSS_COUNTRIES: NokosCountryDef[] = [
  { slug: 'united-states', name: 'United States', dial: '+1', aliases: ['us', 'usa', 'amerika', 'united-states'] },
  { slug: 'united-kingdom', name: 'United Kingdom', dial: '+44', aliases: ['uk', 'gb', 'inggris', 'united-kingdom'] },
  { slug: 'canada', name: 'Canada', dial: '+1', aliases: ['ca', 'kanada', 'canada'] },
  { slug: 'germany', name: 'Germany', dial: '+49', aliases: ['de', 'jerman', 'germany'] },
  { slug: 'france', name: 'France', dial: '+33', aliases: ['fr', 'prancis', 'perancis', 'france'] },
  { slug: 'denmark', name: 'Denmark', dial: '+45', aliases: ['dk', 'denmark', '45', '+45'] },
  { slug: 'spain', name: 'Spain', dial: '+34', aliases: ['es', 'spanyol', 'spain', '34', '+34'] },
  { slug: 'ukraine', name: 'Ukraine', dial: '+380', aliases: ['ua', 'ukraina', 'ukraine', '380', '+380'] },
  { slug: 'finland', name: 'Finland', dial: '+358', aliases: ['fi', 'finlandia', 'finland', '358', '+358'] },
  { slug: 'croatia', name: 'Croatia', dial: '+385', aliases: ['hr', 'kroasia', 'croatia', '385', '+385'] },
  { slug: 'india', name: 'India', dial: '+91', aliases: ['in', 'india', '91', '+91'] },
  { slug: 'italy', name: 'Italy', dial: '+39', aliases: ['it', 'italia', 'italy', '39', '+39'] },
  { slug: 'argentina', name: 'Argentina', dial: '+54', aliases: ['ar', 'argentina', '54', '+54'] },
  { slug: 'brazil', name: 'Brazil', dial: '+55', aliases: ['br', 'brasil', 'brazil', '55', '+55'] },
  { slug: 'new-zealand', name: 'New Zealand', dial: '+64', aliases: ['nz', 'new-zealand', 'selandia-baru', '64', '+64'] },
  { slug: 'nigeria', name: 'Nigeria', dial: '+234', aliases: ['ng', 'nigeria', '234', '+234'] },
];

const DIAL_COUNTRY_MAP: Array<{ prefix: string; name: string; slug: string; dial: string; code: string }> = [
  { prefix: '380', name: 'Ukraine', slug: 'ukraine', dial: '+380', code: 'ua' },
  { prefix: '385', name: 'Croatia', slug: 'croatia', dial: '+385', code: 'hr' },
  { prefix: '358', name: 'Finland', slug: 'finland', dial: '+358', code: 'fi' },
  { prefix: '351', name: 'Portugal', slug: 'portugal', dial: '+351', code: 'pt' },
  { prefix: '852', name: 'Hong Kong', slug: 'hongkong', dial: '+852', code: 'hk' },
  { prefix: '234', name: 'Nigeria', slug: 'nigeria', dial: '+234', code: 'ng' },
  { prefix: '62', name: 'Indonesia', slug: 'indonesia', dial: '+62', code: 'id' },
  { prefix: '60', name: 'Malaysia', slug: 'malaysia', dial: '+60', code: 'my' },
  { prefix: '63', name: 'Philippines', slug: 'philippines', dial: '+63', code: 'ph' },
  { prefix: '66', name: 'Thailand', slug: 'thailand', dial: '+66', code: 'th' },
  { prefix: '61', name: 'Australia', slug: 'australia', dial: '+61', code: 'au' },
  { prefix: '64', name: 'New Zealand', slug: 'new-zealand', dial: '+64', code: 'nz' },
  { prefix: '86', name: 'China', slug: 'china', dial: '+86', code: 'cn' },
  { prefix: '91', name: 'India', slug: 'india', dial: '+91', code: 'in' },
  { prefix: '55', name: 'Brazil', slug: 'brazil', dial: '+55', code: 'br' },
  { prefix: '54', name: 'Argentina', slug: 'argentina', dial: '+54', code: 'ar' },
  { prefix: '49', name: 'Germany', slug: 'germany', dial: '+49', code: 'de' },
  { prefix: '46', name: 'Sweden', slug: 'sweden', dial: '+46', code: 'se' },
  { prefix: '45', name: 'Denmark', slug: 'denmark', dial: '+45', code: 'dk' },
  { prefix: '44', name: 'United Kingdom', slug: 'united-kingdom', dial: '+44', code: 'uk' },
  { prefix: '39', name: 'Italy', slug: 'italy', dial: '+39', code: 'it' },
  { prefix: '34', name: 'Spain', slug: 'spain', dial: '+34', code: 'es' },
  { prefix: '33', name: 'France', slug: 'france', dial: '+33', code: 'fr' },
  { prefix: '32', name: 'Belgium', slug: 'belgium', dial: '+32', code: 'be' },
  { prefix: '31', name: 'Netherlands', slug: 'netherlands', dial: '+31', code: 'nl' },
  { prefix: '1', name: 'United States', slug: 'united-states', dial: '+1', code: 'us' },
];

function inferCountryFromDigits(digits: string, fallbackHint = ''): { name: string; slug: string } {
  const hint = fallbackHint.toLowerCase();
  if (/belgium/.test(hint)) return { name: 'Belgium', slug: 'belgium' };
  if (/netherlands|holland/.test(hint)) return { name: 'Netherlands', slug: 'netherlands' };
  if (/united kingdom|\buk\b/.test(hint)) return { name: 'United Kingdom', slug: 'united-kingdom' };
  if (/united states|\busa\b/.test(hint)) return { name: 'United States', slug: 'united-states' };
  if (/sweden/.test(hint)) return { name: 'Sweden', slug: 'sweden' };
  if (/indonesia/.test(hint)) return { name: 'Indonesia', slug: 'indonesia' };
  for (const entry of DIAL_COUNTRY_MAP) {
    if (digits.startsWith(entry.prefix)) {
      return { name: entry.name, slug: entry.slug };
    }
  }
  return { name: 'United Kingdom', slug: 'united-kingdom' };
}

export function listSupportedNokosCountries(): Array<{ name: string; dial: string; code: string }> {
  const byName = new Map<string, { name: string; dial: string; code: string }>();
  for (const c of [...MYTEMPSMS_COUNTRIES, ...SMSS_COUNTRIES]) {
    if (!byName.has(c.name)) {
      byName.set(c.name, { name: c.name, dial: c.dial, code: c.aliases[0] });
    }
  }
  byName.set('Netherlands', { name: 'Netherlands', dial: '+31', code: 'nl' });
  byName.set('Belgium', { name: 'Belgium', dial: '+32', code: 'be' });
  const list = Array.from(byName.values());
  list.sort((a, b) => {
    if (a.name === 'Indonesia') return -1;
    if (b.name === 'Indonesia') return 1;
    return a.name.localeCompare(b.name);
  });
  return list;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x27;|&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code) || 32))
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '));
}

export function extractOtpCode(text: string): string | null {
  const clean = text.replace(/\s+/g, ' ');
  // Hyphenated WhatsApp-like code: 123-456
  const waMatch = clean.match(/\b(\d{3})-(\d{3})\b/);
  if (waMatch) return `${waMatch[1]}${waMatch[2]}`;
  // Spaced WhatsApp / Telegram 6-digit code
  const spacedMatch = clean.match(/(?:code|kode|otp|verification|verifikasi|pin)[^0-9]{0,20}(\d{2,3})\s+(\d{3})/i);
  if (spacedMatch) return `${spacedMatch[1]}${spacedMatch[2]}`;
  // Contextual OTP keyword + 4-8 digits (including G-123456 / FB-12345)
  const ctxMatch = clean.match(/(?:code|kode|otp|pin|verif\w*|passcode|token|g-|fb-)\D{0,18}(\d{4,8})\b/i);
  if (ctxMatch) return ctxMatch[1];
  // Standalone 6-digit token
  const sixMatch = clean.match(/\b(\d{6})\b/);
  if (sixMatch) return sixMatch[1];
  const fourOrFive = clean.match(/\b(\d{4,5})\b/);
  return fourOrFive ? fourOrFive[1] : null;
}

/**
 * Parse SMS timestamp into epoch ms. Returns null if the timestamp is missing or unparseable.
 */
export function parseSmsTimestampMs(
  rawTime: string,
  dateTimeAttr?: string | null,
  nowMs = Date.now(),
): number | null {
  if (dateTimeAttr) {
    const parsedIso = Date.parse(dateTimeAttr.trim());
    if (Number.isFinite(parsedIso) && parsedIso > 0) return parsedIso;
  }

  const t = (rawTime || '').trim().toLowerCase();
  if (!t || t === '-' || t === 'unknown') return null;

  // Immediate/just now phrases
  if (
    /^(just now|now|moments? ago|a few seconds? ago|a second ago|less than a minute ago|baru saja|beberapa detik lalu|kurang dari semenit)/.test(
      t,
    )
  ) {
    return nowMs - 15_000;
  }

  // English relative: "2 min ago", "45 seconds ago", "1 hour ago", "3 days ago"
  const relMatch = t.match(
    /^(\d+|a|an)\s*(s|sec|secs|second|seconds|detik|m|min|mins|minute|minutes|menit|h|hr|hrs|hour|hours|jam|d|day|days|hari|w|wk|wks|week|weeks|minggu|mo|month|months|bulan|y|yr|year|years|tahun)\s*(?:ago|yang lalu|lalu)?$/i,
  );
  if (relMatch) {
    const rawNum = relMatch[1].toLowerCase();
    const n = rawNum === 'a' || rawNum === 'an' ? 1 : Number(rawNum);
    if (!Number.isFinite(n) || n < 0) return null;
    const unit = relMatch[2].toLowerCase();
    if (/^(s|sec|secs|second|seconds|detik)$/.test(unit)) return nowMs - n * 1_000;
    if (/^(m|min|mins|minute|minutes|menit)$/.test(unit)) return nowMs - n * 60_000;
    if (/^(h|hr|hrs|hour|hours|jam)$/.test(unit)) return nowMs - n * 3_600_000;
    if (/^(d|day|days|hari)$/.test(unit)) return nowMs - n * 86_400_000;
    if (/^(w|wk|wks|week|weeks|minggu)$/.test(unit)) return nowMs - n * 7 * 86_400_000;
    if (/^(mo|month|months|bulan)$/.test(unit)) return nowMs - n * 30 * 86_400_000;
    if (/^(y|yr|year|years|tahun)$/.test(unit)) return nowMs - n * 365 * 86_400_000;
  }

  if (/^(yesterday|kemarin)/.test(t)) {
    return nowMs - 86_400_000;
  }

  // Fallback absolute date parse (e.g. "12/20/2026, 8:13:49 PM", "2026-12-20 20:13:49")
  const parsedAbs = Date.parse(rawTime.trim());
  if (Number.isFinite(parsedAbs) && parsedAbs > 0) {
    return parsedAbs;
  }

  return null;
}

export function formatSmsAgeLabel(ageMinutes: number | null | undefined, fallbackTime: string): string {
  if (ageMinutes === null || ageMinutes === undefined || !Number.isFinite(ageMinutes)) {
    return fallbackTime || '-';
  }
  if (ageMinutes < 1) {
    const secs = Math.max(1, Math.round(ageMinutes * 60));
    return `${secs} dtk lalu`;
  }
  const mins = Math.round(ageMinutes);
  if (mins <= 59) return `${mins} mnt lalu`;
  const hrs = Math.round(mins / 60);
  if (hrs <= 23) return `${hrs} jam lalu`;
  return fallbackTime || `${Math.round(hrs / 24)} hari lalu`;
}

export function filterRecentSmsMessages(
  rawMessages: LiveSmsMessage[],
  maxAgeMinutes = NOKOS_MAX_SMS_AGE_MINUTES,
  nowMs = Date.now(),
): NokosInboxResult {
  const recent: LiveSmsMessage[] = [];
  let hiddenOldCount = 0;
  let hiddenUndatedCount = 0;

  for (const msg of rawMessages) {
    const tsMs =
      typeof msg.receivedAtMs === 'number' && Number.isFinite(msg.receivedAtMs)
        ? msg.receivedAtMs
        : parseSmsTimestampMs(msg.time, null, nowMs);

    if (tsMs === null) {
      hiddenUndatedCount += 1;
      continue;
    }

    const diffMs = nowMs - tsMs;
    // Allow tiny clock skew (-2 min) as "just now"
    if (diffMs < -2 * 60_000) {
      hiddenUndatedCount += 1;
      continue;
    }

    const ageMinutes = Math.max(0, diffMs / 60_000);
    if (ageMinutes <= maxAgeMinutes) {
      recent.push({
        ...msg,
        receivedAtMs: tsMs,
        ageMinutes,
        time: formatSmsAgeLabel(ageMinutes, msg.time),
        matchedApp: msg.matchedApp ?? detectAppFromSms(msg.sender, msg.text),
      });
    } else {
      hiddenOldCount += 1;
    }
  }

  recent.sort((a, b) => (a.ageMinutes ?? 999) - (b.ageMinutes ?? 999));

  return {
    messages: recent,
    hiddenOldCount,
    hiddenUndatedCount,
    maxAgeMinutes,
    totalScanned: rawMessages.length,
  };
}

function computeFreshScore(item: LiveNokosNumber): { score: number; isFresh: boolean; label: string } {
  let score = 40;
  if (item.addedFromFeed === 'recently-added') score += 55;
  else if (item.addedFromFeed === 'new-numbers') score += 50;
  else if (item.addedFromFeed === 'recently-received') score += 22;

  if (item.isOnline) score += 8;

  if (typeof item.totalMessages === 'number' && Number.isFinite(item.totalMessages)) {
    if (item.totalMessages <= 30) score += 48;
    else if (item.totalMessages <= 100) score += 38;
    else if (item.totalMessages <= 300) score += 26;
    else if (item.totalMessages <= 600) score += 14;
    else if (item.totalMessages <= 1200) score += 5;
    else score -= 12;
  }

  if (item.provider === 'mytempsms' || item.provider === 'asms.ai') score += 8;

  const isFresh =
    item.addedFromFeed === 'recently-added' ||
    item.addedFromFeed === 'new-numbers' ||
    (typeof item.totalMessages === 'number' && item.totalMessages <= 350);

  let label = 'AKTIF';
  if (item.addedFromFeed === 'recently-added' || item.addedFromFeed === 'new-numbers') {
    label = 'FRESH';
  } else if (typeof item.totalMessages === 'number' && item.totalMessages <= 150) {
    label = 'SUPER FRESH';
  } else if (typeof item.totalMessages === 'number' && item.totalMessages <= 350) {
    label = 'FRESH';
  } else if (typeof item.totalMessages === 'number' && item.totalMessages <= 700) {
    label = 'SEGAR';
  } else if (item.isOnline) {
    label = 'ONLINE';
  }

  return { score, isFresh, label };
}

function enrichFreshness(item: LiveNokosNumber): LiveNokosNumber {
  const { score, isFresh, label } = computeFreshScore(item);
  return {
    ...item,
    isFresh,
    freshScore: score,
    freshLabel: label,
  };
}

async function fetchTextWithTimeout(url: string, init?: RequestInit, timeoutMs = 9_000): Promise<string> {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'User-Agent': HTTP_UA,
      Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} dari ${new URL(url).hostname}`);
  }
  return res.text();
}

function parseMyTempSmsPageHtml(
  html: string,
  fallbackSlug: string,
  fallbackCountryName: string,
  addedFromFeed?: 'recently-added' | 'recently-received',
): LiveNokosNumber[] {
  const out: LiveNokosNumber[] = [];
  const seen = new Set<string>();

  // Extract metadata per UID from HTML cards (totalMessages & online badge)
  const metaByUid = new Map<string, { totalMessages: number | null; isOnline: boolean }>();
  const cardRe =
    /href="\/receive-sms-online\/([a-z-]+)-phone-number-(\d+)\.html"[\s\S]{0,900}?(?:RECEIVED MESSAGES IN TOTAL\.\s*<strong>(\d+)\+?|<span class="availability-status)/gi;
  let cm: RegExpExecArray | null;
  while ((cm = cardRe.exec(html)) !== null) {
    const uid = cm[2];
    const windowSlice = html.slice(cm.index, cm.index + 900);
    const totalMatch = windowSlice.match(/RECEIVED MESSAGES IN TOTAL\.\s*<strong>(\d+)\+?<\/strong>/i);
    const isOnline = /availability-status-online/i.test(windowSlice);
    metaByUid.set(uid, {
      totalMessages: totalMatch ? Number(totalMatch[1]) : null,
      isOnline,
    });
  }

  // Parse clean JSON-LD ItemList (contains exact unobfuscated phone number & public inbox URL)
  const ldMatches = html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi);
  for (const m of ldMatches) {
    try {
      const parsed = JSON.parse(m[1]) as Record<string, unknown> | Array<Record<string, unknown>>;
      const nodes = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed['@graph'])
          ? (parsed['@graph'] as Array<Record<string, unknown>>)
          : [parsed];
      for (const node of nodes) {
        if (node['@type'] !== 'ItemList' || !Array.isArray(node.itemListElement)) continue;
        for (const el of node.itemListElement as Array<{ name?: string; url?: string }>) {
          const url = String(el?.url || '').trim();
          const name = String(el?.name || '').trim();
          if (!url.includes('/receive-sms-online/') || url.includes('/buy-sms/')) continue;
          const digits = name.replace(/\D/g, '');
          if (digits.length < 7 || digits.length > 16 || seen.has(digits)) continue;
          seen.add(digits);
          const fullUrl = url.startsWith('http') ? url : `https://mytempsms.com${url}`;
          const uidMatch = fullUrl.match(/-phone-number-(\d+)\.html/i);
          const meta = uidMatch ? metaByUid.get(uidMatch[1]) : undefined;
          const countryInfo =
            fallbackSlug === 'recently-added' || fallbackSlug === 'recently-received'
              ? inferCountryFromDigits(digits)
              : { name: fallbackCountryName, slug: fallbackSlug };

          rememberNokosInbox(digits, 'mytempsms', fullUrl);
          out.push(
            enrichFreshness({
              number: digits,
              displayNumber: name.startsWith('+') ? name : `+${digits}`,
              country: countryInfo.name,
              countrySlug: countryInfo.slug,
              provider: 'mytempsms',
              inboxUrl: fullUrl,
              waCheckUrl: `https://wa.me/${digits}`,
              totalMessages: meta?.totalMessages ?? null,
              isOnline: meta?.isOnline ?? false,
              addedFromFeed,
            }),
          );
        }
      }
    } catch {
      // skip malformed JSON-LD
    }
  }
  return out;
}

async function fetchMyTempSmsCountryNumbers(
  slug: string,
  countryName: string,
  maxPages = MYTEMPSMS_MAX_PAGES_PER_COUNTRY,
  addedFromFeed?: 'recently-added' | 'recently-received',
): Promise<LiveNokosNumber[]> {
  const cacheKey = `mt:${slug}:${maxPages}`;
  const cached = poolCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < NOKOS_POOL_CACHE_TTL_MS) {
    return cached.items;
  }

  const pageNumbers = Array.from({ length: Math.max(1, maxPages) }, (_, i) => i + 1);
  const pageResults = await Promise.all(
    pageNumbers.map(async (page) => {
      const url =
        page === 1
          ? `https://mytempsms.com/receive-sms-online/${slug}-phone-number.html`
          : `https://mytempsms.com/receive-sms-online/${slug}-phone-number.html?page=${page}`;
      try {
        const html = await fetchTextWithTimeout(url);
        return parseMyTempSmsPageHtml(html, slug, countryName, addedFromFeed);
      } catch {
        return [];
      }
    }),
  );

  const dedup = new Map<string, LiveNokosNumber>();
  for (const list of pageResults) {
    for (const item of list) {
      if (!dedup.has(item.number)) dedup.set(item.number, item);
    }
  }
  const items = Array.from(dedup.values()).sort((a, b) => (b.freshScore ?? 0) - (a.freshScore ?? 0));
  if (items.length > 0) {
    poolCache.set(cacheKey, { fetchedAt: Date.now(), items });
  }
  return items;
}

async function fetchSmssCountryNumbers(slug: string, countryName: string): Promise<LiveNokosNumber[]> {
  const cacheKey = `smss:${slug}`;
  const cached = poolCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < NOKOS_POOL_CACHE_TTL_MS) {
    return cached.items;
  }

  const html = await fetchTextWithTimeout(`https://smss.net/countries/${slug}`);
  const out: LiveNokosNumber[] = [];
  const seen = new Set<string>();
  const re = /href="\/number\/(\d{7,16})"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const digits = m[1];
    if (seen.has(digits)) continue;
    seen.add(digits);
    const inboxUrl = `https://smss.net/number/${digits}`;
    rememberNokosInbox(digits, 'smss.net', inboxUrl);
    out.push(
      enrichFreshness({
        number: digits,
        displayNumber: `+${digits}`,
        country: countryName,
        countrySlug: slug,
        provider: 'smss.net',
        inboxUrl,
        waCheckUrl: `https://wa.me/${digits}`,
      }),
    );
  }
  if (out.length > 0) {
    poolCache.set(cacheKey, { fetchedAt: Date.now(), items: out });
  }
  return out;
}

function parseAnonymsmsNewPageHtml(html: string): LiveNokosNumber[] {
  const out: LiveNokosNumber[] = [];
  const seen = new Set<string>();

  // Primary: clean JSON-LD ItemList (60 fresh numbers per page pointing to asms.ai/number/<digits>)
  const ldMatches = html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi);
  for (const m of ldMatches) {
    try {
      const parsed = JSON.parse(m[1]) as Record<string, unknown>;
      if (parsed['@type'] !== 'ItemList' || !Array.isArray(parsed.itemListElement)) continue;
      for (const el of parsed.itemListElement as Array<{ name?: string; url?: string }>) {
        const name = String(el?.name || '').trim();
        const url = String(el?.url || '').trim();
        const digits = name.replace(/\D/g, '') || url.match(/\/number\/(\d{7,16})/)?.[1] || '';
        if (digits.length < 7 || digits.length > 16 || seen.has(digits)) continue;
        seen.add(digits);
        const info = inferCountryFromDigits(digits);
        const isAsms = /asms\.ai/i.test(url);
        const inboxUrl = isAsms
          ? url
          : `https://asms.ai/number/${digits}`;
        const provider: NokosProvider = isAsms ? 'asms.ai' : 'anonymsms';
        rememberNokosInbox(digits, provider, inboxUrl);
        out.push(
          enrichFreshness({
            number: digits,
            displayNumber: name.startsWith('+') ? name : `+${digits}`,
            country: info.name,
            countrySlug: info.slug,
            provider,
            inboxUrl,
            waCheckUrl: `https://wa.me/${digits}`,
            isOnline: true,
            addedFromFeed: 'new-numbers',
          }),
        );
      }
    } catch {
      // skip malformed JSON-LD
    }
  }

  // Fallback: anchor cards on anonymsms.com homepage
  if (out.length === 0) {
    const cardRe = /href="(?:https:\/\/(?:anonymsms\.com|asms\.ai))?\/number\/(\d{7,16})\/?"[^>]*>([\s\S]{0,700}?)<\/a>/g;
    let m: RegExpExecArray | null;
    while ((m = cardRe.exec(html)) !== null) {
      const digits = m[1];
      if (seen.has(digits)) continue;
      seen.add(digits);
      const plain = stripTags(m[2]);
      const info = inferCountryFromDigits(digits, plain);
      const inboxUrl = `https://anonymsms.com/number/${digits}/`;
      rememberNokosInbox(digits, 'anonymsms', inboxUrl);
      out.push(
        enrichFreshness({
          number: digits,
          displayNumber: `+${digits}`,
          country: info.name,
          countrySlug: info.slug,
          provider: 'anonymsms',
          inboxUrl,
          waCheckUrl: `https://wa.me/${digits}`,
          isOnline: true,
          addedFromFeed: 'new-numbers',
        }),
      );
    }
  }
  return out;
}

async function fetchAnonymsmsNumbers(maxNewPages = ANONYMSMS_NEW_MAX_PAGES): Promise<LiveNokosNumber[]> {
  const cacheKey = `anon:new:${maxNewPages}`;
  const cached = poolCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < NOKOS_POOL_CACHE_TTL_MS) {
    return cached.items;
  }

  const urls = [
    ...Array.from({ length: Math.max(1, maxNewPages) }, (_, i) =>
      i === 0 ? 'https://anonymsms.com/new-numbers/' : `https://anonymsms.com/new-numbers/?page=${i + 1}`,
    ),
    'https://anonymsms.com/',
  ];

  const results = await Promise.all(
    urls.map((u) => fetchTextWithTimeout(u).then(parseAnonymsmsNewPageHtml).catch(() => [])),
  );

  const dedup = new Map<string, LiveNokosNumber>();
  for (const list of results) {
    for (const item of list) {
      if (!dedup.has(item.number)) dedup.set(item.number, item);
    }
  }
  const items = Array.from(dedup.values());
  if (items.length > 0) {
    poolCache.set(cacheKey, { fetchedAt: Date.now(), items });
  }
  return items;
}

async function fetchMyTempSmsInboxRaw(inboxUrl: string): Promise<LiveSmsMessage[]> {
  if (!/^https:\/\/mytempsms\.com\/receive-sms-online\//i.test(inboxUrl)) return [];
  const html = await fetchTextWithTimeout(inboxUrl);
  const nowMs = Date.now();
  const messages: LiveSmsMessage[] = [];
  const blocks = html.split(/<article\s+class="sms-item">/gi).slice(1);
  for (const blk of blocks) {
    const senderTitleMatch = blk.match(/class="sms-sender-name"[\s\S]*?<span[^>]*title="([^"]+)"/i);
    const senderFallbackMatch = blk.match(/class="sms-sender-name"[^>]*>([\s\S]*?)<\/span>/i);
    const textMatch = blk.match(/<div\s+class="sms-message"[^>]*>([\s\S]*?)<\/div>/i);
    const timeMatch = blk.match(/<time\s+class="sms-time"[^>]*(?:datetime="([^"]+)")?[^>]*>([\s\S]*?)<\/time>/i);
    if (!textMatch) continue;
    const sender = senderTitleMatch
      ? decodeHtmlEntities(senderTitleMatch[1])
      : senderFallbackMatch
        ? stripTags(senderFallbackMatch[1])
        : 'SMS';
    const text = stripTags(textMatch[1]);
    const dateTimeAttr = timeMatch?.[1] || null;
    const rawTime = timeMatch ? stripTags(timeMatch[2]) : '';
    if (!text) continue;
    const receivedAtMs = parseSmsTimestampMs(rawTime, dateTimeAttr, nowMs);
    messages.push({
      sender: sender || 'SMS',
      text,
      time: rawTime || '-',
      otp: extractOtpCode(text),
      receivedAtMs,
      ageMinutes: receivedAtMs !== null ? Math.max(0, (nowMs - receivedAtMs) / 60_000) : null,
      matchedApp: detectAppFromSms(sender, text),
    });
    if (messages.length >= 25) break;
  }
  return messages;
}

async function fetchAsmsOrAnonymInboxRaw(url: string): Promise<LiveSmsMessage[]> {
  const html = await fetchTextWithTimeout(url);
  const nowMs = Date.now();
  const messages: LiveSmsMessage[] = [];
  const blocks = html.split(/<div class="ring-gradient rounded-2xl bg-white\/\[0\.03\] p-5">/g).slice(1);
  for (const blk of blocks) {
    const senderSpanMatch = blk.match(/<span class="font-semibold[^"]*">([\s\S]*?)<\/span>/i);
    const senderLinkMatch = blk.match(/<a[^>]*>([\s\S]*?)<\/a>/i);
    const timeTagMatch = blk.match(/<time([^>]*)>([\s\S]*?)<\/time>/i);
    const dateTimeAttr = timeTagMatch?.[1]?.match(/dateTime="([^"]+)"/i)?.[1] || null;
    const rawTime = timeTagMatch ? stripTags(timeTagMatch[2]) : '';
    const textMatch = blk.match(/<p class="mt-2[^"]*">([\s\S]*?)<\/p>/i);
    if (!textMatch) continue;
    const sender = senderSpanMatch
      ? stripTags(senderSpanMatch[1])
      : senderLinkMatch
        ? stripTags(senderLinkMatch[1])
        : 'SMS';
    const text = stripTags(textMatch[1]);
    if (!text) continue;
    const btnMatch = blk.match(/aria-label="Copy code"[^>]*>(\d{4,8})/);
    const otp = btnMatch?.[1] || extractOtpCode(text);
    const receivedAtMs = parseSmsTimestampMs(rawTime, dateTimeAttr, nowMs);
    messages.push({
      sender: sender || 'SMS',
      text,
      time: rawTime || '-',
      otp: otp || null,
      receivedAtMs,
      ageMinutes: receivedAtMs !== null ? Math.max(0, (nowMs - receivedAtMs) / 60_000) : null,
      matchedApp: detectAppFromSms(sender, text),
    });
    if (messages.length >= 25) break;
  }
  return messages;
}

export async function fetchNokosInboxFiltered(
  item: {
    number: string;
    provider?: NokosProvider;
    inboxUrl?: string;
  },
  maxAgeMinutes = NOKOS_MAX_SMS_AGE_MINUTES,
): Promise<NokosInboxResult> {
  const digits = item.number.replace(/\D/g, '');
  if (!digits) throw new Error('Nomor virtual tidak valid.');

  const cached = nokosInboxCache.get(digits);
  const resolvedMyTempUrl = item.inboxUrl?.includes('mytempsms.com')
    ? item.inboxUrl
    : cached?.provider === 'mytempsms'
      ? cached.inboxUrl
      : undefined;

  const tryRawFetch = async (): Promise<LiveSmsMessage[]> => {
    if (resolvedMyTempUrl) {
      try {
        const msgs = await fetchMyTempSmsInboxRaw(resolvedMyTempUrl);
        if (msgs.length > 0 || item.provider === 'mytempsms') return msgs;
      } catch {
        if (item.provider === 'mytempsms') return [];
      }
    }

    const candidates: Array<{ prov: 'asms.ai' | 'anonymsms' | 'smss.net'; url: string }> = [];
    if (item.provider === 'asms.ai' || item.inboxUrl?.includes('asms.ai')) {
      candidates.push(
        { prov: 'asms.ai', url: `https://asms.ai/number/${digits}` },
        { prov: 'anonymsms', url: `https://anonymsms.com/number/${digits}/` },
        { prov: 'smss.net', url: `https://smss.net/number/${digits}` },
      );
    } else if (item.provider === 'anonymsms') {
      candidates.push(
        { prov: 'anonymsms', url: `https://anonymsms.com/number/${digits}/` },
        { prov: 'asms.ai', url: `https://asms.ai/number/${digits}` },
        { prov: 'smss.net', url: `https://smss.net/number/${digits}` },
      );
    } else {
      candidates.push(
        { prov: 'asms.ai', url: `https://asms.ai/number/${digits}` },
        { prov: 'anonymsms', url: `https://anonymsms.com/number/${digits}/` },
        { prov: 'smss.net', url: `https://smss.net/number/${digits}` },
      );
    }

    for (const c of candidates) {
      try {
        if (c.prov === 'smss.net') {
          const html = await fetchTextWithTimeout(c.url);
          const nowMs = Date.now();
          const messages: LiveSmsMessage[] = [];
          const splitBlocks = html.split(/<div class="p-4 sm:p-5">/g).slice(1);
          for (const blk of splitBlocks) {
            const senderMatch = blk.match(/<span class="min-w-0 truncate font-semibold">([\s\S]*?)<\/span>/);
            const timeMatch = blk.match(/<span class="shrink-0 text-xs text-muted-2">([\s\S]*?)<\/span>/);
            const textMatch = blk.match(/<p class="mt-3[^"]*">([\s\S]*?)<\/p>/);
            if (!textMatch) continue;
            const sender = senderMatch ? stripTags(senderMatch[1]) : 'Unknown';
            const rawTime = timeMatch ? stripTags(timeMatch[1]) : '';
            const text = stripTags(textMatch[1]);
            if (!text) continue;
            const codeMatch = blk.match(/<span class="rounded-lg bg-surface-2[^"]*">([^<]+)<\/span>/);
            const otp = (codeMatch ? stripTags(codeMatch[1]) : '') || extractOtpCode(text);
            const receivedAtMs = parseSmsTimestampMs(rawTime, null, nowMs);
            messages.push({
              sender: sender || 'SMS',
              text,
              time: rawTime || '-',
              otp: otp || null,
              receivedAtMs,
              ageMinutes: receivedAtMs !== null ? Math.max(0, (nowMs - receivedAtMs) / 60_000) : null,
              matchedApp: detectAppFromSms(sender, text),
            });
            if (messages.length >= 20) break;
          }
          if (messages.length > 0) return messages;
        } else {
          const msgs = await fetchAsmsOrAnonymInboxRaw(c.url);
          if (msgs.length > 0) return msgs;
        }
      } catch {
        // Try next provider
      }
    }
    return [];
  };

  const raw = await tryRawFetch();
  return filterRecentSmsMessages(raw, maxAgeMinutes);
}

export async function fetchNokosInboxMessages(item: {
  number: string;
  provider?: NokosProvider;
  inboxUrl?: string;
}): Promise<LiveSmsMessage[]> {
  const res = await fetchNokosInboxFiltered(item, NOKOS_MAX_SMS_AGE_MINUTES);
  return res.messages;
}

function matchCountries(list: NokosCountryDef[], query: string): NokosCountryDef[] {
  const q = query.replace(/^\+/, '');
  return list.filter(
    (c) =>
      c.slug === query ||
      c.slug.includes(query) ||
      c.name.toLowerCase().includes(query) ||
      c.dial.replace(/^\+/, '') === q ||
      c.aliases.some((a) => a === query || a === q || (query.length >= 3 && a.includes(query))),
  );
}

function dedupAndSortFresh(pool: LiveNokosNumber[]): LiveNokosNumber[] {
  const dedup = new Map<string, LiveNokosNumber>();
  for (const raw of pool) {
    const item = raw.freshScore !== undefined ? raw : enrichFreshness(raw);
    const prev = dedup.get(item.number);
    if (!prev || (item.freshScore ?? 0) > (prev.freshScore ?? 0)) {
      dedup.set(item.number, item);
    }
  }
  return Array.from(dedup.values()).sort((a, b) => (b.freshScore ?? 0) - (a.freshScore ?? 0));
}

async function fetchPoolForCountryQuery(rawQuery: string): Promise<{
  pool: LiveNokosNumber[];
  matched: boolean;
  countryLabel: string;
  countrySlug: string;
}> {
  const rawQ = rawQuery.trim().toLowerCase();
  const isSpecific = Boolean(rawQ && rawQ !== 'random' && rawQ !== 'all' && rawQ !== 'acak' && rawQ !== 'fresh');
  const tasks: Array<Promise<LiveNokosNumber[]>> = [];

  if (isSpecific) {
    const matchedMyTemp = matchCountries(MYTEMPSMS_COUNTRIES, rawQ);
    const matchedSmss = matchCountries(SMSS_COUNTRIES, rawQ);
    const targetSlugs = new Set<string>([
      ...matchedMyTemp.map((c) => c.slug),
      ...matchedSmss.map((c) => c.slug),
    ]);

    if (['nl', 'netherlands', 'belanda', '31', '+31'].includes(rawQ)) targetSlugs.add('netherlands');
    if (['be', 'belgia', 'belgium', '32', '+32'].includes(rawQ)) targetSlugs.add('belgium');
    if (['uk', 'gb', 'inggris', 'united-kingdom', '44', '+44'].includes(rawQ)) {
      targetSlugs.add('united-kingdom');
      targetSlugs.add('uk');
    }
    if (['us', 'usa', 'amerika', 'united-states', '1', '+1'].includes(rawQ)) {
      targetSlugs.add('united-states');
      targetSlugs.add('usa');
    }
    if (['se', 'swedia', 'sweden', '46', '+46'].includes(rawQ)) targetSlugs.add('sweden');
    if (['ua', 'ukraina', 'ukraine', '380', '+380'].includes(rawQ)) targetSlugs.add('ukraine');

    for (const c of matchedMyTemp) {
      tasks.push(fetchMyTempSmsCountryNumbers(c.slug, c.name, MYTEMPSMS_MAX_PAGES_PER_COUNTRY).catch(() => []));
    }
    for (const c of matchedSmss) {
      tasks.push(fetchSmssCountryNumbers(c.slug, c.name).catch(() => []));
    }

    // Also filter fresh feeds (mytempsms recently-added + anonymsms new-numbers) to matching countries
    if (targetSlugs.size > 0) {
      tasks.push(
        fetchMyTempSmsCountryNumbers('recently-added', 'Fresh', 3, 'recently-added')
          .then((list) =>
            list.filter(
              (n) =>
                targetSlugs.has(n.countrySlug) ||
                (targetSlugs.has('usa') && n.countrySlug === 'united-states') ||
                (targetSlugs.has('uk') && n.countrySlug === 'united-kingdom'),
            ),
          )
          .catch(() => []),
      );
      tasks.push(
        fetchAnonymsmsNumbers(ANONYMSMS_NEW_MAX_PAGES)
          .then((list) =>
            list.filter(
              (n) =>
                targetSlugs.has(n.countrySlug) ||
                (targetSlugs.has('usa') && n.countrySlug === 'united-states') ||
                (targetSlugs.has('uk') && n.countrySlug === 'united-kingdom'),
            ),
          )
          .catch(() => []),
      );
    }

    const pool = dedupAndSortFresh((await Promise.all(tasks)).flat());
    if (pool.length > 0) {
      return {
        pool,
        matched: true,
        countryLabel: pool[0].country,
        countrySlug: pool[0].countrySlug,
      };
    }

    // Fallback to rich fresh global pool
    const fallback = await Promise.all([
      fetchMyTempSmsCountryNumbers('indonesia', 'Indonesia', 5).catch(() => []),
      fetchMyTempSmsCountryNumbers('recently-added', 'Fresh', 2, 'recently-added').catch(() => []),
      fetchAnonymsmsNumbers(2).catch(() => []),
    ]);
    return {
      pool: dedupAndSortFresh(fallback.flat()),
      matched: false,
      countryLabel: 'Indonesia & Dunia',
      countrySlug: 'all',
    };
  }

  // Global/Fresh spin: Indonesia (multi-page) + Malaysia + Philippines + recently-added + recently-received + AnonymSMS new-numbers (3 pages = ~180 fresh)
  const poolResults = await Promise.all([
    fetchMyTempSmsCountryNumbers('indonesia', 'Indonesia', 5).catch(() => []),
    fetchMyTempSmsCountryNumbers('recently-added', 'Fresh', 3, 'recently-added').catch(() => []),
    fetchMyTempSmsCountryNumbers('recently-received', 'Active', 2, 'recently-received').catch(() => []),
    fetchAnonymsmsNumbers(ANONYMSMS_NEW_MAX_PAGES).catch(() => []),
    fetchMyTempSmsCountryNumbers('malaysia', 'Malaysia', 3).catch(() => []),
    fetchMyTempSmsCountryNumbers('usa', 'United States', 3).catch(() => []),
    fetchMyTempSmsCountryNumbers('uk', 'United Kingdom', 3).catch(() => []),
  ]);
  const pool = dedupAndSortFresh(poolResults.flat());
  return {
    pool,
    matched: true,
    countryLabel: 'Fresh Indonesia & Dunia',
    countrySlug: 'all',
  };
}

function pickFreshCandidate(pool: LiveNokosNumber[], userId: string): LiveNokosNumber {
  const prev = userGachaState.get(userId);
  const recentSet = new Set(prev?.recentPicked || []);
  // Focus on top 45% freshest numbers first, excluding numbers user just rolled
  const freshBucket = pool.filter((n) => n.isFresh);
  const primaryPool = freshBucket.length >= 6 ? freshBucket : pool.slice(0, Math.max(8, Math.ceil(pool.length * 0.55)));
  const unseen = primaryPool.filter((n) => !recentSet.has(n.number));
  const chooseFrom = unseen.length > 0 ? unseen : primaryPool;
  return chooseFrom[crypto.randomInt(0, chooseFrom.length)];
}

function recordPicked(userId: string, picked: LiveNokosNumber, appKey?: string): void {
  const prev = userGachaState.get(userId) || {};
  const recentPicked = [picked.number, ...(prev.recentPicked || []).filter((n) => n !== picked.number)].slice(0, 15);
  userGachaState.set(userId, {
    ...prev,
    nokos: picked,
    recentPicked,
    lastAppKey: appKey ?? prev.lastAppKey,
  });
}

export async function listNokosNumbersByCountry(
  countryQuery?: string,
  page = 1,
  pageSize = 15,
): Promise<NokosCountryListResult> {
  const { pool, countryLabel, countrySlug } = await fetchPoolForCountryQuery(countryQuery || 'indonesia');
  const safeSize = Math.max(5, Math.min(25, pageSize));
  const totalPages = Math.max(1, Math.ceil(pool.length / safeSize));
  const safePage = Math.max(1, Math.min(totalPages, page));
  const start = (safePage - 1) * safeSize;
  const slice = pool.slice(start, start + safeSize);

  return {
    countryLabel,
    countrySlug,
    numbers: slice,
    totalAvailable: pool.length,
    freshCount: pool.filter((n) => n.isFresh).length,
    page: safePage,
    pageSize: safeSize,
    totalPages,
  };
}

export async function gachaLiveNokos(
  userId: string,
  countryQuery?: string,
): Promise<NokosGachaResult> {
  const rawQ = (countryQuery || '').trim().toLowerCase();
  const isSpecific = Boolean(rawQ && rawQ !== 'random' && rawQ !== 'all' && rawQ !== 'acak' && rawQ !== 'fresh');
  const { pool, matched } = await fetchPoolForCountryQuery(countryQuery || '');

  if (pool.length === 0) {
    throw new Error('Server nokos publik sedang sibuk atau tidak merespons. Coba putar gacha lagi sebentar.');
  }

  const picked = pickFreshCandidate(pool, userId);
  const inbox = await fetchNokosInboxFiltered(picked, NOKOS_MAX_SMS_AGE_MINUTES).catch(() => ({
    messages: [] as LiveSmsMessage[],
    hiddenOldCount: 0,
    hiddenUndatedCount: 0,
    maxAgeMinutes: NOKOS_MAX_SMS_AGE_MINUTES,
    totalScanned: 0,
  }));

  recordPicked(userId, picked);

  const alternatives = pool.filter((n) => n.number !== picked.number).slice(0, 5);

  return {
    picked,
    messages: inbox.messages,
    hiddenOldCount: inbox.hiddenOldCount,
    hiddenUndatedCount: inbox.hiddenUndatedCount,
    maxAgeMinutes: inbox.maxAgeMinutes,
    totalAvailable: pool.length,
    freshCount: pool.filter((n) => n.isFresh).length,
    countriesScanned: Array.from(new Set(pool.map((p) => p.country))),
    requestedCountry: isSpecific ? rawQ : undefined,
    requestedCountryMatched: matched,
    alternatives,
  };
}

export async function gachaNokosForApp(
  userId: string,
  appQuery: string,
  countryQuery?: string,
): Promise<NokosGachaResult> {
  const app = resolveNokosApp(appQuery);
  if (!app) {
    throw new Error(`Aplikasi "${appQuery}" tidak ditemukan. Ketik .nokosapp untuk melihat daftar aplikasi.`);
  }

  let pool: LiveNokosNumber[] = [];
  let matched = true;

  if (countryQuery && countryQuery.trim()) {
    const res = await fetchPoolForCountryQuery(countryQuery);
    pool = res.pool;
    matched = res.matched;
  } else {
    // Load multi-country fresh pools recommended for this app
    const topCountries = app.recommendedCountries.slice(0, 3);
    const results = await Promise.all(
      topCountries.map((slug) => fetchPoolForCountryQuery(slug).then((r) => r.pool).catch(() => [])),
    );
    pool = dedupAndSortFresh(results.flat());
  }

  if (pool.length === 0) {
    throw new Error('Server nokos publik sedang sibuk. Coba ulangi beberapa detik lagi.');
  }

  const picked = pickFreshCandidate(pool, userId);
  const inbox = await fetchNokosInboxFiltered(picked, NOKOS_MAX_SMS_AGE_MINUTES).catch(() => ({
    messages: [] as LiveSmsMessage[],
    hiddenOldCount: 0,
    hiddenUndatedCount: 0,
    maxAgeMinutes: NOKOS_MAX_SMS_AGE_MINUTES,
    totalScanned: 0,
  }));

  recordPicked(userId, picked, app.key);

  const alternatives = pool.filter((n) => n.number !== picked.number).slice(0, 6);

  return {
    picked,
    messages: inbox.messages,
    hiddenOldCount: inbox.hiddenOldCount,
    hiddenUndatedCount: inbox.hiddenUndatedCount,
    maxAgeMinutes: inbox.maxAgeMinutes,
    totalAvailable: pool.length,
    freshCount: pool.filter((n) => n.isFresh).length,
    countriesScanned: Array.from(new Set(pool.map((p) => p.country))),
    requestedCountry: countryQuery?.trim() || undefined,
    requestedCountryMatched: matched,
    app,
    alternatives,
  };
}

export function getLastNokosForUser(userId: string): LiveNokosNumber | null {
  return userGachaState.get(userId)?.nokos || null;
}

export function getLastNokosAppForUser(userId: string): NokosAppDef | null {
  const key = userGachaState.get(userId)?.lastAppKey;
  return key ? resolveNokosApp(key) : null;
}

// ============================================================
// TEMP MAIL (MAIL.TM / TEMP-MAIL.IO / GUERRILLAMAIL)
// ============================================================

const RANDOM_HANDLES = [
  'bax', 'zera', 'kairo', 'vion', 'nexo', 'luma', 'riko', 'sena',
  'ryu', 'tara', 'dax', 'mira', 'elio', 'zen', 'nova', 'arvo',
];

function randomHandle(): string {
  const base = RANDOM_HANDLES[crypto.randomInt(0, RANDOM_HANDLES.length)];
  const suffix = crypto.randomBytes(3).toString('hex');
  return `${base}${suffix}`;
}

async function createMailTmSession(): Promise<TempMailSession> {
  const domRes = await fetch('https://api.mail.tm/domains?page=1', {
    signal: AbortSignal.timeout(8000),
    headers: { 'User-Agent': HTTP_UA },
  });
  if (!domRes.ok) throw new Error(`mail.tm domains HTTP ${domRes.status}`);
  const domJson = (await domRes.json()) as {
    'hydra:member'?: Array<{ domain: string; isActive?: boolean }>;
  };
  const activeDomain =
    domJson['hydra:member']?.find((d) => d.isActive !== false)?.domain ||
    domJson['hydra:member']?.[0]?.domain;
  if (!activeDomain) throw new Error('mail.tm tidak mengembalikan domain aktif');

  const email = `${randomHandle()}@${activeDomain}`;
  const password = crypto.randomBytes(12).toString('base64url');

  const accRes = await fetch('https://api.mail.tm/accounts', {
    method: 'POST',
    signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json', 'User-Agent': HTTP_UA },
    body: JSON.stringify({ address: email, password }),
  });
  if (!accRes.ok) throw new Error(`mail.tm create account HTTP ${accRes.status}`);

  const tokRes = await fetch('https://api.mail.tm/token', {
    method: 'POST',
    signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json', 'User-Agent': HTTP_UA },
    body: JSON.stringify({ address: email, password }),
  });
  if (!tokRes.ok) throw new Error(`mail.tm token HTTP ${tokRes.status}`);
  const tokJson = (await tokRes.json()) as { token?: string };
  if (!tokJson.token) throw new Error('mail.tm token kosong');

  return {
    provider: 'mail.tm',
    email,
    token: tokJson.token,
    password,
    createdAt: Date.now(),
  };
}

async function createTempMailIoSession(): Promise<TempMailSession> {
  const res = await fetch('https://api.internal.temp-mail.io/api/v3/email/new', {
    method: 'POST',
    signal: AbortSignal.timeout(8000),
    headers: {
      'User-Agent': HTTP_UA,
      'Content-Type': 'application/json',
      'Application-Name': 'web',
      'Application-Version': '2.2.0',
    },
    body: JSON.stringify({ min_name_length: 8, max_name_length: 12 }),
  });
  if (!res.ok) throw new Error(`temp-mail.io HTTP ${res.status}`);
  const data = (await res.json()) as { email?: string; token?: string };
  if (!data.email || !data.token) throw new Error('temp-mail.io respons tidak lengkap');
  return {
    provider: 'temp-mail.io',
    email: data.email,
    token: data.token,
    createdAt: Date.now(),
  };
}

async function createGuerrillaSession(): Promise<TempMailSession> {
  const res = await fetch('https://api.guerrillamail.com/ajax.php?f=get_email_address&lang=en', {
    signal: AbortSignal.timeout(8000),
    headers: { 'User-Agent': HTTP_UA },
  });
  if (!res.ok) throw new Error(`guerrillamail HTTP ${res.status}`);
  const data = (await res.json()) as { email_addr?: string; sid_token?: string };
  if (!data.email_addr || !data.sid_token) throw new Error('guerrillamail respons tidak lengkap');
  return {
    provider: 'guerrillamail',
    email: data.email_addr,
    token: data.sid_token,
    createdAt: Date.now(),
  };
}

export async function createLiveTempMail(userId: string): Promise<TempMailSession> {
  const creators = [createMailTmSession, createGuerrillaSession];
  const errors: string[] = [];

  for (const fn of creators) {
    try {
      const session = await fn();
      const prev = userGachaState.get(userId) || {};
      userGachaState.set(userId, { ...prev, mail: session });
      return session;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'error');
    }
  }
  throw new Error(`Semua layanan temp-mail gagal dijangkau: ${errors.join(' | ')}`);
}

export function getLastTempMailForUser(userId: string): TempMailSession | null {
  return userGachaState.get(userId)?.mail || null;
}

export async function fetchTempMailInbox(session: TempMailSession): Promise<TempEmailMessage[]> {
  if (session.provider === 'mail.tm') {
    const res = await fetch('https://api.mail.tm/messages?page=1', {
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: `Bearer ${session.token}`,
        'User-Agent': HTTP_UA,
      },
    });
    if (!res.ok) throw new Error(`mail.tm inbox HTTP ${res.status}`);
    const data = (await res.json()) as {
      'hydra:member'?: Array<{
        id: string;
        from?: { address?: string; name?: string };
        subject?: string;
        intro?: string;
        createdAt?: string;
      }>;
    };
    const list = data['hydra:member'] || [];
    const results: TempEmailMessage[] = [];
    for (const item of list.slice(0, 8)) {
      let bodyText = item.intro || '';
      try {
        const detailRes = await fetch(`https://api.mail.tm/messages/${item.id}`, {
          signal: AbortSignal.timeout(5000),
          headers: { Authorization: `Bearer ${session.token}`, 'User-Agent': HTTP_UA },
        });
        if (detailRes.ok) {
          const detail = (await detailRes.json()) as { text?: string; html?: string[] };
          bodyText = (detail.text || stripTags((detail.html || []).join(' ')) || bodyText).trim();
        }
      } catch {
        // use intro
      }
      const preview = bodyText.replace(/\s+/g, ' ').slice(0, 260);
      results.push({
        id: item.id,
        from: item.from?.address || item.from?.name || 'Unknown',
        subject: item.subject || '(Tanpa Subjek)',
        preview,
        date: item.createdAt || '',
        otp: extractOtpCode(`${item.subject || ''} ${preview}`),
      });
    }
    return results;
  }

  if (session.provider === 'temp-mail.io') {
    const res = await fetch(
      `https://api.internal.temp-mail.io/api/v3/email/${encodeURIComponent(session.email)}/messages`,
      {
        signal: AbortSignal.timeout(8000),
        headers: {
          'User-Agent': HTTP_UA,
          'Application-Name': 'web',
          'Application-Version': '2.2.0',
        },
      },
    );
    if (!res.ok) throw new Error(`temp-mail.io inbox HTTP ${res.status}`);
    const list = (await res.json()) as Array<{
      id?: string;
      from?: string;
      subject?: string;
      body_text?: string;
      body_html?: string;
      created_at?: string;
    }>;
    return (Array.isArray(list) ? list : []).slice(0, 8).map((item, idx) => {
      const text = (item.body_text || stripTags(item.body_html || '')).replace(/\s+/g, ' ').slice(0, 260);
      return {
        id: item.id || String(idx + 1),
        from: item.from || 'Unknown',
        subject: item.subject || '(Tanpa Subjek)',
        preview: text,
        date: item.created_at || '',
        otp: extractOtpCode(`${item.subject || ''} ${text}`),
      };
    });
  }

  // guerrillamail
  const res = await fetch(
    `https://api.guerrillamail.com/ajax.php?f=get_email_list&offset=0&sid_token=${encodeURIComponent(session.token)}`,
    { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': HTTP_UA } },
  );
  if (!res.ok) throw new Error(`guerrillamail inbox HTTP ${res.status}`);
  const data = (await res.json()) as {
    list?: Array<{
      mail_id: string | number;
      mail_from?: string;
      mail_subject?: string;
      mail_excerpt?: string;
      mail_date?: string;
    }>;
  };
  return (data.list || [])
    .filter((m) => String(m.mail_from || '').toLowerCase() !== 'no-reply@guerrillamail.com')
    .slice(0, 8)
    .map((m) => {
      const preview = decodeHtmlEntities(m.mail_excerpt || '').slice(0, 260);
      return {
        id: String(m.mail_id),
        from: m.mail_from || 'Unknown',
        subject: m.mail_subject || '(Tanpa Subjek)',
        preview,
        date: m.mail_date || '',
        otp: extractOtpCode(`${m.mail_subject || ''} ${preview}`),
      };
    });
}

// ============================================================
// GMAIL SEMENTARA (DOT-TRICK + PLUS ALIAS) & TEMP IDENTITY KIT
// ============================================================

export function generateGmailAliases(input?: string, count = 8): {
  baseEmail: string;
  aliases: string[];
  isCustomBase: boolean;
} {
  const raw = (input || '').trim().toLowerCase();
  let local = '';
  let isCustomBase = false;

  if (raw) {
    const atIdx = raw.indexOf('@');
    const candidate = (atIdx > 0 ? raw.slice(0, atIdx) : raw)
      .split('+')[0]
      .replace(/[^a-z0-9]/g, '');
    if (candidate.length >= 3) {
      local = candidate.slice(0, 28);
      isCustomBase = true;
    }
  }

  if (!local) {
    const syllables = ['ryu', 'ken', 'zaki', 'nara', 'vino', 'dika', 'sena', 'tama', 'rafi', 'alif'];
    local =
      syllables[crypto.randomInt(0, syllables.length)] +
      syllables[crypto.randomInt(0, syllables.length)] +
      String(crypto.randomInt(10, 999));
  }

  const out = new Set<string>();
  const tags = ['wa', 'otp', 'rbx', 'ig', 'dc', 'shop', 'dev', 'mail'];

  // 1. Plus aliases (+tag123)
  for (let i = 0; i < 4; i++) {
    const tag = tags[crypto.randomInt(0, tags.length)];
    const num = crypto.randomInt(10, 99);
    out.add(`${local}+${tag}${num}@gmail.com`);
  }

  // 2. Gmail dot-trick variations (Gmail ignores dots in local-part)
  if (local.length >= 4) {
    for (let attempt = 0; attempt < 24 && out.size < count - 1; attempt++) {
      let dotted = '';
      for (let i = 0; i < local.length; i++) {
        dotted += local[i];
        if (i < local.length - 1 && crypto.randomInt(0, 100) < 42) {
          dotted += '.';
        }
      }
      if (dotted.includes('.')) {
        out.add(`${dotted}@gmail.com`);
      }
    }
  }

  // 3. googlemail.com alias (delivers to same Gmail)
  out.add(`${local}@googlemail.com`);

  return {
    baseEmail: `${local}@gmail.com`,
    aliases: Array.from(out).slice(0, count),
    isCustomBase,
  };
}

export function generateTempIdentityKit(): TempIdentityKit {
  const firstNames = [
    'Raka', 'Daffa', 'Naufal', 'Bagas', 'Kenzo', 'Zidan', 'Alden', 'Farel',
    'Alya', 'Nadia', 'Kayla', 'Salsa', 'Rania', 'Zara', 'Mika', 'Keira',
  ];
  const lastNames = [
    'Pratama', 'Saputra', 'Wijaya', 'Mahendra', 'Kusuma', 'Permana', 'Hidayat', 'Nugraha',
    'Santoso', 'Ramadhan', 'Setiawan', 'Fauzan', 'Lestari', 'Azzahra',
  ];
  const cities = [
    'Jakarta Selatan', 'Bandung', 'Surabaya', 'Yogyakarta', 'Semarang',
    'Malang', 'Denpasar', 'Makassar', 'Medan', 'Tangerang',
  ];
  const bios = [
    'Just chilling and building cool stuff.',
    'Music & gaming everyday.',
    'Lowkey online, DM for collab.',
    'Coffee, code, repeat.',
    'Roblox builder & audio enjoyer.',
  ];
  const uas = [
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  ];

  const fn = firstNames[crypto.randomInt(0, firstNames.length)];
  const ln = lastNames[crypto.randomInt(0, lastNames.length)];
  const tagNum = crypto.randomInt(100, 9999);
  const username = `${fn.toLowerCase()}.${ln.toLowerCase()}${tagNum}`;

  const year = crypto.randomInt(1996, 2005);
  const month = String(crypto.randomInt(1, 13)).padStart(2, '0');
  const day = String(crypto.randomInt(1, 28)).padStart(2, '0');

  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const syms = '!@#$%&*';
  const all = upper + lower + digits + syms;
  const pwdChars = [
    upper[crypto.randomInt(0, upper.length)],
    lower[crypto.randomInt(0, lower.length)],
    digits[crypto.randomInt(0, digits.length)],
    syms[crypto.randomInt(0, syms.length)],
  ];
  for (let i = 0; i < 10; i++) {
    pwdChars.push(all[crypto.randomInt(0, all.length)]);
  }
  for (let i = pwdChars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [pwdChars[i], pwdChars[j]] = [pwdChars[j], pwdChars[i]];
  }

  const gmail = generateGmailAliases(`${fn}${ln}${tagNum}`, 4);

  return {
    fullName: `${fn} ${ln}`,
    username,
    password: pwdChars.join(''),
    birthDate: `${day}-${month}-${year}`,
    city: cities[crypto.randomInt(0, cities.length)],
    bio: bios[crypto.randomInt(0, bios.length)],
    userAgent: uas[crypto.randomInt(0, uas.length)],
    gmailAliases: gmail.aliases,
  };
}
