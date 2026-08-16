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

/**
 * relativizeInternalCallback — reduce a `callbackUrl` to a RELATIVE in-app path.
 *
 * Google Safe Browsing flagged rippleugc.com as a "deceptive site" on the shape
 * `…?callbackUrl=https://www.rippleugc.com/…` sitting on a page with a password
 * field. A classifier cannot tell a validated same-origin absolute URL in a
 * redirect parameter from an off-site one — that pair IS the credential-
 * harvesting-kit signature. So we never EMIT an absolute callbackUrl, and we
 * rewrite any that arrives (NextAuth's own `/api/auth/signin` error redirect
 * builds one from its callback-url cookie, and old links are still in the wild).
 *
 * Read-side validation is unchanged: `safeInternalPath` still governs what is
 * honored, and still rejects every external target.
 *
 * @param raw    untrusted `callbackUrl` value; null/undefined ok
 * @param origin the request origin an absolute URL must match to be internal
 * @returns an already-safe relative path unchanged, a same-origin absolute URL
 *          reduced to path+query+hash, or `null` when there is nothing usable
 *          (external, malformed, or empty) — callers drop the param entirely,
 *          which is exactly what `safeInternalPath` already did on read.
 */
export function relativizeInternalCallback(
  raw: string | null | undefined,
  origin: string,
): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;

  // Already a safe in-app path — hand it back unchanged so callers can compare
  // by identity and know there is nothing to rewrite (no redirect loop).
  const asPath = safeInternalPath(trimmed, "");
  if (asPath) return asPath;

  // A same-origin ABSOLUTE URL — the shape to collapse.
  try {
    const parsed = new URL(trimmed);
    if (parsed.origin !== origin) return null;
    return (
      safeInternalPath(
        `${parsed.pathname}${parsed.search}${parsed.hash}`,
        "",
      ) || null
    );
  } catch {
    return null;
  }
}
