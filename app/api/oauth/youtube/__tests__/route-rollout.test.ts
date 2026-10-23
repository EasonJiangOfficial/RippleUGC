/**
 * GET /api/oauth/youtube — where a creator's YouTube connect goes, per
 * YOUTUBE_DIRECT_ROLLOUT. The REAL handler; only its collaborators are stubbed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  storeOAuthNonce: vi.fn(),
  interstitial: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mocks.requireSession() }));
vi.mock("@/lib/prisma", () => ({ prisma: { campaign: { findFirst: async () => null } } }));
vi.mock("@/lib/oauth-state", () => ({ storeOAuthNonce: (...a: unknown[]) => mocks.storeOAuthNonce(...a) }));
vi.mock("@/lib/oauth-connect-start", () => ({ recordConnectStart: async () => {} }));
vi.mock("@/lib/oauth-pfm-pending-attach", () => ({ setPfmPendingAttach: async () => {} }));
vi.mock("@/lib/oauth-pfm-return", async () => {
  const actual = await vi.importActual<typeof import("@/lib/oauth-pfm-return")>("@/lib/oauth-pfm-return");
  return {
    ...actual,
    pfmAccountChoiceInterstitial: (...a: unknown[]) => mocks.interstitial(...a),
  };
});

import { GET } from "@/app/api/oauth/youtube/route";

const req = () => new NextRequest("https://app.example.com/api/oauth/youtube");

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");
  vi.stubEnv("GOOGLE_CLIENT_ID", "ripple-client");
  mocks.requireSession.mockResolvedValue({
    session: { user: { id: "user-1", email: null, adminRole: "USER" } },
    userId: "user-1",
    error: null,
  });
  mocks.interstitial.mockReturnValue(NextResponse.json({ interstitial: true }));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("YouTube connect routing", () => {
  it("off: a creator still goes to the Post for Me account-choice step", async () => {
    const res = await GET(req());
    expect(await res.json()).toEqual({ interstitial: true });
    expect(mocks.storeOAuthNonce).not.toHaveBeenCalled();
  });

  it.each(["quota", "all"])("%s: a creator goes straight to Ripple's own Google consent", async (mode) => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", mode);
    const res = await GET(req());
    expect(mocks.interstitial).not.toHaveBeenCalled();
    expect(mocks.storeOAuthNonce).toHaveBeenCalledTimes(1);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.origin + loc.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(loc.searchParams.get("client_id")).toBe("ripple-client");
    expect(loc.searchParams.get("redirect_uri")).toBe("https://app.example.com/api/oauth/youtube/callback");
    expect(loc.searchParams.get("prompt")).toBe("select_account consent");
    expect(loc.searchParams.get("access_type")).toBe("offline");
    expect(loc.searchParams.get("scope")).toContain("https://www.googleapis.com/auth/youtube.upload");
  });
});
