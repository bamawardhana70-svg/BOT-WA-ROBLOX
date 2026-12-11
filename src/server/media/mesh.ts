import earcut from 'earcut';
import sharp from 'sharp';
import {
  type GeneratedMeshResult,
  type ImageToMeshOptions,
  type PreparedGrid,
  type RenderableMeshData,
  type TriKind,
  type Vec2,
  type Vec3,
  buildRobloxFileMeshV2,
  meshToOBJAndMTL,
  prepareGrid,
  renderMeshPreviewImage,
} from './meshShared.js';

export type { GeneratedMeshResult, ImageToMeshOptions };

// ---------- High-Detail Smooth Contour Tracing (White -> Mesh, Black -> Discard) ----------

function contourArea(points: Vec2[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

function pointInPolygon(point: Vec2, polygon: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    if (
      (a[1] > point[1]) !== (b[1] > point[1]) &&
      point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function deduplicateContour(points: Vec2[], minDist = 0.1): Vec2[] {
  const out: Vec2[] = [];
  for (const p of points) {
    if (out.length === 0) {
      out.push(p);
      continue;
    }
    const prev = out[out.length - 1];
    if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) >= minDist) {
      out.push(p);
    }
  }
  if (out.length > 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < minDist) {
      out.pop();
    }
  }
  return out;
}

function simplifyContour(points: Vec2[]): Vec2[] {
  const deduped = deduplicateContour(points, 0.08);
  return deduped.filter((point, index) => {
    const prev = deduped[(index + deduped.length - 1) % deduped.length];
    const next = deduped[(index + 1) % deduped.length];
    const cross =
      (point[0] - prev[0]) * (next[1] - point[1]) - (point[1] - prev[1]) * (next[0] - point[0]);
    return Math.abs(cross) > 1e-6;
  });
}

function simplifyClosedContour(points: Vec2[], tolerance: number): Vec2[] {
  const clean = simplifyContour(points);
  if (clean.length < 9) return clean;

  let split = 1;
  let farthest = 0;
  for (let i = 1; i < clean.length; i += 1) {
    const dx = clean[i][0] - clean[0][0];
    const dy = clean[i][1] - clean[0][1];
    const d = dx * dx + dy * dy;
    if (d > farthest) {
      farthest = d;
      split = i;
    }
  }

  const reduce = (contour: Vec2[]): Vec2[] => {
    const keep = new Uint8Array(contour.length);
    const stack: Array<[number, number]> = [[0, contour.length - 1]];
    const tolSq = tolerance * tolerance;
    keep[0] = 1;
    keep[contour.length - 1] = 1;

    while (stack.length) {
      const pair = stack.pop()!;
      const start = pair[0];
      const end = pair[1];
      const a = contour[start];
      const b = contour[end];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = dx * dx + dy * dy;
      let farIndex = -1;
      let farDist = tolSq;
      for (let i = start + 1; i < end; i += 1) {
        const p = contour[i];
        const t = len
          ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len))
          : 0;
        const px = p[0] - (a[0] + dx * t);
        const py = p[1] - (a[1] + dy * t);
        const d = px * px + py * py;
        if (d > farDist) {
          farDist = d;
          farIndex = i;
        }
      }
      if (farIndex >= 0) {
        keep[farIndex] = 1;
        stack.push([start, farIndex], [farIndex, end]);
      }
    }
    return contour.filter((_, index) => keep[index] === 1);
  };

  const left = reduce(clean.slice(0, split + 1));
  const right = reduce(clean.slice(split).concat([clean[0]]));
  const result = deduplicateContour(left.concat(right.slice(1, -1)), 0.12);
  return result.length >= 4 ? result : clean;
}

function smoothContour(points: Vec2[], amount: number, simplifyTol: number): Vec2[] {
  let result = simplifyContour(points);
  const iterations = Math.max(2, Math.min(3, Math.round(amount * 2.2 + 0.5)));
  for (let pass = 0; pass < iterations; pass += 1) {
    const next: Vec2[] = [];
    for (let i = 0; i < result.length; i += 1) {
      const a = result[i];
      const b = result[(i + 1) % result.length];
      next.push(
        [a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25],
        [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75],
      );
    }
    result = next;
  }
  if (result.length < 4) return simplifyContour(points);
  const simplified = simplifyClosedContour(result, simplifyTol);
  return simplified.length >= 4 ? simplified : simplifyContour(points);
}

interface ContourLoop {
  points: Vec2[];
  area: number;
  holes?: ContourLoop[];
}

