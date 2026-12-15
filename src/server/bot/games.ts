import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getJakartaDateKey, normalizeWaPhone } from '../database/store.js';
import { getStoreDirPath } from '../security/encryption.js';

const GAMES_DB_FILE = path.join(getStoreDirPath(), 'games-data.json');
const STARTER_COINS = 500;
const QUIZ_TTL_MS = 3 * 60_000;
const PVP_TTL_MS = 5 * 60_000;

export interface PlayerGameProfile {
  id: string;
  name: string;
  coins: number;
  wins: number;
  losses: number;
  gamesPlayed: number;
  streak: number;
  bestStreak: number;
  lastDailyKey?: string;
  dailyStreak: number;
  updatedAt: number;
}

interface PersistedGamesDb {
  players: Record<string, PlayerGameProfile>;
}

const DEFAULT_DB: PersistedGamesDb = { players: {} };
let cachedDb: PersistedGamesDb | null = null;
let saveTimer: NodeJS.Timeout | null = null;

function loadDb(): PersistedGamesDb {
  if (cachedDb) return cachedDb;
  try {
    if (fs.existsSync(GAMES_DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(GAMES_DB_FILE, 'utf8')) as PersistedGamesDb;
      if (parsed && typeof parsed.players === 'object') {
        cachedDb = parsed;
        return cachedDb;
      }
    }
  } catch {
    // ignore corrupted games file
  }
  cachedDb = { ...DEFAULT_DB, players: {} };
  return cachedDb;
}

