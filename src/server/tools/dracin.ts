const KURYANA_BASE = 'https://kuryana.vercel.app';
const TVMAZE_BASE = 'https://api.tvmaze.com';
const HTTP_UA = 'Mozilla/5.0 (compatible; BAXDEV-Bot/1.0)';
const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_POSTER_BYTES = 6 * 1024 * 1024;
const MAX_USER_HISTORY = 150;

export interface DracinListItem {
  slug: string;
  title: string;
  year: number | null;
  released: string;
  rating: number | null;
  ranked: string | null;
  popularity: number | null;
  type: string;
  series: string | null;
  genres: string[];
  synopsis: string;
  posterUrl: string | null;
  mdlUrl: string | null;
  source: 'kuryana' | 'tvmaze';
}

export interface DracinDetail {
  slug: string;
  title: string;
  nativeTitle: string | null;
  alsoKnownAs: string[];
  country: string;
  type: string;
  episodes: string;
  duration: string;
  aired: string;
  airedOn: string;
  network: string;
  ratingText: string;
  ranked: string;
  popularity: string;
  contentRating: string;
  watchers: string;
  directors: string[];
  genres: string[];
  synopsis: string;
  posterUrl: string | null;
  sourceUrl: string | null;
  source: 'kuryana' | 'tvmaze';
  watchLinks: {
    iqiyi: string;
    wetv: string;
    youku: string;
    viki: string;
    youtubeTrailer: string;
  };
}

interface KuryanaSearchDrama {
  slug?: string;
  thumb?: string;
  title?: string;
  ranking?: string | number | null;
  type?: string;
  year?: number | null;
  series?: string | boolean | null;
  rating?: number | null;
}

interface KuryanaSeasonalItem {
  id?: number;
  cover?: string;
  title?: string;
  url?: string;
  category?: string;
  type?: string;
  released?: string;
  rating?: number | null;
  ranked?: number | string | null;
  popularity?: number | null;
  synopsis?: string;
  genres?: string[];
}

interface KuryanaDetailResponse {
  data?: {
    title?: string;
    rating?: number | string | null;
    poster?: string;
    synopsis?: string;
    link?: string;
    details?: {
      country?: string;
      type?: string;
      episodes?: string;
      aired?: string;
      aired_on?: string;
      original_network?: string;
      duration?: string;
      score?: string;
      ranked?: string;
      popularity?: string;
      content_rating?: string;
      watchers?: string;
    };
    others?: {
      native_title?: string[] | string;
      also_known_as?: string[] | string;
      director?: string[] | string;
      genres?: string[] | string;
    };
  };
}

interface TvMazeShow {
  id: number;
  url?: string;
  name?: string;
  type?: string;
  language?: string;
  genres?: string[];
  status?: string;
  runtime?: number | null;
  averageRuntime?: number | null;
  premiered?: string | null;
  ended?: string | null;
  rating?: { average?: number | null };
  network?: { name?: string; country?: { name?: string; code?: string } } | null;
  webChannel?: { name?: string; country?: { name?: string; code?: string } | null } | null;
  schedule?: { days?: string[] };
  image?: { medium?: string; original?: string } | null;
  summary?: string | null;
}

const seasonalCache = new Map<string, { expiresAt: number; items: DracinListItem[] }>();
const lastListByUser = new Map<string, DracinListItem[]>();