function traceContours(width: number, height: number, mask: Uint8Array): ContourLoop[] {
  const solid = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x] === 1;
  const key = (x: number, y: number) => y * (width + 1) + x;

  interface Edge {
    x: number;
    y: number;
    start: number;
    end: number;
    direction: number;
    used: boolean;
  }

  const edges: Edge[] = [];
  const outgoing = new Map<number, number[]>();
  const add = (x1: number, y1: number, x2: number, y2: number, direction: number) => {
    const edge: Edge = { x: x1, y: y1, start: key(x1, y1), end: key(x2, y2), direction, used: false };
    const index = edges.length;
    edges.push(edge);
    let bucket = outgoing.get(edge.start);
    if (!bucket) {
      bucket = [];
      outgoing.set(edge.start, bucket);
    }
    bucket.push(index);
  };

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!solid(x, y)) continue;
      if (!solid(x, y - 1)) add(x, y, x + 1, y, 0);
      if (!solid(x + 1, y)) add(x + 1, y, x + 1, y + 1, 1);
      if (!solid(x, y + 1)) add(x + 1, y + 1, x, y + 1, 2);
      if (!solid(x - 1, y)) add(x, y + 1, x, y, 3);
    }
  }

  const loops: ContourLoop[] = [];
  const priority: Record<number, number> = { 1: 0, 0: 1, 3: 2, 2: 3 };

  for (let first = 0; first < edges.length; first += 1) {
    if (edges[first].used) continue;
    const points: Vec2[] = [];
    const start = edges[first].start;
    let current = first;
    let closed = false;

    for (let guard = 0; guard <= edges.length; guard += 1) {
      const edge = edges[current];
      if (edge.used) break;
      edge.used = true;
      points.push([edge.x, edge.y]);
      if (edge.end === start) {
        closed = true;
        break;
      }
      const candidates = (outgoing.get(edge.end) || []).filter((i) => !edges[i].used);
      if (!candidates.length) break;
      candidates.sort(
        (a, b) =>
          priority[(edges[a].direction - edge.direction + 4) % 4] -
          priority[(edges[b].direction - edge.direction + 4) % 4],
      );
      current = candidates[0];
    }

    const contour = simplifyContour(points);
    const area = contour.length >= 3 ? contourArea(contour) : 0;
    if (closed && contour.length >= 3 && Math.abs(area) > 0.4) {
      loops.push({ points: contour, area });
    }
  }
  return loops;
}

function triangulateWithEarcut(
  outerWorld2D: Vec2[],
  holesWorld2D: Vec2[][],
): Array<[Vec2, Vec2, Vec2]> {
  const flatCoords: number[] = [];
  const holeIndices: number[] = [];

  let outerRing = outerWorld2D.slice();
  if (contourArea(outerRing) < 0) outerRing = outerRing.reverse();
  for (const pt of outerRing) {
    flatCoords.push(pt[0], pt[1]);
  }

  for (const rawHole of holesWorld2D) {
    if (rawHole.length < 3) continue;
    let holeRing = rawHole.slice();
    if (contourArea(holeRing) > 0) holeRing = holeRing.reverse();
    holeIndices.push(flatCoords.length / 2);
    for (const pt of holeRing) {
      flatCoords.push(pt[0], pt[1]);
    }
  }

  const indices = earcut(flatCoords, holeIndices.length > 0 ? holeIndices : undefined, 2);
  const tris: Array<[Vec2, Vec2, Vec2]> = [];

  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i];
    const i1 = indices[i + 1];
    const i2 = indices[i + 2];

    const a: Vec2 = [flatCoords[i0 * 2], flatCoords[i0 * 2 + 1]];
    let b: Vec2 = [flatCoords[i1 * 2], flatCoords[i1 * 2 + 1]];
    let c: Vec2 = [flatCoords[i2 * 2], flatCoords[i2 * 2 + 1]];

    const cross2D = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(cross2D) < 1e-10) continue;
    if (cross2D < 0) {
      const tmp = b;
      b = c;
      c = tmp;
    }
    tris.push([a, b, c]);
  }
  return tris;
}

function subdivideFace(
  a: Vec3,
  b: Vec3,
  c: Vec3,
  faceMaxEdge: number,
  out: Array<[Vec3, Vec3, Vec3]>,
  depth = 0,
): void {
  const dist = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  const ab = dist(a, b);
  const bc = dist(b, c);
  const ca = dist(c, a);
  const longest = Math.max(ab, bc, ca);
  if (longest <= faceMaxEdge || depth >= 7) {
    out.push([a, b, c]);
    return;
  }
  const mid = (p: Vec3, q: Vec3): Vec3 => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
  if (ab >= bc && ab >= ca) {
    const m = mid(a, b);
    subdivideFace(a, m, c, faceMaxEdge, out, depth + 1);
    subdivideFace(m, b, c, faceMaxEdge, out, depth + 1);
  } else if (bc >= ca) {
    const m = mid(b, c);
    subdivideFace(b, m, a, faceMaxEdge, out, depth + 1);
    subdivideFace(m, c, a, faceMaxEdge, out, depth + 1);
  } else {
    const m = mid(c, a);
    subdivideFace(c, m, b, faceMaxEdge, out, depth + 1);
    subdivideFace(m, a, b, faceMaxEdge, out, depth + 1);
  }
}

