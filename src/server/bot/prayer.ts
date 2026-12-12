import { store } from '../database/store.js';

export type PrayerTimeKey = 'subuh' | 'dzuhur' | 'ashar' | 'maghrib' | 'isya';

export type PrayerTimezone = 'Asia/Jakarta' | 'Asia/Makassar' | 'Asia/Jayapura';

export interface PrayerScheduleDay {
  cityId: string;
  cityName: string;
  regionName: string;
  dateKey: string; // YYYY-MM-DD in target timezone
  displayDate: string;
  imsak: string;
  subuh: string;
  terbit: string;
  dhuha: string;
  dzuhur: string;
  ashar: string;
  maghrib: string;
  isya: string;
  source: string;
}

export interface PrayerCityOption {
  id: string;
  lokasi: string;
}

export const PRAYER_LABELS: Record<
  PrayerTimeKey,
  { name: string; arabicGreeting: string; note: string }
> = {
  subuh: {
    name: 'Subuh',
    arabicGreeting: 'Assalamu’alaikum Warahmatullahi Wabarakatuh',
    note: 'Awali pagi dengan keberkahan & sholat Subuh tepat waktu.',
  },
  dzuhur: {
    name: 'Dzuhur',
    arabicGreeting: 'Assalamu’alaikum Warahmatullahi Wabarakatuh',
    note: 'Sejenak tinggalkan kesibukan dunia, mari tunaikan sholat Dzuhur.',
  },
  ashar: {
    name: 'Ashar',
    arabicGreeting: 'Assalamu’alaikum Warahmatullahi Wabarakatuh',
    note: 'Jaga sholat Ashar tepat pada waktunya.',
  },
  maghrib: {
    name: 'Maghrib',
    arabicGreeting: 'Assalamu’alaikum Warahmatullahi Wabarakatuh',
    note: 'Waktu Maghrib telah tiba, selamat menunaikan ibadah sholat Maghrib.',
  },
  isya: {
    name: 'Isya',
    arabicGreeting: 'Assalamu’alaikum Warahmatullahi Wabarakatuh',
    note: 'Tutup hari dengan sholat Isya & doa terbaik sebelum beristirahat.',
  },
};

export function normalizePrayerTimezone(raw?: string | null): PrayerTimezone {
  const val = (raw || '').trim().toLowerCase();
  if (val === 'asia/makassar' || val === 'wita') return 'Asia/Makassar';
  if (val === 'asia/jayapura' || val === 'wit') return 'Asia/Jayapura';
  return 'Asia/Jakarta';
}

export function getTimezoneShortLabel(tz?: string | null): 'WIB' | 'WITA' | 'WIT' {
  const norm = normalizePrayerTimezone(tz);
  if (norm === 'Asia/Makassar') return 'WITA';
  if (norm === 'Asia/Jayapura') return 'WIT';
  return 'WIB';
}

export function getZonedClockParts(
  tz?: string | null,
  now = new Date(),
): { dateKey: string; hhmm: string } {
  const timeZone = normalizePrayerTimezone(tz);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour || '00';
  const minute = map.minute || '00';
  return {
    dateKey: `${map.year || '2026'}-${map.month || '01'}-${map.day || '01'}`,
    hhmm: `${hour}:${minute}`,
  };
}

