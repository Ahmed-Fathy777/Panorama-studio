import type { ChannelGain, PhotoSlot, StitchOffset, StitchResult } from '../types/panorama';

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image file.'));
    img.src = src;
  });
}

export async function fileToPhotoSlot(file: File): Promise<PhotoSlot> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(objectUrl);
    // Normalize into a clean JPEG data URL (max 1600px tall) for reliable API + Canvas transport
    const maxH = 1400;
    const scale = Math.min(1, maxH / Math.max(1, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable.');
    ctx.drawImage(img, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    canvas.width = 0;
    canvas.height = 0;

    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: file.name,
      url: objectUrl,
      dataUrl,
      width: w,
      height: h,
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

export async function resizeDataUrl(dataUrl: string, maxWidth: number, quality = 0.8): Promise<string> {
  const img = await loadImageElement(dataUrl);
  const scale = Math.min(1, maxWidth / Math.max(1, img.naturalWidth));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');
  ctx.drawImage(img, 0, 0, w, h);
  const out = canvas.toDataURL('image/jpeg', quality);
  canvas.width = 0;
  canvas.height = 0;
  return out;
}

/**
 * Generates 4 overlapping procedural landscape frames via HTML5 Canvas
 * for instant offline & API testing without external network images.
 */
export async function generateSamplePanoramaFrames(): Promise<PhotoSlot[]> {
  const fullW = 1920;
  const fullH = 680;
  const master = document.createElement('canvas');
  master.width = fullW;
  master.height = fullH;
  const ctx = master.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');

  // Sky dusk gradient
  const sky = ctx.createLinearGradient(0, 0, 0, fullH * 0.72);
  sky.addColorStop(0, '#0f172a');
  sky.addColorStop(0.45, '#1e293b');
  sky.addColorStop(0.8, '#b45309');
  sky.addColorStop(1, '#f59e0b');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, fullW, fullH);

  // Sun disc
  const sunGrad = ctx.createRadialGradient(1320, 260, 12, 1320, 260, 170);
  sunGrad.addColorStop(0, 'rgba(254, 243, 199, 0.95)');
  sunGrad.addColorStop(0.35, 'rgba(245, 158, 11, 0.45)');
  sunGrad.addColorStop(1, 'rgba(245, 158, 11, 0)');
  ctx.fillStyle = sunGrad;
  ctx.fillRect(1100, 60, 440, 400);

  // Distant mountain ridge
  ctx.fillStyle = '#1e293b';
  ctx.beginPath();
  ctx.moveTo(0, 470);
  const farPeaks = [
    [160, 310], [340, 390], [520, 250], [740, 360], [960, 220],
    [1180, 340], [1400, 240], [1620, 355], [1810, 270], [1920, 330],
  ];
  for (const [px, py] of farPeaks) ctx.lineTo(px, py);
  ctx.lineTo(fullW, fullH);
  ctx.lineTo(0, fullH);
  ctx.closePath();
  ctx.fill();

  // Midground forested ridge with crisp landmarks (towers, pines, cabins)
  ctx.fillStyle = '#0f172a';
  ctx.beginPath();
  ctx.moveTo(0, 520);
  const midPeaks = [
    [120, 430], [290, 480], [470, 370], [670, 455], [890, 350],
    [1080, 465], [1290, 385], [1500, 445], [1720, 360], [1920, 430],
  ];
  for (const [px, py] of midPeaks) ctx.lineTo(px, py);
  ctx.lineTo(fullW, fullH);
  ctx.lineTo(0, fullH);
  ctx.closePath();
  ctx.fill();

  // Lake reflection band
  const water = ctx.createLinearGradient(0, 500, 0, fullH);
  water.addColorStop(0, '#090d16');
  water.addColorStop(1, '#18181b');
  ctx.fillStyle = water;
  ctx.fillRect(0, 505, fullW, fullH - 505);

  // Crisp architectural & natural landmarks across overlap zones for strong ZNCC edge correlation
  const landmarks = [
    { x: 380, y: 405, h: 95, type: 'tower' },
    { x: 760, y: 425, h: 75, type: 'pine' },
    { x: 1120, y: 400, h: 90, type: 'arch' },
    { x: 1470, y: 410, h: 85, type: 'tower' },
  ];

  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 2.5;
  landmarks.forEach((lm) => {
    ctx.fillStyle = '#09090b';
    if (lm.type === 'tower') {
      ctx.fillRect(lm.x - 14, lm.y - lm.h, 28, lm.h + 20);
      ctx.strokeRect(lm.x - 14, lm.y - lm.h, 28, lm.h + 20);
      ctx.fillStyle = '#fbbf24';
      ctx.fillRect(lm.x - 5, lm.y - lm.h + 12, 10, 14);
    } else if (lm.type === 'pine') {
      for (let k = -2; k <= 2; k++) {
        const tx = lm.x + k * 24;
        ctx.beginPath();
        ctx.moveTo(tx, lm.y - lm.h);
        ctx.lineTo(tx - 16, lm.y + 15);
        ctx.lineTo(tx + 16, lm.y + 15);
        ctx.closePath();
        ctx.fill();
      }
    } else {
      ctx.beginPath();
      ctx.arc(lm.x, lm.y, 44, Math.PI, 0);
      ctx.lineTo(lm.x + 44, lm.y + 30);
      ctx.lineTo(lm.x - 44, lm.y + 30);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  });

  // Water horizon shimmer lines
  ctx.fillStyle = 'rgba(245, 158, 11, 0.25)';
  for (let i = 0; i < 48; i++) {
    const rx = 40 + ((i * 73) % (fullW - 120));
    const ry = 525 + ((i * 29) % 130);
    const rw = 30 + ((i * 19) % 85);
    ctx.fillRect(rx, ry, rw, 2);
  }

  // Slice into 4 overlapping frames (52% overlap) with slight vertical jitter & exposure shift
  const sliceW = 720;
  const stepX = 390;
  const verticalOffsets = [0, 8, -6, 5];
  const brightnessFactors = [1.0, 0.94, 1.05, 0.96];
  const slots: PhotoSlot[] = [];

  for (let i = 0; i < 4; i++) {
    const slice = document.createElement('canvas');
    slice.width = sliceW;
    slice.height = fullH - 24;
    const sCtx = slice.getContext('2d');
    if (!sCtx) continue;

    sCtx.filter = `brightness(${brightnessFactors[i]})`;
    sCtx.drawImage(
      master,
      i * stepX,
      12 + verticalOffsets[i],
      sliceW,
      fullH - 24,
      0,
      0,
      sliceW,
      fullH - 24
    );

    const dataUrl = slice.toDataURL('image/jpeg', 0.92);
    slice.width = 0;
    slice.height = 0;

    slots.push({
      id: `sample-${i + 1}-${Date.now()}`,
      name: `sample_ridge_0${i + 1}.jpg`,
      url: dataUrl,
      dataUrl,
      width: sliceW,
      height: fullH - 24,
    });
  }

  master.width = 0;
  master.height = 0;
  return slots;
}

function toSizedCanvas(img: HTMLImageElement, targetH: number): HTMLCanvasElement {
  const scale = targetH / img.naturalHeight;
  const w = Math.round(img.naturalWidth * scale);
  const h = Math.round(targetH);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d')!.drawImage(img, 0, 0, w, h);
  return c;
}

function getEdgeMap(canvas: HTMLCanvasElement, maxDim: number) {
  const scale = Math.min(1, maxDim / Math.max(canvas.width, canvas.height));
  const w = Math.max(20, Math.round(canvas.width * scale));
  const h = Math.max(20, Math.round(canvas.height * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(canvas, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  c.width = 0;
  c.height = 0;

  const luma = new Float32Array(w * h);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    luma[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }

  const edges = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const gx =
        -luma[i - w - 1] + luma[i - w + 1] - 2 * luma[i - 1] + 2 * luma[i + 1] - luma[i + w - 1] + luma[i + w + 1];
      const gy =
        -luma[i - w - 1] - 2 * luma[i - w] - luma[i - w + 1] + luma[i + w - 1] + 2 * luma[i + w] + luma[i + w + 1];
      edges[i] = Math.hypot(gx, gy);
    }
  }
  return { edges, w, h, scale };
}

function zncc(
  mapA: ReturnType<typeof getEdgeMap>,
  mapB: ReturnType<typeof getEdgeMap>,
  dx: number,
  dy: number
): number {
  const x0 = Math.max(1, dx);
  const x1 = Math.min(mapA.w - 1, dx + mapB.w - 1);
  const y0 = Math.max(1, dy);
  const y1 = Math.min(mapA.h - 1, dy + mapB.h - 1);
  if (x1 - x0 < 8 || y1 - y0 < 8) return -1;

  let sumA = 0, sumB = 0, n = 0;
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
  let num = 0, dA = 0, dB = 0;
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

function findOffset(canvasA: HTMLCanvasElement, canvasB: HTMLCanvasElement) {
  const cA = getEdgeMap(canvasA, 220);
  const cB = getEdgeMap(canvasB, 220);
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

  const fA = getEdgeMap(canvasA, 480);
  const fB = getEdgeMap(canvasB, 480);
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

function computeOverlapGain(
  canvasA: HTMLCanvasElement,
  canvasB: HTMLCanvasElement,
  dx: number,
  dy: number
): ChannelGain {
  const x0 = Math.max(0, dx);
  const x1 = Math.min(canvasA.width, dx + canvasB.width);
  const y0 = Math.max(0, dy);
  const y1 = Math.min(canvasA.height, dy + canvasB.height);
  const ow = x1 - x0;
  const oh = y1 - y0;
  if (ow < 12 || oh < 12) return { r: 1, g: 1, b: 1 };

  const dataA = canvasA.getContext('2d')!.getImageData(x0, y0, ow, oh).data;
  const dataB = canvasB.getContext('2d')!.getImageData(x0 - dx, y0 - dy, ow, oh).data;

  let rA = 0, gA = 0, bA = 0, rB = 0, gB = 0, bB = 0, n = 0;
  for (let i = 0; i < dataA.length; i += 16) {
    if (dataA[i] > 245 && dataA[i + 1] > 245 && dataA[i + 2] > 245) continue;
    if (dataB[i] > 245 && dataB[i + 1] > 245 && dataB[i + 2] > 245) continue;
    rA += dataA[i];
    gA += dataA[i + 1];
    bA += dataA[i + 2];
    rB += dataB[i];
    gB += dataB[i + 1];
    bB += dataB[i + 2];
    n++;
  }
  if (n < 20) return { r: 1, g: 1, b: 1 };
  const clamp = (v: number) => Math.max(0.75, Math.min(1.35, v));
  return {
    r: clamp(rA / Math.max(1, rB)),
    g: clamp(gA / Math.max(1, gB)),
    b: clamp(bA / Math.max(1, bB)),
  };
}

export async function stitchPanoramaBrowser(slots: PhotoSlot[]): Promise<StitchResult> {
  const startedAt = performance.now();
  const images = await Promise.all(slots.map((s) => loadImageElement(s.dataUrl)));

  const targetH = Math.min(1400, images[0].naturalHeight);
  const frames = images.map((img) => toSizedCanvas(img, targetH));

  const offsets: StitchOffset[] = [];
  const gains: ChannelGain[] = [{ r: 1, g: 1, b: 1 }];
  const clampTotal = (v: number) => Math.max(0.72, Math.min(1.4, v));

  for (let i = 0; i < frames.length - 1; i++) {
    const off = findOffset(frames[i], frames[i + 1]);
    offsets.push({ pairIndex: i, dx: off.dx, dy: off.dy, score: Number(off.score.toFixed(4)) });
    const pairGain = computeOverlapGain(frames[i], frames[i + 1], off.dx, off.dy);
    const prevG = gains[i];
    gains.push({
      r: Number(clampTotal(prevG.r * pairGain.r).toFixed(4)),
      g: Number(clampTotal(prevG.g * pairGain.g).toFixed(4)),
      b: Number(clampTotal(prevG.b * pairGain.b).toFixed(4)),
    });
  }

  const placements = [{ x: 0, y: 0, canvas: frames[0], gain: gains[0] }];
  for (let i = 1; i < frames.length; i++) {
    const prev = placements[i - 1];
    placements.push({
      x: prev.x + offsets[i - 1].dx,
      y: prev.y + offsets[i - 1].dy,
      canvas: frames[i],
      gain: gains[i],
    });
  }

  const minX = Math.min(...placements.map((p) => p.x));
  const minY = Math.min(...placements.map((p) => p.y));
  const maxX = Math.max(...placements.map((p) => p.x + p.canvas.width));
  const maxY = Math.max(...placements.map((p) => p.y + p.canvas.height));

  const outW = maxX - minX;
  const outH = maxY - minY;

  const workCanvas = document.createElement('canvas');
  workCanvas.width = outW;
  workCanvas.height = outH;
  const ctx = workCanvas.getContext('2d')!;

  const layer = document.createElement('canvas');
  const lCtx = layer.getContext('2d')!;

  placements.forEach((p, idx) => {
    const drawX = p.x - minX;
    const drawY = p.y - minY;

    if (idx === 0) {
      ctx.drawImage(p.canvas, drawX, drawY);
      return;
    }

    const prev = placements[idx - 1];
    const overlapW = Math.max(20, prev.x + prev.canvas.width - p.x);
    const ramp = Math.min(overlapW, Math.floor(p.canvas.width * 0.85));

    layer.width = p.canvas.width;
    layer.height = p.canvas.height;
    lCtx.clearRect(0, 0, layer.width, layer.height);
    lCtx.drawImage(p.canvas, 0, 0);

    const g = p.gain;
    if (Math.abs(g.r - 1) > 0.015 || Math.abs(g.g - 1) > 0.015 || Math.abs(g.b - 1) > 0.015) {
      const imgData = lCtx.getImageData(0, 0, layer.width, layer.height);
      const d = imgData.data;
      for (let k = 0; k < d.length; k += 4) {
        d[k] = Math.min(255, d[k] * g.r);
        d[k + 1] = Math.min(255, d[k + 1] * g.g);
        d[k + 2] = Math.min(255, d[k + 2] * g.b);
      }
      lCtx.putImageData(imgData, 0, 0);
    }

    lCtx.globalCompositeOperation = 'destination-in';
    const grad = lCtx.createLinearGradient(0, 0, ramp, 0);
    for (let s = 0; s <= 16; s++) {
      const t = s / 16;
      const alpha = 0.5 - 0.5 * Math.cos(Math.PI * t);
      grad.addColorStop(t, `rgba(0,0,0,${alpha.toFixed(3)})`);
    }
    lCtx.fillStyle = grad;
    lCtx.fillRect(0, 0, layer.width, layer.height);
    lCtx.globalCompositeOperation = 'source-over';

    ctx.drawImage(layer, drawX, drawY);
  });

  const cropTop = Math.max(...placements.map((p) => p.y - minY));
  const cropBottom = Math.min(...placements.map((p) => p.y - minY + p.canvas.height));
  const croppedH = cropBottom - cropTop;

  const outCanvas = document.createElement('canvas');
  let finalH = outH;
  if (croppedH > 80) {
    finalH = croppedH;
    outCanvas.width = outW;
    outCanvas.height = finalH;
    outCanvas.getContext('2d')!.drawImage(workCanvas, 0, cropTop, outW, finalH, 0, 0, outW, finalH);
  } else {
    outCanvas.width = outW;
    outCanvas.height = outH;
    outCanvas.getContext('2d')!.drawImage(workCanvas, 0, 0);
  }

  const imageDataUrl = outCanvas.toDataURL('image/jpeg', 0.92);

  frames.forEach((c) => {
    c.width = 0;
    c.height = 0;
  });
  workCanvas.width = 0;
  workCanvas.height = 0;
  layer.width = 0;
  layer.height = 0;
  outCanvas.width = 0;
  outCanvas.height = 0;

  const minScore = Math.min(...offsets.map((o) => o.score));
  return {
    width: outW,
    height: finalH,
    matchScore: Number(minScore.toFixed(4)),
    processingMs: Math.round(performance.now() - startedAt),
    imageDataUrl,
    engine: 'browser',
    offsets,
    gains,
  };
}