function scheduleSaveDb(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const db = loadDb();
      fs.mkdirSync(path.dirname(GAMES_DB_FILE), { recursive: true });
      const tmp = `${GAMES_DB_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(db), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, GAMES_DB_FILE);
    } catch {
      // ignore write error
    }
  }, 500);
  if (typeof saveTimer.unref === 'function') saveTimer.unref();
}

export function getOrCreatePlayer(userId: string, displayName?: string): PlayerGameProfile {
  const db = loadDb();
  const key = normalizeWaPhone(userId) || userId;
  let profile = db.players[key];
  if (!profile) {
    profile = {
      id: key,
      name: displayName || key,
      coins: STARTER_COINS,
      wins: 0,
      losses: 0,
      gamesPlayed: 0,
      streak: 0,
      bestStreak: 0,
      dailyStreak: 0,
      updatedAt: Date.now(),
    };
    db.players[key] = profile;
    scheduleSaveDb();
  } else if (displayName && displayName !== profile.name) {
    profile.name = displayName;
    profile.updatedAt = Date.now();
    scheduleSaveDb();
  }
  return profile;
}

function adjustPlayerCoins(
  userId: string,
  displayName: string | undefined,
  deltaCoins: number,
  result?: 'win' | 'loss' | 'draw',
): PlayerGameProfile {
  const p = getOrCreatePlayer(userId, displayName);
  p.coins = Math.max(0, Math.round(p.coins + deltaCoins));
  if (result === 'win') {
    p.wins += 1;
    p.gamesPlayed += 1;
    p.streak += 1;
    if (p.streak > p.bestStreak) p.bestStreak = p.streak;
  } else if (result === 'loss') {
    p.losses += 1;
    p.gamesPlayed += 1;
    p.streak = 0;
  } else if (result === 'draw') {
    p.gamesPlayed += 1;
  }
  p.updatedAt = Date.now();
  scheduleSaveDb();
  return p;
}

export function claimDailyCoins(
  userId: string,
  displayName?: string,
): { claimed: boolean; reward: number; profile: PlayerGameProfile } {
  const p = getOrCreatePlayer(userId, displayName);
  const today = getJakartaDateKey();
  if (p.lastDailyKey === today) {
    return { claimed: false, reward: 0, profile: p };
  }
  // Check yesterday in Asia/Jakarta
  const yesterdayDate = new Date(Date.now() - 86_400_000);
  const yesterdayKey = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(yesterdayDate);

  p.dailyStreak = p.lastDailyKey === yesterdayKey ? p.dailyStreak + 1 : 1;
  p.lastDailyKey = today;
  const bonus = Math.min(500, (p.dailyStreak - 1) * 50);
  const reward = 250 + bonus;
  p.coins += reward;
  p.updatedAt = Date.now();
  scheduleSaveDb();
  return { claimed: true, reward, profile: p };
}

export function transferPlayerCoins(
  fromId: string,
  fromName: string | undefined,
  toId: string,
  amount: number,
): { ok: boolean; error?: string; sender: PlayerGameProfile; receiver?: PlayerGameProfile } {
  const sender = getOrCreatePlayer(fromId, fromName);
  const targetKey = normalizeWaPhone(toId) || toId;
  if (!targetKey || targetKey === sender.id) {
    return { ok: false, error: 'Target penerima tidak valid.', sender };
  }
  const cleanAmount = Math.floor(amount);
  if (!Number.isFinite(cleanAmount) || cleanAmount < 10) {
    return { ok: false, error: 'Minimal transfer adalah 10 Koin.', sender };
  }
  if (sender.coins < cleanAmount) {
    return { ok: false, error: `Saldo tidak cukup (${sender.coins} Koin).`, sender };
  }
  const receiver = getOrCreatePlayer(targetKey);
  sender.coins -= cleanAmount;
  receiver.coins += cleanAmount;
  sender.updatedAt = Date.now();
  receiver.updatedAt = Date.now();
  scheduleSaveDb();
  return { ok: true, sender, receiver };
}

export function getLeaderboard(limit = 10): PlayerGameProfile[] {
  const db = loadDb();
  return Object.values(db.players)
    .sort((a, b) => b.coins - a.coins || b.wins - a.wins)
    .slice(0, limit);
}

function normalizeAnswer(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildHintMask(answer: string, revealRatio = 0.35): string {
  const chars = [...answer];
  const letterIndices = chars
    .map((c, idx) => (/[a-z0-9]/i.test(c) ? idx : -1))
    .filter((i) => i >= 0);
  const revealCount = Math.max(1, Math.floor(letterIndices.length * revealRatio));
  const revealed = new Set<number>();
  if (letterIndices.length > 0) revealed.add(letterIndices[0]);
  while (revealed.size < revealCount && revealed.size < letterIndices.length) {
    const pick = letterIndices[crypto.randomInt(letterIndices.length)];
    revealed.add(pick);
  }
  return chars
    .map((c, idx) => {
      if (c === ' ') return '  ';
      if (!/[a-z0-9]/i.test(c)) return c;
      return revealed.has(idx) ? c.toUpperCase() : '_';
    })
    .join(' ');
}

function shuffleWord(word: string): string {
  const parts = word.split(' ');
  const scrambled = parts.map((part) => {
    const letters = [...part.toUpperCase()];
    if (letters.length <= 2) return letters.join('-');
    for (let attempt = 0; attempt < 6; attempt += 1) {
      for (let i = letters.length - 1; i > 0; i -= 1) {
        const j = crypto.randomInt(i + 1);
        [letters[i], letters[j]] = [letters[j], letters[i]];
      }
      if (letters.join('') !== part.toUpperCase()) break;
    }
    return letters.join(' ');
  });
  return scrambled.join('   /   ');
}

// ---------- CURATED DATASETS ----------

const SUSUN_KATA_POOL: Array<{ word: string; clue: string }> = [
  { word: 'KOMPUTER', clue: 'Perangkat elektronik pengolah data' },
  { word: 'MATAHARI', clue: 'Pusat tata surya yang bersinar terang' },
  { word: 'NUSANTARA', clue: 'Sebutan wilayah kepulauan Indonesia' },
  { word: 'PERPUSTAKAAN', clue: 'Tempat membaca dan meminjam buku' },
  { word: 'ASTRONOT', clue: 'Penjelajah luar angkasa' },
  { word: 'PELANGI', clue: 'Lengkungan warna-warni setelah hujan' },
  { word: 'HARIMAU', clue: 'Kucing besar loreng pemangsa' },
  { word: 'BINTANG', clue: 'Benda langit yang memancarkan cahaya sendiri' },
  { word: 'PENGADILAN', clue: 'Tempat memutus perkara hukum' },
  { word: 'KUPU KUPU', clue: 'Serangga bersayap indah dari kepompong' },
  { word: 'KEDOKTERAN', clue: 'Ilmu tentang kesehatan dan penyembuhan' },
  { word: 'TEKNOLOGI', clue: 'Penerapan ilmu pengetahuan untuk kemudahan manusia' },
  { word: 'GELOMBANG', clue: 'Gerakan naik turun air laut' },
  { word: 'KAMERA', clue: 'Alat untuk memotret gambar' },
  { word: 'TELEVISI', clue: 'Media siaran gambar dan suara' },
  { word: 'KENDARAAN', clue: 'Alat transportasi darat, laut, atau udara' },
  { word: 'SANDIWARA', clue: 'Pertunjukan drama atau akting' },
  { word: 'ANGKLUNG', clue: 'Alat musik bambu khas Jawa Barat' },
  { word: 'RENDANG', clue: 'Masakan daging pedas bersantan asal Minangkabau' },
  { word: 'BOROBUDUR', clue: 'Candi Buddha terbesar di Indonesia' },
  { word: 'PESAWAT', clue: 'Transportasi udara bersayap' },
  { word: 'MINERAL', clue: 'Zat anorganik alami pembentuk batuan' },
  { word: 'ALGORITMA', clue: 'Urutan langkah logis pemecahan masalah' },
  { word: 'SATELIT', clue: 'Benda yang mengorbit planet' },
  { word: 'KAKTUS', clue: 'Tumbuhan berduri khas gurun pasir' },
  { word: 'MONUMEN', clue: 'Bangunan peringatan bersejarah' },
  { word: 'SAMUDRA', clue: 'Lautan yang sangat luas' },
  { word: 'BIOLOGI', clue: 'Ilmu tentang makhluk hidup' },
  { word: 'MUSYAWARAH', clue: 'Berdiskusi bersama untuk mencapai mufakat' },
  { word: 'KALKULATOR', clue: 'Alat hitung matematika' },
];

const TEBAK_KATA_POOL: Array<{ clue: string; answer: string }> = [
  { clue: 'Aku punya jarum tapi tidak bisa menjahit, aku punya angka tapi tidak bisa berhitung. Siapa aku?', answer: 'JAM' },
  { clue: 'Semakin diisi semakin ringan. Benda apa aku?', answer: 'BALON' },
  { clue: 'Aku selalu datang tapi tidak pernah tiba hari ini. Siapa aku?', answer: 'BESOK' },
  { clue: 'Aku punya kota tapi tak berpenghuni, punya sungai tapi tak berair, punya jalan tapi tak berkendara. Aku adalah...', answer: 'PETA' },
  { clue: 'Jika aku jatuh aku tidak pecah, tapi jika kamu menyebut namaku, aku hilang. Apakah aku?', answer: 'KEHENINGAN' },
  { clue: 'Semakin banyak kamu mengambilnya, semakin besar ukurannya. Apakah aku?', answer: 'LUBANG' },
  { clue: 'Benda ini milikmu sendiri, tapi orang lain jauh lebih sering menggunakannya daripada kamu.', answer: 'NAMA' },
  { clue: 'Aku punya gigi sangat banyak, tapi tidak pernah menggigit.', answer: 'SISIR' },
  { clue: 'Aku naik ketika hujan turun. Siapakah aku?', answer: 'PAYUNG' },
  { clue: 'Di depan kamu bisa melihatku, saat gelap aku menghilang tanpa jejak.', answer: 'BAYANGAN' },
  { clue: 'Buah yang bijinya berada di luar kulitnya.', answer: 'STROBERI' },
  { clue: 'Hewan laut bertinta yang memiliki tiga jantung.', answer: 'GURITA' },
  { clue: 'Planet di tata surya yang terkenal dengan cincin esnya yang megah.', answer: 'SATURNUS' },
  { clue: 'Logam yang berbentuk cair pada suhu ruangan.', answer: 'RAKSA' },
  { clue: 'Ibu kota Provinsi Jawa Tengah.', answer: 'SEMARANG' },
  { clue: 'Gunung tertinggi di Pulau Jawa.', answer: 'SEMERU' },
  { clue: 'Alat optik untuk melihat benda yang sangat kecil seperti bakteri.', answer: 'MIKROSKOP' },
  { clue: 'Bahasa pemrograman yang logonya berupa ular piton.', answer: 'PYTHON' },
  { clue: 'Benua terdingin di muka bumi.', answer: 'ANTARTIKA' },
  { clue: 'Vitamin yang banyak didapat dari sinar matahari pagi.', answer: 'VITAMIN D' },
];

const CAK_LONTONG_POOL: Array<{ question: string; answer: string; reason: string }> = [
  { question: 'Matahari tenggelam di sebelah...', answer: 'GAWAT', reason: 'Kalau matahari tenggelam beneran kan gawat semua!' },
  { question: 'Indonesia merdeka pada tanggal...', answer: 'LIBUR', reason: 'Setiap 17 Agustus pasti tanggal merah alias libur nasional.' },
  { question: 'Sebelum menyebrang jalan kita harus melihat...', answer: 'SEPATU', reason: 'Jangan sampai nyeker atau tali sepatunya lepas pas nyebrang.' },
  { question: 'Orang yang biasanya memotong rambut orang lain disebut...', answer: 'RAMBUT', reason: 'Yang dipotong ya rambut, bukan orangnya!' },
  { question: 'Kalau ada kebakaran orang menelepon...', answer: 'HALO', reason: 'Setiap mengangkat atau menelepon kan pasti bilang "Halo" dulu.' },
  { question: 'Benda apa yang kalau dipotong malah semakin panjang?', answer: 'CELANA', reason: 'Salah, jawabannya: Jalanan macet? Bukan! Jawabannya JEMBATAN? Eh—di kuis Cak Lontong: KATA! Enggak, JALAN? Bukan, CELANA kalau jadi pendek namanya celana pendek, ini: ANTREAN kalau dipotong jadi panjang! Jawaban resmi Cak Lontong: PARIT / JALAN. Tunggu, paling pas: KUPON? Bukan, jawaban kocak: CELANA!' },
  { question: 'Apa yang dilakukan sebelum tidur agar tidak digigit nyamuk?', answer: 'MEREM', reason: 'Kalau merem bukan berarti nyamuk hilang, tapi kamu gak lihat nyamuknya.' },
  { question: 'Motor yang bannya bocor biasanya di...', answer: 'DORONG', reason: 'Mana ada ban bocor langsung terbang, pasti didorong dulu ke tambal ban.' },
  { question: 'Hewan yang paling sering bangun kesiangan?', answer: 'AYAM', reason: 'Kalau ayam gak bangun, siapa yang mau bangunin orang sekampung?' },
  { question: 'Pesawat terbang mendarat di...', answer: 'TANAH', reason: 'Mau bandara mana pun, roda pesawat tetap menyentuh tanah/aspal di bumi.' },
  { question: 'Di dalam kulkas ada gajah dan jerapah. Bagaimana cara memasukkan kuda?', answer: 'KELUARKAN', reason: 'Buka pintu kulkas, keluarkan gajah/jerapah, baru masukkan kudanya!' },
  { question: 'Bola apa yang tidak bisa ditendang?', answer: 'BOLA MATA', reason: 'Kalau ditendang masuk UGD bukan masuk gawang.' },
  { question: 'Ketika hujan turun kita tidak boleh...', answer: 'TERBANG', reason: 'Manusia kan memang gak punya sayap buat terbang.' },
  { question: 'Minuman apa yang selalu bikin ngantuk?', answer: 'SUSAH TIDUR', reason: 'Eh—maksudnya SUSU, eh jawaban Cak Lontong: KOPI ABIS (kalau habis ya tidur aja).' },
  { question: 'Lampu merah menyala tandanya kita harus...', answer: 'BERHENTI', reason: 'Patuhi rambu lalu lintas ya, jangan diterobos!' },
];

// Clean up question #6 so its reason & answer are 100% consistent
CAK_LONTONG_POOL[5] = {
  question: 'Gajah kalau naik becak terlihat apanya?', answer: 'BOHONGNYA', reason: 'Mana mungkin gajah muat naik becak, jelas bohongnya!',
};
CAK_LONTONG_POOL[13] = {
  question: 'Kenapa bebek goreng rasanya enak?', answer: 'KARENA ADA HURUF B', reason: 'Kalau enggak ada huruf B jadinya eek goreng!',
};

const TEBAK_BENDERA_POOL: Array<{ flag: string; answers: string[]; display: string }> = [
  { flag: '🇮🇩', answers: ['indonesia'], display: 'Indonesia' },
  { flag: '🇯🇵', answers: ['jepang', 'japan'], display: 'Jepang (Japan)' },
  { flag: '🇰🇷', answers: ['korea selatan', 'south korea', 'korea'], display: 'Korea Selatan' },
  { flag: '🇲🇾', answers: ['malaysia'], display: 'Malaysia' },
  { flag: '🇸🇬', answers: ['singapura', 'singapore'], display: 'Singapura' },
  { flag: '🇹🇭', answers: ['thailand', 'muangthai'], display: 'Thailand' },
  { flag: '🇻🇳', answers: ['vietnam'], display: 'Vietnam' },
  { flag: '🇵🇭', answers: ['filipina', 'philippines'], display: 'Filipina' },
  { flag: '🇺🇸', answers: ['amerika serikat', 'amerika', 'usa', 'united states'], display: 'Amerika Serikat (USA)' },
  { flag: '🇬🇧', answers: ['inggris', 'united kingdom', 'uk', 'britania raya'], display: 'Inggris (UK)' },
  { flag: '🇫🇷', answers: ['prancis', 'perancis', 'france'], display: 'Prancis' },
  { flag: '🇩🇪', answers: ['jerman', 'germany'], display: 'Jerman' },
  { flag: '🇮🇹', answers: ['italia', 'italy'], display: 'Italia' },
  { flag: '🇪🇸', answers: ['spanyol', 'spain'], display: 'Spanyol' },
  { flag: '🇵🇹', answers: ['portugal'], display: 'Portugal' },
  { flag: '🇳🇱', answers: ['belanda', 'netherlands', 'holland'], display: 'Belanda' },
  { flag: '🇧🇷', answers: ['brasil', 'brazil'], display: 'Brasil' },
  { flag: '🇦🇷', answers: ['argentina'], display: 'Argentina' },
  { flag: '🇲🇽', answers: ['meksiko', 'mexico'], display: 'Meksiko' },
  { flag: '🇨🇦', answers: ['kanada', 'canada'], display: 'Kanada' },
  { flag: '🇦🇺', answers: ['australia'], display: 'Australia' },
  { flag: '🇳🇿', answers: ['selandia baru', 'new zealand'], display: 'Selandia Baru' },
  { flag: '🇸🇦', answers: ['arab saudi', 'saudi arabia'], display: 'Arab Saudi' },
  { flag: '🇹🇷', answers: ['turki', 'turkey', 'turkiye'], display: 'Turki' },
  { flag: '🇵🇸', answers: ['palestina', 'palestine'], display: 'Palestina' },
  { flag: '🇪🇬', answers: ['mesir', 'egypt'], display: 'Mesir' },
  { flag: '🇮🇳', answers: ['india'], display: 'India' },
  { flag: '🇨🇳', answers: ['china', 'tiongkok', 'cina'], display: 'Tiongkok (China)' },
  { flag: '🇷🇺', answers: ['rusia', 'russia'], display: 'Rusia' },
  { flag: '🇨🇭', answers: ['swiss', 'switzerland'], display: 'Swiss' },
  { flag: '🇸🇪', answers: ['swedia', 'sweden'], display: 'Swedia' },
  { flag: '🇳🇴', answers: ['norwegia', 'norway'], display: 'Norwegia' },
  { flag: '🇩🇰', answers: ['denmark'], display: 'Denmark' },
  { flag: '🇫🇮', answers: ['finlandia', 'finland'], display: 'Finlandia' },
  { flag: '🇧🇪', answers: ['belgia', 'belgium'], display: 'Belgia' },
  { flag: '🇵🇱', answers: ['polandia', 'poland'], display: 'Polandia' },
  { flag: '🇬🇷', answers: ['yunani', 'greece'], display: 'Yunani' },
  { flag: '🇦🇪', answers: ['uni emirat arab', 'uae', 'emirat arab'], display: 'Uni Emirat Arab' },
  { flag: '🇶🇦', answers: ['qatar'], display: 'Qatar' },
  { flag: '🇲🇦', answers: ['maroko', 'morocco'], display: 'Maroko' },
  { flag: '🇿🇦', answers: ['afrika selatan', 'south africa'], display: 'Afrika Selatan' },
  { flag: '🇳🇬', answers: ['nigeria'], display: 'Nigeria' },
  { flag: '🇺🇦', answers: ['ukraina', 'ukraine'], display: 'Ukraina' },
  { flag: '🇦🇹', answers: ['austria'], display: 'Austria' },
  { flag: '🇮🇪', answers: ['irlandia', 'ireland'], display: 'Irlandia' },
  { flag: '🇹🇼', answers: ['taiwan'], display: 'Taiwan' },
  { flag: '🇧🇳', answers: ['brunei', 'brunei darussalam'], display: 'Brunei Darussalam' },
  { flag: '🇰🇭', answers: ['kamboja', 'cambodia'], display: 'Kamboja' },
];

const TEBAK_EMOJI_POOL: Array<{ emojis: string; answers: string[]; category: string }> = [
  { emojis: '🍜 + ⚽', answers: ['bakso', 'mie bakso'], category: 'Makanan' },
  { emojis: '🔥 + 🏔️', answers: ['gunung berapi', 'gunung meletus'], category: 'Alam' },
  { emojis: '🕷️ + 👨', answers: ['spiderman', 'spider man'], category: 'Film / Karakter' },
  { emojis: '🦇 + 👨', answers: ['batman', 'bat man'], category: 'Film / Karakter' },
  { emojis: '❄️ + 👸', answers: ['frozen', 'elsa'], category: 'Film' },
  { emojis: '☕ + 📖', answers: ['kafe', 'warkop', 'ngopi'], category: 'Tempat / Aktivitas' },
  { emojis: '🌞 + 🌻', answers: ['bunga matahari'], category: 'Tumbuhan' },
  { emojis: '🌊 + 🏄', answers: ['selancar', 'surfing'], category: 'Olahraga' },
  { emojis: '🍚 + 🍳', answers: ['nasi goreng', 'nasgor'], category: 'Makanan' },
  { emojis: '🐔 + 🔥', answers: ['ayam bakar', 'ayam panggang'], category: 'Makanan' },
  { emojis: '🐟 + 🍟', answers: ['fish and chips', 'ikan goreng'], category: 'Makanan' },
  { emojis: '📸 + ⭐', answers: ['paparazzi', 'artis', 'selebriti'], category: 'Profesi' },
  { emojis: '🏠 + 🏥', answers: ['rumah sakit'], category: 'Tempat' },
  { emojis: '🚌 + 🏫', answers: ['bus sekolah'], category: 'Transportasi' },
  { emojis: '⏰ + 💥', answers: ['bom waktu'], category: 'Istilah' },
  { emojis: '🌧️ + 🌈', answers: ['pelangi'], category: 'Alam' },
  { emojis: '🦁 + 👑', answers: ['lion king', 'raja singa'], category: 'Film' },
  { emojis: '🚀 + 🌙', answers: ['misi bulan', 'astronot', 'roket'], category: 'Luar Angkasa' },
  { emojis: '🎮 + 🏆', answers: ['esports', 'turnamen game', 'juara game'], category: 'Game' },
  { emojis: '🍌 + 🍫 + 🧀', answers: ['pisang keju coklat', 'piscok'], category: 'Makanan' },
];

const FAMILY100_POOL: Array<{ question: string; answers: string[] }> = [
  {
    question: 'Sebutkan makanan yang paling sering dibeli saat hujan!',
    answers: ['mie rebus', 'bakso', 'soto', 'gorengan', 'nasi goreng', 'seblak'],
  },
  {
    question: 'Apa yang paling sering dicari orang ketika bangun tidur?',
    answers: ['hp', 'jam', 'air minum', 'kacamata', 'kamar mandi', 'sandal'],
  },
  {
    question: 'Sebutkan benda yang wajib dibawa saat liburan!',
    answers: ['baju', 'hp', 'charger', 'uang', 'kamera', 'dompet'],
  },
  {
    question: 'Hal yang bikin seseorang terlambat masuk sekolah atau kerja?',
    answers: ['macet', 'kesiangan', 'hujan', 'ban bocor', 'lupa', 'makan'],
  },
  {
    question: 'Sebutkan aplikasi populer yang sering dibuka setiap hari!',
    answers: ['whatsapp', 'tiktok', 'instagram', 'youtube', 'roblox', 'spotify'],
  },
  {
    question: 'Minuman favorit yang dijual di kedai kopi atau pinggir jalan?',
    answers: ['es teh', 'kopi', 'boba', 'matcha', 'jus', 'es jeruk'],
  },
  {
    question: 'Sebutkan olahraga yang menggunakan bola!',
    answers: ['sepak bola', 'basket', 'voli', 'futsal', 'tenis', 'badminton'],
  },
  {
    question: 'Barang yang sering tertinggal di suatu tempat?',
    answers: ['kunci', 'payung', 'hp', 'dompet', 'charger', 'kacamata'],
  },
];

const HANGMAN_WORDS: Array<{ word: string; category: string }> = [
  { word: 'ALGORITMA', category: 'Teknologi' },
  { word: 'KOMUNIKASI', category: 'Umum' },
  { word: 'PERJALANAN', category: 'Aktivitas' },
  { word: 'GALAKSI', category: 'Astronomi' },
  { word: 'INDONESIA', category: 'Negara' },
  { word: 'JAVASCRIPT', category: 'Pemrograman' },
  { word: 'TELEGRAM', category: 'Aplikasi' },
  { word: 'WHATSAPP', category: 'Aplikasi' },
  { word: 'ROBLOX', category: 'Game' },
  { word: 'MATEMATIKA', category: 'Pelajaran' },
  { word: 'UNIVERSITAS', category: 'Pendidikan' },
  { word: 'KUALITAS', category: 'Umum' },
  { word: 'INTERNET', category: 'Teknologi' },
  { word: 'KREATIF', category: 'Sifat' },
  { word: 'SEMANGAT', category: 'Motivasi' },
  { word: 'PETUALANGAN', category: 'Game' },
];

const FALLBACK_TRIVIA: Array<{
  question: string;
  options: string[];
  correctIndex: number;
  category: string;
}> = [
  {
    question: 'Apa nama samudra terdalam dan terluas di Bumi?',
    options: ['Samudra Atlantik', 'Samudra Hindia', 'Samudra Pasifik', 'Samudra Arktik'],
    correctIndex: 2,
    category: 'Geografi',
  },
  {
    question: 'Unsur kimia dengan lambang "Au" adalah...',
    options: ['Perak', 'Emas', 'Aluminium', 'Argon'],
    correctIndex: 1,
    category: 'Kimia',
  },
  {
    question: 'Siapakah penemu bola lampu pijar komersial?',
    options: ['Nikola Tesla', 'Thomas Alva Edison', 'Albert Einstein', 'Isaac Newton'],
    correctIndex: 1,
    category: 'Sains',
  },
  {
    question: 'Berapa jumlah provinsi di Indonesia saat ini (sejak pemekaran Papua 2022)?',
    options: ['34', '36', '38', '39'],
    correctIndex: 2,
    category: 'Indonesia',
  },
  {
    question: 'Dalam komputer, 1 Kilobyte (KB biner / KiB) sama dengan berapa byte?',
    options: ['1000', '1024', '512', '2048'],
    correctIndex: 1,
    category: 'Teknologi',
  },
  {
    question: 'Kota mana yang dijuluki "Kota Hujan" di Indonesia?',
    options: ['Bandung', 'Bogor', 'Malang', 'Bukittinggi'],
    correctIndex: 1,
    category: 'Indonesia',
  },
];

// ---------- SESSION TYPES ----------

export interface ActiveQuizSession {
  kind:
    | 'susunkata'
    | 'tebakkata'
    | 'caklontong'
    | 'tekateki'
    | 'tebakbendera'
    | 'tebakemoji'
    | 'math'
    | 'trivia'
    | 'tebakangka';
  chatId: string;
  promptText: string;
  acceptedAnswers: string[];
  displayAnswer: string;
  extraExplanation?: string;
  reward: number;
  hintsUsed: number;
  createdAt: number;
  // Optional fields for tebakangka or trivia
  secretNumber?: number;
  attempts?: number;
  maxAttempts?: number;
  triviaOptions?: string[];
}

export interface ActiveFamily100Session {
  chatId: string;
  question: string;
  answers: Array<{ text: string; norm: string; foundBy?: string }>;
  createdAt: number;
}

export interface ActiveHangmanSession {
  chatId: string;
  word: string;
  category: string;
  guessed: Set<string>;
  wrongCount: number;
  maxWrong: number;
  createdAt: number;
}

export interface ActiveTttSession {
  chatId: string;
  playerX: string;
  playerO: string; // 'BOT' or phone/id
  playerXName: string;
  playerOName: string;
  board: Array<'' | 'X' | 'O'>;
  turn: 'X' | 'O';
  bet: number;
  createdAt: number;
}

export interface ActiveBlackjackSession {
  chatId: string;
  userId: string;
  userName: string;
  bet: number;
  deck: string[];
  playerHand: string[];
  dealerHand: string[];
  createdAt: number;
}

export interface PendingSuitDuel {
  chatId: string;
  challengerId: string;
  challengerName: string;
  challengerPick?: 'batu' | 'gunting' | 'kertas';
  targetId: string;
  targetPick?: 'batu' | 'gunting' | 'kertas';
  bet: number;
  createdAt: number;
}

const activeQuizzes = new Map<string, ActiveQuizSession>();
const activeFamily100 = new Map<string, ActiveFamily100Session>();
const activeHangmen = new Map<string, ActiveHangmanSession>();
const activeTtt = new Map<string, ActiveTttSession>();
const activeBlackjack = new Map<string, ActiveBlackjackSession>();
const pendingSuitDuels = new Map<string, PendingSuitDuel>();

function bjKey(chatId: string, userId: string): string {
  return `${chatId}|${normalizeWaPhone(userId) || userId}`;
}

function purgeExpiredSessions(): void {
  const now = Date.now();
  for (const [k, s] of activeQuizzes.entries()) {
    if (now - s.createdAt > QUIZ_TTL_MS) activeQuizzes.delete(k);
  }
  for (const [k, s] of activeFamily100.entries()) {
    if (now - s.createdAt > QUIZ_TTL_MS) activeFamily100.delete(k);
  }
  for (const [k, s] of activeHangmen.entries()) {
    if (now - s.createdAt > QUIZ_TTL_MS) activeHangmen.delete(k);
  }
  for (const [k, s] of activeTtt.entries()) {
    if (now - s.createdAt > PVP_TTL_MS) activeTtt.delete(k);
  }
  for (const [k, s] of activeBlackjack.entries()) {
    if (now - s.createdAt > PVP_TTL_MS) activeBlackjack.delete(k);
  }
  for (const [k, s] of pendingSuitDuels.entries()) {
    if (now - s.createdAt > PVP_TTL_MS) pendingSuitDuels.delete(k);
  }
}

export function canConsumePlainGameReply(
  chatId: string,
  userId: string,
  rawText: string,
): boolean {
  purgeExpiredSessions();
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.startsWith('.') || trimmed.startsWith('/')) return false;
  const lower = trimmed.toLowerCase();
  const normId = normalizeWaPhone(userId) || userId;

  const bj = activeBlackjack.get(bjKey(chatId, normId));
  if (bj && ['hit', 'stand', 'double'].includes(lower)) {
    return true;
  }

  const ttt = activeTtt.get(chatId);
  if (ttt && /^[1-9]$/.test(trimmed)) {
    const activePlayer = ttt.turn === 'X' ? ttt.playerX : ttt.playerO;
    if (activePlayer === normId) return true;
  }

  const duel = pendingSuitDuels.get(chatId);
  if (
    duel &&
    ['batu', 'gunting', 'kertas', 'rock', 'paper', 'scissors'].includes(lower) &&
    (duel.challengerId === normId || duel.targetId === normId)
  ) {
    return true;
  }

  const hm = activeHangmen.get(chatId);
  if (hm) {
    if (/^[a-z]$/i.test(trimmed)) return true;
    if (normalizeAnswer(trimmed) === normalizeAnswer(hm.word)) return true;
  }

  const f100 = activeFamily100.get(chatId);
  if (f100) {
    const norm = normalizeAnswer(trimmed);
    if (f100.answers.some((a) => !a.foundBy && a.norm === norm)) return true;
  }

  const quiz = activeQuizzes.get(chatId);
  if (quiz) {
    if (quiz.kind === 'tebakangka' && /^\d{1,3}$/.test(trimmed)) {
      const n = Number(trimmed);
      if (n >= 1 && n <= 100) return true;
    }
    if (quiz.kind === 'trivia' && /^[abcd]$/i.test(trimmed)) {
      return true;
    }
    if (quiz.kind === 'math' && /^-?\d+(\.\d+)?$/.test(trimmed)) {
      return true;
    }
    const norm = normalizeAnswer(trimmed);
    if (norm && quiz.acceptedAnswers.some((a) => a === norm)) {
      return true;
    }
  }

  return false;
}

// ---------- START QUIZ FUNCTIONS ----------

export function startSusunKata(chatId: string): ActiveQuizSession {
  const item = SUSUN_KATA_POOL[crypto.randomInt(SUSUN_KATA_POOL.length)];
  const scrambled = shuffleWord(item.word);
  const session: ActiveQuizSession = {
    kind: 'susunkata',
    chatId,
    promptText: [
      '🧩 *GAME SUSUN KATA*',
      `🔤 Huruf Acak: *${scrambled}*`,
      `💡 Petunjuk  : ${item.clue}`,
      '🎁 Hadiah    : *+120 Koin*',
      '_Ketik jawabannya langsung atau `.jawab <kata>` · `.hint` · `.nyerah`_',
    ].join('\n'),
    acceptedAnswers: [normalizeAnswer(item.word)],
    displayAnswer: item.word,
    reward: 120,
    hintsUsed: 0,
    createdAt: Date.now(),
  };
  activeQuizzes.set(chatId, session);
  return session;
}

export function startTebakKata(chatId: string, mode: 'tebakkata' | 'tekateki' = 'tebakkata'): ActiveQuizSession {
  const item = TEBAK_KATA_POOL[crypto.randomInt(TEBAK_KATA_POOL.length)];
  const title = mode === 'tekateki' ? '🧠 *GAME TEKA-TEKI*' : '💬 *GAME TEBAK KATA*';
  const session: ActiveQuizSession = {
    kind: mode,
    chatId,
    promptText: [
      title,
      `❓ Pertanyaan: ${item.clue}`,
      '🎁 Hadiah    : *+130 Koin*',
      '_Ketik jawabannya langsung atau `.jawab <jawaban>` · `.hint` · `.nyerah`_',
    ].join('\n'),
    acceptedAnswers: [normalizeAnswer(item.answer)],
    displayAnswer: item.answer,
    reward: 130,
    hintsUsed: 0,
    createdAt: Date.now(),
  };
  activeQuizzes.set(chatId, session);
  return session;
}

export function startCakLontong(chatId: string): ActiveQuizSession {
  const item = CAK_LONTONG_POOL[crypto.randomInt(CAK_LONTONG_POOL.length)];
  const session: ActiveQuizSession = {
    kind: 'caklontong',
    chatId,
    promptText: [
      '🤣 *KUIS CAK LONTONG*',
      `❓ Soal  : ${item.question}`,
      `🔤 Pola  : \`${buildHintMask(item.answer, 0.25)}\``,
      '🎁 Hadiah: *+150 Koin*',
      '_Ketik jawabannya langsung atau `.jawab <jawaban>` · `.hint` · `.nyerah`_',
    ].join('\n'),
    acceptedAnswers: [normalizeAnswer(item.answer)],
    displayAnswer: item.answer,
    extraExplanation: item.reason,
    reward: 150,
    hintsUsed: 0,
    createdAt: Date.now(),
  };
  activeQuizzes.set(chatId, session);
  return session;
}

