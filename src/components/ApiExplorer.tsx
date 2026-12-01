import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, Play, RefreshCw } from 'lucide-react';
import type {
  ApiActivityItem,
  HealthResponse,
  PhotoSlot,
  StitchResult,
} from '../types/panorama';
import { generateSamplePanoramaFrames, resizeDataUrl } from '../utils/clientStitcher';
import { ApiClientError, parseApiResponse } from '../utils/apiClient';

type EndpointId = 'health' | 'openapi' | 'stitch' | 'auto-order' | 'analyze';

interface EndpointSpec {
  id: EndpointId;
  method: 'GET' | 'POST';
  path: string;
  title: string;
  summary: string;
  requestFields: Array<{ name: string; type: string; required: boolean; description: string }>;
  responseFields: Array<{ name: string; type: string; description: string }>;
}

const ENDPOINTS: EndpointSpec[] = [
  {
    id: 'stitch',
    method: 'POST',
    path: '/api/v1/panorama/stitch',
    title: 'Stitch Panorama',
    summary:
      'Aligns 2 or more (N) overlapping JPEG or PNG frames using Sobel edge ZNCC correlation, matches per-channel overlap exposure gain, blends seams with a cosine ramp, and auto-crops vertical edges.',
    requestFields: [
      {
        name: 'images',
        type: 'string[]',
        required: true,
        description: 'Array of 2 or more (N) base64 JPEG or PNG data URLs ordered left to right.',
      },
      {
        name: 'targetHeight',
        type: 'integer',
        required: false,
        description: 'Output working height in pixels (240 to 1400). Defaults to frame 1 height.',
      },
      {
        name: 'quality',
        type: 'integer',
        required: false,
        description: 'JPEG output quality (50 to 98). Defaults to 90.',
      },
    ],
    responseFields: [
      { name: 'width', type: 'number', description: 'Final stitched panorama width in pixels.' },
      { name: 'height', type: 'number', description: 'Final auto-cropped panorama height in pixels.' },
      { name: 'matchScore', type: 'number', description: 'Minimum edge correlation score across seams (0 to 1).' },
      { name: 'processingMs', type: 'number', description: 'Server stitching execution duration in milliseconds.' },
      { name: 'offsets', type: 'StitchOffset[]', description: 'Computed dx, dy, and score for each adjacent frame pair.' },
      { name: 'gains', type: 'ChannelGain[]', description: 'Cumulative R/G/B exposure multipliers applied per frame.' },
      { name: 'imageDataUrl', type: 'string', description: 'Base64 JPEG data URL (or raw image/jpeg if ?format=image).' },
    ],
  },
  {
    id: 'auto-order',
    method: 'POST',
    path: '/api/v1/panorama/auto-order',
    title: 'AI Auto-Order Frames',
    summary:
      'Uses Gemini Vision (gemini-4-hydrogen) to inspect 2 or more (N) overlapping frames and return their spatial left-to-right 1-based permutation.',
    requestFields: [
      {
        name: 'images',
        type: 'string[]',
        required: true,
        description: 'Array of 2 or more (N) base64 image data URLs (JPEG, PNG, or WebP).',
      },
    ],
    responseFields: [
      { name: 'order', type: 'number[]', description: '1-based permutation array ordered from leftmost to rightmost.' },
      { name: 'confidence', type: 'string', description: 'Spatial match confidence: high, medium, or low.' },
      { name: 'rationale', type: 'string', description: 'Concise visual landmark explanation.' },
      { name: 'model', type: 'string', description: 'Gemini model identifier used on the server.' },
    ],
  },
  {
    id: 'analyze',
    method: 'POST',
    path: '/api/v1/panorama/analyze',
    title: 'AI Analyze Panorama',
    summary:
      'Evaluates a stitched panorama with Gemini Vision (gemini-4-hydrogen) to produce an editorial title, scenic summary, lighting assessment, and seam quality critique.',
    requestFields: [
      {
        name: 'image',
        type: 'string',
        required: true,
        description: 'Base64 data URL of the stitched panorama (JPEG, PNG, or WebP).',
      },
    ],
    responseFields: [
      { name: 'title', type: 'string', description: 'Short editorial title for the panorama.' },
      { name: 'description', type: 'string', description: 'Two-sentence scenic description.' },
      { name: 'lightingNotes', type: 'string', description: 'Tone, dynamic range, and exposure balance notes.' },
      { name: 'stitchQuality', type: 'string', description: 'Seam alignment and blending evaluation.' },
      { name: 'tags', type: 'string[]', description: 'Three to five descriptive scene keywords.' },
    ],
  },
  {
    id: 'health',
    method: 'GET',
    path: '/api/health',
    title: 'Health & Capabilities',
    summary:
      'Returns live service status, frame limits, Gemini API configuration state, and available route paths.',
    requestFields: [],
    responseFields: [
      { name: 'status', type: 'string', description: 'Service availability state ("ok").' },
      { name: 'service', type: 'string', description: 'Service identifier.' },
      { name: 'geminiConfigured', type: 'boolean', description: 'Indicates whether server GEMINI_API_KEY is active.' },
      { name: 'limits', type: 'object', description: 'Frame count, payload size, and resolution limits.' },
    ],
  },
  {
    id: 'openapi',
    method: 'GET',
    path: '/api/v1/openapi.json',
    title: 'OpenAPI 3.0 Specification',
    summary: 'Returns the machine-readable OpenAPI 3.0.3 JSON document for all Panorama Studio endpoints.',
    requestFields: [],
    responseFields: [
      { name: 'openapi', type: 'string', description: 'OpenAPI specification version (3.0.3).' },
      { name: 'paths', type: 'object', description: 'Endpoint schemas and parameter definitions.' },
    ],
  },
];

