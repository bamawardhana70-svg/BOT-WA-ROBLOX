import sharp from 'sharp';

export interface ImageToMeshOptions {
  removeBg?: boolean;
  tolerance?: number;
  budget?: number;
  size?: number;
  depth?: number;
  smoothness?: number;
  bevelSegments?: number;
  materialName?: string;
  textureFilename?: string;
  mtlFilename?: string;
  keepWhiteDiscardBlack?: boolean;
}

export interface GeneratedMeshResult {
  robloxMeshBuffer: Buffer;
  objBuffer: Buffer;
  mtlBuffer: Buffer;
  texturePngBuffer: Buffer;
  previewBuffer: Buffer;
  vertexCount: number;
  triangleCount: number;
  gridCols: number;
  gridRows: number;
  modeLabel: string;
}

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type TriKind = 'front' | 'back' | 'wall';

export interface RenderableMeshData {
  vertices: Vec3[];
  faces: Array<[number, number, number]>;
  faceKinds: TriKind[];
  uvs: Vec2[];
  normals: Vec3[];
  unit: number;
  depth: number;
}

export interface PreparedGrid {
  width: number;
  height: number;
  filled: number;
  mask: Uint8Array;
  croppedRaw: Buffer;
  texturePngBuffer: Buffer;
}

export function colorDistance(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * Untuk .mesh: deteksi gambar hitam-putih / latar hitam, buang area hitam/gelap,
 * dan pertahankan area putih/terang sebagai siluet mesh.
 * Jika gambar berwarna biasa dengan latar solid, fallback ke flood-fill 4 sisi.
 */
export function extractWhiteOrRemoveBg(
  raw: Buffer,
  width: number,
  height: number,
  tolerance: number,
  keepWhiteDiscardBlack: boolean,
): Buffer {
  const total = width * height;
  let transparentCnt = 0;
  let darkCnt = 0;
  let brightCnt = 0;
  let satSum = 0;
  let opaqueCnt = 0;

  for (let i = 0; i < total; i += 1) {
    const o = i * 4;
    const a = raw[o + 3];
    if (a < 20) {
      transparentCnt += 1;
      continue;
    }
    opaqueCnt += 1;
    const r = raw[o];
    const g = raw[o + 1];
    const b = raw[o + 2];
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    satSum += mx > 0 ? (mx - mn) / mx : 0;
    if (lum < 0.28) darkCnt += 1;
    else if (lum > 0.62) brightCnt += 1;
  }

  const corners = [
    0,
    (width - 1) * 4,
    (height - 1) * width * 4,
    (height * width - 1) * 4,
  ];
  const cornerLumAvg =
    corners.reduce(
      (acc, o) => acc + (0.299 * raw[o] + 0.587 * raw[o + 1] + 0.114 * raw[o + 2]) / 255,
      0,
    ) / 4;

  const avgSat = opaqueCnt > 0 ? satSum / opaqueCnt : 0;
  const darkRatio = opaqueCnt > 0 ? darkCnt / opaqueCnt : 0;
  const brightRatio = opaqueCnt > 0 ? brightCnt / opaqueCnt : 0;
  const transparentRatio = transparentCnt / total;

  // Mode putih = mesh, hitam = buang
  const shouldKeepWhiteDiscardBlack =
    keepWhiteDiscardBlack &&
    brightRatio >= 0.04 &&
    (cornerLumAvg < 0.28 ||
      (avgSat < 0.22 && darkRatio >= 0.10) ||
      (transparentRatio > 0.02 && darkRatio >= 0.12));

  if (shouldKeepWhiteDiscardBlack) {
    for (let i = 0; i < total; i += 1) {
      const o = i * 4;
      if (raw[o + 3] < 20) {
        raw[o + 3] = 0;
        continue;
      }
      const lum = (0.299 * raw[o] + 0.587 * raw[o + 1] + 0.114 * raw[o + 2]) / 255;
      // Buang area hitam/gelap, pertahankan bagian putih/terang
      if (lum < 0.36) {
        raw[o + 3] = 0;
      } else {
        raw[o + 3] = 255;
      }
    }
    return raw;
  }

  return removeBackgroundFloodFill(raw, width, height, tolerance);
}

/**
 * Hapus background dengan BFS flood-fill dari keempat sisi luar gambar.
 */
export function removeBackgroundFloodFill(
  raw: Buffer,
  width: number,
  height: number,
  tolerance: number,
): Buffer {
  const corners = [
    0,
    (width - 1) * 4,
    (height - 1) * width * 4,
    (height * width - 1) * 4,
  ];
  if (corners.some((o) => raw[o + 3] < 245)) return raw;

  const bg: [number, number, number] = [0, 0, 0];
  for (const o of corners) {
    bg[0] += raw[o] / 4;
    bg[1] += raw[o + 1] / 4;
    bg[2] += raw[o + 2] / 4;
  }

  const near = corners.filter((o) => {
    const d = colorDistance(raw[o], raw[o + 1], raw[o + 2], bg[0], bg[1], bg[2]);
    return d <= tolerance * 1.8;
  }).length;
  if (near < 3) return raw;

  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const tryEnqueue = (idx: number) => {
    if (visited[idx]) return;
    visited[idx] = 1;
    const o = idx * 4;
    if (raw[o + 3] < 16) {
      queue[tail++] = idx;
      return;
    }
    const d = colorDistance(raw[o], raw[o + 1], raw[o + 2], bg[0], bg[1], bg[2]);
    if (d <= tolerance) {
      raw[o + 3] = 0;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x += 1) {
    tryEnqueue(x);
    tryEnqueue((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    tryEnqueue(y * width);
    tryEnqueue(y * width + (width - 1));
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0) tryEnqueue(idx - 1);
    if (x + 1 < width) tryEnqueue(idx + 1);
    if (y > 0) tryEnqueue(idx - width);
    if (y + 1 < height) tryEnqueue(idx + width);
  }

  return raw;
}


export function scanBounds(raw: Buffer, width: number, height: number): {
  filled: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let filled = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const a = raw[(y * width + x) * 4 + 3];
      if (a >= 16) {
        filled += 1;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { filled, minX, minY, maxX, maxY };
}

/**
 * Dilasi RGB 10 piksel ke area transparan agar UV di tepi mesh/dinding
 * tidak mengambil warna hitam (0,0,0) saat rendering texture di Roblox/Blender.
 */
export function dilateTextureRgb(raw: Buffer, width: number, height: number, passes = 10): Buffer {
  const out = Buffer.from(raw);
  const total = width * height;
  let valid = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    valid[i] = out[i * 4 + 3] >= 20 ? 1 : 0;
  }

  for (let p = 0; p < passes; p += 1) {
    const nextValid = new Uint8Array(valid);
    const snapshot = Buffer.from(out);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = y * width + x;
        if (valid[idx]) continue;

        let sr = 0;
        let sg = 0;
        let sb = 0;
        let cnt = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx += 1) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= width) continue;
            const nIdx = ny * width + nx;
            if (valid[nIdx]) {
              const no = nIdx * 4;
              sr += snapshot[no];
              sg += snapshot[no + 1];
              sb += snapshot[no + 2];
              cnt += 1;
            }
          }
        }
        if (cnt > 0) {
          const o = idx * 4;
          out[o] = Math.round(sr / cnt);
          out[o + 1] = Math.round(sg / cnt);
          out[o + 2] = Math.round(sb / cnt);
          out[o + 3] = 255;
          nextValid[idx] = 1;
        }
      }
    }
    valid = nextValid;
  }

  for (let i = 0; i < total; i += 1) {
    out[i * 4 + 3] = 255;
  }
  return out;
}

