import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { ApiError } from './gemini.ts';

export interface RgbaBuffer {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface StitchOffset {
  pairIndex: number;
  dx: number;
  dy: number;
  score: number;
}

export interface ChannelGain {
  r: number;
  g: number;
  b: number;
}

export interface ServerStitchOptions {
  targetHeight?: number;
  quality?: number;
}

export interface ServerStitchResult {
  width: number;
  height: number;
  matchScore: number;
  processingMs: number;
  offsets: StitchOffset[];
  gains: ChannelGain[];
  jpegBuffer: Buffer;
  imageDataUrl: string;
}

function decodeImageDataUrl(input: unknown, index: number): RgbaBuffer {
  if (typeof input !== 'string' || !input.trim()) {
    throw new ApiError(400, 'INVALID_IMAGE', `images[${index}] must be a non-empty base64 data URL.`);
  }

  const match = /^data:(image\/(?:jpeg|jpg|png));base64,([A-Za-z0-9+/=\s]+)$/i.exec(input.trim());
  if (!match) {
    throw new ApiError(
      400,
      'UNSUPPORTED_STITCH_FORMAT',
      `images[${index}] must be a base64 JPEG or PNG data URL (data:image/jpeg;base64,... or data:image/png;base64,...).`
    );
  }

  const mime = match[1].toLowerCase();
  const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (buf.length > 15 * 1024 * 1024) {
    throw new ApiError(413, 'IMAGE_TOO_LARGE', `images[${index}] exceeds 15 MB.`);
  }

  try {
    if (mime === 'image/png') {
      const png = PNG.sync.read(buf);
      return {
        width: png.width,
        height: png.height,
        data: new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.byteLength),
      };
    }
    const decoded = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true });
    return {
      width: decoded.width,
      height: decoded.height,
      data: decoded.data,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Decode failed';
    throw new ApiError(400, 'IMAGE_DECODE_FAILED', `Failed to decode images[${index}]: ${msg}`);
  }
}

function resizeBilinear(src: RgbaBuffer, targetW: number, targetH: number): RgbaBuffer {
  if (src.width === targetW && src.height === targetH) {
    return src;
  }

  const out = new Uint8Array(targetW * targetH * 4);
  const scaleX = src.width / targetW;
  const scaleY = src.height / targetH;

  for (let y = 0; y < targetH; y++) {
    const sy = Math.min(src.height - 1.001, y * scaleY);
    const y0 = Math.floor(sy);
    const y1 = Math.min(src.height - 1, y0 + 1);
    const fy = sy - y0;

    for (let x = 0; x < targetW; x++) {
      const sx = Math.min(src.width - 1.001, x * scaleX);
      const x0 = Math.floor(sx);
      const x1 = Math.min(src.width - 1, x0 + 1);
      const fx = sx - x0;

      const i00 = (y0 * src.width + x0) * 4;
      const i10 = (y0 * src.width + x1) * 4;
      const i01 = (y1 * src.width + x0) * 4;
      const i11 = (y1 * src.width + x1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const dstIdx = (y * targetW + x) * 4;
      out[dstIdx] = Math.round(src.data[i00] * w00 + src.data[i10] * w10 + src.data[i01] * w01 + src.data[i11] * w11);
      out[dstIdx + 1] = Math.round(src.data[i00 + 1] * w00 + src.data[i10 + 1] * w10 + src.data[i01 + 1] * w01 + src.data[i11 + 1] * w11);
      out[dstIdx + 2] = Math.round(src.data[i00 + 2] * w00 + src.data[i10 + 2] * w10 + src.data[i01 + 2] * w01 + src.data[i11 + 2] * w11);
      out[dstIdx + 3] = 255;
    }
  }

  return { width: targetW, height: targetH, data: out };
}

interface EdgeMap {
  edges: Float32Array;
  w: number;
  h: number;
  scale: number;
}

function getEdgeMap(frame: RgbaBuffer, maxDim: number): EdgeMap {
  const scale = Math.min(1, maxDim / Math.max(frame.width, frame.height));
  const w = Math.max(20, Math.round(frame.width * scale));
  const h = Math.max(20, Math.round(frame.height * scale));
  const small = resizeBilinear(frame, w, h);

  const luma = new Float32Array(w * h);
  for (let i = 0, p = 0; i < small.data.length; i += 4, p++) {
    luma[p] = 0.299 * small.data[i] + 0.587 * small.data[i + 1] + 0.114 * small.data[i + 2];
  }

  const edges = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const gx =
        -luma[i - w - 1] +
        luma[i - w + 1] -
        2 * luma[i - 1] +
        2 * luma[i + 1] -
        luma[i + w - 1] +
        luma[i + w + 1];
      const gy =
        -luma[i - w - 1] -
        2 * luma[i - w] -
        luma[i - w + 1] +
        luma[i + w - 1] +
        2 * luma[i + w] +
        luma[i + w + 1];
      edges[i] = Math.hypot(gx, gy);
    }
  }
  return { edges, w, h, scale };
}

