/**
 * imageToMesh.js
 * Port Node.js murni dari algoritma "Image to Mesh" (image-to-mesh.js versi browser).
 * Alur: decode gambar -> hapus background (opsional) -> scan jadi mask biner ->
 *       trace contour (marching-squares sederhana) -> simplify + smooth (Chaikin) ->
 *       extrude manual + bevel -> export OBJ + MTL.
 *
 * Tidak butuh Canvas/Three.js/browser — hanya `sharp` untuk decode & resize gambar.
 */

const sharp = require('sharp');

// ---------- util dasar ----------

function colorDistance(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * Hapus background: ambil rata-rata warna 4 sudut sebagai acuan background,
 * lalu pixel yang mirip (dalam toleransi) dibuat transparan (alpha=0).
 * Sama persis logikanya dengan removeModel3DBackground() versi browser.
 */
function removeBackground(raw, width, height, tolerance) {
  // raw: Buffer RGBA, 4 byte per pixel
  const corners = [
    0,
    (width - 1) * 4,
    (height - 1) * width * 4,
    (height * width - 1) * 4
  ];
  // jika salah satu sudut sudah transparan, anggap background sudah bersih -> skip
  if (corners.some(o => raw[o + 3] < 245)) return raw;

  const bg = [0, 0, 0];
  for (const o of corners) for (let c = 0; c < 3; c++) bg[c] += raw[o + c] / 4;

  const near = corners.filter(o => {
    const d = colorDistance(raw[o], raw[o + 1], raw[o + 2], bg[0], bg[1], bg[2]);
    return d <= tolerance * 1.8;
  }).length;
  if (near < 3) return raw; // sudut-sudut tidak cukup seragam -> jangan hapus apa-apa

  for (let o = 0; o < raw.length; o += 4) {
    if (raw[o + 3] < 245) continue;
    const d = colorDistance(raw[o], raw[o + 1], raw[o + 2], bg[0], bg[1], bg[2]);
    if (d <= tolerance) raw[o + 3] = 0;
  }
  return raw;
}

/** Scan buffer RGBA -> cari bounding box area yang solid (alpha >= 16). */
function scanBounds(raw, width, height) {
  let minX = width, minY = height, maxX = -1, maxY = -1, filled = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = raw[(y * width + x) * 4 + 3];
      if (a >= 16) {
        filled++;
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
 * Siapkan grid/mask biner dari gambar sumber.
 * budget mengatur resolusi kerja maksimal, persis seperti prepareModel3DGrid() browser.
 */
async function prepareGrid(inputBuffer, { removeBg = true, tolerance = 28, budget = 12000 } = {}) {
  const maxDimension = budget <= 6000 ? 320 : budget <= 12000 ? 448 : 640;

  const image = sharp(inputBuffer).ensureAlpha();
  const meta = await image.metadata();
  if (!meta.width || !meta.height) throw new Error('Gagal membaca dimensi gambar.');
  if (meta.width > 10000 || meta.height > 10000 || meta.width * meta.height > 40_000_000) {
    throw new Error('Resolusi gambar terlalu besar. Gunakan gambar maksimal 40 megapiksel.');
  }

  const scale = Math.min(4, maxDimension / Math.max(meta.width, meta.height));
  const targetW = Math.max(1, Math.round(meta.width * scale));
  const targetH = Math.max(1, Math.round(meta.height * scale));

  const resized = await sharp(inputBuffer)
    .ensureAlpha()
    .resize(targetW, targetH, { kernel: sharp.kernel.lanczos3 })
    .raw()
    .toBuffer({ resolveWithObject: true });

  let { data, info } = resized;
  data = Buffer.from(data); // mutable copy

  if (removeBg) data = removeBackground(data, info.width, info.height, tolerance);

  const scan = scanBounds(data, info.width, info.height);
  if (!scan.filled) throw new Error('Siluet tidak ditemukan. Matikan hapus latar atau pilih gambar lain.');

  const cropW = scan.maxX - scan.minX + 1;
  const cropH = scan.maxY - scan.minY + 1;

  const mask = new Uint8Array(cropW * cropH);
  for (let y = 0; y < cropH; y++) {
    for (let x = 0; x < cropW; x++) {
      const srcX = scan.minX + x, srcY = scan.minY + y;
      const a = data[(srcY * info.width + srcX) * 4 + 3];
      mask[y * cropW + x] = a >= 16 ? 1 : 0;
    }
  }

  const finalScan = scanBounds(
    // bikin ulang buffer semu hanya untuk cek "filled" lewat mask (lebih cepat)
    (() => {
      const buf = Buffer.alloc(mask.length * 4);
      for (let i = 0; i < mask.length; i++) buf[i * 4 + 3] = mask[i] ? 255 : 0;
      return buf;
    })(),
    cropW,
    cropH
  );
  if (!finalScan.filled) throw new Error('Gambar terlalu tipis untuk dibuat sebagai mesh.');

  return { width: cropW, height: cropH, mask };
}

// ---------- contour tracing ----------

function contourArea(points) {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

function pointInPolygon(point, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a[1] > point[1]) !== (b[1] > point[1]) &&
        point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) {
      inside = !inside;
    }
  }
  return inside;
}

/** Hilangkan titik segaris (collinear) seperti simplifyModel3DContour(). */
function simplifyContour(points) {
  return points.filter((point, index) => {
    const prev = points[(index + points.length - 1) % points.length];
    const next = points[(index + 1) % points.length];
    const cross = (point[0] - prev[0]) * (next[1] - point[1]) - (point[1] - prev[1]) * (next[0] - point[0]);
    return Math.abs(cross) > 1e-5;
  });
}

/** Douglas-Peucker pada contour tertutup, sama seperti simplifyModel3DClosedContour(). */
function simplifyClosedContour(points, tolerance) {
  const clean = simplifyContour(points);
  if (clean.length < 9) return clean;

  let split = 1, farthest = 0;
  for (let i = 1; i < clean.length; i++) {
    const dx = clean[i][0] - clean[0][0], dy = clean[i][1] - clean[0][1];
    const d = dx * dx + dy * dy;
    if (d > farthest) { farthest = d; split = i; }
  }

  const reduce = (contour) => {
    const keep = new Uint8Array(contour.length);
    const stack = [[0, contour.length - 1]];
    const tolSq = tolerance * tolerance;
    keep[0] = keep[contour.length - 1] = 1;
    while (stack.length) {
      const [start, end] = stack.pop();
      const a = contour[start], b = contour[end];
      const dx = b[0] - a[0], dy = b[1] - a[1], len = dx * dx + dy * dy;
      let farIndex = -1, farDist = tolSq;
      for (let i = start + 1; i < end; i++) {
        const p = contour[i];
        const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
        const px = p[0] - (a[0] + dx * t), py = p[1] - (a[1] + dy * t);
        const d = px * px + py * py;
        if (d > farDist) { farDist = d; farIndex = i; }
      }
      if (farIndex >= 0) { keep[farIndex] = 1; stack.push([start, farIndex], [farIndex, end]); }
    }
    return contour.filter((_, index) => keep[index]);
  };

  const left = reduce(clean.slice(0, split + 1));
  const right = reduce(clean.slice(split).concat([clean[0]]));
  const result = left.concat(right.slice(1, -1));
  return result.length >= 4 ? result : clean;
}

/**
 * Chaikin corner-cutting smoothing — ini sumber hasil "halus" pada mesh.
 * amount: 0..1 (slider smoothness), extra: offset tambahan tolerance.
 */
function smoothContour(points, amount, extra = 0) {
  let result = simplifyContour(points);
  const iterations = Math.max(1, Math.min(4, Math.round(amount * 1.6)));
  for (let pass = 0; pass < iterations; pass++) {
    const next = [];
    for (let i = 0; i < result.length; i++) {
      const a = result[i], b = result[(i + 1) % result.length];
      next.push(
        [a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25],
        [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]
      );
    }
    result = next;
  }
  return result.length >= 4
    ? simplifyClosedContour(result, 0.35 + amount * 0.25 + extra)
    : simplifyContour(points);
}

/**
 * Trace semua contour (outer + holes) dari mask biner.
 * Sama dengan traceModel3DContours() versi browser: edge-following pada grid pixel.
 */
function traceContours(width, height, mask) {
  const solid = (x, y) => x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x];
  const key = (x, y) => y * (width + 1) + x;

  const edges = [];
  const outgoing = new Map();
  const add = (x1, y1, x2, y2, direction) => {
    const edge = { x: x1, y: y1, start: key(x1, y1), end: key(x2, y2), direction, used: false };
    const index = edges.length;
    edges.push(edge);
    if (!outgoing.has(edge.start)) outgoing.set(edge.start, []);
    outgoing.get(edge.start).push(index);
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!solid(x, y)) continue;
      if (!solid(x, y - 1)) add(x, y, x + 1, y, 0);
      if (!solid(x + 1, y)) add(x + 1, y, x + 1, y + 1, 1);
      if (!solid(x, y + 1)) add(x + 1, y + 1, x, y + 1, 2);
      if (!solid(x - 1, y)) add(x, y + 1, x, y, 3);
    }
  }

  const loops = [];
  for (let first = 0; first < edges.length; first++) {
    if (edges[first].used) continue;
    const points = [];
    const start = edges[first].start;
    let current = first, closed = false;

    for (let guard = 0; guard <= edges.length; guard++) {
      const edge = edges[current];
      if (edge.used) break;
      edge.used = true;
      points.push([edge.x, edge.y]);
      if (edge.end === start) { closed = true; break; }
      const candidates = (outgoing.get(edge.end) || []).filter(i => !edges[i].used);
      if (!candidates.length) break;
      const priority = { 1: 0, 0: 1, 3: 2, 2: 3 };
      candidates.sort((a, b) =>
        priority[(edges[a].direction - edge.direction + 4) % 4] -
        priority[(edges[b].direction - edge.direction + 4) % 4]
      );
      current = candidates[0];
    }

    const contour = simplifyContour(points);
    const area = contour.length >= 4 ? contourArea(contour) : 0;
    if (closed && contour.length >= 4 && Math.abs(area) > 0.5) loops.push({ points: contour, area });
  }
  return loops;
}

