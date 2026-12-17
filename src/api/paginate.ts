import type { TwoC8Client } from "./twoc8-client.js";
import type { Page } from "./types.js";

/** Most rows one listing reads before it gives up, unless the caller sets maxRows. */
export const DEFAULT_MAX_LISTING_ROWS = 100_000;

/** A listing that could not be read to its end. A partial list must never pass for the whole. */
export class IncompleteListingError extends Error {
  constructor(
    message: string,
    readonly stoppedBy: "total-not-reached" | "no-progress" | "max-rows",
  ) {
    super(message);
    this.name = "IncompleteListingError";
  }
}

export interface PageRequest {
  path: string;
  pathParams: Record<string, string>;
  /** Other query values. startAt and maxResults are set here and must not be passed. */
  query?: Record<string, string | number | boolean | undefined>;
  pageSize?: number;
  /** First row to read (default 0). */
  startAt?: number;
  /** Refuse to read more rows than this (default DEFAULT_MAX_LISTING_ROWS). */
  maxRows?: number;
}

export interface PageBatch<T> {
  rows: T[];
  /** The server's total, when it gives one. */
  total?: number;
  /** Position after this batch. */
  next: number;
}

/**
 * Reads a 2c8 listing page by page. The end is an empty page or the server's total. A page that
 * repeats the previous one (a server that ignores startAt), a total that is not reached, or more
 * rows than maxRows throw IncompleteListingError instead of looping or returning part of the list.
 * A caller may stop early by leaving the loop.
 */
export async function* pageBatches<T>(
  client: TwoC8Client,
  request: PageRequest,
): AsyncGenerator<PageBatch<T>> {
  const pageSize = request.pageSize ?? 100;
  const maxRows = request.maxRows ?? DEFAULT_MAX_LISTING_ROWS;
  let position = request.startAt ?? 0;
  let read = 0;
  let previous: string | undefined;
  for (;;) {
    const page = await client.request<Page<T>>({
      path: request.path,
      pathParams: request.pathParams,
      // startAt and maxResults first, as the listings sent them before this helper.
      query: { startAt: String(position), maxResults: String(pageSize), ...request.query },
    });
    const rows = page.data ?? [];
    if (rows.length === 0) {
      if (page.total !== undefined && position < page.total) {
        throw new IncompleteListingError(
          `Incomplete listing: ${request.path} returned ${position} of ${page.total} rows`,
          "total-not-reached",
        );
      }
      return;
    }
    const fingerprint = JSON.stringify(rows);
    if (fingerprint === previous) {
      throw new IncompleteListingError(
        `Incomplete listing: ${request.path} returns the same page again`,
        "no-progress",
      );
    }
    previous = fingerprint;
    read += rows.length;
    if (read > maxRows) {
      throw new IncompleteListingError(
        `Incomplete listing: ${request.path} has more than ${maxRows} rows`,
        "max-rows",
      );
    }
    position += rows.length;
    yield { rows, total: page.total, next: position };
    if (page.total !== undefined && position >= page.total) {
      return;
    }
  }
}

/** Every row of a listing (see pageBatches). */
export async function readAllPages<T>(client: TwoC8Client, request: PageRequest): Promise<T[]> {
  const all: T[] = [];
  for await (const batch of pageBatches<T>(client, request)) {
    all.push(...batch.rows);
  }
  return all;
}
