/**
 * safeInternalPath — collapse an untrusted redirect/callback value down to a
 * same-origin, in-app path (or a caller-supplied fallback).
 *
 * It blocks the open-redirect classes the naive
 * `startsWith("/") && !startsWith("//")` guard misses:
 *   - protocol-relative     "//evil.com"
 *   - backslash-normalized  "/\\evil.com"  (the URL parser rewrites this to
 *                           https://evil.com/, so router.push would leave-site)
 *   - absolute / scheme     "https://evil.com", "javascript:alert(1)"
 *   - userinfo host         "/a@evil.com"
 *   - raw OR percent-encoded control chars (tab/newline: "/\t/evil.com",
 *                           "/%09/evil.com")
 * A belt-and-suspenders URL-origin check backs the string rules up: anything
 * that reparents the origin (or fails to parse) resolves to the fallback.
 *
 * Modeled on lib/oauth-pfm-return.ts `safePfmReturnUrl`, hardened with the
 * decode-control-char and URL-origin checks that helper lacks.
 *
 * @param raw      untrusted candidate (query param, cookie, window.location); null/undefined ok
 * @param fallback path returned when `raw` is not a safe same-origin in-app path
 * @returns the trimmed candidate iff safe, otherwise `fallback`
 */

// Control chars U+0000..U+001F plus DEL (U+007F). Built via RegExp so only
// ASCII escapes live in the source — no literal control byte.
const CONTROL_CHARS = new RegExp("[\\u0000-\\u001f\\u007f]");

export function safeInternalPath(
  raw: string | null | undefined,
  fallback: string,
): string {
  const trimmed = (raw ?? "").trim();

  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    trimmed.includes("://") ||
    trimmed.includes("@") ||
    CONTROL_CHARS.test(trimmed)
  ) {
    return fallback;
  }

  // Percent-encoded control chars (e.g. "/%09/evil.com" decodes to a tab) slip
  // past the raw checks above; decode and re-test. A malformed encoding
  // (decodeURIComponent throws) is rejected too.
  try {
    if (CONTROL_CHARS.test(decodeURIComponent(trimmed))) {
      return fallback;
    }
  } catch {
    return fallback;
  }

  // Belt-and-suspenders: a genuine in-app path resolves back to the sentinel
  // origin. Anything that reparents the origin (or throws) is not internal.
  try {
    if (
      new URL(trimmed, "http://internal.invalid").origin !==
      "http://internal.invalid"
    ) {
      return fallback;
    }
  } catch {
    return fallback;
  }

  return trimmed;
}
