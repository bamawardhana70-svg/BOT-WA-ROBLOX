import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { http, withRetry, scoreSearchCandidate, SEARCH_TIMEOUT, ytmThumb } from "./search.js";

const PROVIDER_TIMEOUT = 40_000;
const DOWNLOAD_TIMEOUT = 60_000;
const COVER_TIMEOUT = 10_000;
const MAX_COVER_BYTES = 8 * 1024 * 1024;
const SAVETUBE_AES_KEY = "C5D58EF67A7584E4A29F6C35BBC4EB12";

function decryptSavetube(base64) {
  const raw = Buffer.from(base64, "base64");
  const iv = raw.subarray(0, 16);
  const encrypted = raw.subarray(16);
  const key = Buffer.from(SAVETUBE_AES_KEY, "hex");
  const decipher = crypto.createDecipheriv("aes-128-cbc", key, iv);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return JSON.parse(decrypted.toString("utf8"));
}

function isValidMpegFrameHeader(buf, pos) {
  if (pos + 4 > buf.length) return false;
  if (buf[pos] !== 0xff || (buf[pos + 1] & 0xe0) !== 0xe0) return false;
  const verBits = (buf[pos + 1] >> 3) & 3;
  const layer = (buf[pos + 1] >> 1) & 3;
  const brIdx = buf[pos + 2] >> 4;
  const srIdx = (buf[pos + 2] >> 2) & 3;
  return verBits !== 1 && layer !== 0 && brIdx !== 0 && brIdx !== 15 && srIdx !== 3;
}

function validateAudioBuffer(buf, contentType = "") {
  if (!Buffer.isBuffer(buf) || buf.length < 1024) {
    throw new Error(`file audio terlalu kecil (${buf?.length || 0} byte)`);
  }
  const ct = String(contentType || "").toLowerCase();
  if (/text\/|application\/(?:json|xml|xhtml)|image\//i.test(ct)) {
    throw new Error(`content-type bukan audio (${ct})`);
  }
  const head = buf.subarray(0, 64).toString("utf8").trimStart().toLowerCase();
  if (
    head.startsWith("<!doctype") ||
    head.startsWith("<html") ||
    head.startsWith("<?xml") ||
    head.startsWith("{")
  ) {
    throw new Error("respons berupa HTML/XML/JSON, bukan MP3");
  }
  const hasId3 = buf.toString("latin1", 0, 3) === "ID3";
  let hasMp3Sync = false;
  if (!hasId3) {
    const limit = Math.min(buf.length - 4, 4096);
    for (let i = 0; i < limit; i += 1) {
      if (isValidMpegFrameHeader(buf, i)) {
        hasMp3Sync = true;
        break;
      }
    }
  }
  if (!hasId3 && !hasMp3Sync) {
    throw new Error(`magic bytes MP3 tidak valid (content-type: ${ct || "kosong"})`);
  }
  return true;
}

async function downloadBuffer(url, signal, timeout = DOWNLOAD_TIMEOUT) {
  const res = await http.get(url, {
    responseType: "arraybuffer",
    timeout,
    signal,
    maxContentLength: 80 * 1024 * 1024,
  });
  const buf = Buffer.from(res.data);
  const contentType = String(res.headers?.["content-type"] || "");
  validateAudioBuffer(buf, contentType);
  return { buffer: buf, contentType };
}

async function azbryRequest(rawQuery, signal) {
  const { data: json } = await http.get("https://api.azbry.com/api/download/ytplay2", {
    params: { q: rawQuery },
    timeout: PROVIDER_TIMEOUT,
    signal,
  });
  if (!json?.status || !json?.result?.download) {
    throw new Error(json?.result?.message || json?.message || "tidak ada hasil");
  }
  const r = json.result;
  return {
    title: r.title || null,
    channel: r.channel || null,
    thumbnail: r.thumbnail || null,
    duration: r.duration || null,
    downloadUrl: r.download,
    format: r.format || "mp3",
  };
}

function azbryProvider(rawQuery, signal) {
  return withRetry(async (s) => {
    const meta = await azbryRequest(rawQuery, s);
    if (scoreSearchCandidate(rawQuery, meta) < 0) {
      throw new Error(`hasil tidak cocok: ${meta.title || "?"} - ${meta.channel || "?"}`);
    }
    const { buffer } = await downloadBuffer(meta.downloadUrl, s);
    return { ...meta, buffer };
  }, signal);
}

