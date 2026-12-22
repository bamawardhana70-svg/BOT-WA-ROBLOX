const PRESETS = {
  "16:9": {
    ratio: "16:9",
    width: 1024,
    height: 576,
    coverX: 49,
    coverY: 106,
    coverSize: 364,
    coverRadius: 16,
    shadowBlur: 34,
    shadowOffsetY: 14,
    textX: 439,
    textWidth: 561,
    headerTitleY: 118,
    headerArtistY: 144,
    titleSize: 20,
    artistSize: 17,
    lyricsFontSize: 32,
    lyricsLineHeight: 46,
    lyricsBlockGap: 50,
    activeCenterY: 310,
    rowShiftStep: 23,
    rowShiftMax: 46,
    lyricsViewTop: 192,
    lyricsViewBottom: 568,
    fadeTopPx: 34,
    fadeBottomPx: 40,
    viewPadX: 24,
    cachePad: 18,
    bgPad: 72,
    bgBleed: 90,
    bgBlur: 76,
    driftX: 26,
    driftY: 16,
    blurLevels: [0, 1, 2, 4, 8],
    blurScale: 1,
    dotRadius: 6.5,
    dotSpacing: 22,
    dotOffsetX: 2,
    breakDotOffsetY: 14,
    breakPrevGap: 26,
    breakExtraGap: 48,
    introBreakShift: 64,
    activeLiftY: -1.6,
    featherMin: 8,
    featherMax: 18,
    offscreenCullPad: 40,
    overlayStrokeWidth: 1,
  },
  "9:16": {
    ratio: "9:16",
    width: 1080,
    height: 1920,
    coverX: 160,
    coverY: 170,
    coverSize: 760,
    coverRadius: 30,
    shadowBlur: 64,
    shadowOffsetY: 26,
    textX: 100,
    textWidth: 880,
    headerTitleY: 1018,
    headerArtistY: 1070,
    titleSize: 46,
    artistSize: 36,
    lyricsFontSize: 62,
    lyricsLineHeight: 84,
    lyricsBlockGap: 68,
    activeCenterY: 1348,
    rowShiftStep: 42,
    rowShiftMax: 84,
    lyricsViewTop: 1142,
    lyricsViewBottom: 1900,
    fadeTopPx: 66,
    fadeBottomPx: 115,
    viewPadX: 48,
    cachePad: 36,
    bgPad: 110,
    bgBleed: 150,
    bgBlur: 128,
    driftX: 38,
    driftY: 26,
    blurLevels: [0, 2, 4, 8, 16],
    blurScale: 2,
    dotRadius: 12,
    dotSpacing: 40,
    dotOffsetX: 4,
    breakDotOffsetY: 28,
    breakPrevGap: 48,
    breakExtraGap: 88,
    introBreakShift: 116,
    activeLiftY: -3.0,
    featherMin: 16,
    featherMax: 34,
    offscreenCullPad: 80,
    overlayStrokeWidth: 1.5,
  },
};

const SCROLL_DURATION = 0.5;
const SCROLL_LEAD = 0.14;
const BREAK_MIN_GAP = 4.0;

