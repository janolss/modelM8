import { appendFileSync, chmodSync } from "node:fs";
import { checkBody, limitQuery, withIgnoredQuery } from "./query-limits.js";
import { BACKEND_REDIRECT_MODE } from "./redirect-policy.js";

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
    appendFileSync(file, `${line}\n`, { mode: 0o600 });
    // A file made before this run keeps its old permissions otherwise.
    chmodSync(file, 0o600);
  } catch {
    // Debug logging must never break a request.
  }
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

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  pathParams?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined | null>;
  headers?: Record<string, string | undefined>;
  body?: unknown;
}

export class TwoC8Client {
  private beforeMutatingRequest?: (options: RequestOptions) => void;

  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
  ) {}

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
      path = path.replace(`{${key}}`, encodeURIComponent(value));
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

    const init: RequestInit = { method, headers, redirect: BACKEND_REDIRECT_MODE };
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }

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
        error: error instanceof Error ? error.message : String(error),
        ms: Date.now() - started,
      });
      throw safeRequestError(error, method, options.path);
    }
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
      throw safeRequestError(error, method, options.path);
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

    // Empty HTTP 200/204 is success for many PATCH/DELETE endpoints.
    // Returning undefined breaks MCP jsonResult (text: undefined → client validation error).
    if (!text) {
      return { ok: true } as T;
    }

    try {
      return withIgnoredQuery(JSON.parse(text) as T, limited.ignored, options.path);
    } catch {
      return text as T;
    }
  }
}

function safeRequestError(error: unknown, method: string, path: string): Error {
  const message = `2c8 API ${method} ${path} request failed (connection or response read error)`;
  return error instanceof TypeError ? new TypeError(message) : new Error(message);
}