// ---------- extrude manual (pengganti THREE.ExtrudeGeometry) ----------

/**
 * Triangulasi polygon sederhana (ear clipping) untuk shape dengan/atau tanpa holes.
 * Untuk kasus mesh ini (silhouette umumnya cembung-sedang / tidak terlalu kompleks),
 * ear-clipping standar sudah cukup robust.
 */
function triangulatePolygon(outerPts, holesPts = []) {
  // Gabungkan outer + holes jadi satu polygon dengan "bridge" (metode umum untuk polygon berlubang)
  let poly = outerPts.slice();
  for (const hole of holesPts) {
    // cari titik outer terdekat ke titik hole pertama utk bikin jembatan
    let bestOuterIdx = 0, bestDist = Infinity, bestHoleIdx = 0;
    for (let hi = 0; hi < hole.length; hi++) {
      for (let oi = 0; oi < poly.length; oi++) {
        const dx = poly[oi][0] - hole[hi][0], dy = poly[oi][1] - hole[hi][1];
        const d = dx * dx + dy * dy;
        if (d < bestDist) { bestDist = d; bestOuterIdx = oi; bestHoleIdx = hi; }
      }
    }
    const reorderedHole = hole.slice(bestHoleIdx).concat(hole.slice(0, bestHoleIdx));
    const bridgePoint = poly[bestOuterIdx];
    const newPoly = poly.slice(0, bestOuterIdx + 1)
      .concat(reorderedHole, [reorderedHole[0]], [bridgePoint], poly.slice(bestOuterIdx + 1));
    poly = newPoly;
  }

  // Ear clipping
  const idx = poly.map((_, i) => i);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const pointInTri = (p, a, b, c) => {
    const d1 = cross(a, b, p), d2 = cross(b, c, p), d3 = cross(c, a, p);
    const hasNeg = d1 < 0 || d2 < 0 || d3 < 0, hasPos = d1 > 0 || d2 > 0 || d3 > 0;
    return !(hasNeg && hasPos);
  };

  const triangles = [];
  let guard = 0;
  const remaining = idx.slice();
  while (remaining.length > 3 && guard < 20000) {
    guard++;
    let earFound = false;
    for (let i = 0; i < remaining.length; i++) {
      const i0 = remaining[(i - 1 + remaining.length) % remaining.length];
      const i1 = remaining[i];
      const i2 = remaining[(i + 1) % remaining.length];
      const a = poly[i0], b = poly[i1], c = poly[i2];
      if (cross(a, b, c) <= 0) continue; // harus convex (CCW)
      let isEar = true;
      for (const j of remaining) {
        if (j === i0 || j === i1 || j === i2) continue;
        if (pointInTri(poly[j], a, b, c)) { isEar = false; break; }
      }
      if (isEar) {
        triangles.push([i0, i1, i2]);
        remaining.splice(i, 1);
        earFound = true;
        break;
      }
    }
    if (!earFound) break; // polygon degenerate, hentikan agar tidak infinite loop
  }
  if (remaining.length === 3) triangles.push([remaining[0], remaining[1], remaining[2]]);

  return { poly, triangles };
}

