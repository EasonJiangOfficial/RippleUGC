/**
 * Tests for GET/PATCH /api/brand/campaign.
 * Validates auth gating, auto-creation of the singleton campaign, stats
 * aggregation, and zod validation on PATCH.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    campaign: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(async () => []),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    brandMembership: { count: vi.fn() },
    scheduledPost: { count: vi.fn() },
    postTarget: { aggregate: vi.fn() },
    payment: { aggregate: vi.fn() },
    // Team-member resolution path of requireBrandSession (non-BRAND roles).
    brandTeamMember: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  createId: vi.fn(() => "abcdefgh12345"),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@paralleldrive/cuid2", () => ({ createId: mocks.createId }));

import { GET, PATCH } from "@/app/api/brand/campaign/route";
import { NextRequest } from "next/server";

function req(method: string, body?: unknown): NextRequest {
  return new NextRequest("http://localhost/api/brand/campaign", {
    method,
    ...(body !== undefined
      ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } }
      : {}),
  });
}

function seedBrandSession(brandId = "brand-1") {
  mocks.getServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
}

function seedStats() {
  mocks.prisma.brandMembership.count.mockResolvedValue(3);
  mocks.prisma.scheduledPost.count.mockResolvedValue(7);
  mocks.prisma.postTarget.aggregate.mockResolvedValue({
    _sum: { viewCount: 1000 },
  });
  mocks.prisma.payment.aggregate.mockResolvedValue({
    _sum: { amount: 500 },
  });
}

/** A non-BRAND-role caller holding a MANAGER seat on the brand's team. */
function seedManagerSession(userId = "coach-1", brandId = "brand-1") {
  mocks.getServerSession.mockResolvedValue({
    user: { id: userId, role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
    { brandId, role: "MANAGER", brand: { orgType: "BRAND" } },
  ]);
}

describe("GET /api/brand/campaign", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await GET(req("GET"));
    expect(res.status).toBe(401);
  });

  it("returns 403 for non-brand users (no team seat)", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR" },
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ role: "CREATOR" });
    const res = await GET(req("GET"));
    expect(res.status).toBe(403);
  });

  it("a team MANAGER can GET, resolving the BRAND's campaign (not their own userId)", async () => {
    seedManagerSession("coach-1", "brand-1");
    const existing = {
      id: "camp-1",
      brandId: "brand-1",
      userId: "brand-1",
      name: "Existing",
    };
    mocks.prisma.campaign.findFirst.mockResolvedValue(existing);
    mocks.prisma.campaign.findUnique.mockResolvedValue(existing);
    seedStats();

    const res = await GET(req("GET"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe("camp-1");

    // getOrCreateBrandCampaign keys on the BRAND id, never the coach's id.
    expect(mocks.prisma.campaign.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId: "brand-1", userId: "brand-1" },
      }),
    );
  });

  it("auto-creates campaign if brand has none, returns with stats", async () => {
    seedBrandSession("brand-1");
    // getOrCreateBrandCampaign: findFirst null, fallback findFirst null, then create
    mocks.prisma.campaign.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    mocks.prisma.user.findUnique
      .mockResolvedValueOnce({ role: "BRAND" }) // ensureBrand
      .mockResolvedValueOnce({
        brandName: "Acme",
        brandColors: { primary: "#111111" },
        name: null,
      }); // brand-campaign.ts lookup
    const created = {
      id: "camp-new",
      brandId: "brand-1",
      userId: "brand-1",
      name: "Acme UGC Program",
      color: "#111111",
    };
    mocks.prisma.campaign.create.mockResolvedValue(created);
    mocks.prisma.campaign.findUnique.mockResolvedValue(created);
    seedStats();

    const res = await GET(req("GET"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.id).toBe("camp-new");
    expect(body.creatorCount).toBe(3);
    expect(body.publishedPostCount).toBe(7);
    expect(body.totalViews).toBe(1000);
    expect(body.totalPaid).toBe(500);
    expect(mocks.prisma.campaign.create).toHaveBeenCalled();
  });

  it("returns existing campaign with aggregated stats", async () => {
    seedBrandSession("brand-1");
    const existing = {
      id: "camp-1",
      brandId: "brand-1",
      userId: "brand-1",
      name: "Existing",
    };
    mocks.prisma.campaign.findFirst.mockResolvedValue(existing);
    mocks.prisma.campaign.findUnique.mockResolvedValue(existing);
    seedStats();

    const res = await GET(req("GET"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.totalViews).toBe(1000);
    expect(body.creatorCount).toBe(3);
  });
});

