import axios from "axios";
import crypto from "node:crypto";

const YT_URL_RE = /(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)([\w-]{11})/i;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SEARCH_TIMEOUT = 15_000;
const RETRY_COUNT = 2;
const RETRY_DELAY = 900;
const MAX_DURATION_SECONDS = 22 * 60;
const YTM_URL = "https://music.youtube.com/youtubei/v1";
const YTM_HL = process.env.YTM_HL || "en";
const YTM_GL = process.env.YTM_GL || "US";
const YTM_COOKIE = process.env.YTM_COOKIE || "";
const YTM_ARTIST_PAGES = ["MUSIC_PAGE_TYPE_ARTIST", "MUSIC_PAGE_TYPE_USER_CHANNEL"];

const LYRIC_TITLE_PENALTY_RE = /(?:\(\s*(?:lyrics?|lyric\s+video|visualizer|karaoke|audio\s+only|official\s+lyric\s+video)\s*\)|\[\s*(?:lyrics?|lyric\s+video|visualizer|karaoke|audio\s+only|official\s+lyric\s+video)\s*\]|\b(?:lyric\s+video|visualizer|karaoke|made\s+famous\s+by|in\s+the\s+style\s+of|originally\s+performed\s+by|tribute\s+to|piano\s+ver(?:si|is)on)\b)/i;
const LYRIC_CHANNEL_PENALTY_RE = /\b(?:7clouds|unique\s+vibes|royal\s+music|latinnow|vibesonly|dope\s+lyrics|shadow\s+music|taz\s+network|lyrics?\s*(?:hd|4k|zone|world|hub|cloud|channel|tv|music)?)\b/i;
const ALT_VERSION_WORDS = ["live", "acoustic", "remix", "sped", "slowed", "reverb", "cover", "karaoke", "instrumental", "demo", "mashup", "piano", "tribute", "lullaby"];

