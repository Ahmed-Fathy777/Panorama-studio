import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowLeftRight,
  Download,
  Maximize2,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X,
  CheckCircle2,
  AlertCircle,
  Info,
} from 'lucide-react';
import type {
  AutoOrderResponse,
  PanoramaAnalysisResponse,
  PhotoSlot,
  StitchResult,
} from '../types/panorama';
import {
  generateSamplePanoramaFrames,
  resizeDataUrl,
  stitchPanoramaBrowser,
} from '../utils/clientStitcher';
import { ApiClientError, parseApiResponse } from '../utils/apiClient';

interface StudioWorkspaceProps {
  photos: PhotoSlot[];
  setPhotos: React.Dispatch<React.SetStateAction<PhotoSlot[]>>;
  onAddFiles: (files: FileList | null) => Promise<void>;
  onOpenUploadPicker: () => void;
  stitchResult: StitchResult | null;
  setStitchResult: React.Dispatch<React.SetStateAction<StitchResult | null>>;
  onOpenApiWithPayload: () => void;
}

export const StudioWorkspace: React.FC<StudioWorkspaceProps> = ({
  photos,
  setPhotos,
  onAddFiles,
  onOpenUploadPicker,
  stitchResult,
  setStitchResult,
  onOpenApiWithPayload,
}) => {
  const [dragActive, setDragActive] = useState(false);
  const [engine, setEngine] = useState<'server' | 'browser'>('server');
  const [busyAction, setBusyAction] = useState<'stitch' | 'order' | 'analyze' | 'sample' | null>(null);
  const [status, setStatus] = useState<{ text: string; tone: 'neutral' | 'success' | 'error' }>({
    text: 'Select 2 or more overlapping photos or load the sample sequence to start.',
    tone: 'neutral',
  });
  const [orderInfo, setOrderInfo] = useState<AutoOrderResponse | null>(null);
  const [analysis, setAnalysis] = useState<PanoramaAnalysisResponse | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [aiCooldownSec, setAiCooldownSec] = useState(0);

  useEffect(() => {
    if (aiCooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setAiCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [aiCooldownSec]);

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxOpen]);

  const movePhoto = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= photos.length) return;
    setPhotos((prev) => {
      const copy = [...prev];
      [copy[index], copy[nextIdx]] = [copy[nextIdx], copy[index]];
      return copy;
    });
    setOrderInfo(null);
  };

  const removePhoto = (index: number) => {
    setPhotos((prev) => {
      const target = prev[index];
      if (target?.url.startsWith('blob:')) {
        URL.revokeObjectURL(target.url);
      }
      return prev.filter((_, i) => i !== index);
    });
    setOrderInfo(null);
  };

  const handleReverse = () => {
    if (photos.length < 2) return;
    setPhotos((prev) => [...prev].reverse());
    setOrderInfo(null);
    setStatus({ text: 'Reversed frame order from left to right.', tone: 'neutral' });
  };

  const handleClear = () => {
    photos.forEach((p) => {
      if (p.url.startsWith('blob:')) URL.revokeObjectURL(p.url);
    });
    setPhotos([]);
    setStitchResult(null);
    setOrderInfo(null);
    setAnalysis(null);
    setStatus({
      text: 'Cleared all frames. Select 2 or more overlapping photos to begin.',
      tone: 'neutral',
    });
  };

  const handleLoadSample = async () => {
    setBusyAction('sample');
    try {
      photos.forEach((p) => {
        if (p.url.startsWith('blob:')) URL.revokeObjectURL(p.url);
      });
      const samples = await generateSamplePanoramaFrames();
      setPhotos(samples);
      setStitchResult(null);
      setOrderInfo(null);
      setAnalysis(null);
      setStatus({
        text: 'Loaded 4 overlapping ridge frames. Choose Server REST API or Browser Canvas to stitch.',
        tone: 'success',
      });
    } catch (err) {
      setStatus({
        text: err instanceof Error ? err.message : 'Failed to generate sample frames.',
        tone: 'error',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleStitch = async () => {
    if (photos.length < 2) return;
    setBusyAction('stitch');
    setAnalysis(null);
    setStatus({
      text:
        engine === 'server'
          ? `Sending ${photos.length} frames to POST /api/v1/panorama/stitch...`
          : `Aligning and blending ${photos.length} frames in browser canvas...`,
      tone: 'neutral',
    });

    try {
      if (engine === 'browser') {
        const result = await stitchPanoramaBrowser(photos);
        setStitchResult(result);
        setStatus({
          text: `Stitched ${photos.length} frames in browser (${result.width} × ${result.height} px).`,
          tone: 'success',
        });
      } else {
        const res = await fetch('/api/v1/panorama/stitch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            images: photos.map((p) => p.dataUrl),
            quality: 90,
          }),
        });
        const data = await parseApiResponse<{
          width: number;
          height: number;
          matchScore: number;
          processingMs: number;
          imageDataUrl: string;
          offsets?: StitchResult['offsets'];
          gains?: StitchResult['gains'];
        }>(res);
        setStitchResult({
          width: data.width,
          height: data.height,
          matchScore: data.matchScore,
          processingMs: data.processingMs,
          imageDataUrl: data.imageDataUrl,
          engine: 'server',
          offsets: data.offsets ?? [],
          gains: data.gains ?? [],
        });
        setStatus({
          text: `Server API stitched ${photos.length} frames (${data.width} × ${data.height} px in ${data.processingMs} ms).`,
          tone: 'success',
        });
      }
    } catch (err) {
      setStatus({
        text: err instanceof Error ? err.message : 'Stitching failed.',
        tone: 'error',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleAutoOrder = async () => {
    if (photos.length < 2) return;
    setBusyAction('order');
    setStatus({
      text: 'Calling POST /api/v1/panorama/auto-order to sequence frames...',
      tone: 'neutral',
    });

    try {
      const thumbWidth = photos.length > 6 ? 384 : 480;
      const compactImages = await Promise.all(
        photos.map((p) => resizeDataUrl(p.dataUrl, thumbWidth, 0.72))
      );
      const res = await fetch('/api/v1/panorama/auto-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ images: compactImages }),
      });
      const data = await parseApiResponse<AutoOrderResponse>(res);

      const ordered: PhotoSlot[] = data.order.map((oneBasedIdx: number) => photos[oneBasedIdx - 1]);
      setPhotos(ordered);
      setOrderInfo(data);
      setStatus({
        text: `Frames ordered [${data.order.join(' → ')}] with ${data.confidence} confidence.`,
        tone: 'success',
      });
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 429 && err.retryAfterSeconds) {
        setAiCooldownSec(err.retryAfterSeconds);
      }
      setStatus({
        text: err instanceof Error ? err.message : 'AI frame ordering failed.',
        tone: 'error',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleAnalyze = async () => {
    if (!stitchResult) return;
    setBusyAction('analyze');
    setStatus({
      text: 'Calling POST /api/v1/panorama/analyze for scene and seam critique...',
      tone: 'neutral',
    });

    try {
      const compact = await resizeDataUrl(stitchResult.imageDataUrl, 1280, 0.84);
      const res = await fetch('/api/v1/panorama/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: compact }),
      });
      const data = await parseApiResponse<PanoramaAnalysisResponse>(res);
      setAnalysis(data);
      setStatus({
        text: 'Completed Gemini Vision scene and seam quality analysis.',
        tone: 'success',
      });
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 429 && err.retryAfterSeconds) {
        setAiCooldownSec(err.retryAfterSeconds);
      }
      setStatus({
        text: err instanceof Error ? err.message : 'Panorama analysis failed.',
        tone: 'error',
      });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      {/* Hero Header & Engine Mode */}
      <section className="flex flex-col gap-6 md:flex-row md:items-end md:justify-between pb-8 border-b border-zinc-800">
        <div className="max-w-2xl">
          <p className="text-xs font-medium text-amber-400 tracking-wide">
            N-Photo Stitcher · Server REST API
          </p>
          <h1
            className="mt-2 font-display text-3xl md:text-4xl font-semibold tracking-tight text-zinc-100"
            style={{ textWrap: 'balance' }}
          >
            Seamless panoramic stitching with an open Vision REST API
          </h1>
          <p className="mt-3 text-sm md:text-base text-zinc-400 leading-relaxed max-w-xl">
            Align any number of overlapping frames (2 or more) using Sobel edge correlation, overlap exposure matching, and cosine blending—run locally in your browser or through the Node.js REST endpoints.
          </p>
        </div>

        <div className="flex flex-col items-start md:items-end gap-2 shrink-0">
          <span className="text-xs text-zinc-400">Stitching Engine</span>
          <div className="inline-flex items-center rounded-lg border border-zinc-800 bg-zinc-900 p-1">
            <button
              type="button"
              onClick={() => setEngine('server')}
              className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors duration-150 cursor-pointer ${
                engine === 'server'
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Server REST API
            </button>
            <button
              type="button"
              onClick={() => setEngine('browser')}
              className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors duration-150 cursor-pointer ${
                engine === 'browser'
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Browser Canvas
            </button>
          </div>
        </div>
      </section>

      {/* Dropzone & Filmstrip Sequence */}
      <section className="py-8 border-b border-zinc-800">
        <div
          role="button"
          tabIndex={0}
          onClick={onOpenUploadPicker}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onOpenUploadPicker();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            void onAddFiles(e.dataTransfer.files);
          }}
          className={`flex flex-col items-center justify-center rounded-xl border border-dashed px-6 py-10 text-center transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
            dragActive
              ? 'border-amber-400 bg-amber-400/5'
              : 'border-zinc-700 bg-zinc-900/40 hover:border-zinc-500'
          }`}
        >
          <Upload className="h-6 w-6 text-zinc-300" aria-hidden="true" />
          <p className="mt-3 text-base font-medium text-zinc-100">
            Drop 2 or more overlapping photos here
          </p>
          <p className="mt-1 text-xs text-zinc-400">
            JPEG or PNG frames ordered left to right · Add any number of frames
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenUploadPicker();
              }}
              className="whitespace-nowrap rounded-lg bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-white transition-colors duration-150 cursor-pointer"
            >
              Choose Photos
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={(e) => {
                e.stopPropagation();
                void handleLoadSample();
              }}
              className="whitespace-nowrap rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-200 hover:border-zinc-500 hover:text-white transition-colors duration-150 disabled:opacity-40 cursor-pointer"
            >
              {busyAction === 'sample' ? 'Generating Sample...' : 'Load 4-Frame Sample'}
            </button>
          </div>
        </div>

        <div className="mt-8 flex flex-wrap items-center justify-between gap-4">
          <h2 className="font-display text-lg font-semibold text-zinc-100">
            Frame Sequence
          </h2>
          <div className="flex items-center gap-2 text-xs text-zinc-400 tabular-nums">
            <span>{photos.length} {photos.length === 1 ? 'frame' : 'frames'}</span>
            <span aria-hidden="true">·</span>
            <span>Left to Right</span>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
          {photos.map((item, idx) => (
            <div
              key={item.id}
              className="flex flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900/70"
            >
              <div className="relative aspect-[4/3] bg-zinc-950 flex items-center justify-center overflow-hidden">
                <img
                  src={item.url}
                  alt={`Panorama frame ${idx + 1}: ${item.name}`}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
                <span className="absolute top-2 left-2 rounded bg-zinc-950/85 px-2 py-0.5 font-mono text-[11px] font-medium text-zinc-200 tabular-nums border border-zinc-800">
                  #{idx + 1}
                </span>
              </div>

              <div className="flex items-center justify-between border-t border-zinc-800 px-2.5 py-2">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => movePhoto(idx, -1)}
                    disabled={idx === 0 || busyAction !== null}
                    title="Move left"
                    aria-label={`Move frame ${idx + 1} left`}
                    className="rounded p-1.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => movePhoto(idx, 1)}
                    disabled={idx === photos.length - 1 || busyAction !== null}
                    title="Move right"
                    aria-label={`Move frame ${idx + 1} right`}
                    className="rounded p-1.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
                <span className="truncate max-w-[90px] text-[11px] text-zinc-400 tabular-nums">
                  {item.width}×{item.height}
                </span>
                <button
                  type="button"
                  onClick={() => removePhoto(idx)}
                  disabled={busyAction !== null}
                  title="Remove frame"
                  aria-label={`Remove frame ${idx + 1}`}
                  className="rounded p-1.5 text-zinc-400 hover:bg-rose-950/60 hover:text-rose-300 disabled:opacity-30 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}

          <button
            type="button"
            onClick={onOpenUploadPicker}
            disabled={busyAction !== null}
            className="flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 bg-zinc-950 min-h-[150px] text-zinc-500 hover:border-zinc-600 hover:text-zinc-300 transition-colors duration-150 cursor-pointer disabled:opacity-40"
          >
            <Plus className="h-5 w-5" aria-hidden="true" />
            <span className="mt-2 text-xs font-medium tabular-nums">
              {photos.length === 0 ? 'Add Frame #1' : `Add Frame #${photos.length + 1}`}
            </span>
          </button>
        </div>

        {/* Action Toolbar */}
        <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void handleStitch()}
              disabled={photos.length < 2 || busyAction !== null}
              className="whitespace-nowrap rounded-lg bg-amber-400 px-5 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-amber-300 transition-colors duration-150 disabled:opacity-40 cursor-pointer"
            >
              {busyAction === 'stitch' ? 'Stitching Frames...' : 'Stitch Panorama'}
            </button>

            <button
              type="button"
              onClick={() => void handleAutoOrder()}
              disabled={photos.length < 2 || busyAction !== null || aiCooldownSec > 0}
              className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-sm font-medium text-zinc-100 hover:border-zinc-500 transition-colors duration-150 disabled:opacity-40 cursor-pointer tabular-nums"
            >
              <Sparkles className="h-4 w-4 text-amber-400" aria-hidden="true" />
              <span>
                {busyAction === 'order'
                  ? 'Ordering...'
                  : aiCooldownSec > 0
                    ? `Retry in ${aiCooldownSec}s`
                    : 'AI Auto-Order'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleReverse}
              disabled={photos.length < 2 || busyAction !== null}
              className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-950 px-4 py-2.5 text-sm font-medium text-zinc-300 hover:border-zinc-600 hover:text-white transition-colors duration-150 disabled:opacity-40 cursor-pointer"
            >
              <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
              <span>Reverse</span>
            </button>

            <button
              type="button"
              onClick={handleClear}
              disabled={photos.length === 0 || busyAction !== null}
              className="whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-950 px-4 py-2.5 text-sm font-medium text-zinc-400 hover:border-rose-900 hover:text-rose-300 transition-colors duration-150 disabled:opacity-40 cursor-pointer"
            >
              Clear
            </button>
          </div>

          <button
            type="button"
            onClick={onOpenApiWithPayload}
            className="whitespace-nowrap text-xs font-medium text-zinc-400 hover:text-amber-400 transition-colors duration-150 cursor-pointer"
          >
            Inspect REST API Payloads →
          </button>
        </div>

        {orderInfo && (
          <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-zinc-300 border-t border-zinc-900 pt-3">
            <span className="font-medium text-amber-400">AI Sequence Rationale:</span>
            <span>{orderInfo.rationale}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-zinc-400">[{orderInfo.order.join(', ')}]</span>
          </div>
        )}
      </section>

      {/* Status & Stitched Output */}
      <section className="pt-8">
        <div
          className={`flex items-center gap-2.5 text-sm ${
            status.tone === 'success'
              ? 'text-emerald-400'
              : status.tone === 'error'
                ? 'text-rose-400'
                : 'text-zinc-400'
          }`}
          role="status"
        >
          {status.tone === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          ) : status.tone === 'error' ? (
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span>{status.text}</span>
        </div>

        {stitchResult && (
          <div className="mt-6">
            <div className="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-zinc-800">
              <div>
                <h2 className="font-display text-lg font-semibold text-zinc-100">
                  Stitched Result
                </h2>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-400 tabular-nums">
                  <span>{stitchResult.width} × {stitchResult.height} px</span>
                  <span aria-hidden="true">·</span>
                  <span>{(stitchResult.matchScore * 100).toFixed(0)}% edge match</span>
                  <span aria-hidden="true">·</span>
                  <span>{stitchResult.processingMs} ms ({stitchResult.engine === 'server' ? 'Server API' : 'Browser'})</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void handleAnalyze()}
                  disabled={busyAction !== null || aiCooldownSec > 0}
                  className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-100 hover:border-zinc-500 transition-colors duration-150 disabled:opacity-40 cursor-pointer tabular-nums"
                >
                  <Sparkles className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                  <span>
                    {busyAction === 'analyze'
                      ? 'Analyzing...'
                      : aiCooldownSec > 0
                        ? `Retry in ${aiCooldownSec}s`
                        : 'AI Analyze Scene'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setLightboxOpen(true)}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-950 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:border-zinc-600 transition-colors duration-150 cursor-pointer"
                >
                  <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Inspect</span>
                </button>

                <a
                  href={stitchResult.imageDataUrl}
                  download={`panorama-${stitchResult.width}x${stitchResult.height}.jpg`}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-white transition-colors duration-150"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Download JPEG</span>
                </a>
              </div>
            </div>

            <div className="mt-4 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950">
              <img
                src={stitchResult.imageDataUrl}
                alt="Stitched panorama output"
                referrerPolicy="no-referrer"
                onClick={() => setLightboxOpen(true)}
                className="w-full max-h-[65vh] object-contain cursor-zoom-in block mx-auto"
              />
            </div>

            {stitchResult.offsets.length > 0 && (
              <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 border-t border-zinc-900 pt-4 text-xs">
                {stitchResult.offsets.map((off) => (
                  <div key={off.pairIndex} className="flex items-center justify-between text-zinc-400 tabular-nums">
                    <span>Seam #{off.pairIndex + 1}→#{off.pairIndex + 2}</span>
                    <span className="font-mono text-zinc-300">
                      dx {off.dx} · dy {off.dy} · {(off.score * 100).toFixed(0)}%
                    </span>
                  </div>
                ))}
              </div>
            )}

            {analysis && (
              <div className="mt-8 border-t border-zinc-800 pt-6">
                <div className="flex flex-wrap items-baseline justify-between gap-4">
                  <h3 className="font-display text-xl font-semibold text-zinc-100">
                    {analysis.title}
                  </h3>
                  <span className="font-mono text-xs text-zinc-500">
                    {analysis.model}
                  </span>
                </div>
                <p className="mt-2 text-sm text-zinc-300 leading-relaxed max-w-3xl">
                  {analysis.description}
                </p>
                <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-6 text-xs text-zinc-400">
                  <div>
                    <span className="block font-medium text-zinc-200 mb-1">Lighting &amp; Exposure</span>
                    <p className="leading-relaxed">{analysis.lightingNotes}</p>
                  </div>
                  <div>
                    <span className="block font-medium text-zinc-200 mb-1">Seam &amp; Stitch Quality</span>
                    <p className="leading-relaxed">{analysis.stitchQuality}</p>
                  </div>
                </div>
                {analysis.tags.length > 0 && (
                  <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                    {analysis.tags.map((tag, i) => (
                      <React.Fragment key={tag}>
                        {i > 0 && <span aria-hidden="true">·</span>}
                        <span>{tag}</span>
                      </React.Fragment>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Lightbox Modal */}
      {lightboxOpen && stitchResult && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-zinc-950/95 p-6"
          role="dialog"
          aria-modal="true"
          aria-label="Fullscreen panorama preview"
        >
          <div className="flex items-center justify-between pb-4 border-b border-zinc-800">
            <div className="text-xs text-zinc-300 tabular-nums">
              {stitchResult.width} × {stitchResult.height} px · {(stitchResult.matchScore * 100).toFixed(0)}% edge match
            </div>
            <button
              type="button"
              onClick={() => setLightboxOpen(false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:border-zinc-500 cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
              <span>Close (ESC)</span>
            </button>
          </div>
          <div className="flex-1 flex items-center justify-center overflow-auto py-6">
            <img
              src={stitchResult.imageDataUrl}
              alt="Fullscreen stitched panorama"
              referrerPolicy="no-referrer"
              className="max-h-full max-w-full object-contain"
            />
          </div>
        </div>
      )}
    </main>
  );
};
