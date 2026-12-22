import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { resolveFfmpegPath } from '../audio/ffmpeg.js';
import { injectWhatsappStickerExif } from '../media/sticker.js';
import { validateExternalDownloadUrl } from '../security/authMiddleware.js';

const execFileAsync = promisify(execFile);
const WORK_DIR = '/tmp/baxdev-media';

function ensureWorkDir(): void {
  if (!fs.existsSync(WORK_DIR)) {
    fs.mkdirSync(WORK_DIR, { recursive: true });
  }
}

function escapeXml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const paragraphs = text.replace(/\r/g, '').split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      if (lines.length < maxLines) lines.push('');
      continue;
    }
    let cur = '';
    for (const word of words) {
      if (word.length > maxCharsPerLine) {
        if (cur) {
          lines.push(cur);
          cur = '';
          if (lines.length >= maxLines) break;
        }
        let rest = word;
        while (rest.length > maxCharsPerLine && lines.length < maxLines) {
          lines.push(rest.slice(0, maxCharsPerLine));
          rest = rest.slice(maxCharsPerLine);
        }
        cur = rest;
        continue;
      }
      const next = cur ? `${cur} ${word}` : word;
      if (next.length <= maxCharsPerLine) {
        cur = next;
      } else {
        lines.push(cur);
        cur = word;
        if (lines.length >= maxLines) break;
      }
    }
    if (cur && lines.length < maxLines) {
      lines.push(cur);
    }
    if (lines.length >= maxLines) break;
  }

  return lines.slice(0, maxLines);
}

function pickRandom<T>(arr: readonly T[]): T {
  return arr[crypto.randomInt(0, arr.length)];
}

function stableHashInt(seed: string, mod: number): number {
  const digest = crypto.createHash('sha256').update(seed).digest();
  return digest.readUInt32BE(0) % mod;
}

function makeMeterBar(percent: number): string {
  const filled = Math.round(Math.max(0, Math.min(100, percent)) / 10);
  return `${'█'.repeat(filled)}${'░'.repeat(10 - filled)}`;
}

