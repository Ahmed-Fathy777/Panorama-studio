export interface PhotoSlot {
  id: string;
  name: string;
  url: string;
  dataUrl: string;
  width: number;
  height: number;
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

export interface StitchResult {
  width: number;
  height: number;
  matchScore: number;
  processingMs: number;
  imageDataUrl: string;
  engine: 'server' | 'browser';
  offsets: StitchOffset[];
  gains: ChannelGain[];
}

export interface AutoOrderResponse {
  order: number[];
  confidence: 'high' | 'medium' | 'low';
  rationale: string;
  model: string;
}

export interface PanoramaAnalysisResponse {
  title: string;
  description: string;
  lightingNotes: string;
  stitchQuality: string;
  tags: string[];
  model: string;
}

export interface HealthResponse {
  status: string;
  service: string;
  geminiConfigured: boolean;
  visionModel: string;
  limits: {
    minFrames: number;
    maxFrames: number | null;
    maxPayloadMb: number;
    maxStitchHeightPx: number;
  };
  endpoints: string[];
}

export interface ApiActivityItem {
  id: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  timestamp: string;
  summary: string;
}