const http = axios.create({
  headers: { "user-agent": UA },
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function durationToSeconds(text) {
  if (!text) return null;
  const parts = String(text).trim().split(":").map(Number);
  if (!parts.length || parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

function toSeconds(value) {
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? Math.round(value) : null;
  const text = String(value).trim();
  if (text.includes(":")) return durationToSeconds(text);
  const n = Number(text);
  return Number.isFinite(n) ? Math.round(n) : null;
}

async function withRetry(fn, signal, retries = RETRY_COUNT) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (signal?.aborted) throw new Error("aborted");
    try {
      return await fn(signal);
    } catch (err) {
      lastErr = err;
      if (signal?.aborted) throw err;
      if (attempt < retries) await sleep(RETRY_DELAY * (attempt + 1));
    }
  }
  throw lastErr;
}

function normalizeForMatch(text) {
  return String(text || "")
    .normalize("NFKD")
    .toLocaleLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeSearchMatch(text) {
  return String(text || "")
    .normalize("NFKD")
    .toLocaleLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[‘’'`]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\b(?:featuring|feat|ft)\b/g, "feat")
    .replace(/\s+/g, " ")
    .trim();
}

function editDistanceAtMostOne(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 5) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) {
      i += 1;
    } else if (b.length > a.length) {
      j += 1;
    } else if (
      i + 1 < a.length &&
      j + 1 < b.length &&
      a[i] === b[j + 1] &&
      a[i + 1] === b[j]
    ) {
      i += 2;
      j += 2;
    } else {
      i += 1;
      j += 1;
    }
  }
  if (i < a.length || j < b.length) edits += 1;
  return edits <= 1;
}

function hasMatchingToken(token, tokens) {
  return tokens.some((item) => editDistanceAtMostOne(token, item));
}

function collapseSplitTokens(qTokens, targetTokens) {
  const joinedTarget = new Set(targetTokens);
  for (let i = 0; i < targetTokens.length - 1; i += 1) {
    joinedTarget.add(targetTokens[i] + targetTokens[i + 1]);
  }
  const merged = [];
  for (let i = 0; i < qTokens.length; i += 1) {
    if (
      i + 1 < qTokens.length &&
      !hasMatchingToken(qTokens[i], targetTokens) &&
      !hasMatchingToken(qTokens[i + 1], targetTokens) &&
      hasMatchingToken(qTokens[i] + qTokens[i + 1], targetTokens)
    ) {
      merged.push(qTokens[i] + qTokens[i + 1]);
      i += 1;
    } else {
      merged.push(qTokens[i]);
    }
  }
  return { merged, joinedTarget: [...joinedTarget] };
}

function isLyricVideoCandidate(candidate) {
  const title = String(candidate?.title || "");
  const channel = String(candidate?.channel || candidate?.artist || "");
  if (LYRIC_TITLE_PENALTY_RE.test(title)) return true;
  if (candidate?.source !== "ytmusic" && /\blyrics?\b/i.test(title)) return true;
  if (candidate?.source !== "ytmusic" && LYRIC_CHANNEL_PENALTY_RE.test(channel)) return true;
  if (/\blyrics$/i.test(channel.trim())) return true;
  return false;
}

function scoreSearchCandidate(query, candidate) {
  const q = normalizeSearchMatch(query);
  const title = normalizeSearchMatch(candidate?.title || "");
  const artist = normalizeSearchMatch(candidate?.artist || candidate?.channel || "");
  if (!q || !title) return -1;
  const rawQTokens = [...new Set(q.split(" ").filter((x) => x.length > 1))];
  const titleTokens = [...new Set(title.split(" ").filter(Boolean))];
  const artistTokens = [...new Set(artist.split(" ").filter(Boolean))];
  const allTokens = [...new Set(`${title} ${artist}`.split(" ").filter(Boolean))];
  if (!rawQTokens.length) return -1;
  const { merged: qTokens, joinedTarget: expandedAll } = collapseSplitTokens(rawQTokens, allTokens);
  const expandedTitle = collapseSplitTokens([], titleTokens).joinedTarget;
  const expandedArtist = collapseSplitTokens([], artistTokens).joinedTarget;
  const titleHits = qTokens.filter((token) => hasMatchingToken(token, expandedTitle)).length;
  const allHits = qTokens.filter((token) => hasMatchingToken(token, expandedAll)).length;
  const artistMatches = qTokens.filter((token) => hasMatchingToken(token, expandedArtist)).length;
  const nonArtistTokens = qTokens.filter((token) => !hasMatchingToken(token, expandedArtist));
  const titleCoverage = nonArtistTokens.length
    ? nonArtistTokens.filter((token) => hasMatchingToken(token, expandedTitle)).length / nonArtistTokens.length
    : titleHits / qTokens.length;
  const totalCoverage = allHits / qTokens.length;
  if (titleHits === 0 || titleCoverage < 0.5 || totalCoverage < 0.95) return -1;
  const exactTitle = title === q ? 1 : 0;
  const artistBonus = artistMatches > 0 ? 0.08 : 0;
  const durationBonus = candidate?.durationSec ? 0.01 : 0;
  const ytmBonus = candidate?.source === "ytmusic" ? 0.12 : 0;
  const penalty = isLyricVideoCandidate(candidate) ? 0.45 : 0;
  const altVersionPenalty = ALT_VERSION_WORDS.some(
    (word) => titleTokens.includes(word) && !qTokens.includes(word)
  ) ? 0.18 : 0;
  return totalCoverage * 0.7 + titleCoverage * 0.2 + exactTitle * 0.09 + artistBonus + durationBonus + ytmBonus - penalty - altVersionPenalty;
}

function ytmThumb(url) {
  if (url && /googleusercontent\.com|ggpht\.com/.test(url)) {
    return url.replace(/=w\d+-h\d+[^/]*$/, "=w544-h544-l90-rj");
  }
  return url || null;
}

function ytmPageType(run) {
  return run?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs
    ?.browseEndpointContextMusicConfig?.pageType;
}

function ytmRunsText(runs) {
  return (runs || []).map((r) => r?.text || "").join("").trim();
}

function ytmSections(json) {
  return (
    json?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.sectionListRenderer?.contents ||
    json?.contents?.sectionListRenderer?.contents ||
    []
  );
}

function ytmNavPageType(nav) {
  return nav?.browseEndpoint?.browseEndpointContextSupportedConfigs
    ?.browseEndpointContextMusicConfig?.pageType;
}

function ytmCardNav(card) {
  return card?.onTap || card?.title?.runs?.[0]?.navigationEndpoint;
}

function ytmCardIsArtist(card) {
  return YTM_ARTIST_PAGES.includes(ytmNavPageType(ytmCardNav(card)));
}

function parseYtmItem(item) {
  const runsOf = (col) => col?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
  const flex = item.flexColumns || [];
  const titleRuns = runsOf(flex[0]);
  const title = titleRuns.map((r) => r.text).join("").trim();
  const videoId =
    item.playlistItemData?.videoId ||
    titleRuns.find((r) => r.navigationEndpoint?.watchEndpoint?.videoId)?.navigationEndpoint
      .watchEndpoint.videoId ||
    item.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
      ?.playNavigationEndpoint?.watchEndpoint?.videoId;
  if (!videoId || !title) return null;
  const metaRuns = flex.slice(1).flatMap(runsOf);
  const artists = metaRuns
    .filter((r) => YTM_ARTIST_PAGES.includes(ytmPageType(r)))
    .map((r) => r.text.trim())
    .filter(Boolean);
  const album = metaRuns.find((r) => ytmPageType(r) === "MUSIC_PAGE_TYPE_ALBUM")?.text?.trim() || null;
  if (!artists.length) {
    const first = [];
    for (const r of metaRuns) {
      if (/^\s*[•·‧]\s*$/.test(r.text)) break;
      first.push(r.text);
    }
    const text = first.join("").trim();
    if (text && !/^(song|video|episode)$/i.test(text)) {
      artists.push(...text.split(/\s*(?:,|&)\s*/).filter(Boolean));
    }
  }
  const durationText =
    [...metaRuns]
      .reverse()
      .map((r) => r.text.trim())
      .find((t) => /^\d{1,2}:\d{2}(?::\d{2})?$/.test(t)) || null;
  const rawThumb = item.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)[0]?.url || null;
  return {
    id: videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    title,
    channel: artists.join(", ") || null,
    artist: artists[0] || null,
    album,
    duration: durationText,
    durationSec: durationText ? durationToSeconds(durationText) : null,
    thumbnail: ytmThumb(rawThumb),
    source: "ytmusic",
  };
}

