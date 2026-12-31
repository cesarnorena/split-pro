/** Error returned by the SplitPro API, with the tRPC error code when there is one. */
export class SplitProApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'SplitProApiError';
    this.status = status;
    this.code = code;
  }
}

export interface SplitProClientOptions {
  /** Base URL of the SplitPro deployment, e.g. https://splitpro.example.com */
  baseUrl: string;
  /** Personal API key (`spro_…`) from Account → API keys. */
  apiKey: string;
  fetch?: typeof fetch;
  /** Request timeout in milliseconds. */
  timeoutMs?: number;
}

interface TrpcEnvelope {
  result?: { data?: unknown };
  error?: { message?: string; data?: { code?: string; httpStatus?: number } };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value;

/**
 * Thin client for SplitPro's public REST API (`/api/v1`). Every call sends the
 * API key as a Bearer token, so it runs with that user's permissions only.
 */
export class SplitProClient {
  readonly #baseUrl: string;
  readonly #apiKey: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor({ baseUrl, apiKey, fetch: fetchImpl, timeoutMs }: SplitProClientOptions) {
    this.#baseUrl = baseUrl.replace(/\/+$/, '');
    this.#apiKey = apiKey;
    this.#fetch = fetchImpl ?? fetch;
    this.#timeoutMs = timeoutMs ?? 15_000;
  }

  /** `GET /api/v1/<procedure>?input=<json>` */
  async query<T = unknown>(procedure: string, input?: Record<string, unknown>): Promise<T> {
    const url = new URL(`${this.#baseUrl}/api/v1/${procedure}`);
    const cleaned = Object.fromEntries(
      Object.entries(input ?? {}).filter(([, value]) => undefined !== value),
    );
    if (0 < Object.keys(cleaned).length) {
      url.searchParams.set('input', JSON.stringify(cleaned));
    }
    return this.#request<T>(url, { method: 'GET' });
  }

  /** `POST /api/v1/<procedure>` with a JSON body. */
  async mutate<T = unknown>(procedure: string, body: unknown): Promise<T> {
    const url = new URL(`${this.#baseUrl}/api/v1/${procedure}`);
    return this.#request<T>(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async #request<T>(url: URL, init: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await this.#fetch(url, {
        ...init,
        headers: {
          Accept: 'application/json',
          ...init.headers,
          Authorization: `Bearer ${this.#apiKey}`,
        },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      const reason =
        error instanceof Error && 'TimeoutError' === error.name
          ? `no answer within ${this.#timeoutMs / 1000} seconds`
          : error instanceof Error && error.cause instanceof Error
            ? error.cause.message
            : String(error);
      throw new Error(`Could not reach SplitPro at ${this.#baseUrl} (${reason}).`);
    }

    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    const envelope: TrpcEnvelope = isRecord(parsed) ? (parsed as TrpcEnvelope) : {};

    if (!response.ok || envelope.error) {
      const message =
        envelope.error?.message ??
        (401 === response.status
          ? 'The API key was rejected. Check SPLITPRO_API_KEY and that the key has not expired.'
          : `Request failed with HTTP ${response.status}.`);
      throw new SplitProApiError(message, response.status, envelope.error?.data?.code);
    }

    if (!envelope.result || !('data' in envelope.result)) {
      throw new SplitProApiError(
        'Unexpected response from SplitPro. Is SPLITPRO_URL the address of a SplitPro server?',
        response.status,
      );
    }
    return envelope.result.data as T;
  }
}
