import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { promisify } from 'node:util';
import jsQR from 'jsqr';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { resolveFfmpegPath, resolveFfprobePath } from '../audio/ffmpeg.js';
import { validateExternalDownloadUrl } from '../security/authMiddleware.js';

const execFileAsync = promisify(execFile);
const TOOLS_TMP_DIR = '/tmp/baxdev-tools';

function ensureToolsTmpDir(): void {
  if (!fs.existsSync(TOOLS_TMP_DIR)) {
    fs.mkdirSync(TOOLS_TMP_DIR, { recursive: true });
  }
}

function safeTmpFile(prefix: string, ext: string): string {
  ensureToolsTmpDir();
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  return path.join(TOOLS_TMP_DIR, `${prefix}_${id}.${ext}`);
}

function safeUnlink(filePath: string): void {
  try {
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore cleanup error
  }
}

export async function generateQrPngBuffer(content: string): Promise<Buffer> {
  const clean = content.trim();
  if (!clean) {
    throw new Error('Teks atau URL untuk QR Code tidak boleh kosong.');
  }
  if (clean.length > 2000) {
    throw new Error('Panjang teks QR Code maksimal 2000 karakter.');
  }
  return QRCode.toBuffer(clean, {
    type: 'png',
    width: 640,
    margin: 3,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#111111',
      light: '#FFFFFF',
    },
  });
}

function wmoWeatherLabel(code: number): string {
  const map: Record<number, string> = {
    0: '☀️ Cerah',
    1: '🌤️ Cerah Berawan',
    2: '⛅ Berawan Sebagian',
    3: '☁️ Mendung',
    45: '🌫️ Berkabut',
    48: '🌫️ Kabut Tebal',
    51: '🌦️ Gerimis Ringan',
    53: '🌦️ Gerimis Sedang',
    55: '🌧️ Gerimis Lebat',
    61: '🌧️ Hujan Ringan',
    63: '🌧️ Hujan Sedang',
    65: '⛈️ Hujan Lebat',
    71: '🌨️ Salju Ringan',
    73: '🌨️ Salju Sedang',
    75: '❄️ Salju Lebat',
    80: '🌦️ Hujan Lokal Ringan',
    81: '🌧️ Hujan Lokal Sedang',
    82: '⛈️ Hujan Lokal Deras',
    95: '⛈️ Badai Petir',
    96: '⛈️ Badai Petir + Es',
    99: '⛈️ Badai Petir Kuat',
  };
  return map[code] || `🌤️ Cuaca (Kode ${code})`;
}

export interface WeatherForecastResult {
  locationName: string;
  country: string;
  timezone: string;
  temperatureC: number;
  feelsLikeC: number;
  humidityPct: number;
  windKmh: number;
  precipitationMm: number;
  conditionLabel: string;
  daily: Array<{
    date: string;
    minC: number;
    maxC: number;
    rainProbPct: number;
    conditionLabel: string;
  }>;
}

