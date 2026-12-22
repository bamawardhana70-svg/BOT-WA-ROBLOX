import { parsePhoneNumberFromString, type CountryCode, type NumberType } from 'libphonenumber-js/max';

export interface PhoneLookupResult {
  rawInput: string;
  digits: string;
  isValid: boolean;
  isPossible: boolean;
  countryCode: string | null;
  countryName: string;
  dialCode: string;
  e164: string;
  international: string;
  national: string;
  rfc3966: string;
  lineType: string;
  carrier: string;
  carrierNote: string | null;
  regionEstimate: string;
  timezone: string;
  localTimeHint: string;
  quickLinks: {
    whatsapp: string;
    telegram: string;
    tel: string;
  };
  privacyNote: string;
}

const ID_MOBILE_PREFIXES: Array<{ prefixes: string[]; carrier: string }> = [
  { prefixes: ['0811', '0812', '0813', '0821', '0822', '0823', '0851', '0852', '0853'], carrier: 'Telkomsel (Halo / Simpati / AS / Loop / by.U)' },
  { prefixes: ['0814', '0815', '0816', '0855', '0856', '0857', '0858'], carrier: 'Indosat Ooredoo Hutchison (IM3 / Mentari / Matrix)' },
  { prefixes: ['0817', '0818', '0819', '0859', '0877', '0878'], carrier: 'XL Axiata' },
  { prefixes: ['0831', '0832', '0833', '0838'], carrier: 'AXIS (XL Axiata)' },
  { prefixes: ['0881', '0882', '0883', '0884', '0885', '0886', '0887', '0888', '0889'], carrier: 'Smartfren' },
  { prefixes: ['0895', '0896', '0897', '0898', '0899'], carrier: 'Tri / 3 (Indosat Ooredoo Hutchison)' },
];