function getJakartaDayKey(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

// ============================================================
// TEXT TRANSFORMERS LUCU
// ============================================================

export function transformAlayText(input: string): string {
  const map: Record<string, string> = {
    a: '4',
    A: '4',
    e: '3',
    E: '3',
    i: '1',
    I: '1',
    o: '0',
    O: '0',
    s: '5',
    S: '5',
    g: '9',
    G: '6',
    t: '7',
    T: '7',
    b: '8',
    B: '8',
  };
  let out = '';
  let idx = 0;
  for (const ch of input) {
    if (map[ch] && idx % 2 === 1) {
      out += map[ch];
    } else if (/[a-zA-Z]/.test(ch)) {
      out += idx % 2 === 0 ? ch.toUpperCase() : ch.toLowerCase();
    } else {
      out += ch;
    }
    idx += 1;
  }
  return out;
}

export function transformHalahText(input: string, vowel = 'i'): string {
  const targetLow = ['a', 'i', 'u', 'e', 'o'].includes(vowel.toLowerCase())
    ? vowel.toLowerCase()
    : 'i';
  const targetUp = targetLow.toUpperCase();
  return input
    .replace(/[aiueo]/g, targetLow)
    .replace(/[AIUEO]/g, targetUp);
}

export function transformReverseText(input: string): string {
  return Array.from(input).reverse().join('');
}

export function transformSpongebobText(input: string): string {
  let toggle = false;
  let out = '';
  for (const ch of input) {
    if (/[a-zA-Z]/.test(ch)) {
      out += toggle ? ch.toUpperCase() : ch.toLowerCase();
      toggle = !toggle;
    } else {
      out += ch;
    }
  }
  return out;
}

export function transformEmojifyText(input: string): string {
  const pool = ['😂', '🔥', '💀', '🗿', '✨', '🤡', '💅', '😎', '🤪', '🫶', '⚡', '👀', '🤣', '🎉'];
  const words = input.trim().split(/\s+/).filter(Boolean);
  return words.map((w) => `${w} ${pickRandom(pool)}`).join(' ');
}

// ============================================================
// CURATED + LIVE JOKES, GOMBAL, PANTUN, ROAST, TOD, GALAU
// ============================================================

const INDO_JOKES: string[] = [
  'Kenapa kalau kita naik motor pas hujan suka nunduk? Soalnya kalau mendongak nanti dikira minum air hujan.',
  'Sate apa yang paling bikin deg-degan? Sate-ruhan sama orang tua pacar.',
  'Kenapa nyamuk bunyinya ngiiiing? Karena kalau bunyinya brrrum nanti dikira Ninja 250.',
  'Ikan apa yang matanya banyak banget? Ikan teri sekilo.',
  'Hewan apa yang paling santai? Kasuari — karena kalau ditanya selalu jawab "kalem aja, ari kamu kumaha?".',
  'Kenapa zombie kalau nyerang bareng-bareng? Soalnya kalau sendirian namanya zomblo.',
  'Kopi apa yang paling pahit? Kopi-kir dia sayang, ternyata cuma gabut.',
  'Apa bedanya kamu sama modem? Modem koneksinya putus nyambung, kamu mutusin nggak nyambung-nyambung.',
  'Sayur apa yang jago nyanyi? Kolplay.',
  'Kenapa ayam kalau berkokok matanya merem? Karena sudah hafal liriknya!',
  'Buah apa yang selalu bikin was-was? Buahaya.',
  'Bola apa yang mirip kucing? Bola-emon (Doraemon).',
  'Makanan apa yang paling nggak sabaran? Mie instan, soalnya baru direbus udah ditungguin.',
  'Kenapa kulkas nggak pernah ketawa? Soalnya dingin banget orangnya.',
  'Huruf apa yang paling kedinginan? Huruf B, karena ada di tengah-tengah AC.',
  'Gajah terbang kelihatan apanya? Kelihatan bohongnya!',
  'Kota apa yang isinya bapak-bapak semua? Purwa-daddy.',
  'Sepatu apa yang cocok dipakai buat masak? Sepatu-la.',
  'Kenapa kalender nggak pernah panjang umur? Karena umurnya selalu dihitung hari.',
  'Pemain bola yang beratnya cuma 3 kilo? Bambang Tabung Gas.',
];

const GOMBALS: string[] = [
  'Kamu tau nggak kenapa WiFi kalau deket kamu sinyalnya penuh? Soalnya hatiku otomatis connect ke kamu.',
  'Jangan lama-lama ngeliatin aku, nanti kamu jatuh cinta lagi… eh tapi kalau jatuh beneran, aku siap tangkep kok.',
  'Aku nggak butuh GPS lagi, soalnya arah hidupku udah selalu nunjuk ke kamu.',
  'Kamu itu kayak kopi pagi—bikin melek, bikin candu, dan bikin hari-hariku nggak lengkap kalau nggak ada kamu.',
  'Aku bukan fotografer handal, tapi aku bisa memotret masa depan kita berdua dengan jelas.',
  'Kamis itu manis kalau sambil liat senyum kamu yang bikin hati nggak pernah gerimis.',
  'Kalau disuruh milih antara harta atau kamu, aku pilih kamu. Soalnya harta bisa dicari, tapi kamu cuma satu di bumi.',
  'Boleh minta foto kamu nggak? Mau aku tunjukin ke temenku kalau bidadari itu beneran ada.',
  'Jangan capek-capek ya, soalnya lari-lari di pikiranku seharian pasti bikin kamu lelah.',
  'Aku rela jadi baterai HP kamu, biar selalu kamu pegang dan nggak pernah kamu lepas.',
  'Kamu tau nggak bedanya jam 12 malam sama kamu? Kalau jam 12 malam bikin ngantuk, kalau kamu bikin kangen terus.',
  'Kalau mencintaimu itu salah, yaudah biar aku nggak usah bener selamanya.',
];

const PANTUNS: string[] = [
  'Jalan-jalan ke pasar baru,\nJangan lupa membeli duku.\nKalau hati sedang rindu,\nChat aja aku tiap waktu.',
  'Minum es teh di pinggir kali,\nPakai gelas berisi selasih.\nKerja keras boleh sekali,\nTapi jangan lupa istirahat ya bestie.',
  'Beli bakso di ujung jalan,\nTambahin sambal biar terasa.\nJangan kebanyakan begadang malam,\nNanti paginya ngantuk di kelas/kerja.',
  'Ke warung beli kerupuk,\nMakannya bareng sambal terasi.\nDompet boleh aja lagi tipis menumpuk,\nYang penting gaya tetap nomor satu di hati.',
  'Burung perkutut burung merpati,\nTerbang tinggi di awan biru.\nSenyum manis pengobat hati,\nBikin lupa tagihan yang menunggu.',
  'Naik delman ke kota Tua,\nMampir sebentar membeli jamu.\nCintaku padamu takkan mendua,\nKecuali kamu lupa balas chatku.',
  'Ikan lele berenang santai,\nMasuk ke ember bareng kepiting.\nHidup ini jangan terlalu panik woi,\nTarik napas dulu baru lanjut scrolling.',
  'Pergi memancing dapatnya lele,\nDigoreng garing pakai mentega.\nGajian masih lama ya le,\nSabar dulu makan mie instan aja.',
];

const ROASTS: string[] = [
  '{target}, kamu tuh rajin banget… rajin nunda kerjaan sampe deadline nangis di pojokan.',
  'Energy {target} hari ini kayak baterai 3%: masih nyala sih, tapi nggak tau gunanya apa.',
  '{target}, kalau overthinking itu cabang olahraga Olimpiade, kamu udah borong 5 medali emas.',
  'Jangan sedih {target}, kamu nggak jelek kok… cuma kamera HP sekarang aja yang terlalu jujur.',
  '{target}, gaya tidur jam 3 pagi kamu itu keren, sayang jam 7 paginya langsung kayak zombie.',
  'Kalau HP {target} bisa ngomong, pasti dia bilang: "Tolong charge aku, jangan cuma scroll TikTok jam 2 pagi."',
  '{target}, rencana diet kamu itu konsisten banget: selalu mulai besok sejak tahun lalu.',
  'Salut sama {target}, saldo tinggal kenangan tapi keranjang belanja onlinenya masih penuh harapan.',
  '{target} tuh orangnya ramah banget, saking ramahnya chat yang udah dibaca cuma dibalas dalam hati.',
  'Katanya {target} lagi sibuk… padahal sibuk rebahan sambil mikir mau makan apa.',
];

const TRUTHS: string[] = [
  'Siapa orang terakhir yang bikin kamu senyum-senyum sendiri pas baca chat-nya?',
  'Pernah nggak pura-pura tidur biar nggak usah balas chat seseorang? Ceritain!',
  'Apa hal paling memalukan yang pernah kamu lakuin di tempat umum?',
  'Aplikasi apa yang paling sering kamu buka tapi sebenarnya nggak penting?',
  'Pernah stalk akun mantan atau gebetan pakai second account? Ngaku!',
  'Kalau bisa hapus 1 kebiasaan buruk kamu sekarang juga, apa yang mau kamu hapus?',
  'Berapa lama rekor paling lama kamu nggak mandi pas libur?',
  'Siapa di grup ini yang menurutmu paling sering ghosting atau slow respon?',
  'Apa kebohongan paling receh yang pernah kamu bilang ke teman atau orang tua?',
  'Pernah naksir sama teman sendiri tapi diem aja sampe sekarang?',
];

const DARES: string[] = [
  'Kirim Voice Note nyanyi reff lagu favoritmu selama 10 detik di chat ini!',
  'Ketik "Aku sebenarnya kangen kalian semua 🥺" di status atau grup tanpa konteks selama 5 menit!',
  'Ganti nama tampilan / bio kamu jadi "Tukang Tidur Profesional" selama 1 jam!',
  'Chat salah satu kontak acak bilang "Makasih ya buat hari ini" terus screenshot reaksinya!',
  'Kirim stiker paling aneh/aib yang ada di koleksimu sekarang!',
  'Tulis pujian 2 kalimat buat orang yang jawab tepat di atas pesanmu!',
  'Gunakan huruf kapital semua (CAPS LOCK) di 5 pesan berikutnya di grup ini!',
  'Kirim emoji 🤡 ke 3 chat terakhir kamu lalu kabur!',
  'Ceritakan satu fakta kocak tentang dirimu dengan gaya bahasa super baku!',
  'Tag 1 orang di grup ini dan kasih gombalan paling maut versi kamu!',
];

const GALAU_LINES: string[] = [
  'Kita sempat sedekat nadi, sebelum akhirnya asing hanya karena salah paham yang nggak pernah dibicarakan.',
  'Yang paling nyakitin bukan perpisahannya, tapi kenangan yang masih muter terus padahal orangnya udah biasa aja.',
  'Lucu ya, dulu dia yang paling sering bilang "jangan pergi", sekarang dia yang paling cepat menghilang.',
  'Nggak semua yang bertahan itu kuat, kadang cuma belum tau cara ikhlas aja.',
  'Aku kira kita lagi nulis cerita yang sama, ternyata aku cuma figuran di bab kamu.',
  'Capek ya nungguin notif dari orang yang bahkan nggak kepikiran buat ngechat duluan.',
  'Kadang bukan nggak mau move on, cuma hati masih nyangkut di versi dia yang dulu.',
  'Semoga suatu hari nanti, aku bisa inget nama kamu tanpa ngerasa sesak lagi.',
];

const MOTIVASI_ABSURD: string[] = [
  'Tetap semangat bekerja, ingat cicilan dan keinginan jajan kamu nggak bisa dibayar pakai kata "hehe".',
  'Jangan menyerah hanya karena hari ini berat—besok juga masih berat, jadi mending ngopi dulu.',
  'Kalau orang lain bisa sukses, kamu juga bisa… tapi kalau lagi ngantuk, tidur dulu juga nggak apa-apa.',
  'Hidup itu kayak main game susah: kalau belum menang, berarti belum ketemu tutorialnya aja.',
  'Jangan bandingkan hidupmu dengan orang lain di sosmed. Mereka aja ngedit foto 40 menit sebelum upload.',
  'Mulailah hari dengan senyuman. Kalau belum sanggup senyum, minimal cuci muka biar nggak keliatan baru bangun.',
  'Kesuksesan butuh proses, sama kayak mie instan yang tetep butuh 3 menit buat matang.',
  'Uang memang nggak dibawa mati, tapi kalau nggak punya uang berasa setengah mati.',
];

export async function getRandomJoke(): Promise<{ text: string; source: string }> {
  // 50% try Indonesian live joke API, fallback cleanly to curated Indo jokes
  if (crypto.randomInt(0, 10) < 4) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch('https://candaan-api.vercel.app/api/text/random', {
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));
      if (res.ok) {
        const json = (await res.json()) as { status?: number; data?: string };
        if (json?.data && typeof json.data === 'string' && json.data.trim().length > 8) {
          return { text: json.data.trim(), source: 'Candaan API' };
        }
      }
    } catch {
      // fallback to local curated jokes
    }
  }
  return { text: pickRandom(INDO_JOKES), source: 'Koleksi Receh' };
}

