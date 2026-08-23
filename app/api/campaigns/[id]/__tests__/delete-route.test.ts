/**
 * Tests for DELETE /api/campaigns/[id] — graceful campaign dissolution
 * (audit cross P1-6).
 *
 * Covers the route's guards and that, on success, it delegates to
 * dissolveCampaign and returns the dissolution summary:
 *   - 401 unauthenticated
 *   - 404 when the campaign doesn't belong to the user
 *   - 403 for brand campaigns (only the brand may remove those)
 *   - 409 when posts are actively publishing
 *   - 409 when a PostTarget is in-flight (PUBLISHING) — covers a single-target
 *     retry whose parent post is FAILED/PARTIALLY_PUBLISHED (campaign-delete
 *     TOCTOU defence)
 *   - 200 + summary on success
 *   - 500 (no internals leaked) when dissolution throws
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mocks ───────────────────────────────────────────────────────────────────
const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  campaign: { findFirst: vi.fn() },
  scheduledPost: { count: vi.fn() },
  postTarget: { count: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// A stand-in CampaignDeleteBlockedError, hoisted so the vi.mock factory and the
// tests share the SAME constructor — the route's `instanceof` check then works.
const { CampaignDeleteBlockedError } = vi.hoisted(() => ({
  CampaignDeleteBlockedError: class extends Error {
    constructor(message: string) {
      super(message);
      this.name = "CampaignDeleteBlockedError";
    }
  },
}));
const mockDissolveCampaign = vi.hoisted(() => vi.fn());
vi.mock("@/lib/campaign-delete", () => ({
  dissolveCampaign: (...args: unknown[]) => mockDissolveCampaign(...args),
  CampaignDeleteBlockedError,
}));

// Storage import is only used by GET — stub it so the module loads.
vi.mock("@/lib/storage", () => ({ getPublicUrl: vi.fn() }));

import { DELETE } from "@/app/api/campaigns/[id]/route";

const USER_ID = "user-1";
const CAMPAIGN_ID = "camp-1";

function params(id = CAMPAIGN_ID) {
  return { params: Promise.resolve({ id }) };
}

function req() {
  return new NextRequest("http://localhost/api/campaigns/camp-1", {
    method: "DELETE",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mockPrisma.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN_ID,
    userId: USER_ID,
    brandId: null,
  });
  mockPrisma.scheduledPost.count.mockResolvedValue(0);
  mockPrisma.postTarget.count.mockResolvedValue(0);
  mockDissolveCampaign.mockResolvedValue({
    platformPostsDeleted: 3,
    accountsDetached: 2,
    unifiedVideosDissolved: 1,
  });
});

describe("DELETE /api/campaigns/[id]", () => {
  it("401 when unauthenticated", async () => {
    const unauth = new Response("Unauthorized", { status: 401 });
    mockRequireSession.mockResolvedValue({ userId: null, error: unauth });

    const res = await DELETE(req(), params());
    expect(res.status).toBe(401);
    expect(mockDissolveCampaign).not.toHaveBeenCalled();
  });

  it("404 when the campaign is not owned by the user", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue(null);

    const res = await DELETE(req(), params());
    expect(res.status).toBe(404);
    expect(mockDissolveCampaign).not.toHaveBeenCalled();
  });

  it("403 for a brand campaign (only the brand may remove it)", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      userId: USER_ID,
      brandId: "brand-1",
    });

    const res = await DELETE(req(), params());
    expect(res.status).toBe(403);
    expect(mockDissolveCampaign).not.toHaveBeenCalled();
  });

  it("409 when posts are actively publishing", async () => {
    mockPrisma.scheduledPost.count.mockResolvedValue(2);

    const res = await DELETE(req(), params());
    expect(res.status).toBe(409);
    expect(mockDissolveCampaign).not.toHaveBeenCalled();
  });

  it("409 when a PostTarget is in-flight (PUBLISHING) — closes the retry race", async () => {
    // No active posts, but a single-target retry has claimed a target →
    // PUBLISHING. The retry's parent post may be FAILED/PARTIALLY_PUBLISHED
    // (not counted by the scheduledPost guard), so the postTarget guard must
    // catch it and refuse the delete.
    mockPrisma.scheduledPost.count.mockResolvedValue(0);
    mockPrisma.postTarget.count.mockResolvedValue(1);

    const res = await DELETE(req(), params());
    expect(res.status).toBe(409);
    expect(mockDissolveCampaign).not.toHaveBeenCalled();
  });

  it("200 + dissolution summary on success", async () => {
    const res = await DELETE(req(), params());
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body).toEqual({
      success: true,
      platformPostsDeleted: 3,
      accountsDetached: 2,
      unifiedVideosDissolved: 1,
    });
    expect(mockDissolveCampaign).toHaveBeenCalledWith(CAMPAIGN_ID);
  });

  it("409 when dissolveCampaign aborts because a target is publishing in-flight", async () => {
    mockDissolveCampaign.mockRejectedValue(
      new CampaignDeleteBlockedError(
        "Cannot dissolve campaign camp-1: 1 target(s) are publishing right now.",
      ),
    );

    const res = await DELETE(req(), params());
    expect(res.status).toBe(409);

    const body = await res.json();
    expect(body.error).toContain("being published right now");
  });

  it("500 with no internal details leaked when dissolution throws", async () => {
    mockDissolveCampaign.mockRejectedValue(
      new Error("FK violation: Payment_campaignId_fkey on table Payment"),
    );

    const res = await DELETE(req(), params());
    expect(res.status).toBe(500);

    const body = await res.json();
    expect(body.error).toBe("Failed to delete UGC deal");
    // The raw DB error must not leak to the client.
    expect(JSON.stringify(body)).not.toContain("FK violation");
  });
});
