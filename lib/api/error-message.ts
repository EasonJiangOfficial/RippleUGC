/**
 * apiErrorMessage — turn ANY error envelope this app's API routes emit into
 * one human sentence, without ever throwing.
 *
 * ── Why this exists (production bug, 2026-08-09) ────────────────────────────
 * `.rac` reported "I tried scheduling a post and it won't allow me to
 * schedule/post it" with a screenshot of the "Something went wrong" card on
 * /posts/create. The chain was:
 *
 *   1. `PATCH /api/posts/[id]` rejected the body and answered, as ~40 routes
 *      in this repo do, with a ZOD FLATTEN:
 *        `{ error: { youtubeSettings: ["String must contain at least 1 …"] } }`
 *      — `error` is an OBJECT, not a string.
 *   2. The composer read it as `safeJson<{ error?: string }>` — a TYPE THAT
 *      LIES, since TypeScript cannot check a wire shape — and passed the
 *      object straight to `toast.error(...)`.
 *   3. `components/ui/Toast.tsx` renders `{toast.message}` as a React child.
 *      React threw *"Objects are not valid as a React child"* during render,
 *      and because `ToastWrapper` is mounted by `AppLayout` (inside the ROOT
 *      layout, a sibling of the routed `children`), that throw skipped every
 *      route/segment boundary and took the WHOLE APP down.
 *
 * So a rejected form field became a white error card. This module is the
 * shared, pure answer to "what should I show the user?" — call it at the fetch
 * site so the user reads the real reason ("Title is required") instead of a
 * generic fallback, and never hands a non-string to the toast layer.
 *
 * `lib/toast-context.tsx` also uses {@link errorValueToMessage} as a
 * LAST-RESORT runtime coercion, so a call site that forgets this helper
 * degrades to a readable toast instead of a crash. Both layers, deliberately:
 * this one produces a GOOD message, that one guarantees a SAFE one.
 *
 * Pure — no DOM, no fetch, no React. Safe on both sides of the wire.
 */

/** Hard cap so a pathological payload can't paint a wall of text. */
export const API_ERROR_MESSAGE_MAX = 300;

function clean(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > API_ERROR_MESSAGE_MAX
    ? `${trimmed.slice(0, API_ERROR_MESSAGE_MAX - 1)}…`
    : trimmed;
}

function joinStrings(values: readonly unknown[]): string | null {
  const parts: string[] = [];
  for (const v of values) {
    if (typeof v === "string" && v.trim()) parts.push(v.trim());
  }
  return parts.length > 0 ? clean(parts.join(" ")) : null;
}

/**
 * The message inside an `error` VALUE, or null when there is nothing legible.
 *
 * Understands every shape the routes here actually emit:
 *   - `"Campaign not found"`                       → itself
 *   - `["Title is required"]`                      → joined
 *   - `{ title: ["Required"], privacy: [...] }`    → `.flatten().fieldErrors`
 *   - `{ formErrors: [...], fieldErrors: {...} }`  → a full `.flatten()`
 *
 * Anything else (a number, a nested object, null) → null, so the caller's
 * fallback wins rather than "[object Object]" reaching a user.
 */
export function errorValueToMessage(value: unknown): string | null {
  if (typeof value === "string") return clean(value);
  if (Array.isArray(value)) return joinStrings(value);
  if (!value || typeof value !== "object") return null;

  const record = value as Record<string, unknown>;

  // A full `zodError.flatten()`: { formErrors: string[], fieldErrors: {...} }.
  if ("formErrors" in record || "fieldErrors" in record) {
    const form = Array.isArray(record.formErrors)
      ? joinStrings(record.formErrors)
      : null;
    if (form) return form;
    return errorValueToMessage(record.fieldErrors);
  }

  // `.flatten().fieldErrors`: { field: string[] }. Field names are internal
  // wire keys ("youtubeSettings"), so show the MESSAGES, not the keys.
  const collected: string[] = [];
  for (const entry of Object.values(record)) {
    const part = errorValueToMessage(entry);
    if (part) collected.push(part);
  }
  return collected.length > 0 ? clean(collected.join(" ")) : null;
}

/**
 * The message for a parsed JSON error BODY, or `fallback`.
 *
 * `body` is deliberately `unknown`: it is whatever `safeJson` returned, which
 * may be null (empty/non-JSON body), an envelope, or something unexpected.
 * Never throws, and NEVER returns a non-string — that is the whole point.
 */
export function apiErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    const fromError = errorValueToMessage(record.error);
    if (fromError) return fromError;
    const fromMessage = errorValueToMessage(record.message);
    if (fromMessage) return fromMessage;
  }
  return fallback;
}
