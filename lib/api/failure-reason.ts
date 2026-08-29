/**
 * apiFailure — turn a failed `fetch` into something a human can act on.
 *
 * WHY THIS EXISTS (production bug, 2026-08 — the Drive auto-post toggle)
 *   `components/posts/DriveAutoPostSettings.tsx` used to do:
 *
 *     if (!res.ok) throw new Error("Failed to update");
 *     ...
 *     } catch { toast.error("Failed to update status."); }
 *
 *   That catch swallowed the status code, the response body AND the thrown
 *   error. A 403 from the plan gate, a 400 refusing to activate a folder-less
 *   watch row, a 404 on a deleted campaign and a dropped Wi-Fi connection all
 *   produced the SAME six words. A real user hit it, screenshotted it, and
 *   neither they nor the owner could tell which of the ten refusal paths fired
 *   — there was nothing in the toast, nothing in the console, nothing.
 *
 * WHAT THIS GIVES YOU
 *   One classifier the whole client can share, so a caller can (a) show the
 *   SERVER'S OWN reason instead of inventing one, (b) branch on a coarse kind
 *   when the copy has to differ, and (c) log a single structured line that
 *   identifies the failure from a screenshot alone.
 *
 * The status→kind mapping is deliberately coarse: it is the four classes a
 * user can actually DO something different about (sign in again / upgrade /
 * reload / retry), plus "the server refused on purpose" and "we never reached
 * the server". Anything finer belongs in the server's own `error` string,
 * which is surfaced verbatim whenever there is one.
 *
 * Pure and dependency-free — no React, no Tailwind class literals (this file
 * is under lib/, which the Tailwind v3 `content` globs do NOT scan).
 */

/**
 * The coarse class of a failed request — the axis the USER can act on.
 *
 *  - `unauthenticated` — 401. Signed out / session expired. Sign in again.
 *  - `not-entitled`    — 402/403. The server understood and said "not for you"
 *                        (plan gate, read-only View-as session, role wall).
 *  - `not-found`       — 404/410. The thing is gone, or was never yours. The
 *                        on-screen state is stale; reload.
 *  - `refused`         — any other 4xx (400/409/422/...). The server VALIDATED
 *                        the request and rejected it. Its `error` string is
 *                        the real explanation and must be shown.
 *  - `server`          — 5xx. Our fault, and retryable.
 *  - `network`         — the request never produced a response at all (offline,
 *                        DNS, CORS, aborted). No status exists.
 */
export type ApiFailureKind =
  | "unauthenticated"
  | "not-entitled"
  | "not-found"
  | "refused"
  | "server"
  | "network";

/** A failed request, reduced to everything a caller needs to report it. */
export interface ApiFailure {
  readonly kind: ApiFailureKind;
  /** HTTP status, or `null` when the request never reached the server. */
  readonly status: number | null;
  /**
   * Machine-readable tag the server attached — `{ code }` when it sent one,
   * otherwise an `{ error }` string that was a bare token rather than a
   * sentence (`"Forbidden"`, `"resources_hidden"`). Branch on this; never
   * render it. See `looksLikeErrorCode`.
   */
  readonly code: string | null;
  /**
   * The reason to SHOW. The server's own message whenever it sent one that we
   * could read; otherwise a kind-specific sentence. Never empty, and never the
   * caller's unqualified "it failed".
   */
  readonly reason: string;
  /** True when `reason` came from the server rather than from the fallback table. */
  readonly fromServer: boolean;
  /** Extra context for the console/log only — never shown to the user. */
  readonly detail: string | null;
}

/**
 * What to say when the server gave us NOTHING readable. Each one still tells
 * the user which of the four "what do I do now" buckets they are in, which is
 * strictly more than a bare "failed" ever did.
 */
const KIND_FALLBACK: Record<ApiFailureKind, string> = {
  unauthenticated: "your session has expired, sign in again and retry",
  "not-entitled": "your plan or role does not allow this",
  "not-found": "it no longer exists, reload the page and try again",
  refused: "the server refused the change but gave no reason",
  server: "something broke on our end, try again in a moment",
  network: "could not reach the server, check your connection and retry",
};

/** Map an HTTP status onto the coarse, user-actionable class. */
export function classifyApiStatus(status: number): ApiFailureKind {
  if (status === 401) return "unauthenticated";
  if (status === 402 || status === 403) return "not-entitled";
  if (status === 404 || status === 410) return "not-found";
  if (status >= 500) return "server";
  return "refused";
}

/**
 * Pull a human-readable sentence out of whatever an API error body happens to
 * be. Handles every shape this codebase actually returns:
 *
 *   { error: "No Drive watch folder configured for this campaign" }
 *   { error: "Invalid input", details: { fieldErrors: { folderId: ["..."] } } }
 *   { error: "Drive folder validation failed", fieldErrors: { readyFolderId: { message } } }
 *   { error: { folderId: ["Invalid Drive folder id"] } }   // legacy flatten
 *   { message: "..." }                                     // upstream/proxy
 *
 * Field-level detail is APPENDED to the headline rather than replacing it: the
 * headline says what class of refusal it was, the field says which field.
 * Returns null when there is nothing readable at all.
 */
export function messageFromErrorPayload(payload: unknown): string | null {
  if (typeof payload === "string") {
    const trimmed = payload.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof payload !== "object" || payload === null) return null;
  const body = payload as Record<string, unknown>;

  const headline =
    firstString(body.error) ?? firstString(body.message) ?? null;

  const field =
    firstFieldMessage(body.fieldErrors) ??
    firstFieldMessage(readPath(body, ["details", "fieldErrors"])) ??
    firstFieldMessage(readPath(body, ["details", "formErrors"])) ??
    firstFieldMessage(body.error) ??
    null;

  if (headline && field && !headline.includes(field)) return `${headline} (${field})`;
  return headline ?? field;
}