function parseYtmCard(card) {
  const title = ytmRunsText(card.title?.runs);
  const videoId = ytmCardNav(card)?.watchEndpoint?.videoId;
  if (!videoId || !title) return null;
  const runs = card.subtitle?.runs || [];
  const artists = runs
    .filter((r) => YTM_ARTIST_PAGES.includes(ytmPageType(r)))
    .map((r) => r.text.trim())
    .filter(Boolean);
  const album = runs.find((r) => ytmPageType(r) === "MUSIC_PAGE_TYPE_ALBUM")?.text?.trim() || null;
  if (!artists.length) {
    const segments = [[]];
    for (const r of runs) {
      if (/^\s*[•·‧]\s*$/.test(r.text)) segments.push([]);
      else segments[segments.length - 1].push(r.text);
    }
    const guess = (segments[1] || []).join("").trim();
    if (guess && !/^\d{1,2}:\d{2}/.test(guess)) {
      artists.push(...guess.split(/\s*(?:,|&)\s*/).filter(Boolean));
    }
  }
  const durationText =
    [...runs]
      .reverse()
      .map((r) => r.text.trim())
      .find((t) => /^\d{1,2}:\d{2}(?::\d{2})?$/.test(t)) || null;
  const rawThumb = card.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)[0]?.url || null;
  const subtitleHead = ytmRunsText(runs.slice(0, 1));
  const type = findStringByKey(card, "musicVideoType") || "";
  const isSong = /^song$/i.test(subtitleHead) || /_ATV$/.test(type);
  return {
    id: videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    title,
    channel: artists.join(", ") || null,
    artist: artists[0] || null,
    album,
    duration: durationText,
    durationSec: durationText ? durationToSeconds(durationText) : null,
    thumbnail: ytmThumb(rawThumb),
    source: "ytmusic",
    isSong,
  };
}

function ytmSearchHeaders() {
  const headers = {
    "content-type": "application/json",
    origin: "https://music.youtube.com",
    referer: "https://music.youtube.com/",
    "x-origin": "https://music.youtube.com",
    cookie: "CONSENT=YES+1; SOCS=CAI",
  };
  if (YTM_COOKIE) {
    const sapisid =
      YTM_COOKIE.match(/(?:^|;\s*)SAPISID=([^;]+)/)?.[1] ||
      YTM_COOKIE.match(/(?:^|;\s*)__Secure-3PAPISID=([^;]+)/)?.[1];
    headers.cookie = YTM_COOKIE;
    if (sapisid) {
      const ts = Math.floor(Date.now() / 1000);
      const hash = crypto
        .createHash("sha1")
        .update(`${ts} ${sapisid} https://music.youtube.com`)
        .digest("hex");
      headers.authorization = `SAPISIDHASH ${ts}_${hash}`;
      headers["x-goog-authuser"] = "0";
    }
  }
  return headers;
}