function cleanText(raw: string | null | undefined, maxLen = 0): string {
  const s = String(raw || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (maxLen > 0 && s.length > maxLen) {
    return `${s.slice(0, maxLen - 1).trimEnd()}…`;
  }
  return s;
}

function toStringArray(val: string[] | string | undefined | null): string[] {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((v) => cleanText(v)).filter(Boolean);
  return cleanText(val)
    .split(/,\s*/)
    .filter(Boolean);
}

function upgradeMdlPoster(url: string | null | undefined): string | null {
  const trimmed = String(url || '').trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;
  // Convert small _4s thumbnail to full _4c cover when from i.mydramalist.com
  if (/^https?:\/\/i\.mydramalist\.com\//i.test(trimmed)) {
    return trimmed.replace(/_4s(\.[a-z]+)(\?.*)?$/i, '_4c$1$2');
  }
  return trimmed;
}

function stripSlug(raw: string | undefined): string {
  return String(raw || '').trim().replace(/^\/+/, '').replace(/\/+$/, '');
}

function buildWatchLinks(title: string): DracinDetail['watchLinks'] {
  const cleanTitle = cleanText(title.replace(/\(\d{4}\)\s*$/, ''));
  const q = encodeURIComponent(cleanTitle);
  const qTrailer = encodeURIComponent(`${cleanTitle} chinese drama official trailer`);
  return {
    iqiyi: `https://www.iq.com/search?query=${q}`,
    wetv: `https://wetv.vip/id/search/${q}`,
    youku: `https://www.youku.tv/search/video?keyword=${q}`,
    viki: `https://www.viki.com/search?q=${q}`,
    youtubeTrailer: `https://www.youtube.com/results?search_query=${qTrailer}`,
  };
}

export function rememberDracinList(userId: string, items: DracinListItem[]): void {
  if (!userId || !items.length) return;
  if (lastListByUser.size >= MAX_USER_HISTORY) {
    const oldest = lastListByUser.keys().next().value;
    if (oldest) lastListByUser.delete(oldest);
  }
  lastListByUser.set(userId, items.slice(0, 20));
}

export function getLastDracinList(userId: string): DracinListItem[] {
  return lastListByUser.get(userId) || [];
}

async function fetchJson<T>(url: string, timeoutMs = 10_000): Promise<T> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': HTTP_UA, Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

function parseReleaseTime(raw: string): number {
  const ts = Date.parse(raw);
  return Number.isFinite(ts) ? ts : 0;
}

async function fetchSeasonalQuarter(year: number, quarter: number): Promise<DracinListItem[]> {
  const url = `${KURYANA_BASE}/seasonal/${year}/${quarter}`;
  const data = await fetchJson<KuryanaSeasonalItem[]>(url, 12_000);
  if (!Array.isArray(data)) return [];
  return data
    .filter((item) => /chinese drama/i.test(String(item.type || '')) && item.url && item.title)
    .map((item) => {
      const slug = stripSlug(item.url);
      const released = cleanText(item.released);
      const yearMatch = released.match(/\b(19|20)\d{2}\b/);
      return {
        slug,
        title: cleanText(item.title),
        year: yearMatch ? Number(yearMatch[0]) : year,
        released,
        rating: typeof item.rating === 'number' && Number.isFinite(item.rating) ? item.rating : null,
        ranked:
          item.ranked !== null && item.ranked !== undefined && String(item.ranked).trim() !== ''
            ? String(item.ranked).startsWith('#')
              ? String(item.ranked)
              : `#${item.ranked}`
            : null,
        popularity:
          typeof item.popularity === 'number' && Number.isFinite(item.popularity)
            ? item.popularity
            : null,
        type: cleanText(item.type) || 'Chinese Drama',
        series: null,
        genres: Array.isArray(item.genres) ? item.genres.map((g) => cleanText(g)).filter(Boolean) : [],
        synopsis: cleanText(item.synopsis, 240),
        posterUrl: upgradeMdlPoster(item.cover),
        mdlUrl: `https://mydramalist.com/${slug}`,
        source: 'kuryana' as const,
      };
    });
}

export async function fetchDracinSeasonal(
  mode: 'popular' | 'new' = 'popular',
  limit = 10,
): Promise<{ items: DracinListItem[]; seasonLabel: string }> {
  const now = new Date();
  const year = now.getFullYear();
  const quarter = Math.floor(now.getMonth() / 3) + 1;
  const cacheKey = `${mode}:${year}:Q${quarter}`;
  const cached = seasonalCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() && cached.items.length > 0) {
    return { items: cached.items.slice(0, limit), seasonLabel: `Q${quarter} ${year}` };
  }

  let items: DracinListItem[] = [];
  let usedLabel = `Q${quarter} ${year}`;
  const prevQuarter = quarter === 1 ? 4 : quarter - 1;
  const prevYear = quarter === 1 ? year - 1 : year;

  try {
    items = await fetchSeasonalQuarter(year, quarter);
    if (items.length < limit) {
      const prevItems = await fetchSeasonalQuarter(prevYear, prevQuarter).catch(() => []);
      const seen = new Set(items.map((x) => x.slug));
      for (const p of prevItems) {
        if (!seen.has(p.slug)) {
          seen.add(p.slug);
          items.push(p);
        }
      }
      if (prevItems.length > 0) usedLabel = `Q${prevQuarter}–Q${quarter} ${year}`;
    }
  } catch {
    items = await fetchSeasonalQuarter(prevYear, prevQuarter).catch(() => []);
    usedLabel = `Q${prevQuarter} ${prevYear}`;
  }

  if (items.length === 0) {
    // Final fallback to a reliable classic popular search on TVMaze
    const fallback = await searchDracinTvMaze('love', limit);
    return { items: fallback, seasonLabel: 'Pilihan Populer' };
  }

  if (mode === 'new') {
    const todayTs = Date.now() + 2 * 24 * 60 * 60 * 1000;
    items.sort((a, b) => {
      const ta = parseReleaseTime(a.released);
      const tb = parseReleaseTime(b.released);
      const aReleased = ta > 0 && ta <= todayTs ? 1 : 0;
      const bReleased = tb > 0 && tb <= todayTs ? 1 : 0;
      if (aReleased !== bReleased) return bReleased - aReleased;
      if (tb !== ta) return tb - ta;
      return (b.rating ?? 0) - (a.rating ?? 0);
    });
  } else {
    items.sort((a, b) => {
      const aPop = a.popularity && a.popularity > 0 ? a.popularity : 999999;
      const bPop = b.popularity && b.popularity > 0 ? b.popularity : 999999;
      if (aPop !== bPop) return aPop - bPop;
      return (b.rating ?? 0) - (a.rating ?? 0);
    });
  }

  seasonalCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, items });
  return { items: items.slice(0, limit), seasonLabel: usedLabel };
}

