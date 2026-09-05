/**
 * tenancy-and-security-04 — GET /api/oauth/instagram/debug is completely
 * unauthenticated and discloses deployment config.
 *
 * The route has no session check, no admin check and no feature flag
 * (app/api/oauth/instagram/debug/route.ts:22). It is not a `/callback`, so the
 * crawler bail at middleware.ts:98-152 — which 404s a code-less callback with a
 * bare 9-byte text/plain body — does not cover it, and `/api/oauth` is 404'd
 * only for the bare path. The docblock's "No secrets are returned" is true of
 * the app SECRET and false of the deployment configuration: it returns
 * NEXTAUTH_URL verbatim, whether INSTAGRAM_APP_ID is set, whether its format is
 * valid, its first four characters, the exact redirect_uri, and the full
 * constructed Meta authorize URL.
 *
 * This is the same `/api/oauth/*` path family Safe Browsing sampled when it
 * flagged the deployment (memory: safe-browsing-oauth-deceptive-pages), and it
 * is the one route in that family that answers 200 with a body to a stranger.
 *
 * Measured on lane `tenancy_and_security` (WORKER_ROLES none), no cookies:
 *   $ curl -sS -o - -w '%{http_code} %{content_type}' \
 *       http://localhost:3104/api/oauth/instagram/debug
 *   200 application/json
 *   {"env":{"INSTAGRAM_APP_ID_present":false,…,"NEXTAUTH_URL":"http://localhost:3104",
 *    "NEXTAUTH_URL_has_trailing_slash":false},
 *    "generated":{"redirect_uri_sent_to_meta":"http://localhost:3104/api/oauth/instagram/callback",…}}
 *   …while all eight real callbacks answer `404 text/plain` with 9 bytes.
 *
 * Expected for launch: 404 (matching its siblings) or an admin gate.
 * RED at v2/qa HEAD.
 */
import { describe, it, expect } from "vitest";

const route = await import("@/app/api/oauth/instagram/debug/route");

describe("tenancy-and-security-04: the Instagram OAuth debug route must not answer a stranger", () => {
  it("does not return 200 with deployment config to an unauthenticated caller", async () => {
    const res = await route.GET();
    expect(res.status).not.toBe(200);
  });

  it("never discloses NEXTAUTH_URL or the constructed authorize URL", async () => {
    process.env.NEXTAUTH_URL = "https://www.rippleugc.com";
    const res = await route.GET();
    const body = await res.text();
    expect(body).not.toContain("www.rippleugc.com");
    expect(body).not.toContain("instagram.com/oauth/authorize");
  });
});
