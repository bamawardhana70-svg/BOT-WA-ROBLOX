import { http, sleep, toSeconds, normalizeForMatch, UA, YT_URL_RE } from "./search.js";

const LYRICS_TIMEOUT = 10_000;
const LYRICS_PROVIDER_TIMEOUT = 8_000;
const LYRICS_LOOKUP_TIMEOUT = 12_000;
const LYRICS_AUDIO_TOLERANCE = 2;
const LYRICS_END_SLACK_SECONDS = 3;
const MAX_LINE_DURATION_SEC = 6;
const LRCLIB_URL = "https://lrclib.net/api";
const BETTERLYRICS_URL = "https://lyrics-api.boidu.dev/getLyrics";
const UNISON_URL = "https://unison.boidu.dev/lyrics";
const YTM_LYRICS_BASE = "https://music.youtube.com/youtubei/v1";
const YTM_LYRICS_WEB_CONTEXT = {
  client: { clientName: "WEB_REMIX", clientVersion: "1.20261215.01.00", hl: "en", gl: "US" },
};
const YTM_LYRICS_ANDROID_CONTEXT = {
  client: { clientName: "ANDROID_MUSIC", clientVersion: "7.16.53", hl: "en", gl: "US" },
};

function cleanTrackText(text) {
  return String(text || "")
    .replace(/\(.*?\)|\[.*?\]|【.*?】/g, " ")
    .replace(/\b(official|lyrics?|lyric video|music video|video|audio|mv|hd|4k|visualizer)\b/gi, " ")
    .replace(/\s+(?:feat|ft)\.?\s.*$/i, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function guessArtistAndTrack(rawTitle, channel) {
  const cleanedTitle = cleanTrackText(rawTitle);
  const cleanChannel = String(channel || "")
    .replace(/\s*-\s*Topic$/i, "")
    .replace(/VEVO$/i, "")
    .replace(/\s*official$/i, "")
    .trim();
  const m = cleanedTitle.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (m) return { artist: m[1].trim(), track: m[2].trim() };
  return { artist: cleanChannel === "-" ? "" : cleanChannel, track: cleanedTitle };
}

function lyricsHaveContent(item) {
  return !!item && !item.instrumental && !!(item.syncedLyrics || item.plainLyrics);
}

function lyricsCoreTitle(value) {
  return normalizeForMatch(
    String(value || "")
      .replace(/[\(\[]\s*(?:feat\.?|ft\.?|featuring|with)\b[^)\]]*[)\]]/gi, " ")
      .replace(/\s+\b(?:feat\.?|ft\.?|featuring)\b.*$/i, " ")
      .replace(/\s+-\s+(?:remaster(?:ed)?|live|acoustic|radio edit|extended mix).*$/i, " ")
  );
}

