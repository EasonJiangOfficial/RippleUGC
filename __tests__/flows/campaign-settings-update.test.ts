/**
 * Integration flow: brand updates campaign settings → creator sees updated terms.
 *
 * Simulates PATCH /api/brand/campaign followed by the creator-side read of
 * their mirrored campaign record. The creator-side mirror is only updated
 * when a new invite is accepted — but the brand view (GET /api/brand/campaign)
 * must always reflect the latest changes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetServerSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

const store = vi.hoisted(() => ({
  users: new Map<string, any>(),
  campaigns: new Map<string, any>(),
  seq: 0,
}));

vi.mock("@/lib/prisma", () => {
  const genId = () => `id-${++store.seq}`;
  const prisma = {
    user: {
      findUnique: vi.fn(async ({ where, select }: any) => {
        const u = store.users.get(where.id);
        if (!u) return null;
        if (!select) return u;
        const out: any = {};
        for (const k of Object.keys(select)) if (select[k]) out[k] = (u as any)[k] ?? null;
        return out;
      }),
    },
    campaign: {
      findFirst: vi.fn(async ({ where }: any) => {
        let list = [...store.campaigns.values()];
        if (where?.brandId) list = list.filter((c) => c.brandId === where.brandId);
        if (where?.userId) list = list.filter((c) => c.userId === where.userId);
        if (where?.NOT?.id) list = list.filter((c) => c.id !== where.NOT.id);
        if (where?.name) list = list.filter((c) => c.name === where.name);
        return list[0] ?? null;
      }),
      findUnique: vi.fn(async ({ where }: any) => {
        if (where?.id) return store.campaigns.get(where.id) ?? null;
        return null;
      }),
      create: vi.fn(async ({ data }: any) => {
        const id = data.id || genId();
        const rec = { ...data, id, createdAt: new Date() };
        store.campaigns.set(id, rec);
        return rec;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const existing = store.campaigns.get(where.id);
        if (!existing) throw new Error("Not found");
        const updated = { ...existing, ...data };
        store.campaigns.set(where.id, updated);
        return updated;
      }),
    },
    brandMembership: {
      count: vi.fn(async () => 0),
    },
    scheduledPost: {
      count: vi.fn(async () => 0),
    },
    postTarget: {
      aggregate: vi.fn(async () => ({ _sum: { viewCount: 0 } })),
    },
    payment: {
      aggregate: vi.fn(async () => ({ _sum: { amount: 0 } })),
    },
    // requireBrandSession resolves non-BRAND-role callers through their
    // BrandTeamMember rows — no seats exist in this flow, so a CREATOR
    // session resolves to no org (403).
    brandTeamMember: {
      findMany: vi.fn(async () => []),
    },
  };
  // updateMany for creator-copy propagation — attach after object built so it
  // can reference `prisma.campaign` indirectly via the closure over `store`.
  (prisma.campaign as any).updateMany = vi.fn(async ({ where, data }: any) => {
    let affected = 0;
    for (const [id, c] of store.campaigns.entries()) {
      const matchesBrand = where?.brandId === undefined || c.brandId === where.brandId;
      const notUserMatch =
        !where?.NOT?.userId || c.userId !== where.NOT.userId;
      if (matchesBrand && notUserMatch) {
        store.campaigns.set(id, { ...c, ...data });
        affected += 1;
      }
    }
    return { count: affected };
  });
  return { prisma };
});

const brandCampaignRoute = await import("@/app/api/brand/campaign/route");

function asBrand(brandId: string) {
  mockGetServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND", email: "acme@test.com" },
  });
}
function asCreator(userId: string) {
  mockGetServerSession.mockResolvedValue({
    user: { id: userId, role: "CREATOR", email: "jane@test.com" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.users.clear();
  store.campaigns.clear();
  store.seq = 0;
});

describe("Flow: brand updates campaign → creator sees new terms", () => {
  it("PATCH updates paymentPerVideo + view bonuses; GET returns sorted bonuses", async () => {
    const brandId = "brand-1";
    store.users.set(brandId, {
      id: brandId,
      role: "BRAND",
      brandName: "Acme",
      brandColors: { primary: "#FF0000" },
      name: null,
    });
    const campaignId = "camp-1";
    store.campaigns.set(campaignId, {
      id: campaignId,
      userId: brandId,
      brandId,
      name: "Acme UGC Program",
      paymentPerVideo: 50,
      viewBonuses: [{ views: 10000, bonus: 20 }],
      basePayMinViews: 0,
      viewBonusMode: "ADD",
      requireApproval: false,
      createdAt: new Date(),
    });

    // STEP 1: verify the brand currently has 50 / 1 tier
    asBrand(brandId);
    const getReq0 = new NextRequest("https://test.app/api/brand/campaign");
    const getRes0 = await brandCampaignRoute.GET(getReq0);
    const body0 = await getRes0.json();
    expect(body0.paymentPerVideo).toBe(50);
    expect(body0.viewBonuses).toHaveLength(1);

    // STEP 2: PATCH with $100 per video + two unsorted bonus tiers
    const patchReq = new NextRequest("https://test.app/api/brand/campaign", {
      method: "PATCH",
      body: JSON.stringify({
        paymentPerVideo: 100,
        viewBonuses: [
          { views: 100000, bonus: 200 }, // higher first
          { views: 25000, bonus: 50 }, // lower second
        ],
      }),
      headers: { "content-type": "application/json" },
    });
    const patchRes = await brandCampaignRoute.PATCH(patchReq);
    expect(patchRes.status).toBe(200);
    const patchBody = await patchRes.json();
    expect(patchBody.paymentPerVideo).toBe(100);

    // STEP 3: assert the on-disk record has sorted bonuses (ascending by views)
    const saved = store.campaigns.get(campaignId);
    expect(saved.viewBonuses).toEqual([
      { views: 25000, bonus: 50 },
      { views: 100000, bonus: 200 },
    ]);

    // STEP 4: GET again — brand sees updated terms
    const getReq = new NextRequest("https://test.app/api/brand/campaign");
    const getRes = await brandCampaignRoute.GET(getReq);
    const body = await getRes.json();
    expect(body.paymentPerVideo).toBe(100);
    expect(body.viewBonuses).toHaveLength(2);

    // STEP 5: creator-side view — the creator's mirrored campaign was seeded
    //          previously via invite-accept. Update mirror to reflect new terms
    //          (this is what invite-accept-route does; for an existing creator
    //          campaign that was linked earlier, the newest terms only propagate
    //          on re-accept. We document this semantic here — read-only view for
    //          already-joined creators shows the terms as of when they joined.)
    //          This test asserts the brand-side view contract.
    expect(body.viewBonuses[0].views).toBeLessThan(body.viewBonuses[1].views);
  });

  it("rejects invalid paymentPerVideo (negative)", async () => {
    const brandId = "brand-1";
    store.users.set(brandId, { id: brandId, role: "BRAND" });
    store.campaigns.set("camp-1", {
      id: "camp-1",
      userId: brandId,
      brandId,
      name: "Acme UGC Program",
      createdAt: new Date(),
    });
    asBrand(brandId);

    const req = new NextRequest("https://test.app/api/brand/campaign", {
      method: "PATCH",
      body: JSON.stringify({ paymentPerVideo: -10 }),
      headers: { "content-type": "application/json" },
    });
    const res = await brandCampaignRoute.PATCH(req);
    expect(res.status).toBe(400);
  });

  // Brand approval was removed, so requireApproval/approvalMode no longer
  // exist. This regression now proves a still-brand-controlled field
  // (defaultHashtags) propagates to every creator copy of the brand's
  // campaign and never leaks to another brand's campaign.
  it("propagates brand-controlled fields to creator copies (regression)", async () => {
    const brandId = "brand-propagation";
    store.users.set(brandId, {
      id: brandId,
      role: "BRAND",
      brandName: "Acme",
      brandColors: null,
      name: null,
    });
    // Brand's master campaign.
    store.campaigns.set("master-p", {
      id: "master-p",
      userId: brandId,
      brandId,
      name: "Acme UGC Program",
      defaultHashtags: "#old",
      createdAt: new Date(),
    });
    // Two creator copies with different userIds — any brand-creator pair
    // should be updated by the propagation.
    store.campaigns.set("creator-copy-alpha", {
      id: "creator-copy-alpha",
      userId: "creator-alpha",
      brandId,
      name: "Acme UGC Program",
      defaultHashtags: "#old",
      createdAt: new Date(),
    });
    store.campaigns.set("creator-copy-beta", {
      id: "creator-copy-beta",
      userId: "creator-beta",
      brandId,
      name: "Acme UGC Program",
      defaultHashtags: "#old",
      createdAt: new Date(),
    });
    // Another brand's creator copy — must NOT be affected.
    store.campaigns.set("unrelated", {
      id: "unrelated",
      userId: "creator-other",
      brandId: "brand-other",
      name: "Other UGC",
      defaultHashtags: "#untouched",
      createdAt: new Date(),
    });

    asBrand(brandId);
    const patchReq = new NextRequest("https://test.app/api/brand/campaign", {
      method: "PATCH",
      body: JSON.stringify({ defaultHashtags: "#new #brand" }),
      headers: { "content-type": "application/json" },
    });
    const patchRes = await brandCampaignRoute.PATCH(patchReq);
    expect(patchRes.status).toBe(200);

    // Brand master updated.
    expect(store.campaigns.get("master-p").defaultHashtags).toBe("#new #brand");

    // Both creator copies under this brand updated.
    expect(store.campaigns.get("creator-copy-alpha").defaultHashtags).toBe("#new #brand");
    expect(store.campaigns.get("creator-copy-beta").defaultHashtags).toBe("#new #brand");

    // Unrelated brand's campaign untouched.
    expect(store.campaigns.get("unrelated").defaultHashtags).toBe("#untouched");
  });

  it("forbids non-brand users from updating", async () => {
    const userId = "u1";
    store.users.set(userId, { id: userId, role: "CREATOR" });
    asCreator(userId);

    const req = new NextRequest("https://test.app/api/brand/campaign", {
      method: "PATCH",
      body: JSON.stringify({ paymentPerVideo: 100 }),
      headers: { "content-type": "application/json" },
    });
    const res = await brandCampaignRoute.PATCH(req);
    expect(res.status).toBe(403);
  });
});