export function startTebakBendera(chatId: string): ActiveQuizSession {
  const item = TEBAK_BENDERA_POOL[crypto.randomInt(TEBAK_BENDERA_POOL.length)];
  const session: ActiveQuizSession = {
    kind: 'tebakbendera',
    chatId,
    promptText: [
      '🏳️ *GAME TEBAK BENDERA*',
      `🌍 Bendera: ${item.flag}`,
      '❓ Negara manakah ini? (Bisa bahasa Indonesia atau Inggris)',
      '🎁 Hadiah : *+110 Koin*',
      '_Ketik nama negara atau `.jawab <negara>` · `.hint` · `.nyerah`_',
    ].join('\n'),
    acceptedAnswers: item.answers.map(normalizeAnswer),
    displayAnswer: item.display,
    reward: 110,
    hintsUsed: 0,
    createdAt: Date.now(),
  };
  activeQuizzes.set(chatId, session);
  return session;
}

export function startTebakEmoji(chatId: string): ActiveQuizSession {
  const item = TEBAK_EMOJI_POOL[crypto.randomInt(TEBAK_EMOJI_POOL.length)];
  const session: ActiveQuizSession = {
    kind: 'tebakemoji',
    chatId,
    promptText: [
      '🎭 *GAME TEBAK EMOJI*',
      `✨ Emoji   : *${item.emojis}*`,
      `📂 Kategori: ${item.category}`,
      '🎁 Hadiah  : *+120 Koin*',
      '_Ketik jawabannya langsung atau `.jawab <teks>` · `.hint` · `.nyerah`_',
    ].join('\n'),
    acceptedAnswers: item.answers.map(normalizeAnswer),
    displayAnswer: item.answers[0].toUpperCase(),
    reward: 120,
    hintsUsed: 0,
    createdAt: Date.now(),
  };
  activeQuizzes.set(chatId, session);
  return session;
}

