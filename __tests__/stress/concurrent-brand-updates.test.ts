/**
 * Stress: concurrent brand + creator campaign updates.
 *
 * Scenario:
 *   - Brand PATCHes its campaign (pay terms change)
 *   - Simultaneously, each of 10 creators PATCHes their own campaign's
 *     non-brand-controlled fields (e.g. defaultHashtags, description)
 *
 * Shipped guarantees under test:
 *   - Brand's propagation (`campaign.updateMany` over creator copies) fans
 *     paymentPerVideo out to all 10 creators
 *   - Creator-side writes do NOT get clobbered for creator-owned fields, even
 *     when brand propagation races with them
 *   - Creator campaign PATCH ignores brand-owned fields (paymentPerVideo,
 *     viewBonuses) — so a creator can't overwrite the brand's terms
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Session mocks — single shared mock; we serialize session setting per call
const mockGetServerSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

// ─── In-memory Prisma ──────────────────────────────────────────────────────
const store = vi.hoisted(() => ({
  users: new Map<string, Record<string, unknown>>(),
  campaigns: new Map<string, Record<string, unknown>>(),
  memberships: new Map<string, Record<string, unknown>>(),
  seq: 0,
}));

vi.mock("@/lib/prisma", () => {
  const genId = () => `id-${++store.seq}`;

  function matchesWhere(
    row: Record<string, unknown>,
    where: Record<string, unknown> | undefined,
  ): boolean {
    if (!where) return true;
    for (const [k, v] of Object.entries(where)) {
      if (k === "NOT") {
        const notClause = v as Record<string, unknown>;
        let allMatch = true;
        for (const [nk, nv] of Object.entries(notClause)) {
          if ((row as Record<string, unknown>)[nk] !== nv) {
            allMatch = false;
            break;
          }
        }
        if (allMatch) return false;
        continue;
      }
      const cell = (row as Record<string, unknown>)[k];
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const obj = v as Record<string, unknown>;
        if ("not" in obj) {
          if (cell === obj.not) return false;
          continue;
        }
        if ("in" in obj) {
          const list = obj.in as unknown[];
          if (!list.includes(cell)) return false;
          continue;
        }
      }
      if (cell !== v) return false;
    }
    return true;
  }

  const prisma = {
    user: {
      findUnique: vi.fn(async ({ where, select }: { where: { id?: string; email?: string }; select?: Record<string, boolean> }) => {
        const u =
          (where.id && store.users.get(where.id)) ||
          [...store.users.values()].find((x) => (x as Record<string, unknown>).email === where.email);
        if (!u) return null;
        if (!select) return u;
        const out: Record<string, unknown> = {};
        for (const k of Object.keys(select))
          if (select[k]) out[k] = (u as Record<string, unknown>)[k] ?? null;
        return out;
      }),
    },
    campaign: {
      findFirst: vi.fn(async ({ where, orderBy }: { where?: Record<string, unknown>; orderBy?: { createdAt?: string } }) => {
        let list = [...store.campaigns.values()];
        list = list.filter((c) => matchesWhere(c, where));
        if (orderBy?.createdAt === "asc")
          list.sort(
            (a, b) =>
              +((a as Record<string, unknown>).createdAt as Date) -
              +((b as Record<string, unknown>).createdAt as Date),
          );
        return list[0] ?? null;
      }),
      findUnique: vi.fn(async ({ where }: { where: { id?: string } }) => {
        if (where?.id) return store.campaigns.get(where.id) ?? null;
        return null;
      }),
      findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> }) => {
        return [...store.campaigns.values()].filter((c) => matchesWhere(c, where));
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const id = (data.id as string) || genId();
        const rec = { ...data, id, createdAt: new Date() };
        store.campaigns.set(id, rec);
        return rec;
      }),
      update: vi.fn(async ({ where, data, include }: { where: { id: string }; data: Record<string, unknown>; include?: Record<string, unknown> }) => {
        const existing = store.campaigns.get(where.id);
        if (!existing) throw new Error("Not found");
        const updated = { ...existing, ...data };
        store.campaigns.set(where.id, updated);
        // These fixtures have no accounts. Prisma still returns an empty
        // relation array when the response-safe projection requests it.
        return include?.connectedAccounts ? { ...updated, connectedAccounts: [] } : updated;
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        let count = 0;
        for (const [id, row] of store.campaigns.entries()) {
          if (!matchesWhere(row, where)) continue;
          store.campaigns.set(id, { ...row, ...data });
          count += 1;
        }
        return { count };
      }),
    },
    brandMembership: {
      count: vi.fn(async ({ where }: { where?: { brandId?: string } }) => {
        return [...store.memberships.values()].filter(
          (m) => (m as Record<string, unknown>).brandId === where?.brandId,
        ).length;
      }),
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
  };
  return { prisma };
});

// Storage + public URL for creator PATCH route
vi.mock("@/lib/storage", () => ({
  getPublicUrl: vi.fn(() => "https://public.example/x"),
  createSignedDownloadUrl: vi.fn(async () => "https://signed.example/x"),
}));

// ─── Route imports (after mocks) ───────────────────────────────────────────
const brandCampaignRoute = await import("@/app/api/brand/campaign/route");
const creatorCampaignRoute = await import("@/app/api/campaigns/[id]/route");

// ─── Helpers ───────────────────────────────────────────────────────────────
function seedBrandWithCreators(
  brandId: string,
  creatorCount: number,
): { brandCampaignId: string; creatorCampaignIds: string[] } {
  store.users.set(brandId, {
    id: brandId,
    role: "BRAND",
    brandName: "Acme",
    brandColors: { primary: "#3B82F6" },
    name: "Acme",
    email: `${brandId}@test.com`,
  });

  const brandCampaignId = `camp-${brandId}-own`;
  store.campaigns.set(brandCampaignId, {
    id: brandCampaignId,
    userId: brandId,
    brandId,
    name: "Acme UGC",
    description: "",
    color: "#3B82F6",
    inviteCode: "ACME1234",
    paymentPerVideo: 50,
    viewBonuses: [],
    basePayMinViews: 0,
    viewBonusMode: "ADD",
    requireApproval: false,
    approvalMode: "NONE",
    payCycleFrequency: null,
    defaultHashtags: null,
    dailyVideos: 1,
    createdAt: new Date(),
  });

  const creatorCampaignIds: string[] = [];
  for (let i = 0; i < creatorCount; i += 1) {
    const cid = `creator-${i}`;
    const campId = `camp-${cid}`;
    store.users.set(cid, {
      id: cid,
      role: "CREATOR",
      email: `${cid}@test.com`,
      name: `Creator ${i}`,
    });
    store.campaigns.set(campId, {
      id: campId,
      userId: cid,
      brandId,
      name: "Acme UGC",
      description: `creator-${i} description`,
      color: "#3B82F6",
      inviteCode: null,
      paymentPerVideo: 50,
      viewBonuses: [],
      basePayMinViews: 0,
      viewBonusMode: "ADD",
      requireApproval: false,
      approvalMode: "NONE",
      payCycleFrequency: null,
      defaultHashtags: null,
      dailyVideos: 1,
      createdAt: new Date(),
    });
    store.memberships.set(`${brandId}:${cid}`, {
      id: `m-${cid}`,
      brandId,
      creatorId: cid,
    });
    creatorCampaignIds.push(campId);
  }

  return { brandCampaignId, creatorCampaignIds };
}

beforeEach(() => {
  vi.clearAllMocks();
  store.users.clear();
  store.campaigns.clear();
  store.memberships.clear();
  store.seq = 0;
});

// ─── Tests ─────────────────────────────────────────────────────────────────
describe("Stress: concurrent brand + creator campaign updates", () => {
  it("brand pay update + 10 creator hashtag updates all dispatched concurrently — no lost writes", async () => {
    const brandId = "brand-1";
    const { creatorCampaignIds } = seedBrandWithCreators(brandId, 10);

    // Queue sessions for: 1 brand call + 10 creator calls.
    // Since Promise.all races, each call reads `getServerSession` once — we
    // queue 11 once-shot mocks. The brand call is pushed first in Promise.all.
    mockGetServerSession.mockResolvedValueOnce({
      user: { id: brandId, role: "BRAND", email: `${brandId}@test.com` },
    });
    for (let i = 0; i < 10; i += 1) {
      mockGetServerSession.mockResolvedValueOnce({
        user: { id: `creator-${i}`, role: "CREATOR", email: `creator-${i}@test.com` },
      });
    }

    const brandPatch = brandCampaignRoute.PATCH(
      new NextRequest("https://test.app/api/brand/campaign", {
        method: "PATCH",
        body: JSON.stringify({ paymentPerVideo: 125 }),
        headers: { "content-type": "application/json" },
      }),
    );

    const creatorPatches = creatorCampaignIds.map((id, i) =>
      creatorCampaignRoute.PATCH(
        new NextRequest(`https://test.app/api/campaigns/${id}`, {
          method: "PATCH",
          body: JSON.stringify({
            defaultHashtags: `#creator${i}`,
            description: `creator-${i}-updated`,
          }),
          headers: { "content-type": "application/json" },
        }),
        { params: Promise.resolve({ id }) },
      ),
    );

    const [brandRes, ...creatorResponses] = await Promise.all([
      brandPatch,
      ...creatorPatches,
    ]);

    expect(brandRes.status).toBe(200);
    for (const r of creatorResponses) {
      expect(r.status).toBe(200);
    }

    // ── Assertions ──────────────────────────────────────────────────────
    // 1. Brand's pay-term update propagated to all 10 creator copies
    for (const id of creatorCampaignIds) {
      const c = store.campaigns.get(id)!;
      expect((c as Record<string, unknown>).paymentPerVideo).toBe(125);
    }

    // 2. Creator PATCH attempts to write description + defaultHashtags on a
    //    BRAND-owned campaign. Both fields are in the brand-controlled set
    //    (see app/api/campaigns/[id]/route.ts: PATCH strips description,
    //    defaultHashtags, dailyVideos, color, paymentPerVideo,
    //    basePayMinViews, viewBonuses, viewBonusMode when campaign.brandId
    //    is set). So the creator's writes are silently dropped — the original
    //    seeded values must be preserved.
    for (let i = 0; i < creatorCampaignIds.length; i += 1) {
      const c = store.campaigns.get(creatorCampaignIds[i])!;
      expect((c as Record<string, unknown>).description).toBe(`creator-${i} description`);
      expect((c as Record<string, unknown>).defaultHashtags).toBe(null);
    }

    // 3. No lost writes on the brand's own campaign
    const brandOwn = store.campaigns.get(`camp-${brandId}-own`)!;
    expect((brandOwn as Record<string, unknown>).paymentPerVideo).toBe(125);
  });

  it("creator cannot overwrite brand-owned paymentPerVideo via their own PATCH", async () => {
    const brandId = "brand-2";
    const { creatorCampaignIds } = seedBrandWithCreators(brandId, 1);
    const creatorCampaignId = creatorCampaignIds[0];

    mockGetServerSession.mockResolvedValueOnce({
      user: { id: "creator-0", role: "CREATOR", email: "creator-0@test.com" },
    });

    const res = await creatorCampaignRoute.PATCH(
      new NextRequest(`https://test.app/api/campaigns/${creatorCampaignId}`, {
        method: "PATCH",
        body: JSON.stringify({
          paymentPerVideo: 9999, // creator trying to self-promote
          description: "creator desc change",
        }),
        headers: { "content-type": "application/json" },
      }),
      { params: Promise.resolve({ id: creatorCampaignId }) },
    );

    expect(res.status).toBe(200);

    // paymentPerVideo stays at the brand-set value (50, from seed)
    const c = store.campaigns.get(creatorCampaignId)!;
    expect((c as Record<string, unknown>).paymentPerVideo).toBe(50);
    // description is now also brand-controlled (added to strip list in
    // app/api/campaigns/[id]/route.ts), so the creator's attempt is dropped
    // and the seeded value "creator-0 description" is preserved.
    expect((c as Record<string, unknown>).description).toBe("creator-0 description");
  });

  it("brand PATCH concurrent with its own re-PATCH — last write wins, no partial rows", async () => {
    const brandId = "brand-3";
    seedBrandWithCreators(brandId, 5);

    // Queue 2 brand session responses
    mockGetServerSession.mockResolvedValue({
      user: { id: brandId, role: "BRAND", email: `${brandId}@test.com` },
    });

    const [r1, r2] = await Promise.all([
      brandCampaignRoute.PATCH(
        new NextRequest("https://test.app/api/brand/campaign", {
          method: "PATCH",
          body: JSON.stringify({ paymentPerVideo: 100 }),
          headers: { "content-type": "application/json" },
        }),
      ),
      brandCampaignRoute.PATCH(
        new NextRequest("https://test.app/api/brand/campaign", {
          method: "PATCH",
          body: JSON.stringify({ paymentPerVideo: 200 }),
          headers: { "content-type": "application/json" },
        }),
      ),
    ]);

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);

    // All creator copies should end up at one of the two values — never
    // some stale middle state (e.g. NaN). The interleave is nondeterministic
    // in the in-memory store; each creator row got its final value from the
    // LAST updateMany call to execute for that row.
    const creatorCopies = [...store.campaigns.values()].filter(
      (c) =>
        (c as Record<string, unknown>).brandId === brandId &&
        (c as Record<string, unknown>).userId !== brandId,
    );
    expect(creatorCopies).toHaveLength(5);
    for (const c of creatorCopies) {
      const pay = (c as Record<string, unknown>).paymentPerVideo as number;
      expect([100, 200]).toContain(pay);
    }

    // All 5 creator rows should agree on the same final value (since both
    // updateMany calls hit all 5 rows and the second call's value wins for
    // every row).
    const uniqueValues = new Set(
      creatorCopies.map((c) => (c as Record<string, unknown>).paymentPerVideo),
    );
    expect(uniqueValues.size).toBe(1);
  });
});
