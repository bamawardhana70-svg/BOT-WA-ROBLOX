import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";

function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

async function encodeVideo({
  renderer,
  audioPath,
  outputPath,
  startSec,
  endSec,
  fps,
  ffmpegPath = "ffmpeg",
  onProgress,
}) {
  const durationSec = endSec - startSec;
  const totalFrames = Math.max(1, Math.round(durationSec * fps));
  const fadeOutStart = Math.max(0, durationSec - 1.2);
  const outDir = path.dirname(outputPath);
  fs.mkdirSync(outDir, { recursive: true });

  const args = [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgba",
    "-s",
    `${renderer.width}x${renderer.height}`,
    "-r",
    String(fps),
    "-i",
    "-",
    "-i",
    audioPath,
    "-map",
    "0:v",
    "-map",
    "1:a",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-tune",
    "animation",
    "-crf",
    "23",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-af",
    `atrim=start=${startSec.toFixed(3)}:end=${endSec.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:d=0.5,afade=t=out:st=${fadeOutStart.toFixed(3)}:d=1.2`,
    "-t",
    durationSec.toFixed(3),
    "-shortest",
    "-movflags",
    "+faststart",
    outputPath,
  ];

  const child = spawn(ffmpegPath || "ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });

  const exitPromise = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg gagal (exit ${code}): ${stderr.trim() || "error tidak diketahui"}`));
    });
  });

  let streamError = null;
  child.stdin.on("error", (err) => {
    streamError = err;
  });

  const startedAt = Date.now();
  let lastReport = 0;

  try {
    for (let i = 0; i < totalFrames; i += 1) {
      if (streamError) throw streamError;
      const t = i / fps;
      const rgba = renderer.renderFrame(t);
      const ok = child.stdin.write(rgba);
      if (!ok) {
        await once(child.stdin, "drain");
      }
      const now = Date.now();
      if (onProgress && (i === totalFrames - 1 || now - lastReport >= 250)) {
        lastReport = now;
        const done = i + 1;
        const elapsed = (now - startedAt) / 1000;
        const rate = elapsed > 0 ? done / elapsed : 0;
        const eta = rate > 0 ? (totalFrames - done) / rate : NaN;
        onProgress({
          done,
          total: totalFrames,
          percent: Math.min(100, (done / totalFrames) * 100),
          etaText: formatEta(eta),
        });
      }
    }
    child.stdin.end();
  } catch (err) {
    try {
      child.kill("SIGKILL");
    } catch {
    }
    await exitPromise.catch(() => {});
    throw err;
  }

  await exitPromise;
  return { totalFrames, durationSec };
}

export {
  encodeVideo,
  formatEta,
};
