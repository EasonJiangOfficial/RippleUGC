/**
 * Tests for GET /api/oauth/facebook — Facebook OAuth initiation (Phase 1).
 *
 * Contract under test:
 *   - Session guard: unauthenticated requests get the session error back.
 *   - EVERYONE routes through POST_FOR_ME — including reviewers. There is
 *     no FACEBOOK_DIRECT in Phase 1, so unlike the IG/TikTok/YouTube start
 *     routes this one never consults resolveProviderForNewConnection.
 *   - The redirect goes to PFM's hosted auth URL with platform FACEBOOK.
 *   - The `pfm_return` cookie records platform FACEBOOK (+ campaignId when
 *     given) so the param-less Quickstart callback can recover them.
 *   - A provider failure surfaces as a 500 JSON error, not an unhandled
 *     throw.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockBuildAuthRedirectUrl = vi.fn();
vi.mock("@/lib/providers/registry", () => ({
  // The route now reads this to decide between PFM and the Outstand
  // hand-off. PFM keeps this file testing the PFM path it was written for.
  resolveNonAdminProvider: () => "POST_FOR_ME",
  getProvider: vi.fn(async (name: string) => {
    if (name !== "POST_FOR_ME") {
      throw new Error(`unexpected provider requested: ${name}`);
    }
    return {
      name: "POST_FOR_ME",
      buildAuthRedirectUrl: (...a: unknown[]) => mockBuildAuthRedirectUrl(...a),
    };
  }),
}));

import { GET } from "@/app/api/oauth/facebook/route";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

function makeRequest(query = ""): NextRequest {
  return new NextRequest(
    `https://app.example.com/api/oauth/facebook${query}`,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "user-1", error: null });
  mockBuildAuthRedirectUrl.mockResolvedValue(
    "https://app.postforme.dev/auth/fb-xyz",
  );
});

describe("GET /api/oauth/facebook", () => {
  it("returns the session error when unauthenticated", async () => {
    const sessionError = NextResponse.json(
      { error: "Unauthorized" },
      { status: 401 },
    );
    mockRequireSession.mockResolvedValue({ userId: null, error: sessionError });

    const res = await GET(makeRequest());
    expect(res.status).toBe(401);
    expect(mockBuildAuthRedirectUrl).not.toHaveBeenCalled();
  });

  it("redirects to PFM's hosted auth URL for platform FACEBOOK", async () => {
    const res = await GET(makeRequest());

    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.status).toBeLessThan(400);
    expect(res.headers.get("location")).toBe(
      "https://app.postforme.dev/auth/fb-xyz",
    );
    expect(mockBuildAuthRedirectUrl).toHaveBeenCalledWith({
      userId: "user-1",
      platform: "FACEBOOK",
      campaignId: null,
      returnUrl: ACCOUNTS_SURFACE_PATH,
    });
  });

  it("sets the pfm_return cookie with platform FACEBOOK", async () => {
    const res = await GET(makeRequest());

    const cookie = res.cookies.get("pfm_return");
    expect(cookie).toBeDefined();
    expect(JSON.parse(cookie!.value)).toEqual({
      platform: "FACEBOOK",
      campaignId: null,
    });
  });

  it("passes campaignId through to the provider + cookie", async () => {
    const res = await GET(makeRequest("?campaignId=camp-42"));

    expect(mockBuildAuthRedirectUrl).toHaveBeenCalledWith({
      userId: "user-1",
      platform: "FACEBOOK",
      campaignId: "camp-42",
      returnUrl: "/campaigns/camp-42",
    });
    expect(JSON.parse(res.cookies.get("pfm_return")!.value)).toEqual({
      platform: "FACEBOOK",
      campaignId: "camp-42",
    });
  });

  it("surfaces a provider failure as a 500 JSON error", async () => {
    mockBuildAuthRedirectUrl.mockRejectedValue(
      new Error("POST_FOR_ME_API_KEY is missing"),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await GET(makeRequest());
    expect(res.status).toBe(500);
    const json = (await res.json()) as { error: string };
    expect(json.error).toMatch(/POST_FOR_ME_API_KEY is missing/);
  });
});