const ID_AREA_CODES: Array<{ code: string; region: string; tz: string; iana: string }> = [
  { code: '021', region: 'Jabodetabek (DKI Jakarta, Bogor, Depok, Tangerang, Bekasi)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '022', region: 'Bandung & Cimahi (Jawa Barat)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '024', region: 'Semarang (Jawa Tengah)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '031', region: 'Surabaya, Gresik, Sidoarjo (Jawa Timur)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '061', region: 'Medan & Deli Serdang (Sumatera Utara)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0231', region: 'Cirebon (Jawa Barat)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0251', region: 'Bogor (Jawa Barat)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0254', region: 'Serang & Cilegon (Banten)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0265', region: 'Tasikmalaya (Jawa Barat)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0271', region: 'Surakarta / Solo (Jawa Tengah)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0274', region: 'DI Yogyakarta', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0281', region: 'Purwokerto / Banyumas (Jawa Tengah)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0285', region: 'Pekalongan (Jawa Tengah)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0331', region: 'Jember (Jawa Timur)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0341', region: 'Malang & Batu (Jawa Timur)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0351', region: 'Madiun (Jawa Timur)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0354', region: 'Kediri (Jawa Timur)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0361', region: 'Denpasar, Badung & Gianyar (Bali)', tz: 'WITA (UTC+8)', iana: 'Asia/Makassar' },
  { code: '0370', region: 'Mataram / Lombok (NTB)', tz: 'WITA (UTC+8)', iana: 'Asia/Makassar' },
  { code: '0380', region: 'Kupang (NTT)', tz: 'WITA (UTC+8)', iana: 'Asia/Makassar' },
  { code: '0411', region: 'Makassar & Maros (Sulawesi Selatan)', tz: 'WITA (UTC+8)', iana: 'Asia/Makassar' },
  { code: '0431', region: 'Manado (Sulawesi Utara)', tz: 'WITA (UTC+8)', iana: 'Asia/Makassar' },
  { code: '0451', region: 'Palu (Sulawesi Tengah)', tz: 'WITA (UTC+8)', iana: 'Asia/Makassar' },
  { code: '0511', region: 'Banjarmasin (Kalimantan Selatan)', tz: 'WITA (UTC+8)', iana: 'Asia/Makassar' },
  { code: '0541', region: 'Samarinda (Kalimantan Timur)', tz: 'WITA (UTC+8)', iana: 'Asia/Makassar' },
  { code: '0542', region: 'Balikpapan (Kalimantan Timur)', tz: 'WITA (UTC+8)', iana: 'Asia/Makassar' },
  { code: '0561', region: 'Pontianak (Kalimantan Barat)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0622', region: 'Pematangsiantar (Sumatera Utara)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0651', region: 'Banda Aceh (Aceh)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0711', region: 'Palembang (Sumatera Selatan)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0721', region: 'Bandar Lampung (Lampung)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0741', region: 'Jambi', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0751', region: 'Padang (Sumatera Barat)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0761', region: 'Pekanbaru (Riau)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0778', region: 'Batam (Kepulauan Riau)', tz: 'WIB (UTC+7)', iana: 'Asia/Jakarta' },
  { code: '0911', region: 'Ambon (Maluku)', tz: 'WIT (UTC+9)', iana: 'Asia/Jayapura' },
  { code: '0967', region: 'Jayapura (Papua)', tz: 'WIT (UTC+9)', iana: 'Asia/Jayapura' },
];

const COUNTRY_TZ_MAP: Record<string, { tz: string; iana: string }> = {
  ID: { tz: 'WIB / WITA / WIT (UTC+7 s.d. +9)', iana: 'Asia/Jakarta' },
  MY: { tz: 'MYT (UTC+8)', iana: 'Asia/Kuala_Lumpur' },
  SG: { tz: 'SGT (UTC+8)', iana: 'Asia/Singapore' },
  PH: { tz: 'PHT (UTC+8)', iana: 'Asia/Manila' },
  TH: { tz: 'ICT (UTC+7)', iana: 'Asia/Bangkok' },
  VN: { tz: 'ICT (UTC+7)', iana: 'Asia/Ho_Chi_Minh' },
  JP: { tz: 'JST (UTC+9)', iana: 'Asia/Tokyo' },
  KR: { tz: 'KST (UTC+9)', iana: 'Asia/Seoul' },
  CN: { tz: 'CST (UTC+8)', iana: 'Asia/Shanghai' },
  HK: { tz: 'HKT (UTC+8)', iana: 'Asia/Hong_Kong' },
  TW: { tz: 'CST (UTC+8)', iana: 'Asia/Taipei' },
  IN: { tz: 'IST (UTC+5:30)', iana: 'Asia/Kolkata' },
  AU: { tz: 'AWST–AEST (UTC+8 s.d. +10)', iana: 'Australia/Sydney' },
  NZ: { tz: 'NZST (UTC+12)', iana: 'Pacific/Auckland' },
  GB: { tz: 'GMT / BST (UTC+0/+1)', iana: 'Europe/London' },
  NL: { tz: 'CET / CEST (UTC+1/+2)', iana: 'Europe/Amsterdam' },
  BE: { tz: 'CET / CEST (UTC+1/+2)', iana: 'Europe/Brussels' },
  DE: { tz: 'CET / CEST (UTC+1/+2)', iana: 'Europe/Berlin' },
  FR: { tz: 'CET / CEST (UTC+1/+2)', iana: 'Europe/Paris' },
  ES: { tz: 'CET / CEST (UTC+1/+2)', iana: 'Europe/Madrid' },
  IT: { tz: 'CET / CEST (UTC+1/+2)', iana: 'Europe/Rome' },
  SE: { tz: 'CET / CEST (UTC+1/+2)', iana: 'Europe/Stockholm' },
  UA: { tz: 'EET / EEST (UTC+2/+3)', iana: 'Europe/Kyiv' },
  RU: { tz: 'MSK+ (UTC+3 s.d. +12)', iana: 'Europe/Moscow' },
  US: { tz: 'EST–PST (UTC-5 s.d. -8)', iana: 'America/New_York' },
  CA: { tz: 'EST–PST (UTC-5 s.d. -8)', iana: 'America/Toronto' },
  BR: { tz: 'BRT (UTC-3)', iana: 'America/Sao_Paulo' },
  SA: { tz: 'AST (UTC+3)', iana: 'Asia/Riyadh' },
  AE: { tz: 'GST (UTC+4)', iana: 'Asia/Dubai' },
  NG: { tz: 'WAT (UTC+1)', iana: 'Africa/Lagos' },
};

const TYPE_LABELS: Record<NonNullable<NumberType>, string> = {
  MOBILE: 'Seluler (Mobile)',
  FIXED_LINE: 'Telepon Rumah / Kantor (PSTN)',
  FIXED_LINE_OR_MOBILE: 'Telepon Rumah / Seluler',
  TOLL_FREE: 'Bebas Pulsa (Toll-Free)',
  PREMIUM_RATE: 'Tarif Premium',
  SHARED_COST: 'Biaya Bersama',
  VOIP: 'VoIP / Virtual',
  PERSONAL_NUMBER: 'Nomor Personal',
  PAGER: 'Pager',
  UAN: 'Universal Access Number (UAN)',
  VOICEMAIL: 'Voicemail',
};

function getRegionName(iso: string | undefined): string {
  if (!iso) return 'Tidak diketahui';
  try {
    const dn = new Intl.DisplayNames(['id', 'en'], { type: 'region' });
    return dn.of(iso.toUpperCase()) || iso.toUpperCase();
  } catch {
    return iso.toUpperCase();
  }
}

function formatCurrentLocalTime(iana: string): string {
  try {
    return new Intl.DateTimeFormat('id-ID', {
      timeZone: iana,
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: 'short',
      hour12: false,
    }).format(new Date());
  } catch {
    return '-';
  }
}

function normalizeRawPhoneInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('+')) {
    return '+' + trimmed.slice(1).replace(/\D/g, '');
  }
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) return '+' + digits.slice(2);
  if (digits.startsWith('0')) return '+62' + digits.slice(1);
  if (digits.startsWith('62') && digits.length >= 9) return '+' + digits;
  if (digits.startsWith('8') && digits.length >= 9 && digits.length <= 13) return '+62' + digits;
  return '+' + digits;
}