function getLayoutPreset(ratio = "16:9") {
  const key = String(ratio || "16:9").trim();
  const preset = PRESETS[key];
  if (!preset) {
    throw new Error(`Rasio tidak valid ("${key}"). Gunakan 16:9 atau 9:16.`);
  }
  return preset;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function easeInOutCubic(t) {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function clipLyricsToRange(structured, startSec, endSec) {
  const rawLines = structured?.lines || [];
  const clipped = [];
  for (const line of rawLines) {
    if (line.end <= startSec || line.start >= endSec) continue;
    const words = (line.words || []).map((w) => ({
      text: w.text,
      start: w.start - startSec,
      end: Math.max(w.start - startSec + 0.04, w.end - startSec),
    }));
    clipped.push({
      start: line.start - startSec,
      end: line.end - startSec,
      text: line.text,
      wordSynced: !!line.wordSynced,
      words,
    });
  }
  return clipped;
}

function wrapLineWords(ctx, words, maxWidth) {
  const spaceWidth = ctx.measureText(" ").width;
  const rows = [];
  let current = [];
  let cursorX = 0;

  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    const width = ctx.measureText(word.text).width;
    const needsSpace = current.length > 0;
    const projected = needsSpace ? cursorX + spaceWidth + width : width;

    if (needsSpace && projected > maxWidth) {
      rows.push(current);
      current = [];
      cursorX = 0;
    }

    const x = current.length > 0 ? cursorX + spaceWidth : 0;
    current.push({
      text: word.text,
      start: word.start,
      end: word.end,
      x,
      width,
      row: rows.length,
    });
    cursorX = x + width;
  }

  if (current.length) rows.push(current);
  return rows;
}

function computeLayout(ctx, lines, fontSpec, preset = PRESETS["16:9"]) {
  ctx.font = fontSpec;
  const blocks = [];
  let yCursor = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const rows = wrapLineWords(ctx, line.words || [], preset.textWidth);
    const rowCount = Math.max(1, rows.length);
    const height = rowCount * preset.lyricsLineHeight;
    const blockWords = [];
    for (let r = 0; r < rows.length; r += 1) {
      for (const w of rows[r]) {
        blockWords.push({
          ...w,
          y: r * preset.lyricsLineHeight,
        });
      }
    }
    const shift = rowCount > 2 ? Math.min(preset.rowShiftMax, (rowCount - 2) * preset.rowShiftStep) : 0;
    const anchorY = preset.activeCenterY - shift;
    blocks.push({
      index: i,
      start: line.start,
      end: line.end,
      text: line.text,
      wordSynced: line.wordSynced,
      rows,
      rowCount,
      height,
      y: yCursor,
      anchorY,
      words: blockWords,
    });
    yCursor += height + preset.lyricsBlockGap;
  }

  const breaks = [];
  if (blocks.length > 0 && blocks[0].start > BREAK_MIN_GAP) {
    breaks.push({
      start: 0,
      end: blocks[0].start,
      afterIndex: -1,
      nextIndex: 0,
    });
  }
  for (let i = 0; i < blocks.length - 1; i += 1) {
    const gapStart = blocks[i].end;
    const gapEnd = blocks[i + 1].start;
    if (gapEnd - gapStart > BREAK_MIN_GAP) {
      breaks.push({
        start: gapStart,
        end: gapEnd,
        afterIndex: i,
        nextIndex: i + 1,
      });
    }
  }

  return {
    blocks,
    breaks,
    totalHeight: Math.max(0, yCursor - preset.lyricsBlockGap),
  };
}

function buildTimeline(layout, preset = PRESETS["16:9"]) {
  const { blocks, breaks } = layout;
  const switches = blocks.map((b, i) => {
    if (i === 0) return -Infinity;
    const prevStart = blocks[i - 1].start;
    const minSwitch = prevStart + 0.12;
    return Math.max(minSwitch, b.start - SCROLL_LEAD);
  });

  const targetScrollForIndex = (idx) => {
    const block = blocks[clamp(idx, 0, blocks.length - 1)];
    if (!block) return 0;
    return block.anchorY - block.y;
  };

  let blockPtr = 0;
  let breakPtr = 0;

  return {
    stateAt(t) {
      if (!blocks.length) {
        return {
          activeIndex: -1,
          activePos: 0,
          scrollY: 0,
          inBreak: false,
          breakProgress: 0,
          breakFade: 0,
          breakAfterIndex: -1,
          breakExtraGap: 0,
          breakY: preset.activeCenterY + preset.breakDotOffsetY,
          lineStarted: false,
        };
      }

      while (blockPtr + 1 < blocks.length && t >= switches[blockPtr + 1]) {
        blockPtr += 1;
      }
      while (blockPtr > 0 && t < switches[blockPtr]) {
        blockPtr -= 1;
      }

      const activeIndex = blockPtr;
      let activePos = activeIndex;
      let scrollY = targetScrollForIndex(activeIndex);

      if (activeIndex > 0) {
        const sw = switches[activeIndex];
        const elapsed = t - sw;
        if (elapsed >= 0 && elapsed < SCROLL_DURATION) {
          const e = easeInOutCubic(elapsed / SCROLL_DURATION);
          const fromScroll = targetScrollForIndex(activeIndex - 1);
          const toScroll = targetScrollForIndex(activeIndex);
          scrollY = fromScroll + (toScroll - fromScroll) * e;
          activePos = activeIndex - 1 + e;
        }
      }

      while (breakPtr + 1 < breaks.length && t >= breaks[breakPtr].end) {
        breakPtr += 1;
      }
      while (breakPtr > 0 && t < breaks[breakPtr].start) {
        breakPtr -= 1;
      }

      const br = breaks[breakPtr];
      let inBreak = false;
      let breakProgress = 0;
      let breakFade = 0;
      let breakAfterIndex = -1;
      let breakExtraGap = 0;
      if (br && t >= br.start + 0.35 && t <= br.end - 0.3) {
        inBreak = true;
        breakAfterIndex = br.afterIndex;
        const innerStart = br.start + 0.35;
        const innerEnd = br.end - 0.3;
        const span = Math.max(0.1, innerEnd - innerStart);
        breakProgress = clamp((t - innerStart) / span, 0, 1);
        const fadeIn = clamp((t - innerStart) / 0.35, 0, 1);
        const fadeOut = clamp((innerEnd - t) / 0.35, 0, 1);
        breakFade = easeInOutCubic(Math.min(fadeIn, fadeOut));
        if (br.afterIndex === -1) {
          activePos = -0.75 * breakFade;
          scrollY = targetScrollForIndex(0) + preset.introBreakShift * breakFade;
          breakExtraGap = 0;
        } else {
          const prevBlock = blocks[br.afterIndex];
          const baseScroll = targetScrollForIndex(br.afterIndex);
          const breakTargetScroll = (preset.activeCenterY - preset.breakPrevGap) - (prevBlock.y + prevBlock.height);
          scrollY = baseScroll + (breakTargetScroll - baseScroll) * breakFade;
          breakExtraGap = preset.breakExtraGap * breakFade;
          activePos = br.afterIndex + 0.65 * breakFade;
        }
      }

      const firstBlock = blocks[0];
      const lineStarted = !(t < firstBlock.start && firstBlock.start > 0.25);

      return {
        activeIndex,
        activePos,
        scrollY,
        inBreak,
        breakProgress,
        breakFade,
        breakAfterIndex,
        breakExtraGap,
        breakY: preset.activeCenterY + preset.breakDotOffsetY,
        lineStarted,
      };
    },
  };
}

