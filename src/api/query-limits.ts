import { BODY_LIMITS, QUERY_LIMITS } from "./query-limits.generated.js";

/** What was left out of a request, and why. */
export interface IgnoredQuery {
  fields?: string[];
  sortBy?: string;
  projection?: string;
}

const lowerCase = new Map<string, Map<string, string>>();

function canonical(names: string[], key: string): Map<string, string> {
  let map = lowerCase.get(key);
  if (!map) {
    map = new Map(names.map((name) => [name.toLowerCase(), name]));
    lowerCase.set(key, map);
  }
  return map;
}

/**
 * Leaves out the `fields`, `sortBy` and `projection` that the endpoint does not accept. 2c8 answers 400
 * to them ("Attribute <x> does not exist"), and the agent only passes the status on, so the caller could
 * not tell what was wrong. Endpoints that are not in the table (no such parameter in the spec) are
 * left as they are.
 */
export function limitQuery(
  method: string,
  pathTemplate: string,
  query: Record<string, string | number | boolean | undefined | null> | undefined,
): { query: typeof query; ignored: IgnoredQuery | undefined } {
  const limit = method === "GET" ? QUERY_LIMITS[pathTemplate] : undefined;
  if (!query || !limit) return { query, ignored: undefined };
  const ignored: IgnoredQuery = {};
  const limited = { ...query };

  if (limit.fields && typeof query.fields === "string" && query.fields.trim() !== "") {
    const known = canonical(limit.fields, `f:${pathTemplate}`);
    const accepted: string[] = [];
    const left: string[] = [];
    for (const raw of query.fields.split(",")) {
      const name = raw.trim();
      if (!name) continue;
      const match = known.get(name.toLowerCase());
      if (match) accepted.push(match);
      else left.push(name);
    }
    if (left.length > 0) {
      ignored.fields = left;
      limited.fields = accepted.length > 0 ? accepted.join(",") : undefined;
    }
  }
  if (limit.sortBy && typeof query.sortBy === "string" && query.sortBy.trim() !== "") {
    const match = canonical(limit.sortBy, `s:${pathTemplate}`).get(
      query.sortBy.trim().toLowerCase(),
    );
    if (match) limited.sortBy = match;
    else {
      ignored.sortBy = query.sortBy;
      limited.sortBy = undefined;
      limited.sortOrder = undefined;
    }
  }
  if (limit.projection && typeof query.projection === "string" && query.projection.trim() !== "") {
    const match = canonical(limit.projection, `p:${pathTemplate}`).get(
      query.projection.trim().toLowerCase(),
    );
    if (match) limited.projection = match;
    else {
      ignored.projection = query.projection;
      limited.projection = undefined;
    }
  }
  return { query: limited, ignored: Object.keys(ignored).length > 0 ? ignored : undefined };
}

/** The accepted names of a parameter of an endpoint, for tool descriptions. */
export function acceptedNames(
  pathTemplate: string,
  parameter: "fields" | "sortBy" | "projection",
): string[] {
  return QUERY_LIMITS[pathTemplate]?.[parameter] ?? [];
}

/** Tells the caller what was left out, when the result is an object. */
export function withIgnoredQuery<T>(
  result: T,
  ignored: IgnoredQuery | undefined,
  pathTemplate: string,
): T {
  if (!ignored || typeof result !== "object" || result === null || Array.isArray(result))
    return result;
  const parts: string[] = [];
  if (ignored.fields) {
    const valid = acceptedNames(pathTemplate, "fields").filter((name) => !name.includes("."));
    parts.push(
      `fields not accepted here and left out: ${ignored.fields.join(", ")} (accepted: ${valid.join(", ")})`,
    );
  }
  if (ignored.sortBy) {
    parts.push(
      `sortBy "${ignored.sortBy}" is not accepted here and was left out (accepted: ${acceptedNames(pathTemplate, "sortBy").join(", ")})`,
    );
  }
  if (ignored.projection) {
    parts.push(
      `projection "${ignored.projection}" is not accepted here and was left out (DEFAULT, ALL or SIMPLE)`,
    );
  }
  return { ...result, ignoredQueryParameters: ignored, note: `${parts.join("; ")}.` };
}

/** A request body that 2c8 would answer 400 to because of fields it does not know. */
export class UnknownBodyFieldsError extends Error {
  constructor(method: string, pathTemplate: string, unknown: string[], allowed: string[]) {
    super(
      `Invalid request body for ${method} ${pathTemplate}: unknown field(s) ${unknown.join(", ")}. ` +
        `Allowed top-level fields: ${allowed.join(", ")}. Nothing was sent to 2c8.`,
    );
    this.name = "UnknownBodyFieldsError";
  }
}

/** Throws before the call when a POST/PUT/PATCH body has top-level fields the endpoint does not accept. */
export function checkBody(method: string, pathTemplate: string, body: unknown): void {
  const allowed = BODY_LIMITS[pathTemplate]?.[method];
  if (!allowed || typeof body !== "object" || body === null || Array.isArray(body)) return;
  const known = new Set(allowed);
  const unknown = Object.entries(body)
    .filter(([key, value]) => value !== undefined && !known.has(key))
    .map(([key]) => key);
  if (unknown.length > 0) throw new UnknownBodyFieldsError(method, pathTemplate, unknown, allowed);
}
