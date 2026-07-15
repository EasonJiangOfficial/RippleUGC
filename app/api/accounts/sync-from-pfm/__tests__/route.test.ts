/**
 * Regression tests for POST /api/accounts/sync-from-pfm platform validation.
 *
 * The campaign page's post-connect polling calls this route with
 * `?attach=true&platform=<clicked platform>` and relies on the response's
 * `requestedPlatformPresent` to decide whether to keep polling or show a
 * wrong-account error. The route only forwards `connectedPlatform` to the
 * reconciler when the query value is in VALID_PLATFORMS.
 *
 * Bug history (Bugbot, PR #278): VALID_PLATFORMS listed only
 * INSTAGRAM/TIKTOK/YOUTUBE, so a Facebook connect had its `platform=facebook`
 * query silently dropped → connectedPlatform stayed null →
 * requestedPlatformPresent was always false → polling stopped after one
 * attempt and showed the wrong-account error even when PFM linked the Page.
 * These tests lock every Connect-button platform into the allowlist.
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

const mockReconcile = vi.fn();
vi.mock("@/lib/providers/pfm-reconcile", () => ({
  reconcilePfmAccounts: (...a: unknown[]) => mockReconcile(...a),
}));

import { POST } from "@/app/api/accounts/sync-from-pfm/route";

const ORIGINAL_PFM_KEY = process.env.POST_FOR_ME_API_KEY;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.POST_FOR_ME_API_KEY = "pfm_test_key";
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockCampaignFindFirst.mockResolvedValue({ id: "c1" });
  mockReconcile.mockResolvedValue({
    created: [],
    updated: [],
    pfmCount: 1,
    requestedPlatformPresent: true,
  });
});

afterEach(() => {
  process.env.POST_FOR_ME_API_KEY = ORIGINAL_PFM_KEY;
});

async function invoke(query: string) {
  const req = new NextRequest(
    `http://localhost/api/accounts/sync-from-pfm${query}`,
    { method: "POST" },
  );
  return POST(req);
}

describe("POST /api/accounts/sync-from-pfm platform allowlist", () => {
  it.each([
    ["instagram", "INSTAGRAM"],
    ["tiktok", "TIKTOK"],
    ["youtube", "YOUTUBE"],
    // The Bugbot regression: facebook was missing from VALID_PLATFORMS.
    ["facebook", "FACEBOOK"],
  ])(
    "forwards connectedPlatform=%s → %s to the reconciler on a typed connect",
    async (slug, enumValue) => {
      const res = await invoke(`?campaignId=c1&attach=true&platform=${slug}`);

      expect(res.status).toBe(200);
      expect(mockReconcile).toHaveBeenCalledWith({
        userId: "u1",
        attachCampaignId: "c1",
        connectedPlatform: enumValue,
      });
      // With a recognised platform the reconciler's verdict must pass
      // through verbatim — this is what keeps the campaign page polling.
      const body = await res.json();
      expect(body.requestedPlatformPresent).toBe(true);
    },
  );

  it("drops an unknown platform value (connectedPlatform stays null)", async () => {
    const res = await invoke(`?campaignId=c1&attach=true&platform=myspace`);

    expect(res.status).toBe(200);
    expect(mockReconcile).toHaveBeenCalledWith({
      userId: "u1",
      attachCampaignId: "c1",
      connectedPlatform: null,
    });
  });

  it("passive reconcile (no params) sends null platform and null campaign", async () => {
    const res = await invoke("");

    expect(res.status).toBe(200);
    expect(mockReconcile).toHaveBeenCalledWith({
      userId: "u1",
      attachCampaignId: null,
      connectedPlatform: null,
    });
  });

  it("threads the reconciler's boundElsewhere outcome into the response body", async () => {
    // The client (StepAccounts poll) reads this to render an explicit
    // "already connected to <campaign>" state instead of looping silently.
    mockReconcile.mockResolvedValueOnce({
      created: [],
      updated: [],
      pfmCount: 1,
      requestedPlatformPresent: true,
      boundElsewhere: [
        { platform: "INSTAGRAM", campaignId: "other", campaignName: "Growth Push" },
      ],
    });

    const res = await invoke(`?campaignId=c1&attach=true&platform=instagram`);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.boundElsewhere).toEqual([
      { platform: "INSTAGRAM", campaignId: "other", campaignName: "Growth Push" },
    ]);
  });
});
