import crypto from 'node:crypto';

const HTTP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export type NokosProvider = 'smss.net' | 'anonymsms';

export interface LiveNokosNumber {
  number: string; // digits only e.g. 13322015482
  displayNumber: string; // e.g. +13322015482
  country: string;
  countrySlug: string;
  provider: NokosProvider;
  inboxUrl: string;
  waCheckUrl: string;
}

export interface LiveSmsMessage {
  sender: string;
  text: string;
  time: string;
  otp: string | null;
}

export interface NokosGachaResult {
  picked: LiveNokosNumber;
  messages: LiveSmsMessage[];
  totalAvailable: number;
  countriesScanned: string[];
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
}

const userGachaState = new Map<string, UserGachaState>();

const SMSS_COUNTRIES: Array<{ slug: string; name: string; aliases: string[] }> = [
  { slug: 'united-states', name: 'United States', aliases: ['us', 'usa', 'amerika', 'united-states'] },
  { slug: 'united-kingdom', name: 'United Kingdom', aliases: ['uk', 'gb', 'inggris', 'united-kingdom'] },
  { slug: 'canada', name: 'Canada', aliases: ['ca', 'kanada', 'canada'] },
  { slug: 'germany', name: 'Germany', aliases: ['de', 'jerman', 'germany'] },
  { slug: 'denmark', name: 'Denmark', aliases: ['dk', 'denmark'] },
  { slug: 'spain', name: 'Spain', aliases: ['es', 'spanyol', 'spain'] },
  { slug: 'ukraine', name: 'Ukraine', aliases: ['ua', 'ukraina', 'ukraine'] },
  { slug: 'finland', name: 'Finland', aliases: ['fi', 'finlandia', 'finland'] },
  { slug: 'croatia', name: 'Croatia', aliases: ['hr', 'kroasia', 'croatia'] },
  { slug: 'india', name: 'India', aliases: ['in', 'india'] },
  { slug: 'italy', name: 'Italy', aliases: ['it', 'italia', 'italy'] },
  { slug: 'argentina', name: 'Argentina', aliases: ['ar', 'argentina'] },
];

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
  // Contextual OTP keyword + 4-8 digits
  const ctxMatch = clean.match(/(?:code|kode|otp|pin|verif\w*|passcode|token)\D{0,18}(\d{4,8})\b/i);
  if (ctxMatch) return ctxMatch[1];
  // Standalone 6-digit token
  const sixMatch = clean.match(/\b(\d{6})\b/);
  if (sixMatch) return sixMatch[1];
  const fourOrFive = clean.match(/\b(\d{4,5})\b/);
  return fourOrFive ? fourOrFive[1] : null;
}

async function fetchTextWithTimeout(url: string, init?: RequestInit, timeoutMs = 10_000): Promise<string> {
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

async function fetchSmssCountryNumbers(slug: string, countryName: string): Promise<LiveNokosNumber[]> {
  const html = await fetchTextWithTimeout(`https://smss.net/countries/${slug}`);
  const out: LiveNokosNumber[] = [];
  const seen = new Set<string>();
  const re = /href="\/number\/(\d{7,16})"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const digits = m[1];
    if (seen.has(digits)) continue;
    seen.add(digits);
    out.push({
      number: digits,
      displayNumber: `+${digits}`,
      country: countryName,
      countrySlug: slug,
      provider: 'smss.net',
      inboxUrl: `https://smss.net/number/${digits}`,
      waCheckUrl: `https://wa.me/${digits}`,
    });
  }
  return out;
}

async function fetchAnonymsmsNumbers(): Promise<LiveNokosNumber[]> {
  const html = await fetchTextWithTimeout('https://anonymsms.com/');
  const out: LiveNokosNumber[] = [];
  const seen = new Set<string>();
  const cardRe = /href="(?:https:\/\/anonymsms\.com)?\/number\/(\d{7,16})\/?"[^>]*>([\s\S]{0,700}?)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = cardRe.exec(html)) !== null) {
    const digits = m[1];
    if (seen.has(digits)) continue;
    seen.add(digits);
    const plain = stripTags(m[2]);
    let country = 'United Kingdom';
    let slug = 'united-kingdom';
    if (/netherlands/i.test(plain) || digits.startsWith('31')) {
      country = 'Netherlands';
      slug = 'netherlands';
    } else if (/united states|usa/i.test(plain) || digits.startsWith('1')) {
      country = 'United States';
      slug = 'united-states';
    }
    out.push({
      number: digits,
      displayNumber: `+${digits}`,
      country,
      countrySlug: slug,
      provider: 'anonymsms',
      inboxUrl: `https://anonymsms.com/number/${digits}/`,
      waCheckUrl: `https://wa.me/${digits}`,
    });
  }
  return out;
}

