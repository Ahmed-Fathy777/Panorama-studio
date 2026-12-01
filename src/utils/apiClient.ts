export class ApiClientError extends Error {
  status: number;
  retryAfterSeconds?: number;

  constructor(message: string, status: number, retryAfterSeconds?: number) {
    super(message);
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export async function parseApiResponse<T>(res: Response): Promise<T> {
  const rawText = await res.text();
  const trimmed = rawText.trim();

  let parsed: Record<string, unknown> | null = null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }

  if (!parsed) {
    if (res.status === 504 || res.status === 502) {
      throw new ApiClientError(
        `The server timed out while processing the request (HTTP ${res.status}). Try again or use fewer frames.`,
        res.status
      );
    }
    if (res.status === 413) {
      throw new ApiClientError(
        'The uploaded frames exceed the request size limit (HTTP 413). Try fewer or smaller images.',
        413
      );
    }
    throw new ApiClientError(
      `Received an unexpected non-JSON response from the server (HTTP ${res.status || 'network error'}). Please retry.`,
      res.status
    );
  }

  if (!res.ok) {
    const errObj = parsed.error as
      | { message?: string; retryAfterSeconds?: number }
      | undefined;
    const retryAfter =
      typeof errObj?.retryAfterSeconds === 'number'
        ? errObj.retryAfterSeconds
        : undefined;
    throw new ApiClientError(
      errObj?.message || `API request failed (HTTP ${res.status}).`,
      res.status,
      retryAfter
    );
  }

  return parsed as T;
}