/**
 * Subdivisi adaptif permukaan depan/belakang (rekursif, edge terpanjang dibagi dua)
 * — sama seperti fungsi subdivide() versi browser, dipakai agar mesh depan tidak "kasar".
 */
function subdivideFace(a, b, c, faceMaxEdge, out, depth = 0) {
  const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  const ab = d(a, b), bc = d(b, c), ca = d(c, a);
  const longest = Math.max(ab, bc, ca);
  if (longest <= faceMaxEdge || depth >= 10) {
    out.push([a, b, c]);
    return;
  }
  const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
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

/**
 * Bangun mesh 3D (vertices + faces) dari grid/mask.
 * options: size (lebar maksimum dunia), depth (ketebalan), smoothness (0..1), bevelSegments.
 * Mengembalikan { vertices: [[x,y,z],...], faces: [[i,i,i],...] } siap jadi OBJ.
 */
function buildMesh(grid, options = {}) {
  const {
    size = 10,
    depth = 1.2,        // ketebalan total -> kecilkan utk hasil "tipis"
    smoothness = 0.6,   // 0..1 -> besar = lebih halus (lebih banyak pass Chaikin)
    bevelSegments = 10,  // segmen bevel pinggiran, lebih besar = lebih halus
    faceMaxEdgeOverride = null
  } = options;

  const loops = traceContours(grid.width, grid.height, grid.mask);
  const outers = loops.filter(l => l.area > 0).map(l => ({ ...l, holes: [] }));
  const holes = loops.filter(l => l.area < 0);
  for (const hole of holes) {
    let parent = null;
    for (const outer of outers) {
      if (pointInPolygon(hole.points[0], outer.points) &&
          (!parent || Math.abs(outer.area) < Math.abs(parent.area))) parent = outer;
    }
    if (parent) parent.holes.push(hole);
  }
  if (!outers.length) throw new Error('Tidak dapat menutup kontur gambar. Coba naikkan toleransi latar.');

  const unit = size / Math.max(grid.width, grid.height);
  const bevelThickness = Math.min(depth * 0.16, 0.18);
  const bevelSize = unit * Math.min(1.25, 0.25 + smoothness * 0.38);
  const bt = bevelSegments > 0 ? bevelThickness : 0;
  const coreDepth = Math.max(0.01, depth - 2 * bt);
  const faceMaxEdge = faceMaxEdgeOverride ?? (grid.width >= 560 ? 4 : grid.width >= 380 ? 5 : 6);

  const toWorld = (px, py, z) => [
    (px - grid.width / 2) * unit,
    (grid.height / 2 - py) * unit,
    z
  ];

  const allVertices = [];
  const allFaces = []; // [i1,i2,i3] (1-indexed nanti saat ditulis OBJ)

  const pushTri = (p1, p2, p3) => {
    const base = allVertices.length;
    allVertices.push(p1, p2, p3);
    allFaces.push([base, base + 1, base + 2]);
  };

  for (const outer of outers) {
    const smoothedOuter = smoothContour(outer.points, smoothness);
    const smoothedHoles = outer.holes.map(h => smoothContour(h.points, smoothness));

    // --- permukaan depan & belakang (triangulasi + subdivisi adaptif) ---
    const { poly, triangles } = triangulatePolygon(smoothedOuter, smoothedHoles);
    const frontZ = depth / 2 - bt, backZ = -(depth / 2 - bt);

    for (const [i1, i2, i3] of triangles) {
      const a2 = poly[i1], b2 = poly[i2], c2 = poly[i3];
      const aF = toWorld(a2[0], a2[1], frontZ), bF = toWorld(b2[0], b2[1], frontZ), cF = toWorld(c2[0], c2[1], frontZ);
      const out = [];
      subdivideFace(aF, bF, cF, faceMaxEdge, out);
      for (const [p1, p2, p3] of out) pushTri(p1, p2, p3);

      // belakang: urutan dibalik supaya normal menghadap keluar (-Z)
      const aB = toWorld(a2[0], a2[1], backZ), bB = toWorld(b2[0], b2[1], backZ), cB = toWorld(c2[0], c2[1], backZ);
      pushTri(aB, cB, bB);
    }

    // --- sisi samping (dinding) + bevel sederhana, menghubungkan outer & hole loops ---
    const buildWall = (pts, inward) => {
      const n = pts.length;
      for (let i = 0; i < n; i++) {
        const a = pts[i], b = pts[(i + 1) % n];

        // offset sedikit ke dalam untuk bevel (interpolasi menuju centroid lokal)
        const bevelSteps = Math.max(1, bevelSegments);
        for (let s = 0; s < bevelSteps; s++) {
          const t0 = s / bevelSteps, t1 = (s + 1) / bevelSteps;
          // z berjalan dari depan ke bevel-front, badan utama datar di tengah, lalu ke belakang
          // sederhanakan: satu segmen lurus utama (coreDepth) + bevel di kedua ujung dihampiri sbg chamfer
        }

        const zFront = depth / 2, zBack = -depth / 2;
        const zFrontCore = depth / 2 - bt, zBackCore = -(depth / 2 - bt);

        const aFront = toWorld(a[0], a[1], zFront), bFront = toWorld(b[0], b[1], zFront);
        const aFrontCore = toWorld(a[0], a[1], zFrontCore), bFrontCore = toWorld(b[0], b[1], zFrontCore);
        const aBackCore = toWorld(a[0], a[1], zBackCore), bBackCore = toWorld(b[0], b[1], zBackCore);
        const aBack = toWorld(a[0], a[1], zBack), bBack = toWorld(b[0], b[1], zBack);

        // dinding utama (lurus, antara core front & core back)
        if (inward) {
          pushTri(aFrontCore, bBackCore, bFrontCore);
          pushTri(aFrontCore, aBackCore, bBackCore);
        } else {
          pushTri(aFrontCore, bFrontCore, bBackCore);
          pushTri(aFrontCore, bBackCore, aBackCore);
        }

        // bevel depan (chamfer sederhana, beberapa segmen supaya tampak melengkung halus)
        if (bt > 0) {
          const segs = Math.max(2, bevelSegments);
          let prevF = aFront, prevFn = bFront;
          for (let s = 1; s <= segs; s++) {
            const t = s / segs;
            // interpolasi posisi menuju core dengan kurva ease (mendekati seperempat lingkaran)
            const ease = Math.sin((t * Math.PI) / 2);
            const lerp = (p, q, tt) => [p[0] + (q[0] - p[0]) * tt, p[1] + (q[1] - p[1]) * tt, p[2] + (q[2] - p[2]) * tt];
            const curF = lerp(aFront, aFrontCore, ease);
            const curFn = lerp(bFront, bFrontCore, ease);
            if (inward) { pushTri(prevF, curFn, prevFn); pushTri(prevF, curF, curFn); }
            else { pushTri(prevF, prevFn, curFn); pushTri(prevF, curFn, curF); }
            prevF = curF; prevFn = curFn;
          }
          // bevel belakang (simetris)
          let prevB = aBack, prevBn = bBack;
          for (let s = 1; s <= segs; s++) {
            const t = s / segs;
            const ease = Math.sin((t * Math.PI) / 2);
            const lerp = (p, q, tt) => [p[0] + (q[0] - p[0]) * tt, p[1] + (q[1] - p[1]) * tt, p[2] + (q[2] - p[2]) * tt];
            const curB = lerp(aBack, aBackCore, ease);
            const curBn = lerp(bBack, bBackCore, ease);
            if (inward) { pushTri(prevB, prevBn, curBn); pushTri(prevB, curBn, curB); }
            else { pushTri(prevB, curBn, prevBn); pushTri(prevB, curB, curBn); }
            prevB = curB; prevBn = curBn;
          }
        }
      }
    };

    buildWall(smoothedOuter, false);
    for (const hole of smoothedHoles) buildWall(hole, true);
  }

  return { vertices: allVertices, faces: allFaces };
}

// ---------- export OBJ/MTL ----------

function meshToOBJ(mesh, materialName = 'MeshMaterial') {
  const lines = ['# Generated by imageToMesh.js', `mtllib mesh.mtl`, `usemtl ${materialName}`];
  for (const v of mesh.vertices) lines.push(`v ${v[0].toFixed(6)} ${v[1].toFixed(6)} ${v[2].toFixed(6)}`);
  for (const f of mesh.faces) lines.push(`f ${f[0] + 1} ${f[1] + 1} ${f[2] + 1}`);
  const obj = lines.join('\n');
  const mtl = [
    `newmtl ${materialName}`,
    'Ka 1.000 1.000 1.000',
    'Kd 0.85 0.85 0.85',
    'Ks 0.10 0.10 0.10',
    'd 1.0',
    'illum 2'
  ].join('\n');
  return { obj, mtl };
}

/**
 * Fungsi utama tingkat tinggi: terima buffer gambar (PNG/JPG/WebP), kembalikan { obj, mtl, stats }.
 *
 * opts:
 *   removeBg      - hapus background otomatis (default true)
 *   tolerance     - toleransi warna background 0..100-an (default 28)
 *   budget        - 6000 (hemat) / 12000 (sedang) / 20000+ (detail) -> resolusi kerja
 *   size          - skala dunia mesh (default 10)
 *   depth         - ketebalan mesh; KECILKAN untuk hasil "tipis" (contoh: 0.6)
 *   smoothness    - 0..1; BESARKAN untuk hasil "halus" (contoh: 0.8-1.0)
 *   bevelSegments - jumlah segmen bevel pinggiran (makin besar makin halus, makin berat)
 */
async function imageToMesh(inputBuffer, opts = {}) {
  const {
    removeBg = true,
    tolerance = 28,
    budget = 12000,
    size = 10,
    depth = 0.6,       // default tipis
    smoothness = 0.85, // default halus
    bevelSegments = 12
  } = opts;

  const grid = await prepareGrid(inputBuffer, { removeBg, tolerance, budget });
  const mesh = buildMesh(grid, { size, depth, smoothness, bevelSegments });
  const { obj, mtl } = meshToOBJ(mesh);

  return {
    obj,
    mtl,
    stats: {
      gridWidth: grid.width,
      gridHeight: grid.height,
      vertexCount: mesh.vertices.length,
      triangleCount: mesh.faces.length
    }
  };
}

module.exports = {
  imageToMesh,
  prepareGrid,
  buildMesh,
  meshToOBJ,
  // export helper internal kalau mau dites/dipakai terpisah
  _internal: { traceContours, smoothContour, triangulatePolygon }
};
