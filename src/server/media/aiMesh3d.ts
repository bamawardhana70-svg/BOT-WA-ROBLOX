import { GoogleGenAI } from '@google/genai';
import sharp from 'sharp';
import {
  buildRobloxFileMeshV2,
  meshToOBJAndMTL,
  prepareGrid,
  renderMeshPreviewImage,
  type GeneratedMeshResult,
  type PreparedGrid,
  type RenderableMeshData,
  type TriKind,
  type Vec2,
  type Vec3,
} from './meshShared.js';

export type AiMesh3dSourceMode = 'photo' | 'prompt';

export interface AiMesh3dOptions {
  mode: AiMesh3dSourceMode;
  prompt?: string;
  imageBuffer?: Buffer;
  depth?: number;
  removeBg?: boolean;
  tolerance?: number;
  size?: number;
  mtlFilename?: string;
  textureFilename?: string;
  skipAiAnalysis?: boolean;
}

export interface AiMesh3dResult extends GeneratedMeshResult {
  aiSummary: string;
  detectedName: string;
  profileUsed: string;
  sourceImageBuffer: Buffer;
}

interface GeminiShapeProfile {
  objectName: string;
  profile: 'round' | 'sculpted' | 'flat_emblem' | 'cylindrical';
  depthFactor: number;
  mirrorBack: boolean;
}

function getGeminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
}

function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 120_000,
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });
}

function sanitizeSvgMarkup(rawSvg: string): string {
  const match = rawSvg.match(/<svg[\s\S]*<\/svg>/i);
  if (!match) {
    throw new Error('SVG 3D object tidak ditemukan dalam respons model.');
  }
  let svg = match[0]
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
  if (!/viewBox=/i.test(svg)) {
    svg = svg.replace(/<svg\b/i, '<svg viewBox="0 0 512 512"');
  }
  return svg;
}

async function generateObjectImageViaGemini(prompt: string): Promise<{
  imageBuffer: Buffer;
  modelUsed: string;
}> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY belum diatur di environment server. Untuk membuat mesh 3D dari teks prompt, set GEMINI_API_KEY terlebih dahulu — atau kirim/reply foto dengan caption .img3d langsung tanpa API key.',
    );
  }

  const cleanPrompt = prompt.trim().slice(0, 320);
  if (!cleanPrompt) {
    throw new Error('Prompt teks untuk .img3d tidak boleh kosong.');
  }

  const ai = createGeminiClient(apiKey);
  const imageGenPrompt =
    `Single isolated 3D game asset: ${cleanPrompt}. ` +
    'Centered full object, clean slightly isometric front studio view, rich vibrant materials and clear depth shading, ' +
    'completely isolated on a pure flat solid #FFFFFF white background, zero floor shadows, zero text, zero watermark.';

  // Primary path: Gemini image generation model via Interactions API
  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-3.1-flash-lite-image',
      input: imageGenPrompt,
      response_format: {
        type: 'image',
        aspect_ratio: '1:1',
      },
      store: false,
    });

    const outImg = (interaction as unknown as {
      output_image?: { data?: string; mime_type?: string };
      steps?: Array<{
        type?: string;
        content?: Array<{ type?: string; data?: string; mime_type?: string }>;
      }>;
    }).output_image;

    if (outImg?.data) {
      return {
        imageBuffer: Buffer.from(outImg.data, 'base64'),
        modelUsed: 'gemini-3.1-flash-lite-image',
      };
    }

    for (const step of (interaction as unknown as {
      steps?: Array<{
        type?: string;
        content?: Array<{ type?: string; data?: string; mime_type?: string }>;
      }>;
    }).steps ?? []) {
      if (step.type === 'model_output') {
        for (const block of step.content ?? []) {
          if (block.type === 'image' && block.data) {
            return {
              imageBuffer: Buffer.from(block.data, 'base64'),
              modelUsed: 'gemini-3.1-flash-lite-image',
            };
          }
        }
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // If invalid API key or hard network failure, do not silently continue unless it's tier/model access fallback
    if (/API_KEY_INVALID|invalid api key/i.test(msg)) {
      throw new Error(`GEMINI_API_KEY tidak valid: ${msg}`);
    }
  }

  // Secondary path (free-tier compatible): gemini-4-hydrogen vector SVG asset synthesis -> Sharp rasterization
  const svgInteraction = await ai.interactions.create({
    model: 'gemini-4-hydrogen',
    input:
      `Create a detailed, colorful, 3D-shaded vector SVG illustration for the game object "${cleanPrompt}". ` +
      'Use <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"> with a solid #FFFFFF background rect, ' +
      'linearGradient/radialGradient highlights and shadows for 3D depth, clean silhouette centered inside 40..472 box, and crisp multi-part details. No text labels.',
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          svgMarkup: { type: 'string' },
        },
        required: ['title', 'svgMarkup'],
      },
    },
  });

  const jsonText = svgInteraction.output_text?.trim() || '';
  if (!jsonText) {
    throw new Error('Model Gemini tidak mengembalikan data gambar 3D.');
  }
  const parsed = JSON.parse(jsonText) as { title?: string; svgMarkup?: string };
  const cleanSvg = sanitizeSvgMarkup(parsed.svgMarkup || '');
  const pngBuffer = await sharp(Buffer.from(cleanSvg, 'utf8'), { density: 220 })
    .resize(768, 768, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 1 } })
    .png()
    .toBuffer();

  return {
    imageBuffer: pngBuffer,
    modelUsed: 'gemini-4-hydrogen (vector-3d)',
  };
}

