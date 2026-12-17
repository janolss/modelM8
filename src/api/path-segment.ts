/**
 * True for a value that stays one path segment after encodeURIComponent and URL normalisation:
 * not empty, not "." or ".." (which URL resolves away), and without "/", "\" or "%".
 */
export function safePathSegment(value: string | undefined): boolean {
  return Boolean(value && value !== "." && value !== ".." && !/[/%\\]/.test(value));
}
