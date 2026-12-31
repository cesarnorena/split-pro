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
  /** IANA time zone sent as `x-time-zone`. Defaults to this machine's zone. */
  timeZone?: string;
}

interface TrpcEnvelope {
  result?: { data?: unknown };
  error?: { message?: string; data?: { code?: string; httpStatus?: number } };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value;

/** Replaces `secret` in every string of a decoded JSON value. */
const redactDeep = (value: unknown, secret: string): unknown => {
  if ('string' === typeof value) {
    return value.replaceAll(secret, '[redacted]');
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item, secret));
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactDeep(item, secret)]),
    );
  }
  return value;
};

/** The caller's time zone, sent like the web app does so "today" means their today. */
const localTimeZone = (): string | undefined => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
};

/**
 * Thin client for SplitPro's public REST API (`/api/v1`). Every call sends the
 * API key as a Bearer token, so it runs with that user's permissions only.
 */
export class SplitProClient {
  readonly #baseUrl: string;
  readonly #apiKey: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  readonly #timeZone: string | undefined;

  constructor({ baseUrl, apiKey, fetch: fetchImpl, timeoutMs, timeZone }: SplitProClientOptions) {
    this.#baseUrl = baseUrl.replace(/\/+$/, '');
    this.#apiKey = apiKey;
    this.#fetch = fetchImpl ?? fetch;
    this.#timeoutMs = timeoutMs ?? 15_000;
    this.#timeZone = timeZone ?? localTimeZone();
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

  /** Never let the API key reach tool output, even if a server or proxy echoes it. */
  #redact(text: string): string {
    return this.#apiKey ? text.replaceAll(this.#apiKey, '[redacted]') : text;
  }

  async #request<T>(url: URL, init: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await this.#fetch(url, {
        ...init,
        headers: {
          Accept: 'application/json',
          ...(this.#timeZone ? { 'x-time-zone': this.#timeZone } : {}),
          ...init.headers,
          Authorization: `Bearer ${this.#apiKey}`,
        },
        // A 307/308 would resend the expense body to wherever it points.
        redirect: 'manual',
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      const reason =
        error instanceof Error && 'TimeoutError' === error.name
          ? `no answer within ${this.#timeoutMs / 1000} seconds`
          : error instanceof Error && error.cause instanceof Error
            ? error.cause.message
            : String(error);
      throw new Error(this.#redact(`Could not reach SplitPro at ${this.#baseUrl} (${reason}).`));
    }

    if (300 <= response.status && 400 > response.status) {
      const location = response.headers.get('location');
      throw new SplitProApiError(
        this.#redact(
          `SplitPro answered with a redirect${location ? ` to ${location}` : ''}. Redirects are ` +
            'not followed; set SPLITPRO_URL to the final address of your deployment.',
        ),
        response.status,
      );
    }

    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    // Redact before anything is read, so the key can't reach tool output on any path.
    if (this.#apiKey) {
      parsed = redactDeep(parsed, this.#apiKey);
    }
    const envelope: TrpcEnvelope = isRecord(parsed) ? (parsed as TrpcEnvelope) : {};

    if (!response.ok || envelope.error) {
      const message =
        envelope.error?.message ??
        (401 === response.status
          ? 'The API key was rejected. Check SPLITPRO_API_KEY and that the key has not expired.'
          : `Request failed with HTTP ${response.status}.`);
      const code = envelope.error?.data?.code;
      throw new SplitProApiError(
        this.#redact(message),
        response.status,
        code ? this.#redact(code) : code,
      );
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