export async function prepareGrid(
  inputBuffer: Buffer,
  opts: {
    removeBg: boolean;
    tolerance: number;
    maxDimension?: number;
    keepWhiteDiscardBlack?: boolean;
  },
): Promise<PreparedGrid> {
  const {
    removeBg,
    tolerance,
    maxDimension = 640,
    keepWhiteDiscardBlack = false,
  } = opts;

  const base = sharp(inputBuffer).rotate().ensureAlpha();
  const meta = await base.metadata();
  if (!meta.width || !meta.height) {
    throw new Error('Gagal membaca dimensi gambar.');
  }
  if (meta.width > 10000 || meta.height > 10000 || meta.width * meta.height > 40_000_000) {
    throw new Error('Resolusi gambar terlalu besar. Gunakan gambar maksimal 40 megapiksel.');
  }

  const scale = Math.min(4, maxDimension / Math.max(meta.width, meta.height));
  const targetW = Math.max(8, Math.round(meta.width * scale));
  const targetH = Math.max(8, Math.round(meta.height * scale));

  const resized = await base
    .clone()
    .resize(targetW, targetH, { kernel: sharp.kernel.lanczos3 })
    .raw()
    .toBuffer({ resolveWithObject: true });

  let data: Buffer = Buffer.from(resized.data);
  const { width: infoW, height: infoH } = resized.info;

  if (removeBg) {
    data = extractWhiteOrRemoveBg(data, infoW, infoH, tolerance, keepWhiteDiscardBlack);
  }

  const scan = scanBounds(data, infoW, infoH);
  if (!scan.filled) {
    throw new Error('Siluet tidak ditemukan. Matikan hapus latar atau pilih gambar lain.');
  }

  const cropW = scan.maxX - scan.minX + 1;
  const cropH = scan.maxY - scan.minY + 1;

  const mask = new Uint8Array(cropW * cropH);
  const croppedRaw = Buffer.alloc(cropW * cropH * 4);
  let finalFilled = 0;

  for (let y = 0; y < cropH; y += 1) {
    for (let x = 0; x < cropW; x += 1) {
      const srcOff = ((scan.minY + y) * infoW + (scan.minX + x)) * 4;
      const dstOff = (y * cropW + x) * 4;
      const r = data[srcOff];
      const g = data[srcOff + 1];
      const b = data[srcOff + 2];
      const a = data[srcOff + 3];

      croppedRaw[dstOff] = r;
      croppedRaw[dstOff + 1] = g;
      croppedRaw[dstOff + 2] = b;
      croppedRaw[dstOff + 3] = a;

      if (a >= 16) {
        mask[y * cropW + x] = 1;
        finalFilled += 1;
      }
    }
  }

  if (!finalFilled) {
    throw new Error('Gambar terlalu tipis untuk dibuat sebagai mesh.');
  }

  const dilatedTextureRaw = dilateTextureRgb(croppedRaw, cropW, cropH, 10);

  let texPipeline = sharp(dilatedTextureRaw, {
    raw: { width: cropW, height: cropH, channels: 4 },
  });
  if (Math.max(cropW, cropH) < 512) {
    texPipeline = texPipeline.resize({
      width: cropW >= cropH ? 512 : undefined,
      height: cropH > cropW ? 512 : undefined,
      kernel: sharp.kernel.lanczos3,
    });
  } else if (Math.max(cropW, cropH) > 1024) {
    texPipeline = texPipeline.resize({
      width: 1024,
      height: 1024,
      fit: 'inside',
    });
  }
  const texturePngBuffer = await texPipeline.png({ compressionLevel: 8 }).toBuffer();

  return { width: cropW, height: cropH, filled: finalFilled, mask, croppedRaw, texturePngBuffer };
}

