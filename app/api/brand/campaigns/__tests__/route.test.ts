/**
 * GET /api/brand/campaigns — list payload shape.
 *
 * The brand's list includes creator-side campaign copies (brandId matches,
 * userId is the creator). Auto pay cycles only mint on the brand's own
 * program campaign (userId === brandId), so the payload carries an
 * isProgramCampaign flag for the payments page to gate auto-cycle UI on.
 * The raw owner userId itself must NOT leak into the response.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireBrandSession: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn() },
    campaign: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
  },
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mocks.requireBrandSession(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET } from "@/app/api/brand/campaigns/route";

const BRAND_ID = "brand-1";

function campaignRow(overrides: Record<string, unknown>) {
  return {
    id: "camp-x",
    name: "Campaign",
    description: null,
    color: "#3b82f6",
    paymentPerVideo: null,
    viewBonuses: [],
    inviteCode: "invite01",
    createdAt: new Date("2026-06-01T00:00:00Z"),
    payCycleFrequency: null,
    userId: BRAND_ID,
    scheduledPosts: [],
    ...overrides,
  };
}

function getReq() {
  return new NextRequest("http://localhost/api/brand/campaigns");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireBrandSession.mockResolvedValue({
    userId: BRAND_ID,
    brandId: BRAND_ID,
    teamRole: "OWNER",
    error: null,
  });
  mocks.prisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
});

describe("GET /api/brand/campaigns — isProgramCampaign flag", () => {
  it("flags the brand-owned program campaign, not creator copies, and never leaks userId", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      campaignRow({
        id: "camp-copy",
        name: "UGC Program (Alice)",
        payCycleFrequency: "MONTHLY",
        userId: "creator-1",
      }),
      campaignRow({
        id: "camp-program",
        name: "UGC Program",
        payCycleFrequency: "MONTHLY",
        userId: BRAND_ID,
      }),
    ]);

    const res = await GET(getReq());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<Record<string, unknown>>;
    expect(body).toHaveLength(2);

    const copy = body.find((c) => c.id === "camp-copy");
    const program = body.find((c) => c.id === "camp-program");
    expect(copy?.isProgramCampaign).toBe(false);
    expect(program?.isProgramCampaign).toBe(true);

    // The owner id is only consumed server-side to derive the flag.
    for (const row of body) {
      expect("userId" in row).toBe(false);
    }
  });

  it("a team MANAGER can GET, scoped to the BRAND's id (isProgramCampaign keys on brandId, not their userId)", async () => {
    mocks.requireBrandSession.mockResolvedValue({
      userId: "coach-1",
      brandId: BRAND_ID,
      teamRole: "MANAGER",
      error: null,
    });
    mocks.prisma.campaign.findMany.mockResolvedValue([
      campaignRow({ id: "camp-program", userId: BRAND_ID }),
    ]);

    const res = await GET(getReq());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<Record<string, unknown>>;

    // List query keys on the BRAND id, never the coach's id.
    expect(mocks.prisma.campaign.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: BRAND_ID } }),
    );
    // The program flag compares the owner against the BRAND id — were it the
    // coach's userId, the program campaign would (wrongly) read false.
    expect(body[0].isProgramCampaign).toBe(true);
  });
});
