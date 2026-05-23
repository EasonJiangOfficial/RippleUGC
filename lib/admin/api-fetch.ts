/**
 * Helpers for admin client-side API calls.
 *
 * Why this exists: admin panel handlers used to do
 *
 *   try {
 *     const data = await res.json();
 *     if (!res.ok) showError(data.error);
 *     else useData(data); // <- could throw on a missing field
 *   } catch {
 *     showError("Network error");
 *   }
 *
 * Any synchronous throw inside the try block (TypeError when reading a
 * field that doesn't exist on the response, JSON parse failure on an HTML
 * error page, etc.) was caught and re-labeled as "network error", hiding
 * the real cause from the admin.
 *
 * `readAdminApiResponse` separates the network/parse step (where a real
 * "network error" can occur) from the business-logic step (where a missing
 * field is a code bug, not a connectivity issue). It also unwraps `{ error }`
 * envelopes and falls back to `res.text()` when the server returns
 * non-JSON (HTML error pages, gateway timeouts).
 */

export class AdminApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "AdminApiError";
    this.status = status;
  }
}

/**
 * Parse a Response from an admin API endpoint into a typed payload.
 *
 * - On non-2xx: throws `AdminApiError` with the server's `error` message
 *   (falling back to `res.statusText` and the raw body if parsing fails).
 * - On 2xx: returns the parsed JSON body.
 * - If the body isn't JSON at all (HTML error page, plain text), the error
 *   message includes the truncated body so the admin can see WHY the server
 *   failed instead of "Network error".
 *
 * Generic so callers can pin a response shape without `as` casts. Returns
 * `T | null` because 2xx responses with an empty body (e.g. 204 No Content)
 * legitimately have no payload — that's why every caller in this codebase
 * optional-chains the result. Forcing callers to think about the null case
 * is exactly the kind of nudge that prevents the regression this helper
 * was written to fix.
 */
export async function readAdminApiResponse<T = unknown>(
  res: Response,
): Promise<T | null> {
  const text = await res.text();
  let data: unknown = null;
  let parseError = false;

  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      parseError = true;
    }
  }

  if (!res.ok) {
    const serverMessage =
      data &&
      typeof data === "object" &&
      "error" in data &&
      typeof (data as { error: unknown }).error === "string"
        ? (data as { error: string }).error
        : null;

    const fallback = parseError
      ? // Truncate so a 10KB HTML error page doesn't blow up the UI toast.
        `${res.statusText || "Request failed"}: ${text.slice(0, 200).trim()}`
      : res.statusText || `Request failed with status ${res.status}`;

    throw new AdminApiError(serverMessage ?? fallback, res.status);
  }

  if (parseError) {
    // 2xx with un-parseable body is almost certainly a server bug, but we
    // surface it explicitly instead of silently returning null.
    throw new AdminApiError(
      `Unexpected response body: ${text.slice(0, 200).trim()}`,
      res.status,
    );
  }

  // `data` is null when the body was empty (e.g. 204) — keep that explicit
  // rather than coercing to `T`. Callers must optional-chain.
  return (data as T | null) ?? null;
}

/**
 * Convert any unknown error (thrown from fetch + readAdminApiResponse) into
 * a user-facing message suitable for the admin status banner.
 *
 * - `TypeError` is what `fetch()` throws on a real connectivity failure
 *   (DNS, offline, CORS preflight reject). That's the ONLY case where
 *   "Network error" is accurate.
 * - `AdminApiError` already has a structured message from the server.
 * - Anything else is shown verbatim — TypeErrors from buggy field access
 *   in callers ("Cannot read property 'username' of undefined") used to
 *   be swallowed and become "Network error"; now they get reported.
 */
// Known browser strings for the TypeError that `fetch()` throws when the
// request never reaches the server (DNS, offline, CORS preflight reject).
// Anchored phrases — we deliberately don't match bare "fetch" or "network"
// because programmer-error TypeErrors like "fetch is not a function" or
// "Cannot read properties of undefined (reading 'network')" must NOT be
// re-labeled as connectivity issues.
const FETCH_NETWORK_ERROR_PATTERNS: readonly RegExp[] = [
  /^Failed to fetch$/i, // Chrome / Edge
  /^Load failed$/i, // Safari
  /^NetworkError when attempting to fetch resource/i, // Firefox
  /^The Internet connection appears to be offline/i, // Safari (offline)
  /^The network connection was lost/i, // iOS Safari
];

export function describeAdminApiError(err: unknown): string {
  if (err instanceof AdminApiError) return err.message;
  if (
    err instanceof TypeError &&
    FETCH_NETWORK_ERROR_PATTERNS.some((re) => re.test(err.message))
  ) {
    return "Network error — couldn't reach the server. Check your connection.";
  }
  if (err instanceof Error) return err.message;
  return String(err);
}
