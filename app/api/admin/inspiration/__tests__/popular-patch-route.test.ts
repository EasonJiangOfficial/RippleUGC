/**
 * Tests for PATCH /api/admin/inspiration/popular — set a creator's popular
 * state (isPopular / niche / rank / campaign assignment).
 *
 * Bug fixed here: assigning a creator to a campaign via `campaignId` returned
 * only `{id, isPopular, popularNicheId, popularRank}` — the campaign
 * assignment itself was never echoed back (or persisted), so the admin UI's
 * campaign <select> had nothing to bind to and reset to the placeholder
 * right after a successful assign. Verifies `popularCampaignId` is now in
 * the response envelope for both the campaign-shortcut path and the direct
 * niche path (where it must be null).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Auth mock ──────────────────────────────────────────────────────────────
const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

// ─── Prisma mock ────────────────────────────────────────────────────────────
const findUniqueCreatorMock = vi.hoisted(() => vi.fn());
const updateCreatorMock = vi.hoisted(() => vi.fn());
const findUniqueNicheMock = vi.hoisted(() => vi.fn());
const findUniqueCampaignMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: (...args: unknown[]) => findUniqueCreatorMock(...args),
      update: (...args: unknown[]) => updateCreatorMock(...args),
    },
    niche: { findUnique: (...args: unknown[]) => findUniqueNicheMock(...args) },
    campaign: { findUnique: (...args: unknown[]) => findUniqueCampaignMock(...args) },
  },
}));

// Import AFTER mocks so the route + service pick them up.
import { PATCH } from "@/app/api/admin/inspiration/popular/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/inspiration/popular", {
    method: "PATCH",
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  findUniqueCreatorMock.mockResolvedValue({ id: "c-1" });
  findUniqueNicheMock.mockResolvedValue({ id: "niche-fitness" });
});

describe("PATCH /api/admin/inspiration/popular", () => {
  it("echoes popularCampaignId in the response when assigned via campaignId", async () => {
    findUniqueCampaignMock.mockResolvedValue({
      nicheId: "niche-fitness",
      masterCampaignId: null,
    });
    updateCreatorMock.mockResolvedValue({
      id: "c-1",
      isPopular: true,
      popularNicheId: "niche-fitness",
      popularCampaignId: "camp-1",
      popularRank: 0,
    });

    const res = await PATCH(
      makeReq({ creatorId: "c-1", isPopular: true, campaignId: "camp-1" }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      creator: {
        id: "c-1",
        isPopular: true,
        popularNicheId: "niche-fitness",
        popularCampaignId: "camp-1",
        popularRank: 0,
      },
    });

    // The service must have been asked to persist the campaign, not just
    // derive the niche from it.
    expect(updateCreatorMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ popularCampaignId: "camp-1" }),
      }),
    );
  });

  it("returns popularCampaignId: null when a niche is set directly (no campaignId)", async () => {
    updateCreatorMock.mockResolvedValue({
      id: "c-1",
      isPopular: true,
      popularNicheId: "niche-fitness",
      popularCampaignId: null,
      popularRank: 0,
    });

    const res = await PATCH(
      makeReq({
        creatorId: "c-1",
        isPopular: true,
        popularNicheId: "niche-fitness",
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creator.popularCampaignId).toBeNull();
  });

  it("returns popularCampaignId: null when isPopular is set to false", async () => {
    updateCreatorMock.mockResolvedValue({
      id: "c-1",
      isPopular: false,
      popularNicheId: null,
      popularCampaignId: null,
      popularRank: 0,
    });

    const res = await PATCH(makeReq({ creatorId: "c-1", isPopular: false }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creator.popularCampaignId).toBeNull();
  });
});