describe("PATCH /api/brand/campaign", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  });

  function seedExistingCampaign() {
    const campaign = {
      id: "camp-1",
      brandId: "brand-1",
      userId: "brand-1",
      name: "Existing Name",
      color: "#000000",
    };
    // First call = getOrCreateBrandCampaign (returns existing)
    // Subsequent calls = duplicate-name uniqueness check (no duplicate)
    mocks.prisma.campaign.findFirst.mockImplementation(
      async (args: { where?: { NOT?: unknown } } = {}) => {
        if (args?.where && "NOT" in args.where) return null;
        return campaign;
      },
    );
    mocks.prisma.campaign.findUnique.mockResolvedValue(campaign);
    mocks.prisma.campaign.update.mockResolvedValue(campaign);
    seedStats();
  }

  it("updates name, description, and color", async () => {
    seedBrandSession();
    seedExistingCampaign();

    const res = await PATCH(
      req("PATCH", {
        name: "Updated",
        description: "New desc",
        color: "#00FF00",
      }),
    );

    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalledWith({
      where: { id: "camp-1" },
      data: expect.objectContaining({
        name: "Updated",
        description: "New desc",
        color: "#00FF00",
      }),
    });
  });

  it("sorts viewBonuses ascending by views", async () => {
    seedBrandSession();
    seedExistingCampaign();

    await PATCH(
      req("PATCH", {
        viewBonuses: [
          { views: 100000, bonus: 50 },
          { views: 10000, bonus: 5 },
          { views: 50000, bonus: 20 },
        ],
      }),
    );

    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.viewBonuses).toEqual([
      { views: 10000, bonus: 5 },
      { views: 50000, bonus: 20 },
      { views: 100000, bonus: 50 },
    ]);
  });

  it("accepts viewBonusMode REPLACE and ADD", async () => {
    seedBrandSession();
    seedExistingCampaign();

    const res1 = await PATCH(req("PATCH", { viewBonusMode: "REPLACE" }));
    expect(res1.status).toBe(200);

    const res2 = await PATCH(req("PATCH", { viewBonusMode: "ADD" }));
    expect(res2.status).toBe(200);
  });

  it("rejects invalid viewBonusMode value", async () => {
    seedBrandSession();
    seedExistingCampaign();

    const res = await PATCH(req("PATCH", { viewBonusMode: "INVALID" }));
    expect(res.status).toBe(400);
  });

  it("stores payCycleFrequency 'NONE' as null, others as string", async () => {
    seedBrandSession();
    seedExistingCampaign();

    await PATCH(req("PATCH", { payCycleFrequency: "NONE" }));
    let call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.payCycleFrequency).toBeNull();

    mocks.prisma.campaign.update.mockClear();
    await PATCH(req("PATCH", { payCycleFrequency: "WEEKLY" }));
    call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.payCycleFrequency).toBe("WEEKLY");

    mocks.prisma.campaign.update.mockClear();
    await PATCH(req("PATCH", { payCycleFrequency: "BIWEEKLY" }));
    call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.payCycleFrequency).toBe("BIWEEKLY");

    mocks.prisma.campaign.update.mockClear();
    await PATCH(req("PATCH", { payCycleFrequency: "MONTHLY" }));
    call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.payCycleFrequency).toBe("MONTHLY");
  });

  it("accepts BIWEEKLY and persists it verbatim", async () => {
    seedBrandSession();
    seedExistingCampaign();

    const res = await PATCH(req("PATCH", { payCycleFrequency: "BIWEEKLY" }));
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.payCycleFrequency).toBe("BIWEEKLY");
  });

  it("rejects a garbage payCycleFrequency value", async () => {
    seedBrandSession();
    seedExistingCampaign();

    const res = await PATCH(req("PATCH", { payCycleFrequency: "FORTNIGHTLY" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("rejects invalid hex color", async () => {
    seedBrandSession();
    seedExistingCampaign();

    const res = await PATCH(req("PATCH", { color: "notahex" }));
    expect(res.status).toBe(400);
  });

  it("rejects negative paymentPerVideo", async () => {
    seedBrandSession();
    seedExistingCampaign();

    const res = await PATCH(req("PATCH", { paymentPerVideo: -5 }));
    expect(res.status).toBe(400);
  });

  it("returns 401 unauth / 403 non-brand", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const r1 = await PATCH(req("PATCH", { name: "x" }));
    expect(r1.status).toBe(401);

    mocks.getServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR" },
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ role: "CREATOR" });
    const r2 = await PATCH(req("PATCH", { name: "x" }));
    expect(r2.status).toBe(403);
  });

  it("a team MANAGER may PATCH (mutations are owner-or-manager), scoped to the BRAND's campaign", async () => {
    seedManagerSession("coach-1", "brand-1");
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
    seedExistingCampaign();

    const res = await PATCH(req("PATCH", { color: "#00FF00" }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalledWith({
      where: { id: "camp-1" },
      data: expect.objectContaining({ color: "#00FF00" }),
    });
    // Propagation to creator copies keys on the BRAND id, never the coach's.
    expect(mocks.prisma.campaign.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId: "brand-1", NOT: { userId: "brand-1" } },
      }),
    );
  });

  describe("requiredPlatforms", () => {
    it("saves a valid subset of platforms", async () => {
      seedBrandSession();
      seedExistingCampaign();

      const res = await PATCH(
        req("PATCH", { requiredPlatforms: ["INSTAGRAM", "TIKTOK"] }),
      );

      expect(res.status).toBe(200);
      expect(mocks.prisma.campaign.update).toHaveBeenCalledWith({
        where: { id: "camp-1" },
        data: expect.objectContaining({
          requiredPlatforms: ["INSTAGRAM", "TIKTOK"],
        }),
      });
    });

    it("accepts an empty array (clears the requirement)", async () => {
      seedBrandSession();
      seedExistingCampaign();

      const res = await PATCH(req("PATCH", { requiredPlatforms: [] }));

      expect(res.status).toBe(200);
      expect(mocks.prisma.campaign.update).toHaveBeenCalledWith({
        where: { id: "camp-1" },
        data: expect.objectContaining({ requiredPlatforms: [] }),
      });
    });

    it("rejects an unknown platform value (schema validation)", async () => {
      seedBrandSession();
      seedExistingCampaign();

      const res = await PATCH(
        req("PATCH", { requiredPlatforms: ["INSTAGRAM", "SNAPCHAT"] }),
      );

      expect(res.status).toBe(400);
      expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
    });

    it("propagates to every creator-side replica (brand-controlled, like requireApproval)", async () => {
      seedBrandSession();
      seedExistingCampaign();

      await PATCH(req("PATCH", { requiredPlatforms: ["YOUTUBE"] }));

      expect(mocks.prisma.campaign.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { brandId: "brand-1", NOT: { userId: "brand-1" } },
          data: expect.objectContaining({ requiredPlatforms: ["YOUTUBE"] }),
        }),
      );
    });
  });
});