/** A string, or the first string inside a string[] — else null. */
function firstString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = firstString(entry);
      if (found) return found;
    }
  }
  return null;
}

/**
 * The first readable message inside a field-error map. Covers zod's
 * `{ field: ["msg"] }` flatten AND this repo's `{ field: { code, message } }`
 * folder-validation shape.
 */
function firstFieldMessage(value: unknown): string | null {
  if (Array.isArray(value)) return firstString(value);
  if (typeof value !== "object" || value === null) return null;
  for (const entry of Object.values(value as Record<string, unknown>)) {
    const direct = firstString(entry);
    if (direct) return direct;
    if (typeof entry === "object" && entry !== null) {
      const nested = firstString((entry as Record<string, unknown>).message);
      if (nested) return nested;
    }
  }
  return null;
}

function readPath(body: Record<string, unknown>, path: string[]): unknown {
  let cursor: unknown = body;
  for (const key of path) {
    if (typeof cursor !== "object" || cursor === null) return undefined;
    cursor = (cursor as Record<string, unknown>)[key];
  }
  return cursor;
}

/**
 * A machine token rather than a sentence a reader can act on.
 *
 * ── Why this exists (owner report, 2026-08-29) ─────────────────────────────
 * An editor opened /editor/resources and read a red box saying, in full:
 *
 *     Forbidden                                        [ Try again ]
 *
 * `reason` is documented above as "the reason to SHOW", and every caller
 * treats it that way — so the moment a route answers `{ error: "Forbidden" }`
 * (or `{ error: "resources_hidden" }`, or any other tag), this module was
 * handing an internal token straight to a user as if it were copy. The page
 * that reported it had already special-cased ONE such code by hand, and the
 * next code walked through the same hole, which is what makes this a CLASS
 * rather than a bug.
 *
 * Two shapes, deliberately crude: no whitespace at all ("Forbidden",
 * "Unauthorized", "NotFound") or snake_case ("resources_hidden",
 * "folder_not_selected"). A false positive costs a slightly less specific
 * sentence; a false negative leaks internals to a user. The token itself is
 * NOT thrown away — it moves to `code`, where machine-readable tags belong and
 * where a caller that branches on it (the `*_hidden` page state) still finds it.
 */
export function looksLikeErrorCode(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length === 0 || !/\s/.test(trimmed) || /_/.test(trimmed);
}

/**
 * Classify a non-ok `Response`, reading its body for the server's own reason.
 *
 * NEVER throws: an empty body, an HTML error page, or a body that was already
 * consumed all degrade to the kind-specific fallback with the status attached.
 * (Next.js returns a bodyless/HTML 500 for an uncaught route throw, and a blind
 * `res.json()` on that is exactly how this class of bug hides itself.)
 */
export async function readApiFailure(res: Response): Promise<ApiFailure> {
  const kind = classifyApiStatus(res.status);
  let payload: unknown;
  let detail: string | null = null;
  try {
    const text = await res.text();
    detail = text.length > 0 ? text.slice(0, 500) : null;
    payload = text.length > 0 ? JSON.parse(text) : undefined;
  } catch {
    payload = undefined;
  }
  const raw = messageFromErrorPayload(payload);
  // A machine token is a `code`, never a `reason` — see `looksLikeErrorCode`.
  const token = raw !== null && looksLikeErrorCode(raw) ? raw.trim() : null;
  const reason = token === null ? raw : null;
  const code =
    firstString((payload as { code?: unknown } | undefined)?.code) ?? token;
  return {
    kind,
    status: res.status,
    code,
    reason: reason ?? KIND_FALLBACK[kind],
    fromServer: reason !== null,
    detail,
  };
}

/**
 * Classify a THROWN fetch error — the "we never got a response" case. A
 * `fetch` only rejects for a transport-level problem, so this is always the
 * `network` kind; the thrown message is kept as log-only detail because
 * "TypeError: Failed to fetch" means nothing to a user.
 */
export function networkApiFailure(err: unknown): ApiFailure {
  return {
    kind: "network",
    status: null,
    code: null,
    reason: KIND_FALLBACK.network,
    fromServer: false,
    detail: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
  };
}

/**
 * The toast text. `action` is what the user was trying to do, in the past
 * tense and without a trailing period — e.g. "Couldn't resume auto-post".
 *
 * The HTTP status is ALWAYS appended when there is one. It is noise-free (four
 * characters) and it turns a support screenshot into a diagnosis: the whole
 * reason this bug survived is that the screenshot contained no status at all.
 */
export function apiFailureToast(action: string, failure: ApiFailure): string {
  const suffix = failure.status === null ? "" : ` (HTTP ${failure.status})`;
  return `${action}: ${failure.reason}${suffix}`;
}

/**
 * One structured console line. Includes the raw body slice, which the toast
 * deliberately does not, so the browser console can identify WHICH refusal
 * path fired even when the server's message is generic.
 */
export function describeApiFailure(scope: string, failure: ApiFailure): string {
  const parts = [
    `kind=${failure.kind}`,
    `status=${failure.status ?? "none"}`,
    `code=${failure.code ?? "none"}`,
    `reason=${JSON.stringify(failure.reason)}`,
  ];
  if (failure.detail) parts.push(`body=${JSON.stringify(failure.detail)}`);
  return `[${scope}] request failed — ${parts.join(" ")}`;
}