export function lookupPhoneMetadata(rawInput: string, defaultCountry: CountryCode = 'ID'): PhoneLookupResult {
  const normalized = normalizeRawPhoneInput(rawInput);
  if (!normalized || normalized.replace(/\D/g, '').length < 6) {
    throw new Error('Format nomor tidak valid. Contoh: .lacak 081234567890 atau .lacak +6281234567890');
  }

  let parsed = parsePhoneNumberFromString(normalized, defaultCountry);
  if (!parsed) {
    // Retry with raw trimmed string (handles national formats for ID)
    parsed = parsePhoneNumberFromString(rawInput.trim(), defaultCountry);
  }
  if (!parsed) {
    throw new Error('Nomor telepon tidak dapat dikenali oleh numbering plan internasional.');
  }

  const digits = parsed.number.replace(/\D/g, '');
  const iso = parsed.country || null;
  const countryName = getRegionName(iso || undefined);
  const dialCode = `+${parsed.countryCallingCode}`;
  const rawType = parsed.getType();
  const lineType = rawType ? TYPE_LABELS[rawType] || rawType : 'Tidak terklasifikasi';

  let carrier = 'Tidak tersedia secara publik';
  let carrierNote: string | null = null;
  let regionEstimate = countryName;
  let tzInfo = (iso && COUNTRY_TZ_MAP[iso]) || { tz: 'Sesuai zona negara', iana: 'UTC' };

  if (iso === 'ID') {
    const natDigits = parsed.formatNational().replace(/\D/g, '');
    const prefix4 = natDigits.slice(0, 4);
    const mobileMatch = ID_MOBILE_PREFIXES.find((entry) => entry.prefixes.includes(prefix4));
    if (mobileMatch) {
      carrier = mobileMatch.carrier;
      carrierNote = 'Berdasarkan prefix resmi HLR Indonesia (bisa berbeda jika migrasi/MNP).';
      regionEstimate = 'Indonesia (nomor seluler bersifat nasional, bukan lokasi tetap)';
    } else if (rawType === 'FIXED_LINE' || natDigits.startsWith('0')) {
      const areaMatch = ID_AREA_CODES.sort((a, b) => b.code.length - a.code.length).find((a) =>
        natDigits.startsWith(a.code),
      );
      if (areaMatch) {
        carrier = 'Telkom / PSTN Lokal';
        regionEstimate = `${areaMatch.region} (kode area ${areaMatch.code})`;
        tzInfo = { tz: areaMatch.tz, iana: areaMatch.iana };
      } else {
        regionEstimate = 'Indonesia (area kode telepon lokal)';
      }
    }
  }

  return {
    rawInput: rawInput.trim(),
    digits,
    isValid: parsed.isValid(),
    isPossible: parsed.isPossible(),
    countryCode: iso,
    countryName,
    dialCode,
    e164: parsed.number,
    international: parsed.formatInternational(),
    national: parsed.formatNational(),
    rfc3966: parsed.getURI(),
    lineType,
    carrier,
    carrierNote,
    regionEstimate,
    timezone: tzInfo.tz,
    localTimeHint: formatCurrentLocalTime(tzInfo.iana),
    quickLinks: {
      whatsapp: `https://wa.me/${digits}`,
      telegram: `https://t.me/+${digits}`,
      tel: `tel:+${digits}`,
    },
    privacyNote:
      'Lokasi GPS/BTS real-time dan akun pribadi pihak ketiga (Google/IG/FB/TikTok) tidak tersedia secara publik dan tidak dapat dilacak dari nomor telepon demi privasi.',
  };
}

export function formatPhoneLookupBody(info: PhoneLookupResult): string {
  return [
    '┌─❖ *METADATA NOMOR TELEPON*',
    `│ Nomor E.164 : *${info.e164}*`,
    `│ Internasional: ${info.international}`,
    `│ Nasional     : ${info.national}`,
    `│ Status       : ${info.isValid ? 'Valid (Resmi)' : info.isPossible ? 'Kemungkinan Valid' : 'Tidak Valid'}`,
    `│ Jenis Nomor  : ${info.lineType}`,
    `│ Negara       : *${info.countryName}* (${info.countryCode || '?'} · ${info.dialCode})`,
    `│ Operator     : *${info.carrier}*`,
    ...(info.carrierNote ? [`│ Catatan Op.  : ${info.carrierNote}`] : []),
    '├─────────────────────',
    '│ *WILAYAH & ZONA WAKTU*',
    `│ Estimasi Area: ${info.regionEstimate}`,
    `│ Zona Waktu   : ${info.timezone}`,
    `│ Waktu Lokal  : ${info.localTimeHint}`,
    '├─────────────────────',
    '│ *TAUTAN KONTAK PUBLIK*',
    `│ WhatsApp : ${info.quickLinks.whatsapp}`,
    `│ Telegram : ${info.quickLinks.telegram}`,
    `│ Telepon  : ${info.quickLinks.tel}`,
    '├─────────────────────',
    `│ Info Privasi: ${info.privacyNote}`,
    '└─────────────────────',
  ].join('\n');
}