async function searchDracinTvMaze(query: string, limit = 8): Promise<DracinListItem[]> {
  const url = `${TVMAZE_BASE}/search/shows?q=${encodeURIComponent(query)}`;
  const raw = await fetchJson<Array<{ score?: number; show?: TvMazeShow }>>(url, 8_000);
  if (!Array.isArray(raw)) return [];
  const mapped = raw
    .map((entry) => entry.show)
    .filter((s): s is TvMazeShow => Boolean(s && s.id && s.name));
  const chineseOnly = mapped.filter(
    (s) =>
      /chinese|mandarin/i.test(String(s.language || '')) ||
      s.network?.country?.code === 'CN' ||
      s.webChannel?.country?.code === 'CN',
  );
  const picked = chineseOnly.length > 0 ? chineseOnly : mapped;
  return picked.slice(0, limit).map((show) => {
    const yearMatch = String(show.premiered || '').match(/\b(19|20)\d{2}\b/);
    return {
      slug: `tvmaze:${show.id}`,
      title: cleanText(show.name),
      year: yearMatch ? Number(yearMatch[0]) : null,
      released: cleanText(show.premiered),
      rating: typeof show.rating?.average === 'number' ? show.rating.average : null,
      ranked: null,
      popularity: null,
      type: chineseOnly.length > 0 ? 'Chinese Drama' : cleanText(show.type) || 'Drama',
      series: null,
      genres: Array.isArray(show.genres) ? show.genres.map((g) => cleanText(g)) : [],
      synopsis: cleanText(show.summary, 240),
      posterUrl: show.image?.original || show.image?.medium || null,
      mdlUrl: show.url || null,
      source: 'tvmaze' as const,
    };
  });
}