async function analyzeShapeProfileWithGemini(imageBuffer: Buffer): Promise<GeminiShapeProfile | null> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;

  try {
    const thumbBuf = await sharp(imageBuffer)
      .resize(256, 256, { fit: 'inside' })
      .jpeg({ quality: 78 })
      .toBuffer();

    const ai = createGeminiClient(apiKey);
    const interaction = await Promise.race([
      ai.interactions.create({
        model: 'gemini-4-hydrogen',
        input: [
          {
            type: 'image',
            data: thumbBuf.toString('base64'),
            mime_type: 'image/jpeg',
          },
          {
            type: 'text',
            text:
              'Classify the main foreground subject for 3D relief extrusion into Roblox. ' +
              'Return concise objectName (2-3 words), profile ("round" for sphere/plush/character, ' +
              '"cylindrical" for bottle/mug/sword/tree, "sculpted" for detailed creature/vehicle/armor, ' +
              'or "flat_emblem" for logo/badge/sign), depthFactor (0.6 to 1.35), and mirrorBack (true for solid 3D objects, false for flat signs).',
          },
        ],
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              objectName: { type: 'string' },
              profile: { type: 'string', enum: ['round', 'sculpted', 'flat_emblem', 'cylindrical'] },
              depthFactor: { type: 'number' },
              mirrorBack: { type: 'boolean' },
            },
            required: ['objectName', 'profile', 'depthFactor', 'mirrorBack'],
          },
        },
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 9000)),
    ]);

    const raw = interaction.output_text?.trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GeminiShapeProfile>;
    const profile =
      parsed.profile === 'round' ||
      parsed.profile === 'sculpted' ||
      parsed.profile === 'flat_emblem' ||
      parsed.profile === 'cylindrical'
        ? parsed.profile
        : 'sculpted';
    return {
      objectName: String(parsed.objectName || '').trim().slice(0, 40) || 'AI Object',
      profile,
      depthFactor: Math.max(0.55, Math.min(1.4, Number(parsed.depthFactor) || 1.0)),
      mirrorBack: typeof parsed.mirrorBack === 'boolean' ? parsed.mirrorBack : profile !== 'flat_emblem',
    };
  } catch {
    return null;
  }
}