function findStringByKey(node, key) {
  if (Array.isArray(node)) {
    for (const n of node) {
      const r = findStringByKey(n, key);
      if (r) return r;
    }
  } else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (k === key && typeof v === "string") return v;
      const r = findStringByKey(v, key);
      if (r) return r;
    }
  }
  return null;
}

function ytmItemKind(entry, shelfTitle) {
  if (/^(songs?|tracks?)$/i.test(shelfTitle)) return "song";
  if (/^videos?$/i.test(shelfTitle)) return "video";
  if (shelfTitle) return null;
  const label = entry?.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.text?.trim();
  if (/^song$/i.test(label || "")) return "song";
  if (/^video$/i.test(label || "")) return "video";
  const type = findStringByKey(entry, "musicVideoType") || "";
  if (/_ATV$/.test(type)) return "song";
  if (/_(OMV|UGC|OFFICIAL_SOURCE_MUSIC)$/.test(type)) return "video";
  return null;
}

function ytmClientVersion() {
  const d = new Date(Date.now() - 24 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `1.${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}.01.00`;
}

async function searchYtMusic(query, signal) {
  const { data: json } = await http.post(
    `${YTM_URL}/search`,
    {
      context: {
        client: {
          clientName: "WEB_REMIX",
          clientVersion: ytmClientVersion(),
          hl: YTM_HL,
          gl: YTM_GL,
        },
        user: {},
      },
      query,
    },
    {
      params: { prettyPrint: false },
      timeout: SEARCH_TIMEOUT,
      signal,
      headers: ytmSearchHeaders(),
    }
  );
  const songsShelf = [];
  let topSong = null;
  const walk = (node, shelfTitle = "") => {
    if (Array.isArray(node)) {
      node.forEach((n) => walk(n, shelfTitle));
      return;
    }
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "musicCardShelfRenderer") {
        const card = parseYtmCard(value);
        if (card && card.isSong) {
          topSong = { ...card, pickedFrom: "top-card" };
        }
        const cardArtist = ytmCardIsArtist(value) ? ytmRunsText(value.title?.runs) : null;
        for (const entry of value.contents || []) {
          const inner = entry?.musicResponsiveListItemRenderer;
          if (!inner) continue;
          const kind = ytmItemKind(inner, "");
          if (kind !== "song") continue;
          const item = parseYtmItem(inner);
          if (!item) continue;
          if (!item.artist && cardArtist) {
            item.artist = cardArtist;
            item.channel = cardArtist;
          }
          songsShelf.push({ ...item, pickedFrom: `songs-shelf #${songsShelf.length + 1}` });
        }
      } else if (key === "musicShelfRenderer") {
        walk(value?.contents, ytmRunsText(value?.title?.runs));
      } else if (key === "musicResponsiveListItemRenderer") {
        const kind = ytmItemKind(value, shelfTitle);
        if (kind === "song") {
          const item = parseYtmItem(value);
          if (item) {
            songsShelf.push({ ...item, pickedFrom: `songs-shelf #${songsShelf.length + 1}` });
          }
        }
      } else {
        walk(value, shelfTitle);
      }
    }
  };
  walk(ytmSections(json));
  if (topSong && !songsShelf.some((item) => item.id === topSong.id)) {
    songsShelf.unshift(topSong);
  }
  if (!songsShelf.length) {
    throw new Error(`no matching item in the YouTube Music Tracks shelf for "${query}"`);
  }
  const seen = new Set();
  const playable = songsShelf
    .filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)))
    .filter((c) => c.durationSec === null || c.durationSec <= MAX_DURATION_SECONDS)
    .map((candidate) => ({ candidate, score: scoreSearchCandidate(query, candidate) }))
    .filter((item) => item.score >= 0)
    .sort((a, b) => b.score - a.score);
  if (!playable.length) {
    throw new Error(`no confidently matching YouTube Music Tracks item for "${query}"`);
  }
  return playable.slice(0, 8).map(({ candidate }) => candidate);
}

async function getYoutubeSuggestions(query, signal) {
  try {
    const { data } = await http.get("https://suggestqueries.google.com/complete/search", {
      params: { client: "firefox", ds: "yt", q: query },
      timeout: 5000,
      signal,
    });
    return Array.isArray(data?.[1])
      ? data[1].filter((x) => typeof x === "string" && x.trim()).slice(0, 4)
      : [];
  } catch {
    return [];
  }
}