export async function searchDracin(query: string, limit = 8): Promise<DracinListItem[]> {
  const cleanQuery = query.trim();
  if (!cleanQuery) return [];

  try {
    const url = `${KURYANA_BASE}/search/q/${encodeURIComponent(cleanQuery)}`;
    const json = await fetchJson<{ results?: { dramas?: KuryanaSearchDrama[] } }>(url, 10_000);
    const dramas = Array.isArray(json?.results?.dramas) ? json.results.dramas : [];
    const mapped: DracinListItem[] = dramas
      .filter((d) => d.slug && d.title)
      .map((d) => ({
        slug: stripSlug(d.slug),
        title: cleanText(d.title),
        year: typeof d.year === 'number' ? d.year : null,
        released: d.year ? String(d.year) : '',
        rating: typeof d.rating === 'number' && Number.isFinite(d.rating) ? d.rating : null,
        ranked: d.ranking ? String(d.ranking) : null,
        popularity: null,
        type: cleanText(d.type) || 'Drama',
        series: typeof d.series === 'string' ? cleanText(d.series) : null,
        genres: [],
        synopsis: '',
        posterUrl: upgradeMdlPoster(d.thumb),
        mdlUrl: `https://mydramalist.com/${stripSlug(d.slug)}`,
        source: 'kuryana' as const,
      }));

    if (mapped.length > 0) {
      // Prioritize Chinese dramas & movies, keeping original relevance ordering within each tier
      const tiered = [
        ...mapped.filter((m) => /chinese drama/i.test(m.type)),
        ...mapped.filter((m) => /chinese/i.test(m.type) && !/chinese drama/i.test(m.type)),
        ...mapped.filter((m) => !/chinese/i.test(m.type)),
      ];
      return tiered.slice(0, limit);
    }
  } catch {
    // fallback to TVMaze below
  }

  return searchDracinTvMaze(cleanQuery, limit);
}

export async function fetchDracinDetail(slugOrId: string): Promise<DracinDetail> {
  const cleanSlug = stripSlug(slugOrId);
  if (!cleanSlug) throw new Error('Slug drama kosong.');

  if (cleanSlug.startsWith('tvmaze:')) {
    const id = cleanSlug.slice('tvmaze:'.length).trim();
    if (!/^\d+$/.test(id)) throw new Error('ID TVMaze tidak valid.');
    const show = await fetchJson<TvMazeShow>(`${TVMAZE_BASE}/shows/${id}`, 9_000);
    const title = cleanText(show.name || `Show ${id}`);
    return {
      slug: cleanSlug,
      title,
      nativeTitle: null,
      alsoKnownAs: [],
      country: show.network?.country?.name || show.webChannel?.country?.name || 'China',
      type: cleanText(show.type) || 'Drama',
      episodes: '-',
      duration: show.averageRuntime || show.runtime ? `${show.averageRuntime || show.runtime} menit` : '-',
      aired: [show.premiered, show.ended].filter(Boolean).join(' – ') || '-',
      airedOn: show.schedule?.days?.join(', ') || '-',
      network: show.network?.name || show.webChannel?.name || '-',
      ratingText: typeof show.rating?.average === 'number' ? `${show.rating.average}/10` : '-',
      ranked: '-',
      popularity: '-',
      contentRating: '-',
      watchers: '-',
      directors: [],
      genres: Array.isArray(show.genres) ? show.genres.map((g) => cleanText(g)) : [],
      synopsis: cleanText(show.summary, 950) || 'Belum ada sinopsis.',
      posterUrl: show.image?.original || show.image?.medium || null,
      sourceUrl: show.url || null,
      source: 'tvmaze',
      watchLinks: buildWatchLinks(title),
    };
  }

  const json = await fetchJson<KuryanaDetailResponse>(
    `${KURYANA_BASE}/id/${encodeURIComponent(cleanSlug)}`,
    11_000,
  );
  const d = json?.data;
  if (!d || !d.title) {
    throw new Error(`Detail drama "${cleanSlug}" tidak ditemukan.`);
  }
  const details = d.details || {};
  const others = d.others || {};
  const title = cleanText(d.title);
  const nativeList = toStringArray(others.native_title);
  const akaList = toStringArray(others.also_known_as).slice(0, 4);

  return {
    slug: cleanSlug,
    title,
    nativeTitle: nativeList[0] || null,
    alsoKnownAs: akaList,
    country: cleanText(details.country) || 'China',
    type: cleanText(details.type) || 'Drama',
    episodes: cleanText(details.episodes) || '-',
    duration: cleanText(details.duration) || '-',
    aired: cleanText(details.aired) || '-',
    airedOn: cleanText(details.aired_on) || '-',
    network: cleanText(details.original_network) || '-',
    ratingText: cleanText(details.score) || (d.rating ? `${d.rating}/10` : '-'),
    ranked: cleanText(details.ranked) || '-',
    popularity: cleanText(details.popularity) || '-',
    contentRating: cleanText(details.content_rating) || '-',
    watchers: cleanText(details.watchers) || '-',
    directors: toStringArray(others.director).slice(0, 3),
    genres: toStringArray(others.genres).slice(0, 8),
    synopsis: cleanText(d.synopsis, 950) || 'Belum ada sinopsis.',
    posterUrl: upgradeMdlPoster(d.poster),
    sourceUrl: d.link && /^https?:\/\//i.test(d.link) ? d.link : `https://mydramalist.com/${cleanSlug}`,
    source: 'kuryana',
    watchLinks: buildWatchLinks(title),
  };
}

