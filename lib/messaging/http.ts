/**
 * Tiny fetch wrapper shared by the Discord + Slack messaging providers.
 *
 * Centralizes: JSON parsing, non-2xx → a descriptive thrown error (so the
 * dispatcher's try/catch records the platform under `failed[]` with a useful
 * message rather than a silent failure), and Slack's `{ ok: false, error }`
 * envelope (which returns HTTP 200 even on logical failure).
 *
 * Everything here is provider-agnostic and uses the global `fetch` (Node 18+).
 * No new dependency — keeps the messaging stack minimal.
 */

/** Raised on any non-success HTTP / API response. */
export class MessagingApiError extends Error {
  readonly status?: number;
  readonly body?: unknown;
  constructor(message: string, status?: number, body?: unknown) {
    super(message);
    this.name = "MessagingApiError";
    this.status = status;
    this.body = body;
  }
}

/**
 * Perform an HTTP request and return the parsed JSON body. Throws
 * MessagingApiError on a non-2xx response (with the upstream error text when
 * available). A 204 / empty body resolves to `undefined`.
 */
export async function httpRequest<T>(
  url: string,
  init: RequestInit,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (err) {
    // Network-level failure (DNS, connection refused, etc.) — surface clearly.
    throw new MessagingApiError(
      `Request to ${safeUrl(url)} failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const text = await res.text();
  let parsed: unknown = undefined;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text; // non-JSON body — keep the raw text for the error message
    }
  }

  if (!res.ok) {
    const detail =
      typeof parsed === "object" && parsed !== null
        ? JSON.stringify(parsed)
        : String(parsed ?? "");
    throw new MessagingApiError(
      `${safeUrl(url)} responded ${res.status}: ${detail.slice(0, 500)}`,
      res.status,
      parsed,
    );
  }

  return parsed as T;
}

/**
 * Like httpRequest but for Slack's Web API, which returns HTTP 200 with
 * `{ ok: false, error: "..." }` on logical failure. Throws on `ok: false`.
 */
export async function slackApiRequest<T extends { ok: boolean; error?: string }>(
  url: string,
  init: RequestInit,
): Promise<T> {
  const body = await httpRequest<T>(url, init);
  if (!body || body.ok !== true) {
    throw new MessagingApiError(
      `Slack API ${safeUrl(url)} returned not-ok: ${body?.error ?? "unknown_error"}`,
      undefined,
      body,
    );
  }
  return body;
}

/** Strip query strings from a URL before putting it in an error message. */
function safeUrl(url: string): string {
  const q = url.indexOf("?");
  return q === -1 ? url : url.slice(0, q);
}
