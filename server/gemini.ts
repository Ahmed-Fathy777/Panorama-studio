import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import { findOptimalFrameOrder } from './stitcher.ts';

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB per encoded image

export interface ParsedImagePart {
  mimeType: string;
  data: string;
}

export interface AutoOrderResult {
  order: number[];
  confidence: 'high' | 'medium' | 'low';
  rationale: string;
  model: string;
}

export interface PanoramaAnalysisResult {
  title: string;
  description: string;
  lightingNotes: string;
  stitchQuality: string;
  tags: string[];
  model: string;
}

export class ApiError extends Error {
  status: number;
  code: string;
  retryAfterSeconds?: number;

  constructor(status: number, code: string, message: string, retryAfterSeconds?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new ApiError(
      503,
      'GEMINI_API_KEY_MISSING',
      'GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function parseImageInput(input: unknown, indexLabel = 'image'): ParsedImagePart {
  if (typeof input !== 'string' || !input.trim()) {
    throw new ApiError(400, 'INVALID_IMAGE', `${indexLabel} must be a non-empty base64 data URL.`);
  }

  const trimmed = input.trim();
  const match = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(trimmed);
  if (!match) {
    throw new ApiError(
      400,
      'INVALID_IMAGE_FORMAT',
      `${indexLabel} must be a valid base64 data URL (data:image/jpeg;base64,... or image/png, image/webp).`
    );
  }

  const mimeType = match[1].toLowerCase();
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new ApiError(
      400,
      'UNSUPPORTED_MIME_TYPE',
      `${indexLabel} has unsupported MIME type "${mimeType}". Allowed: image/jpeg, image/png, image/webp.`
    );
  }

  const cleanBase64 = match[2].replace(/\s+/g, '');
  const estimatedBytes = Math.floor((cleanBase64.length * 3) / 4);
  if (estimatedBytes > MAX_IMAGE_BYTES) {
    throw new ApiError(
      413,
      'IMAGE_TOO_LARGE',
      `${indexLabel} exceeds the 15 MB per-image limit.`
    );
  }

  return { mimeType, data: cleanBase64 };
}

function extractRetrySeconds(rawMessage: string, details?: Array<{ retryDelay?: string }>): number | undefined {
  if (Array.isArray(details)) {
    for (const d of details) {
      if (typeof d?.retryDelay === 'string') {
        const parsed = parseFloat(d.retryDelay);
        if (Number.isFinite(parsed) && parsed > 0) return Math.ceil(parsed);
      }
    }
  }
  const match = /retry in ([\d.]+)s/i.exec(rawMessage);
  if (match) {
    const parsed = parseFloat(match[1]);
    if (Number.isFinite(parsed) && parsed > 0) return Math.ceil(parsed);
  }
  return undefined;
}

function parseUpstreamGeminiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;

  const rawMsg = err instanceof Error ? err.message : String(err);
  const errObj = err as { status?: number; code?: number; message?: string };

  let parsedCode: number | undefined = typeof errObj?.status === 'number' ? errObj.status : undefined;
  let parsedStatusText = '';
  let parsedMessage = rawMsg;
  let details: Array<{ retryDelay?: string }> | undefined;

  const jsonStart = rawMsg.indexOf('{');
  if (jsonStart >= 0) {
    try {
      const json = JSON.parse(rawMsg.slice(jsonStart));
      const inner = json?.error ?? json;
      if (typeof inner?.code === 'number') parsedCode = inner.code;
      if (typeof inner?.status === 'string') parsedStatusText = inner.status;
      if (typeof inner?.message === 'string') parsedMessage = inner.message;
      if (Array.isArray(inner?.details)) details = inner.details;
    } catch {
      // Fallback to raw message inspection
    }
  }

  const isRateLimit =
    parsedCode === 429 ||
    parsedStatusText === 'RESOURCE_EXHAUSTED' ||
    rawMsg.includes('RESOURCE_EXHAUSTED') ||
    rawMsg.includes('"code":429');

  if (isRateLimit) {
    const retrySec = extractRetrySeconds(parsedMessage, details) ?? 20;
    return new ApiError(
      429,
      'RATE_LIMIT_EXCEEDED',
      `Free Tier rate limit reached. Please retry in ${retrySec}s, or select a billing-enabled API key in Settings > Secrets for higher quota.`,
      retrySec
    );
  }