function zncc(mapA: EdgeMap, mapB: EdgeMap, dx: number, dy: number): number {
  const x0 = Math.max(1, dx);
  const x1 = Math.min(mapA.w - 1, dx + mapB.w - 1);
  const y0 = Math.max(1, dy);
  const y1 = Math.min(mapA.h - 1, dy + mapB.h - 1);
  if (x1 - x0 < 8 || y1 - y0 < 8) return -1;

  let sumA = 0;
  let sumB = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    const rA = y * mapA.w;
    const rB = (y - dy) * mapB.w;
    for (let x = x0; x < x1; x++) {
      sumA += mapA.edges[rA + x];
      sumB += mapB.edges[rB + (x - dx)];
      n++;
    }
  }

  const mA = sumA / n;
  const mB = sumB / n;
  let num = 0;
  let dA = 0;
  let dB = 0;
  for (let y = y0; y < y1; y++) {
    const rA = y * mapA.w;
    const rB = (y - dy) * mapB.w;
    for (let x = x0; x < x1; x++) {
      const a = mapA.edges[rA + x] - mA;
      const b = mapB.edges[rB + (x - dx)] - mB;
      num += a * b;
      dA += a * a;
      dB += b * b;
    }
  }

  const denom = Math.sqrt(dA * dB);
  return denom > 1e-6 ? num / denom : -1;
}

function findOffset(frameA: RgbaBuffer, frameB: RgbaBuffer): { dx: number; dy: number; score: number } {
  const cA = getEdgeMap(frameA, 220);
  const cB = getEdgeMap(frameB, 220);
  const minDx = Math.floor(cA.w * 0.15);
  const maxDx = Math.floor(cA.w * 0.85);
  const maxDy = Math.floor(cA.h * 0.12);

  let bestDx = Math.round(cA.w * 0.5);
  let bestDy = 0;
  let bestScore = -1;

  for (let dx = minDx; dx <= maxDx; dx++) {
    for (let dy = -maxDy; dy <= maxDy; dy++) {
      const s = zncc(cA, cB, dx, dy);
      if (s > bestScore) {
        bestScore = s;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }

  const fA = getEdgeMap(frameA, 480);
  const fB = getEdgeMap(frameB, 480);
  const ratio = fA.scale / cA.scale;
  const cx = Math.round(bestDx * ratio);
  const cy = Math.round(bestDy * ratio);
  const win = Math.max(4, Math.ceil(ratio * 2));

  let fineDx = cx;
  let fineDy = cy;
  let fineScore = -1;
  for (let dx = cx - win; dx <= cx + win; dx++) {
    for (let dy = cy - win; dy <= cy + win; dy++) {
      const s = zncc(fA, fB, dx, dy);
      if (s > fineScore) {
        fineScore = s;
        fineDx = dx;
        fineDy = dy;
      }
    }
  }

  return {
    dx: Math.round(fineDx / fA.scale),
    dy: Math.round(fineDy / fA.scale),
    score: fineScore,
  };
}

function computeOverlapGain(frameA: RgbaBuffer, frameB: RgbaBuffer, dx: number, dy: number): ChannelGain {
  const x0 = Math.max(0, dx);
  const x1 = Math.min(frameA.width, dx + frameB.width);
  const y0 = Math.max(0, dy);
  const y1 = Math.min(frameA.height, dy + frameB.height);
  const ow = x1 - x0;
  const oh = y1 - y0;
  if (ow < 12 || oh < 12) return { r: 1, g: 1, b: 1 };

  let rA = 0, gA = 0, bA = 0, rB = 0, gB = 0, bB = 0, n = 0;

  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const idxA = (y * frameA.width + x) * 4;
      const idxB = ((y - dy) * frameB.width + (x - dx)) * 4;

      const ar = frameA.data[idxA];
      const ag = frameA.data[idxA + 1];
      const ab = frameA.data[idxA + 2];
      const br = frameB.data[idxB];
      const bg = frameB.data[idxB + 1];
      const bb = frameB.data[idxB + 2];

      if (ar > 245 && ag > 245 && ab > 245) continue;
      if (br > 245 && bg > 245 && bb > 245) continue;

      rA += ar; gA += ag; bA += ab;
      rB += br; gB += bg; bB += bb;
      n++;
    }
  }

  if (n < 20) return { r: 1, g: 1, b: 1 };
  const clamp = (v: number) => Math.max(0.75, Math.min(1.35, v));
  return {
    r: clamp(rA / Math.max(1, rB)),
    g: clamp(gA / Math.max(1, gB)),
    b: clamp(bA / Math.max(1, bB)),
  };
}