function buildExtrudedMeshWithTolerance(
  grid: PreparedGrid,
  outers: Array<ContourLoop & { holes: ContourLoop[] }>,
  options: { size: number; depth: number; smoothness: number; simplifyTol: number; wallSlices: number },
): RenderableMeshData {
  const { size, depth, smoothness, simplifyTol, wallSlices } = options;

  const unit = size / Math.max(grid.width, grid.height);
  const faceMaxEdge = size * 0.32;

  const worldWidth = Math.max(1e-6, grid.width * unit);
  const worldHeight = Math.max(1e-6, grid.height * unit);

  const toWorld2D = (px: number, py: number): Vec2 => [
    (px - grid.width / 2) * unit,
    (grid.height / 2 - py) * unit,
  ];

  const worldToUv = (p: Vec3): Vec2 => {
    const u = Math.min(1, Math.max(0, 0.5 + p[0] / worldWidth));
    const vImg = Math.min(1, Math.max(0, 0.5 - p[1] / worldHeight));
    return [u, vImg];
  };

  const vertices: Vec3[] = [];
  const uvs: Vec2[] = [];
  const normals: Vec3[] = [];
  const faces: Array<[number, number, number]> = [];
  const faceKinds: TriKind[] = [];

  const pushCapTri = (p1: Vec3, p2: Vec3, p3: Vec3, kind: 'front' | 'back') => {
    let v2 = p2;
    let v3 = p3;
    const expectedZ = kind === 'front' ? 1 : -1;

    const abx = v2[0] - p1[0];
    const aby = v2[1] - p1[1];
    const acx = v3[0] - p1[0];
    const acy = v3[1] - p1[1];
    const nz = abx * acy - aby * acx;
    if (Math.abs(nz) < 1e-10) return;

    if (nz * expectedZ < 0) {
      v2 = p3;
      v3 = p2;
    }

    const normal: Vec3 = [0, 0, expectedZ];
    const base = vertices.length;
    vertices.push(p1, v2, v3);
    uvs.push(worldToUv(p1), worldToUv(v2), worldToUv(v3));
    normals.push(normal, normal, normal);
    faces.push([base, base + 1, base + 2]);
    faceKinds.push(kind);
  };

  const frontZ = depth / 2;
  const backZ = -depth / 2;
  const rimBulge = Math.min(unit * 0.55, depth * 0.075);

  for (const outer of outers) {
    const smoothedOuterPx = smoothContour(outer.points, smoothness, simplifyTol);
    const smoothedHolesPx = (outer.holes || [])
      .map((h) => smoothContour(h.points, smoothness, simplifyTol))
      .filter((h) => h.length >= 3 && Math.abs(contourArea(h)) > 0.8);

    const outerWorld2D = smoothedOuterPx.map(([px, py]) => toWorld2D(px, py));
    const holesWorld2D = smoothedHolesPx.map((ring) => ring.map(([px, py]) => toWorld2D(px, py)));

    const capTris = triangulateWithEarcut(outerWorld2D, holesWorld2D);

    for (const [a2, b2, c2] of capTris) {
      const aF: Vec3 = [a2[0], a2[1], frontZ];
      const bF: Vec3 = [b2[0], b2[1], frontZ];
      const cF: Vec3 = [c2[0], c2[1], frontZ];
      const subFront: Array<[Vec3, Vec3, Vec3]> = [];
      subdivideFace(aF, bF, cF, faceMaxEdge, subFront);
      for (const [p1, p2, p3] of subFront) {
        pushCapTri(p1, p2, p3, 'front');
      }

      const aB: Vec3 = [a2[0], a2[1], backZ];
      const bB: Vec3 = [b2[0], b2[1], backZ];
      const cB: Vec3 = [c2[0], c2[1], backZ];
      const subBack: Array<[Vec3, Vec3, Vec3]> = [];
      subdivideFace(aB, cB, bB, faceMaxEdge, subBack);
      for (const [p1, p2, p3] of subBack) {
        pushCapTri(p1, p2, p3, 'back');
      }
    }

    const buildSmoothWallRing = (worldRing: Vec2[], isHole: boolean) => {
      if (worldRing.length < 3) return;
      let pts = worldRing.slice();
      const area = contourArea(pts);
      if (!isHole && area < 0) pts = pts.reverse();
      if (isHole && area > 0) pts = pts.reverse();

      const n = pts.length;
      const edgeNormals: Vec2[] = new Array(n);
      for (let i = 0; i < n; i += 1) {
        const a = pts[i];
        const b = pts[(i + 1) % n];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy) || 1;
        edgeNormals[i] = [dy / len, -dx / len];
      }

      const vertOutNormals: Vec2[] = new Array(n);
      for (let i = 0; i < n; i += 1) {
        const nPrev = edgeNormals[(i - 1 + n) % n];
        const nCur = edgeNormals[i];
        const nx = nPrev[0] + nCur[0];
        const ny = nPrev[1] + nCur[1];
        const len = Math.hypot(nx, ny);
        vertOutNormals[i] = len > 1e-6 ? [nx / len, ny / len] : nCur;
      }

      const rings: number[][] = [];
      for (let s = 0; s <= wallSlices; s += 1) {
        const t = s / wallSlices;
        const z = frontZ - (frontZ - backZ) * t;
        const bulge = s === 0 || s === wallSlices ? 0 : Math.sin(t * Math.PI) * rimBulge;
        const zSlope = Math.cos(t * Math.PI) * 0.35;

        const ringIds: number[] = new Array(n);
        for (let i = 0; i < n; i += 1) {
          const vNorm = vertOutNormals[i];
          const pos: Vec3 = [
            pts[i][0] + vNorm[0] * bulge,
            pts[i][1] + vNorm[1] * bulge,
            z,
          ];
          const nLen = Math.hypot(vNorm[0], vNorm[1], zSlope) || 1;
          const vIdx = vertices.length;
          vertices.push(pos);
          uvs.push(worldToUv(pos));
          normals.push([vNorm[0] / nLen, vNorm[1] / nLen, zSlope / nLen]);
          ringIds[i] = vIdx;
        }
        rings.push(ringIds);
      }

      for (let s = 0; s < wallSlices; s += 1) {
        const topRing = rings[s];
        const botRing = rings[s + 1];
        for (let i = 0; i < n; i += 1) {
          const next = (i + 1) % n;
          const aTop = topRing[i];
          const bTop = topRing[next];
          const aBot = botRing[i];
          const bBot = botRing[next];
          faces.push([aTop, aBot, bBot]);
          faceKinds.push('wall');
          faces.push([aTop, bBot, bTop]);
          faceKinds.push('wall');
        }
      }
    };

    buildSmoothWallRing(outerWorld2D, false);
    for (const holeRing of holesWorld2D) {
      buildSmoothWallRing(holeRing, true);
    }
  }

  return {
    vertices,
    faces,
    faceKinds,
    uvs,
    normals,
    unit,
    depth,
  };
}