export function getRandomGombal(targetName?: string): string {
  const line = pickRandom(GOMBALS);
  return targetName ? `💘 Untuk *${targetName}*:\n_${line}_` : `💘 _${line}_`;
}

export function getRandomPantun(): string {
  return pickRandom(PANTUNS);
}

export function getRandomRoast(targetName: string): string {
  const clean = targetName.trim() || 'Kamu';
  return pickRandom(ROASTS).replace(/\{target\}/g, `*${clean}*`);
}

export function getRandomTruthOrDare(type: 'truth' | 'dare'): string {
  return type === 'truth' ? pickRandom(TRUTHS) : pickRandom(DARES);
}

export function getRandomGalau(): string {
  return pickRandom(GALAU_LINES);
}

export function getRandomMotivasiAbsurd(): string {
  return pickRandom(MOTIVASI_ABSURD);
}

// ============================================================
// METERAN, KHODAM & RAMALAN KOCAK
// ============================================================

const KHODAM_POOL: Array<{ khodam: string; element: string; desc: string }> = [
  { khodam: 'Kulkas 2 Pintu', element: 'Es Batu Abadi', desc: 'Dingin ke orang asing, tapi penuh camilan pas tengah malam.' },
  { khodam: 'Kucing Oren Pemilik Bumi', element: 'Kekacauan Murni', desc: 'Aura preman komplek, hobi bikin panik tapi tetap disayang.' },
  { khodam: 'Sendal Jepit Putus', element: 'Kesabaran Tipis', desc: 'Sering diinjak kehidupan tapi selalu siap dipakai jalan lagi.' },
  { khodam: 'Tuyul Magang', element: 'Diskon 99%', desc: 'Jago cari promo gratis ongkir jam 12 malam.' },
  { khodam: 'Harimau Sariawan', element: 'Mengaum Pelan', desc: 'Tampangnya sangar pas baru bangun, aslinya minta dimanja.' },
  { khodam: 'Nasi Goreng Gila', element: 'Karbohidrat Malam', desc: 'Selalu muncul membawa kebahagiaan jam 11 malam.' },
  { khodam: 'Cicak Keselek Nyamuk', element: 'Refleks Kilat', desc: 'Cepat tanggap kalau dengar gosip baru di grup.' },
  { khodam: 'Charger Kendor', element: 'Listrik Putus-Nyambung', desc: 'Mood-nya naik turun, harus diganjal bantal biar stabil.' },
  { khodam: 'Rawa Rontek Versi Hemat', element: 'Anti Deadline', desc: 'Kerjaan numpuk segudang tapi tetap santai ngopi.' },
  { khodam: 'Kipas Angin No. 3', element: 'Angin Topan', desc: 'Bikin rambut acak-acakan tapi menenangkan suasana panas.' },
  { khodam: 'Laba-Laba Sunda', element: 'Jaring Gosip', desc: 'Diam di sudut ruangan tapi tau semua informasi terkini.' },
  { khodam: 'Martabak Telor Bebek', element: 'Lemak Bahagia', desc: 'Kehadirannya selalu dinanti di malam minggu.' },
  { khodam: 'Biawak Berdasi', element: 'Elegan Liar', desc: 'Outfit rapi di luar, isi otak tetap random.' },
  { khodam: 'Printer Macet', element: 'Tinta Habis', desc: 'Pas lagi dibutuhin banget malah ngambek nggak mau jalan.' },
  { khodam: 'Sate Taichan Pedas', element: 'Api Sambal', desc: 'Omongannya pedes tapi bikin nagih.' },
  { khodam: 'Kerupuk Kaleng Melempem', element: 'Bunyi Kres', desc: 'Kelihatan lemah tapi tetap dicari pas makan soto.' },
  { khodam: 'Bebek Sawah VIP', element: 'Suara Kwek', desc: 'Jalannya santai, hobinya jalan bareng rombongan.' },
  { khodam: 'Macan Kemayoran', element: 'Wibawa RT', desc: 'Dihormati di tongkrongan, ditakuti tukang parkir.' },
];

