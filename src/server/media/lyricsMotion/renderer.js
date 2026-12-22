import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { createCanvas, loadImage, GlobalFonts } from "@napi-rs/canvas";
import {
  PRESETS,
  clamp,
  computeLayout,
  buildTimeline,
  opacityForDistance,
  blurForDistance,
} from "./layout.js";

const FADE_IN_SEC = 0.5;
const FADE_OUT_SEC = 1.2;

let registeredFonts = null;

function querySystemFonts() {
  const found = [];
  try {
    const res = spawnSync("fc-list", [":", "family", "style", "file"], {
      encoding: "utf8",
      timeout: 4000,
    });
    if (res.status === 0 && res.stdout) {
      for (const line of res.stdout.split(/\r?\n/)) {
        const match = line.match(/^([^:]+):\s*([^:]+):style=(.+)$/);
        if (match) {
          found.push({
            file: match[1].trim(),
            family: match[2].trim(),
            style: match[3].trim(),
          });
        }
      }
    }
  } catch {
  }
  return found;
}

function pickFontFile(fonts, patterns, styleRe, fallbackPaths) {
  for (const pat of patterns) {
    const hit = fonts.find(
      (f) =>
        pat.test(f.family) &&
        styleRe.test(f.style) &&
        !/\b(?:italic|oblique|condensed)\b/i.test(f.style) &&
        /\.(otf|ttf)$/i.test(f.file) &&
        fs.existsSync(f.file)
    );
    if (hit) return hit.file;
  }
  for (const p of fallbackPaths) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function ensureFonts() {
  if (registeredFonts) return registeredFonts;
  const fonts = querySystemFonts();
  const preferred = [
    /^inter$/i,
    /^sf pro/i,
    /^helvetica neue$/i,
    /^nimbus sans$/i,
    /^liberation sans$/i,
    /^noto sans$/i,
    /^roboto$/i,
    /^dejavu sans$/i,
  ];
  const boldPath = pickFontFile(
    fonts,
    preferred,
    /\b(?:bold|semibold|demibold)\b/i,
    [
      "/usr/share/fonts/opentype/urw-base35/NimbusSans-Bold.otf",
      "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    ]
  );
  const regularPath = pickFontFile(
    fonts,
    preferred,
    /\b(?:medium|regular|book)\b/i,
    [
      "/usr/share/fonts/opentype/urw-base35/NimbusSans-Regular.otf",
      "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]
  );
  let boldFamily = "sans-serif";
  let regularFamily = "sans-serif";
  if (boldPath) {
    try {
      GlobalFonts.registerFromPath(boldPath, "LyricSansBold");
      boldFamily = '"LyricSansBold", sans-serif';
    } catch {
    }
  }
  if (regularPath) {
    try {
      GlobalFonts.registerFromPath(regularPath, "LyricSansRegular");
      regularFamily = '"LyricSansRegular", sans-serif';
    } catch {
    }
  }
  registeredFonts = {
    boldFamily,
    regularFamily,
    boldPath,
    regularPath,
  };
  return registeredFonts;
}

function roundedRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawCoverFit(ctx, img, dx, dy, dw, dh) {
  const sw = img.width;
  const sh = img.height;
  const targetRatio = dw / dh;
  const srcRatio = sw / sh;
  let sx = 0;
  let sy = 0;
  let cropW = sw;
  let cropH = sh;
  if (srcRatio > targetRatio) {
    cropW = sh * targetRatio;
    sx = (sw - cropW) / 2;
  } else {
    cropH = sw / targetRatio;
    sy = (sh - cropH) / 2;
  }
  ctx.drawImage(img, sx, sy, cropW, cropH, dx, dy, dw, dh);
}

function truncateText(ctx, text, maxWidth) {
  const str = String(text || "").trim();
  if (!str) return "";
  if (ctx.measureText(str).width <= maxWidth) return str;
  const ellipsis = "…";
  let lo = 0;
  let hi = str.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(str.slice(0, mid) + ellipsis).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return str.slice(0, Math.max(1, lo)).trimEnd() + ellipsis;
}

function renderBackgroundLayer(coverImage, preset) {
  const bw = preset.width + preset.bgPad * 2;
  const bh = preset.height + preset.bgPad * 2;
  const canvas = createCanvas(bw, bh);
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#16100c";
  ctx.fillRect(0, 0, bw, bh);

  if (coverImage) {
    ctx.save();
    ctx.filter = `blur(${preset.bgBlur}px)`;
    const bleed = preset.bgBleed;
    drawCoverFit(ctx, coverImage, -bleed, -bleed, bw + bleed * 2, bh + bleed * 2);
    ctx.restore();

    ctx.fillStyle = "rgba(0, 0, 0, 0.56)";
    ctx.fillRect(0, 0, bw, bh);

    const glowCenterX = preset.ratio === "9:16" ? bw * 0.5 : bw * 0.62;
    const glowCenterY = preset.ratio === "9:16" ? bh * 0.34 : bh * 0.44;
    const glowRadius = preset.ratio === "9:16" ? bh * 0.48 : bw * 0.62;
    const glow = ctx.createRadialGradient(
      glowCenterX,
      glowCenterY,
      Math.min(bw, bh) * 0.05,
      glowCenterX,
      glowCenterY + bh * 0.05,
      glowRadius
    );
    glow.addColorStop(0, "rgba(255, 220, 185, 0.09)");
    glow.addColorStop(0.55, "rgba(0, 0, 0, 0.16)");
    glow.addColorStop(1, "rgba(0, 0, 0, 0.58)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, bw, bh);

    const topShade = ctx.createLinearGradient(0, 0, 0, bh * 0.35);
    topShade.addColorStop(0, "rgba(0, 0, 0, 0.42)");
    topShade.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = topShade;
    ctx.fillRect(0, 0, bw, bh);

    const bottomFade = ctx.createLinearGradient(0, bh * 0.62, 0, bh);
    bottomFade.addColorStop(0, "rgba(0, 0, 0, 0)");
    bottomFade.addColorStop(1, preset.ratio === "9:16" ? "rgba(0, 0, 0, 0.56)" : "rgba(0, 0, 0, 0.42)");
    ctx.fillStyle = bottomFade;
    ctx.fillRect(0, 0, bw, bh);
  } else {
    const grad = ctx.createLinearGradient(0, 0, bw, bh);
    grad.addColorStop(0, "#19191c");
    grad.addColorStop(0.55, "#2b2522");
    grad.addColorStop(1, "#121010");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, bw, bh);
  }

  return canvas;
}

function renderStaticForeground({ coverImage, title, artist, fonts, preset }) {
  const canvas = createCanvas(preset.width, preset.height);
  const ctx = canvas.getContext("2d");

  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.58)";
  ctx.shadowBlur = preset.shadowBlur;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = preset.shadowOffsetY;
  roundedRectPath(ctx, preset.coverX, preset.coverY, preset.coverSize, preset.coverSize, preset.coverRadius);
  ctx.fillStyle = "#1a1a1a";
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundedRectPath(ctx, preset.coverX, preset.coverY, preset.coverSize, preset.coverSize, preset.coverRadius);
  ctx.clip();
  if (coverImage) {
    drawCoverFit(ctx, coverImage, preset.coverX, preset.coverY, preset.coverSize, preset.coverSize);
  } else {
    const fallbackGrad = ctx.createLinearGradient(
      preset.coverX,
      preset.coverY,
      preset.coverX + preset.coverSize,
      preset.coverY + preset.coverSize
    );
    fallbackGrad.addColorStop(0, "#3a322d");
    fallbackGrad.addColorStop(1, "#1b1715");
    ctx.fillStyle = fallbackGrad;
    ctx.fillRect(preset.coverX, preset.coverY, preset.coverSize, preset.coverSize);
  }
  ctx.restore();

  ctx.save();
  roundedRectPath(ctx, preset.coverX, preset.coverY, preset.coverSize, preset.coverSize, preset.coverRadius);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
  ctx.lineWidth = preset.overlayStrokeWidth;
  ctx.stroke();
  ctx.restore();

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.font = `700 ${preset.titleSize}px ${fonts.boldFamily}`;
  ctx.fillStyle = "rgba(255, 255, 255, 0.96)";
  ctx.fillText(truncateText(ctx, title || "Unknown Title", preset.textWidth), preset.textX, preset.headerTitleY);

  if (artist) {
    ctx.font = `500 ${preset.artistSize}px ${fonts.regularFamily}`;
    ctx.fillStyle = "rgba(255, 255, 255, 0.52)";
    ctx.fillText(truncateText(ctx, artist, preset.textWidth), preset.textX, preset.headerArtistY);
  }

  // Clean Apple Music-style BAXDEV watermark badge neatly positioned below the artist name
  const isPortrait = preset.ratio === "9:16";
  const wmFontSize = isPortrait ? 18 : 10.5;
  const wmTopY = preset.headerArtistY + (isPortrait ? 22 : 14);
  const wmPadX = isPortrait ? 15 : 9;
  const wmHeight = isPortrait ? 32 : 19;
  const wmRadius = isPortrait ? 8 : 5;
  const wmLabel = "BAXDEV";

  ctx.save();
  ctx.font = `700 ${wmFontSize}px ${fonts.boldFamily}`;
  ctx.letterSpacing = isPortrait ? "2.4px" : "1.4px";
  const labelMetrics = ctx.measureText(wmLabel);
  const badgeW = Math.ceil(labelMetrics.width + wmPadX * 2);

  roundedRectPath(ctx, preset.textX, wmTopY, badgeW, wmHeight, wmRadius);
  ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
  ctx.lineWidth = isPortrait ? 1.4 : 1;
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "rgba(255, 255, 255, 0.68)";
  // Offset half of letterSpacing so visual center aligns precisely inside the rounded badge
  ctx.fillText(wmLabel, preset.textX + badgeW / 2 + (isPortrait ? 1.2 : 0.7), wmTopY + wmHeight / 2 + (isPortrait ? 0.5 : 0.4));
  ctx.restore();

  return canvas;
}

function createLineMaskCanvas(viewW, viewH, preset) {
  const canvas = createCanvas(viewW, viewH);
  const ctx = canvas.getContext("2d");
  const grad = ctx.createLinearGradient(0, 0, 0, viewH);
  const topStop = clamp(preset.fadeTopPx / viewH, 0.02, 0.2);
  const bottomStop = clamp(1 - preset.fadeBottomPx / viewH, 0.72, 0.98);
  grad.addColorStop(0, "rgba(0,0,0,0)");
  grad.addColorStop(topStop, "rgba(0,0,0,1)");
  grad.addColorStop(bottomStop, "rgba(0,0,0,1)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, viewW, viewH);
  return canvas;
}

function renderBlockSharp(block, fontSpec, preset) {
  const cw = preset.textWidth + preset.cachePad * 2;
  const ch = block.height + preset.cachePad * 2;
  const canvas = createCanvas(cw, ch);
  const ctx = canvas.getContext("2d");
  ctx.font = fontSpec;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#ffffff";
  for (const w of block.words) {
    ctx.fillText(w.text, preset.cachePad + w.x, preset.cachePad + w.y + preset.lyricsLineHeight * 0.5);
  }
  return canvas;
}

function blurCanvas(sourceCanvas, radius) {
  if (radius <= 0) return sourceCanvas;
  const out = createCanvas(sourceCanvas.width, sourceCanvas.height);
  const ctx = out.getContext("2d");
  ctx.filter = `blur(${radius}px)`;
  ctx.drawImage(sourceCanvas, 0, 0);
  ctx.filter = "none";
  return out;
}

function pickBlurPair(blurValue, blurLevels) {
  const b = clamp(blurValue, 0, blurLevels[blurLevels.length - 1]);
  for (let i = 0; i < blurLevels.length - 1; i += 1) {
    const lo = blurLevels[i];
    const hi = blurLevels[i + 1];
    if (b >= lo && b <= hi) {
      return {
        lo,
        hi,
        t: hi === lo ? 0 : (b - lo) / (hi - lo),
      };
    }
  }
  const last = blurLevels[blurLevels.length - 1];
  return { lo: last, hi: last, t: 0 };
}

function drawActiveBlock(ctx, block, t, originX, originY, fontSpec, lineStarted, preset) {
  ctx.font = fontSpec;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";

  for (const w of block.words) {
    const wx = originX + w.x;
    const wy = originY + w.y + preset.lyricsLineHeight * 0.5;
    if (!lineStarted || t <= w.start) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.38)";
      ctx.fillText(w.text, wx, wy);
      continue;
    }

    const span = Math.max(0.04, w.end - w.start);
    if (t >= w.end) {
      ctx.fillStyle = "rgba(255, 255, 255, 1)";
      ctx.fillText(w.text, wx, wy);
      continue;
    }

    const progress = clamp((t - w.start) / span, 0, 1);
    const pulse = Math.sin(progress * Math.PI);
    const liftY = preset.activeLiftY * pulse;
    const scale = 1 + 0.018 * pulse;
    const feather = Math.max(preset.featherMin, Math.min(preset.featherMax, w.width * 0.24));
    const edge = progress * (w.width + feather) - feather;

    ctx.save();
    ctx.translate(wx + w.width * 0.5, wy + liftY);
    ctx.scale(scale, scale);
    ctx.translate(-(wx + w.width * 0.5), -wy);

    const grad = ctx.createLinearGradient(wx, wy, wx + Math.max(1, w.width), wy);
    const s1 = clamp(edge / Math.max(1, w.width), 0, 1);
    const s2 = clamp((edge + feather) / Math.max(1, w.width), 0, 1);

    if (s2 <= 0) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.38)";
    } else if (s1 >= 1) {
      ctx.fillStyle = "rgba(255, 255, 255, 1)";
    } else {
      grad.addColorStop(0, "rgba(255, 255, 255, 1)");
      grad.addColorStop(s1, "rgba(255, 255, 255, 1)");
      grad.addColorStop(s2, "rgba(255, 255, 255, 0.38)");
      grad.addColorStop(1, "rgba(255, 255, 255, 0.38)");
      ctx.fillStyle = grad;
    }

    ctx.fillText(w.text, wx, wy);
    ctx.restore();
  }
}