async function searchYoutube(query, signal, returnAll = false) {
  const directId = String(query || "").match(YT_URL_RE)?.[1];
  if (directId) {
    return {
      id: directId,
      url: `https://www.youtube.com/watch?v=${directId}`,
      title: null,
      channel: null,
      artist: null,
      album: null,
      duration: null,
      durationSec: null,
      thumbnail: null,
      source: "youtube-url",
    };
  }
  const { data: html } = await http.get("https://www.youtube.com/results", {
    params: { search_query: query, hl: "en", gl: "US" },
    timeout: SEARCH_TIMEOUT,
    signal,
    headers: {
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
      "accept-language": "en-US,en;q=0.9",
      cookie: "CONSENT=YES+1; PREF=hl=en&gl=US;",
    },
  });
  const match =
    html.match(/var ytInitialData\s*=\s*(\{.+?\});\s*<\/script>/s) ||
    html.match(/var ytInitialData\s*=\s*(\{.+?\});/s) ||
    html.match(/window\["ytInitialData"\]\s*=\s*(\{.+?\});/s);
  if (!match) {
    if (/consent\.youtube\.com|Before you continue/i.test(html)) {
      throw new Error("blocked by YouTube consent page");
    }
    throw new Error("failed to load YouTube search results");
  }
  let json;
  try {
    json = JSON.parse(match[1]);
  } catch {
    throw new Error("failed to parse YouTube search results");
  }
  const contents =
    json?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
      ?.contents?.[0]?.itemSectionRenderer?.contents || [];
  const candidates = [];
  for (const c of contents) {
    const d = c?.videoRenderer;
    if (!d?.videoId) continue;
    const title = d.title?.runs?.map((r) => r.text).join("") || "";
    const duration = d.lengthText?.simpleText || null;
    candidates.push({
      id: d.videoId,
      url: `https://www.youtube.com/watch?v=${d.videoId}`,
      title: title || null,
      channel: d.ownerText?.runs?.[0]?.text || null,
      artist: d.ownerText?.runs?.[0]?.text || null,
      duration,
      durationSec: duration ? durationToSeconds(duration) : null,
      thumbnail: d.thumbnail?.thumbnails?.slice(-1)[0]?.url || null,
      source: "youtube-search",
    });
    if (candidates.length >= 10) break;
  }
  if (!candidates.length) {
    throw new Error(`no YouTube results found for "${query}"`);
  }
  const withinLimit = candidates.filter((c) => c.durationSec === null || c.durationSec <= MAX_DURATION_SECONDS);
  if (!withinLimit.length) {
    throw new Error("all results exceed duration limit");
  }
  const nonLyric = withinLimit.filter((c) => !isLyricVideoCandidate(c));
  const pool = nonLyric.length ? nonLyric : withinLimit;
  const ranked = pool
    .map((candidate) => ({ candidate, score: scoreSearchCandidate(query, candidate) }))
    .filter((item) => item.score >= 0)
    .sort((a, b) => b.score - a.score);
  if (!ranked.length) {
    throw new Error(`no confidently matching YouTube result for "${query}"`);
  }
  return returnAll ? ranked.slice(0, 8).map((item) => item.candidate) : ranked[0].candidate;
}

async function fetchYtmTrackMeta(videoId, signal) {
  try {
    const { data: json } = await http.post(
      `${YTM_URL}/next`,
      {
        context: {
          client: {
            clientName: "WEB_REMIX",
            clientVersion: ytmClientVersion(),
            hl: YTM_HL,
            gl: YTM_GL,
          },
          user: {},
        },
        videoId,
      },
      {
        params: { prettyPrint: false },
        timeout: SEARCH_TIMEOUT,
        signal,
        headers: ytmSearchHeaders(),
      }
    );
    const tabs =
      json?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer
        ?.watchNextTabbedResultsRenderer?.tabs || [];
    const queue =
      tabs[0]?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents || [];
    const entry = queue.find((c) => c?.playlistPanelVideoRenderer?.videoId === videoId) || queue[0];
    const v = entry?.playlistPanelVideoRenderer;
    if (!v) return null;
    const title = ytmRunsText(v.title?.runs) || null;
    const bylineRuns = v.longBylineText?.runs || v.shortBylineText?.runs || [];
    const artists = bylineRuns
      .filter((r) => YTM_ARTIST_PAGES.includes(ytmPageType(r)))
      .map((r) => r.text.trim())
      .filter(Boolean);
    const fallbackArtist = ytmRunsText(v.shortBylineText?.runs).split(/\s*[•·‧]\s*/)[0]?.trim() || null;
    const album = bylineRuns.find((r) => ytmPageType(r) === "MUSIC_PAGE_TYPE_ALBUM")?.text?.trim() || null;
    const duration = ytmRunsText(v.lengthText?.runs) || v.lengthText?.simpleText || null;
    const rawThumb = v.thumbnail?.thumbnails?.slice(-1)[0]?.url || null;
    const isSquareThumb = !!(rawThumb && /googleusercontent\.com|ggpht\.com/.test(rawThumb));
    return {
      id: videoId,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      title,
      channel: artists.join(", ") || fallbackArtist,
      artist: artists[0] || fallbackArtist,
      album,
      duration,
      durationSec: duration ? durationToSeconds(duration) : null,
      thumbnail: ytmThumb(rawThumb),
      source: isSquareThumb ? "ytmusic" : "youtube-url",
    };
  } catch {
    return null;
  }
}