export function startMathQuiz(chatId: string, levelRaw?: string): ActiveQuizSession {
  const level = (levelRaw || '').toLowerCase();
  let expr = '';
  let ans = 0;
  let reward = 100;
  if (level === 'hard' || level === 'susah' || level === 'sulit') {
    const a = crypto.randomInt(12, 35);
    const b = crypto.randomInt(4, 15);
    const c = crypto.randomInt(10, 80);
    const d = crypto.randomInt(5, 25);
    expr = `(${a} × ${b}) + ${c} - ${d}`;
    ans = a * b + c - d;
    reward = 180;
  } else if (level === 'medium' || level === 'sedang') {
    const a = crypto.randomInt(12, 48);
    const b = crypto.randomInt(3, 14);
    const c = crypto.randomInt(5, 50);
    expr = `${a} × ${b} - ${c}`;
    ans = a * b - c;
    reward = 135;
  } else {
    const a = crypto.randomInt(15, 99);
    const b = crypto.randomInt(12, 88);
    const op = crypto.randomInt(2) === 0 ? '+' : '-';
    expr = `${a} ${op} ${b}`;
    ans = op === '+' ? a + b : a - b;
    reward = 100;
  }

  const session: ActiveQuizSession = {
    kind: 'math',
    chatId,
    promptText: [
      '🧮 *KUIS HITUNG CEPAT*',
      `❓ Berapa hasil dari: *${expr}* = ?`,
      `🎁 Hadiah: *+${reward} Koin*`,
      '_Ketik angkanya langsung atau `.jawab <angka>` · `.nyerah`_',
    ].join('\n'),
    acceptedAnswers: [String(ans)],
    displayAnswer: String(ans),
    reward,
    hintsUsed: 0,
    createdAt: Date.now(),
  };
  activeQuizzes.set(chatId, session);
  return session;
}