export function meshToOBJAndMTL(
  mesh: RenderableMeshData,
  materialName: string,
  mtlFilename: string,
  textureFilename: string,
): { objBuffer: Buffer; mtlBuffer: Buffer } {
  const lines: string[] = [
    '# Generated by BAXDEV 3D Engine',
    `mtllib ${mtlFilename}`,
    `usemtl ${materialName}`,
    's 1',
  ];

  for (const v of mesh.vertices) {
    lines.push(`v ${v[0].toFixed(6)} ${v[1].toFixed(6)} ${v[2].toFixed(6)}`);
  }
  for (const uv of mesh.uvs) {
    lines.push(`vt ${uv[0].toFixed(6)} ${(1 - uv[1]).toFixed(6)}`);
  }
  for (const vn of mesh.normals) {
    lines.push(`vn ${vn[0].toFixed(6)} ${vn[1].toFixed(6)} ${vn[2].toFixed(6)}`);
  }
  for (const f of mesh.faces) {
    const a = f[0] + 1;
    const b = f[1] + 1;
    const c = f[2] + 1;
    lines.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
  }

  const mtlLines = [
    `newmtl ${materialName}`,
    'Ka 1.000 1.000 1.000',
    'Kd 1.000 1.000 1.000',
    'Ks 0.120 0.120 0.120',
    'Ns 32.000',
    'd 1.0',
    'illum 2',
    `map_Kd ${textureFilename}`,
  ];

  return {
    objBuffer: Buffer.from(lines.join('\n'), 'utf8'),
    mtlBuffer: Buffer.from(mtlLines.join('\n'), 'utf8'),
  };
}