async function savetubeRequest(videoUrl, signal, quality = "128") {
  const { data: cdnData } = await http.get("https://media.savetube.vip/api/random-cdn", {
    timeout: SEARCH_TIMEOUT,
    signal,
  });
  const cdn = cdnData?.cdn;
  if (!cdn) throw new Error("CDN tidak tersedia");
  const { data: infoRes } = await http.post(
    `https://${cdn}/v2/info`,
    { url: videoUrl },
    { timeout: PROVIDER_TIMEOUT, signal }
  );
  if (!infoRes?.status) throw new Error(infoRes?.message || "gagal mengambil info");
  const info = decryptSavetube(infoRes.data);
  const { data: dl } = await http.post(
    `https://${cdn}/download`,
    { downloadType: "audio", quality, key: info.key },
    { timeout: PROVIDER_TIMEOUT, signal }
  );
  const downloadUrl = dl?.data?.downloadUrl;
  if (!downloadUrl) throw new Error("download URL kosong");
  return {
    title: info.title || null,
    thumbnail: info.thumbnail || null,
    duration: info.durationLabel || null,
    downloadUrl,
    format: "mp3",
  };
}

function savetubeProvider(videoUrl, signal) {
  return withRetry(async (s) => {
    const meta = await savetubeRequest(videoUrl, s);
    const { buffer } = await downloadBuffer(meta.downloadUrl, s);
    return { ...meta, buffer };
  }, signal);
}

async function ytmp3ingRequest(videoUrl, signal) {
  const homeRes = await http.get("https://ytmp3.ing/", {
    timeout: SEARCH_TIMEOUT,
    signal,
    validateStatus: () => true,
  });
  if (homeRes.status !== 200) {
    throw new Error(`homepage status ${homeRes.status}`);
  }
  const cookie = (homeRes.headers["set-cookie"] || []).join("; ");
  const csrf = String(homeRes.data || "").match(/value="([^"]+)"/)?.[1];
  if (!csrf) throw new Error("gagal mendapatkan token CSRF");
  const boundary = "----WebKitFormBoundaryAzbry";
  const body = `${boundary}\r\nContent-Disposition: form-data; name="url"\r\n\r\n${videoUrl}\r\n${boundary}--\r\n`;
  const audioRes = await http.post("https://ytmp3.ing/audio", body, {
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "x-csrftoken": csrf,
      cookie,
    },
    timeout: PROVIDER_TIMEOUT,
    signal,
    validateStatus: () => true,
  });
  if (audioRes.status !== 200) {
    throw new Error(`/audio status ${audioRes.status}`);
  }
  const res = audioRes.data;
  if (!res?.url) throw new Error("hasil kosong");
  const downloadUrl = Buffer.from(res.url, "base64").toString("utf-8");
  return {
    title: res.filename || null,
    downloadUrl,
    format: "mp3",
  };
}

function ytmp3ingProvider(videoUrl, signal) {
  return withRetry(async (s) => {
    const meta = await ytmp3ingRequest(videoUrl, s);
    const { buffer } = await downloadBuffer(meta.downloadUrl, s);
    return { ...meta, buffer };
  }, signal);
}

async function raceProviders(tasks) {
  if (!tasks.length) throw new Error("tidak ada provider audio");
  const controllers = tasks.map(() => new AbortController());
  const errors = [];
  let settledIndex = -1;
  const attempts = tasks.map((task, i) =>
    task
      .fn(controllers[i].signal)
      .then((result) => {
        if (!result?.buffer?.length) throw new Error("buffer audio kosong");
        if (settledIndex === -1) {
          settledIndex = i;
          controllers.forEach((c, j) => {
            if (j !== i) c.abort();
          });
        }
        return { provider: task.name, ...result };
      })
      .catch((err) => {
        errors.push(`${task.name}: ${err.message || err}`);
        throw err;
      })
  );
  try {
    return await Promise.any(attempts);
  } catch {
    const err = new Error(`Semua provider audio gagal:\n- ${errors.join("\n- ")}`);
    err.providerErrors = errors;
    throw err;
  }
}