  const isAuthError =
    parsedCode === 403 ||
    parsedStatusText === 'PERMISSION_DENIED' ||
    parsedStatusText === 'API_KEY_INVALID' ||
    rawMsg.includes('API_KEY_INVALID') ||
    rawMsg.includes('PERMISSION_DENIED');

  if (isAuthError) {
    return new ApiError(
      403,
      'GEMINI_AUTH_ERROR',
      'Gemini API key was rejected or lacks permission. Please verify GEMINI_API_KEY in Settings > Secrets.'
    );
  }

  if (parsedCode === 404 || parsedStatusText === 'NOT_FOUND') {
    return new ApiError(502, 'MODEL_NOT_FOUND', 'Requested Gemini Vision model is unavailable.');
  }

  return new ApiError(
    parsedCode && parsedCode >= 400 && parsedCode < 600 ? parsedCode : 502,
    'GEMINI_UPSTREAM_ERROR',
    parsedMessage.split('\n')[0] || 'Gemini Vision request failed.'
  );
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient =
        msg.includes('503') ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('DEADLINE_EXCEEDED') ||
        msg.includes('ECONNRESET');
      if (!isTransient || attempt === maxRetries) {
        break;
      }
      await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
    }
  }
  throw lastErr;
}

const ORDER_MODELS = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'] as const;
const ANALYZE_MODELS = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;
const MODEL_CALL_TIMEOUT_MS = 18_000;

function withTimeout<T>(promise: Promise<T>, ms: number, model: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new ApiError(504, 'MODEL_TIMEOUT', `Model ${model} exceeded ${ms / 1000}s latency budget.`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function generateWithFallback(
  models: readonly string[],
  runForModel: (model: string) => Promise<{ text?: string }>
): Promise<{ text: string; model: string }> {
  let lastApiErr: ApiError | null = null;

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    try {
      const response = await withRetry(() =>
        withTimeout(runForModel(model), MODEL_CALL_TIMEOUT_MS, model)
      );
      return { text: (response.text ?? '').trim(), model };
    } catch (err) {
      const apiErr = parseUpstreamGeminiError(err);
      lastApiErr = apiErr;
      // Fall back to secondary free-tier model on 429 rate limits or timeouts
      if ((apiErr.status === 429 || apiErr.status === 504) && i < models.length - 1) {
        continue;
      }
      throw apiErr;
    }
  }

  throw lastApiErr ?? new ApiError(502, 'GEMINI_UPSTREAM_ERROR', 'Gemini Vision request failed.');
}

export async function autoOrderFrames(images: unknown[]): Promise<AutoOrderResult> {
  if (!Array.isArray(images) || images.length < 2) {
    throw new ApiError(400, 'INVALID_FRAME_COUNT', 'Provide at least 2 images.');
  }

  // First run deterministic pixel-level Sobel Edge + Luminance ZNCC path solver
  const pixelOrder = findOptimalFrameOrder(images);
  if (pixelOrder && (pixelOrder.confidence === 'high' || pixelOrder.confidence === 'medium')) {
    return {
      order: pixelOrder.order,
      confidence: pixelOrder.confidence,
      rationale: `Matched all ${images.length - 1} overlapping seams via edge and luminance correlation (avg ${(pixelOrder.avgSeamScore * 100).toFixed(0)}%, min ${(pixelOrder.minSeamScore * 100).toFixed(0)}% match).`,
      model: 'sobel-zncc-stitcher',
    };
  }

  const parsedParts = images.map((img, i) => parseImageInput(img, `images[${i}]`));
  const ai = getGeminiClient();

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
    {
      text: `You are an expert computational photographer. These ${parsedParts.length} overlapping photos belong to a single horizontal panorama. Carefully compare the RIGHT edge of each photo against the LEFT edge of the next photo (buildings, trees, clouds, shadows, and horizon) to determine their exact spatial order from LEFTMOST to RIGHTMOST. Return a 1-based permutation array of indices [1..${parsedParts.length}].`,
    },
  ];

  parsedParts.forEach((part, idx) => {
    parts.push({ text: `Frame #${idx + 1}:` });
    parts.push({ inlineData: { mimeType: part.mimeType, data: part.data } });
  });

  const { text: rawText, model } = await generateWithFallback(ORDER_MODELS, (candidateModel) =>
    ai.models.generateContent({
      model: candidateModel,
      contents: { parts },
      config: {
        responseMimeType: 'application/json',
        thinkingConfig: {
          thinkingLevel:
            candidateModel === 'gemini-3.1-flash-lite'
              ? ThinkingLevel.LOW
              : ThinkingLevel.MEDIUM,
        },
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            order: {
              type: Type.ARRAY,
              items: { type: Type.INTEGER },
              description: `Permutation of 1..${parsedParts.length} ordered from leftmost to rightmost.`,
            },
            confidence: {
              type: Type.STRING,
              description: 'One of: high, medium, low.',
            },
            rationale: {
              type: Type.STRING,
              description: 'Concise 1-sentence explanation of the visual landmarks linking the sequence.',
            },
          },
          required: ['order', 'confidence', 'rationale'],
        },
      },
    })
  );

  let parsed: { order?: unknown; confidence?: string; rationale?: string };
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new ApiError(502, 'AI_PARSE_ERROR', 'Vision model returned invalid JSON output.');
  }

  const order = parsed.order;
  const isValidOrder =
    Array.isArray(order) &&
    order.length === parsedParts.length &&
    order.every((n) => Number.isInteger(n) && n >= 1 && n <= parsedParts.length) &&
    new Set(order).size === parsedParts.length;

  if (!isValidOrder) {
    throw new ApiError(
      422,
      'INVALID_AI_ORDER',
      `Vision model could not determine a complete unique ordering for all ${parsedParts.length} frames.`
    );
  }

  const conf =
    parsed.confidence === 'high' || parsed.confidence === 'medium' || parsed.confidence === 'low'
      ? parsed.confidence
      : 'medium';

  return {
    order: order as number[],
    confidence: conf,
    rationale: typeof parsed.rationale === 'string' && parsed.rationale.trim()
      ? parsed.rationale.trim()
      : 'Ordered by overlapping horizontal visual landmarks.',
    model,
  };
}