interface ApiExplorerProps {
  photos: PhotoSlot[];
  setPhotos: React.Dispatch<React.SetStateAction<PhotoSlot[]>>;
  stitchResult: StitchResult | null;
}

export const ApiExplorer: React.FC<ApiExplorerProps> = ({
  photos,
  setPhotos,
  stitchResult,
}) => {
  const [selectedId, setSelectedId] = useState<EndpointId>('stitch');
  const [snippetLang, setSnippetLang] = useState<'curl' | 'fetch'>('curl');
  const [copied, setCopied] = useState(false);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [activity, setActivity] = useState<ApiActivityItem[]>([]);
  const [running, setRunning] = useState(false);
  const [liveResult, setLiveResult] = useState<{
    status: number;
    durationMs: number;
    bodyText: string;
    previewImage?: string;
  } | null>(null);

  const selected = useMemo(
    () => ENDPOINTS.find((ep) => ep.id === selectedId) ?? ENDPOINTS[0],
    [selectedId]
  );

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';

  const refreshMetadata = useCallback(async () => {
    try {
      const [hRes, aRes] = await Promise.all([fetch('/api/health'), fetch('/api/v1/activity')]);
      if (hRes.ok) {
        setHealth(await hRes.json());
      }
      if (aRes.ok) {
        const aData = await aRes.json();
        setActivity(Array.isArray(aData.requests) ? aData.requests : []);
      }
    } catch {
      // Ignore transient refresh failure
    }
  }, []);

  useEffect(() => {
    void refreshMetadata();
  }, [refreshMetadata]);

  const codeSnippet = useMemo(() => {
    const url = `${origin}${selected.path}`;
    if (selected.method === 'GET') {
      if (snippetLang === 'curl') {
        return `curl -s "${url}"`;
      }
      return `const res = await fetch("${url}");\nconst data = await res.json();\nconsole.log(data);`;
    }

    const bodyExample =
      selected.id === 'stitch'
        ? { images: ['data:image/jpeg;base64,...', 'data:image/jpeg;base64,...'], quality: 90 }
        : selected.id === 'auto-order'
          ? { images: ['data:image/jpeg;base64,...', 'data:image/jpeg;base64,...'] }
          : { image: 'data:image/jpeg;base64,...' };

    if (snippetLang === 'curl') {
      return `curl -X POST "${url}" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(bodyExample)}'`;
    }
    return `const res = await fetch("${url}", {\n  method: "POST",\n  headers: { "Content-Type": "application/json" },\n  body: JSON.stringify(${JSON.stringify(bodyExample, null, 2)}),\n});\nconst data = await res.json();\nconsole.log(data);`;
  }, [origin, selected, snippetLang]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(codeSnippet);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard blocked
    }
  };

  const handleRunLive = async () => {
    setRunning(true);
    setLiveResult(null);
    const started = performance.now();

    try {
      let res: Response;
      if (selected.method === 'GET') {
        res = await fetch(selected.path);
      } else {
        let activePhotos = photos;
        if (activePhotos.length < 2 && (selected.id === 'stitch' || selected.id === 'auto-order')) {
          activePhotos = await generateSamplePanoramaFrames();
          setPhotos(activePhotos);
        }

        let payload: Record<string, unknown>;
        if (selected.id === 'stitch') {
          const compact = await Promise.all(
            activePhotos.map((p) => resizeDataUrl(p.dataUrl, 720, 0.85))
          );
          payload = { images: compact, quality: 90 };
        } else if (selected.id === 'auto-order') {
          const compact = await Promise.all(
            activePhotos.map((p) => resizeDataUrl(p.dataUrl, 640, 0.78))
          );
          payload = { images: compact };
        } else {
          let targetImage = stitchResult?.imageDataUrl;
          if (!targetImage) {
            if (activePhotos.length < 2) {
              activePhotos = await generateSamplePanoramaFrames();
              setPhotos(activePhotos);
            }
            targetImage = activePhotos[0].dataUrl;
          }
          const compact = await resizeDataUrl(targetImage, 1280, 0.82);
          payload = { image: compact };
        }

        res = await fetch(selected.path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }

      const durationMs = Math.round(performance.now() - started);
      let raw: Record<string, unknown>;
      let status = res.status;

      try {
        raw = await parseApiResponse<Record<string, unknown>>(res);
      } catch (parseErr) {
        status = parseErr instanceof ApiClientError ? parseErr.status : res.status;
        raw = {
          error: {
            message: parseErr instanceof Error ? parseErr.message : 'Invalid response from server.',
          },
        };
      }

      let previewImage: string | undefined;
      const displayObj = { ...raw };
      if (typeof displayObj.imageDataUrl === 'string') {
        previewImage = displayObj.imageDataUrl;
        displayObj.imageDataUrl = `${displayObj.imageDataUrl.slice(0, 56)}... (${displayObj.imageDataUrl.length} chars)`;
      }

      setLiveResult({
        status,
        durationMs,
        bodyText: JSON.stringify(displayObj, null, 2),
        previewImage,
      });
      void refreshMetadata();
    } catch (err) {
      setLiveResult({
        status: 0,
        durationMs: Math.round(performance.now() - started),
        bodyText: JSON.stringify(
          { error: { message: err instanceof Error ? err.message : 'Network error' } },
          null,
          2
        ),
      });
    } finally {
      setRunning(false);
    }
  };

  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      {/* API Overview Header */}
      <section className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between pb-8 border-b border-zinc-800">
        <div>
          <p className="text-xs font-medium text-amber-400 tracking-wide">
            REST API Reference &amp; Live Console
          </p>
          <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-zinc-100">
            Panorama Studio API
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-zinc-400 tabular-nums">
            <span>Status: {health?.status === 'ok' ? 'Operational' : 'Connecting'}</span>
            <span aria-hidden="true">·</span>
            <span>
              Frames: {health?.limits.minFrames ?? 2}–{health?.limits.maxFrames ?? 'N (Unlimited)'}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Vision AI: {health?.geminiConfigured ? `${health.visionModel} ready` : 'Server key required'}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void refreshMetadata()}
          className="inline-flex items-center gap-2 self-start md:self-auto whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:border-zinc-600 cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Refresh Status</span>
        </button>
      </section>

      {/* Endpoint Explorer Split */}
      <section id="endpoint-catalog" className="py-8 grid grid-cols-1 lg:grid-cols-12 gap-8 border-b border-zinc-800">
        {/* Left Endpoint List */}
        <aside className="lg:col-span-4">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 mb-3">
            Endpoints
          </h2>
          <div className="flex flex-col divide-y divide-zinc-800/80 border-y border-zinc-800">
            {ENDPOINTS.map((ep) => {
              const active = ep.id === selectedId;
              return (
                <button
                  key={ep.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(ep.id);
                    setLiveResult(null);
                  }}
                  className={`flex flex-col items-start gap-1 py-3.5 px-3 text-left transition-colors duration-150 cursor-pointer ${
                    active ? 'bg-zinc-900 text-zinc-100' : 'text-zinc-400 hover:bg-zinc-900/40 hover:text-zinc-200'
                  }`}
                >
                  <div className="flex items-center gap-2.5 w-full">
                    <span
                      className={`font-mono text-[11px] font-semibold tabular-nums ${
                        ep.method === 'POST' ? 'text-amber-400' : 'text-emerald-400'
                      }`}
                    >
                      {ep.method}
                    </span>
                    <span className="font-mono text-xs truncate">{ep.path}</span>
                  </div>
                  <span className="text-xs text-zinc-400">{ep.title}</span>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Right Selected Endpoint Detail & Runner */}
        <div className="lg:col-span-8 flex flex-col gap-6">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-zinc-800">
            <div>
              <div className="flex items-center gap-2.5 font-mono text-sm">
                <span className={selected.method === 'POST' ? 'text-amber-400 font-semibold' : 'text-emerald-400 font-semibold'}>
                  {selected.method}
                </span>
                <span className="text-zinc-100">{selected.path}</span>
              </div>
              <p className="mt-2 text-sm text-zinc-400 leading-relaxed">
                {selected.summary}
              </p>
            </div>

            <button
              type="button"
              disabled={running}
              onClick={() => void handleRunLive()}
              className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300 transition-colors duration-150 disabled:opacity-40 cursor-pointer shrink-0"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{running ? 'Running...' : 'Send Test Request'}</span>
            </button>
          </div>

          {selected.method === 'POST' && (
            <p className="text-xs text-zinc-500">
              {photos.length >= 2
                ? `Using your ${photos.length} loaded frames for live test execution.`
                : 'No frames loaded yet — clicking Send Test Request will generate a 4-frame sample automatically.'}
            </p>
          )}

          {/* Code Example */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <div className="inline-flex items-center rounded-md border border-zinc-800 bg-zinc-900 p-0.5">
                <button
                  type="button"
                  onClick={() => setSnippetLang('curl')}
                  className={`rounded px-2.5 py-1 text-xs font-medium cursor-pointer ${
                    snippetLang === 'curl' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  cURL
                </button>
                <button
                  type="button"
                  onClick={() => setSnippetLang('fetch')}
                  className={`rounded px-2.5 py-1 text-xs font-medium cursor-pointer ${
                    snippetLang === 'fetch' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  TypeScript fetch
                </button>
              </div>

              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-100 cursor-pointer"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>

            <pre className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-4 font-mono text-xs text-zinc-200 leading-relaxed">
              <code>{codeSnippet}</code>
            </pre>
          </div>

          {/* Live Response Output */}
          {liveResult && (
            <div>
              <div className="flex items-center justify-between mb-2 text-xs tabular-nums">
                <span className="font-medium text-zinc-200">Live Response</span>
                <div className="flex items-center gap-2">
                  <span
                    className={`font-mono font-semibold ${
                      liveResult.status >= 200 && liveResult.status < 300
                        ? 'text-emerald-400'
                        : 'text-rose-400'
                    }`}
                  >
                    HTTP {liveResult.status || 'ERR'}
                  </span>
                  <span aria-hidden="true" className="text-zinc-600">·</span>
                  <span className="font-mono text-zinc-400">{liveResult.durationMs} ms</span>
                </div>
              </div>

              {liveResult.previewImage && (
                <div className="mb-3 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950 p-2">
                  <img
                    src={liveResult.previewImage}
                    alt="API stitched output preview"
                    referrerPolicy="no-referrer"
                    className="max-h-48 w-full object-contain"
                  />
                </div>
              )}

              <pre className="max-h-80 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-4 font-mono text-xs text-zinc-300 leading-relaxed">
                <code>{liveResult.bodyText}</code>
              </pre>
            </div>
          )}

          {/* Request & Response Schemas */}
          {selected.requestFields.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 mb-2">
                Request Body Parameters
              </h3>
              <div className="overflow-x-auto border-y border-zinc-800">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-zinc-800 text-zinc-500">
                      <th className="py-2.5 pr-4 font-medium">Field</th>
                      <th className="py-2.5 pr-4 font-medium">Type</th>
                      <th className="py-2.5 pr-4 font-medium">Required</th>
                      <th className="py-2.5 font-medium">Description</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900 text-zinc-300">
                    {selected.requestFields.map((f) => (
                      <tr key={f.name}>
                        <td className="py-2.5 pr-4 font-mono text-zinc-100">{f.name}</td>
                        <td className="py-2.5 pr-4 font-mono text-zinc-400">{f.type}</td>
                        <td className="py-2.5 pr-4">{f.required ? 'Yes' : 'Optional'}</td>
                        <td className="py-2.5 text-zinc-400">{f.description}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 mb-2">
              Response Fields
            </h3>
            <div className="overflow-x-auto border-y border-zinc-800">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-800 text-zinc-500">
                    <th className="py-2.5 pr-4 font-medium">Field</th>
                    <th className="py-2.5 pr-4 font-medium">Type</th>
                    <th className="py-2.5 font-medium">Description</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900 text-zinc-300">
                  {selected.responseFields.map((f) => (
                    <tr key={f.name}>
                      <td className="py-2.5 pr-4 font-mono text-zinc-100">{f.name}</td>
                      <td className="py-2.5 pr-4 font-mono text-zinc-400">{f.type}</td>
                      <td className="py-2.5 text-zinc-400">{f.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      {/* Session API Activity Log */}
      <section className="pt-8">
        <h2 className="font-display text-lg font-semibold text-zinc-100">
          Recent API Requests
        </h2>
        <p className="mt-1 text-xs text-zinc-500">
          Live server calls executed during this session.
        </p>

        {activity.length === 0 ? (
          <div className="mt-4 border-y border-zinc-800 py-6 text-xs text-zinc-500">
            No API requests recorded yet. Click Send Test Request above to invoke an endpoint.
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto border-y border-zinc-800">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="border-b border-zinc-800 text-zinc-500">
                  <th className="py-2.5 pr-4 font-medium">Method</th>
                  <th className="py-2.5 pr-4 font-medium">Endpoint</th>
                  <th className="py-2.5 pr-4 font-medium">Status</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Duration</th>
                  <th className="py-2.5 pl-4 font-medium">Summary</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-900">
                {activity.map((item) => (
                  <tr key={item.id} className="text-zinc-300">
                    <td className="py-2.5 pr-4 font-mono text-amber-400">{item.method}</td>
                    <td className="py-2.5 pr-4 font-mono text-zinc-200">{item.path}</td>
                    <td
                      className={`py-2.5 pr-4 font-mono ${
                        item.status >= 200 && item.status < 300 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {item.status}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-right text-zinc-400">
                      {item.durationMs} ms
                    </td>
                    <td className="py-2.5 pl-4 text-zinc-400">{item.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
};