function buildSculptedReliefMeshFromGrid(
  grid: PreparedGrid,
  opts: {
    size: number;
    depth: number;
    profile: GeminiShapeProfile['profile'];
    mirrorBack: boolean;
  },
): { mesh: RenderableMeshData; cols: number; rows: number } {
  const aspect = grid.width / Math.max(1, grid.height);
  const MAX_ROBLOX_TRIS = 18_800;

  // Estimate cell budget so front (2 tris/cell) + back (2 tris/cell) + rim <= MAX_ROBLOX_TRIS
  // Fill fraction roughly 0.45..0.85; start from ~66 grid cells along max axis and step down if needed.
  for (let maxAxis = 70; maxAxis >= 28; maxAxis -= 4) {
    const cols = aspect >= 1 ? maxAxis : Math.max(18, Math.round(maxAxis * aspect));
    const rows = aspect >= 1 ? Math.max(18, Math.round(maxAxis / aspect)) : maxAxis;

    const cellMask = new Uint8Array(cols * rows);
    const lumaGrid = new Float32Array(cols * rows);

    for (let r = 0; r < rows; r += 1) {
      const sy0 = Math.floor((r * grid.height) / rows);
      const sy1 = Math.max(sy0 + 1, Math.floor(((r + 1) * grid.height) / rows));
      for (let c = 0; c < cols; c += 1) {
        const sx0 = Math.floor((c * grid.width) / cols);
        const sx1 = Math.max(sx0 + 1, Math.floor(((c + 1) * grid.width) / cols));

        let hits = 0;
        let total = 0;
        let lumaSum = 0;
        for (let y = sy0; y < sy1; y += 1) {
          for (let x = sx0; x < sx1; x += 1) {
            total += 1;
            const idx = y * grid.width + x;
            if (grid.mask[idx]) {
              hits += 1;
              const off = idx * 4;
              const lum =
                (0.299 * grid.croppedRaw[off] +
                  0.587 * grid.croppedRaw[off + 1] +
                  0.114 * grid.croppedRaw[off + 2]) /
                255;
              lumaSum += lum;
            }
          }
        }
        const ci = r * cols + c;
        if (total > 0 && hits / total >= 0.35) {
          cellMask[ci] = 1;
          lumaGrid[ci] = hits > 0 ? lumaSum / hits : 0.5;
        }
      }
    }

    // Morphological clean: remove isolated single-cell specs to keep silhouette smooth
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const ci = r * cols + c;
        if (!cellMask[ci]) continue;
        let neighbors = 0;
        if (c > 0 && cellMask[ci - 1]) neighbors += 1;
        if (c < cols - 1 && cellMask[ci + 1]) neighbors += 1;
        if (r > 0 && cellMask[ci - cols]) neighbors += 1;
        if (r < rows - 1 && cellMask[ci + cols]) neighbors += 1;
        if (neighbors === 0) cellMask[ci] = 0;
      }
    }

    // Count active cells & boundary edges to verify triangle count <= MAX_ROBLOX_TRIS
    let activeCells = 0;
    let boundaryEdges = 0;
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const ci = r * cols + c;
        if (!cellMask[ci]) continue;
        activeCells += 1;
        if (c === 0 || !cellMask[ci - 1]) boundaryEdges += 1;
        if (c === cols - 1 || !cellMask[ci + 1]) boundaryEdges += 1;
        if (r === 0 || !cellMask[ci - cols]) boundaryEdges += 1;
        if (r === rows - 1 || !cellMask[ci + cols]) boundaryEdges += 1;
      }
    }

    if (activeCells === 0) continue;
    const estTris = activeCells * 4 + boundaryEdges * 2;
    if (estTris > MAX_ROBLOX_TRIS && maxAxis > 32) {
      continue;
    }

    // Vertex grid (cols + 1) x (rows + 1)
    const vCols = cols + 1;
    const vRows = rows + 1;
    const vActive = new Uint8Array(vCols * vRows);
    const vLuma = new Float32Array(vCols * vRows);

    for (let vr = 0; vr < vRows; vr += 1) {
      for (let vc = 0; vc < vCols; vc += 1) {
        let count = 0;
        let sumLum = 0;
        for (let dr = -1; dr <= 0; dr += 1) {
          for (let dc = -1; dc <= 0; dc += 1) {
            const cr = vr + dr;
            const cc = vc + dc;
            if (cr >= 0 && cr < rows && cc >= 0 && cc < cols) {
              const ci = cr * cols + cc;
              if (cellMask[ci]) {
                count += 1;
                sumLum += lumaGrid[ci];
              }
            }
          }
        }
        if (count > 0) {
          const vi = vr * vCols + vc;
          vActive[vi] = 1;
          vLuma[vi] = sumLum / count;
        }
      }
    }

    // Compute chamfer distance-from-boundary on vertices
    const dist = new Float32Array(vCols * vRows);
    const INF = 1e6;
    for (let vr = 0; vr < vRows; vr += 1) {
      for (let vc = 0; vc < vCols; vc += 1) {
        const vi = vr * vCols + vc;
        if (!vActive[vi]) {
          dist[vi] = 0;
          continue;
        }
        // Check if on silhouette boundary (missing any of the 4 adjacent cells)
        let adjCells = 0;
        for (let dr = -1; dr <= 0; dr += 1) {
          for (let dc = -1; dc <= 0; dc += 1) {
            const cr = vr + dr;
            const cc = vc + dc;
            if (cr >= 0 && cr < rows && cc >= 0 && cc < cols && cellMask[cr * cols + cc]) {
              adjCells += 1;
            }
          }
        }
        dist[vi] = adjCells < 4 ? 0.15 : INF;
      }
    }

    // Two-pass Euclidean-like distance transform
    for (let vr = 0; vr < vRows; vr += 1) {
      for (let vc = 0; vc < vCols; vc += 1) {
        const vi = vr * vCols + vc;
        if (dist[vi] <= 0.15) continue;
        let best = dist[vi];
        if (vc > 0) best = Math.min(best, dist[vi - 1] + 1);
        if (vr > 0) best = Math.min(best, dist[vi - vCols] + 1);
        if (vc > 0 && vr > 0) best = Math.min(best, dist[vi - vCols - 1] + 1.414);
        if (vc < vCols - 1 && vr > 0) best = Math.min(best, dist[vi - vCols + 1] + 1.414);
        dist[vi] = best;
      }
    }
    for (let vr = vRows - 1; vr >= 0; vr -= 1) {
      for (let vc = vCols - 1; vc >= 0; vc -= 1) {
        const vi = vr * vCols + vc;
        if (dist[vi] <= 0.15) continue;
        let best = dist[vi];
        if (vc < vCols - 1) best = Math.min(best, dist[vi + 1] + 1);
        if (vr < vRows - 1) best = Math.min(best, dist[vi + vCols] + 1);
        if (vc < vCols - 1 && vr < vRows - 1) best = Math.min(best, dist[vi + vCols + 1] + 1.414);
        if (vc > 0 && vr < vRows - 1) best = Math.min(best, dist[vi + vCols - 1] + 1.414);
        dist[vi] = best;
      }
    }

    let maxDist = 1;
    for (let i = 0; i < dist.length; i += 1) {
      if (vActive[i] && dist[i] < INF && dist[i] > maxDist) {
        maxDist = dist[i];
      }
    }

    // Smooth height field (2 Laplacian passes for silky organic contours)
    let heightFront: Float32Array = new Float32Array(vCols * vRows);
    let heightBack: Float32Array = new Float32Array(vCols * vRows);

    for (let i = 0; i < vCols * vRows; i += 1) {
      if (!vActive[i]) continue;
      const normDist = Math.max(0, Math.min(1, dist[i] / Math.max(2, maxDist)));
      const lumRelief = (vLuma[i] - 0.5) * 0.24;

      let baseDome: number;
      if (opts.profile === 'round' || opts.profile === 'cylindrical') {
        baseDome = Math.sqrt(normDist) * 0.85 + Math.max(-0.08, lumRelief * 0.65);
      } else if (opts.profile === 'flat_emblem') {
        baseDome = Math.min(1, normDist * 2.5) * 0.72 + lumRelief * 0.9;
      } else {
        baseDome = Math.pow(normDist, 0.58) * 0.74 + lumRelief * 0.9;
      }
      // Subtle solid lip even on outer edge so rim walls have clean thickness
      const rimFloor = 0.14;
      const fH = Math.max(0.08, Math.min(1.12, rimFloor + baseDome * 0.86));
      heightFront[i] = fH;
      heightBack[i] = opts.mirrorBack ? fH : Math.max(0.08, fH * 0.52);
    }

    const smoothField = (src: Float32Array): Float32Array => {
      const dst = new Float32Array(src);
      for (let vr = 0; vr < vRows; vr += 1) {
        for (let vc = 0; vc < vCols; vc += 1) {
          const vi = vr * vCols + vc;
          if (!vActive[vi]) continue;
          let sum = src[vi] * 2;
          let w = 2;
          const neighbors = [
            vc > 0 ? vi - 1 : -1,
            vc < vCols - 1 ? vi + 1 : -1,
            vr > 0 ? vi - vCols : -1,
            vr < vRows - 1 ? vi + vCols : -1,
          ];
          for (const ni of neighbors) {
            if (ni >= 0 && vActive[ni]) {
              sum += src[ni];
              w += 1;
            }
          }
          dst[vi] = sum / w;
        }
      }
      return dst;
    };

    heightFront = smoothField(smoothField(heightFront));
    heightBack = smoothField(smoothField(heightBack));

    // Scale to world units
    const maxSpan = Math.max(cols, rows);
    const widthUnits = (cols / maxSpan) * opts.size;
    const heightUnits = (rows / maxSpan) * opts.size;
    const halfDepth = opts.depth * 0.5;

    const vertices: Vec3[] = [];
    const uvs: Vec2[] = [];
    const frontIdxMap = new Int32Array(vCols * vRows).fill(-1);
    const backIdxMap = new Int32Array(vCols * vRows).fill(-1);

    for (let vr = 0; vr < vRows; vr += 1) {
      const yWorld = (0.5 - vr / rows) * heightUnits;
      const vCoord = vr / rows;
      for (let vc = 0; vc < vCols; vc += 1) {
        const vi = vr * vCols + vc;
        if (!vActive[vi]) continue;
        const xWorld = (vc / cols - 0.5) * widthUnits;
        const uCoord = vc / cols;

        frontIdxMap[vi] = vertices.length;
        vertices.push([xWorld, yWorld, halfDepth * heightFront[vi]]);
        uvs.push([uCoord, vCoord]);

        backIdxMap[vi] = vertices.length;
        vertices.push([xWorld, yWorld, -halfDepth * heightBack[vi]]);
        uvs.push([uCoord, vCoord]);
      }
    }

    const faces: [number, number, number][] = [];
    const triKinds: TriKind[] = [];

    const pushFace = (a: number, b: number, c: number, kind: TriKind) => {
      if (a < 0 || b < 0 || c < 0 || a === b || b === c || a === c) return;
      faces.push([a, b, c]);
      triKinds.push(kind);
    };

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const ci = r * cols + c;
        if (!cellMask[ci]) continue;

        const v00 = r * vCols + c;
        const v10 = r * vCols + (c + 1);
        const v01 = (r + 1) * vCols + c;
        const v11 = (r + 1) * vCols + (c + 1);

        // Front faces (CCW looking from +Z)
        const f00 = frontIdxMap[v00];
        const f10 = frontIdxMap[v10];
        const f01 = frontIdxMap[v01];
        const f11 = frontIdxMap[v11];
        pushFace(f00, f01, f11, 'front');
        pushFace(f00, f11, f10, 'front');

        // Back faces (CCW looking from -Z)
        const b00 = backIdxMap[v00];
        const b10 = backIdxMap[v10];
        const b01 = backIdxMap[v01];
        const b11 = backIdxMap[v11];
        pushFace(b00, b11, b01, 'back');
        pushFace(b00, b10, b11, 'back');

        // Perimeter stitched side walls
        if (r === 0 || !cellMask[ci - cols]) {
          pushFace(f00, f10, b10, 'wall');
          pushFace(f00, b10, b00, 'wall');
        }
        if (r === rows - 1 || !cellMask[ci + cols]) {
          pushFace(f11, f01, b01, 'wall');
          pushFace(f11, b01, b11, 'wall');
        }
        if (c === 0 || !cellMask[ci - 1]) {
          pushFace(f01, f00, b00, 'wall');
          pushFace(f01, b00, b01, 'wall');
        }
        if (c === cols - 1 || !cellMask[ci + 1]) {
          pushFace(f10, f11, b11, 'wall');
          pushFace(f10, b11, b10, 'wall');
        }
      }
    }

    // Compute smooth area-weighted vertex normals
    const normals: Vec3[] = vertices.map(() => [0, 0, 0]);
    for (const [ia, ib, ic] of faces) {
      const a = vertices[ia];
      const b = vertices[ib];
      const c = vertices[ic];
      const ux = b[0] - a[0];
      const uy = b[1] - a[1];
      const uz = b[2] - a[2];
      const vx = c[0] - a[0];
      const vy = c[1] - a[1];
      const vz = c[2] - a[2];
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;

      normals[ia][0] += nx;
      normals[ia][1] += ny;
      normals[ia][2] += nz;
      normals[ib][0] += nx;
      normals[ib][1] += ny;
      normals[ib][2] += nz;
      normals[ic][0] += nx;
      normals[ic][1] += ny;
      normals[ic][2] += nz;
    }

    for (let i = 0; i < normals.length; i += 1) {
      const n = normals[i];
      const len = Math.hypot(n[0], n[1], n[2]);
      if (len > 1e-8) {
        n[0] /= len;
        n[1] /= len;
        n[2] /= len;
      } else {
        n[0] = 0;
        n[1] = 0;
        n[2] = 1;
      }
    }

    return {
      mesh: {
        vertices,
        faces,
        faceKinds: triKinds,
        uvs,
        normals,
        unit: widthUnits / Math.max(1, cols),
        depth: opts.depth,
      },
      cols,
      rows,
    };
  }

  throw new Error('Gambar tidak memiliki cukup detail untuk dibangun menjadi mesh 3D.');
}