function splitArtistTokens(value) {
  return normalizeForMatch(value)
    .split(/[,/&+]|\b(?:feat\.?|ft\.?|featuring|with|and|x)\b/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function lyricsArtistMatches(target, candidate) {
  const a = normalizeForMatch(target);
  const b = normalizeForMatch(candidate);
  if (!a) return true;
  if (!b) return false;
  if (a === b) return true;
  const left = splitArtistTokens(target);
  const right = splitArtistTokens(candidate);
  return left.length > 0 && right.length > 0 && left.every((x) => right.includes(x));
}

function lyricsTitleMatches(target, candidate) {
  const a = normalizeForMatch(target);
  const b = normalizeForMatch(candidate);
  if (!a || !b) return false;
  return a === b || (!!lyricsCoreTitle(target) && lyricsCoreTitle(target) === lyricsCoreTitle(candidate));
}

function pickBestLyrics(list, durationSec, opts = {}) {
  const { track = null, artist = null, album = null } = opts;
  const candidates = (list || []).filter((item) => {
    if (!lyricsHaveContent(item) || item.instrumental) return false;
    const candidateTitle = item.trackName || item.name || "";
    const candidateArtist = item.artistName || "";
    if (track && !lyricsTitleMatches(track, candidateTitle)) return false;
    if (artist && !lyricsArtistMatches(artist, candidateArtist)) return false;
    if (durationSec) {
      if (typeof item.duration !== "number" || !Number.isFinite(item.duration)) return false;
      const toleranceSec = Number.isFinite(opts.toleranceSec) ? opts.toleranceSec : LYRICS_AUDIO_TOLERANCE;
      if (Math.abs(item.duration - durationSec) > toleranceSec) return false;
    }
    return true;
  });
  candidates.sort((a, b) => {
    const titleA = normalizeForMatch(a.trackName || a.name) === normalizeForMatch(track || "");
    const titleB = normalizeForMatch(b.trackName || b.name) === normalizeForMatch(track || "");
    if (titleA !== titleB) return titleA ? -1 : 1;
    const artistA = normalizeForMatch(a.artistName) === normalizeForMatch(artist || "");
    const artistB = normalizeForMatch(b.artistName) === normalizeForMatch(artist || "");
    if (artistA !== artistB) return artistA ? -1 : 1;
    const albumA = album && normalizeForMatch(a.albumName) === normalizeForMatch(album);
    const albumB = album && normalizeForMatch(b.albumName) === normalizeForMatch(album);
    if (albumA !== albumB) return albumA ? -1 : 1;
    const diffA = durationSec && typeof a.duration === "number" ? Math.abs(a.duration - durationSec) : 0;
    const diffB = durationSec && typeof b.duration === "number" ? Math.abs(b.duration - durationSec) : 0;
    if (diffA !== diffB) return diffA - diffB;
    return Number(!!b.syncedLyrics) - Number(!!a.syncedLyrics);
  });
  return candidates[0] || null;
}

function formatLrcTime(ms) {
  const totalCs = Math.round(ms / 10);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(Math.floor(totalSec / 60))}:${pad(totalSec % 60)}.${pad(cs)}`;
}

function parseLrc(lrc) {
  const out = [];
  const offsetTags = [...String(lrc || "").matchAll(/^[ \t]*\[offset:[ \t]*([+-]?\d+)[ \t]*\][ \t]*\r?$/gim)];
  const offsetMs = offsetTags.length ? Number(offsetTags[offsetTags.length - 1][1]) : 0;
  for (const line of String(lrc || "").split(/\r?\n/)) {
    const stamps = [...line.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    if (!stamps.length) continue;
    const body = line.replace(/\[[^\]]*\]/g, "");
    const rawWords = [...body.matchAll(/<(\d{1,3}):(\d{2}\.\d+)>([^<]+)<(\d{1,3}):(\d{2}\.\d+)>/g)].map((w) => ({
      text: decodeXmlEntities(w[3]).trim(),
      startMs: Math.max(0, Math.round((Number(w[1]) * 60 + Number(w[2])) * 1000) + offsetMs),
      endMs: Math.max(0, Math.round((Number(w[4]) * 60 + Number(w[5])) * 1000) + offsetMs),
    })).filter((w) => w.text.length > 0);
    const text = decodeXmlEntities(body.replace(/<\d{1,3}:\d{2}(?:\.\d{1,3})?>/g, "")).replace(/\s+/g, " ").trim();
    if (!text) continue;
    for (const m of stamps) {
      const frac = m[3] ? Number(m[3].padEnd(3, "0").slice(0, 3)) : 0;
      const base = (Number(m[1]) * 60 + Number(m[2])) * 1000 + frac;
      out.push({
        text,
        timeStamp: Math.max(0, base + offsetMs),
        ...(rawWords.length ? { words: rawWords } : {}),
      });
    }
  }
  return out.sort((a, b) => a.timeStamp - b.timeStamp);
}

function lrcToPlain(lrc) {
  return parseLrc(lrc).map((l) => l.text).join("\n");
}

function hasWordTiming(synced) {
  return /<\d{1,3}:\d{2}\.\d+>/.test(synced || "");
}

function syncedFitsAudio(synced, audioSec) {
  if (!synced) return false;
  const lines = parseLrc(synced);
  if (!lines.length || !lines.some((line) => line.text.trim())) return false;
  if (!audioSec) return true;
  const lastSec = Math.max(...lines.map((line) => line.timeStamp)) / 1000;
  return lastSec <= audioSec + LYRICS_END_SLACK_SECONDS;
}

function decodeXmlEntities(text) {
  return String(text || "").replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (m, e) => {
    const l = e.toLowerCase();
    if (l === "amp") return "&";
    if (l === "lt") return "<";
    if (l === "gt") return ">";
    if (l === "quot") return '"';
    if (l === "apos") return "'";
    const code = l[1] === "x" ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : m;
  });
}

function encodeTagSafe(text) {
  return String(text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function parseTtmlTime(value) {
  const t = String(value || "").trim();
  const num = (x) => (Number.isFinite(parseFloat(x)) ? parseFloat(x) : 0);
  const c1 = t.indexOf(":");
  if (c1 !== -1) {
    const c2 = t.lastIndexOf(":");
    return c1 === c2
      ? (parseInt(t.slice(0, c1), 10) || 0) * 60 + num(t.slice(c1 + 1))
      : (parseInt(t.slice(0, c1), 10) || 0) * 3600 +
          (parseInt(t.slice(c1 + 1, c2), 10) || 0) * 60 +
          num(t.slice(c2 + 1));
  }
  if (t.endsWith("ms")) return num(t) / 1000;
  const v = num(t.replace(/[smh]$/, ""));
  return t.endsWith("m") ? v * 60 : t.endsWith("h") ? v * 3600 : v;
}

function ttmlAttr(attrs, name) {
  const m = attrs.match(new RegExp(`(?:^|\\s)(?:[\\w-]+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
  return m ? (m[1] ?? m[2] ?? "") : "";
}

function ttmlToLyrics(ttml) {
  const offset = parseFloat((String(ttml).match(/lyricOffset\s*=\s*"([^"]*)"/) || [])[1]) || 0;
  const bodyAt = String(ttml).search(/<body[\s>]/i);
  const src = bodyAt >= 0 ? String(ttml).slice(bodyAt) : String(ttml);
  const lines = [];
  const plainParts = [];
  const tokenRe = /<(\/?)([A-Za-z][\w:.-]*)([^>]*?)(\/?)>|([^<]+)/g;
  let cur = null;
  let spans = [];
  const timedWords = () => {
    const words = [];
    let word = null;
    const raw = cur.text;
    for (let i = 0; i <= raw.length; i += 1) {
      if (i === raw.length || /\s/.test(raw[i])) {
        if (word) words.push(word);
        word = null;
        continue;
      }
      const mark = cur.marks[i];
      if (!mark) return null;
      if (!word) word = { text: "", begin: mark[0], end: mark[1] };
      word.text += raw[i];
      word.end = mark[1];
    }
    return words;
  };
  const finish = () => {
    if (cur && !cur.skipAll) {
      const text = decodeXmlEntities(cur.text).replace(/\s+/g, " ").trim();
      if (text) {
        plainParts.push(text);
        const begin = cur.begin || cur.firstSpan;
        if (begin) {
          const stamp = (v) => formatLrcTime(Math.max(0, Math.round((parseTtmlTime(v) + offset) * 1000)));
          const words = timedWords();
          const tagged = words?.map((w) => `<${stamp(w.begin)}>${encodeTagSafe(decodeXmlEntities(w.text))}<${stamp(w.end)}>`).join(" ");
          lines.push({
            timeStamp: Math.max(0, Math.round((parseTtmlTime(begin) + offset) * 1000)),
            text: tagged || encodeTagSafe(text),
          });
        }
      }
    }
    cur = null;
  };
  let m;
  while ((m = tokenRe.exec(src))) {
    if (m[5] !== undefined) {
      if (cur && cur.skipDepth === 0) {
        const span = spans[spans.length - 1];
        for (let i = 0; i < m[5].length; i += 1) {
          cur.marks.push(span?.[0] && span?.[1] ? span : null);
        }
        cur.text += m[5];
      }
      continue;
    }
    const closing = m[1] === "/";
    const name = m[2].replace(/^.*:/, "").toLowerCase();
    const attrs = m[3] || "";
    const selfClose = m[4] === "/";
    if (name === "p") {
      if (!closing) {
        finish();
        cur = {
          begin: ttmlAttr(attrs, "begin"),
          firstSpan: "",
          text: "",
          marks: [],
          skipDepth: 0,
          skipAll: ttmlAttr(attrs, "role") === "x-bg",
        };
        spans = [];
        if (selfClose) finish();
      } else {
        finish();
      }
      continue;
    }
    if (!cur) continue;
    if (name === "span") {
      if (closing) spans.pop();
      else if (!selfClose) spans.push([ttmlAttr(attrs, "begin"), ttmlAttr(attrs, "end")]);
      if (!closing) {
        if (!cur.firstSpan) cur.firstSpan = ttmlAttr(attrs, "begin");
        if (cur.skipDepth > 0) {
          if (!selfClose) cur.skipDepth += 1;
        } else if (["x-bg", "x-translation", "x-roman"].includes(ttmlAttr(attrs, "role"))) {
          if (!selfClose) cur.skipDepth = 1;
        }
      } else if (cur.skipDepth > 0) {
        cur.skipDepth -= 1;
      }
    } else if (name === "br" && cur.skipDepth === 0) {
      cur.marks.push(null);
      cur.text += " ";
    }
  }
  finish();
  lines.sort((a, b) => a.timeStamp - b.timeStamp);
  return {
    synced: lines.length ? lines.map((l) => `[${formatLrcTime(l.timeStamp)}]${l.text}`).join("\n") : null,
    plain: plainParts.length ? plainParts.join("\n") : null,
  };
}

async function lyricsApiGet(url, params) {
  const res = await http.get(url, {
    params,
    timeout: LYRICS_TIMEOUT,
    headers: { accept: "application/json", "user-agent": "play-bot (lyrics client)" },
    maxContentLength: 1024 * 1024,
    validateStatus: (status) => status >= 200 && status < 500,
  });
  if (res.status !== 200) return null;
  if (typeof res.data === "string") {
    try {
      return JSON.parse(res.data);
    } catch {
      return null;
    }
  }
  return res.data;
}

async function fetchBetterLyrics({ title, artist, durationSec, album }) {
  if (!title) return null;
  for (const alb of album ? [album, null] : [null]) {
    try {
      const data = await lyricsApiGet(BETTERLYRICS_URL, {
        s: title,
        a: artist || "",
        ...(durationSec ? { d: durationSec } : {}),
        ...(alb ? { al: alb } : {}),
      });
      if (data?.ttml) {
        const { synced, plain } = ttmlToLyrics(data.ttml);
        if (synced || plain) return { synced, plain, source: "BetterLyrics" };
      }
    } catch {
    }
  }
  return null;
}

function unisonResult(data) {
  const body = data?.data;
  const text = body?.lyrics;
  if (!data?.success || !text || !String(text).trim()) return null;
  const format = String(body.format || "").toLowerCase();
  if (format === "ttml") {
    const { synced, plain } = ttmlToLyrics(text);
    return synced || plain ? { synced, plain, source: "Unison" } : null;
  }
  if (format === "lrc" || /\[\d{1,2}:\d{2}/.test(text)) {
    const synced = parseLrc(text).length ? text : null;
    const plain = synced ? lrcToPlain(text) : String(text).trim();
    return { synced, plain, source: "Unison" };
  }
  return { synced: null, plain: String(text).trim(), source: "Unison" };
}

async function fetchUnison({ title, artist, durationSec, album, videoId }) {
  if (videoId) {
    try {
      const r = unisonResult(await lyricsApiGet(UNISON_URL, { v: videoId }));
      if (r) return r;
    } catch {
    }
  }
  if (title) {
    try {
      return unisonResult(
        await lyricsApiGet(UNISON_URL, {
          song: title,
          ...(artist ? { artist } : {}),
          ...(album ? { album } : {}),
          ...(durationSec ? { duration: durationSec } : {}),
        })
      );
    } catch {
    }
  }
  return null;
}

async function ytmLyricsPost(endpoint, body, android = false) {
  const headers = android
    ? {
        "content-type": "application/json",
        "user-agent": "com.google.android.apps.youtube.music/7.16.53 (Linux; U; Android 14) gzip",
      }
    : {
        "content-type": "application/json",
        origin: "https://music.youtube.com",
        referer: "https://music.youtube.com/",
        "user-agent": UA,
      };
  const response = await http.post(
    `${YTM_LYRICS_BASE}/${endpoint}?prettyPrint=false`,
    {
      context: android ? YTM_LYRICS_ANDROID_CONTEXT : YTM_LYRICS_WEB_CONTEXT,
      ...body,
    },
    { headers, timeout: LYRICS_TIMEOUT, maxContentLength: 2 * 1024 * 1024 }
  );
  return response.data;
}

function ytmRunsText(runs) {
  return (runs || []).map((run) => run?.text || "").join("").trim();
}

function ytmSearchVideoId(json) {
  const sections =
    json?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.sectionListRenderer?.contents || [];
  for (const section of sections) {
    const card = section?.musicCardShelfRenderer;
    const cardId =
      card?.title?.runs?.[0]?.navigationEndpoint?.watchEndpoint?.videoId ||
      card?.buttons?.[0]?.buttonRenderer?.command?.watchEndpoint?.videoId;
    if (cardId) return cardId;
    for (const item of section?.musicShelfRenderer?.contents || []) {
      const renderer = item?.musicResponsiveListItemRenderer;
      const id =
        renderer?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
          ?.playNavigationEndpoint?.watchEndpoint?.videoId ||
        renderer?.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]
          ?.navigationEndpoint?.watchEndpoint?.videoId;
      if (id) return id;
    }
  }
  return null;
}

function parseYtmAndroidLyrics(json) {
  const model =
    json?.contents?.elementRenderer?.newElement?.type?.componentType?.model?.timedLyricsModel?.lyricsData;
  if (!model?.timedLyricsData?.length) return null;
  const timed = model.timedLyricsData.map((entry) => ({
    text: String(entry?.lyricLine ?? ""),
    startMs: entry?.cueRange?.startTimeMilliseconds == null ? null : Number(entry.cueRange.startTimeMilliseconds),
  }));
  const synced = timed.filter((line) => Number.isFinite(line.startMs));
  const lrc = synced.length
    ? synced
        .map((line) => {
          const cs = Math.max(0, Math.round(line.startMs / 10));
          const pad = (n) => String(n).padStart(2, "0");
          return `[${pad(Math.floor(cs / 6000))}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}] ${line.text}`;
        })
        .join("\n")
    : null;
  const plain = timed.map((line) => line.text).join("\n").trim();
  return { synced: lrc, plain };
}

function parseYtmWebLyrics(json) {
  for (const section of json?.contents?.sectionListRenderer?.contents || []) {
    const shelf = section?.musicDescriptionShelfRenderer;
    const plain = ytmRunsText(shelf?.description?.runs).replace(/\r\n/g, "\n");
    if (plain) return { synced: null, plain };
  }
  return null;
}

async function fetchYtmMusicLyrics({ videoId, title }) {
  try {
    let id = videoId;
    if (!id && title) {
      const search = await ytmLyricsPost("search", { query: title });
      id = ytmSearchVideoId(search);
    }
    if (!id) return null;
    const next = await ytmLyricsPost("next", { videoId: id });
    const tabs =
      next?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer
        ?.watchNextTabbedResultsRenderer?.tabs || [];
    const lyricsTab = tabs.find((tab) =>
      tab?.tabRenderer?.endpoint?.browseEndpoint?.browseId?.startsWith("MPLYt_")
    );
    const browseId = lyricsTab?.tabRenderer?.endpoint?.browseEndpoint?.browseId;
    if (!browseId) return null;
    let parsed = null;
    try {
      parsed = parseYtmAndroidLyrics(await ytmLyricsPost("browse", { browseId }, true));
    } catch {
    }
    if (!parsed) {
      parsed = parseYtmWebLyrics(await ytmLyricsPost("browse", { browseId }, false));
    }
    if (!parsed || (!parsed.synced && !parsed.plain)) return null;
    return { ...parsed, source: "YouTube Music" };
  } catch {
    return null;
  }
}

async function fetchLrcLib({ title, channel, duration, artist: knownArtist, track: knownTrack, album, tolerance }) {
  try {
    const exact = !!(knownArtist && knownTrack);
    const guess = exact ? null : guessArtistAndTrack(title, channel);
    const artist = exact ? knownArtist : guess.artist;
    const track = exact ? knownTrack : guess.track;
    if (!artist || !track) return null;
    const durationSec = toSeconds(duration);
    const request = (path, params) =>
      http.get(`${LRCLIB_URL}/${path}`, {
        params,
        timeout: LYRICS_TIMEOUT,
        headers: { "user-agent": "play-bot (LrcLib client)" },
        validateStatus: (status) => status === 200 || status === 404,
      });
    const variants = [...new Set([track, cleanTrackText(track)].filter(Boolean))];
    let hit = null;
    for (const candidateTitle of variants) {
      const params = {
        track_name: candidateTitle,
        ...(artist ? { artist_name: artist } : {}),
        ...(exact && album ? { album_name: album } : {}),
        ...(durationSec ? { duration: durationSec } : {}),
      };
      try {
        const res = await request("search", params);
        if (res.status === 200 && Array.isArray(res.data)) {
          hit = pickBestLyrics(res.data, durationSec, {
            track: candidateTitle,
            artist,
            album: exact ? album : null,
            toleranceSec: tolerance ?? LYRICS_AUDIO_TOLERANCE,
          });
          if (hit) break;
        }
      } catch {
      }
    }
    if (!hit && !exact) {
      try {
        const res = await request("search", {
          q: cleanTrackText(title) || track,
          ...(durationSec ? { duration: durationSec } : {}),
        });
        if (res.status === 200 && Array.isArray(res.data)) {
          hit = pickBestLyrics(res.data, durationSec, {
            track,
            artist,
            toleranceSec: tolerance ?? LYRICS_AUDIO_TOLERANCE,
          });
        }
      } catch {
      }
    }
    if (!hit) return null;
    const synced = hit.syncedLyrics || null;
    const plain = hit.plainLyrics || (synced ? lrcToPlain(synced) : null);
    return { synced, plain, source: "LrcLib" };
  } catch {
    return null;
  }
}

async function fetchLyrics(ctx) {
  try {
    const {
      title,
      channel,
      duration,
      artist: knownArtist,
      track: knownTrack,
      album,
      artists,
      videoId,
      audioSec,
    } = ctx;
    const exact = !!(knownArtist && knownTrack);
    const guess = exact ? null : guessArtistAndTrack(title, channel);
    const shared = {
      title: exact ? knownTrack : guess.track,
      artist: exact ? artists || knownArtist : guess.artist,
      durationSec: audioSec || toSeconds(duration),
      album: exact ? album : null,
      videoId: videoId || null,
    };
    const better = Promise.race([
      fetchBetterLyrics(shared),
      sleep(LYRICS_PROVIDER_TIMEOUT).then(() => null),
    ]).catch(() => null);
    const ytmPrimary = await Promise.race([
      fetchYtmMusicLyrics(shared),
      sleep(LYRICS_PROVIDER_TIMEOUT).then(() => null),
    ]);
    const wordSynced = await better;
    if (wordSynced?.synced && hasWordTiming(wordSynced.synced) && syncedFitsAudio(wordSynced.synced, audioSec)) {
      return wordSynced;
    }
    if (ytmPrimary?.synced && syncedFitsAudio(ytmPrimary.synced, audioSec)) {
      return ytmPrimary;
    }
    const providers = [
      () => better,
      () => fetchUnison(shared),
      () =>
        fetchLrcLib(
          audioSec ? { ...ctx, duration: audioSec, tolerance: LYRICS_AUDIO_TOLERANCE } : ctx
        ),
    ];
    const results = await Promise.all(
      providers.map(async (fetchProvider) => {
        try {
          return await Promise.race([
            fetchProvider(),
            sleep(LYRICS_PROVIDER_TIMEOUT).then(() => null),
          ]);
        } catch {
          return null;
        }
      })
    );
    const syncedMatch = results.find((result) => result?.synced && syncedFitsAudio(result.synced, audioSec));
    if (syncedMatch) return syncedMatch;
    const plainMatch = results.find((result) => result?.plain);
    if (plainMatch) return { ...plainMatch, synced: null };
    return ytmPrimary?.plain ? { ...ytmPrimary, synced: null } : null;
  } catch {
    return null;
  }
}

function lyricsContextForCandidate(candidate) {
  const rawTitle = cleanTrackText(candidate.title || "");
  const isYoutubeVideo = candidate.source === "youtube-search";
  const channel = isYoutubeVideo ? "-" : candidate.channel || candidate.artist || "-";
  const suffix = ` - ${candidate.channel || ""}`;
  const trackTitle =
    isYoutubeVideo &&
    candidate.channel &&
    rawTitle.toLowerCase().endsWith(suffix.toLowerCase())
      ? rawTitle.slice(0, -suffix.length).trim()
      : rawTitle;
  return {
    title: trackTitle,
    channel,
    artist: isYoutubeVideo ? null : candidate.artist || null,
    track: isYoutubeVideo ? null : trackTitle || null,
    album: isYoutubeVideo ? null : candidate.album || null,
    artists: isYoutubeVideo ? null : candidate.channel || candidate.artist || null,
    videoId: candidate.id || null,
    duration: candidate.duration || null,
  };
}

function normalizeChosenCandidate(candidate) {
  if (!candidate || candidate.source !== "youtube-search") return candidate;
  const context = lyricsContextForCandidate(candidate);
  return {
    ...candidate,
    title: context.title,
    uploader: candidate.channel || candidate.uploader || null,
    channel: null,
    artist: null,
    album: null,
  };
}

async function findBestCandidateWithLyrics(candidates, maxConcurrent = 2) {
  const queue = (candidates || []).slice(0, 8);
  if (!queue.length) return { candidate: null, lyrics: null };
  const results = new Array(queue.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < queue.length) {
      const index = cursor++;
      const candidate = queue[index];
      try {
        const lyrics = await fetchLyrics(lyricsContextForCandidate(candidate));
        results[index] = { candidate, lyrics };
      } catch {
        results[index] = { candidate, lyrics: null };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(maxConcurrent, queue.length) }, worker));
  const withLyrics = results
    .map((x, index) => ({ ...x, index }))
    .filter((x) => x.lyrics && (x.lyrics.synced || x.lyrics.plain))
    .sort((a, b) => {
      const wordDiff = Number(hasWordTiming(b.lyrics.synced)) - Number(hasWordTiming(a.lyrics.synced));
      if (wordDiff !== 0) return wordDiff;
      const syncDiff = Number(!!b.lyrics.synced) - Number(!!a.lyrics.synced);
      if (syncDiff !== 0) return syncDiff;
      const ytmDiff = Number(b.candidate.source === "ytmusic") - Number(a.candidate.source === "ytmusic");
      if (ytmDiff !== 0) return ytmDiff;
      return a.index - b.index;
    });
  if (withLyrics.length) {
    return {
      candidate: normalizeChosenCandidate(withLyrics[0].candidate),
      lyrics: withLyrics[0].lyrics,
    };
  }
  return { candidate: normalizeChosenCandidate(results[0]?.candidate || queue[0]), lyrics: null };
}

function buildStructuredLyrics(syncedLrc, audioSec = null) {
  const parsed = parseLrc(syncedLrc);
  const lines = [];
  for (let i = 0; i < parsed.length; i += 1) {
    const entry = parsed[i];
    const text = entry.text.replace(/\s+/g, " ").trim();
    if (!text || !/[\p{L}\p{N}]/u.test(text)) continue;
    const nextStart = i + 1 < parsed.length ? parsed[i + 1].timeStamp / 1000 : null;
    const rawStart = entry.timeStamp / 1000;
    if (entry.words && entry.words.length > 0) {
      const words = entry.words
        .map((w) => {
          const s = w.startMs / 1000;
          const e = Math.max(s + 0.04, w.endMs / 1000);
          return { text: w.text, start: s, end: e };
        })
        .filter((w) => w.text.length > 0);
      if (words.length > 0) {
        const start = Math.min(rawStart, words[0].start);
        const end = Math.max(start + 0.05, words[words.length - 1].end);
        lines.push({ start, end, text, words, wordSynced: true });
        continue;
      }
    }
    const tokens = text.split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const maxEnd = audioSec ? Math.min(audioSec, rawStart + MAX_LINE_DURATION_SEC) : rawStart + MAX_LINE_DURATION_SEC;
    const end =
      nextStart !== null && nextStart > rawStart
        ? Math.min(nextStart, maxEnd)
        : Math.max(rawStart + 0.5, maxEnd);
    const span = Math.max(0.25, end - rawStart);
    const totalChars = tokens.reduce((sum, tok) => sum + tok.length, 0) || tokens.length;
    let cursor = rawStart;
    const words = tokens.map((tok, idx) => {
      const share = (tok.length / totalChars) * span;
      const wStart = cursor;
      const wEnd = idx === tokens.length - 1 ? rawStart + span : Math.min(rawStart + span, cursor + share);
      cursor = wEnd;
      return { text: tok, start: wStart, end: Math.max(wStart + 0.04, wEnd) };
    });
    lines.push({ start: rawStart, end: rawStart + span, text, words, wordSynced: false });
  }
  lines.sort((a, b) => a.start - b.start);
  return { lines, hasWordTiming: lines.some((l) => l.wordSynced) };
}

function isYoutubeUrl(input) {
  return YT_URL_RE.test(String(input || ""));
}

export {
  LYRICS_TIMEOUT,
  LYRICS_PROVIDER_TIMEOUT,
  LYRICS_LOOKUP_TIMEOUT,
  LYRICS_AUDIO_TOLERANCE,
  LYRICS_END_SLACK_SECONDS,
  cleanTrackText,
  guessArtistAndTrack,
  parseLrc,
  lrcToPlain,
  hasWordTiming,
  syncedFitsAudio,
  ttmlToLyrics,
  fetchBetterLyrics,
  fetchUnison,
  fetchYtmMusicLyrics,
  fetchLrcLib,
  fetchLyrics,
  lyricsContextForCandidate,
  normalizeChosenCandidate,
  findBestCandidateWithLyrics,
  buildStructuredLyrics,
  isYoutubeUrl,
};
