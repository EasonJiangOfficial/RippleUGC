/**
 * popupCloseOrRedirect + sessionExpiredResponse — the transport-aware keystone.
 *
 * The single most fragile hop for the entire mobile / in-app-webview population
 * was that the full-page (redirect) return depended on an INLINE `<script>`
 * running `window.location.href = …`. A webview that defers inline scripts, a
 * CSP-nonce miss, or JS-disabled stranded the tab on a blank page — "nothing
 * happens." These tests pin the fix:
 *
 *  - transport=redirect  → a REAL server 302/303 to the surface (no HTML, no
 *    inline JS), with the Location resolved against the REQUEST origin (not
 *    NEXTAUTH_URL) so a www/apex/preview host stays put.
 *  - transport=popup / absent → the existing HTML+postMessage bridge, with the
 *    postMessage targetOrigin taken from the request origin so a cross-host
 *    opener still receives it.
 *  - sessionExpiredResponse → never a bare JSON 401: redirect transport 302s to
 *    /login?callbackUrl=<start> so re-auth RESUMES the connect; popup transport
 *    renders the bridge that toasts the opener or self-navigates to
 *    ?error=session_expired.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import {
  popupCloseOrRedirect,
  sessionExpiredResponse,
} from "@/lib/oauth-callback";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

const ORIGINAL_NEXTAUTH_URL = process.env.NEXTAUTH_URL;

beforeEach(() => {
  process.env.NEXTAUTH_URL = "https://app.example.com";
});
afterEach(() => {
  process.env.NEXTAUTH_URL = ORIGINAL_NEXTAUTH_URL;
});

function makeReq(opts: { cookie?: string; url?: string } = {}): NextRequest {
  return new NextRequest(
    opts.url ?? "https://app.example.com/api/oauth/post-for-me/callback",
    {
      headers: {
        "x-nonce": "test-nonce",
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
      },
    },
  );
}

describe("popupCloseOrRedirect — transport=redirect emits a real 302 (no inline JS)", () => {
  it("returns a 303 redirect with NO HTML body when the transport cookie says redirect", async () => {
    const res = popupCloseOrRedirect(
      makeReq({ cookie: "oauth_transport=redirect" }),
      `https://app.example.com${ACCOUNTS_SURFACE_PATH}&success=instagram`,
      "instagram",
      true,
    );
    expect([302, 303, 307]).toContain(res.status);
    const loc = res.headers.get("location")!;
    expect(loc).toContain(`${ACCOUNTS_SURFACE_PATH}&success=instagram`);
    // The body must NOT be the HTML bridge — no inline script, no postMessage.
    const body = await res.text();
    expect(body).not.toContain("postMessage");
    expect(body).not.toContain("<script");
  });

  it("resolves the Location against the REQUEST origin, not NEXTAUTH_URL (host-mismatch fix)", async () => {
    // User is browsing www.example.com; NEXTAUTH_URL is the apex. The 302 must
    // keep them on www (where their Lax session cookie is scoped), not bounce
    // to the apex.
    const res = popupCloseOrRedirect(
      makeReq({
        cookie: "oauth_transport=redirect",
        url: "https://www.example.com/api/oauth/post-for-me/callback",
      }),
      `https://app.example.com${ACCOUNTS_SURFACE_PATH}&success=instagram`,
      "instagram",
      true,
    );
    const loc = res.headers.get("location")!;
    expect(loc.startsWith("https://www.example.com/")).toBe(true);
    expect(loc).toContain(`${ACCOUNTS_SURFACE_PATH}&success=instagram`);
  });

  it("carries be_* params on the redirect Location when a bound-elsewhere outcome is threaded", async () => {
    const res = popupCloseOrRedirect(
      makeReq({ cookie: "oauth_transport=redirect" }),
      "https://app.example.com/campaigns/c1?success=instagram",
      "instagram",
      true,
      [
        {
          platform: "INSTAGRAM",
          campaignId: "c1",
          campaignName: "Growth Push",
          reason: "slot_occupied",
        },
      ],
    );
    const loc = res.headers.get("location")!;
    expect(loc).toContain("be_platform=INSTAGRAM");
    expect(loc).toContain("be_reason=slot_occupied");
  });

  it("SECURITY: a protocol-relative fallback can never redirect off-origin (open-redirect defense)", async () => {
    // A crafted `//evil.com/...` (or `/\evil.com`) value fails `new URL()`
    // without a base and, resolved against the request origin, would keep our
    // protocol but jump to a foreign host. It must collapse to a same-origin
    // path instead.
    for (const evil of ["//evil.com/pwn", "/\\evil.com/pwn"]) {
      const res = popupCloseOrRedirect(
        makeReq({ cookie: "oauth_transport=redirect" }),
        evil,
        "instagram",
        false,
      );
      const loc = new URL(res.headers.get("location")!);
      expect(loc.origin).toBe("https://app.example.com");
      expect(loc.hostname).not.toBe("evil.com");
    }
  });

  it("deletes the oauth_transport cookie on the redirect response", async () => {
    const res = popupCloseOrRedirect(
      makeReq({ cookie: "oauth_transport=redirect" }),
      `https://app.example.com${ACCOUNTS_SURFACE_PATH}&error=post_for_me_failed`,
      "instagram",
      false,
    );
    // A deleted cookie is set with an empty value / maxAge 0.
    const deleted = res.cookies.get("oauth_transport");
    expect(deleted?.value === "" || deleted?.maxAge === 0).toBe(true);
  });
});

describe("popupCloseOrRedirect — transport=popup / absent keeps the HTML bridge", () => {
  it("with the cookie ABSENT, defaults to the HTML+postMessage bridge (back-compat)", async () => {
    const res = popupCloseOrRedirect(
      makeReq(),
      `https://app.example.com${ACCOUNTS_SURFACE_PATH}&success=youtube`,
      "youtube",
      true,
    );
    const body = await res.text();
    expect(body).toContain("postMessage");
    expect(body).toContain(
      '{"type":"oauth_complete","platform":"youtube","success":true,"errorReason":null}',
    );
  });

  it("with transport=popup, renders the HTML bridge (not a 302)", async () => {
    const res = popupCloseOrRedirect(
      makeReq({ cookie: "oauth_transport=popup" }),
      `https://app.example.com${ACCOUNTS_SURFACE_PATH}&success=tiktok`,
      "tiktok",
      true,
    );
    expect(res.headers.get("location")).toBeNull();
    const body = await res.text();
    expect(body).toContain("postMessage");
  });

  it("targets postMessage at the REQUEST origin so a cross-host opener still receives it", async () => {
    const res = popupCloseOrRedirect(
      makeReq({
        cookie: "oauth_transport=popup",
        url: "https://www.example.com/api/oauth/post-for-me/callback",
      }),
      `https://app.example.com${ACCOUNTS_SURFACE_PATH}&success=instagram`,
      "instagram",
      true,
    );
    const body = await res.text();
    // targetOrigin is the second arg to postMessage — must be the browsing host.
    expect(body).toContain("https://www.example.com");
  });
});

describe("sessionExpiredResponse — never a bare JSON 401", () => {
  it("redirect transport → 302 to /auth/notice?callbackUrl=<startPath> so re-auth resumes", async () => {
    const res = sessionExpiredResponse(
      makeReq({ cookie: "oauth_transport=redirect" }),
      "instagram",
      "/api/oauth/instagram?campaignId=c1&transport=redirect",
    );
    expect([302, 303, 307]).toContain(res.status);
    const loc = res.headers.get("location")!;
    // Google Safe Browsing: an OAuth callback carrying `code`/`state` must NOT
    // deposit the user on a page with a password field. /auth/notice has no
    // form; it LINKS to /login carrying the same callbackUrl, so resume works.
    expect(loc).toContain("/auth/notice");
    expect(loc).not.toContain("/login");
    expect(loc).toContain(
      `callbackUrl=${encodeURIComponent("/api/oauth/instagram?campaignId=c1&transport=redirect")}`,
    );
    // Never a JSON 401.
    expect(res.status).not.toBe(401);
  });

  it("popup transport → HTML bridge posting success:false, errorReason session_expired", async () => {
    const res = sessionExpiredResponse(
      makeReq({ cookie: "oauth_transport=popup" }),
      "tiktok",
      "/api/oauth/tiktok",
    );
    const body = await res.text();
    expect(body).toContain('"errorReason":"session_expired"');
    expect(body).toContain('"success":false');
    // opener-null branch self-navigates to a visible ?error=session_expired.
    expect(body).toContain("error=session_expired");
  });

  it("cookie ABSENT → defaults to the popup bridge (never JSON), still visible", async () => {
    const res = sessionExpiredResponse(makeReq(), "youtube", "/api/oauth/youtube");
    expect(res.headers.get("content-type")).toContain("text/html");
    const body = await res.text();
    expect(body).toContain("session_expired");
  });

  it("deletes pfm_return, wizard_return AND oauth_transport on the way out", async () => {
    const res = sessionExpiredResponse(
      makeReq({ cookie: "oauth_transport=redirect" }),
      "instagram",
      "/api/oauth/instagram",
    );
    for (const name of ["pfm_return", "wizard_return", "oauth_transport"]) {
      const c = res.cookies.get(name);
      expect(c?.value === "" || c?.maxAge === 0).toBe(true);
    }
  });
});