export async function generateAiMesh3d(options: AiMesh3dOptions): Promise<AiMesh3dResult> {
  const {
    mode,
    prompt,
    imageBuffer,
    depth = 1.65,
    removeBg = true,
    tolerance = 32,
    size = 10,
    mtlFilename = 'baxdev_ai3d.mtl',
    textureFilename = 'baxdev_ai3d_texture.png',
    skipAiAnalysis = false,
  } = options;

  let workingImageBuffer: Buffer;
  let aiSummary = '';

  if (mode === 'prompt') {
    const gen = await generateObjectImageViaGemini(prompt || '');
    workingImageBuffer = gen.imageBuffer;
    aiSummary = `AI Prompt (${gen.modelUsed})`;
  } else {
    if (!imageBuffer || imageBuffer.length === 0) {
      throw new Error('Kirim atau reply foto terlebih dahulu untuk membuat AI 3D Mesh dari foto.');
    }
    workingImageBuffer = imageBuffer;
    aiSummary = 'Photo 3D Relief Sculpt';
  }

  const aiProfile = skipAiAnalysis ? null : await analyzeShapeProfileWithGemini(workingImageBuffer);
  const profile = aiProfile?.profile || 'sculpted';
  const effectiveDepth = Number((depth * (aiProfile?.depthFactor ?? 1.0)).toFixed(2));
  const mirrorBack = aiProfile?.mirrorBack ?? true;
  const detectedName = aiProfile?.objectName || (prompt ? prompt.slice(0, 36) : 'AI 3D Mesh');

  if (aiProfile && mode === 'photo') {
    aiSummary = `Gemini Vision + 3D Sculpt (${profile})`;
  }

  const grid = await prepareGrid(workingImageBuffer, {
    removeBg,
    tolerance,
    maxDimension: 640,
    keepWhiteDiscardBlack: false,
  });

  const { mesh, cols, rows } = buildSculptedReliefMeshFromGrid(grid, {
    size,
    depth: effectiveDepth,
    profile,
    mirrorBack,
  });

  const { objBuffer, mtlBuffer } = meshToOBJAndMTL(
    mesh,
    'baxdev_ai3d_mat',
    mtlFilename,
    textureFilename,
  );
  const robloxMeshBuffer = buildRobloxFileMeshV2(mesh);
  const previewBuffer = await renderMeshPreviewImage({
    sourceBuffer: workingImageBuffer,
    grid,
    mesh,
    modeLabel: `AI 3D · ${profile}`,
    hudTitle: 'AI 3D MESH CREATOR (.img3d)',
    zBoost: 1.25,
    yaw: 0.44,
    pitch: 0.25,
  });

  return {
    robloxMeshBuffer,
    objBuffer,
    mtlBuffer,
    texturePngBuffer: grid.texturePngBuffer,
    previewBuffer,
    vertexCount: mesh.vertices.length,
    triangleCount: mesh.faces.length,
    gridCols: cols,
    gridRows: rows,
    modeLabel: `${aiSummary} (${effectiveDepth}d)`,
    aiSummary,
    detectedName,
    profileUsed: profile,
    sourceImageBuffer: workingImageBuffer,
  };
}