export async function fetchWeatherForecast(cityQuery: string): Promise<WeatherForecastResult> {
  const clean = cityQuery.trim();
  if (!clean) throw new Error('Nama kota tidak boleh kosong.');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(clean)}&count=1&language=id&format=json`;
    const geoResp = await fetch(geoUrl, { signal: controller.signal });
    if (!geoResp.ok) throw new Error(`Geocoding HTTP ${geoResp.status}`);
    const geoData = (await geoResp.json()) as {
      results?: Array<{
        name: string;
        admin1?: string;
        country?: string;
        latitude: number;
        longitude: number;
        timezone?: string;
      }>;
    };
    const loc = geoData.results?.[0];
    if (!loc) {
      throw new Error(`Lokasi "${clean}" tidak ditemukan.`);
    }

    const wxUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}` +
      `&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
      `&timezone=auto&forecast_days=4`;
    const wxResp = await fetch(wxUrl, { signal: controller.signal });
    if (!wxResp.ok) throw new Error(`Weather API HTTP ${wxResp.status}`);
    const wxData = (await wxResp.json()) as {
      timezone?: string;
      current?: {
        temperature_2m?: number;
        relative_humidity_2m?: number;
        apparent_temperature?: number;
        precipitation?: number;
        weather_code?: number;
        wind_speed_10m?: number;
      };
      daily?: {
        time?: string[];
        weather_code?: number[];
        temperature_2m_max?: number[];
        temperature_2m_min?: number[];
        precipitation_probability_max?: number[];
      };
    };

    const cur = wxData.current || {};
    const daily = wxData.daily || {};
    const days = (daily.time || []).slice(0, 3).map((date, i) => ({
      date,
      minC: Number(daily.temperature_2m_min?.[i] ?? 0),
      maxC: Number(daily.temperature_2m_max?.[i] ?? 0),
      rainProbPct: Number(daily.precipitation_probability_max?.[i] ?? 0),
      conditionLabel: wmoWeatherLabel(Number(daily.weather_code?.[i] ?? 0)),
    }));

    return {
      locationName: [loc.name, loc.admin1].filter(Boolean).join(', '),
      country: loc.country || '-',
      timezone: wxData.timezone || loc.timezone || 'UTC',
      temperatureC: Number(cur.temperature_2m ?? 0),
      feelsLikeC: Number(cur.apparent_temperature ?? cur.temperature_2m ?? 0),
      humidityPct: Number(cur.relative_humidity_2m ?? 0),
      windKmh: Number(cur.wind_speed_10m ?? 0),
      precipitationMm: Number(cur.precipitation ?? 0),
      conditionLabel: wmoWeatherLabel(Number(cur.weather_code ?? 0)),
      daily: days,
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface BmkgEarthquakeInfo {
  tanggal: string;
  jam: string;
  magnitude: string;
  kedalaman: string;
  coordinates: string;
  lintang: string;
  bujur: string;
  wilayah: string;
  potensi: string;
  dirasakan: string;
  shakemapBuffer?: Buffer;
}

export async function fetchBmkgEarthquake(): Promise<BmkgEarthquakeInfo> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const resp = await fetch('https://data.bmkg.go.id/DataMKG/TEWS/autogempa.json', {
      headers: { 'user-agent': 'BAXDEV-Bot/1.0', accept: 'application/json' },
      signal: controller.signal,
    });
    if (!resp.ok) throw new Error(`BMKG HTTP ${resp.status}`);
    const payload = (await resp.json()) as {
      Infogempa?: {
        gempa?: {
          Tanggal?: string;
          Jam?: string;
          Magnitude?: string;
          Kedalaman?: string;
          Coordinates?: string;
          Lintang?: string;
          Bujur?: string;
          Wilayah?: string;
          Potensi?: string;
          Dirasakan?: string;
          Shakemap?: string;
        };
      };
    };
    const g = payload?.Infogempa?.gempa;
    if (!g) throw new Error('Data gempa BMKG tidak tersedia.');

    let shakemapBuffer: Buffer | undefined;
    if (g.Shakemap && /^[a-zA-Z0-9._-]+$/.test(g.Shakemap)) {
      try {
        const imgUrl = `https://data.bmkg.go.id/DataMKG/TEWS/${g.Shakemap}`;
        const imgResp = await fetch(imgUrl, { signal: controller.signal });
        if (imgResp.ok) {
          const buf = Buffer.from(await imgResp.arrayBuffer());
          if (buf.length > 512 && buf.length < 5 * 1024 * 1024) {
            shakemapBuffer = buf;
          }
        }
      } catch {
        // optional shakemap
      }
    }

    return {
      tanggal: g.Tanggal || '-',
      jam: g.Jam || '-',
      magnitude: g.Magnitude || '-',
      kedalaman: g.Kedalaman || '-',
      coordinates: g.Coordinates || '-',
      lintang: g.Lintang || '-',
      bujur: g.Bujur || '-',
      wilayah: g.Wilayah || '-',
      potensi: g.Potensi || '-',
      dirasakan: g.Dirasakan || '-',
      shakemapBuffer,
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface CurrencyConvertResult {
  amount: number;
  from: string;
  to: string;
  converted: number;
  rate: number;
  updatedAt: string;
}

export async function convertCurrency(
  amount: number,
  fromCode: string,
  toCode: string,
): Promise<CurrencyConvertResult> {
  const from = fromCode.trim().toUpperCase();
  const to = toCode.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) {
    throw new Error('Kode mata uang harus 3 huruf (contoh: USD, IDR, JPY, EUR, SGD, MYR).');
  }
  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error('Jumlah uang tidak valid.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const resp = await fetch(`https://open.er-api.com/v6/latest/${encodeURIComponent(from)}`, {
      signal: controller.signal,
    });
    if (!resp.ok) throw new Error(`ExchangeRate HTTP ${resp.status}`);
    const data = (await resp.json()) as {
      result?: string;
      time_last_update_utc?: string;
      rates?: Record<string, number>;
    };
    const rate = data?.rates?.[to];
    if (typeof rate !== 'number' || !Number.isFinite(rate)) {
      throw new Error(`Kurs ${from} → ${to} tidak ditemukan.`);
    }
    return {
      amount,
      from,
      to,
      rate,
      converted: amount * rate,
      updatedAt: data.time_last_update_utc || new Date().toUTCString(),
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface CryptoPriceResult {
  name: string;
  symbol: string;
  coinId: string;
  priceUsd: number;
  priceIdr: number;
  change24hPct: number | null;
  marketCapUsd: number | null;
}

const COMMON_CRYPTO_ALIAS: Record<string, string> = {
  btc: 'bitcoin',
  bitcoin: 'bitcoin',
  eth: 'ethereum',
  ethereum: 'ethereum',
  sol: 'solana',
  solana: 'solana',
  bnb: 'binancecoin',
  ton: 'the-open-network',
  xrp: 'ripple',
  doge: 'dogecoin',
  ada: 'cardano',
  avax: 'avalanche-2',
  trx: 'tron',
  usdt: 'tether',
  usdc: 'usd-coin',
  pepe: 'pepe',
  sui: 'sui',
  link: 'chainlink',
  matic: 'matic-network',
  pol: 'polygon-ecosystem-token',
};

export async function fetchCryptoPrice(query: string): Promise<CryptoPriceResult> {
  const clean = query.trim().toLowerCase();
  if (!clean) throw new Error('Nama atau simbol kripto tidak boleh kosong.');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    let coinId = COMMON_CRYPTO_ALIAS[clean] || '';
    let coinName = '';
    let coinSymbol = '';

    if (!coinId) {
      const searchResp = await fetch(
        `https://api.coingecko.com/api/v3/search?query=${encodeURIComponent(clean)}`,
        { signal: controller.signal },
      );
      if (!searchResp.ok) throw new Error(`CoinGecko Search HTTP ${searchResp.status}`);
      const searchData = (await searchResp.json()) as {
        coins?: Array<{ id: string; name: string; symbol: string }>;
      };
      const pick = searchData.coins?.[0];
      if (!pick) throw new Error(`Koin/token "${query}" tidak ditemukan.`);
      coinId = pick.id;
      coinName = pick.name;
      coinSymbol = pick.symbol;
    }

    const priceResp = await fetch(
      `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(coinId)}&vs_currencies=usd,idr&include_24hr_change=true&include_market_cap=true`,
      { signal: controller.signal },
    );
    if (!priceResp.ok) throw new Error(`CoinGecko Price HTTP ${priceResp.status}`);
    const priceData = (await priceResp.json()) as Record<
      string,
      {
        usd?: number;
        idr?: number;
        usd_24h_change?: number;
        usd_market_cap?: number;
      }
    >;
    const entry = priceData[coinId];
    if (!entry || typeof entry.usd !== 'number') {
      throw new Error(`Harga untuk "${query}" tidak tersedia saat ini.`);
    }

    return {
      name: coinName || coinId.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
      symbol: (coinSymbol || clean).toUpperCase(),
      coinId,
      priceUsd: entry.usd,
      priceIdr: entry.idr ?? 0,
      change24hPct: typeof entry.usd_24h_change === 'number' ? entry.usd_24h_change : null,
      marketCapUsd: typeof entry.usd_market_cap === 'number' ? entry.usd_market_cap : null,
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface UnitConversionResult {
  value: number;
  from: string;
  to: string;
  result: number;
  category: string;
}

const LINEAR_UNITS: Record<string, { cat: string; factor: number; label: string }> = {
  // Length (base: meter)
  mm: { cat: 'Panjang', factor: 0.001, label: 'mm' },
  cm: { cat: 'Panjang', factor: 0.01, label: 'cm' },
  m: { cat: 'Panjang', factor: 1, label: 'm' },
  km: { cat: 'Panjang', factor: 1000, label: 'km' },
  in: { cat: 'Panjang', factor: 0.0254, label: 'inch' },
  inch: { cat: 'Panjang', factor: 0.0254, label: 'inch' },
  ft: { cat: 'Panjang', factor: 0.3048, label: 'ft' },
  yd: { cat: 'Panjang', factor: 0.9144, label: 'yd' },
  mi: { cat: 'Panjang', factor: 1609.344, label: 'mile' },
  mile: { cat: 'Panjang', factor: 1609.344, label: 'mile' },
  // Weight (base: gram)
  mg: { cat: 'Berat', factor: 0.001, label: 'mg' },
  g: { cat: 'Berat', factor: 1, label: 'g' },
  gram: { cat: 'Berat', factor: 1, label: 'g' },
  kg: { cat: 'Berat', factor: 1000, label: 'kg' },
  ons: { cat: 'Berat', factor: 100, label: 'ons' },
  ton: { cat: 'Berat', factor: 1_000_000, label: 'ton' },
  oz: { cat: 'Berat', factor: 28.349523125, label: 'oz' },
  lb: { cat: 'Berat', factor: 453.59237, label: 'lb' },
  lbs: { cat: 'Berat', factor: 453.59237, label: 'lb' },
  // Data (decimal base: byte)
  b: { cat: 'Data', factor: 1, label: 'B' },
  byte: { cat: 'Data', factor: 1, label: 'B' },
  kb: { cat: 'Data', factor: 1024, label: 'KB' },
  mb: { cat: 'Data', factor: 1024 ** 2, label: 'MB' },
  gb: { cat: 'Data', factor: 1024 ** 3, label: 'GB' },
  tb: { cat: 'Data', factor: 1024 ** 4, label: 'TB' },
  // Speed (base: m/s)
  ms: { cat: 'Kecepatan', factor: 1, label: 'm/s' },
  kmh: { cat: 'Kecepatan', factor: 1 / 3.6, label: 'km/j' },
  kpj: { cat: 'Kecepatan', factor: 1 / 3.6, label: 'km/j' },
  mph: { cat: 'Kecepatan', factor: 0.44704, label: 'mph' },
  knot: { cat: 'Kecepatan', factor: 0.514444, label: 'knot' },
  // Time (base: second)
  s: { cat: 'Waktu', factor: 1, label: 'detik' },
  detik: { cat: 'Waktu', factor: 1, label: 'detik' },
  min: { cat: 'Waktu', factor: 60, label: 'menit' },
  menit: { cat: 'Waktu', factor: 60, label: 'menit' },
  h: { cat: 'Waktu', factor: 3600, label: 'jam' },
  jam: { cat: 'Waktu', factor: 3600, label: 'jam' },
  d: { cat: 'Waktu', factor: 86400, label: 'hari' },
  hari: { cat: 'Waktu', factor: 86400, label: 'hari' },
  // Volume (base: ml)
  ml: { cat: 'Volume', factor: 1, label: 'mL' },
  l: { cat: 'Volume', factor: 1000, label: 'L' },
  liter: { cat: 'Volume', factor: 1000, label: 'L' },
  gal: { cat: 'Volume', factor: 3785.411784, label: 'galon US' },
};

const TEMP_ALIASES: Record<string, 'C' | 'F' | 'K'> = {
  c: 'C',
  celcius: 'C',
  celsius: 'C',
  f: 'F',
  fahrenheit: 'F',
  k: 'K',
  kelvin: 'K',
};

export function convertUnit(value: number, fromRaw: string, toRaw: string): UnitConversionResult {
  if (!Number.isFinite(value)) throw new Error('Angka tidak valid.');
  const fromKey = fromRaw.trim().toLowerCase();
  const toKey = toRaw.trim().toLowerCase();

  const tempFrom = TEMP_ALIASES[fromKey];
  const tempTo = TEMP_ALIASES[toKey];
  if (tempFrom && tempTo) {
    let celsius = value;
    if (tempFrom === 'F') celsius = ((value - 32) * 5) / 9;
    else if (tempFrom === 'K') celsius = value - 273.15;

    let out = celsius;
    if (tempTo === 'F') out = (celsius * 9) / 5 + 32;
    else if (tempTo === 'K') out = celsius + 273.15;

    return {
      value,
      from: `°${tempFrom}`,
      to: `°${tempTo}`,
      result: out,
      category: 'Suhu',
    };
  }

  const uFrom = LINEAR_UNITS[fromKey];
  const uTo = LINEAR_UNITS[toKey];
  if (!uFrom || !uTo) {
    throw new Error(`Satuan "${fromRaw}" atau "${toRaw}" tidak dikenali.`);
  }
  if (uFrom.cat !== uTo.cat) {
    throw new Error(`Tidak dapat mengonversi ${uFrom.cat} (${uFrom.label}) ke ${uTo.cat} (${uTo.label}).`);
  }
  return {
    value,
    from: uFrom.label,
    to: uTo.label,
    result: (value * uFrom.factor) / uTo.factor,
    category: uFrom.cat,
  };
}

export interface WikiSummaryResult {
  title: string;
  description: string;
  extract: string;
  url: string;
  lang: 'id' | 'en';
}

export async function fetchWikipediaSummary(query: string): Promise<WikiSummaryResult> {
  const clean = query.trim();
  if (!clean) throw new Error('Kata kunci Wikipedia tidak boleh kosong.');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    for (const lang of ['id', 'en'] as const) {
      const searchUrl = `https://${lang}.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(clean)}&limit=1&namespace=0&format=json`;
      const sResp = await fetch(searchUrl, {
        headers: { 'user-agent': 'BAXDEV-Bot/1.0' },
        signal: controller.signal,
      });
      if (!sResp.ok) continue;
      const sJson = (await sResp.json()) as [string, string[]];
      const bestTitle = sJson?.[1]?.[0];
      if (!bestTitle) continue;

      const sumUrl = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(bestTitle)}`;
      const sumResp = await fetch(sumUrl, {
        headers: { 'user-agent': 'BAXDEV-Bot/1.0', accept: 'application/json' },
        signal: controller.signal,
      });
      if (!sumResp.ok) continue;
      const data = (await sumResp.json()) as {
        title?: string;
        description?: string;
        extract?: string;
        content_urls?: { desktop?: { page?: string } };
      };
      if (data.extract && data.extract.trim()) {
        return {
          title: data.title || bestTitle,
          description: data.description || '',
          extract: data.extract.trim(),
          url: data.content_urls?.desktop?.page || `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(bestTitle)}`,
          lang,
        };
      }
    }
    throw new Error(`Artikel Wikipedia untuk "${clean}" tidak ditemukan.`);
  } finally {
    clearTimeout(timer);
  }
}

export interface RedirectTraceResult {
  initialUrl: string;
  finalUrl: string;
  hops: Array<{ url: string; status: number }>;
  finalStatus: number;
  title: string;
}

export async function traceShortLink(rawUrl: string): Promise<RedirectTraceResult> {
  let currentUrl = validateExternalDownloadUrl(rawUrl);
  const hops: Array<{ url: string; status: number }> = [];
  let finalStatus = 0;
  let title = '';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    for (let i = 0; i < 6; i += 1) {
      const resp = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': 'BAXDEV-LinkInspector/1.0' },
        signal: controller.signal,
      });
      finalStatus = resp.status;
      hops.push({ url: currentUrl, status: resp.status });

      const loc = resp.headers.get('location');
      if (resp.status >= 300 && resp.status < 400 && loc) {
        const nextUrl = new URL(loc, currentUrl).toString();
        currentUrl = validateExternalDownloadUrl(nextUrl);
        continue;
      }

      const ctype = (resp.headers.get('content-type') || '').toLowerCase();
      if (ctype.includes('text/html')) {
        const html = (await resp.text()).slice(0, 32_768);
        const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        if (match?.[1]) {
          title = match[1].replace(/\s+/g, ' ').trim().slice(0, 140);
        }
      }
      break;
    }

    return {
      initialUrl: hops[0]?.url || rawUrl,
      finalUrl: currentUrl,
      hops,
      finalStatus,
      title,
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface DomainCheckResult {
  domain: string;
  ipv4: string[];
  ipv6: string[];
  mx: string[];
  ns: string[];
  txtCount: number;
  httpStatus: number | null;
  latencyMs: number | null;
}

export async function checkDomainDnsAndHttp(rawDomain: string): Promise<DomainCheckResult> {
  let host = rawDomain.trim();
  if (/^https?:\/\//i.test(host)) {
    host = new URL(host).hostname;
  } else {
    host = host.split('/')[0].split(':')[0];
  }
  host = host.toLowerCase();
  if (!host || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) || net.isIP(host)) {
    throw new Error('Masukkan nama domain yang valid (contoh: google.com atau roblox.com).');
  }

  validateExternalDownloadUrl(`https://${host}`);

  const [ipv4, ipv6, mx, ns, txt] = await Promise.all([
    dns.resolve4(host).catch(() => []),
    dns.resolve6(host).catch(() => []),
    dns.resolveMx(host).catch(() => []),
    dns.resolveNs(host).catch(() => []),
    dns.resolveTxt(host).catch(() => []),
  ]);

  let httpStatus: number | null = null;
  let latencyMs: number | null = null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const start = Date.now();
    const resp = await fetch(`https://${host}`, {
      method: 'HEAD',
      redirect: 'manual',
      signal: controller.signal,
    });
    latencyMs = Date.now() - start;
    httpStatus = resp.status;
  } catch {
    httpStatus = null;
    latencyMs = null;
  } finally {
    clearTimeout(timer);
  }

  return {
    domain: host,
    ipv4: ipv4.slice(0, 5),
    ipv6: ipv6.slice(0, 3),
    mx: mx
      .sort((a, b) => a.priority - b.priority)
      .slice(0, 4)
      .map((m) => `${m.exchange} (${m.priority})`),
    ns: ns.slice(0, 4),
    txtCount: txt.length,
    httpStatus,
    latencyMs,
  };
}

export async function compressImageBuffer(
  inputBuf: Buffer,
  qualityOrKb?: string,
): Promise<{ buffer: Buffer; beforeBytes: number; afterBytes: number; qualityUsed: number; format: 'jpeg' }> {
  const beforeBytes = inputBuf.length;
  let quality = 55;
  let targetKb = 0;
  if (qualityOrKb) {
    const clean = qualityOrKb.trim().toLowerCase();
    if (clean.endsWith('kb')) {
      const n = Number.parseInt(clean.replace(/kb$/, ''), 10);
      if (Number.isFinite(n) && n >= 15 && n <= 10_000) targetKb = n;
    } else {
      const q = Number.parseInt(clean.replace(/%$/, ''), 10);
      if (Number.isFinite(q) && q >= 10 && q <= 95) quality = q;
    }
  }

  const renderAtQuality = async (q: number, maxWidth = 1920): Promise<Buffer> => {
    return sharp(inputBuf)
      .rotate()
      .resize({ width: maxWidth, height: maxWidth, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: q, mozjpeg: true })
      .toBuffer();
  };

  let outBuf = await renderAtQuality(quality);
  let usedQuality = quality;
  if (targetKb > 0) {
    const targetBytes = targetKb * 1024;
    for (const q of [75, 55, 40, 28, 18, 12]) {
      usedQuality = q;
      outBuf = await renderAtQuality(q, q <= 28 ? 1280 : 1920);
      if (outBuf.length <= targetBytes) break;
    }
  }

  return {
    buffer: outBuf,
    beforeBytes,
    afterBytes: outBuf.length,
    qualityUsed: usedQuality,
    format: 'jpeg',
  };
}

export async function editImageBuffer(
  inputBuf: Buffer,
  operation: 'blur' | 'bw' | 'rotate' | 'flip',
  arg?: string,
): Promise<Buffer> {
  let pipeline = sharp(inputBuf).rotate();
  if (operation === 'blur') {
    const sigma = Math.min(40, Math.max(2, Number.parseFloat(arg || '10') || 10));
    pipeline = pipeline.blur(sigma);
  } else if (operation === 'bw') {
    pipeline = pipeline.grayscale();
  } else if (operation === 'rotate') {
    const degRaw = Number.parseInt(arg || '90', 10);
    const deg = [90, 180, 270, -90].includes(degRaw) ? degRaw : 90;
    pipeline = sharp(inputBuf).rotate(deg);
  } else if (operation === 'flip') {
    const isVertical = /^(v|vertikal|vertical|atas|bawah)$/i.test((arg || '').trim());
    pipeline = isVertical ? pipeline.flip() : pipeline.flop();
  }
  return pipeline.png().toBuffer();
}

export async function inspectMediaBuffer(
  inputBuf: Buffer,
  kind: 'image' | 'video' | 'audio' | 'sticker' | 'document',
): Promise<string[]> {
  const sizeKb = (inputBuf.length / 1024).toFixed(1);
  const sizeMb = (inputBuf.length / (1024 * 1024)).toFixed(2);
  const lines = [`│ Ukuran : ${sizeKb} KB (${sizeMb} MB)`];

  if (kind === 'image' || kind === 'sticker') {
    try {
      const meta = await sharp(inputBuf).metadata();
      lines.push(
        `│ Format : ${(meta.format || kind).toUpperCase()}`,
        `│ Dimensi: ${meta.width || '?'} x ${meta.height || '?'} px`,
        `│ Channel: ${meta.channels || '?'} · Alpha: ${meta.hasAlpha ? 'Ya' : 'Tidak'}`,
      );
      if (meta.pages && meta.pages > 1) {
        lines.push(`│ Frame  : ${meta.pages} frame (Animasi)`);
      }
      return lines;
    } catch {
      // fall through to ffprobe
    }
  }

  const tmpPath = safeTmpFile('probe', 'bin');
  try {
    fs.writeFileSync(tmpPath, inputBuf);
    const { stdout } = await execFileAsync(
      resolveFfprobePath(),
      ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', tmpPath],
      { timeout: 15_000 },
    );
    const data = JSON.parse(stdout) as {
      format?: { format_name?: string; duration?: string; bit_rate?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        sample_rate?: string;
        channels?: number;
        r_frame_rate?: string;
      }>;
    };
    const fmt = data.format || {};
    if (fmt.format_name) lines.push(`│ Format : ${fmt.format_name.toUpperCase()}`);
    if (fmt.duration) lines.push(`│ Durasi : ${Number(fmt.duration).toFixed(2)} detik`);
    if (fmt.bit_rate) lines.push(`│ Bitrate: ${Math.round(Number(fmt.bit_rate) / 1000)} kbps`);
    for (const s of data.streams || []) {
      if (s.codec_type === 'video') {
        lines.push(
          `│ Video  : ${(s.codec_name || '?').toUpperCase()} · ${s.width || '?'}x${s.height || '?'} (${s.r_frame_rate || '-'} fps)`,
        );
      } else if (s.codec_type === 'audio') {
        lines.push(
          `│ Audio  : ${(s.codec_name || '?').toUpperCase()} · ${s.sample_rate || '?'} Hz · ${s.channels || '?'} ch`,
        );
      }
    }
    return lines;
  } finally {
    safeUnlink(tmpPath);
  }
}

export async function compressVideoBuffer(
  inputBuf: Buffer,
  crfLevel = 30,
): Promise<{ buffer: Buffer; beforeBytes: number; afterBytes: number }> {
  if (inputBuf.length > 60 * 1024 * 1024) {
    throw new Error('Ukuran video maksimal untuk kompresi adalah 60 MB.');
  }
  const inPath = safeTmpFile('vid_in', 'mp4');
  const outPath = safeTmpFile('vid_out', 'mp4');
  try {
    fs.writeFileSync(inPath, inputBuf);
    const crf = Math.min(36, Math.max(22, crfLevel));
    await execFileAsync(
      resolveFfmpegPath(),
      [
        '-y',
        '-i',
        inPath,
        '-vf',
        "scale='min(720,iw)':-2",
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        String(crf),
        '-c:a',
        'aac',
        '-b:a',
        '96k',
        '-movflags',
        '+faststart',
        outPath,
      ],
      { timeout: 120_000 },
    );
    const outBuf = fs.readFileSync(outPath);
    return {
      buffer: outBuf,
      beforeBytes: inputBuf.length,
      afterBytes: outBuf.length,
    };
  } finally {
    safeUnlink(inPath);
    safeUnlink(outPath);
  }
}

export async function muteVideoBuffer(inputBuf: Buffer): Promise<Buffer> {
  if (inputBuf.length > 60 * 1024 * 1024) {
    throw new Error('Ukuran video maksimal adalah 60 MB.');
  }
  const inPath = safeTmpFile('mute_in', 'mp4');
  const outPath = safeTmpFile('mute_out', 'mp4');
  try {
    fs.writeFileSync(inPath, inputBuf);
    await execFileAsync(
      resolveFfmpegPath(),
      ['-y', '-i', inPath, '-c:v', 'copy', '-an', '-movflags', '+faststart', outPath],
      { timeout: 60_000 },
    );
    return fs.readFileSync(outPath);
  } finally {
    safeUnlink(inPath);
    safeUnlink(outPath);
  }
}

export function generateSecurePassword(length = 16): string {
  const len = Math.min(64, Math.max(8, length));
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  const symbols = '!@#$%^&*-_+=';
  const all = lower + upper + digits + symbols;
  const chars = [
    lower[crypto.randomInt(lower.length)],
    upper[crypto.randomInt(upper.length)],
    digits[crypto.randomInt(digits.length)],
    symbols[crypto.randomInt(symbols.length)],
  ];
  while (chars.length < len) {
    chars.push(all[crypto.randomInt(all.length)]);
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function hashText(alg: 'md5' | 'sha1' | 'sha256' | 'sha512', text: string): string {
  return crypto.createHash(alg).update(text, 'utf8').digest('hex');
}

export function parseDurationMs(expr: string): number | null {
  const clean = expr.trim().toLowerCase();
  if (!clean) return null;
  const regex = /(\d+)\s*(d|hari|h|jam|j|m|menit|min|s|detik|sec)/g;
  let totalMs = 0;
  let matched = false;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(clean)) !== null) {
    matched = true;
    const val = Number.parseInt(match[1], 10);
    const unit = match[2];
    if (unit === 'd' || unit === 'hari') totalMs += val * 86_400_000;
    else if (unit === 'h' || unit === 'jam' || unit === 'j') totalMs += val * 3_600_000;
    else if (unit === 'm' || unit === 'menit' || unit === 'min') totalMs += val * 60_000;
    else totalMs += val * 1000;
  }
  if (!matched && /^\d+$/.test(clean)) {
    totalMs = Number.parseInt(clean, 10) * 60_000;
    matched = true;
  }
  if (!matched || totalMs < 5_000 || totalMs > 24 * 3_600_000) {
    return null;
  }
  return totalMs;
}

export async function decodeQrFromImageBuffer(inputBuf: Buffer): Promise<string> {
  if (!inputBuf || inputBuf.length === 0) {
    throw new Error('Gambar QR kosong.');
  }

  const tryDecode = async (pipeline: ReturnType<typeof sharp>): Promise<string | null> => {
    const { data, info } = await pipeline
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const clamped = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
    const decoded = jsQR(clamped, info.width, info.height, {
      inversionAttempts: 'attemptBoth',
    });
    return decoded?.data ? decoded.data : null;
  };

  const direct = await tryDecode(
    sharp(inputBuf, { failOn: 'none', pages: 1 })
      .rotate()
      .resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true }),
  );
  if (direct) return direct;

  // Retry with upscaled contrast for small/blurry QR images
  const normalized = await tryDecode(
    sharp(inputBuf, { failOn: 'none', pages: 1 })
      .rotate()
      .resize({ width: 900, height: 900, fit: 'inside' })
      .grayscale()
      .normalize(),
  );
  if (normalized) return normalized;

  throw new Error('Tidak ditemukan QR Code yang dapat terbaca pada gambar tersebut.');
}