export function stitchPanoramaServer(
  images: unknown[],
  options: ServerStitchOptions = {}
): ServerStitchResult {
  const startedAt = Date.now();

  if (!Array.isArray(images) || images.length < 2 || images.length > 5) {
    throw new ApiError(400, 'INVALID_FRAME_COUNT', 'Provide between 2 and 5 images.');
  }

  const rawFrames = images.map((img, i) => decodeImageDataUrl(img, i));

  const requestedH = typeof options.targetHeight === 'number' && Number.isFinite(options.targetHeight)
    ? Math.max(240, Math.min(1400, Math.round(options.targetHeight)))
    : Math.min(1200, rawFrames[0].height);

  const quality = typeof options.quality === 'number' && Number.isFinite(options.quality)
    ? Math.max(50, Math.min(98, Math.round(options.quality)))
    : 90;

  const frames = rawFrames.map((f) => {
    const scale = requestedH / f.height;
    const w = Math.max(20, Math.round(f.width * scale));
    return resizeBilinear(f, w, requestedH);
  });

  const offsets: StitchOffset[] = [];
  const gains: ChannelGain[] = [{ r: 1, g: 1, b: 1 }];
  const clampTotalGain = (v: number) => Math.max(0.72, Math.min(1.4, v));

  for (let i = 0; i < frames.length - 1; i++) {
    const off = findOffset(frames[i], frames[i + 1]);
    offsets.push({ pairIndex: i, dx: off.dx, dy: off.dy, score: Number(off.score.toFixed(4)) });
    const pairGain = computeOverlapGain(frames[i], frames[i + 1], off.dx, off.dy);
    const prevG = gains[i];
    gains.push({
      r: Number(clampTotalGain(prevG.r * pairGain.r).toFixed(4)),
      g: Number(clampTotalGain(prevG.g * pairGain.g).toFixed(4)),
      b: Number(clampTotalGain(prevG.b * pairGain.b).toFixed(4)),
    });
  }

  const placements = [{ x: 0, y: 0, frame: frames[0], gain: gains[0] }];
  for (let i = 1; i < frames.length; i++) {
    const prev = placements[i - 1];
    placements.push({
      x: prev.x + offsets[i - 1].dx,
      y: prev.y + offsets[i - 1].dy,
      frame: frames[i],
      gain: gains[i],
    });
  }

  const minX = Math.min(...placements.map((p) => p.x));
  const minY = Math.min(...placements.map((p) => p.y));
  const maxX = Math.max(...placements.map((p) => p.x + p.frame.width));
  const maxY = Math.max(...placements.map((p) => p.y + p.frame.height));

  const outW = maxX - minX;
  const outH = maxY - minY;
  const workData = new Uint8Array(outW * outH * 4);
  // Fill opaque dark background
  for (let i = 3; i < workData.length; i += 4) {
    workData[i] = 255;
  }

  placements.forEach((p, idx) => {
    const drawX = p.x - minX;
    const drawY = p.y - minY;
    const fw = p.frame.width;
    const fh = p.frame.height;
    const g = p.gain;

    if (idx === 0) {
      for (let y = 0; y < fh; y++) {
        for (let x = 0; x < fw; x++) {
          const sIdx = (y * fw + x) * 4;
          const dIdx = ((drawY + y) * outW + (drawX + x)) * 4;
          workData[dIdx] = p.frame.data[sIdx];
          workData[dIdx + 1] = p.frame.data[sIdx + 1];
          workData[dIdx + 2] = p.frame.data[sIdx + 2];
          workData[dIdx + 3] = 255;
        }
      }
      return;
    }

    const prev = placements[idx - 1];
    const overlapW = Math.max(20, prev.x + prev.frame.width - p.x);
    const ramp = Math.min(overlapW, Math.floor(fw * 0.85));

    for (let y = 0; y < fh; y++) {
      const dstY = drawY + y;
      if (dstY < 0 || dstY >= outH) continue;

      for (let x = 0; x < fw; x++) {
        const dstX = drawX + x;
        if (dstX < 0 || dstX >= outW) continue;

        const alpha = x < ramp ? 0.5 - 0.5 * Math.cos((Math.PI * x) / ramp) : 1;
        const sIdx = (y * fw + x) * 4;
        const dIdx = (dstY * outW + dstX) * 4;

        const sr = Math.min(255, p.frame.data[sIdx] * g.r);
        const sg = Math.min(255, p.frame.data[sIdx + 1] * g.g);
        const sb = Math.min(255, p.frame.data[sIdx + 2] * g.b);

        if (alpha >= 0.999) {
          workData[dIdx] = Math.round(sr);
          workData[dIdx + 1] = Math.round(sg);
          workData[dIdx + 2] = Math.round(sb);
        } else if (alpha > 0.001) {
          const inv = 1 - alpha;
          workData[dIdx] = Math.round(workData[dIdx] * inv + sr * alpha);
          workData[dIdx + 1] = Math.round(workData[dIdx + 1] * inv + sg * alpha);
          workData[dIdx + 2] = Math.round(workData[dIdx + 2] * inv + sb * alpha);
        }
      }
    }
  });

  const cropTop = Math.max(...placements.map((p) => p.y - minY));
  const cropBottom = Math.min(...placements.map((p) => p.y - minY + p.frame.height));
  const croppedH = cropBottom - cropTop;

  let finalData = workData;
  let finalH = outH;

  if (croppedH > 80 && croppedH < outH) {
    finalH = croppedH;
    finalData = new Uint8Array(outW * finalH * 4);
    for (let y = 0; y < finalH; y++) {
      const srcStart = ((cropTop + y) * outW) * 4;
      const srcEnd = srcStart + outW * 4;
      finalData.set(workData.subarray(srcStart, srcEnd), y * outW * 4);
    }
  }

  const encoded = jpeg.encode(
    {
      data: finalData,
      width: outW,
      height: finalH,
    },
    quality
  );

  const jpegBuffer = Buffer.from(encoded.data);
  const imageDataUrl = `data:image/jpeg;base64,${jpegBuffer.toString('base64')}`;
  const minScore = Math.min(...offsets.map((o) => o.score));

  return {
    width: outW,
    height: finalH,
    matchScore: Number(minScore.toFixed(4)),
    processingMs: Date.now() - startedAt,
    offsets,
    gains,
    jpegBuffer,
    imageDataUrl,
  };
}
