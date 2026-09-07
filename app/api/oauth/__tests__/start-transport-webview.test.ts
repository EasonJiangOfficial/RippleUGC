/**
 * OAuth-start routes — transport-cookie stamping + in-app-webview interstitial.
 *
 * The launcher stamps `?transport=` on the start URL; the start route must
 * persist it to the `oauth_transport` cookie on the SAME redirect that already
 * carries pfm_return / wizard_return, so the callback can emit a real 302
 * (redirect) vs the HTML bridge (popup). Absent ⇒ popup (back-compat).
 *
 * A known in-app webview (Instagram / TikTok / Facebook) must be intercepted
 * with the "open in your browser" interstitial BEFORE the provider redirect,
 * with a `webview_ack=1` escape hatch so a permitting webview is never
 * hard-blocked. Real handlers, mocked deps.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockRequireProUser = vi.fn();
vi.mock("@/lib/plan", () => ({
  requireSoftwareFeatureUser: () => mockRequireProUser(),
}));

const mockCampaignFindFirst = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findFirst: (...a: unknown[]) => mockCampaignFindFirst(...a) },
  },
}));

const mockResolveProvider = vi.fn();
const mockGetProvider = vi.fn();
vi.mock("@/lib/providers/registry", () => ({
  resolveProviderForNewConnection: (...a: unknown[]) => mockResolveProvider(...a),
  getProvider: (...a: unknown[]) => mockGetProvider(...a),
  // The Facebook route reads this directly (it hardcodes POST_FOR_ME and so
  // never calls resolveProviderForNewConnection). PFM here keeps every
  // assertion in this file about the PFM path meaning exactly what it did.
  resolveNonAdminProvider: () => "POST_FOR_ME",
}));

const mockSetPendingAttach = vi.fn();
vi.mock("@/lib/oauth-pfm-pending-attach", () => ({
  setPfmPendingAttach: (...a: unknown[]) => mockSetPendingAttach(...a),
}));

const mockStoreOAuthNonce = vi.fn();
vi.mock("@/lib/oauth-state", () => ({
  storeOAuthNonce: (...a: unknown[]) => mockStoreOAuthNonce(...a),
}));

vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");
vi.stubEnv("GOOGLE_CLIENT_ID", "gid");
vi.stubEnv("TIKTOK_CLIENT_KEY", "tk");

import { GET as igGET } from "@/app/api/oauth/instagram/route";
import { GET as ttGET } from "@/app/api/oauth/tiktok/route";
import { GET as ytGET } from "@/app/api/oauth/youtube/route";
import { GET as fbGET } from "@/app/api/oauth/facebook/route";
import { GET as gdGET } from "@/app/api/oauth/google-drive/route";

const INSTAGRAM_WEBVIEW =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Mobile/15E148 Instagram 331.0.0.0";
const IOS_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Version/17.4 Mobile/15E148 Safari/604.1";

function makeReq(
  path: string,
  params: Record<string, string>,
  headers?: Record<string, string>,
): NextRequest {
  const url = new URL(`https://app.example.com${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return new NextRequest(url.toString(), { headers: headers ?? {} });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({
    session: { user: { id: "u1", email: "u1@x.com", adminRole: "REVIEWER" } },
    userId: "u1",
    error: null,
  });
  mockRequireProUser.mockResolvedValue({ userId: "u1", error: null });
  mockGetProvider.mockResolvedValue({
    buildAuthRedirectUrl: vi.fn().mockResolvedValue("https://provider.example/auth"),
  });
  mockResolveProvider.mockReturnValue("POST_FOR_ME");
  mockCampaignFindFirst.mockResolvedValue(null);
});

describe("transport cookie stamping — PFM path", () => {
  it("stamps oauth_transport=redirect from the query on the IG PFM redirect", async () => {
    const res = await igGET(
      makeReq("/api/oauth/instagram", {
        pfm_confirm_account: "1",
        transport: "redirect",
      }),
    );
    expect(res.cookies.get("oauth_transport")?.value).toBe("redirect");
  });

  it("defaults oauth_transport to popup when the query param is absent", async () => {
    const res = await igGET(
      makeReq("/api/oauth/instagram", { pfm_confirm_account: "1" }),
    );
    expect(res.cookies.get("oauth_transport")?.value).toBe("popup");
  });

  it("stamps oauth_transport on the TikTok PFM redirect", async () => {
    const res = await ttGET(
      makeReq("/api/oauth/tiktok", {
        pfm_confirm_account: "1",
        transport: "redirect",
      }),
    );
    expect(res.cookies.get("oauth_transport")?.value).toBe("redirect");
  });

  it("stamps oauth_transport on the Facebook (always-PFM) redirect", async () => {
    const res = await fbGET(
      makeReq("/api/oauth/facebook", { transport: "redirect" }),
    );
    expect(res.cookies.get("oauth_transport")?.value).toBe("redirect");
  });

  it("stamps oauth_transport on the YouTube PFM redirect", async () => {
    const res = await ytGET(
      makeReq("/api/oauth/youtube", {
        pfm_confirm_account: "1",
        transport: "redirect",
      }),
    );
    expect(res.cookies.get("oauth_transport")?.value).toBe("redirect");
  });
});

describe("transport cookie stamping — DIRECT (reviewer) path", () => {
  it("stamps oauth_transport on the TikTok DIRECT redirect", async () => {
    mockResolveProvider.mockReturnValue("TIKTOK_DIRECT");
    const res = await ttGET(
      makeReq("/api/oauth/tiktok", { transport: "redirect" }),
    );
    expect(res.cookies.get("oauth_transport")?.value).toBe("redirect");
  });

  it("stamps oauth_transport on the YouTube DIRECT (Google) redirect", async () => {
    mockResolveProvider.mockReturnValue("YOUTUBE_DIRECT");
    const res = await ytGET(
      makeReq("/api/oauth/youtube", { transport: "popup" }),
    );
    expect(res.cookies.get("oauth_transport")?.value).toBe("popup");
    // Still a real Google redirect (not the interstitial).
    expect(res.headers.get("location")).toContain("accounts.google.com");
  });

  it("stamps oauth_transport on the Google-Drive redirect", async () => {
    const res = await gdGET(
      makeReq("/api/oauth/google-drive", {
        campaignId: "c1",
        transport: "redirect",
      }),
    );
    expect(res.cookies.get("oauth_transport")?.value).toBe("redirect");
  });
});

describe("in-app webview interstitial", () => {
  it("intercepts an Instagram in-app webview with the open-in-browser page (no provider redirect)", async () => {
    const res = await igGET(
      makeReq(
        "/api/oauth/instagram",
        { pfm_confirm_account: "1", transport: "redirect" },
        { "user-agent": INSTAGRAM_WEBVIEW },
      ),
    );
    expect(res.headers.get("location")).toBeNull();
    const body = await res.text();
    expect(body.toLowerCase()).toContain("browser");
    expect(body).toContain("webview_ack=1");
  });

  it("proceeds past the interstitial once webview_ack=1 is set (escape hatch)", async () => {
    const res = await igGET(
      makeReq(
        "/api/oauth/instagram",
        { pfm_confirm_account: "1", transport: "redirect", webview_ack: "1" },
        { "user-agent": INSTAGRAM_WEBVIEW },
      ),
    );
    // Now it does the real provider redirect and stamps the transport cookie.
    expect(res.headers.get("location")).toBe("https://provider.example/auth");
    expect(res.cookies.get("oauth_transport")?.value).toBe("redirect");
  });

  it("does NOT intercept a real mobile browser (iOS Safari)", async () => {
    const res = await igGET(
      makeReq(
        "/api/oauth/instagram",
        { pfm_confirm_account: "1", transport: "redirect" },
        { "user-agent": IOS_SAFARI },
      ),
    );
    expect(res.headers.get("location")).toBe("https://provider.example/auth");
  });
});