export function buildRobloxFileMeshV2(mesh: RenderableMeshData): Buffer {
  const vertexCount = mesh.vertices.length;
  const faceCount = mesh.faces.length;

  const headerAscii = Buffer.from('version 2.00\n', 'ascii');
  const meshHeader = Buffer.alloc(12);
  meshHeader.writeUInt16LE(12, 0);
  meshHeader.writeUInt8(36, 2);
  meshHeader.writeUInt8(12, 3);
  meshHeader.writeUInt32LE(vertexCount, 4);
  meshHeader.writeUInt32LE(faceCount, 8);

  const vertsBuf = Buffer.allocUnsafe(vertexCount * 36);
  for (let i = 0; i < vertexCount; i += 1) {
    const off = i * 36;
    const v = mesh.vertices[i];
    const n = mesh.normals[i];
    const uv = mesh.uvs[i];
    vertsBuf.writeFloatLE(v[0], off);
    vertsBuf.writeFloatLE(v[1], off + 4);
    vertsBuf.writeFloatLE(v[2], off + 8);
    vertsBuf.writeFloatLE(n[0], off + 12);
    vertsBuf.writeFloatLE(n[1], off + 16);
    vertsBuf.writeFloatLE(n[2], off + 20);
    vertsBuf.writeFloatLE(uv[0], off + 24);
    vertsBuf.writeFloatLE(uv[1], off + 28);
    vertsBuf.writeFloatLE(0, off + 32);
  }

  const facesBuf = Buffer.allocUnsafe(faceCount * 12);
  for (let i = 0; i < faceCount; i += 1) {
    const off = i * 12;
    const f = mesh.faces[i];
    facesBuf.writeUInt32LE(f[0], off);
    facesBuf.writeUInt32LE(f[1], off + 4);
    facesBuf.writeUInt32LE(f[2], off + 8);
  }

  return Buffer.concat([headerAscii, meshHeader, vertsBuf, facesBuf]);
}