function splitTtsChunks(text: string, maxLen = 180): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  for (const w of words) {
    if (w.length > maxLen) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      for (let i = 0; i < w.length; i += maxLen) {
        chunks.push(w.slice(i, i + maxLen));
      }
      continue;
    }
    const candidate = current ? `${current} ${w}` : w;
    if (candidate.length > maxLen) {
      chunks.push(current);
      current = w;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export async function synthesizeTtsMp3(
  text: string,
  lang = 'id',
): Promise<{ buffer: Buffer; lang: string }> {
  const cleanText = text.trim();
  if (!cleanText) throw new Error('Teks TTS tidak boleh kosong.');
  if (cleanText.length > 700) {
    throw new Error('Teks TTS maksimal 700 karakter agar suara tetap jernih.');
  }
  const cleanLang = /^[a-z]{2}(?:-[A-Z]{2})?$/i.test(lang.trim()) ? lang.trim() : 'id';
  const chunks = splitTtsChunks(cleanText, 180);
  const buffers: Buffer[] = [];

  for (const chunk of chunks) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(cleanLang)}&q=${encodeURIComponent(chunk)}`;
      const resp = await fetch(url, {
        headers: {
          'user-agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
          referer: 'https://translate.google.com/',
        },
        signal: controller.signal,
      });
      if (!resp.ok) {
        throw new Error(`TTS gagal (HTTP ${resp.status})`);
      }
      const partBuf = Buffer.from(await resp.arrayBuffer());
      if (partBuf.length < 100) {
        throw new Error('Audio TTS kosong untuk bahasa tersebut.');
      }
      buffers.push(partBuf);
    } finally {
      clearTimeout(timer);
    }
  }

  return { buffer: Buffer.concat(buffers), lang: cleanLang };
}

export interface TlsCertInfo {
  domain: string;
  valid: boolean;
  subjectCN: string;
  issuer: string;
  validFrom: string;
  validTo: string;
  daysRemaining: number;
  protocol: string;
  sanList: string[];
  fingerprint256: string;
}

export async function inspectTlsCertificate(rawDomain: string): Promise<TlsCertInfo> {
  const cleaned = rawDomain
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .toLowerCase();
  if (!cleaned || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(cleaned)) {
    throw new Error('Domain tidak valid. Contoh: *.cekssl google.com*');
  }
  validateExternalDownloadUrl(`https://${cleaned}`);

  return new Promise<TlsCertInfo>((resolve, reject) => {
    const socket = tls.connect(
      {
        host: cleaned,
        port: 443,
        servername: cleaned,
        rejectUnauthorized: false,
      },
      () => {
        try {
          const cert = socket.getPeerCertificate(false);
          const proto = socket.getProtocol() || 'TLS';
          const authorized = socket.authorized;
          socket.end();

          if (!cert || !cert.valid_to) {
            reject(new Error('Sertifikat SSL tidak ditemukan.'));
            return;
          }

          const validToDate = new Date(cert.valid_to);
          const validFromDate = new Date(cert.valid_from);
          const daysRemaining = Math.floor(
            (validToDate.getTime() - Date.now()) / 86_400_000,
          );
          const sanRaw = String(cert.subjectaltname || '');
          const sanList = sanRaw
            .split(',')
            .map((s) => s.replace(/^\s*DNS:/i, '').trim())
            .filter(Boolean)
            .slice(0, 6);

          resolve({
            domain: cleaned,
            valid: authorized && daysRemaining > 0,
            subjectCN: String(cert.subject?.CN || cleaned),
            issuer: String(cert.issuer?.O || cert.issuer?.CN || '-'),
            validFrom: validFromDate.toISOString().slice(0, 10),
            validTo: validToDate.toISOString().slice(0, 10),
            daysRemaining,
            protocol: proto,
            sanList,
            fingerprint256: String(cert.fingerprint256 || '').slice(0, 35),
          });
        } catch (err) {
          socket.destroy();
          reject(err);
        }
      },
    );

    socket.setTimeout(8_000, () => {
      socket.destroy();
      reject(new Error('Timeout terhubung ke port 443 domain tersebut.'));
    });
    socket.on('error', (err) => {
      reject(new Error(`Gagal koneksi TLS: ${err.message}`));
    });
  });
}