function opacityForDistance(dist) {
  if (dist <= 0.5) return 0.38;
  if (dist <= 1.0) return 0.38 - (dist - 0.5) * 0.04;
  if (dist <= 2.0) return 0.36 - (dist - 1.0) * 0.11;
  if (dist <= 3.0) return 0.25 - (dist - 2.0) * 0.09;
  return clamp(0.16 - (dist - 3.0) * 0.06, 0.06, 0.16);
}

function blurForDistance(dist, preset = PRESETS["16:9"]) {
  const s = preset.blurScale;
  if (dist <= 0.12) return 0;
  if (dist <= 1.0) return ((dist - 0.12) / 0.88) * 1.1 * s;
  if (dist <= 2.0) return (1.1 + (dist - 1.0) * 2.9) * s;
  if (dist <= 3.0) return (4.0 + (dist - 2.0) * 4.0) * s;
  return 8.0 * s;
}

const DEFAULT_PRESET = PRESETS["16:9"];

const WIDTH = DEFAULT_PRESET.width;
const HEIGHT = DEFAULT_PRESET.height;
const COVER_X = DEFAULT_PRESET.coverX;
const COVER_Y = DEFAULT_PRESET.coverY;
const COVER_SIZE = DEFAULT_PRESET.coverSize;
const COVER_RADIUS = DEFAULT_PRESET.coverRadius;
const TEXT_X = DEFAULT_PRESET.textX;
const TEXT_WIDTH = DEFAULT_PRESET.textWidth;
const HEADER_TITLE_Y = DEFAULT_PRESET.headerTitleY;
const HEADER_ARTIST_Y = DEFAULT_PRESET.headerArtistY;
const LYRICS_FONT_SIZE = DEFAULT_PRESET.lyricsFontSize;
const LYRICS_LINE_HEIGHT = DEFAULT_PRESET.lyricsLineHeight;
const LYRICS_BLOCK_GAP = DEFAULT_PRESET.lyricsBlockGap;
const ACTIVE_CENTER_Y = DEFAULT_PRESET.activeCenterY;
const LYRICS_VIEW_TOP = DEFAULT_PRESET.lyricsViewTop;
const LYRICS_VIEW_BOTTOM = DEFAULT_PRESET.lyricsViewBottom;
const BLUR_LEVELS = DEFAULT_PRESET.blurLevels;
export {
  PRESETS,
  WIDTH,
  HEIGHT,
  COVER_X,
  COVER_Y,
  COVER_SIZE,
  COVER_RADIUS,
  TEXT_X,
  TEXT_WIDTH,
  HEADER_TITLE_Y,
  HEADER_ARTIST_Y,
  LYRICS_FONT_SIZE,
  LYRICS_LINE_HEIGHT,
  LYRICS_BLOCK_GAP,
  ACTIVE_CENTER_Y,
  LYRICS_VIEW_TOP,
  LYRICS_VIEW_BOTTOM,
  SCROLL_DURATION,
  BLUR_LEVELS,
  getLayoutPreset,
  clamp,
  easeInOutCubic,
  clipLyricsToRange,
  computeLayout,
  buildTimeline,
  opacityForDistance,
  blurForDistance,
};