export async function renderMeshPreviewImage(params: {
  sourceBuffer: Buffer;
  grid: PreparedGrid;
  mesh: RenderableMeshData;
  modeLabel: string;
  hudTitle?: string;
  zBoost?: number;
  yaw?: number;
  pitch?: number;
}): Promise<Buffer> {
  const SIZE = 1024;
  const {
    sourceBuffer,
    grid,
    mesh,
    modeLabel,
    hudTitle = 'BAXDEV 3D MESH PREVIEW',
    zBoost = 1.8,
    yaw = -0.34,
    pitch = 0.2,
  } = params;

  const blurredBg = await sharp(sourceBuffer)
    .rotate()
    .resize(SIZE, SIZE, { fit: 'cover', position: 'centre' })
    .blur(26)
    .modulate({ brightness: 0.42, saturation: 1.15 })
    .png()
    .toBuffer();

  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const cosX = Math.cos(pitch);
  const sinX = Math.sin(pitch);

  const vertCount = mesh.vertices.length;
  const rxArr = new Float32Array(vertCount);
  const ryArr = new Float32Array(vertCount);
  const rzArr = new Float32Array(vertCount);
  const nxArr = new Float32Array(vertCount);
  const nyArr = new Float32Array(vertCount);
  const nzArr = new Float32Array(vertCount);

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const maxSpan = Math.max(grid.width, grid.height) * mesh.unit || 10;
  const baseNorm = 2.0 / maxSpan;
  const camDist = 5.0;

  for (let i = 0; i < vertCount; i += 1) {
    const p = mesh.vertices[i];
    const x = p[0] * baseNorm;
    const y = p[1] * baseNorm;
    const z = p[2] * baseNorm * zBoost;

    const rx1 = x * cosY + z * sinY;
    const rz1 = -x * sinY + z * cosY;
    const ry2 = y * cosX - rz1 * sinX;
    const rz2 = y * sinX + rz1 * cosX;

    const persp = camDist / Math.max(1.2, camDist - rz2);
    const px = rx1 * persp;
    const py = -ry2 * persp;

    rxArr[i] = px;
    ryArr[i] = py;
    rzArr[i] = rz2;

    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;

    const n = mesh.normals[i];
    const nrx1 = n[0] * cosY + n[2] * sinY;
    const nrz1 = -n[0] * sinY + n[2] * cosY;
    const nry2 = n[1] * cosX - nrz1 * sinX;
    const nrz2 = n[1] * sinX + nrz1 * cosX;
    const nLen = Math.hypot(nrx1, nry2, nrz2) || 1;
    nxArr[i] = nrx1 / nLen;
    nyArr[i] = nry2 / nLen;
    nzArr[i] = nrz2 / nLen;
  }

  const boxW = Math.max(1e-4, maxX - minX);
  const boxH = Math.max(1e-4, maxY - minY);
  const targetW = 790;
  const targetH = 720;
  const fitScale = Math.min(targetW / boxW, targetH / boxH);
  const midX = (minX + maxX) * 0.5;
  const midY = (minY + maxY) * 0.5;
  const centerScreenX = SIZE * 0.5;
  const centerScreenY = 450;

  const sxArr = new Float32Array(vertCount);
  const syArr = new Float32Array(vertCount);
  for (let i = 0; i < vertCount; i += 1) {
    sxArr[i] = centerScreenX + (rxArr[i] - midX) * fitScale;
    syArr[i] = centerScreenY + (ryArr[i] - midY) * fitScale;
  }

  const meshRgba = Buffer.alloc(SIZE * SIZE * 4);
  const zBuffer = new Float32Array(SIZE * SIZE);
  zBuffer.fill(Number.NEGATIVE_INFINITY);

  const texW = grid.width;
  const texH = grid.height;
  const texRaw = grid.croppedRaw;

  const lx = -0.35;
  const ly = 0.45;
  const lz = 0.82;

  const edgeFunction = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) =>
    (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

  for (let fi = 0; fi < mesh.faces.length; fi += 1) {
    const [i0, i1, i2] = mesh.faces[fi];
    const x0 = sxArr[i0];
    const y0 = syArr[i0];
    const z0 = rzArr[i0];

    const x1 = sxArr[i1];
    const y1 = syArr[i1];
    const z1 = rzArr[i1];

    const x2 = sxArr[i2];
    const y2 = syArr[i2];
    const z2 = rzArr[i2];

    const area = edgeFunction(x0, y0, x1, y1, x2, y2);
    if (area >= -0.02) continue;
    const invArea = 1 / area;

    const triMinX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const triMaxX = Math.min(SIZE - 1, Math.ceil(Math.max(x0, x1, x2)));
    const triMinY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const triMaxY = Math.min(SIZE - 1, Math.ceil(Math.max(y0, y1, y2)));

    if (triMaxX < triMinX || triMaxY < triMinY) continue;

    const kind = mesh.faceKinds[fi];
    const uv0 = mesh.uvs[i0];
    const uv1 = mesh.uvs[i1];
    const uv2 = mesh.uvs[i2];

    for (let py = triMinY; py <= triMaxY; py += 1) {
      const sampleY = py + 0.5;
      for (let px = triMinX; px <= triMaxX; px += 1) {
        const sampleX = px + 0.5;
        const w0 = edgeFunction(x1, y1, x2, y2, sampleX, sampleY);
        if (w0 > 0) continue;
        const w1 = edgeFunction(x2, y2, x0, y0, sampleX, sampleY);
        if (w1 > 0) continue;
        const w2 = edgeFunction(x0, y0, x1, y1, sampleX, sampleY);
        if (w2 > 0) continue;

        const b0 = w0 * invArea;
        const b1 = w1 * invArea;
        const b2 = w2 * invArea;

        const z = b0 * z0 + b1 * z1 + b2 * z2;
        const pixIdx = py * SIZE + px;
        if (z <= zBuffer[pixIdx]) continue;
        zBuffer[pixIdx] = z;

        const pnx = b0 * nxArr[i0] + b1 * nxArr[i1] + b2 * nxArr[i2];
        const pny = b0 * nyArr[i0] + b1 * nyArr[i1] + b2 * nyArr[i2];
        const pnz = b0 * nzArr[i0] + b1 * nzArr[i1] + b2 * nzArr[i2];
        const pnLen = Math.hypot(pnx, pny, pnz) || 1;
        const ndotl = Math.max(0, (pnx * lx + pny * ly + pnz * lz) / pnLen);
        const rimGlow = Math.pow(Math.max(0, 1 - Math.abs(pnz / pnLen)), 2.2) * 0.14;
        const light =
          (kind === 'wall' ? 0.56 + 0.54 * ndotl : 0.62 + 0.44 * ndotl) + rimGlow;

        const u = Math.min(1, Math.max(0, b0 * uv0[0] + b1 * uv1[0] + b2 * uv2[0]));
        const v = Math.min(1, Math.max(0, b0 * uv0[1] + b1 * uv1[1] + b2 * uv2[1]));

        const tx = Math.min(texW - 1, Math.max(0, Math.round(u * (texW - 1))));
        const ty = Math.min(texH - 1, Math.max(0, Math.round(v * (texH - 1))));
        const texOff = (ty * texW + tx) * 4;

        let r = texRaw[texOff];
        let g = texRaw[texOff + 1];
        let b = texRaw[texOff + 2];

        if (kind === 'wall' && texRaw[texOff + 3] < 20) {
          r = 195;
          g = 205;
          b = 215;
        }

        const dstOff = pixIdx * 4;
        meshRgba[dstOff] = Math.min(255, Math.round(r * light));
        meshRgba[dstOff + 1] = Math.min(255, Math.round(g * light));
        meshRgba[dstOff + 2] = Math.min(255, Math.round(b * light));
        meshRgba[dstOff + 3] = 255;
      }
    }
  }

  const meshOverlayPng = await sharp(meshRgba, {
    raw: { width: SIZE, height: SIZE, channels: 4 },
  })
    .png({ compressionLevel: 6 })
    .toBuffer();

  const hudSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
  <defs>
    <radialGradient id="vignette" cx="50%" cy="44%" r="62%">
      <stop offset="0%" stop-color="#8cfe00" stop-opacity="0.12" />
      <stop offset="55%" stop-color="#000000" stop-opacity="0.18" />
      <stop offset="100%" stop-color="#000000" stop-opacity="0.72" />
    </radialGradient>
    <radialGradient id="shadow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#000000" stop-opacity="0.68" />
      <stop offset="100%" stop-color="#000000" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#vignette)" />
  <ellipse cx="512" cy="835" rx="280" ry="38" fill="url(#shadow)" />
  <rect x="64" y="882" width="896" height="86" rx="16" fill="#090a0d" fill-opacity="0.86" stroke="#8cfe00" stroke-opacity="0.45" stroke-width="1.5" />
  <text x="94" y="920" fill="#8cfe00" font-family="sans-serif" font-size="22" font-weight="700" letter-spacing="1.4">${hudTitle}</text>
  <text x="94" y="948" fill="#d4d4d8" font-family="monospace" font-size="17">${mesh.vertices.length} VERTICES · ${mesh.faces.length} TRIANGLES · ${modeLabel}</text>
  <rect x="748" y="904" width="180" height="42" rx="10" fill="#8cfe00" />
  <text x="838" y="931" text-anchor="middle" fill="#000000" font-family="monospace" font-size="16" font-weight="700">.OBJ + TEXTURE</text>
</svg>`;

  return sharp(blurredBg)
    .composite([
      { input: Buffer.from(hudSvg, 'utf8'), top: 0, left: 0 },
      { input: meshOverlayPng, top: 0, left: 0 },
    ])
    .png({ compressionLevel: 8 })
    .toBuffer();
}