export interface IpGeoResult {
  query: string;
  ip: string;
  country: string;
  countryCode: string;
  region: string;
  city: string;
  isp: string;
  org: string;
  asn: string;
  timezone: string;
  lat: number;
  lon: number;
}

export async function lookupIpGeo(rawTarget: string): Promise<IpGeoResult> {
  const cleaned = rawTarget
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '');
  if (!cleaned) {
    throw new Error('Masukkan IP address atau domain. Contoh: *.cekip 8.8.8.8*');
  }
  validateExternalDownloadUrl(`https://${cleaned}`);

  let targetIp = cleaned;
  if (!net.isIP(cleaned)) {
    const resolved = await dns.lookup(cleaned);
    targetIp = resolved.address;
    validateExternalDownloadUrl(`https://${targetIp}`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const resp = await fetch(`https://ipwho.is/${encodeURIComponent(targetIp)}`, {
      signal: controller.signal,
    });
    if (!resp.ok) throw new Error(`Gagal lookup IP (${resp.status})`);
    const data = (await resp.json()) as {
      success?: boolean;
      message?: string;
      ip?: string;
      country?: string;
      country_code?: string;
      region?: string;
      city?: string;
      latitude?: number;
      longitude?: number;
      timezone?: { id?: string };
      connection?: { asn?: number; org?: string; isp?: string };
    };
    if (!data.success) {
      throw new Error(data.message || 'IP tidak ditemukan.');
    }
    return {
      query: cleaned,
      ip: data.ip || targetIp,
      country: data.country || '-',
      countryCode: data.country_code || '',
      region: data.region || '-',
      city: data.city || '-',
      isp: data.connection?.isp || '-',
      org: data.connection?.org || '-',
      asn: data.connection?.asn ? `AS${data.connection.asn}` : '-',
      timezone: data.timezone?.id || '-',
      lat: Number(data.latitude || 0),
      lon: Number(data.longitude || 0),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchDictionaryDefinition(
  word: string,
  lang: 'id' | 'en' = 'id',
): Promise<{
  word: string;
  phonetic?: string;
  source: string;
  definitions: string[];
}> {
  const clean = word.trim();
  if (!clean) throw new Error('Masukkan kata yang ingin dicari.');

  if (lang === 'en') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const resp = await fetch(
        `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(clean)}`,
        { signal: controller.signal },
      );
      if (!resp.ok) {
        throw new Error(`Kata "${clean}" tidak ditemukan di kamus Inggris.`);
      }
      const arr = (await resp.json()) as Array<{
        word?: string;
        phonetic?: string;
        meanings?: Array<{
          partOfSpeech?: string;
          definitions?: Array<{ definition?: string; example?: string }>;
        }>;
      }>;
      const first = arr[0];
      const defs: string[] = [];
      for (const m of first?.meanings || []) {
        for (const d of (m.definitions || []).slice(0, 2)) {
          if (d.definition) {
            const ex = d.example ? ` (ex: "${d.example}")` : '';
            defs.push(`[${m.partOfSpeech || 'noun'}] ${d.definition}${ex}`);
          }
        }
        if (defs.length >= 5) break;
      }
      if (defs.length === 0) throw new Error(`Definisi "${clean}" tidak tersedia.`);
      return {
        word: first.word || clean,
        phonetic: first.phonetic,
        source: 'Free Dictionary API (EN)',
        definitions: defs,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  // Indonesian: try id.wiktionary.org REST/Action API, fallback to Wikipedia Indonesia
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const wikiResp = await fetch(
      `https://id.wiktionary.org/w/api.php?action=query&prop=extracts&explaintext=1&exchars=900&redirects=1&format=json&titles=${encodeURIComponent(clean.toLowerCase())}`,
      {
        headers: { 'user-agent': 'BAXDEV-Bot/1.0' },
        signal: controller.signal,
      },
    );
    if (wikiResp.ok) {
      const data = (await wikiResp.json()) as {
        query?: {
          pages?: Record<string, { title?: string; missing?: string; extract?: string }>;
        };
      };
      const pages = Object.values(data.query?.pages || {});
      const hit = pages.find((p) => p && p.missing === undefined && p.extract?.trim());
      if (hit?.extract) {
        const cleanedLines = hit.extract
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !/^=+.*=+$/.test(l))
          .slice(0, 5);
        if (cleanedLines.length > 0) {
          return {
            word: hit.title || clean,
            source: 'Wiktionary Indonesia',
            definitions: cleanedLines,
          };
        }
      }
    }
  } finally {
    clearTimeout(timer);
  }

  const wiki = await fetchWikipediaSummary(clean);
  return {
    word: wiki.title,
    source: 'Wikipedia Indonesia',
    definitions: [wiki.extract],
  };
}

export async function fetchGithubInfo(query: string): Promise<{
  kind: 'repo' | 'user';
  title: string;
  description: string;
  url: string;
  lines: string[];
}> {
  const clean = query.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  if (!clean) {
    throw new Error('Format: *.github <username>* atau *.github <owner/repo>*');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const isRepo = clean.includes('/');
    const apiUrl = isRepo
      ? `https://api.github.com/repos/${clean.split('/').slice(0, 2).map(encodeURIComponent).join('/')}`
      : `https://api.github.com/users/${encodeURIComponent(clean)}`;

    const resp = await fetch(apiUrl, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'BAXDEV-Bot/1.0',
      },
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(resp.status === 404 ? `GitHub "${clean}" tidak ditemukan.` : `GitHub API error (${resp.status})`);
    }

    if (isRepo) {
      const r = (await resp.json()) as {
        full_name: string;
        description?: string;
        html_url: string;
        stargazers_count: number;
        forks_count: number;
        open_issues_count: number;
        language?: string;
        license?: { spdx_id?: string; name?: string };
        updated_at: string;
      };
      return {
        kind: 'repo',
        title: r.full_name,
        description: r.description || '-',
        url: r.html_url,
        lines: [
          `│ ⭐ Stars   : ${r.stargazers_count.toLocaleString('id-ID')}`,
          `│ 🍴 Forks   : ${r.forks_count.toLocaleString('id-ID')}`,
          `│ 🐞 Issues  : ${r.open_issues_count.toLocaleString('id-ID')}`,
          `│ 💻 Bahasa  : ${r.language || '-'}`,
          `│ 📜 Lisensi : ${r.license?.spdx_id || r.license?.name || '-'}`,
          `│ 🕒 Update  : ${r.updated_at.slice(0, 10)}`,
        ],
      };
    }

    const u = (await resp.json()) as {
      login: string;
      name?: string;
      bio?: string;
      html_url: string;
      public_repos: number;
      followers: number;
      following: number;
      location?: string;
      created_at: string;
    };
    return {
      kind: 'user',
      title: u.name ? `${u.name} (@${u.login})` : `@${u.login}`,
      description: u.bio || '-',
      url: u.html_url,
      lines: [
        `│ 📦 Public Repo: ${u.public_repos}`,
        `│ 👥 Followers  : ${u.followers.toLocaleString('id-ID')}`,
        `│ 👣 Following  : ${u.following.toLocaleString('id-ID')}`,
        `│ 📍 Lokasi     : ${u.location || '-'}`,
        `│ 📅 Bergabung  : ${u.created_at.slice(0, 10)}`,
      ],
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchNpmPackage(pkgName: string): Promise<{
  name: string;
  version: string;
  description: string;
  license: string;
  weeklyDownloads: number | null;
  homepage: string;
  depsCount: number;
}> {
  const clean = pkgName.trim();
  if (!clean) throw new Error('Masukkan nama paket npm. Contoh: *.npm sharp*');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const [metaResp, dlResp] = await Promise.all([
      fetch(`https://registry.npmjs.org/${encodeURIComponent(clean)}`, {
        signal: controller.signal,
      }),
      fetch(`https://api.npmjs.org/downloads/point/last-week/${encodeURIComponent(clean)}`, {
        signal: controller.signal,
      }).catch(() => null),
    ]);
    if (!metaResp.ok) {
      throw new Error(`Paket npm "${clean}" tidak ditemukan.`);
    }
    const meta = (await metaResp.json()) as {
      name: string;
      description?: string;
      homepage?: string;
      'dist-tags'?: { latest?: string };
      versions?: Record<string, { license?: string | { type?: string }; dependencies?: Record<string, string> }>;
    };
    const latestVer = meta['dist-tags']?.latest || '-';
    const verMeta = meta.versions?.[latestVer];
    const licRaw = verMeta?.license;
    const license = typeof licRaw === 'string' ? licRaw : licRaw?.type || '-';
    const depsCount = verMeta?.dependencies ? Object.keys(verMeta.dependencies).length : 0;

    let weeklyDownloads: number | null = null;
    if (dlResp && dlResp.ok) {
      const dlJson = (await dlResp.json()) as { downloads?: number };
      if (typeof dlJson.downloads === 'number') weeklyDownloads = dlJson.downloads;
    }

    return {
      name: meta.name,
      version: latestVer,
      description: meta.description || '-',
      license,
      weeklyDownloads,
      homepage: meta.homepage || `https://www.npmjs.com/package/${meta.name}`,
      depsCount,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchWebpageMetadata(rawUrl: string): Promise<{
  finalUrl: string;
  status: number;
  title: string;
  description: string;
  ogImage?: string;
}> {
  const withProto = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`;
  const safeUrl = validateExternalDownloadUrl(withProto);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const resp = await fetch(safeUrl, {
      headers: {
        'user-agent': 'Mozilla/5.0 (compatible; BAXDEVBot/1.0)',
        accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      },
      redirect: 'follow',
      signal: controller.signal,
    });
    const html = (await resp.text()).slice(0, 180_000);
    const titleMatch =
      html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const descMatch =
      html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);
    const ogImgMatch = html.match(
      /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i,
    );

    const decode = (s?: string) =>
      (s || '')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/\s+/g, ' ')
        .trim();

    let ogImage: string | undefined;
    if (ogImgMatch?.[1]) {
      try {
        ogImage = new URL(decode(ogImgMatch[1]), resp.url).toString();
      } catch {
        ogImage = undefined;
      }
    }

    return {
      finalUrl: resp.url,
      status: resp.status,
      title: decode(titleMatch?.[1]) || '(Tanpa Judul)',
      description: decode(descMatch?.[1]) || '-',
      ogImage,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function decodeJwtToken(rawToken: string): {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  expiryStatus: string;
} {
  const token = rawToken.trim().replace(/^Bearer\s+/i, '');
  const parts = token.split('.');
  if (parts.length < 2) {
    throw new Error('Format JWT tidak valid (harus terdiri dari header.payload[.signature]).');
  }
  const parsePart = (b64url: string): Record<string, unknown> => {
    const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
    const jsonText = Buffer.from(b64, 'base64').toString('utf8');
    return JSON.parse(jsonText) as Record<string, unknown>;
  };

  const header = parsePart(parts[0]);
  const payload = parsePart(parts[1]);

  let expiryStatus = 'Tidak memiliki klaim exp';
  if (typeof payload.exp === 'number') {
    const expMs = payload.exp * 1000;
    const expIso = new Date(expMs).toISOString();
    expiryStatus =
      expMs > Date.now() ? `Aktif hingga ${expIso}` : `KEDALUWARSA sejak ${expIso}`;
  }

  return { header, payload, expiryStatus };
}

export function convertEpochTimestamp(arg?: string): {
  unixSec: number;
  unixMs: number;
  iso: string;
  wib: string;
  wita: string;
  wit: string;
} {
  const clean = (arg || '').trim().toLowerCase();
  let date: Date;
  if (!clean || clean === 'now' || clean === 'sekarang') {
    date = new Date();
  } else if (/^-?\d+$/.test(clean)) {
    const num = Number(clean);
    const ms = Math.abs(num) < 1e12 ? num * 1000 : num;
    date = new Date(ms);
  } else {
    date = new Date(arg!);
  }

  if (Number.isNaN(date.getTime())) {
    throw new Error('Format waktu tidak dikenali. Gunakan angka Unix timestamp atau tanggal ISO.');
  }

  const fmt = (tz: string) =>
    new Intl.DateTimeFormat('id-ID', {
      timeZone: tz,
      dateStyle: 'full',
      timeStyle: 'medium',
    }).format(date);

  return {
    unixSec: Math.floor(date.getTime() / 1000),
    unixMs: date.getTime(),
    iso: date.toISOString(),
    wib: fmt('Asia/Jakarta'),
    wita: fmt('Asia/Makassar'),
    wit: fmt('Asia/Jayapura'),
  };
}

export async function renderColorSwatchPng(rawColor?: string): Promise<{
  png: Buffer;
  hex: string;
  rgb: string;
  hsl: string;
  complementaryHex: string;
}> {
  let r = crypto.randomInt(256);
  let g = crypto.randomInt(256);
  let b = crypto.randomInt(256);

  const clean = (rawColor || '').trim();
  if (clean && !/^random$/i.test(clean)) {
    const hexMatch = clean.match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
    const rgbMatch = clean.match(/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i);
    if (hexMatch) {
      let h = hexMatch[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      r = Number.parseInt(h.slice(0, 2), 16);
      g = Number.parseInt(h.slice(2, 4), 16);
      b = Number.parseInt(h.slice(4, 6), 16);
    } else if (rgbMatch) {
      r = Math.min(255, Number(rgbMatch[1]));
      g = Math.min(255, Number(rgbMatch[2]));
      b = Math.min(255, Number(rgbMatch[3]));
    } else {
      throw new Error('Format warna tidak valid. Contoh: *.color #8cfe00* atau *.color random*');
    }
  }

  const toHex = (n: number) => n.toString(16).padStart(2, '0').toUpperCase();
  const hex = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  const complementaryHex = `#${toHex(255 - r)}${toHex(255 - g)}${toHex(255 - b)}`;

  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h /= 6;
  }

  const hsl = `hsl(${Math.round(h * 360)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;
  const rgb = `rgb(${r}, ${g}, ${b})`;
  const textFill = r * 0.299 + g * 0.587 + b * 0.114 > 150 ? '#111111' : '#FFFFFF';

  const svg = `<svg width="640" height="360" xmlns="http://www.w3.org/2000/svg">
    <rect width="640" height="360" fill="${hex}" rx="28" ry="28"/>
    <text x="40" y="135" fill="${textFill}" font-family="DejaVu Sans, Arial, sans-serif" font-size="60" font-weight="bold">${hex}</text>
    <text x="40" y="195" fill="${textFill}" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" opacity="0.9">${rgb}</text>
    <text x="40" y="235" fill="${textFill}" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" opacity="0.9">${hsl}</text>
    <rect x="40" y="270" width="220" height="44" rx="12" fill="${complementaryHex}"/>
    <text x="58" y="299" fill="${textFill === '#111111' ? '#FFFFFF' : '#111111'}" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="bold">Comp: ${complementaryHex}</text>
  </svg>`;

  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  return { png, hex, rgb, hsl, complementaryHex };
}

export async function applyExtraImageEffect(
  inputBuf: Buffer,
  op: 'invert' | 'sepia' | 'pixelate' | 'circle' | 'resize',
  arg?: string,
): Promise<{ buffer: Buffer; label: string }> {
  const base = sharp(inputBuf, { failOn: 'none', pages: 1 }).rotate();
  const meta = await base.metadata();
  const w = meta.width || 512;
  const h = meta.height || 512;

  if (op === 'invert') {
    const buffer = await base.negate({ alpha: false }).png().toBuffer();
    return { buffer, label: 'Efek Negatif / Invert' };
  }

  if (op === 'sepia') {
    const buffer = await base
      .recomb([
        [0.393, 0.769, 0.189],
        [0.349, 0.686, 0.168],
        [0.272, 0.534, 0.131],
      ])
      .png()
      .toBuffer();
    return { buffer, label: 'Efek Vintage Sepia' };
  }

  if (op === 'pixelate') {
    const factor = Math.min(40, Math.max(6, Number.parseInt(arg || '16', 10) || 16));
    const smallW = Math.max(12, Math.round(w / factor));
    const smallH = Math.max(12, Math.round(h / factor));
    const tiny = await base
      .resize(smallW, smallH, { kernel: sharp.kernel.nearest })
      .png()
      .toBuffer();
    const buffer = await sharp(tiny)
      .resize(w, h, { kernel: sharp.kernel.nearest })
      .png()
      .toBuffer();
    return { buffer, label: `Efek Pixelate (${factor}x)` };
  }

  if (op === 'circle') {
    const size = Math.min(1024, Math.max(128, Math.min(w, h)));
    const circleSvg = Buffer.from(
      `<svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#fff"/></svg>`,
    );
    const buffer = await base
      .resize(size, size, { fit: 'cover' })
      .ensureAlpha()
      .composite([{ input: circleSvg, blend: 'dest-in' }])
      .png()
      .toBuffer();
    return { buffer, label: `Foto Lingkaran (${size}×${size}px)` };
  }

  // resize WxH or W
  const m = (arg || '').trim().match(/^(\d{2,4})(?:[xX*](\d{2,4}))?$/);
  if (!m) {
    throw new Error('Format ukuran tidak valid. Contoh: *.resize 512x512* atau *.resize 800*');
  }
  const targetW = Math.min(3000, Math.max(32, Number(m[1])));
  const targetH = m[2] ? Math.min(3000, Math.max(32, Number(m[2]))) : undefined;
  const buffer = await base
    .resize(targetW, targetH, { fit: targetH ? 'fill' : 'inside', withoutEnlargement: false })
    .png()
    .toBuffer();
  const outMeta = await sharp(buffer).metadata();
  return {
    buffer,
    label: `Resize ke ${outMeta.width || targetW}×${outMeta.height || targetH || '?'}px`,
  };
}

export function calculateBmiInfo(weightKg: number, heightCm: number): {
  bmi: number;
  category: string;
  idealMinKg: number;
  idealMaxKg: number;
} {
  if (!Number.isFinite(weightKg) || !Number.isFinite(heightCm) || weightKg < 10 || weightKg > 400 || heightCm < 50 || heightCm > 270) {
    throw new Error('Masukkan berat (kg) dan tinggi (cm) yang valid. Contoh: *.bmi 65 170*');
  }
  const hM = heightCm / 100;
  const bmi = Number((weightKg / (hM * hM)).toFixed(1));
  let category = 'Normal / Ideal ✅';
  if (bmi < 18.5) category = 'Kurus (Underweight)';
  else if (bmi >= 25 && bmi < 30) category = 'Kelebihan Berat Badan (Overweight)';
  else if (bmi >= 30) category = 'Obesitas';

  return {
    bmi,
    category,
    idealMinKg: Number((18.5 * hM * hM).toFixed(1)),
    idealMaxKg: Number((24.9 * hM * hM).toFixed(1)),
  };
}

export function calculateAgeInfo(dateRaw: string): {
  birthDateFormatted: string;
  dayName: string;
  years: number;
  months: number;
  days: number;
  totalDaysLived: number;
  daysUntilNextBirthday: number;
} {
  const clean = dateRaw.trim();
  let year = 0;
  let month = 0;
  let day = 0;
  const isoMatch = clean.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  const dmyMatch = clean.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (isoMatch) {
    year = Number(isoMatch[1]);
    month = Number(isoMatch[2]);
    day = Number(isoMatch[3]);
  } else if (dmyMatch) {
    day = Number(dmyMatch[1]);
    month = Number(dmyMatch[2]);
    year = Number(dmyMatch[3]);
  } else {
    throw new Error('Format tanggal salah. Gunakan `YYYY-MM-DD` atau `DD-MM-YYYY`, misal: *.umur 2002-08-17*');
  }

  const birth = new Date(Date.UTC(year, month - 1, day));
  const now = new Date();
  if (
    Number.isNaN(birth.getTime()) ||
    birth.getUTCFullYear() !== year ||
    birth.getUTCMonth() !== month - 1 ||
    birth.getUTCDate() !== day ||
    birth > now
  ) {
    throw new Error('Tanggal lahir tidak valid atau berada di masa depan.');
  }

  const nowY = now.getUTCFullYear();
  const nowM = now.getUTCMonth() + 1;
  const nowD = now.getUTCDate();
  let years = nowY - year;
  let months = nowM - month;
  let days = nowD - day;
  if (days < 0) {
    months -= 1;
    const prevMonthDays = new Date(Date.UTC(nowY, nowM - 1, 0)).getUTCDate();
    days += prevMonthDays;
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }

  const totalDaysLived = Math.floor((now.getTime() - birth.getTime()) / 86_400_000);
  let nextBday = new Date(Date.UTC(nowY, month - 1, day));
  if (nextBday.getTime() < Date.UTC(nowY, nowM - 1, nowD)) {
    nextBday = new Date(Date.UTC(nowY + 1, month - 1, day));
  }
  const daysUntilNextBirthday = Math.round(
    (nextBday.getTime() - Date.UTC(nowY, nowM - 1, nowD)) / 86_400_000,
  );

  return {
    birthDateFormatted: new Intl.DateTimeFormat('id-ID', {
      dateStyle: 'long',
      timeZone: 'UTC',
    }).format(birth),
    dayName: new Intl.DateTimeFormat('id-ID', {
      weekday: 'long',
      timeZone: 'UTC',
    }).format(birth),
    years,
    months,
    days,
    totalDaysLived,
    daysUntilNextBirthday,
  };
}

export async function fetchRandomFactOrQuote(
  kind: 'fakta' | 'quotes',
): Promise<{ textId: string; author?: string }> {
  const translateToId = async (enText: string): Promise<string> => {
    try {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=id&dt=t&q=${encodeURIComponent(enText)}`;
      const resp = await fetch(url);
      if (!resp.ok) return enText;
      const arr = (await resp.json()) as unknown[][];
      const segs = Array.isArray(arr?.[0]) ? arr[0] : [];
      const joined = segs
        .map((s) => (Array.isArray(s) && typeof s[0] === 'string' ? s[0] : ''))
        .join('')
        .trim();
      return joined || enText;
    } catch {
      return enText;
    }
  };

  if (kind === 'fakta') {
    try {
      const resp = await fetch('https://uselessfacts.jsph.pl/api/v2/facts/random?language=en');
      if (resp.ok) {
        const json = (await resp.json()) as { text?: string };
        if (json.text) {
          return { textId: await translateToId(json.text) };
        }
      }
    } catch {
      // fallback below
    }
    const localFacts = [
      'Madu adalah satu-satunya makanan alami yang hampir tidak pernah basi meskipun disimpan ribuan tahun.',
      'Gurita memiliki tiga jantung dan darah berwarna biru karena mengandung tembaga.',
      'Sehari di planet Venus lebih lama daripada satu tahunnya karena rotasinya sangat lambat.',
      'Sidik jari koala sangat mirip dengan sidik jari manusia hingga sering membingungkan ahli forensik.',
      'Menara Eiffel dapat bertambah tinggi hingga 15 cm saat musim panas karena pemuaian besi.',
    ];
    return { textId: localFacts[crypto.randomInt(localFacts.length)] };
  }

  try {
    const resp = await fetch('https://zenquotes.io/api/random');
    if (resp.ok) {
      const arr = (await resp.json()) as Array<{ q?: string; a?: string }>;
      if (arr?.[0]?.q) {
        return {
          textId: await translateToId(arr[0].q),
          author: arr[0].a || 'Anonim',
        };
      }
    }
  } catch {
    // fallback below
  }
  const localQuotes = [
    { q: 'Kesuksesan adalah kumpulan langkah kecil yang dilakukan dengan konsisten setiap hari.', a: 'Robert Collier' },
    { q: 'Jangan menunggu waktu yang tepat, karena waktu terbaik untuk memulai adalah sekarang.', a: 'Napoleon Hill' },
    { q: 'Kesalahan adalah bukti bahwa kamu sedang mencoba hal baru.', a: 'Anonim' },
    { q: 'Hiduplah seolah engkau mati besok, belajarlah seolah engkau hidup selamanya.', a: 'Mahatma Gandhi' },
  ];
  const pick = localQuotes[crypto.randomInt(localQuotes.length)];
  return { textId: pick.q, author: pick.a };
}

