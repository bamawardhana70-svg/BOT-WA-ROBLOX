import sharp from 'sharp';

export interface HdImageResult {
  photoBuffer: Buffer;
  documentBuffer: Buffer;
  originalWidth: number;
  originalHeight: number;
  hdWidth: number;
  hdHeight: number;
  scaleFactor: number;
}

const MAX_HD_DIMENSION = 3840;
const MAX_DOCUMENT_BYTES = 24 * 1024 * 1024;

export async function enhanceImageToHd(inputBuffer: Buffer): Promise<HdImageResult> {
  if (!inputBuffer || inputBuffer.length === 0) {
    throw new Error('Buffer gambar kosong');
  }

  const base = sharp(inputBuffer, { failOn: 'none', pages: 1 }).rotate();
  const meta = await base.metadata();
  const origW = meta.width || 0;
  const origH = meta.height || 0;
  if (origW <= 0 || origH <= 0) {
    throw new Error('Format gambar tidak valid atau tidak terbaca');
  }

  const maxOrig = Math.max(origW, origH);
  let targetScale = 1;
  if (maxOrig < 900) {
    targetScale = Math.min(3, MAX_HD_DIMENSION / maxOrig);
  } else if (maxOrig < 1920) {
    targetScale = Math.min(2, MAX_HD_DIMENSION / maxOrig);
  } else if (maxOrig < 3200) {
    targetScale = Math.min(1.5, MAX_HD_DIMENSION / maxOrig);
  }

  const hdWidth = Math.max(origW, Math.round(origW * targetScale));
  const hdHeight = Math.max(origH, Math.round(origH * targetScale));
  const actualScale = Number((hdWidth / origW).toFixed(2));

  let enhanced = sharp(inputBuffer, { failOn: 'none', pages: 1 }).rotate();

  // Smooth JPEG compression artifacts on low-res inputs before upscaling
  if (maxOrig < 900) {
    enhanced = enhanced.median(1);
  }

  if (hdWidth > origW || hdHeight > origH) {
    enhanced = enhanced.resize(hdWidth, hdHeight, {
      kernel: sharp.kernel.lanczos3,
      fit: 'fill',
      withoutEnlargement: false,
    });
  }

  enhanced = enhanced
    .modulate({
      brightness: 1.01,
      saturation: 1.06,
    })
    .sharpen({
      sigma: 1.15,
      m1: 0.8,
      m2: 2.0,
      x1: 2,
      y2: 10,
      y3: 20,
    });

  const enhancedRaw = await enhanced.png({ compressionLevel: 6, adaptiveFiltering: true }).toBuffer();

  const photoBuffer = await sharp(enhancedRaw)
    .flatten({ background: '#ffffff' })
    .jpeg({
      quality: 95,
      chromaSubsampling: '4:4:4',
      mozjpeg: true,
    })
    .toBuffer();

  let documentBuffer = enhancedRaw;
  if (documentBuffer.length > MAX_DOCUMENT_BYTES) {
    documentBuffer = await sharp(enhancedRaw)
      .flatten({ background: '#ffffff' })
      .jpeg({
        quality: 98,
        chromaSubsampling: '4:4:4',
        mozjpeg: true,
      })
      .toBuffer();
  }

  return {
    photoBuffer,
    documentBuffer,
    originalWidth: origW,
    originalHeight: origH,
    hdWidth,
    hdHeight,
    scaleFactor: actualScale,
  };
}
