import { BACKEND_REDIRECT_MODE } from "./api/redirect-policy.js";

const TIMEOUT_MS = 3000;

export async function checkBackend(baseUrl: string, apiKey: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(baseUrl);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return "invalid backend URL (HTTP(S) URL without credentials, query or fragment required)";
    }
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/api/v1/repositories`;
    url.searchParams.set("maxResults", "1");
  } catch {
    return "invalid backend URL (HTTP(S) URL without credentials, query or fragment required)";
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json", "x-api-key": apiKey },
      redirect: BACKEND_REDIRECT_MODE,
      signal: controller.signal,
    });
    controller.abort();
    if (response.ok) return "";
    if (response.status === 401 || response.status === 403) {
      return `backend rejected access (HTTP ${response.status})`;
    }
    if (response.status >= 300 && response.status < 400) {
      return `backend returned a redirect (HTTP ${response.status}); not followed`;
    }
    return `backend returned HTTP ${response.status}`;
  } catch {
    return timedOut ? "backend request timed out after 3 seconds" : "backend request failed";
  } finally {
    clearTimeout(timer);
  }
}
