import { appendFile, chmod } from "node:fs/promises";
import { safePathSegment } from "./path-segment.js";
import { checkBody, limitQuery, withIgnoredQuery } from "./query-limits.js";
import { READ_ONLY_POST_PATHS } from "./read-only-posts.js";
import { BACKEND_REDIRECT_MODE } from "./redirect-policy.js";
import { RequestLimiter, requestScopeCache } from "./request-scope.js";

/**
 * Opt-in debug log (`MODELM8_DEBUG_LOG=<file>`): one JSON line per 2c8 request with the URL, the
 * request body and the response, including the body of a failed response. The API key is masked
 * wherever it occurs, and only the user can read the file. Off unless the variable is set, because
 * the lines hold repository content.
 */
function debugLog(entry: Record<string, unknown>, apiKey: string): void {
  const file = process.env.MODELM8_DEBUG_LOG;
  if (!file) {
    return;
  }
  try {
    const clip = (value: unknown) => {
      if (typeof value !== "string") return value;
      // A server can echo the key, so it is masked before anything is cut.
      const text = apiKey ? value.replaceAll(apiKey, "[API key]") : value;
      return text.length > 20000
        ? `${text.slice(0, 20000)}…[+${text.length - 20000} characters]`
        : text;
    };
    const line = JSON.stringify(
      { time: new Date().toISOString(), source: "modelm8", ...entry },
      (_k, v) => clip(v),
    );
    // Written in order without blocking the event loop; see flushDebugLog.
    debugLogQueue = debugLogQueue.then(async () => {
      try {
        await appendFile(file, `${line}\n`, { mode: 0o600 });
        if (!debugLogFilesSecured.has(file)) {
          // A file made before this run keeps its old permissions otherwise.
          await chmod(file, 0o600);
          debugLogFilesSecured.add(file);
        }
      } catch {
        // Debug logging must never break a request.
      }
    });
  } catch {
    // Debug logging must never break a request.
  }
}

let debugLogQueue: Promise<void> = Promise.resolve();
const debugLogFilesSecured = new Set<string>();

/** Resolves when every debug log line written so far is on disk. */
export function flushDebugLog(): Promise<void> {
  return debugLogQueue;
}

export class TwoC8ApiError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, _body: string, method: string, path: string, cleanupFailed = false) {
    const redirect = status >= 300 && status < 400;
    const message = redirect
      ? `2c8 API ${method} returned HTTP ${status} (3xx response not followed; response body omitted)`
      : `2c8 API ${method} ${path} failed with ${status} (response body omitted)`;
    const writeWarning =
      redirect && ["POST", "PUT", "PATCH", "DELETE"].includes(method)
        ? "; write outcome is unknown: the origin server may already have applied the change; verify before retrying"
        : "";
    super(`${message}${writeWarning}${cleanupFailed ? "; response cleanup failed" : ""}`);
    this.name = "TwoC8ApiError";
    this.status = status;
    this.body = "[omitted]";
  }
}

/** Default limit for one 2c8 request, including reading its response. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * A 2c8 request that did not finish in time. For a write the outcome is unknown: 2c8 may have
 * applied the change after modelM8 stopped waiting.
 */
export class TwoC8TimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(method: string, path: string, timeoutMs: number) {
    const writeWarning = MUTATING_METHODS.has(method)
      ? "; write outcome is unknown: the server may already have applied the change; verify before retrying"
      : "";
    super(`2c8 API ${method} ${path} timed out after ${timeoutMs} ms${writeWarning}`);
    this.name = "TwoC8TimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

/**
 * A 2xx answer that is not what the endpoint promises: an empty body where data was asked for, or
 * a body that is not JSON (for example a proxy's HTML page). The body itself is not repeated.
 */
export class TwoC8ResponseError extends Error {
  constructor(method: string, path: string, problem: string) {
    super(`2c8 API ${method} ${path} returned ${problem}`);
    this.name = "TwoC8ResponseError";
  }
}

/**
 * True for a 4xx answer: 2c8 says the thing is missing or not allowed. Callers may fall back on
 * that; a timeout, 5xx or dropped connection says nothing about the data and must not.
 */
export function isClientError(error: unknown): boolean {
  return error instanceof TwoC8ApiError && error.status >= 400 && error.status < 500;
}

/** Default number of retries after the first attempt of a request that only reads. */
export const DEFAULT_REQUEST_RETRIES = 2;

/** Answers that say "try again later"; only requests that only read are retried. */
const RETRY_STATUSES = new Set([429, 502, 503, 504]);
const MAX_RETRY_DELAY_MS = 10_000;

export interface TwoC8ClientOptions {
  /** Limit for one attempt, including reading the response. Default DEFAULT_REQUEST_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Retries after the first attempt for requests that only read. Default DEFAULT_REQUEST_RETRIES. */
  retries?: number;
  /** First retry delay before jitter; doubled for each retry. Default 500 ms. */
  retryBaseDelayMs?: number;
  /** Shared cap on requests in flight; default sharedRequestLimiter(DEFAULT_MAX_CONCURRENT_REQUESTS). */
  limiter?: RequestLimiter;
}

/** Default cap on 2c8 requests in flight at once in one modelM8 process. */
export const DEFAULT_MAX_CONCURRENT_REQUESTS = 8;

const limiters = new Map<number, RequestLimiter>();

/**
 * One limiter per process and limit: HTTP builds a client for every request, and all of them must
 * share the cap.
 */
export function sharedRequestLimiter(limit: number): RequestLimiter {
  let limiter = limiters.get(limit);
  if (!limiter) {
    limiter = new RequestLimiter(limit);
    limiters.set(limit, limiter);
  }
  return limiter;
}

const CANVAS_PATH = "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas";

/** GET and the POST endpoints that only read; a write is never sent twice by modelM8. */
function onlyReads(method: string, path: string): boolean {
  return method === "GET" || (method === "POST" && READ_ONLY_POST_PATHS.has(path));
}

/** Retry-After as seconds or an HTTP date, in milliseconds; undefined when absent or invalid. */
function retryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  pathParams?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined | null>;
  headers?: Record<string, string | undefined>;
  body?: unknown;
  /** "text" for the few endpoints that answer text/plain; default "json". */
  responseType?: "json" | "text";
}