function buildExtrudedMesh(
  grid: PreparedGrid,
  options: { size: number; depth: number; smoothness: number; bevelSegments: number },
): RenderableMeshData {
  const loops = traceContours(grid.width, grid.height, grid.mask);
  const outers = loops.filter((l) => l.area > 0).map((l) => ({ ...l, holes: [] as ContourLoop[] }));
  const holes = loops.filter((l) => l.area < 0);

  for (const hole of holes) {
    let parent: (ContourLoop & { holes: ContourLoop[] }) | null = null;
    for (const outer of outers) {
      if (
        pointInPolygon(hole.points[0], outer.points) &&
        (!parent || Math.abs(outer.area) < Math.abs(parent.area))
      ) {
        parent = outer;
      }
    }
    if (parent) parent.holes.push(hole);
  }

  if (!outers.length) {
    throw new Error('Tidak dapat menutup kontur gambar. Coba naikkan toleransi latar.');
  }

  // Mulai dari detail sangat tinggi (toleransi 0.16); jika > 19.000 tris, tingkatkan toleransi adaptif agar aman di Roblox Studio
  const tolerances = [0.16, 0.24, 0.36, 0.55, 0.85];
  let bestMesh: RenderableMeshData | null = null;
  for (let i = 0; i < tolerances.length; i += 1) {
    const tol = tolerances[i];
    const wallSlices = i <= 1 ? Math.max(3, Math.min(4, Math.round(options.bevelSegments / 4))) : 3;
    const candidate = buildExtrudedMeshWithTolerance(grid, outers, {
      size: options.size,
      depth: options.depth,
      smoothness: options.smoothness,
      simplifyTol: tol,
      wallSlices,
    });
    bestMesh = candidate;
    if (candidate.faces.length <= 19000) {
      break;
    }
  }
  return bestMesh!;
}