export function checkKhodam(name: string): {
  name: string;
  khodam: string;
  element: string;
  power: number;
  desc: string;
} {
  const cleanName = name.trim() || 'Kamu';
  const seed = `${cleanName.toLowerCase()}::${getJakartaDayKey()}::khodam`;
  const idx = stableHashInt(seed, KHODAM_POOL.length);
  const picked = KHODAM_POOL[idx];
  const power = 45 + stableHashInt(`${seed}:pwr`, 56); // 45..100
  return {
    name: cleanName,
    khodam: picked.khodam,
    element: picked.element,
    power,
    desc: picked.desc,
  };
}

export function checkJodoh(name1: string, name2: string): {
  name1: string;
  name2: string;
  percent: number;
  bar: string;
  status: string;
  advice: string;
} {
  const a = name1.trim() || 'Kamu';
  const b = name2.trim() || 'Dia';
  const sorted = [a.toLowerCase(), b.toLowerCase()].sort().join('&');
  const percent = stableHashInt(`${sorted}::jodoh`, 101);
  let status = 'Cuma Teman Mabar';
  let advice = 'Mending sahabatan aja biar awet sampai tua.';
  if (percent >= 88) {
    status = 'Jodoh Dunia Akhirat 💍';
    advice = 'Udah tinggal siapin gedung & katering prasmanan!';
  } else if (percent >= 70) {
    status = 'Cocok Banget! 💖';
    advice = 'Tinggal kurang kode-kode halus dikit langsung jadian.';
  } else if (percent >= 50) {
    status = 'Lumayan Berpotensi 🌤️';
    advice = 'Perlu sering diajak jajan seblak atau ngopi bareng.';
  } else if (percent >= 30) {
    status = 'Butuh Perjuangan Ekstra 😅';
    advice = 'Jangan lupa bales chat-nya cepet dikit ya bestie.';
  }
  return {
    name1: a,
    name2: b,
    percent,
    bar: makeMeterBar(percent),
    status,
    advice,
  };
}

export type TraitMeterKind =
  | 'ganteng'
  | 'cantik'
  | 'bucin'
  | 'wibu'
  | 'gabut'
  | 'pintar'
  | 'alay'
  | 'sabar'
  | 'hoki';

const TRAIT_META: Record<TraitMeterKind, { label: string; emoji: string; high: string; mid: string; low: string }> = {
  ganteng: {
    label: 'Kadar Kegantengan',
    emoji: '😎',
    high: 'Merusak standar ketampanan nasional, hati-hati banyak yang naksir!',
    mid: 'Cakep maksimal kalau pencahayaan lagi mendukung.',
    low: 'Yang penting manisnya nggak luntur dan dompet tetap tebal!',
  },
  cantik: {
    label: 'Kadar Kecantikan',
    emoji: '✨',
    high: 'Bidadari aja sampai minder liat pesona kamu hari ini!',
    mid: 'Manisnya pas, bikin orang betah ngobrol lama.',
    low: 'Inner beauty kamu lagi bersinar terang kok hari ini!',
  },
  bucin: {
    label: 'Level Kebucinan',
    emoji: '💘',
    high: 'Darurat nasional! HP bunyi 0.2 detik langsung dibales.',
    mid: 'Masih aman, paling cuma senyum-senyum liat story dia.',
    low: 'Hati sekuat baja, fokus cari cuan dulu!',
  },
  wibu: {
    label: 'Kadar Wibu',
    emoji: '🌸',
    high: 'Udah bau bawang, koleksi waifu/husbando segudang!',
    mid: 'Penikmat anime musiman yang masih suka keluar rumah.',
    low: 'Normies sejati, paling banter tau Naruto doang.',
  },
  gabut: {
    label: 'Tingkat Kegabutan',
    emoji: '🛋️',
    high: 'Gabut akut! Sampai ngechat bot jam segini buat hiburan.',
    mid: 'Gabut santai, lagi cari tontonan atau mabar ringan.',
    low: 'Produktif banget hari ini, lanjutkan bos!',
  },
  pintar: {
    label: 'Skor Kepintaran',
    emoji: '🧠',
    high: 'IQ melebihi kalkulator ilmiah, cocok jadi konsultan hidup!',
    mid: 'Cerdas praktis, paling pinter kalau soal cari alasan.',
    low: 'Otak lagi butuh asupan mie rebus sama tidur siang.',
  },
  alay: {
    label: 'Tingkat Kealayan',
    emoji: '🤪',
    high: '4Ku 54y4n9 k4Mu 53l4m4ny4!! (Alay stadium akhir)',
    mid: 'Kadang masih keceplosan bikin status galau tengah malam.',
    low: 'Elegan dan super kalem, anti alay club.',
  },
  sabar: {
    label: 'Stok Kesabaran',
    emoji: '🧘',
    high: 'Sabarnya seluas samudra, cocok jadi admin grup keluarga.',
    mid: 'Sabar selagi nggak disenggol pas lagi lapar.',
    low: 'Sumbu pendek nih! Hati-hati kalau lagi di jalan macet.',
  },
  hoki: {
    label: 'Tingkat Keberuntungan',
    emoji: '🍀',
    high: 'Hoki dewa hari ini! Cocok buat gacha atau ikut undian!',
    mid: 'Lumayan hoki, minimal nggak kehujanan pas keluar.',
    low: 'Lagi diuji kesabarannya, jangan gacha dulu hari ini!',
  },
};