export async function analyzePanorama(image: unknown): Promise<PanoramaAnalysisResult> {
  const parsedImage = parseImageInput(image, 'image');
  const ai = getGeminiClient();

  const { text: rawText, model } = await generateWithFallback(ANALYZE_MODELS, (candidateModel) =>
    ai.models.generateContent({
      model: candidateModel,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: parsedImage.mimeType,
              data: parsedImage.data,
            },
          },
          {
            text: 'Analyze this stitched panoramic photograph. Provide a concise editorial title, a 2-sentence scenic description, a brief lighting & exposure note, an objective stitch seam quality assessment, and 3 to 5 descriptive scene tags.',
          },
        ],
      },
      config: {
        responseMimeType: 'application/json',
        thinkingConfig: {
          thinkingLevel:
            candidateModel === 'gemini-3.1-flash-lite'
              ? ThinkingLevel.MINIMAL
              : ThinkingLevel.LOW,
        },
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING, description: 'Short editorial title (3 to 7 words).' },
            description: { type: Type.STRING, description: 'Two-sentence scenic description.' },
            lightingNotes: { type: Type.STRING, description: 'Brief assessment of light, tone, and exposure balance.' },
            stitchQuality: { type: Type.STRING, description: 'Assessment of seam alignment, blending, and horizon continuity.' },
            tags: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: '3 to 5 concise scene keywords.',
            },
          },
          required: ['title', 'description', 'lightingNotes', 'stitchQuality', 'tags'],
        },
      },
    })
  );

  let parsed: Partial<PanoramaAnalysisResult>;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new ApiError(502, 'AI_PARSE_ERROR', 'Vision model returned invalid JSON output.');
  }

  return {
    title: typeof parsed.title === 'string' ? parsed.title.trim() : 'Untitled Panorama',
    description: typeof parsed.description === 'string' ? parsed.description.trim() : '',
    lightingNotes: typeof parsed.lightingNotes === 'string' ? parsed.lightingNotes.trim() : '',
    stitchQuality: typeof parsed.stitchQuality === 'string' ? parsed.stitchQuality.trim() : '',
    tags: Array.isArray(parsed.tags)
      ? parsed.tags.filter((t): t is string => typeof t === 'string').slice(0, 5)
      : [],
    model,
  };
}