export async function downloadDracinPoster(url: string | null | undefined): Promise<Buffer | null> {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(8_000),
      headers: {
        'User-Agent': HTTP_UA,
        Referer: url.includes('mydramalist.com') ? 'https://mydramalist.com/' : '',
      },
    });
    if (!res.ok) return null;
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_POSTER_BYTES) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct && !ct.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 512 || buf.length > MAX_POSTER_BYTES) return null;
    return buf;
  } catch {
    return null;
  }
}

export function formatDracinListCaption(
  heading: string,
  subtitle: string,
  items: DracinListItem[],
): string {
  const lines = [
    `┌─❖ *${heading}*`,
    `│ ${subtitle}`,
    '├─────────────────────',
  ];
  items.forEach((item, idx) => {
    const ratingStr = item.rating ? `⭐ ${item.rating}` : '⭐ -';
    const meta = [item.released || (item.year ? String(item.year) : ''), item.series || '', item.type !== 'Chinese Drama' ? item.type : '']
      .filter(Boolean)
      .join(' · ');
    const genreStr = item.genres.slice(0, 3).join(', ');
    lines.push(`│ *${idx + 1}. ${item.title}*`);
    lines.push(`│    ${ratingStr}${meta ? ` · ${meta}` : ''}`);
    if (genreStr) lines.push(`│    Genre: ${genreStr}`);
  });
  lines.push('├─────────────────────');
  lines.push('│ Buka detail: `.dracin <nomor>` (misal `.dracin 1`)');
  lines.push('│ Cari judul : `.dracin <judul>`');
  lines.push('│ Lainnya    : `.dracin baru` · `.dracin top`');
  lines.push('└─────────────────────');
  return lines.join('\n');
}

export function formatDracinDetailCaption(
  detail: DracinDetail,
  otherMatches: DracinListItem[] = [],
): string {
  const lines = [
    `┌─❖ *${detail.title}*`,
    ...(detail.nativeTitle ? [`│ ${detail.nativeTitle}`] : []),
    '├─────────────────────',
    `│ Negara   : ${detail.country} · ${detail.type}`,
    `│ Rating   : ${detail.ratingText}`,
    `│ Ranking  : ${detail.ranked} · Popularitas ${detail.popularity}`,
    `│ Episode  : ${detail.episodes} · Durasi ${detail.duration}`,
    `│ Tayang   : ${detail.aired}`,
    ...(detail.airedOn !== '-' ? [`│ Jadwal   : ${detail.airedOn}`] : []),
    `│ Network  : ${detail.network}`,
    ...(detail.genres.length > 0 ? [`│ Genre    : ${detail.genres.join(', ')}`] : []),
    ...(detail.contentRating !== '-' ? [`│ Usia     : ${detail.contentRating}`] : []),
    '├─────────────────────',
    '│ *Sinopsis:*',
    `│ ${detail.synopsis}`,
    '├─────────────────────',
    '│ *Cari Nonton Resmi & Trailer:*',
    `│ • iQIYI  : ${detail.watchLinks.iqiyi}`,
    `│ • WeTV   : ${detail.watchLinks.wetv}`,
    `│ • Youku  : ${detail.watchLinks.youku}`,
    `│ • Trailer: ${detail.watchLinks.youtubeTrailer}`,
    ...(detail.sourceUrl ? [`│ • Info   : ${detail.sourceUrl}`] : []),
  ];
  if (otherMatches.length > 0) {
    lines.push('├─────────────────────');
    lines.push('│ *Hasil Terkait Lainnya:*');
    otherMatches.slice(0, 4).forEach((m, i) => {
      const r = m.rating ? `⭐${m.rating}` : '';
      lines.push(`│ ${i + 2}. ${m.title}${m.year ? ` (${m.year})` : ''} ${r}`.trimEnd());
    });
    lines.push('│ Ketik `.dracin <nomor>` untuk melihat detailnya.');
  }
  lines.push('└─────────────────────');
  return lines.join('\n');
}