export function checkTraitMeter(kind: TraitMeterKind, name: string): {
  label: string;
  emoji: string;
  name: string;
  percent: number;
  bar: string;
  verdict: string;
} {
  const cleanName = name.trim() || 'Kamu';
  const seed = `${cleanName.toLowerCase()}::${getJakartaDayKey()}::${kind}`;
  const percent = stableHashInt(seed, 101);
  const meta = TRAIT_META[kind];
  const verdict = percent >= 75 ? meta.high : percent >= 40 ? meta.mid : meta.low;
  return {
    label: meta.label,
    emoji: meta.emoji,
    name: cleanName,
    percent,
    bar: makeMeterBar(percent),
    verdict,
  };
}

export function answerKapankah(question: string): string {
  const replies = [
    'Besok pagi kalau kamu nggak ketiduran lagi.',
    '3 hari lagi, pas banget setelah kamu traktir es teh manis.',
    'Minggu depan, tunggu sinyal alam semesta dan saldo masuk.',
    'Sebentar lagi! Kurang lebih 2 bulan 14 hari 5 jam.',
    'Pas musim hujan reda dan tukang bakso lewat depan rumah.',
    'Tahun depan kalau kamu mulai gerak dari sekarang!',
    'Hari Jumat sore, waktu yang paling penuh berkah.',
    'Mungkin nanti malam pas kamu lagi nggak mikirin itu.',
    'Kalau kata ramalan bintang: tunggu tanggal gajian tiba.',
    'Nggak lama lagi, sabar aja sambil ngemil gorengan.',
  ];
  return `⏳ *Pertanyaan:* ${question}\n🔮 *Ramalan Waktu:* ${pickRandom(replies)}`;
}

export function answerApakah(question: string): string {
  const replies = [
    '✅ Ya, 100% pasti banget!',
    '👍 Sepertinya iya, gas aja!',
    '🤔 Mungkin iya, mungkin enggak… coba lempar koin (.cf)!',
    '🫠 Kayaknya agak berat bestie, pikirin lagi deh.',
    '❌ Mustahil banget sih ini menurut radar bot.',
    '🌟 Peluangnya besar kalau kamu niat!',
    '🙈 Tanya hati kecilmu sendiri ya, aku cuma bot.',
    '🔥 Yakin banget! Gas tanpa ragu!',
    '☕ Mending ngopi dulu sebelum mutusin.',
    '💯 Jelas iya, nggak perlu diragukan!',
  ];
  return `🎱 *Pertanyaan:* ${question}\n💬 *Jawaban Bola Ajaib:* ${pickRandom(replies)}`;
}

export function rateAnything(subject: string): { score: number; stars: string; comment: string } {
  const clean = subject.trim() || 'Ini';
  const score = stableHashInt(`${clean.toLowerCase()}::rate`, 101);
  const starCount = Math.max(1, Math.min(5, Math.ceil(score / 20)));
  const stars = `${'⭐'.repeat(starCount)}${'☆'.repeat(5 - starCount)}`;
  let comment = 'Biasa aja sih, standar nasional.';
  if (score >= 90) comment = 'Masterpiece! Layak masuk museum keajaiban dunia!';
  else if (score >= 70) comment = 'Keren parah! Udah di atas rata-rata banget!';
  else if (score >= 45) comment = 'Lumayan lah, masih bisa dinikmati sambil nyemil.';
  else if (score >= 20) comment = 'Agak meragukan, tapi tetap kita hargai usahanya.';
  else comment = 'Waduh, mending coba lagi lain waktu deh 😅';
  return { score, stars, comment };
}

const GACHA_POOL: Array<{
  rarity: string;
  title: string;
  role: string;
  power: string;
  weakness: string;
}> = [
  { rarity: '🌈 MYTHIC', title: 'Kaisar Kucing Oren', role: 'Penguasa Komplek', power: 'Tatapan Maut Minta Whiskas', weakness: 'Suara Sapu Lidi' },
  { rarity: '🌟 LEGENDARY', title: 'Barista Kopi Kenangan', role: 'Alkemis Kafein', power: 'Menyembuhkan Ngantuk 100%', weakness: 'Tanggal Tua' },
  { rarity: '💎 SSR', title: 'Pendekar Rebahan', role: 'Tank Kasur', power: 'Tidur Siang 6 Jam Nonstop', weakness: 'Alarm Jam 6 Pagi' },
  { rarity: '💎 SSR', title: 'Sniper Promo Ongkir', role: 'Pemburu Diskon', power: 'Checkout 0.01 Detik', weakness: 'Notifikasi Saldo Kurang' },
  { rarity: '🟣 EPIC', title: 'Tukang Parkir Gaib', role: 'Stealth Assassin', power: 'Muncul Saat Motor Mau Mundur', weakness: 'Uang Pecahan 100rb' },
  { rarity: '🟣 EPIC', title: 'Chef Indomie Telor', role: 'Support Kuliner', power: 'Bikin Kenyang Jam 2 Pagi', weakness: 'Gas Habis' },
  { rarity: '🔵 RARE', title: 'Admin Grup Keluarga', role: 'Diplomat Sabar', power: 'Mengirim Gambar Bunga Pagi', weakness: 'Berita Hoax' },
  { rarity: '⚪ COMMON', title: 'Pejuang WiFi Gratis', role: 'Scout Warkop', power: 'Deteksi Password Otomatis', weakness: 'Kuota Sekarat' },
];

export function gachaCharacter(): {
  rarity: string;
  title: string;
  role: string;
  power: string;
  weakness: string;
} {
  return pickRandom(GACHA_POOL);
}

// ============================================================
// LIVE RANDOM MEME, ANIMAL & ANIME SFW FETCHERS
// ============================================================

