/**
 * Regression test for GET /api/oauth/post-for-me/callback.
 *
 * The callback signals the opener (postMessage + localStorage "oauth_signal")
 * with a platform value. It MUST send the canonical platform slug
 * (instagram / tiktok / youtube) — NOT the provider name "post-for-me".
 *
 * Bug history: it hardcoded "post-for-me", which the opener's
 * normalisePlatform() resolves to null → runConnectPolling() no-ops on its
 * platform guard → the "Connecting account…" spinner hangs forever and the
 * campaign never refetches. This locks the contract so it can't regress.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockCampaignFindFirst = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findFirst: (...a: unknown[]) => mockCampaignFindFirst(...a) },
  },
}));

const mockParsePfmCallbackParams = vi.fn();
vi.mock("@/lib/oauth-pfm-return", () => ({
  parsePfmCallbackParams: (...a: unknown[]) => mockParsePfmCallbackParams(...a),
}));

const mockReconcile = vi.fn();
vi.mock("@/lib/providers/pfm-reconcile", () => ({
  reconcilePfmAccounts: (...a: unknown[]) => mockReconcile(...a),
}));

import { GET } from "@/app/api/oauth/post-for-me/callback/route";

const ORIGINAL_NEXTAUTH_URL = process.env.NEXTAUTH_URL;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_URL = "https://app.example.com";
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockCampaignFindFirst.mockResolvedValue({ id: "c1" });
  mockReconcile.mockResolvedValue({ created: [{ id: "a1", platform: "INSTAGRAM", username: "u" }], updated: [], pfmCount: 1, requestedPlatformPresent: true });
});

afterEach(() => {
  process.env.NEXTAUTH_URL = ORIGINAL_NEXTAUTH_URL;
});

async function invoke(): Promise<string> {
  const req = new NextRequest("https://app.example.com/api/oauth/post-for-me/callback");
  const res = await GET(req);
  return await res.text();
}

describe("post-for-me/callback platform signal", () => {
  it.each([
    ["INSTAGRAM", "instagram"],
    ["TIKTOK", "tiktok"],
    ["YOUTUBE", "youtube"],
    ["FACEBOOK", "facebook"],
  ])("signals the canonical slug for %s (not 'post-for-me')", async (cookiePlatform, slug) => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: cookiePlatform,
      campaignIdRaw: "c1",
      returnUrlBase: "/accounts",
      providerAccountIds: [],
      isExplicitFailure: false,
      providerError: null,
    });
    const body = await invoke();
    // The opener payload must carry the resolvable slug…
    expect(body).toContain(`"platform":"${slug}"`);
    // …and never the provider name (which normalisePlatform() rejects).
    expect(body).not.toContain('"platform":"post-for-me"');
  });

  it("signals success=true on the happy path", async () => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "INSTAGRAM",
      campaignIdRaw: "c1",
      returnUrlBase: "/accounts",
      providerAccountIds: [],
      isExplicitFailure: false,
      providerError: null,
    });
    const body = await invoke();
    expect(body).toContain('"success":true');
  });

  it("does NOT emit a boundElsewhere key when the reconcile reports none (byte-shape unchanged)", async () => {
    // The reconcile mock returns no boundElsewhere (the default). The signal
    // must stay byte-compatible with the pre-change shape — no stray key.
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "INSTAGRAM",
      campaignIdRaw: "c1",
      returnUrlBase: "/accounts",
      providerAccountIds: [],
      isExplicitFailure: false,
      providerError: null,
    });
    const body = await invoke();
    expect(body).not.toContain("boundElsewhere");
    expect(body).not.toContain("be_reason");
  });
});

describe("post-for-me/callback bound-elsewhere threading (Finding 1)", () => {
  beforeEach(() => {
    mockParsePfmCallbackParams.mockReturnValue({
      platformParam: "INSTAGRAM",
      campaignIdRaw: "c1",
      returnUrlBase: "/accounts",
      providerAccountIds: [],
      isExplicitFailure: false,
      providerError: null,
    });
  });

  it("MUTATION SMOKE (a): threads a slot_occupied outcome onto BOTH the postMessage payload and the redirect URL", async () => {
    // The one-shot slot_occupied outcome (the row was orphaned server-side, so
    // the client poll can't re-derive it) MUST ride the completion signal. If
    // the route stops passing result.boundElsewhere to popupCloseOrRedirect,
    // every assertion here goes RED.
    mockReconcile.mockResolvedValue({
      created: [],
      updated: [{ id: "a1", platform: "INSTAGRAM", username: "u" }],
      pfmCount: 1,
      requestedPlatformPresent: true,
      boundElsewhere: [
        {
          platform: "INSTAGRAM",
          campaignId: "c1",
          campaignName: "Growth Push",
          reason: "slot_occupied",
        },
      ],
    });
    const body = await invoke();
    // postMessage/localStorage structured payload carries the outcome…
    expect(body).toContain('"reason":"slot_occupied"');
    expect(body).toContain('"campaignId":"c1"');
    expect(body).toContain("Growth Push");
    // …and the mobile full-page-redirect fallback carries the allow-listed
    // query params (the only channel with no opener to postMessage).
    expect(body).toContain("be_reason=slot_occupied");
    expect(body).toContain("be_platform=INSTAGRAM");
  });

  it("carries a case-(c) bound_elsewhere outcome too (idempotent case, still threaded)", async () => {
    mockReconcile.mockResolvedValue({
      created: [],
      updated: [{ id: "a1", platform: "INSTAGRAM", username: "u" }],
      pfmCount: 1,
      requestedPlatformPresent: true,
      boundElsewhere: [
        {
          platform: "INSTAGRAM",
          campaignId: "other-camp",
          campaignName: "Other Campaign",
        },
      ],
    });
    const body = await invoke();
    expect(body).toContain('"reason":"bound_elsewhere"');
    expect(body).toContain("be_reason=bound_elsewhere");
  });
});
