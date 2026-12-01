import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { analyzePanorama, ApiError, autoOrderFrames } from './server/gemini.ts';
import { stitchPanoramaServer } from './server/stitcher.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const portArgIdx = process.argv.indexOf('--port');
const cliPort = portArgIdx >= 0 ? Number(process.argv[portArgIdx + 1]) : NaN;
const PORT = Number.isFinite(cliPort) ? cliPort : Number(process.env.PORT) || 3000;

interface ApiLogEntry {
  id: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  timestamp: string;
  summary: string;
}

const recentActivity: ApiLogEntry[] = [];

function recordActivity(entry: Omit<ApiLogEntry, 'id' | 'timestamp'>) {
  recentActivity.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    ...entry,
  });
  if (recentActivity.length > 20) {
    recentActivity.length = 20;
  }
}

async function createServer() {
  const app = express();
  app.set('trust proxy', true);

  app.use(express.json({ limit: '150mb' }));

  // Malformed JSON or payload-too-large handler
  app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, next: NextFunction) => {
    if (err?.type === 'entity.too.large') {
      res.status(413).json({
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds the 150 MB limit.' },
      });
      return;
    }
    if (err instanceof SyntaxError && err.status === 400) {
      res.status(400).json({
        error: { code: 'INVALID_JSON', message: 'Malformed JSON request body.' },
      });
      return;
    }
    next(err);
  });

  // Health & capability endpoint
  app.get('/api/health', (_req: Request, res: Response) => {
    const started = Date.now();
    const geminiConfigured = Boolean(
      process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
    );
    const payload = {
      status: 'ok',
      service: 'panorama-studio-api',
      geminiConfigured,
      visionModel: 'gemini-4-hydrogen',
      limits: {
        minFrames: 2,
        maxFrames: null,
        maxPayloadMb: 150,
        maxStitchHeightPx: 1400,
      },
      endpoints: [
        'GET /api/health',
        'GET /api/v1/openapi.json',
        'GET /api/v1/activity',
        'POST /api/v1/panorama/stitch',
        'POST /api/v1/panorama/auto-order',
        'POST /api/v1/panorama/analyze',
      ],
    };
    recordActivity({
      method: 'GET',
      path: '/api/health',
      status: 200,
      durationMs: Date.now() - started,
      summary: `Health check (${geminiConfigured ? 'Gemini active' : 'Stitching ready'})`,
    });
    res.json(payload);
  });

  // Recent API activity log (session-scoped)
  app.get('/api/v1/activity', (_req: Request, res: Response) => {
    res.json({ requests: recentActivity });
  });

  // OpenAPI 3.0 Schema
  app.get('/api/v1/openapi.json', (req: Request, res: Response) => {
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    res.json({
      openapi: '3.0.3',
      info: {
        title: 'Panorama Studio REST API',
        version: '1.0.0',
        description:
          'REST API for multi-frame horizontal panorama stitching (Sobel ZNCC edge correlation, exposure gain matching, cosine blending) and Gemini Vision spatial frame ordering & scene analysis.',
      },
      servers: [{ url: baseUrl }],
      paths: {
        '/api/health': {
          get: {
            summary: 'Service health & active capabilities',
            responses: { '200': { description: 'Service status JSON' } },
          },
        },
        '/api/v1/panorama/stitch': {
          post: {
            summary: 'Stitch 2 or more (N) overlapping JPEG/PNG frames into a seamless panorama',
            parameters: [
              {
                name: 'format',
                in: 'query',
                required: false,
                schema: { type: 'string', enum: ['json', 'image'], default: 'json' },
                description: 'Use "image" to receive raw image/jpeg binary instead of JSON.',
              },
            ],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['images'],
                    properties: {
                      images: {
                        type: 'array',
                        minItems: 2,
                        items: { type: 'string', description: 'Base64 JPEG or PNG data URL' },
                      },
                      targetHeight: { type: 'integer', minimum: 240, maximum: 1400 },
                      quality: { type: 'integer', minimum: 50, maximum: 98, default: 90 },
                    },
                  },
                },
              },
            },
            responses: {
              '200': { description: 'Stitched panorama image and alignment metadata' },
              '400': { description: 'Validation error' },
            },
          },
        },
        '/api/v1/panorama/auto-order': {
          post: {
            summary: 'Determine Left-to-Right order for 2 or more (N) frames using Gemini Vision',
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['images'],
                    properties: {
                      images: {
                        type: 'array',
                        minItems: 2,
                        items: { type: 'string', description: 'Base64 image data URL' },
                      },
                    },
                  },
                },
              },
            },
            responses: {
              '200': { description: '1-based permutation array, confidence, and rationale' },
            },
          },
        },
        '/api/v1/panorama/analyze': {
          post: {
            summary: 'Analyze a stitched panorama with Gemini Vision',
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['image'],
                    properties: {
                      image: { type: 'string', description: 'Base64 image data URL' },
                    },
                  },
                },
              },
            },
            responses: {
              '200': { description: 'Editorial title, scenic description, lighting notes, and stitch quality' },
            },
          },
        },
      },
    });
  });

  // Server-side panorama stitching API
  app.post('/api/v1/panorama/stitch', (req: Request, res: Response) => {
    const started = Date.now();
    try {
      const { images, targetHeight, quality } = req.body ?? {};
      const result = stitchPanoramaServer(images, { targetHeight, quality });
      const durationMs = Date.now() - started;

      recordActivity({
        method: 'POST',
        path: '/api/v1/panorama/stitch',
        status: 200,
        durationMs,
        summary: `Stitched ${Array.isArray(images) ? images.length : 0} frames (${result.width}x${result.height}, ${(result.matchScore * 100).toFixed(0)}% match)`,
      });

      if (req.query.format === 'image') {
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('X-Panorama-Width', String(result.width));
        res.setHeader('X-Panorama-Height', String(result.height));
        res.setHeader('X-Match-Score', String(result.matchScore));
        res.send(result.jpegBuffer);
        return;
      }

      res.json({
        width: result.width,
        height: result.height,
        matchScore: result.matchScore,
        processingMs: result.processingMs,
        offsets: result.offsets,
        gains: result.gains,
        imageDataUrl: result.imageDataUrl,
      });
    } catch (err) {
      const durationMs = Date.now() - started;
      const status = err instanceof ApiError ? err.status : 500;
      const code = err instanceof ApiError ? err.code : 'STITCH_FAILED';
      const message = err instanceof Error ? err.message : 'Unexpected server stitching error.';
      recordActivity({
        method: 'POST',
        path: '/api/v1/panorama/stitch',
        status,
        durationMs,
        summary: `Error: ${code}`,
      });
      res.status(status).json({ error: { code, message } });
    }
  });

  // Server-side Gemini Vision frame ordering API
  app.post('/api/v1/panorama/auto-order', async (req: Request, res: Response) => {
    const started = Date.now();
    try {
      const { images } = req.body ?? {};
      const result = await autoOrderFrames(images);
      const durationMs = Date.now() - started;

      recordActivity({
        method: 'POST',
        path: '/api/v1/panorama/auto-order',
        status: 200,
        durationMs,
        summary: `Ordered ${result.order.length} frames [${result.order.join('->')}] (${result.confidence})`,
      });
      res.json(result);
    } catch (err) {
      const durationMs = Date.now() - started;
      const status = err instanceof ApiError ? err.status : 500;
      const code = err instanceof ApiError ? err.code : 'AUTO_ORDER_FAILED';
      const message = err instanceof Error ? err.message : 'Failed to order frames with Gemini Vision.';
      const retryAfterSeconds = err instanceof ApiError ? err.retryAfterSeconds : undefined;
      recordActivity({
        method: 'POST',
        path: '/api/v1/panorama/auto-order',
        status,
        durationMs,
        summary: `Error: ${code}`,
      });
      if (retryAfterSeconds) {
        res.setHeader('Retry-After', String(retryAfterSeconds));
      }
      res.status(status).json({ error: { code, message, retryAfterSeconds } });
    }
  });

  // Server-side Gemini Vision panorama analysis API
  app.post('/api/v1/panorama/analyze', async (req: Request, res: Response) => {
    const started = Date.now();
    try {
      const { image } = req.body ?? {};
      const result = await analyzePanorama(image);
      const durationMs = Date.now() - started;

      recordActivity({
        method: 'POST',
        path: '/api/v1/panorama/analyze',
        status: 200,
        durationMs,
        summary: `Analyzed "${result.title}"`,
      });
      res.json(result);
    } catch (err) {
      const durationMs = Date.now() - started;
      const status = err instanceof ApiError ? err.status : 500;
      const code = err instanceof ApiError ? err.code : 'ANALYZE_FAILED';
      const message = err instanceof Error ? err.message : 'Failed to analyze panorama with Gemini Vision.';
      const retryAfterSeconds = err instanceof ApiError ? err.retryAfterSeconds : undefined;
      recordActivity({
        method: 'POST',
        path: '/api/v1/panorama/analyze',
        status,
        durationMs,
        summary: `Error: ${code}`,
      });
      if (retryAfterSeconds) {
        res.setHeader('Retry-After', String(retryAfterSeconds));
      }
      res.status(status).json({ error: { code, message, retryAfterSeconds } });
    }
  });

  // Unknown /api/* routes return JSON 404
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({
      error: { code: 'ENDPOINT_NOT_FOUND', message: 'API route not found.' },
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Panorama Studio API listening on http://0.0.0.0:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