export async function convertImageToMesh(
  imageBuffer: Buffer,
  options: ImageToMeshOptions = {},
): Promise<GeneratedMeshResult> {
  if (!imageBuffer || imageBuffer.length === 0) {
    throw new Error('Gambar kosong, tidak dapat dikonversi ke 3D mesh.');
  }

  const removeBg = options.removeBg !== false;
  const tolerance = options.tolerance ?? 30;
  const size = options.size ?? 10;
  const depth = options.depth ?? 0.5;
  const smoothness = options.smoothness ?? 0.95;
  const bevelSegments = options.bevelSegments ?? 14;
  const materialName = options.materialName || 'MeshMaterial';
  const mtlFilename = options.mtlFilename || 'model.mtl';
  const textureFilename = options.textureFilename || 'texture.png';

  const modeParts = [
    `TEBAL ${depth.toFixed(1)}`,
    smoothness >= 0.95 ? 'EXTRA SMOOTH' : 'SMOOTH',
  ];
  const modeLabel = modeParts.join(' / ');

  const grid = await prepareGrid(imageBuffer, {
    removeBg,
    tolerance,
    maxDimension: 768,
    keepWhiteDiscardBlack: options.keepWhiteDiscardBlack !== false,
  });
  const mesh = buildExtrudedMesh(grid, { size, depth, smoothness, bevelSegments });
  const { objBuffer, mtlBuffer } = meshToOBJAndMTL(
    mesh,
    materialName,
    mtlFilename,
    textureFilename,
  );
  const robloxMeshBuffer = buildRobloxFileMeshV2(mesh);

  const previewBuffer = await renderMeshPreviewImage({
    sourceBuffer: imageBuffer,
    grid,
    mesh,
    modeLabel,
    hudTitle: 'BAXDEV CUTOUT MESH PREVIEW',
    zBoost: 1.9,
  });

  return {
    robloxMeshBuffer,
    objBuffer,
    mtlBuffer,
    texturePngBuffer: grid.texturePngBuffer,
    previewBuffer,
    vertexCount: mesh.vertices.length,
    triangleCount: mesh.faces.length,
    gridCols: grid.width,
    gridRows: grid.height,
    modeLabel,
  };
}

export interface ConvertedObjMeshResult {
  robloxMeshBuffer: Buffer;
  previewBuffer: Buffer;
  vertexCount: number;
  triangleCount: number;
  rawPosCount: number;
}

export function looksLikeWavefrontObjText(text: string): boolean {
  if (!text || text.length < 12) return false;
  const vMatches = text.match(/^\s*v\s+[-+]?\d/gm);
  const fMatches = text.match(/^\s*f\s+\d/gm);
  return Boolean(vMatches && vMatches.length >= 3 && fMatches && fMatches.length >= 1);
}

function resolveObjIndex(raw: string | undefined, length: number): number {
  if (!raw) return -1;
  const val = Number.parseInt(raw, 10);
  if (!Number.isFinite(val) || val === 0) return -1;
  const idx = val > 0 ? val - 1 : length + val;
  return idx >= 0 && idx < length ? idx : -1;
}

