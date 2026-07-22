/**
 * OAuth transport signal — popup vs full-page redirect, threaded across the
 * whole round-trip so the CALLBACK knows (server-side) which completion channel
 * to use instead of guessing at runtime from a fragile inline script.
 *
 * Flow:
 *   1. The launcher (lib/oauth-popup.ts) decides popup|redirect for the device
 *      and appends `?transport=<t>` to the OAuth-start URL — it is the only
 *      place that knows the true transport.
 *   2. The OAuth-start route persists it as this short-lived, httpOnly, Lax
 *      cookie on the SAME redirect response that already carries pfm_return /
 *      wizard_return. `SameSite=Lax` survives the top-level GET that returns
 *      from the provider (instagram.com / app.postforme.dev / …).
 *   3. The callback reads the cookie:
 *        - redirect → emit a REAL 302 to the originating surface (immune to
 *          webview inline-script deferral / CSP), origin taken from the request.
 *        - popup    → render the HTML+postMessage bridge (unchanged).
 *
 * DEFAULT IS ALWAYS POPUP. Any request that predates the cookie (mid-deploy,
 * or a flow that never stamped it) therefore keeps the exact pre-change HTML
 * bridge behaviour — this module can only ADD the redirect fast-path, never
 * silently change an existing popup connect.
 */
import type { NextResponse, NextRequest } from "next/server";

export const OAUTH_TRANSPORT_PARAM = "transport";
export const OAUTH_TRANSPORT_COOKIE = "oauth_transport";

export type OAuthTransport = "popup" | "redirect";

/** 15 min — ample for an OAuth round-trip; matches pfm_return / wizard_return. */
const MAX_AGE_SECONDS = 900;

/**
 * Normalize an untrusted transport value to the two-member union. ONLY the
 * exact literal `"redirect"` maps to redirect; everything else (null, empty,
 * wrong case, garbage) falls back to the safe `"popup"` default so a
 * malformed/absent signal can never strip the popup opener's HTML bridge.
 */
export function normalizeTransport(
  v: string | null | undefined,
): OAuthTransport {
  return v === "redirect" ? "redirect" : "popup";
}

/** Persist the transport on the OAuth-start redirect response. Lax so it
 * survives the cross-site top-level GET back from the provider. */
export function setOAuthTransportCookie(
  res: NextResponse,
  transport: OAuthTransport,
): void {
  res.cookies.set(OAUTH_TRANSPORT_COOKIE, transport, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });
}

/** Read the transport the callback should use. Defaults to popup when absent
 * or garbage (back-compatible with any pre-cookie request). */
export function readOAuthTransportCookie(req: NextRequest): OAuthTransport {
  return normalizeTransport(req.cookies.get(OAUTH_TRANSPORT_COOKIE)?.value);
}

/**
 * Build the OAuth-start path a session-expired callback should RESUME to after
 * re-auth. Threads the connect's original context — the `campaignId` it carried
 * and the `transport` it ran under — so re-login lands back on the SAME connect
 * (same campaign binding, same popup/redirect mode) instead of a bare
 * account-level restart. `campaignId` rides in the query and is re-validated for
 * ownership by the start route, so threading an unowned value is inert (no
 * IDOR). Encodes every value.
 */
export function buildOAuthResumePath(
  platform: string,
  campaignId: string | null | undefined,
  transport: OAuthTransport,
): string {
  const params = new URLSearchParams();
  if (campaignId) params.set("campaignId", campaignId);
  params.set(OAUTH_TRANSPORT_PARAM, transport);
  return `/api/oauth/${platform}?${params.toString()}`;
}