export class TwoC8Client {
  private beforeMutatingRequest?: (options: RequestOptions) => void;

  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly retryBaseDelayMs: number;
  private readonly limiter: RequestLimiter;

  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    options: TwoC8ClientOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.retries = options.retries ?? DEFAULT_REQUEST_RETRIES;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 500;
    this.limiter = options.limiter ?? sharedRequestLimiter(DEFAULT_MAX_CONCURRENT_REQUESTS);
  }

  /** Delay before retry number `retry` (1-based): Retry-After if given, else backoff with jitter. */
  private retryDelay(retry: number, retryAfter?: number): number {
    const backoff = this.retryBaseDelayMs * 2 ** (retry - 1);
    const jitter = Math.random() * this.retryBaseDelayMs * 0.5;
    return Math.min(MAX_RETRY_DELAY_MS, retryAfter ?? backoff + jitter);
  }

  /** Optional safetynet (e.g. write-scope assert) before mutating API calls. */
  setBeforeMutatingRequest(hook: ((options: RequestOptions) => void) | undefined): void {
    this.beforeMutatingRequest = hook;
  }

  private log(entry: Record<string, unknown>): void {
    debugLog(entry, this.apiKey);
  }

  async request<T = unknown>(options: RequestOptions): Promise<T> {
    const method = options.method ?? "GET";
    this.beforeMutatingRequest?.(options);
    checkBody(method, options.path, options.body);
    // Names that the endpoint does not accept are left out; 2c8 would answer 400.
    const limited = limitQuery(method, options.path, options.query);
    options = { ...options, query: limited.query };
    let path = options.path;
    for (const [key, value] of Object.entries(options.pathParams ?? {})) {
      // ".." would survive encoding and then be resolved away by URL, reaching another endpoint.
      if (!safePathSegment(value)) {
        throw new Error(
          `2c8 API ${method} ${options.path}: path parameter ${key} must be a single path segment (not empty, ".", ".." or containing /, \\ or %).`,
        );
      }
      path = path.replace(`{${key}}`, encodeURIComponent(value));
    }
    const unresolved = path.match(/\{\w+\}/);
    if (unresolved) {
      throw new Error(
        `2c8 API ${method} ${options.path}: missing path parameter ${unresolved[0]}.`,
      );
    }

    let url: URL;
    try {
      url = new URL(`${this.baseUrl}${path}`);
      for (const [key, value] of Object.entries(options.query ?? {})) {
        if (value === undefined || value === null || value === "") {
          continue;
        }
        url.searchParams.set(key, String(value));
      }
    } catch (error) {
      throw safeRequestError(error, method, options.path);
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
      "x-api-key": this.apiKey,
    };
    for (const [key, value] of Object.entries(options.headers ?? {})) {
      if (value) {
        headers[key] = value;
      }
    }

    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    const reads = onlyReads(method, options.path);
    const send = () =>
      this.send<T>({ method, url, headers, body, options, ignored: limited.ignored, reads });

    const cache = requestScopeCache();
    if (!reads) {
      // A change may make any canvas read earlier in this tool call stale.
      cache?.clear();
      try {
        return await send();
      } finally {
        cache?.clear();
      }
    }
    if (cache && method === "GET" && options.path === CANVAS_PATH) {
      const key = url.toString();
      let pending = cache.get(key) as Promise<T> | undefined;
      if (!pending) {
        const started = send();
        pending = started;
        cache.set(key, started);
        started.catch(() => {
          if (cache.get(key) === started) cache.delete(key);
        });
      }
      // Each caller gets its own copy: several callers change the canvas they get.
      return structuredClone(await pending);
    }
    return send();
  }

  /** The attempts of one request: each holds a slot of the limiter, retries wait outside it. */
  private async send<T>(request: {
    method: string;
    url: URL;
    headers: Record<string, string>;
    body: string | undefined;
    options: RequestOptions;
    ignored: ReturnType<typeof limitQuery>["ignored"];
    reads: boolean;
  }): Promise<T> {
    const { method, url, headers, body, options } = request;
    const maxAttempts = 1 + (request.reads ? Math.max(0, this.retries) : 0);

    for (let attempt = 1; ; attempt++) {
      const canRetry = attempt < maxAttempts;
      const outcome = await this.limiter.run(
        async (): Promise<{ retryInMs: number } | { value: T }> => {
          // One signal per attempt, for the request and for reading the response, so a stalled
          // body also times out.
          const signal = AbortSignal.timeout(this.timeoutMs);
          const init: RequestInit = {
            method,
            headers,
            redirect: BACKEND_REDIRECT_MODE,
            signal,
            body,
          };
          const started = Date.now();
          let response: Response;
          try {
            response = await fetch(url, init);
          } catch (error) {
            this.log({
              kind: "2c8.request",
              method,
              url: url.toString(),
              body: options.body,
              attempt,
              error: error instanceof Error ? error.message : String(error),
              ms: Date.now() - started,
            });
            // A connection error is retried; a timeout is not, since waiting again would double it.
            if (canRetry && !signal.aborted) {
              return { retryInMs: this.retryDelay(attempt) };
            }
            throw this.requestError(error, signal, method, options.path);
          }
          if (!response.ok && canRetry && RETRY_STATUSES.has(response.status)) {
            this.log({
              kind: "2c8.request",
              method,
              url: url.toString(),
              attempt,
              status: response.status,
              retry: true,
              ms: Date.now() - started,
            });
            try {
              await response.body?.cancel();
            } catch {
              // The next attempt does not depend on this body.
            }
            return {
              retryInMs: this.retryDelay(
                attempt,
                retryAfterMs(response.headers.get("retry-after")),
              ),
            };
          }
          return {
            value: await this.finish<T>(
              response,
              signal,
              method,
              url,
              options,
              request.ignored,
              started,
            ),
          };
        },
      );
      if ("value" in outcome) {
        return outcome.value;
      }
      await sleep(outcome.retryInMs);
    }
  }

  private async finish<T>(
    response: Response,
    signal: AbortSignal,
    method: string,
    url: URL,
    options: RequestOptions,
    ignoredQuery: ReturnType<typeof limitQuery>["ignored"],
    started: number,
  ): Promise<T> {
    if (!response.ok) {
      let cleanupFailed = false;
      if (process.env.MODELM8_DEBUG_LOG) {
        let failureBody = "";
        try {
          failureBody = await response.text();
        } catch {
          failureBody = "[could not be read]";
        }
        this.log({
          kind: "2c8.request",
          method,
          url: url.toString(),
          body: options.body,
          status: response.status,
          response: failureBody,
          ms: Date.now() - started,
        });
      }
      if (!process.env.MODELM8_DEBUG_LOG) {
        try {
          await response.body?.cancel();
        } catch {
          cleanupFailed = true;
        }
      }
      throw new TwoC8ApiError(response.status, "", method, options.path, cleanupFailed);
    }

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw this.requestError(error, signal, method, options.path);
    }

    this.log({
      kind: "2c8.request",
      method,
      url: url.toString(),
      body: options.body,
      status: response.status,
      response: text,
      ms: Date.now() - started,
    });

    if (options.responseType === "text") {
      return text as T;
    }

    // An empty 200/204 is how many PATCH/DELETE endpoints say "done"; a read must return data.
    if (!text) {
      if (onlyReads(method, options.path)) {
        throw new TwoC8ResponseError(
          method,
          options.path,
          `an empty response (HTTP ${response.status})`,
        );
      }
      return { ok: true } as T;
    }

    // A body that does not parse is never data: typically a proxy's login or error page.
    let parsed: T;
    try {
      parsed = JSON.parse(text) as T;
    } catch {
      const contentType = response.headers.get("content-type") ?? "no content type";
      throw new TwoC8ResponseError(
        method,
        options.path,
        `a response that is not JSON (${contentType})`,
      );
    }
    return withIgnoredQuery(parsed, ignoredQuery, options.path);
  }

  private requestError(error: unknown, signal: AbortSignal, method: string, path: string): Error {
    if (signal.aborted) {
      return new TwoC8TimeoutError(method, path, this.timeoutMs);
    }
    return safeRequestError(error, method, path);
  }
}

function safeRequestError(error: unknown, method: string, path: string): Error {
  const message = `2c8 API ${method} ${path} request failed (connection or response read error)`;
  return error instanceof TypeError ? new TypeError(message) : new Error(message);
}