async function renderObjPreviewImage(params: {
  vertices: Vec3[];
  normals: Vec3[];
  faces: Array<[number, number, number]>;
  title: string;
}): Promise<Buffer> {
  const SIZE = 1024;
  const { vertices, normals, faces, title } = params;

  const bgSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
  <defs>
    <radialGradient id="bgGrad" cx="50%" cy="42%" r="68%">
      <stop offset="0%" stop-color="#17201a" />
      <stop offset="55%" stop-color="#0d1114" />
      <stop offset="100%" stop-color="#07090b" />
    </radialGradient>
    <radialGradient id="shadow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#000000" stop-opacity="0.72" />
      <stop offset="100%" stop-color="#000000" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#bgGrad)" />
  <ellipse cx="512" cy="825" rx="300" ry="42" fill="url(#shadow)" />
  <rect x="64" y="882" width="896" height="86" rx="16" fill="#090a0d" fill-opacity="0.90" stroke="#8cfe00" stroke-opacity="0.45" stroke-width="1.5" />
  <text x="94" y="920" fill="#8cfe00" font-family="sans-serif" font-size="22" font-weight="700" letter-spacing="1.2">BAXDEV OBJ TO ROBLOX MESH</text>
  <text x="94" y="948" fill="#d4d4d8" font-family="monospace" font-size="17">${vertices.length} VERTICES · ${faces.length} TRIANGLES · ${title.replace(/[<>&"']/g, '').slice(0, 26)}</text>
  <rect x="748" y="904" width="180" height="42" rx="10" fill="#8cfe00" />
  <text x="838" y="931" text-anchor="middle" fill="#000000" font-family="monospace" font-size="16" font-weight="700">ROBLOX .MESH</text>
</svg>`;

  const bgBuf = await sharp(Buffer.from(bgSvg, 'utf8')).png().toBuffer();

  let bMinX = Number.POSITIVE_INFINITY;
  let bMaxX = Number.NEGATIVE_INFINITY;
  let bMinY = Number.POSITIVE_INFINITY;
  let bMaxY = Number.NEGATIVE_INFINITY;
  let bMinZ = Number.POSITIVE_INFINITY;
  let bMaxZ = Number.NEGATIVE_INFINITY;

  for (const v of vertices) {
    if (v[0] < bMinX) bMinX = v[0];
    if (v[0] > bMaxX) bMaxX = v[0];
    if (v[1] < bMinY) bMinY = v[1];
    if (v[1] > bMaxY) bMaxY = v[1];
    if (v[2] < bMinZ) bMinZ = v[2];
    if (v[2] > bMaxZ) bMaxZ = v[2];
  }

  const cx = (bMinX + bMaxX) * 0.5;
  const cy = (bMinY + bMaxY) * 0.5;
  const cz = (bMinZ + bMaxZ) * 0.5;
  const maxSpan = Math.max(1e-4, bMaxX - bMinX, bMaxY - bMinY, bMaxZ - bMinZ);
  const normScale = 2.1 / maxSpan;

  const yaw = -0.52;
  const pitch = 0.28;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const cosX = Math.cos(pitch);
  const sinX = Math.sin(pitch);
  const camDist = 5.2;

  const vertCount = vertices.length;
  const rxArr = new Float32Array(vertCount);
  const ryArr = new Float32Array(vertCount);
  const rzArr = new Float32Array(vertCount);
  const nxArr = new Float32Array(vertCount);
  const nyArr = new Float32Array(vertCount);
  const nzArr = new Float32Array(vertCount);

  let pMinX = Number.POSITIVE_INFINITY;
  let pMaxX = Number.NEGATIVE_INFINITY;
  let pMinY = Number.POSITIVE_INFINITY;
  let pMaxY = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < vertCount; i += 1) {
    const p = vertices[i];
    const x = (p[0] - cx) * normScale;
    const y = (p[1] - cy) * normScale;
    const z = (p[2] - cz) * normScale;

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

    if (px < pMinX) pMinX = px;
    if (px > pMaxX) pMaxX = px;
    if (py < pMinY) pMinY = py;
    if (py > pMaxY) pMaxY = py;

    const n = normals[i];
    const nrx1 = n[0] * cosY + n[2] * sinY;
    const nrz1 = -n[0] * sinY + n[2] * cosY;
    const nry2 = n[1] * cosX - nrz1 * sinX;
    const nrz2 = n[1] * sinX + nrz1 * cosX;
    const nLen = Math.hypot(nrx1, nry2, nrz2) || 1;
    nxArr[i] = nrx1 / nLen;
    nyArr[i] = nry2 / nLen;
    nzArr[i] = nrz2 / nLen;
  }

  const fitScale = Math.min(760 / Math.max(1e-4, pMaxX - pMinX), 700 / Math.max(1e-4, pMaxY - pMinY));
  const midX = (pMinX + pMaxX) * 0.5;
  const midY = (pMinY + pMaxY) * 0.5;
  const sxArr = new Float32Array(vertCount);
  const syArr = new Float32Array(vertCount);
  for (let i = 0; i < vertCount; i += 1) {
    sxArr[i] = SIZE * 0.5 + (rxArr[i] - midX) * fitScale;
    syArr[i] = 445 + (ryArr[i] - midY) * fitScale;
  }

  const meshRgba = Buffer.alloc(SIZE * SIZE * 4);
  const zBuffer = new Float32Array(SIZE * SIZE);
  zBuffer.fill(Number.NEGATIVE_INFINITY);

  const lx = -0.38;
  const ly = 0.52;
  const lz = 0.76;
  const edgeFn = (ax: number, ay: number, bx: number, by: number, cxp: number, cyp: number) =>
    (bx - ax) * (cyp - ay) - (by - ay) * (cxp - ax);

  for (let fi = 0; fi < faces.length; fi += 1) {
    const [i0, i1, i2] = faces[fi];
    const x0 = sxArr[i0];
    const y0 = syArr[i0];
    const z0 = rzArr[i0];
    const x1 = sxArr[i1];
    const y1 = syArr[i1];
    const z1 = rzArr[i1];
    const x2 = sxArr[i2];
    const y2 = syArr[i2];
    const z2 = rzArr[i2];

    const area = edgeFn(x0, y0, x1, y1, x2, y2);
    if (Math.abs(area) < 0.02) continue;
    const sign = area < 0 ? 1 : -1;
    const invAbsArea = 1 / Math.abs(area);

    const triMinX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const triMaxX = Math.min(SIZE - 1, Math.ceil(Math.max(x0, x1, x2)));
    const triMinY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const triMaxY = Math.min(SIZE - 1, Math.ceil(Math.max(y0, y1, y2)));
    if (triMaxX < triMinX || triMaxY < triMinY) continue;

    for (let py = triMinY; py <= triMaxY; py += 1) {
      const sampleY = py + 0.5;
      for (let px = triMinX; px <= triMaxX; px += 1) {
        const sampleX = px + 0.5;
        const w0 = edgeFn(x1, y1, x2, y2, sampleX, sampleY) * sign;
        if (w0 > 0) continue;
        const w1 = edgeFn(x2, y2, x0, y0, sampleX, sampleY) * sign;
        if (w1 > 0) continue;
        const w2 = edgeFn(x0, y0, x1, y1, sampleX, sampleY) * sign;
        if (w2 > 0) continue;

        const b0 = -w0 * invAbsArea;
        const b1 = -w1 * invAbsArea;
        const b2 = -w2 * invAbsArea;

        const z = b0 * z0 + b1 * z1 + b2 * z2;
        const pixIdx = py * SIZE + px;
        if (z <= zBuffer[pixIdx]) continue;
        zBuffer[pixIdx] = z;

        const pnx = b0 * nxArr[i0] + b1 * nxArr[i1] + b2 * nxArr[i2];
        const pny = b0 * nyArr[i0] + b1 * nyArr[i1] + b2 * nyArr[i2];
        const pnz = b0 * nzArr[i0] + b1 * nzArr[i1] + b2 * nzArr[i2];
        const pnLen = Math.hypot(pnx, pny, pnz) || 1;
        const ndotl = Math.max(0, Math.abs((pnx * lx + pny * ly + pnz * lz) / pnLen));
        const rim = Math.pow(Math.max(0, 1 - Math.abs(pnz / pnLen)), 2.0) * 0.25;
        const light = 0.28 + 0.72 * ndotl + rim;

        const dstOff = pixIdx * 4;
        meshRgba[dstOff] = Math.min(255, Math.round(168 * light));
        meshRgba[dstOff + 1] = Math.min(255, Math.round(230 * light));
        meshRgba[dstOff + 2] = Math.min(255, Math.round(135 * light));
        meshRgba[dstOff + 3] = 255;
      }
    }
  }

  const overlay = await sharp(meshRgba, {
    raw: { width: SIZE, height: SIZE, channels: 4 },
  })
    .png({ compressionLevel: 6 })
    .toBuffer();

  return sharp(bgBuf)
    .composite([{ input: overlay, top: 0, left: 0 }])
    .png({ compressionLevel: 8 })
    .toBuffer();
}

export async function convertObjTextToRobloxMesh(
  rawObjText: string,
  meshTitle = 'OBJ Mesh',
): Promise<ConvertedObjMeshResult> {
  const positions: Vec3[] = [];
  const rawUvs: Vec2[] = [];
  const rawNormals: Vec3[] = [];
  const rawTriCorners: Array<Array<[number, number, number]>> = [];

  const lines = rawObjText.split(/\r?\n/);
  for (const rawLine of lines) {
    const commentIdx = rawLine.indexOf('#');
    const cleanLine = (commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine).trim();
    if (!cleanLine) continue;

    const parts = cleanLine.split(/\s+/);
    const tag = parts[0];

    if (tag === 'v' && parts.length >= 4) {
      const x = Number.parseFloat(parts[1]);
      const y = Number.parseFloat(parts[2]);
      const z = Number.parseFloat(parts[3]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        positions.push([x, y, z]);
      }
    } else if (tag === 'vt' && parts.length >= 3) {
      const u = Number.parseFloat(parts[1]);
      const v = Number.parseFloat(parts[2]);
      if (Number.isFinite(u) && Number.isFinite(v)) {
        rawUvs.push([u, 1 - v]);
      }
    } else if (tag === 'vn' && parts.length >= 4) {
      const nx = Number.parseFloat(parts[1]);
      const ny = Number.parseFloat(parts[2]);
      const nz = Number.parseFloat(parts[3]);
      if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
        const len = Math.hypot(nx, ny, nz) || 1;
        rawNormals.push([nx / len, ny / len, nz / len]);
      }
    } else if (tag === 'f' && parts.length >= 4) {
      const faceCorners: Array<[number, number, number]> = [];
      for (let i = 1; i < parts.length; i += 1) {
        const segs = parts[i].split('/');
        const vIdx = resolveObjIndex(segs[0], positions.length);
        if (vIdx < 0) continue;
        const vtIdx = resolveObjIndex(segs[1], rawUvs.length);
        const vnIdx = resolveObjIndex(segs[2], rawNormals.length);
        faceCorners.push([vIdx, vtIdx, vnIdx]);
      }
      if (faceCorners.length >= 3) {
        for (let k = 1; k + 1 < faceCorners.length; k += 1) {
          rawTriCorners.push([faceCorners[0], faceCorners[k], faceCorners[k + 1]]);
        }
      }
    }
  }

  if (positions.length < 3 || rawTriCorners.length === 0) {
    throw new Error(
      'Data Wavefront .OBJ tidak valid atau kosong. Pastikan berisi baris vertex (v ...) dan face (f ...).',
    );
  }

  if (rawTriCorners.length > 20_000) {
    throw new Error(
      `File .OBJ memiliki ${rawTriCorners.length.toLocaleString('id-ID')} segitiga (batas maksimal Roblox Mesh adalah 20.000 segitiga).`,
    );
  }

  const vertices: Vec3[] = [];
  const uvs: Vec2[] = [];
  const normals: Vec3[] = [];
  const normalCounts: number[] = [];
  const faces: Array<[number, number, number]> = [];
  const vertCache = new Map<string, number>();

  for (const [c0, c1, c2] of rawTriCorners) {
    const p0 = positions[c0[0]];
    const p1 = positions[c1[0]];
    const p2 = positions[c2[0]];
    const ux = p1[0] - p0[0];
    const uy = p1[1] - p0[1];
    const uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0];
    const vy = p2[1] - p0[1];
    const vz = p2[2] - p0[2];
    const fnx = uy * vz - uz * vy;
    const fny = uz * vx - ux * vz;
    const fnz = ux * vy - uy * vx;
    const fLen = Math.hypot(fnx, fny, fnz) || 1;
    const faceNormal: Vec3 = [fnx / fLen, fny / fLen, fnz / fLen];

    const cornerIndices: [number, number, number] = [0, 0, 0];
    const corners = [c0, c1, c2];

    for (let ci = 0; ci < 3; ci += 1) {
      const [vIdx, vtIdx, vnIdx] = corners[ci];
      const key = `${vIdx}/${vtIdx}/${vnIdx}`;
      let outIdx = vertCache.get(key);
      if (outIdx === undefined) {
        outIdx = vertices.length;
        vertCache.set(key, outIdx);
        vertices.push(positions[vIdx]);
        uvs.push(vtIdx >= 0 ? rawUvs[vtIdx] : [0.5, 0.5]);
        if (vnIdx >= 0) {
          normals.push([...rawNormals[vnIdx]]);
          normalCounts.push(-1);
        } else {
          normals.push([0, 0, 0]);
          normalCounts.push(0);
        }
      }
      if (normalCounts[outIdx] >= 0) {
        normals[outIdx][0] += faceNormal[0];
        normals[outIdx][1] += faceNormal[1];
        normals[outIdx][2] += faceNormal[2];
        normalCounts[outIdx] += 1;
      }
      cornerIndices[ci] = outIdx;
    }

    faces.push(cornerIndices);
  }

  for (let i = 0; i < normals.length; i += 1) {
    if (normalCounts[i] > 0) {
      const len = Math.hypot(normals[i][0], normals[i][1], normals[i][2]) || 1;
      normals[i] = [normals[i][0] / len, normals[i][1] / len, normals[i][2] / len];
    } else if (normalCounts[i] === 0) {
      normals[i] = [0, 1, 0];
    }
  }

  const meshData: RenderableMeshData = {
    vertices,
    faces,
    faceKinds: faces.map(() => 'front'),
    uvs,
    normals,
    unit: 1,
    depth: 1,
  };

  const robloxMeshBuffer = buildRobloxFileMeshV2(meshData);
  const previewBuffer = await renderObjPreviewImage({
    vertices,
    normals,
    faces,
    title: meshTitle,
  });

  return {
    robloxMeshBuffer,
    previewBuffer,
    vertexCount: vertices.length,
    triangleCount: faces.length,
    rawPosCount: positions.length,
  };
}