async function safeFetchJson<T>(url: string, timeoutMs = 8000): Promise<T> {
  const safeUrl = validateExternalDownloadUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(safeUrl, {
      signal: controller.signal,
      headers: {
        accept: 'application/json',
        'user-agent': 'BAXDEV-Bot/2.0',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function safeFetchImageBuf(url: string, timeoutMs = 12000): Promise<Buffer> {
  const safeUrl = validateExternalDownloadUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(safeUrl, {
      signal: controller.signal,
      headers: {
        accept: 'image/*,*/*',
        'user-agent': 'BAXDEV-Bot/2.0',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ctype = (res.headers.get('content-type') || '').toLowerCase();
    if (!ctype.startsWith('image/')) {
      throw new Error(`Invalid image content-type: ${ctype}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 512 || buf.length > 10 * 1024 * 1024) {
      throw new Error('Image size out of bounds');
    }
    // Normalize non-GIF images (e.g. WebP) to PNG/JPEG so WA/TG sendImage always succeeds
    if (ctype.includes('webp')) {
      return sharp(buf).png().toBuffer();
    }
    return buf;
  } finally {
    clearTimeout(timer);
  }
}

export async function renderFallbackMemeCard(headline: string, punchline: string): Promise<Buffer> {
  const topLines = wrapLines(headline, 26, 3);
  const botLines = wrapLines(punchline, 26, 4);

  const svg = Buffer.from(
    `<svg width="720" height="540" viewBox="0 0 720 540" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#0f172a"/>
          <stop offset="100%" stop-color="#1e1b4b"/>
        </linearGradient>
      </defs>
      <rect width="720" height="540" fill="url(#bg)"/>
      <rect x="28" y="28" width="664" height="484" rx="24" fill="#111827" stroke="#8cfe00" stroke-width="3"/>
      <text x="360" y="78" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="22" fill="#8cfe00">MEME HARIAN BAXDEV</text>
      ${topLines
        .map(
          (l, i) =>
            `<text x="360" y="${145 + i * 42}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="30" fill="#f8fafc">${escapeXml(l)}</text>`,
        )
        .join('\n')}
      <line x1="90" y1="280" x2="630" y2="280" stroke="#334155" stroke-width="2" stroke-dasharray="8 8"/>
      ${botLines
        .map(
          (l, i) =>
            `<text x="360" y="${340 + i * 40}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="27" fill="#cbd5e1">${escapeXml(l)}</text>`,
        )
        .join('\n')}
      <text x="360" y="490" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="16" fill="#64748b">BAXDEV BOT · Hiburan</text>
    </svg>`,
    'utf8',
  );
  return sharp(svg).png().toBuffer();
}

export async function fetchRandomMeme(): Promise<{
  title: string;
  subreddit: string;
  imageBuffer: Buffer;
  isFallback: boolean;
}> {
  const subreddits = ['indonesia', 'memes', 'me_irl', 'wholesomememes'];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const sub = pickRandom(subreddits);
      const data = await safeFetchJson<{
        title?: string;
        subreddit?: string;
        url?: string;
        nsfw?: boolean;
        spoiler?: boolean;
      }>(`https://meme-api.com/gimme/${sub}`, 7000);
      if (data?.url && !data.nsfw && !data.url.toLowerCase().endsWith('.gif')) {
        const imageBuffer = await safeFetchImageBuf(data.url, 10000);
        return {
          title: (data.title || 'Random Meme').slice(0, 140),
          subreddit: data.subreddit || sub,
          imageBuffer,
          isFallback: false,
        };
      }
    } catch {
      // try next or fallback
    }
  }

  const joke = pickRandom(INDO_JOKES);
  const splitIdx = joke.indexOf('?');
  const headline = splitIdx > 0 ? joke.slice(0, splitIdx + 1) : 'Mood Hari Ini:';
  const punchline = splitIdx > 0 ? joke.slice(splitIdx + 1).trim() : joke;
  const imageBuffer = await renderFallbackMemeCard(headline, punchline);
  return {
    title: 'Meme Receh Nusantara',
    subreddit: 'baxdev',
    imageBuffer,
    isFallback: true,
  };
}

export async function fetchRandomAnimalPhoto(
  kind: 'kucing' | 'anjing',
): Promise<{ buffer: Buffer; caption: string }> {
  if (kind === 'kucing') {
    const arr = await safeFetchJson<Array<{ url?: string }>>(
      'https://api.thecatapi.com/v1/images/search',
      8000,
    );
    const imgUrl = arr?.[0]?.url;
    if (!imgUrl) throw new Error('Gagal mengambil gambar kucing.');
    const buffer = await safeFetchImageBuf(imgUrl);
    return { buffer, caption: '🐱 Meow! Kucing gemoy hadir buat menyegarkan harimu.' };
  }

  const json = await safeFetchJson<{ status?: string; message?: string }>(
    'https://dog.ceo/api/breeds/image/random',
    8000,
  );
  if (!json?.message) throw new Error('Gagal mengambil gambar anjing.');
  const buffer = await safeFetchImageBuf(json.message);
  return { buffer, caption: '🐶 Woof! Anjing lucu siap menemani scroll-mu.' };
}

export async function fetchRandomAnimeSfw(
  kind: 'waifu' | 'neko',
): Promise<{ buffer: Buffer; caption: string }> {
  const json = await safeFetchJson<{ url?: string }>(
    `https://api.waifu.pics/sfw/${kind}`,
    8000,
  );
  if (!json?.url) throw new Error('Gagal mengambil gambar anime.');
  const buffer = await safeFetchImageBuf(json.url);
  return {
    buffer,
    caption: kind === 'neko' ? '😺 Random Neko SFW untukmu!' : '🌸 Random Waifu SFW untukmu!',
  };
}

// ============================================================
// SHARP VISUAL GENERATORS: BUKU TULIS, SERTIFIKAT, KTP, TTP/ATTP
// ============================================================

export async function renderTulisBukuPng(text: string): Promise<Buffer> {
  const clean = text.trim();
  if (!clean) throw new Error('Masukkan teks yang mau ditulis di buku!');

  const lines = wrapLines(clean, 36, 18);
  const width = 800;
  const height = 1000;
  const topMargin = 140;
  const rowGap = 44;

  const horizontalLines = Array.from({ length: 19 }, (_, idx) => {
    const y = topMargin + idx * rowGap;
    return `<line x1="40" y1="${y}" x2="760" y2="${y}" stroke="#93c5fd" stroke-width="1.5"/>`;
  }).join('\n');

  const holes = Array.from({ length: 11 }, (_, idx) => {
    const cy = 90 + idx * 84;
    return `<circle cx="38" cy="${cy}" r="11" fill="#cbd5e1" stroke="#94a3b8" stroke-width="1.5"/>`;
  }).join('\n');

  const textEls = lines
    .map((line, idx) => {
      const y = topMargin + idx * rowGap - 10;
      return `<text x="115" y="${y}" font-family="DejaVu Sans, Arial, sans-serif" font-size="25" font-style="italic" fill="#1e293b">${escapeXml(line)}</text>`;
    })
    .join('\n');

  const dateLabel = new Date().toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });

  const svg = Buffer.from(
    `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${width}" height="${height}" fill="#fefce8"/>
      <rect x="0" y="0" width="70" height="${height}" fill="#fef9c3"/>
      <line x1="95" y1="0" x2="95" y2="${height}" stroke="#f87171" stroke-width="2.5"/>
      <line x1="101" y1="0" x2="101" y2="${height}" stroke="#fca5a5" stroke-width="1"/>
      ${horizontalLines}
      ${holes}
      <text x="115" y="96" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="700" fill="#475569">Tanggal: ${escapeXml(dateLabel)}</text>
      ${textEls}
      <text x="${width - 28}" y="${height - 22}" text-anchor="end" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="3" fill="#64748b" opacity="0.45">BAXDEV</text>
    </svg>`,
    'utf8',
  );

  return sharp(svg).png().toBuffer();
}

export async function renderSertifikatLucuPng(
  recipientName: string,
  title = 'JUARA 1 OVERTHINKING NASIONAL',
  reason = 'Atas dedikasi luar biasa melamun, menatap langit-langit kamar, dan menunda tidur demi hal-hal random.',
): Promise<Buffer> {
  const cleanName = recipientName.trim().slice(0, 32) || 'Warga Santai';
  const cleanTitle = title.trim().toUpperCase().slice(0, 48) || 'JUARA 1 GABUT SEDUNIA';
  const reasonLines = wrapLines(reason.trim(), 54, 3);
  const dateStr = new Date().toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });

  const svg = Buffer.from(
    `<svg width="1024" height="720" viewBox="0 0 1024 720" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="paper" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#fffbeb"/>
          <stop offset="100%" stop-color="#fef3c7"/>
        </linearGradient>
      </defs>
      <rect width="1024" height="720" fill="url(#paper)"/>
      <rect x="24" y="24" width="976" height="672" fill="none" stroke="#b45309" stroke-width="8"/>
      <rect x="40" y="40" width="944" height="640" fill="none" stroke="#d97706" stroke-width="2" stroke-dasharray="10 6"/>

      <text x="512" y="108" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="22" letter-spacing="4" fill="#92400e">BAXDEV ACADEMY OF RANDOMNESS</text>
      <text x="512" y="168" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="52" fill="#78350f">SERTIFIKAT PENGHARGAAN</text>
      <line x1="250" y1="192" x2="774" y2="192" stroke="#d97706" stroke-width="3"/>

      <text x="512" y="248" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" fill="#57534e">Diberikan secara resmi dan penuh canda kepada:</text>
      <text x="512" y="324" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="48" fill="#1c1917">${escapeXml(cleanName)}</text>
      <line x1="220" y1="342" x2="804" y2="342" stroke="#a8a29e" stroke-width="2"/>

      <text x="512" y="396" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="28" fill="#b45309">${escapeXml(cleanTitle)}</text>

      ${reasonLines
        .map(
          (l, i) =>
            `<text x="512" y="${448 + i * 32}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="21" fill="#44403c">${escapeXml(l)}</text>`,
        )
        .join('\n')}

      <circle cx="170" cy="575" r="56" fill="#d97706" stroke="#78350f" stroke-width="4"/>
      <circle cx="170" cy="575" r="44" fill="none" stroke="#fef3c7" stroke-width="2" stroke-dasharray="4 3"/>
      <text x="170" y="570" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="16" fill="#fffbeb">RESMI</text>
      <text x="170" y="592" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="15" fill="#fffbeb">VALID 100%</text>

      <text x="820" y="545" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="17" fill="#57534e">${escapeXml(dateStr)}</text>
      <text x="820" y="595" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-style="italic" font-weight="700" font-size="24" fill="#1c1917">Ketua Perkumpulan Gabut</text>
      <line x1="680" y1="610" x2="950" y2="610" stroke="#78350f" stroke-width="2"/>
      <text x="820" y="635" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="16" fill="#78350f">BAXDEV BOT OFFICIAL</text>
    </svg>`,
    'utf8',
  );

  return sharp(svg).png().toBuffer();
}

export async function renderKtpGabutPng(params: {
  nama: string;
  kota?: string;
  pekerjaan?: string;
  status?: string;
  hobi?: string;
}): Promise<Buffer> {
  const nama = (params.nama || 'WARGA SANTAI').trim().toUpperCase().slice(0, 28);
  const kota = (params.kota || 'KONOHA SELATAN').trim().toUpperCase().slice(0, 24);
  const kerja = (params.pekerjaan || 'REBHAHAN PROFESIONAL').trim().toUpperCase().slice(0, 26);
  const status = (params.status || 'MENUNGGU CHAT DIA').trim().toUpperCase().slice(0, 26);
  const hobi = (params.hobi || 'SCROLL HP SAMPAI SUBUH').trim().toUpperCase().slice(0, 26);
  const nik = `3174${String(stableHashInt(nama, 899999999) + 100000000)}001`;
  const initial = (nama.replace(/[^A-Z0-9]/g, '').charAt(0) || 'W').toUpperCase();

  const svg = Buffer.from(
    `<svg width="960" height="580" viewBox="0 0 960 580" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="ktp" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#bae6fd"/>
          <stop offset="50%" stop-color="#e0f2fe"/>
          <stop offset="100%" stop-color="#7dd3fc"/>
        </linearGradient>
      </defs>
      <rect width="960" height="580" rx="28" fill="url(#ktp)" stroke="#0369a1" stroke-width="4"/>
      <rect x="0" y="0" width="960" height="92" rx="28" fill="#0284c7"/>
      <rect x="0" y="60" width="960" height="32" fill="#0284c7"/>
      <text x="480" y="42" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="24" fill="#ffffff">REPUBLIK GABUT NUSANTARA</text>
      <text x="480" y="75" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="20" fill="#e0f2fe">KARTU TANDA GABUT · ${escapeXml(kota)}</text>

      <text x="48" y="138" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="26" fill="#0c4a6e">NIG : ${escapeXml(nik)}</text>

      <text x="48" y="192" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="20" fill="#1e293b">Nama</text>
      <text x="230" y="192" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="22" fill="#0f172a">: ${escapeXml(nama)}</text>

      <text x="48" y="242" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="20" fill="#1e293b">Asal Kota</text>
      <text x="230" y="242" font-family="DejaVu Sans, Arial, sans-serif" font-size="21" fill="#0f172a">: ${escapeXml(kota)}</text>

      <text x="48" y="292" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="20" fill="#1e293b">Profesi</text>
      <text x="230" y="292" font-family="DejaVu Sans, Arial, sans-serif" font-size="21" fill="#0f172a">: ${escapeXml(kerja)}</text>

      <text x="48" y="342" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="20" fill="#1e293b">Status</text>
      <text x="230" y="342" font-family="DejaVu Sans, Arial, sans-serif" font-size="21" fill="#0f172a">: ${escapeXml(status)}</text>

      <text x="48" y="392" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="20" fill="#1e293b">Keahlian</text>
      <text x="230" y="392" font-family="DejaVu Sans, Arial, sans-serif" font-size="21" fill="#0f172a">: ${escapeXml(hobi)}</text>

      <text x="48" y="442" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="20" fill="#1e293b">Berlaku</text>
      <text x="230" y="442" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="21" fill="#b91c1c">: SEUMUR HIDUP (SELAMA MASIH GABUT)</text>

      <rect x="690" y="135" width="220" height="270" rx="16" fill="#dc2626" stroke="#0369a1" stroke-width="4"/>
      <circle cx="800" cy="235" r="56" fill="#fef2f2" opacity="0.92"/>
      <text x="800" y="255" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="60" fill="#b91c1c">${escapeXml(initial)}</text>
      <text x="800" y="368" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="18" fill="#ffffff">FOTO RESMI</text>

      <text x="800" y="458" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="16" fill="#0c4a6e">Disahkan Oleh:</text>
      <text x="800" y="492" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-style="italic" font-weight="700" font-size="22" fill="#0f172a">BAXDEV BOT</text>
    </svg>`,
    'utf8',
  );

  return sharp(svg).png().toBuffer();
}

function buildTextStickerSvg(text: string, fillHex: string, strokeHex = '#000000'): Buffer {
  const lines = wrapLines(text.trim(), 13, 5);
  const maxLen = Math.max(...lines.map((l) => l.length), 1);
  const fontSize = maxLen <= 5 ? 92 : maxLen <= 9 ? 68 : maxLen <= 12 ? 54 : 44;
  const lineHeight = fontSize + 14;
  const totalH = lines.length * lineHeight;
  const startY = Math.round((512 - totalH) / 2 + fontSize * 0.82);

  const textEls = lines
    .map(
      (l, i) =>
        `<text x="256" y="${startY + i * lineHeight}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="900" font-size="${fontSize}" fill="${fillHex}" stroke="${strokeHex}" stroke-width="10" paint-order="stroke" stroke-linejoin="round">${escapeXml(l)}</text>`,
    )
    .join('\n');

  return Buffer.from(
    `<svg width="512" height="512" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg">${textEls}</svg>`,
    'utf8',
  );
}

export async function createTtpStickerBuffer(text: string): Promise<Buffer> {
  const clean = text.trim();
  if (!clean) throw new Error('Masukkan teks untuk stiker .ttp!');
  const svg = buildTextStickerSvg(clean, '#ffffff', '#000000');
  const webp = await sharp({
    create: { width: 512, height: 512, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([{ input: svg, top: 0, left: 0 }])
    .webp({ quality: 92 })
    .toBuffer();
  return injectWhatsappStickerExif(webp, 'baxdev ttp', 'baxdev bot');
}

export async function createAttpStickerBuffer(text: string): Promise<Buffer> {
  const clean = text.trim();
  if (!clean) throw new Error('Masukkan teks untuk stiker animasi .attp!');

  const palette = ['#ff3b30', '#ff9500', '#ffd60a', '#34c759', '#00c7be', '#0a84ff', '#bf5af2', '#ff2d55'];
  ensureWorkDir();
  const id = crypto.randomUUID();
  const frameDir = path.join(WORK_DIR, `attp_${id}`);
  const outWebp = path.join(WORK_DIR, `attp_${id}.webp`);

  try {
    fs.mkdirSync(frameDir, { recursive: true });
    for (let i = 0; i < palette.length; i += 1) {
      const svg = buildTextStickerSvg(clean, palette[i], '#000000');
      const png = await sharp({
        create: { width: 512, height: 512, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
      })
        .composite([{ input: svg, top: 0, left: 0 }])
        .png()
        .toBuffer();
      fs.writeFileSync(path.join(frameDir, `f_${String(i).padStart(2, '0')}.png`), png);
    }

    await execFileAsync(
      resolveFfmpegPath(),
      [
        '-y',
        '-framerate',
        '7',
        '-i',
        path.join(frameDir, 'f_%02d.png'),
        '-vcodec',
        'libwebp',
        '-lossless',
        '0',
        '-q:v',
        '75',
        '-loop',
        '0',
        '-an',
        '-vsync',
        '0',
        '-pix_fmt',
        'yuva420p',
        outWebp,
      ],
      { timeout: 30_000 },
    );

    if (!fs.existsSync(outWebp)) {
      throw new Error('Gagal merender stiker animasi ATTP.');
    }
    const webpBuf = fs.readFileSync(outWebp);
    return injectWhatsappStickerExif(webpBuf, 'baxdev attp', 'baxdev bot');
  } finally {
    try {
      if (fs.existsSync(outWebp)) fs.unlinkSync(outWebp);
      if (fs.existsSync(frameDir)) fs.rmSync(frameDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup
    }
  }
}