function normalizeTimeStr(raw?: string | null): string {
  const m = String(raw || '').match(/(\d{1,2}):(\d{2})/);
  if (!m) return '';
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

const scheduleCache = new Map<string, { schedule: PrayerScheduleDay; cachedAt: number }>();

export async function searchPrayerCities(keyword: string): Promise<PrayerCityOption[]> {
  const clean = keyword.trim().replace(/\s+/g, ' ');
  if (!clean) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const resp = await fetch(
      `https://api.myquran.com/v2/sholat/kota/cari/${encodeURIComponent(clean)}`,
      {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      },
    );
    if (!resp.ok) return [];
    const json = (await resp.json()) as {
      status?: boolean;
      data?: Array<{ id?: string | number; lokasi?: string }>;
    };
    if (!json.status || !Array.isArray(json.data)) return [];
    return json.data
      .filter((item) => item?.id && item?.lokasi)
      .slice(0, 15)
      .map((item) => ({
        id: String(item.id),
        lokasi: String(item.lokasi),
      }));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchPrayerScheduleForDate(params?: {
  cityId?: string;
  cityName?: string;
  timezone?: string;
  now?: Date;
}): Promise<PrayerScheduleDay> {
  const settings = store.getSettings();
  const cityId = (params?.cityId || settings.prayerCityId || '1301').trim() || '1301';
  const cityNameFallback = (params?.cityName || settings.prayerCityName || 'KOTA JAKARTA').trim();
  const tz = normalizePrayerTimezone(params?.timezone || settings.prayerTimezone);
  const { dateKey } = getZonedClockParts(tz, params?.now);
  const cacheKey = `${cityId}:${dateKey}`;

  const cached = scheduleCache.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt < 6 * 3_600_000) {
    return cached.schedule;
  }

  // Primary: MyQuran Kemenag RI API
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const url = `https://api.myquran.com/v2/sholat/jadwal/${encodeURIComponent(cityId)}/${encodeURIComponent(dateKey)}`;
    const resp = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (resp.ok) {
      const json = (await resp.json()) as {
        status?: boolean;
        data?: {
          id?: string | number;
          lokasi?: string;
          daerah?: string;
          jadwal?: {
            tanggal?: string;
            imsak?: string;
            subuh?: string;
            terbit?: string;
            dhuha?: string;
            dzuhur?: string;
            ashar?: string;
            maghrib?: string;
            isya?: string;
          };
        };
      };
      const j = json.data?.jadwal;
      if (json.status && j?.subuh && j?.dzuhur && j?.ashar && j?.maghrib && j?.isya) {
        const schedule: PrayerScheduleDay = {
          cityId: String(json.data?.id || cityId),
          cityName: String(json.data?.lokasi || cityNameFallback),
          regionName: String(json.data?.daerah || 'INDONESIA'),
          dateKey,
          displayDate: j.tanggal || dateKey,
          imsak: normalizeTimeStr(j.imsak),
          subuh: normalizeTimeStr(j.subuh),
          terbit: normalizeTimeStr(j.terbit),
          dhuha: normalizeTimeStr(j.dhuha),
          dzuhur: normalizeTimeStr(j.dzuhur),
          ashar: normalizeTimeStr(j.ashar),
          maghrib: normalizeTimeStr(j.maghrib),
          isya: normalizeTimeStr(j.isya),
          source: 'Kemenag RI (MyQuran)',
        };
        scheduleCache.set(cacheKey, { schedule, cachedAt: Date.now() });
        return schedule;
      }
    }
  } catch {
    // fallback below
  } finally {
    clearTimeout(timer);
  }

  // Fallback: Aladhan Kemenag method=20
  const fallbackCity =
    cityNameFallback
      .replace(/^(KOTA|KAB\.)\s+/i, '')
      .trim() || 'Jakarta';
  const [yr, mo, dy] = dateKey.split('-');
  const aladhanDate = dy && mo && yr ? `${dy}-${mo}-${yr}` : '';
  const aladhanUrl = aladhanDate
    ? `https://api.aladhan.com/v1/timingsByCity/${aladhanDate}?city=${encodeURIComponent(fallbackCity)}&country=Indonesia&method=20`
    : `https://api.aladhan.com/v1/timingsByCity?city=${encodeURIComponent(fallbackCity)}&country=Indonesia&method=20`;

  const alController = new AbortController();
  const alTimer = setTimeout(() => alController.abort(), 12_000);
  try {
    const resp = await fetch(aladhanUrl, {
      headers: { accept: 'application/json' },
      signal: alController.signal,
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const json = (await resp.json()) as {
      data?: {
        timings?: Record<string, string>;
        date?: { readable?: string };
      };
    };
    const t = json.data?.timings;
    if (!t?.Fajr || !t?.Dhuhr || !t?.Asr || !t?.Maghrib || !t?.Isha) {
      throw new Error('Jadwal sholat dari API fallback tidak lengkap');
    }
    const schedule: PrayerScheduleDay = {
      cityId,
      cityName: cityNameFallback,
      regionName: 'INDONESIA',
      dateKey,
      displayDate: json.data?.date?.readable || dateKey,
      imsak: normalizeTimeStr(t.Imsak),
      subuh: normalizeTimeStr(t.Fajr),
      terbit: normalizeTimeStr(t.Sunrise),
      dhuha: '',
      dzuhur: normalizeTimeStr(t.Dhuhr),
      ashar: normalizeTimeStr(t.Asr),
      maghrib: normalizeTimeStr(t.Maghrib),
      isya: normalizeTimeStr(t.Isha),
      source: 'Aladhan (Kemenag Method)',
    };
    scheduleCache.set(cacheKey, { schedule, cachedAt: Date.now() });
    return schedule;
  } finally {
    clearTimeout(alTimer);
  }
}

export function matchDuePrayer(
  schedule: PrayerScheduleDay,
  currentHhmm: string,
): { key: PrayerTimeKey; time: string } | null {
  const order: PrayerTimeKey[] = ['subuh', 'dzuhur', 'ashar', 'maghrib', 'isya'];
  for (const key of order) {
    if (schedule[key] && schedule[key] === currentHhmm) {
      return { key, time: schedule[key] };
    }
  }
  return null;
}

export function formatPrayerAnnouncementMessage(
  schedule: PrayerScheduleDay,
  prayerKey: PrayerTimeKey,
  tzLabel: 'WIB' | 'WITA' | 'WIT',
  isTest = false,
): string {
  const meta = PRAYER_LABELS[prayerKey];
  const dueTime = schedule[prayerKey];
  return [
    '╭━━━━━━━━━━━━━━━━━━━━━━━╮',
    isTest ? '   🕌 TEST PENGUMUMAN SHOLAT' : '   🕌 PENGUMUMAN WAKTU SHOLAT',
    '╰━━━━━━━━━━━━━━━━━━━━━━━╯',
    '',
    `_${meta.arabicGreeting}_`,
    '',
    `Telah masuk waktu sholat *${meta.name.toUpperCase()}* pukul *${dueTime} ${tzLabel}* untuk wilayah *${schedule.cityName}* (${schedule.regionName}).`,
    '',
    '┌─❖ JADWAL HARI INI',
    `│ ▸ Tanggal : ${schedule.displayDate}`,
    `│ ▸ Subuh   : ${schedule.subuh} ${tzLabel}`,
    `│ ▸ Dzuhur  : ${schedule.dzuhur} ${tzLabel}`,
    `│ ▸ Ashar   : ${schedule.ashar} ${tzLabel}`,
    `│ ▸ Maghrib : ${schedule.maghrib} ${tzLabel}`,
    `│ ▸ Isya    : ${schedule.isya} ${tzLabel}`,
    '└─────────────────────',
    '',
    `🤲 _${meta.note}_`,
    '_Ketik .autosholat off (Admin Grup) untuk mematikan pengingat di grup ini._',
  ].join('\n');
}

export function formatDailyScheduleMessage(
  schedule: PrayerScheduleDay,
  tzLabel: 'WIB' | 'WITA' | 'WIT',
  autoEnabled: boolean,
  mutedInThisGroup = false,
): string {
  return [
    '╭━━━━━━━━━━━━━━━━━━━━━━━╮',
    '      🕌 JADWAL SHOLAT',
    '╰━━━━━━━━━━━━━━━━━━━━━━━╯',
    '',
    `┌─❖ ${schedule.cityName} (${schedule.regionName})`,
    `│ ▸ Tanggal : ${schedule.displayDate}`,
    ...(schedule.imsak ? [`│ ▸ Imsak   : ${schedule.imsak} ${tzLabel}`] : []),
    `│ ▸ Subuh   : ${schedule.subuh} ${tzLabel}`,
    ...(schedule.terbit ? [`│ ▸ Terbit  : ${schedule.terbit} ${tzLabel}`] : []),
    ...(schedule.dhuha ? [`│ ▸ Dhuha   : ${schedule.dhuha} ${tzLabel}`] : []),
    `│ ▸ Dzuhur  : ${schedule.dzuhur} ${tzLabel}`,
    `│ ▸ Ashar   : ${schedule.ashar} ${tzLabel}`,
    `│ ▸ Maghrib : ${schedule.maghrib} ${tzLabel}`,
    `│ ▸ Isya    : ${schedule.isya} ${tzLabel}`,
    '└─────────────────────',
    `Auto Pengumuman: *${autoEnabled ? 'AKTIF' : 'NONAKTIF'}*${mutedInThisGroup ? ' _(dimute di grup ini)_' : ''}`,
    `Sumber: _${schedule.source}_`,
  ].join('\n');
}