export function startTebakAngka(chatId: string): ActiveQuizSession {
  const secret = crypto.randomInt(1, 101);
  const session: ActiveQuizSession = {
    kind: 'tebakangka',
    chatId,
    secretNumber: secret,
    attempts: 0,
    maxAttempts: 7,
    promptText: [
      '🔢 *GAME TEBAK ANGKA (1–100)*',
      '🎯 Aku memilih sebuah angka rahasia antara *1 sampai 100*.',
      '⏳ Kesempatan menebak: *7 kali*',
      '🎁 Hadiah: *+150 Koin*',
      '_Langsung ketik angka `1-100` di chat!_',
    ].join('\n'),
    acceptedAnswers: [String(secret)],
    displayAnswer: String(secret),
    reward: 150,
    hintsUsed: 0,
    createdAt: Date.now(),
  };
  activeQuizzes.set(chatId, session);
  return session;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&eacute;/g, 'é')
    .replace(/&rsquo;/g, "'")
    .replace(/&ldquo;/g, '"')
    .replace(/&rdquo;/g, '"');
}

export async function startTriviaQuiz(chatId: string): Promise<ActiveQuizSession> {
  let question = '';
  let options: string[] = [];
  let correctIndex = 0;
  let category = 'Umum';

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7_000);
    try {
      const resp = await fetch('https://opentdb.com/api.php?amount=1&type=multiple', {
        signal: controller.signal,
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          response_code?: number;
          results?: Array<{
            category?: string;
            question?: string;
            correct_answer?: string;
            incorrect_answers?: string[];
          }>;
        };
        const first = data?.results?.[0];
        if (
          first?.question &&
          first?.correct_answer &&
          Array.isArray(first.incorrect_answers) &&
          first.incorrect_answers.length === 3
        ) {
          question = decodeHtmlEntities(first.question);
          category = decodeHtmlEntities(first.category || 'Trivia');
          const correct = decodeHtmlEntities(first.correct_answer);
          const all = [
            correct,
            ...first.incorrect_answers.map((x) => decodeHtmlEntities(x)),
          ];
          for (let i = all.length - 1; i > 0; i -= 1) {
            const j = crypto.randomInt(i + 1);
            [all[i], all[j]] = [all[j], all[i]];
          }
          options = all;
          correctIndex = all.indexOf(correct);
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // use local fallback pool
  }

  if (!question || options.length !== 4) {
    const fb = FALLBACK_TRIVIA[crypto.randomInt(FALLBACK_TRIVIA.length)];
    question = fb.question;
    options = [...fb.options];
    correctIndex = fb.correctIndex;
    category = fb.category;
  }

  const letters = ['a', 'b', 'c', 'd'];
  const correctLetter = letters[correctIndex] || 'a';
  const correctText = options[correctIndex];

  const optionLines = options.map((opt, idx) => `│ ${letters[idx].toUpperCase()}. ${opt}`);
  const session: ActiveQuizSession = {
    kind: 'trivia',
    chatId,
    triviaOptions: options,
    promptText: [
      `🌍 *TRIVIA QUIZ (${category})*`,
      `❓ ${question}`,
      '',
      ...optionLines,
      '',
      '🎁 Hadiah: *+140 Koin*',
      '_Balas dengan huruf *A / B / C / D* atau teks jawabannya!_',
    ].join('\n'),
    acceptedAnswers: [correctLetter, normalizeAnswer(correctText)],
    displayAnswer: `${correctLetter.toUpperCase()}. ${correctText}`,
    reward: 140,
    hintsUsed: 0,
    createdAt: Date.now(),
  };
  activeQuizzes.set(chatId, session);
  return session;
}

// ---------- FAMILY 100 ----------

export function startFamily100(chatId: string): { session: ActiveFamily100Session; message: string } {
  const item = FAMILY100_POOL[crypto.randomInt(FAMILY100_POOL.length)];
  const session: ActiveFamily100Session = {
    chatId,
    question: item.question,
    answers: item.answers.map((a) => ({ text: a.toUpperCase(), norm: normalizeAnswer(a) })),
    createdAt: Date.now(),
  };
  activeFamily100.set(chatId, session);
  return { session, message: formatFamily100Board(session) };
}

function formatFamily100Board(session: ActiveFamily100Session): string {
  const lines = session.answers.map((a, idx) =>
    a.foundBy ? `${idx + 1}. ✅ *${a.text}*` : `${idx + 1}. [ ____ ]`,
  );
  return [
    '👨‍👩‍👧‍👦 *FAMILY 100*',
    `❓ *${session.question}*`,
    '',
    ...lines,
    '',
    '🎁 +70 Koin tiap jawaban benar! Ketik jawaban langsung atau `.nyerah`',
  ].join('\n');
}

// ---------- HANGMAN ----------

const HANGMAN_STAGES = [
  '  +---+\n  |   |\n      |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n  |   |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n /|   |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n /|\\  |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n /|\\  |\n /    |\n=========',
  '  +---+\n  |   |\n  O   |\n /|\\  |\n / \\  |\n=========',
];

export function startHangman(chatId: string): { session: ActiveHangmanSession; message: string } {
  const pick = HANGMAN_WORDS[crypto.randomInt(HANGMAN_WORDS.length)];
  const session: ActiveHangmanSession = {
    chatId,
    word: pick.word.toUpperCase(),
    category: pick.category,
    guessed: new Set(),
    wrongCount: 0,
    maxWrong: HANGMAN_STAGES.length - 1,
    createdAt: Date.now(),
  };
  activeHangmen.set(chatId, session);
  return { session, message: formatHangmanBoard(session) };
}

function formatHangmanBoard(s: ActiveHangmanSession): string {
  const masked = [...s.word]
    .map((c) => (s.guessed.has(c) ? c : '_'))
    .join(' ');
  const tried = [...s.guessed].sort().join(', ') || '-';
  return [
    '🪢 *GAME HANGMAN*',
    `📂 Kategori: *${s.category}*`,
    '```',
    HANGMAN_STAGES[Math.min(s.wrongCount, s.maxWrong)],
    '```',
    `🔤 Kata  : *${masked}*`,
    `📝 Huruf : ${tried}`,
    `❤️ Nyawa : ${s.maxWrong - s.wrongCount}/${s.maxWrong}`,
    '_Ketik 1 huruf (misal: `A`) atau tebak langsung katanya!_',
  ].join('\n');
}

// ---------- HINT & GIVEUP ----------

export function getActiveQuizHint(chatId: string): string | null {
  purgeExpiredSessions();
  const quiz = activeQuizzes.get(chatId);
  if (quiz) {
    if (quiz.kind === 'tebakangka' && quiz.secretNumber !== undefined) {
      const low = Math.max(1, quiz.secretNumber - 10);
      const high = Math.min(100, quiz.secretNumber + 10);
      quiz.hintsUsed += 1;
      return `💡 Petunjuk: Angkanya berada di antara *${low} sampai ${high}*!`;
    }
    if (quiz.kind === 'math') {
      return '💡 Petunjuk: Hitung dengan teliti operasi perkalian sebelum tambah/kurang!';
    }
    quiz.hintsUsed += 1;
    const ratio = quiz.hintsUsed >= 2 ? 0.6 : 0.35;
    return `💡 Petunjuk:\n\`${buildHintMask(quiz.displayAnswer, ratio)}\``;
  }

  const hm = activeHangmen.get(chatId);
  if (hm) {
    const remaining = [...hm.word].filter((ch) => !hm.guessed.has(ch));
    if (remaining.length > 0) {
      const reveal = remaining[crypto.randomInt(remaining.length)];
      hm.guessed.add(reveal);
      return `💡 Huruf *${reveal}* dibuka!\n\n${formatHangmanBoard(hm)}`;
    }
  }

  const f100 = activeFamily100.get(chatId);
  if (f100) {
    const unfound = f100.answers.find((a) => !a.foundBy);
    if (unfound) {
      return `💡 Salah satu jawaban yang tersisa: \`${buildHintMask(unfound.text, 0.4)}\``;
    }
  }

  return null;
}

export function giveUpActiveGame(chatId: string): string | null {
  purgeExpiredSessions();
  const quiz = activeQuizzes.get(chatId);
  if (quiz) {
    activeQuizzes.delete(chatId);
    const reason = quiz.extraExplanation ? `\n💬 Penjelasan: _${quiz.extraExplanation}_` : '';
    return `🏳️ *Menyerah!*\nJawaban yang benar adalah: *${quiz.displayAnswer}*${reason}`;
  }
  const f100 = activeFamily100.get(chatId);
  if (f100) {
    activeFamily100.delete(chatId);
    const list = f100.answers.map((a, i) => `${i + 1}. ${a.text}`).join('\n');
    return `🏳️ *Family 100 Dihentikan!*\nSemua jawaban:\n${list}`;
  }
  const hm = activeHangmen.get(chatId);
  if (hm) {
    activeHangmen.delete(chatId);
    return `🏳️ *Hangman Dihentikan!*\nKata rahasianya adalah: *${hm.word}*`;
  }
  const ttt = activeTtt.get(chatId);
  if (ttt) {
    activeTtt.delete(chatId);
    return '🏳️ *Permainan Tic-Tac-Toe dibatalkan.*';
  }
  return null;
}

// ---------- ATTEMPT ANSWER HANDLER ----------

export function submitGameReply(
  chatId: string,
  userId: string,
  userName: string | undefined,
  rawAnswer: string,
): { matched: boolean; replyText?: string } {
  purgeExpiredSessions();
  const normId = normalizeWaPhone(userId) || userId;
  const trimmed = rawAnswer.trim();
  if (!trimmed) return { matched: false };

  // 1. Blackjack plain reply check
  const bj = activeBlackjack.get(bjKey(chatId, normId));
  const lower = trimmed.toLowerCase();
  if (bj && (lower === 'hit' || lower === 'stand' || lower === 'double')) {
    return { matched: true, replyText: handleBlackjackAction(chatId, normId, userName, lower) };
  }

  // 2. TicTacToe plain reply check (1-9)
  const ttt = activeTtt.get(chatId);
  if (ttt && /^[1-9]$/.test(trimmed)) {
    const activePlayer = ttt.turn === 'X' ? ttt.playerX : ttt.playerO;
    if (activePlayer === normId) {
      return { matched: true, replyText: makeTttMove(chatId, normId, Number(trimmed)) };
    }
  }

  // 3. Pending Suit Duel
  const duel = pendingSuitDuels.get(chatId);
  if (
    duel &&
    ['batu', 'gunting', 'kertas', 'rock', 'paper', 'scissors'].includes(lower) &&
    (duel.challengerId === normId || duel.targetId === normId)
  ) {
    return { matched: true, replyText: playSuitInput(chatId, normId, userName, lower) };
  }

  // 4. Hangman
  const hm = activeHangmen.get(chatId);
  if (hm) {
    if (/^[a-z]$/i.test(trimmed)) {
      const ch = trimmed.toUpperCase();
      if (hm.guessed.has(ch)) {
        return { matched: true, replyText: `Huruf *${ch}* sudah ditebak sebelumnya!` };
      }
      hm.guessed.add(ch);
      if (!hm.word.includes(ch)) {
        hm.wrongCount += 1;
      }
      const allRevealed = [...hm.word].every((c) => hm.guessed.has(c));
      if (allRevealed) {
        activeHangmen.delete(chatId);
        const p = adjustPlayerCoins(normId, userName, 160, 'win');
        return {
          matched: true,
          replyText: `🎉 *SELAMAT!* Kata ditemukan: *${hm.word}*\n🎁 Hadiah: *+160 Koin* (Saldo: ${p.coins} Koin)`,
        };
      }
      if (hm.wrongCount >= hm.maxWrong) {
        activeHangmen.delete(chatId);
        adjustPlayerCoins(normId, userName, 0, 'loss');
        return {
          matched: true,
          replyText: `${HANGMAN_STAGES[hm.maxWrong]}\n💀 *GAME OVER!* Nyawa habis.\nJawabannya adalah: *${hm.word}*`,
        };
      }
      return { matched: true, replyText: formatHangmanBoard(hm) };
    }
    if (normalizeAnswer(trimmed) === normalizeAnswer(hm.word)) {
      activeHangmen.delete(chatId);
      const p = adjustPlayerCoins(normId, userName, 180, 'win');
      return {
        matched: true,
        replyText: `🎉 *TEPAT SEKALI!* Katanya memang *${hm.word}*\n🎁 Hadiah: *+180 Koin* (Saldo: ${p.coins} Koin)`,
      };
    }
  }

  // 5. Family 100
  const f100 = activeFamily100.get(chatId);
  if (f100) {
    const norm = normalizeAnswer(trimmed);
    const hit = f100.answers.find((a) => !a.foundBy && a.norm === norm);
    if (hit) {
      hit.foundBy = userName || normId;
      const p = adjustPlayerCoins(normId, userName, 70, 'win');
      const remaining = f100.answers.filter((a) => !a.foundBy).length;
      if (remaining === 0) {
        activeFamily100.delete(chatId);
        return {
          matched: true,
          replyText: `${formatFamily100Board(f100)}\n\n🏆 *SEMUA JAWABAN TERBONGKAR!* (+70 Koin, Saldo: ${p.coins} Koin)`,
        };
      }
      return {
        matched: true,
        replyText: `✅ *Benar!* (${hit.text} — +70 Koin untuk *${hit.foundBy}*)\n\n${formatFamily100Board(f100)}`,
      };
    }
  }

  // 6. Standard Quizzes
  const quiz = activeQuizzes.get(chatId);
  if (quiz) {
    if (quiz.kind === 'tebakangka' && /^\d{1,3}$/.test(trimmed)) {
      const guess = Number(trimmed);
      if (guess >= 1 && guess <= 100) {
        quiz.attempts = (quiz.attempts || 0) + 1;
        const target = quiz.secretNumber!;
        if (guess === target) {
          activeQuizzes.delete(chatId);
          const bonus = Math.max(0, (quiz.maxAttempts! - quiz.attempts) * 20);
          const totalReward = quiz.reward + bonus;
          const p = adjustPlayerCoins(normId, userName, totalReward, 'win');
          return {
            matched: true,
            replyText: `🎯 *BINGO!* Angka rahasianya adalah *${target}* (ditebak dalam ${quiz.attempts}x)!\n🎁 Hadiah: *+${totalReward} Koin* · Saldo: *${p.coins} Koin*`,
          };
        }
        const left = quiz.maxAttempts! - quiz.attempts;
        if (left <= 0) {
          activeQuizzes.delete(chatId);
          adjustPlayerCoins(normId, userName, 0, 'loss');
          return {
            matched: true,
            replyText: `💥 *Kesempatan habis!* Angka rahasianya adalah *${target}*.`,
          };
        }
        const dir = guess < target ? '📈 Lebih *BESAR* dari ' + guess : '📉 Lebih *KECIL* dari ' + guess;
        return {
          matched: true,
          replyText: `${dir}\n⏳ Sisa kesempatan: *${left} kali*`,
        };
      }
    }

    const norm = normalizeAnswer(trimmed);
    if (norm && quiz.acceptedAnswers.some((a) => a === norm)) {
      activeQuizzes.delete(chatId);
      const reward = Math.max(50, quiz.reward - quiz.hintsUsed * 25);
      const p = adjustPlayerCoins(normId, userName, reward, 'win');
      const reason = quiz.extraExplanation ? `\n💬 _${quiz.extraExplanation}_` : '';
      return {
        matched: true,
        replyText: [
          `🎉 *BENAR!* Jawabannya adalah *${quiz.displayAnswer}*!${reason}`,
          `👤 Pemenang: *${userName || normId}*`,
          `🎁 Hadiah  : *+${reward} Koin* · Saldo: *${p.coins} Koin*`,
        ].join('\n'),
      };
    }
  }

  return { matched: false };
}

// ---------- SUIT / ROCK PAPER SCISSORS ----------

function mapSuitChoice(raw: string): 'batu' | 'gunting' | 'kertas' | null {
  const s = raw.trim().toLowerCase();
  if (s === 'batu' || s === 'rock' || s === 'b') return 'batu';
  if (s === 'gunting' || s === 'scissors' || s === 'g') return 'gunting';
  if (s === 'kertas' || s === 'paper' || s === 'k') return 'kertas';
  return null;
}

const SUIT_EMOJI = { batu: '🪨 Batu', gunting: '✂️ Gunting', kertas: '📄 Kertas' };

function judgeSuit(a: 'batu' | 'gunting' | 'kertas', b: 'batu' | 'gunting' | 'kertas'): 'a' | 'b' | 'draw' {
  if (a === b) return 'draw';
  if (
    (a === 'batu' && b === 'gunting') ||
    (a === 'gunting' && b === 'kertas') ||
    (a === 'kertas' && b === 'batu')
  ) {
    return 'a';
  }
  return 'b';
}

export function playSuitBot(
  userId: string,
  userName: string | undefined,
  choiceRaw: string,
  bet = 0,
): string {
  const pick = mapSuitChoice(choiceRaw);
  if (!pick) {
    return 'Pilih salah satu: *.suit batu*, *.suit gunting*, atau *.suit kertas*\nAtau tantang teman: *.suit @tag [taruhan]*';
  }
  const p = getOrCreatePlayer(userId, userName);
  const safeBet = Math.max(0, Math.min(bet, p.coins));
  const pool: Array<'batu' | 'gunting' | 'kertas'> = ['batu', 'gunting', 'kertas'];
  const botPick = pool[crypto.randomInt(3)];
  const winner = judgeSuit(pick, botPick);

  if (winner === 'draw') {
    adjustPlayerCoins(userId, userName, 10, 'draw');
    return `🤝 *SUIT SERI!*\nKamu: ${SUIT_EMOJI[pick]}\nBot : ${SUIT_EMOJI[botPick]}\n🎁 Bonus hiburan: *+10 Koin*`;
  }
  if (winner === 'a') {
    const winAmount = safeBet > 0 ? safeBet : 50;
    const updated = adjustPlayerCoins(userId, userName, winAmount, 'win');
    return `🏆 *KAMU MENANG SUIT!*\nKamu: ${SUIT_EMOJI[pick]}\nBot : ${SUIT_EMOJI[botPick]}\n🎁 Hadiah: *+${winAmount} Koin* (Saldo: ${updated.coins})`;
  }
  const lossAmount = safeBet > 0 ? -safeBet : 0;
  const updated = adjustPlayerCoins(userId, userName, lossAmount, 'loss');
  return `😢 *KAMU KALAH SUIT!*\nKamu: ${SUIT_EMOJI[pick]}\nBot : ${SUIT_EMOJI[botPick]}\n${safeBet > 0 ? `💸 Taruhan hilang: *-${safeBet} Koin* · ` : ''}Saldo: ${updated.coins}`;
}

export function createSuitDuel(
  chatId: string,
  challengerId: string,
  challengerName: string,
  targetId: string,
  bet = 50,
): string {
  const normChallenger = normalizeWaPhone(challengerId) || challengerId;
  const normTarget = normalizeWaPhone(targetId) || targetId;
  const safeBet = Math.max(0, Math.min(1000, Math.floor(bet || 0)));
  const p1 = getOrCreatePlayer(normChallenger, challengerName);
  const p2 = getOrCreatePlayer(normTarget);
  if (safeBet > 0 && (p1.coins < safeBet || p2.coins < safeBet)) {
    return `Saldo salah satu pemain kurang untuk taruhan ${safeBet} Koin!`;
  }
  pendingSuitDuels.set(chatId, {
    chatId,
    challengerId: normChallenger,
    challengerName,
    targetId: normTarget,
    bet: safeBet,
    createdAt: Date.now(),
  });
  return [
    '⚔️ *DUEL SUIT PVP DIMULAI!*',
    `👤 Penantang: *${challengerName}*`,
    `🎯 Lawan    : *+${normTarget}*`,
    `🪙 Taruhan  : *${safeBet} Koin*`,
    '',
    'Kedua pemain silakan ketik *batu*, *gunting*, atau *kertas*!',
  ].join('\n');
}

function playSuitInput(
  chatId: string,
  userId: string,
  userName: string | undefined,
  choiceRaw: string,
): string {
  const duel = pendingSuitDuels.get(chatId);
  if (!duel) return 'Tidak ada duel Suit aktif di chat ini.';
  const pick = mapSuitChoice(choiceRaw);
  if (!pick) return 'Pilihan tidak valid (batu/gunting/kertas).';

  const norm = normalizeWaPhone(userId) || userId;
  if (duel.challengerId === norm) {
    duel.challengerPick = pick;
  } else if (duel.targetId === norm) {
    duel.targetPick = pick;
  }

  if (!duel.challengerPick || !duel.targetPick) {
    return `✅ Pilihan *${userName || norm}* terkunci! Menunggu lawan memilih...`;
  }

  pendingSuitDuels.delete(chatId);
  const winner = judgeSuit(duel.challengerPick, duel.targetPick);
  if (winner === 'draw') {
    return [
      '🤝 *HASIL DUEL SUIT: SERI!*',
      `▸ ${duel.challengerName}: ${SUIT_EMOJI[duel.challengerPick]}`,
      `▸ +${duel.targetId}: ${SUIT_EMOJI[duel.targetPick]}`,
    ].join('\n');
  }
  const winnerId = winner === 'a' ? duel.challengerId : duel.targetId;
  const loserId = winner === 'a' ? duel.targetId : duel.challengerId;
  adjustPlayerCoins(winnerId, undefined, duel.bet + 30, 'win');
  adjustPlayerCoins(loserId, undefined, -duel.bet, 'loss');
  return [
    '🏆 *HASIL DUEL SUIT*',
    `▸ ${duel.challengerName}: ${SUIT_EMOJI[duel.challengerPick]}`,
    `▸ +${duel.targetId}: ${SUIT_EMOJI[duel.targetPick]}`,
    `🥇 Pemenang: *${winner === 'a' ? duel.challengerName : `+${duel.targetId}`}* (+${duel.bet + 30} Koin)!`,
  ].join('\n');
}

// ---------- TIC TAC TOE ----------

const TTT_WINS = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

function checkTttWinner(board: Array<'' | 'X' | 'O'>): 'X' | 'O' | 'draw' | null {
  for (const [a, b, c] of TTT_WINS) {
    if (board[a] && board[a] === board[b] && board[a] === board[c]) {
      return board[a] as 'X' | 'O';
    }
  }
  if (board.every((cell) => cell !== '')) return 'draw';
  return null;
}

function renderTttBoard(s: ActiveTttSession): string {
  const numEmoji = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣'];
  const cell = (i: number) => (s.board[i] === 'X' ? '❌' : s.board[i] === 'O' ? '⭕' : numEmoji[i]);
  return [
    '🎮 *TIC-TAC-TOE*',
    `❌ ${s.playerXName}  vs  ⭕ ${s.playerOName}`,
    '',
    `${cell(0)} ${cell(1)} ${cell(2)}`,
    `${cell(3)} ${cell(4)} ${cell(5)}`,
    `${cell(6)} ${cell(7)} ${cell(8)}`,
  ].join('\n');
}

function pickBotTttMove(board: Array<'' | 'X' | 'O'>): number {
  const empty = board.map((v, i) => (v === '' ? i : -1)).filter((i) => i >= 0);
  // Win if possible
  for (const idx of empty) {
    const copy = [...board];
    copy[idx] = 'O';
    if (checkTttWinner(copy) === 'O') return idx;
  }
  // Block X win
  for (const idx of empty) {
    const copy = [...board];
    copy[idx] = 'X';
    if (checkTttWinner(copy) === 'X') return idx;
  }
  if (board[4] === '') return 4;
  return empty[crypto.randomInt(empty.length)];
}

export function startTttGame(
  chatId: string,
  playerXId: string,
  playerXName: string,
  opponentId?: string,
  opponentName?: string,
): string {
  const normX = normalizeWaPhone(playerXId) || playerXId;
  const normO = opponentId ? normalizeWaPhone(opponentId) || opponentId : 'BOT';
  if (normO === normX) {
    return 'Tidak bisa bermain melawan diri sendiri. Tag orang lain atau ketik `.ttt` saja untuk melawan Bot!';
  }
  const session: ActiveTttSession = {
    chatId,
    playerX: normX,
    playerO: normO,
    playerXName,
    playerOName: normO === 'BOT' ? 'BAXDEV BOT 🤖' : opponentName || `+${normO}`,
    board: Array(9).fill(''),
    turn: 'X',
    bet: 80,
    createdAt: Date.now(),
  };
  activeTtt.set(chatId, session);
  return `${renderTttBoard(session)}\n\nGiliran: ❌ *${playerXName}* (Ketik angka *1–9* atau *.ttt 5*)`;
}

export function makeTttMove(chatId: string, userId: string, cellNumber: number): string {
  const s = activeTtt.get(chatId);
  if (!s) return 'Belum ada sesi Tic-Tac-Toe. Mulai dengan *.ttt* atau *.ttt @tag*';
  const norm = normalizeWaPhone(userId) || userId;
  const expectedId = s.turn === 'X' ? s.playerX : s.playerO;
  if (norm !== expectedId) {
    return `Bukan giliranmu! Sekarang giliran ${s.turn === 'X' ? `❌ ${s.playerXName}` : `⭕ ${s.playerOName}`}.`;
  }
  const idx = cellNumber - 1;
  if (idx < 0 || idx > 8 || s.board[idx] !== '') {
    return 'Kotak tidak valid atau sudah terisi. Pilih nomor kosong 1–9!';
  }

  s.board[idx] = s.turn;
  let result = checkTttWinner(s.board);

  if (!result && s.playerO === 'BOT') {
    const botIdx = pickBotTttMove(s.board);
    if (botIdx >= 0) {
      s.board[botIdx] = 'O';
      result = checkTttWinner(s.board);
    }
    s.turn = 'X';
  } else if (!result) {
    s.turn = s.turn === 'X' ? 'O' : 'X';
  }

  if (result === 'draw') {
    activeTtt.delete(chatId);
    adjustPlayerCoins(s.playerX, s.playerXName, 20, 'draw');
    if (s.playerO !== 'BOT') adjustPlayerCoins(s.playerO, s.playerOName, 20, 'draw');
    return `${renderTttBoard(s)}\n\n🤝 *SERI!* (+20 Koin hiburan)`;
  }

  if (result === 'X' || result === 'O') {
    activeTtt.delete(chatId);
    const winId = result === 'X' ? s.playerX : s.playerO;
    const winName = result === 'X' ? s.playerXName : s.playerOName;
    const loseId = result === 'X' ? s.playerO : s.playerX;
    if (winId !== 'BOT') adjustPlayerCoins(winId, winName, 120, 'win');
    if (loseId !== 'BOT') adjustPlayerCoins(loseId, undefined, 0, 'loss');
    return `${renderTttBoard(s)}\n\n🏆 *PEMENANG: ${result === 'X' ? '❌' : '⭕'} ${winName}* (+120 Koin!)`;
  }

  const nextName = s.turn === 'X' ? `❌ ${s.playerXName}` : `⭕ ${s.playerOName}`;
  return `${renderTttBoard(s)}\n\nGiliran berikutnya: *${nextName}*`;
}

// ---------- SLOT, COINFLIP & BLACKJACK ----------

export function playSlot(userId: string, userName: string | undefined, rawBet?: string): string {
  const p = getOrCreatePlayer(userId, userName);
  const bet = Math.max(10, Math.min(5000, Number.parseInt(rawBet || '50', 10) || 50));
  if (p.coins < bet) {
    return `Saldo tidak cukup untuk taruhan *${bet} Koin* (Saldomu: *${p.coins} Koin*). Pakai *.daily* untuk klaim koin gratis!`;
  }

  const reels = ['🍒', '🍋', '🍇', '🔔', '⭐', '💎', '7️⃣'];
  const pick = () => {
    const r = crypto.randomInt(100);
    if (r < 24) return '🍒';
    if (r < 46) return '🍋';
    if (r < 64) return '🍇';
    if (r < 79) return '🔔';
    if (r < 90) return '⭐';
    if (r < 96) return '💎';
    return '7️⃣';
  };

  const a = pick();
  const b = pick();
  const c = pick();
  let multiplier = 0;
  if (a === b && b === c) {
    multiplier = a === '7️⃣' ? 10 : a === '💎' ? 7 : a === '⭐' ? 5 : 4;
  } else if (a === b || b === c || a === c) {
    multiplier = 1.5;
  }

  const payout = Math.round(bet * multiplier);
  const net = payout - bet;
  const updated = adjustPlayerCoins(userId, userName, net, net >= 0 ? 'win' : 'loss');

  return [
    '🎰 *BAXDEV SLOT MACHINE*',
    '╭───────────────╮',
    `│  [ ${a} | ${b} | ${c} ]  │`,
    '╰───────────────╯',
    multiplier >= 4
      ? `🤑 *JACKPOT ${multiplier}x!* (+${payout} Koin)`
      : multiplier > 0
        ? `✨ *MENANG ${multiplier}x!* (+${payout} Koin)`
        : `💨 *Zonk!* (-${bet} Koin)`,
    `🪙 Saldo: *${updated.coins} Koin*`,
  ].join('\n');
}

export function playCoinflip(
  userId: string,
  userName: string | undefined,
  sideRaw?: string,
  betRaw?: string,
): string {
  const side = (sideRaw || '').toLowerCase();
  const pick = ['head', 'heads', 'h', 'kepala', 'gambar'].includes(side)
    ? 'head'
    : ['tail', 'tails', 't', 'ekor', 'angka'].includes(side)
      ? 'tail'
      : null;
  if (!pick) {
    return 'Format: *.cf <head|tail> [taruhan]*\nContoh: *.cf head 100*';
  }
  const p = getOrCreatePlayer(userId, userName);
  const bet = Math.max(10, Math.min(5000, Number.parseInt(betRaw || '50', 10) || 50));
  if (p.coins < bet) {
    return `Saldo tidak cukup (*${p.coins} Koin*).`;
  }
  const flip = crypto.randomInt(2) === 0 ? 'head' : 'tail';
  const won = flip === pick;
  const updated = adjustPlayerCoins(userId, userName, won ? bet : -bet, won ? 'win' : 'loss');
  return [
    '🪙 *LEMPA KOIN (COINFLIP)*',
    `Hasil Koin : *${flip === 'head' ? '👑 HEAD (Gambar)' : '🦅 TAIL (Angka)'}*`,
    won ? `🎉 *MENANG!* (+${bet} Koin)` : `😢 *KALAH!* (-${bet} Koin)`,
    `💰 Saldo: *${updated.coins} Koin*`,
  ].join('\n');
}

function buildShuffledDeck(): string[] {
  const suits = ['♠️', '♥️', '♦️', '♣️'];
  const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  const deck: string[] = [];
  for (const s of suits) {
    for (const r of ranks) deck.push(`${r}${s}`);
  }
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function scoreHand(hand: string[]): number {
  let total = 0;
  let aces = 0;
  for (const card of hand) {
    const rank = card.replace(/[♠️♥️♦️♣️\uFE0F]/g, '');
    if (rank === 'A') {
      aces += 1;
      total += 11;
    } else if (['K', 'Q', 'J'].includes(rank)) {
      total += 10;
    } else {
      total += Number(rank) || 0;
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return total;
}

export function startBlackjack(
  chatId: string,
  userId: string,
  userName: string,
  betRaw?: string,
): string {
  const norm = normalizeWaPhone(userId) || userId;
  const p = getOrCreatePlayer(norm, userName);
  const bet = Math.max(20, Math.min(5000, Number.parseInt(betRaw || '100', 10) || 100));
  if (p.coins < bet) {
    return `Saldo tidak cukup untuk taruhan ${bet} Koin (Saldo: ${p.coins} Koin).`;
  }
  const deck = buildShuffledDeck();
  const playerHand = [deck.pop()!, deck.pop()!];
  const dealerHand = [deck.pop()!, deck.pop()!];
  const pScore = scoreHand(playerHand);

  if (pScore === 21) {
    const winBonus = Math.round(bet * 1.5);
    const updated = adjustPlayerCoins(norm, userName, winBonus, 'win');
    return [
      '🃏 *BLACKJACK NATURAL 21!* 🎉',
      `Kartumu : ${playerHand.join(' ')} (*21*)`,
      `Dealer  : ${dealerHand.join(' ')} (*${scoreHand(dealerHand)}*)`,
      `🎁 Menang 1.5x: *+${winBonus} Koin* · Saldo: *${updated.coins}*`,
    ].join('\n');
  }

  activeBlackjack.set(bjKey(chatId, norm), {
    chatId,
    userId: norm,
    userName,
    bet,
    deck,
    playerHand,
    dealerHand,
    createdAt: Date.now(),
  });

  return [
    `🃏 *BLACKJACK* (Taruhan: ${bet} Koin)`,
    `👤 Kartumu : ${playerHand.join(' ')} (*${pScore}*)`,
    `🎩 Dealer  : ${dealerHand[0]} [❓]`,
    '',
    'Ketik *.hit* (tambah kartu), *.stand* (berhenti), atau *.double* (lipat taruhan)!',
  ].join('\n');
}

export function handleBlackjackAction(
  chatId: string,
  userId: string,
  userName: string | undefined,
  action: 'hit' | 'stand' | 'double',
): string {
  const norm = normalizeWaPhone(userId) || userId;
  const key = bjKey(chatId, norm);
  const s = activeBlackjack.get(key);
  if (!s) {
    return 'Tidak ada game Blackjack aktif. Mulai dengan *.bj [taruhan]*';
  }

  if (action === 'double') {
    const p = getOrCreatePlayer(norm, userName);
    if (p.coins >= s.bet * 2) {
      s.bet *= 2;
    }
    s.playerHand.push(s.deck.pop()!);
  } else if (action === 'hit') {
    s.playerHand.push(s.deck.pop()!);
    const pScore = scoreHand(s.playerHand);
    if (pScore < 21) {
      return [
        `🃏 *BLACKJACK* (Taruhan: ${s.bet} Koin)`,
        `👤 Kartumu : ${s.playerHand.join(' ')} (*${pScore}*)`,
        `🎩 Dealer  : ${s.dealerHand[0]} [❓]`,
        '',
        'Ketik *.hit* atau *.stand*!',
      ].join('\n');
    }
  }

  // Stand, double, bust, or 21 -> resolve dealer
  activeBlackjack.delete(key);
  const pScore = scoreHand(s.playerHand);
  if (pScore > 21) {
    const updated = adjustPlayerCoins(norm, s.userName, -s.bet, 'loss');
    return [
      '💥 *BUST! Nilai lewat 21!*',
      `👤 Kartumu : ${s.playerHand.join(' ')} (*${pScore}*)`,
      `🎩 Dealer  : ${s.dealerHand.join(' ')} (*${scoreHand(s.dealerHand)}*)`,
      `💸 Kalah: *-${s.bet} Koin* · Saldo: *${updated.coins}*`,
    ].join('\n');
  }

  while (scoreHand(s.dealerHand) < 17 && s.deck.length > 0) {
    s.dealerHand.push(s.deck.pop()!);
  }
  const dScore = scoreHand(s.dealerHand);

  if (dScore > 21 || pScore > dScore) {
    const updated = adjustPlayerCoins(norm, s.userName, s.bet, 'win');
    return [
      '🏆 *KAMU MENANG BLACKJACK!*',
      `👤 Kartumu : ${s.playerHand.join(' ')} (*${pScore}*)`,
      `🎩 Dealer  : ${s.dealerHand.join(' ')} (*${dScore}*)`,
      `🎁 Menang: *+${s.bet} Koin* · Saldo: *${updated.coins}*`,
    ].join('\n');
  }
  if (pScore === dScore) {
    const updated = adjustPlayerCoins(norm, s.userName, 0, 'draw');
    return [
      '🤝 *PUSH (SERI)!* Taruhan kembali.',
      `👤 Kartumu : ${s.playerHand.join(' ')} (*${pScore}*)`,
      `🎩 Dealer  : ${s.dealerHand.join(' ')} (*${dScore}*)`,
      `🪙 Saldo: *${updated.coins}*`,
    ].join('\n');
  }

  const updated = adjustPlayerCoins(norm, s.userName, -s.bet, 'loss');
  return [
    '😢 *DEALER MENANG!*',
    `👤 Kartumu : ${s.playerHand.join(' ')} (*${pScore}*)`,
    `🎩 Dealer  : ${s.dealerHand.join(' ')} (*${dScore}*)`,
    `💸 Kalah: *-${s.bet} Koin* · Saldo: *${updated.coins}*`,
  ].join('\n');
}
