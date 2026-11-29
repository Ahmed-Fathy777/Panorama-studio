import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';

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

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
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

export async function autoOrderFrames(images: unknown[]): Promise<AutoOrderResult> {
  if (!Array.isArray(images) || images.length < 2 || images.length > 5) {
    throw new ApiError(400, 'INVALID_FRAME_COUNT', 'Provide between 2 and 5 images.');
  }

  const parsedParts = images.map((img, i) => parseImageInput(img, `images[${i}]`));
  const ai = getGeminiClient();
  const model = 'gemini-4-hydrogen';

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
    {
      text: `You are an expert computational photographer. These ${parsedParts.length} overlapping photos belong to a single horizontal panorama. Determine their exact spatial order from LEFTMOST to RIGHTMOST based on shared architectural lines, horizon continuity, landmarks, and overlapping edges. Return a 1-based permutation array of indices [1..${parsedParts.length}].`,
    },
  ];

  parsedParts.forEach((part, idx) => {
    parts.push({ text: `Frame #${idx + 1}:` });
    parts.push({ inlineData: { mimeType: part.mimeType, data: part.data } });
  });

  const response = await withRetry(() =>
    ai.models.generateContent({
      model,
      contents: { parts },
      config: {
        responseMimeType: 'application/json',
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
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

  const rawText = (response.text ?? '').trim();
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
  const model = 'gemini-4-hydrogen';

  const response = await withRetry(() =>
    ai.models.generateContent({
      model,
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
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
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

  const rawText = (response.text ?? '').trim();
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
