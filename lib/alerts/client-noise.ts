/**
 * Shared, PURE helpers for automatic client-side error capture.
 *
 * Used on BOTH sides of the wire:
 *   - client (lib/client-report.ts): a cheap pre-beacon filter so obvious
 *     browser/extension noise never even leaves the browser.
 *   - server (app/api/client-errors/route.ts): the AUTHORITATIVE filter — a
 *     hostile/old client can't bypass it, so ingest re-checks here.
 *
 * No imports, no side effects, no DOM/Node globals → trivially unit-testable
 * and safe to import from a "use client" module and a server route alike.
 */

/**
 * Substrings (matched case-insensitively against name + message + stack) that
 * identify BENIGN noise, not an app bug:
 *   - ResizeObserver loop: a layout-throttle warning browsers surface as an error.
 *   - *-extension:// : errors thrown by the user's browser extensions.
 *   - "Script error." : cross-origin opaque error with zero actionable detail.
 *   - AbortError / "load failed" / nav-abort: user navigated away mid-request.
 *   - "error creating webgl context": three.js WebGLRenderer's exact throw when
 *     the device/browser can't grant a WebGL context (headless, GPU disabled/
 *     blocklisted, or an extension interfering). Un-actionable device-capability
 *     noise — surfaces as an async CLIENT_UNHANDLED_REJECTION from the landing
 *     route's react-three-fiber Brain3D. The page keeps working (the brain just
 *     doesn't paint), so there is nothing to fix in our code.
 *
 * The last group is HOST-INJECTED script noise — see INJECTED_HOST_SCRIPT_NOISE
 * below for why those two entries are not our bugs to fix.
 */
/**
 * Errors thrown by scripts the HOST BROWSER / native wrapper injects into our
 * document. They are attributed to our origin (the injected script has no file
 * of its own, so the engine reports the document URL) but not a single byte of
 * them is ours, so there is nothing in this repo to fix — the same category as
 * the `*-extension://` entries above, just injected by the page host instead of
 * an extension.
 *
 * Both entries were verified against production `SystemAlert` rows before being
 * added, and `grep` over the whole repo finds neither identifier in any source
 * file, build config, or bundled dependency:
 *
 *   - `window.webkit.messagehandlers` — an iOS/WKWebView native bridge. The
 *     recorded stack is
 *     `sendDataToNative@https://www.rippleugc.com/:1:1142` →
 *     `sendPageHideMessage@…/:1:3712`: three frames inside the HTML DOCUMENT
 *     (our own chunks all live under `/_next/static/chunks/…`). An in-app
 *     browser injects a `pagehide` bridge and it throws when `window.webkit`
 *     is absent. 7 occurrences on route "/".
 *   - `can't find variable: emptyranges` — WebKit's own built-in
 *     `modern-media-controls` script, whose stack is the frame triple
 *     `played@ / syncControl@ / handleEvent@` with NO URL at all (engine
 *     internals). Fires while a Safari user scrubs a <video>; playback is
 *     unaffected. 12 occurrences across "/posts/create" and "/campaigns/:id".
 *
 * These are matched narrowly on the exact injected identifier, not on a generic
 * substring like "webkit", so a real bug of ours that merely mentions the word
 * still reports.
 */
export const INJECTED_HOST_SCRIPT_NOISE: readonly string[] = [
  "window.webkit.messagehandlers",
  // The injected bridge's own function name — matched against the STACK, so the
  // Chromium phrasing of the same throw ("Cannot read properties of undefined
  // (reading 'messageHandlers')") is caught too.
  "sendpagehidemessage",
  "can't find variable: emptyranges",
];

export const CLIENT_NOISE_SUBSTRINGS: readonly string[] = [
  "resizeobserver loop",
  "error creating webgl context",
  "chrome-extension://",
  "moz-extension://",
  "safari-extension://",
  "safari-web-extension://",
  "webkit-masked-url://",
  "script error.",
  "the operation was aborted",
  "the user aborted a request",
  "aborterror",
  "cancelled",
  "canceled",
  "load failed",
  "networkerror when attempting to fetch resource",
  "non-error promise rejection captured",
  ...INJECTED_HOST_SCRIPT_NOISE,
];

/** True when the (name, message, stack) triple is benign browser/extension noise. */
export function isClientNoise(
  name: string | undefined,
  message: string | undefined,
  stack?: string,
): boolean {
  const haystack = `${name ?? ""}\n${message ?? ""}\n${stack ?? ""}`.toLowerCase();
  for (const needle of CLIENT_NOISE_SUBSTRINGS) {
    if (haystack.includes(needle)) return true;
  }
  return false;
}

/** True for a Next.js/webpack chunk-load failure (usually a stale deploy → white screen). */
export function isChunkLoadError(
  name: string | undefined,
  message: string | undefined,
): boolean {
  const h = `${name ?? ""} ${message ?? ""}`.toLowerCase();
  return (
    h.includes("chunkloaderror") ||
    h.includes("loading chunk") ||
    h.includes("loading css chunk") ||
    h.includes("failed to fetch dynamically imported module") ||
    h.includes("importing a module script failed")
  );
}

/**
 * Normalize a route for stable dedup + PII-safety:
 *   - drop origin + query string + hash
 *   - collapse UUIDs, long alphanumerics, and numeric ids to ":id" so the same
 *     page pattern (/posts/abc123 vs /posts/def456) dedups AND any embedded
 *     identifier is stripped before storage.
 */
export function normalizeRoute(raw: string | undefined): string {
  let path = typeof raw === "string" ? raw : "";
  if (/^[a-z]+:\/\//i.test(path)) {
    // A full URL slipped through — keep only the path portion.
    const m = path.match(/^[a-z]+:\/\/[^/]*(\/[^?#]*)/i);
    path = m ? m[1] : "/";
  }
  path = path.split("?")[0].split("#")[0];
  if (!path.startsWith("/")) path = `/${path}`;
  const segments = path.split("/").map((seg) => {
    if (!seg) return seg;
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg);
    const isLongAlnum = /^[A-Za-z0-9_-]{16,}$/.test(seg);
    const isNumeric = /^\d+$/.test(seg);
    return isUuid || isLongAlnum || isNumeric ? ":id" : seg;
  });
  const out = segments.join("/") || "/";
  return out.length > 256 ? out.slice(0, 256) : out;
}

/**
 * Reduce a volatile error message to a STABLE signature for fingerprinting, so
 * the same underlying crash dedups across users even when the message embeds
 * per-request URLs, ids, or numbers. Strips: URLs, UUIDs, long hex/alnums, and
 * bare numbers; collapses whitespace; lowercases; truncates.
 */
export function normalizeErrorSignature(message: string | undefined): string {
  let s = typeof message === "string" ? message : "";
  s = s
    .replace(/[a-z]+:\/\/[^\s"')]+/gi, "<url>")
    .replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      "<uuid>",
    )
    .replace(/\b[0-9a-f]{16,}\b/gi, "<hex>")
    .replace(/\b\d+\b/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return s.length > 160 ? s.slice(0, 160) : s;
}
