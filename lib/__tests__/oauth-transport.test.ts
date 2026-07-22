/**
 * oauth-transport — the single source of truth for the popup-vs-full-page
 * transport signal threaded across the OAuth round-trip.
 *
 * The launcher (client) decides popup|redirect and stamps `?transport=` on the
 * OAuth-start URL; the start route persists it as a Lax cookie; the callback
 * reads the cookie to decide whether to render the popup HTML bridge or emit a
 * real server-side 302 to the originating surface. These tests pin the module's
 * contract: default is ALWAYS popup (back-compatible with any pre-cookie
 * request), the cookie is httpOnly + Lax (survives the cross-site OAuth bounce)
 * and short-lived.
 */
import { describe, it, expect } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import {
  OAUTH_TRANSPORT_PARAM,
  OAUTH_TRANSPORT_COOKIE,
  normalizeTransport,
  setOAuthTransportCookie,
  readOAuthTransportCookie,
  buildOAuthResumePath,
} from "@/lib/oauth-transport";

describe("oauth-transport constants", () => {
  it("exposes the stable param + cookie names", () => {
    expect(OAUTH_TRANSPORT_PARAM).toBe("transport");
    expect(OAUTH_TRANSPORT_COOKIE).toBe("oauth_transport");
  });
});

describe("normalizeTransport", () => {
  it("maps 'redirect' to redirect", () => {
    expect(normalizeTransport("redirect")).toBe("redirect");
  });
  it("maps 'popup' to popup", () => {
    expect(normalizeTransport("popup")).toBe("popup");
  });
  it("defaults ANYTHING else to popup (null / undefined / garbage / empty)", () => {
    expect(normalizeTransport(null)).toBe("popup");
    expect(normalizeTransport(undefined)).toBe("popup");
    expect(normalizeTransport("")).toBe("popup");
    expect(normalizeTransport("REDIRECT")).toBe("popup"); // case-sensitive by design
    expect(normalizeTransport("nonsense")).toBe("popup");
  });
});

describe("setOAuthTransportCookie", () => {
  it("sets a Lax, httpOnly, path-/ cookie that survives the cross-site bounce", () => {
    const res = NextResponse.next();
    setOAuthTransportCookie(res, "redirect");
    const c = res.cookies.get(OAUTH_TRANSPORT_COOKIE);
    expect(c?.value).toBe("redirect");
    expect(c?.httpOnly).toBe(true);
    expect(c?.sameSite).toBe("lax");
    expect(c?.path).toBe("/");
    expect(typeof c?.maxAge).toBe("number");
    expect(c!.maxAge!).toBeGreaterThan(0);
  });

  it("round-trips 'popup' too", () => {
    const res = NextResponse.next();
    setOAuthTransportCookie(res, "popup");
    expect(res.cookies.get(OAUTH_TRANSPORT_COOKIE)?.value).toBe("popup");
  });
});

describe("readOAuthTransportCookie", () => {
  function reqWithCookie(cookie?: string): NextRequest {
    return new NextRequest("https://app.example.com/api/oauth/instagram/callback", {
      headers: cookie ? { cookie } : {},
    });
  }

  it("reads 'redirect' from the cookie", () => {
    expect(readOAuthTransportCookie(reqWithCookie("oauth_transport=redirect"))).toBe(
      "redirect",
    );
  });

  it("reads 'popup' from the cookie", () => {
    expect(readOAuthTransportCookie(reqWithCookie("oauth_transport=popup"))).toBe(
      "popup",
    );
  });

  it("defaults to popup when the cookie is ABSENT (back-compat)", () => {
    expect(readOAuthTransportCookie(reqWithCookie())).toBe("popup");
  });

  it("defaults to popup on a garbage cookie value", () => {
    expect(readOAuthTransportCookie(reqWithCookie("oauth_transport=xyz"))).toBe(
      "popup",
    );
  });
});

describe("buildOAuthResumePath", () => {
  it("threads campaignId + transport so re-auth resumes the SAME connect", () => {
    expect(buildOAuthResumePath("instagram", "camp_1", "redirect")).toBe(
      "/api/oauth/instagram?campaignId=camp_1&transport=redirect",
    );
  });

  it("omits campaignId when absent, still carries transport", () => {
    expect(buildOAuthResumePath("tiktok", null, "popup")).toBe(
      "/api/oauth/tiktok?transport=popup",
    );
  });

  it("URL-encodes a campaignId", () => {
    expect(buildOAuthResumePath("youtube", "a b/c", "redirect")).toBe(
      "/api/oauth/youtube?campaignId=a+b%2Fc&transport=redirect",
    );
  });
});