export async function fetchNokosInboxMessages(item: {
  number: string;
  provider?: NokosProvider;
}): Promise<LiveSmsMessage[]> {
  const digits = item.number.replace(/\D/g, '');
  if (!digits) throw new Error('Nomor virtual tidak valid.');

  const providersToTry: NokosProvider[] = item.provider
    ? [item.provider, item.provider === 'smss.net' ? 'anonymsms' : 'smss.net']
    : ['smss.net', 'anonymsms'];

  for (const prov of providersToTry) {
    try {
      if (prov === 'smss.net') {
        const html = await fetchTextWithTimeout(`https://smss.net/number/${digits}`);
        const messages: LiveSmsMessage[] = [];
        // Each message block inside <div class="divide-y divide-border"> has <div class="p-4 sm:p-5">
        const splitBlocks = html.split(/<div class="p-4 sm:p-5">/g).slice(1);
        for (const blk of splitBlocks) {
          const senderMatch = blk.match(/<span class="min-w-0 truncate font-semibold">([\s\S]*?)<\/span>/);
          const timeMatch = blk.match(/<span class="shrink-0 text-xs text-muted-2">([\s\S]*?)<\/span>/);
          const textMatch = blk.match(/<p class="mt-3[^"]*">([\s\S]*?)<\/p>/);
          if (!textMatch) continue;
          const sender = senderMatch ? stripTags(senderMatch[1]) : 'Unknown';
          const time = timeMatch ? stripTags(timeMatch[1]) : 'Baru saja';
          const text = stripTags(textMatch[1]);
          if (!text) continue;
          const codeMatch = blk.match(/<span class="rounded-lg bg-surface-2[^"]*">([^<]+)<\/span>/);
          const otp = (codeMatch ? stripTags(codeMatch[1]) : '') || extractOtpCode(text);
          messages.push({ sender: sender || 'SMS', text, time: time || '-', otp: otp || null });
          if (messages.length >= 12) break;
        }
        if (messages.length > 0) return messages;
      } else {
        const html = await fetchTextWithTimeout(`https://anonymsms.com/number/${digits}/`);
        const messages: LiveSmsMessage[] = [];
        const blocks = html.split(/<div class="ring-gradient rounded-2xl bg-white\/\[0\.03\] p-5">/g).slice(1);
        for (const blk of blocks) {
          const senderMatch = blk.match(/<a[^>]*>([\s\S]*?)<\/a>/);
          const timeMatch = blk.match(/<time[^>]*>([\s\S]*?)<\/time>/);
          const textMatch = blk.match(/<p class="mt-2[^"]*">([\s\S]*?)<\/p>/);
          if (!textMatch) continue;
          const sender = senderMatch ? stripTags(senderMatch[1]) : 'Unknown';
          const time = timeMatch ? stripTags(timeMatch[1]) : '-';
          const text = stripTags(textMatch[1]);
          if (!text) continue;
          const btnMatch = blk.match(/aria-label="Copy code"[^>]*>(\d{4,8})/);
          const otp = btnMatch?.[1] || extractOtpCode(text);
          messages.push({ sender: sender || 'SMS', text, time: time || '-', otp: otp || null });
          if (messages.length >= 12) break;
        }
        if (messages.length > 0) return messages;
      }
    } catch {
      // Try next provider
    }
  }
  return [];
}

export async function gachaLiveNokos(
  userId: string,
  countryQuery?: string,
): Promise<NokosGachaResult> {
  const q = (countryQuery || '').trim().toLowerCase();

  let targetCountries = SMSS_COUNTRIES;
  if (q && q !== 'random' && q !== 'all') {
    const filtered = SMSS_COUNTRIES.filter(
      (c) =>
        c.slug.includes(q) ||
        c.name.toLowerCase().includes(q) ||
        c.aliases.some((a) => a === q || a.includes(q)),
    );
    if (filtered.length > 0) {
      targetCountries = filtered;
    }
  }

  // Pick up to 3 candidate countries + anonymsms concurrently so gacha spins fast
  const shuffledCountries = [...targetCountries].sort(() => crypto.randomInt(-1, 2));
  const selectedCountries = shuffledCountries.slice(0, q ? targetCountries.length : 3);

  const tasks: Array<Promise<LiveNokosNumber[]>> = selectedCountries.map((c) =>
    fetchSmssCountryNumbers(c.slug, c.name).catch(() => []),
  );
  if (!q || q === 'uk' || q === 'gb' || q === 'inggris' || q === 'nl' || q === 'belanda' || q === 'random') {
    tasks.push(fetchAnonymsmsNumbers().catch(() => []));
  }

  const results = await Promise.all(tasks);
  let pool = results.flat();

  if (q && q !== 'random' && q !== 'all' && pool.length === 0) {
    // Broad fallback across top pools
    const fallback = await Promise.all([
      fetchSmssCountryNumbers('united-states', 'United States').catch(() => []),
      fetchSmssCountryNumbers('united-kingdom', 'United Kingdom').catch(() => []),
      fetchAnonymsmsNumbers().catch(() => []),
    ]);
    pool = fallback.flat();
  }

  if (pool.length === 0) {
    throw new Error('Server nokos publik sedang sibuk atau tidak merespons. Coba putar gacha lagi sebentar.');
  }

  const picked = pool[crypto.randomInt(0, pool.length)];
  const messages = await fetchNokosInboxMessages(picked).catch(() => []);

  const prev = userGachaState.get(userId) || {};
  userGachaState.set(userId, { ...prev, nokos: picked });

  return {
    picked,
    messages,
    totalAvailable: pool.length,
    countriesScanned: Array.from(new Set(pool.map((p) => p.country))),
  };
}

export function getLastNokosForUser(userId: string): LiveNokosNumber | null {
  return userGachaState.get(userId)?.nokos || null;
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