async function downloadAudio({ videoUrl, query, isUrl }) {
  const attempts = [];
  if (videoUrl) {
    try {
      return await raceProviders([
        { name: "savetube", fn: (signal) => savetubeProvider(videoUrl, signal) },
        { name: "ytmp3ing", fn: (signal) => ytmp3ingProvider(videoUrl, signal) },
      ]);
    } catch (err) {
      if (Array.isArray(err.providerErrors)) attempts.push(...err.providerErrors);
      else attempts.push(err.message || String(err));
    }
  }
  if (isUrl) {
    throw new Error(
      `Semua provider audio gagal untuk URL YouTube:\n- ${attempts.join("\n- ")}\n- azbry: dilewati untuk input URL langsung agar video tidak tertukar`
    );
  }
  try {
    const result = await azbryProvider(query);
    return { provider: "azbry", ...result };
  } catch (err) {
    attempts.push(`azbry: ${err.message || err}`);
    throw new Error(`Semua provider audio gagal:\n- ${attempts.join("\n- ")}`);
  }
}

function mp3DurationSeconds(buf) {
  try {
    let pos = 0;
    if (buf.length > 10 && buf.toString("latin1", 0, 3) === "ID3") {
      pos =
        10 +
        (((buf[6] & 0x7f) << 21) |
          ((buf[7] & 0x7f) << 14) |
          ((buf[8] & 0x7f) << 7) |
          (buf[9] & 0x7f));
    }
    const limit = Math.min(buf.length - 4, pos + 65536);
    for (; pos < limit; pos += 1) {
      if (!isValidMpegFrameHeader(buf, pos)) continue;
      const verBits = (buf[pos + 1] >> 3) & 3;
      const layer = (buf[pos + 1] >> 1) & 3;
      if (layer !== 1) continue;
      const brIdx = buf[pos + 2] >> 4;
      const srIdx = (buf[pos + 2] >> 2) & 3;
      const mpeg1 = verBits === 3;
      const bitrate =
        (mpeg1
          ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
          : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160])[brIdx] * 1000;
      const sampleRate = {
        3: [44100, 48000, 32000],
        2: [22050, 24000, 16000],
        0: [11025, 12000, 8000],
      }[verBits][srIdx];
      const spf = mpeg1 ? 1152 : 576;
      const mono = ((buf[pos + 3] >> 6) & 3) === 3;
      const tagAt = pos + 4 + (mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17);
      if (tagAt + 12 <= buf.length) {
        const marker = buf.toString("latin1", tagAt, tagAt + 4);
        if ((marker === "Xing" || marker === "Info") && buf.readUInt32BE(tagAt + 4) & 1) {
          return (buf.readUInt32BE(tagAt + 8) * spf) / sampleRate;
        }
      }
      return ((buf.length - pos) * 8) / bitrate;
    }
  } catch {
  }
  return null;
}

function probeAudioDuration(audioPath, ffprobePath = "ffprobe") {
  return new Promise((resolve) => {
    let output = "";
    let settled = false;
    let child;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(Number.isFinite(value) && value > 0 ? value : null);
    };
    const timer = setTimeout(() => {
      try {
        child?.kill("SIGKILL");
      } catch {
      }
      finish(null);
    }, 8000);
    try {
      child = spawn(
        ffprobePath || "ffprobe",
        [
          "-v",
          "error",
          "-show_entries",
          "format=duration",
          "-of",
          "default=noprint_wrappers=1:nokey=1",
          audioPath,
        ],
        { stdio: ["ignore", "pipe", "ignore"] }
      );
      child.stdout.on("data", (chunk) => {
        output = (output + chunk.toString("utf8")).slice(-128);
      });
      child.on("error", () => finish(null));
      child.on("close", (code) => finish(code === 0 ? Number.parseFloat(output.trim()) : null));
    } catch {
      finish(null);
    }
  });
}

async function downloadCoverArt(rawUrl) {
  const url = ytmThumb(rawUrl);
  if (!url) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), COVER_TIMEOUT);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const ct = String(res.headers.get("content-type") || "").toLowerCase();
    if (!ct.startsWith("image/")) return null;
    const declared = Number(res.headers.get("content-length") || 0);
    if (declared > MAX_COVER_BYTES) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > MAX_COVER_BYTES) return null;
    return buf;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export {
  PROVIDER_TIMEOUT,
  DOWNLOAD_TIMEOUT,
  COVER_TIMEOUT,
  MAX_COVER_BYTES,
  validateAudioBuffer,
  downloadBuffer,
  savetubeProvider,
  ytmp3ingProvider,
  azbryProvider,
  raceProviders,
  downloadAudio,
  mp3DurationSeconds,
  probeAudioDuration,
  downloadCoverArt,
};