function drawInstrumentalDots(ctx, t, x, y, fade, preset) {
  if (fade <= 0.01) return;
  const radius = preset.dotRadius;
  const spacing = preset.dotSpacing;
  const period = 1.5;
  for (let i = 0; i < 3; i += 1) {
    const phase = (t / period + (1 - i * 0.22)) % 1;
    const wave = 0.5 + 0.5 * Math.sin(phase * Math.PI * 2);
    const r = radius * (0.78 + 0.3 * wave);
    const alpha = fade * (0.28 + 0.62 * wave);
    ctx.beginPath();
    ctx.arc(x + radius + i * spacing, y, r, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
    ctx.fill();
  }
}

async function createRenderer({
  coverBuffer,
  title,
  artist,
  lines,
  durationSec,
  preset = PRESETS["16:9"],
}) {
  const fonts = ensureFonts();
  const fontSpec = `700 ${preset.lyricsFontSize}px ${fonts.boldFamily}`;
  const viewX = preset.textX - preset.viewPadX;
  const viewW = preset.textWidth + preset.viewPadX * 2;
  const viewH = preset.lyricsViewBottom - preset.lyricsViewTop;

  let coverImage = null;
  if (coverBuffer && coverBuffer.length) {
    try {
      coverImage = await loadImage(coverBuffer);
    } catch {
      coverImage = null;
    }
  }

  const mainCanvas = createCanvas(preset.width, preset.height);
  const mainCtx = mainCanvas.getContext("2d");

  const viewCanvas = createCanvas(viewW, viewH);
  const viewCtx = viewCanvas.getContext("2d");

  const bgLayer = renderBackgroundLayer(coverImage, preset);
  const staticFg = renderStaticForeground({ coverImage, title, artist, fonts, preset });
  const maskCanvas = createLineMaskCanvas(viewW, viewH, preset);

  const layout = computeLayout(mainCtx, lines, fontSpec, preset);
  const timeline = buildTimeline(layout, preset);

  const blockCache = layout.blocks.map((block) => {
    const sharp = renderBlockSharp(block, fontSpec, preset);
    const map = new Map();
    map.set(0, sharp);
    return { sharp, map };
  });

  function getBlurredBlock(index, level) {
    const entry = blockCache[index];
    if (!entry.map.has(level)) {
      entry.map.set(level, blurCanvas(entry.sharp, level));
    }
    return entry.map.get(level);
  }

  function renderFrame(t) {
    const driftX = Math.sin(t * 0.23) * preset.driftX;
    const driftY = Math.cos(t * 0.17) * preset.driftY;
    mainCtx.drawImage(bgLayer, -preset.bgPad + driftX, -preset.bgPad + driftY);
    mainCtx.drawImage(staticFg, 0, 0);

    const state = timeline.stateAt(t);
    viewCtx.clearRect(0, 0, viewW, viewH);

    for (let i = 0; i < layout.blocks.length; i += 1) {
      const block = layout.blocks[i];
      const extraY = state.inBreak && i > state.breakAfterIndex ? state.breakExtraGap : 0;
      const screenY = block.y + state.scrollY + extraY;
      if (
        screenY + block.height < preset.lyricsViewTop - preset.offscreenCullPad ||
        screenY > preset.lyricsViewBottom + preset.offscreenCullPad
      ) {
        continue;
      }

      const localX = preset.viewPadX;
      const localY = screenY - preset.lyricsViewTop;
      const dist = Math.abs(i - state.activePos);

      if (i === state.activeIndex && !state.inBreak && dist < 0.22) {
        drawActiveBlock(viewCtx, block, t, localX, localY, fontSpec, state.lineStarted, preset);
        continue;
      }

      const baseOpacity = opacityForDistance(dist);
      const blurVal = blurForDistance(dist, preset);
      const { lo, hi, t: blend } = pickBlurPair(blurVal, preset.blurLevels);

      if ((i === state.activeIndex || i === state.activeIndex - 1) && !state.inBreak && dist < 0.55) {
        const activeMix = dist <= 0.22 ? 1 : 1 - (dist - 0.22) / 0.33;
        viewCtx.save();
        viewCtx.globalAlpha = baseOpacity * (1 - activeMix);
        viewCtx.drawImage(
          getBlurredBlock(i, lo),
          localX - preset.cachePad,
          localY - preset.cachePad
        );
        viewCtx.restore();

        viewCtx.save();
        viewCtx.globalAlpha = activeMix;
        drawActiveBlock(viewCtx, block, t, localX, localY, fontSpec, state.lineStarted, preset);
        viewCtx.restore();
        continue;
      }

      if (lo === hi || blend <= 0.02) {
        viewCtx.save();
        viewCtx.globalAlpha = baseOpacity;
        viewCtx.drawImage(
          getBlurredBlock(i, lo),
          localX - preset.cachePad,
          localY - preset.cachePad
        );
        viewCtx.restore();
      } else {
        viewCtx.save();
        viewCtx.globalAlpha = baseOpacity * (1 - blend);
        viewCtx.drawImage(
          getBlurredBlock(i, lo),
          localX - preset.cachePad,
          localY - preset.cachePad
        );
        viewCtx.globalAlpha = baseOpacity * blend;
        viewCtx.drawImage(
          getBlurredBlock(i, hi),
          localX - preset.cachePad,
          localY - preset.cachePad
        );
        viewCtx.restore();
      }
    }

    if (state.inBreak && state.breakFade > 0.01) {
      drawInstrumentalDots(
        viewCtx,
        t,
        preset.viewPadX + preset.dotOffsetX,
        state.breakY - preset.lyricsViewTop,
        state.breakFade,
        preset
      );
    }

    viewCtx.save();
    viewCtx.globalCompositeOperation = "destination-in";
    viewCtx.drawImage(maskCanvas, 0, 0);
    viewCtx.restore();

    mainCtx.drawImage(viewCanvas, viewX, preset.lyricsViewTop);

    let fadeAlpha = 0;
    if (t < FADE_IN_SEC) {
      fadeAlpha = Math.max(fadeAlpha, clamp(1 - t / FADE_IN_SEC, 0, 1));
    }
    if (durationSec - t < FADE_OUT_SEC) {
      fadeAlpha = Math.max(fadeAlpha, clamp(1 - (durationSec - t) / FADE_OUT_SEC, 0, 1));
    }
    if (fadeAlpha > 0.001) {
      mainCtx.fillStyle = `rgba(0, 0, 0, ${fadeAlpha.toFixed(4)})`;
      mainCtx.fillRect(0, 0, preset.width, preset.height);
    }

    return mainCanvas.data();
  }

  return {
    width: preset.width,
    height: preset.height,
    ratio: preset.ratio,
    layout,
    fonts,
    renderFrame,
  };
}

export {
  createRenderer,
  ensureFonts,
};