async function resolveOfficialCover(candidate, signal) {
  if (candidate?.source === "ytmusic" && candidate?.thumbnail && /googleusercontent\.com|ggpht\.com/.test(candidate.thumbnail)) {
    return ytmThumb(candidate.thumbnail);
  }
  const cleanTitle = String(candidate?.title || "")
    .replace(/\(.*?\)|\[.*?\]|【.*?】/g, " ")
    .replace(/\b(official|lyrics?|lyric video|music video|video|audio|mv|hd|4k|visualizer)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const artist = String(candidate?.artist || candidate?.channel || "")
    .replace(/\s*-\s*Topic$/i, "")
    .replace(/VEVO$/i, "")
    .trim();
  const query = [artist, cleanTitle].filter(Boolean).join(" ");
  if (query) {
    try {
      const items = await searchYtMusic(query, signal);
      const best = items.find((item) => item.thumbnail && /googleusercontent\.com|ggpht\.com/.test(item.thumbnail)) || items[0];
      if (best?.thumbnail) return ytmThumb(best.thumbnail);
    } catch {
    }
  }
  return ytmThumb(candidate?.thumbnail);
}

async function searchYtMusicCandidates(query, signal) {
  const suggestions = (await getYoutubeSuggestions(query, signal)).slice(0, 2);
  const queries = [...new Set([query, ...suggestions])].slice(0, 4);
  const unique = new Map();
  for (const q of queries) {
    try {
      const items = await searchYtMusic(q, signal);
      for (const item of items) {
        if (!unique.has(item.id)) unique.set(item.id, { ...item, searchQuery: q });
      }
    } catch {
    }
  }
  if (!unique.size) {
    const fallbackQueries = [...new Set([query, ...suggestions, `${query} lyrics`])].slice(0, 3);
    for (const q of fallbackQueries) {
      try {
        const items = await searchYoutube(q, signal, true);
        for (const item of items) {
          if (item?.id && !unique.has(item.id)) {
            unique.set(item.id, {
              ...item,
              artist: item.channel || null,
              source: "youtube-search",
              pickedFrom: "YouTube fallback search",
              searchQuery: q,
            });
          }
        }
      } catch {
      }
    }
  }
  return [...unique.values()]
    .map((candidate) => ({
      candidate,
      score: Math.max(
        scoreSearchCandidate(query, candidate),
        candidate.source === "ytmusic" ? -1 : scoreSearchCandidate(`${query} lyrics`, candidate)
      ),
    }))
    .filter((x) => x.score >= 0)
    .sort((a, b) => {
      const ytmDiff = Number(b.candidate.source === "ytmusic") - Number(a.candidate.source === "ytmusic");
      if (ytmDiff !== 0) return ytmDiff;
      return b.score - a.score;
    })
    .slice(0, 8)
    .map((x) => x.candidate);
}

export {
  YT_URL_RE,
  UA,
  SEARCH_TIMEOUT,
  RETRY_COUNT,
  RETRY_DELAY,
  MAX_DURATION_SECONDS,
  http,
  sleep,
  durationToSeconds,
  toSeconds,
  withRetry,
  normalizeForMatch,
  normalizeSearchMatch,
  isLyricVideoCandidate,
  scoreSearchCandidate,
  ytmThumb,
  searchYtMusic,
  getYoutubeSuggestions,
  searchYoutube,
  searchYtMusicCandidates,
  fetchYtmTrackMeta,
  resolveOfficialCover,
};
