/**
 * Integration flow: pay cycle close + creator aggregation.
 *
 * Setup: brand with 3 creators in its UGC program; each has different
 * video counts and view counts inside a given period. Close a pay cycle
 * and verify PayCycleEntry records have correct basePay + bonusPay.
 *
 * Note: closePayCycle computes totals from ScheduledPost/PostTarget. It
 * does NOT automatically write Payment records — so GET /api/brand/creators
 * `totalPaid` remains 0 until real Payments are inserted. We seed a payment
 * manually to test the aggregation wiring.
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
  memberships: new Map<string, any>(),
  posts: new Map<string, any>(),
  payCycles: new Map<string, any>(),
  payCycleEntries: new Map<string, any>(), // key: `${cycleId}:${creatorId}`
  payments: new Map<string, any>(),
  seq: 0,
}));

// Legacy (non-Connect) close path — keep the Connect toggle OFF. Per-creator
// rails: resolveRailFacts also reads the Wise switch + launch gate; OFF keeps
// the Wise lane unready so every creator stays on the LEGACY path.
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: vi.fn(async () => false),
  getWisePayoutsEnabled: vi.fn(async () => false),
  getPayoutLaunchAllowlist: vi.fn(async () => []),
  getSiteSettings: vi.fn(async () => ({ cyclePayoutMode: "CYCLE_ONLY", maturityWindowDays: 14 })),
  invalidateSettingsCache: vi.fn(),
}));

vi.mock("@/lib/prisma", () => {
  const genId = () => `id-${++store.seq}`;
  const prisma = {
    // GET /api/brand/creators calls getPublicProfileUrls (#419), which reads
    // prisma.portfolio.findMany for the "View profile" links. Stub it empty.
    portfolio: { findMany: vi.fn(async () => []) },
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
      findUnique: vi.fn(async ({ where, select }: any) => {
        const c = store.campaigns.get(where.id);
        if (!c) return null;
        if (!select) return c;
        const out: any = {};
        for (const k of Object.keys(select))
          if (select[k]) out[k] = (c as any)[k] ?? null;
        return out;
      }),
      findFirst: vi.fn(async ({ where, orderBy }: any) => {
        let list = [...store.campaigns.values()];
        if (where?.brandId) list = list.filter((c) => c.brandId === where.brandId);
        if (where?.userId) list = list.filter((c) => c.userId === where.userId);
        if (orderBy?.createdAt === "asc") list.sort((a, b) => +a.createdAt - +b.createdAt);
        return list[0] ?? null;
      }),
      // The roster's DEAL chips: this brand's own non-archived campaigns,
      // keyed by the owning creator's `userId`.
      findMany: vi.fn(async ({ where, select }: any) => {
        let list = [...store.campaigns.values()];
        if (where?.userId?.in) list = list.filter((c) => where.userId.in.includes(c.userId));
        if (where?.brandId) list = list.filter((c) => c.brandId === where.brandId);
        if (where?.archivedAt === null) list = list.filter((c) => !c.archivedAt);
        if (!select) return list;
        return list.map((c) => {
          const out: any = {};
          for (const k of Object.keys(select)) {
            if (!select[k]) continue;
            out[k] = k === "brand" ? null : ((c as any)[k] ?? null);
          }
          return out;
        });
      }),
    },
    brandMembership: {
      findMany: vi.fn(async ({ where, include, orderBy }: any) => {
        let list = [...store.memberships.values()].filter(
          (m) => m.brandId === where.brandId
        );
        if (orderBy?.joinedAt === "desc") list.sort((a, b) => +b.joinedAt - +a.joinedAt);
        if (!include?.creator) return list;
        return list.map((m) => ({ ...m, creator: store.users.get(m.creatorId) ?? null }));
      }),
    },
    scheduledPost: {
      findMany: vi.fn(async ({ where, select, include }: any) => {
        let list = [...store.posts.values()];
        if (where?.campaignId) list = list.filter((p) => p.campaignId === where.campaignId);
        // The service passes `status: { in: [...] }` (PUBLISHED +
        // PARTIALLY_PUBLISHED). A plain string is supported defensively.
        if (where?.status) {
          const statusFilter = where.status;
          list = list.filter((p) =>
            typeof statusFilter === "string"
              ? p.status === statusFilter
              : statusFilter.in.includes(p.status),
          );
        }
        if (where?.userId?.in) list = list.filter((p) => where.userId.in.includes(p.userId));
        if (where?.targets?.some?.publishedAt) {
          // Upper bound is `lt` (exclusive) in the current service; `lte` is
          // also supported for any legacy caller.
          const { gte, lt, lte } = where.targets.some.publishedAt;
          list = list.filter((p) =>
            p.targets.some((t: any) => {
              if (!t.publishedAt) return false;
              if (gte && t.publishedAt < gte) return false;
              if (lt && t.publishedAt >= lt) return false;
              if (lte && t.publishedAt > lte) return false;
              return true;
            })
          );
        }
        return list.map((p) => {
          if (include?.targets) return { ...p, targets: p.targets };
          if (select) {
            const out: any = {};
            for (const k of Object.keys(select)) {
              if (!select[k]) continue;
              if (k === "targets" && select.targets?.select?.viewCount) {
                out.targets = p.targets.map((t: any) => ({ viewCount: t.viewCount ?? 0 }));
              } else {
                out[k] = p[k];
              }
            }
            return out;
          }
          return p;
        });
      }),
    },
    postTarget: {
      aggregate: vi.fn(async () => ({ _sum: { viewCount: 0 } })),
      groupBy: vi.fn(async () => []),
    },
    connectedAccount: {
      findMany: vi.fn(async () => []),
    },
    payCycle: {
      findUnique: vi.fn(async ({ where, include }: any) => {
        const c = store.payCycles.get(where.id);
        if (!c) return null;
        if (!include) return c;
        const hydrated: any = { ...c };
        if (include.campaign) {
          hydrated.campaign = {
            paymentPerVideo: store.campaigns.get(c.campaignId)?.paymentPerVideo ?? 0,
            basePayMinViews: store.campaigns.get(c.campaignId)?.basePayMinViews ?? 0,
            viewBonuses: store.campaigns.get(c.campaignId)?.viewBonuses ?? [],
            viewBonusMode: store.campaigns.get(c.campaignId)?.viewBonusMode ?? "ADD",
          };
        }
        if (include.entries) {
          hydrated.entries = [...store.payCycleEntries.values()]
            .filter((e) => e.payCycleId === c.id)
            .map((e) => ({
              ...e,
              creator: {
                name: store.users.get(e.creatorId)?.name,
                image: store.users.get(e.creatorId)?.image,
              },
            }));
        }
        return hydrated;
      }),
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: any) => {
        const id = genId();
        const rec = { ...data, id, createdAt: new Date(), totalAmount: 0 };
        store.payCycles.set(id, rec);
        return rec;
      }),
      update: vi.fn(async ({ where, data, include }: any) => {
        const existing = store.payCycles.get(where.id);
        if (!existing) throw new Error("Not found");
        const updated = { ...existing, ...data };
        store.payCycles.set(where.id, updated);
        // closePayCycle's final update requests include:{ entries } — hydrate
        // them so the close route's `closed.entries.map(...)` has data.
        if (include?.entries) {
          return {
            ...updated,
            entries: [...store.payCycleEntries.values()]
              .filter((e) => e.payCycleId === updated.id)
              .map((e) => ({
                ...e,
                creator: {
                  name: store.users.get(e.creatorId)?.name,
                  image: store.users.get(e.creatorId)?.image,
                },
              })),
          };
        }
        return updated;
      }),
    },
    // Durable pay claims (owner ruling 2026-08-13): the shared video-group
    // resolver reads this table to exclude already-paid identities, and the
    // close writes it. Empty = nothing claimed yet, the pre-claim behaviour
    // these tests were written against.
    payCycleVideoClaim: {
      findMany: vi.fn(async () => []),
      createMany: vi.fn(async () => ({ count: 0 })),
    },
    platformPost: {
      // The close now reads platformPost ONLY (the shared eligible-posts
      // selector). Derive one PlatformPost row per seeded ScheduledPost target,
      // scoped to the brand's campaigns and the cycle's exclusive postedAt
      // window [gte, lt). Snapshot columns are null so every row falls back to
      // the campaign's current rate (the legacy pre-snapshot expectations).
      findMany: vi.fn(async ({ where }: any) => {
        const gte = where?.postedAt?.gte;
        const lt = where?.postedAt?.lt;
        const brandId = where?.connectedAccount?.campaign?.brandId;
        const rows: any[] = [];
        for (const p of store.posts.values()) {
          if (p.status !== "PUBLISHED") continue;
          if (brandId) {
            const camp = store.campaigns.get(p.campaignId);
            if (!camp || camp.brandId !== brandId) continue;
          }
          for (const t of p.targets) {
            const postedAt = t.publishedAt;
            if (!postedAt) continue;
            if (gte && postedAt < gte) continue;
            if (lt && postedAt >= lt) continue;
            rows.push({
              id: `${p.id}:pp`,
              platform: "instagram",
              viewCount: t.viewCount ?? 0,
              mediaUrl: null,
              postedAt,
              excludeFromEarnings: false,
              markedIrrelevantAt: null,
              paymentPerVideoSnapshot: null,
              basePayMinViewsSnapshot: 0,
              viewBonusesSnapshot: null,
              viewBonusModeSnapshot: "REPLACE",
              cpmRateSnapshot: null,
              cpmViewUnitSnapshot: 1000,
              cpmCapViewsSnapshot: null,
              cpmTiersSnapshot: null,
              cpmModeSnapshot: "ADD",
              cpmMinViewsSnapshot: null,
              tierEvaluationModeSnapshot: "PER_VIDEO",
              manualEarningsOverride: null,
              overrideSource: null,
              unifiedVideoLink: null,
              connectedAccount: { userId: p.userId, campaign: null },
            });
          }
        }
        return rows;
      }),
    },
    payCycleEntry: {
      upsert: vi.fn(async ({ where, create, update }: any) => {
        const key = `${where.payCycleId_creatorId.payCycleId}:${where.payCycleId_creatorId.creatorId}`;
        if (store.payCycleEntries.has(key)) {
          const merged = { ...store.payCycleEntries.get(key), ...update };
          store.payCycleEntries.set(key, merged);
          return merged;
        }
        const rec = { ...create, id: genId(), createdAt: new Date() };
        store.payCycleEntries.set(key, rec);
        return rec;
      }),
      findMany: vi.fn(async ({ where }: any) => {
        return [...store.payCycleEntries.values()].filter(
          (e: any) => !where?.payCycleId || e.payCycleId === where.payCycleId,
        );
      }),
      // calculatePayCycleEntries prunes stale entries (creators no longer in
      // the recomputed set) via deleteMany with a `notIn` creatorId filter.
      deleteMany: vi.fn(async ({ where }: any) => {
        const notIn: string[] = where?.creatorId?.notIn ?? [];
        let count = 0;
        for (const [key, e] of [...store.payCycleEntries.entries()]) {
          if (e.payCycleId === where.payCycleId && !notIn.includes(e.creatorId)) {
            store.payCycleEntries.delete(key);
            count++;
          }
        }
        return { count };
      }),
      // Re-derives payCycle.totalAmount by summing totalPay over entries.
      aggregate: vi.fn(async ({ where }: any) => {
        let sum = 0;
        for (const e of store.payCycleEntries.values()) {
          if (e.payCycleId === where.payCycleId) sum += Number(e.totalPay ?? 0);
        }
        return { _sum: { totalPay: sum } };
      }),
    },
    payment: {
      groupBy: vi.fn(async ({ where }: any) => {
        const byCreator = new Map<string, number>();
        for (const p of store.payments.values()) {
          if (where?.brandId && p.brandId !== where.brandId) continue;
          if (where?.campaignId && p.campaignId !== where.campaignId) continue;
          if (where?.status?.in && !where.status.in.includes(p.status)) continue;
          if (where?.creatorId?.in && !where.creatorId.in.includes(p.creatorId)) continue;
          byCreator.set(p.creatorId, (byCreator.get(p.creatorId) ?? 0) + p.amount);
        }
        return [...byCreator.entries()].map(([creatorId, amount]) => ({
          creatorId,
          _sum: { amount },
        }));
      }),
      aggregate: vi.fn(async () => ({ _sum: { amount: 0 } })),
      // closePayCycle (Phase C / WS-F) creates Payment rows per entry. Its
      // read-based reconcile loads existing rows for the cycle via findMany.
      // Per-creator rails: the close tx stamps railAtClose via updateMany on
      // every close (LEGACY included) — a count-only no-op for this store.
      updateMany: vi.fn(async () => ({ count: 0 })),
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async ({ where }: any) => {
        return [...store.payments.values()].filter(
          (p: any) => !where?.payCycleId || p.payCycleId === where.payCycleId,
        );
      }),
      create: vi.fn(async ({ data }: any) => {
        const rec = { ...data, id: genId(), createdAt: new Date(), status: data.status ?? "PENDING" };
        store.payments.set(rec.id, rec);
        return rec;
      }),
    },
    creatorPayoutInfo: {
      findUnique: vi.fn(async () => null),
    },
    // Escrow epic (U3 round 2, C2): read UNCONDITIONALLY by closePayCycle's
    // era-mutual-exclusion check. This store never sets escrowEnabled on any
    // user, so the escrow branch stays fully inert.
    payCycleFunding: {
      findUnique: vi.fn(async () => null),
    },
    escrowReservation: {
      findUnique: vi.fn(async () => null),
    },
    progressLogEntry: {
      findMany: vi.fn(async () => []),
    },
    // Manual pay-cycle create now runs its overlap RE-CHECK + create inside a
    // boundary-lock transaction. Pass this same in-memory client through as the
    // tx so the create still lands in the store (self-ref, resolved lazily at
    // call time). There is no $executeRaw here, so the best-effort advisory lock
    // no-ops; the in-tx payCycle.findFirst re-check (returns null) is what runs.
    $transaction: async (fn: any) => fn(prisma),
  };
  return { prisma };
});

const brandCreatorsRoute = await import("@/app/api/brand/creators/route");
const payCyclesRoute = await import("@/app/api/brand/pay-cycles/route");
const payCycleCloseRoute = await import("@/app/api/brand/pay-cycles/[id]/close/route");

function asBrand(brandId: string) {
  mockGetServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND", email: "brand@test.com" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.users.clear();
  store.campaigns.clear();
  store.memberships.clear();
  store.posts.clear();
  store.payCycles.clear();
  store.payCycleEntries.clear();
  store.payments.clear();
  store.seq = 0;
});

describe("Flow: pay cycle + creator aggregation", () => {
  it("closes pay cycle and computes per-creator entries correctly", async () => {
    const brandId = "brand-1";
    const campaignId = "camp-1";

    // 3 creators with different video + view counts
    const creators = [
      { id: "c1", videos: 3, viewsPerVideo: 2_000 },   // total 6k views
      { id: "c2", videos: 2, viewsPerVideo: 30_000 },  // total 60k views
      { id: "c3", videos: 1, viewsPerVideo: 150_000 }, // 150k views
    ];
    for (const c of creators) {
      store.users.set(c.id, {
        id: c.id,
        role: "CREATOR",
        email: `${c.id}@test.com`,
        name: c.id.toUpperCase(),
        image: null,
      });
      store.memberships.set(`${brandId}:${c.id}`, {
        id: `m-${c.id}`,
        brandId,
        creatorId: c.id,
        joinedAt: new Date(),
      });
    }
    store.users.set(brandId, { id: brandId, role: "BRAND" });

    store.campaigns.set(campaignId, {
      id: campaignId,
      userId: brandId,
      brandId,
      name: "Acme UGC",
      paymentPerVideo: 50,
      basePayMinViews: 0,
      viewBonusMode: "ADD",
      viewBonuses: [
        { views: 50_000, bonus: 100 },
        { views: 100_000, bonus: 250 },
      ],
    });

    const periodStart = new Date("2026-03-01T00:00:00Z");
    const periodEnd = new Date("2026-03-31T23:59:59Z");

    // Seed published posts for each creator inside the period
    for (const c of creators) {
      for (let i = 0; i < c.videos; i++) {
        const pid = `p-${c.id}-${i}`;
        store.posts.set(pid, {
          id: pid,
          userId: c.id,
          campaignId,
          status: "PUBLISHED",
          targets: [
            {
              viewCount: c.viewsPerVideo,
              publishedAt: new Date("2026-03-15T00:00:00Z"),
            },
          ],
        });
      }
    }

    asBrand(brandId);

    // STEP 1: create pay cycle
    const createReq = new NextRequest("https://test.app/api/brand/pay-cycles", {
      method: "POST",
      body: JSON.stringify({
        campaignId,
        frequency: "MONTHLY",
        periodStart: periodStart.toISOString(),
        periodEnd: periodEnd.toISOString(),
      }),
      headers: { "content-type": "application/json" },
    });
    const createRes = await payCyclesRoute.POST(createReq);
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created.status).toBe("OPEN");

    // STEP 2: close pay cycle
    const closeReq = new NextRequest(
      `https://test.app/api/brand/pay-cycles/${created.id}/close`,
      { method: "POST" }
    );
    const closeRes = await payCycleCloseRoute.POST(closeReq, {
      params: Promise.resolve({ id: created.id }),
    });
    expect(closeRes.status).toBe(200);
    const closed = await closeRes.json();
    expect(closed.status).toBe("CLOSED");

    // STEP 3: verify per-creator entries
    const entries = [...store.payCycleEntries.values()].filter(
      (e) => e.payCycleId === created.id
    );
    expect(entries).toHaveLength(3);

    const byCreator = Object.fromEntries(entries.map((e) => [e.creatorId, e]));

    // Money fields are Prisma.Decimal (audit P1-8) — compare numerically.
    // c1: 3 videos × $50 = 150; 6k total views → no bonus
    expect(Number(byCreator.c1.basePay)).toBe(150);
    expect(Number(byCreator.c1.bonusPay)).toBe(0);
    expect(Number(byCreator.c1.totalPay)).toBe(150);
    expect(byCreator.c1.videoCount).toBe(3);
    expect(byCreator.c1.totalViews).toBe(6_000);

    // c2: 2 × $50 = 100; 60k views → hits 50k bonus ($100)
    expect(Number(byCreator.c2.basePay)).toBe(100);
    expect(Number(byCreator.c2.bonusPay)).toBe(100);
    expect(Number(byCreator.c2.totalPay)).toBe(200);
    expect(byCreator.c2.totalViews).toBe(60_000);

    // c3: 1 × $50 = 50; 150k views → hits 100k bonus ($250)
    expect(Number(byCreator.c3.basePay)).toBe(50);
    expect(Number(byCreator.c3.bonusPay)).toBe(250);
    expect(Number(byCreator.c3.totalPay)).toBe(300);
    expect(byCreator.c3.totalViews).toBe(150_000);

    // STEP 4: totalAmount on cycle
    expect(Number(store.payCycles.get(created.id)?.totalAmount)).toBe(150 + 200 + 300);

    // STEP 5: Simulate that Payments were created downstream (close doesn't auto-insert them).
    //          Seed a Payment for c2 so totalPaid aggregation is non-zero.
    store.payments.set("pay-1", {
      id: "pay-1",
      brandId,
      creatorId: "c2",
      campaignId,
      amount: 200,
      status: "CONFIRMED",
    });

    const creatorsReq = new NextRequest("https://test.app/api/brand/creators");
    const creatorsRes = await brandCreatorsRoute.GET(creatorsReq);
    expect(creatorsRes.status).toBe(200);
    const creatorsBody = await creatorsRes.json();

    const c2Row = creatorsBody.creators.find((c: any) => c.id === "c2");
    expect(c2Row).toBeDefined();
    expect(c2Row.totalPaid).toBe(200);

    const c1Row = creatorsBody.creators.find((c: any) => c.id === "c1");
    expect(c1Row.totalPaid).toBe(0);
  });

  it("rejects pay cycle creation when campaign not owned by brand", async () => {
    const brandId = "brand-1";
    const otherBrand = "brand-2";
    store.users.set(brandId, { id: brandId, role: "BRAND" });
    store.campaigns.set("camp-x", {
      id: "camp-x",
      userId: otherBrand,
      brandId: otherBrand,
      name: "Other",
    });
    asBrand(brandId);

    const req = new NextRequest("https://test.app/api/brand/pay-cycles", {
      method: "POST",
      body: JSON.stringify({
        campaignId: "camp-x",
        frequency: "MONTHLY",
        periodStart: "2026-03-01T00:00:00Z",
        periodEnd: "2026-03-31T23:59:59Z",
      }),
      headers: { "content-type": "application/json" },
    });
    const res = await payCyclesRoute.POST(req);
    expect(res.status).toBe(404);
  });

  it("rejects pay cycle close when status != OPEN", async () => {
    const brandId = "brand-1";
    store.users.set(brandId, { id: brandId, role: "BRAND" });
    store.payCycles.set("pc-1", {
      id: "pc-1",
      brandId,
      campaignId: "c",
      status: "CLOSED",
      periodStart: new Date(),
      periodEnd: new Date(),
    });
    asBrand(brandId);

    const req = new NextRequest(
      "https://test.app/api/brand/pay-cycles/pc-1/close",
      { method: "POST" }
    );
    const res = await payCycleCloseRoute.POST(req, {
      params: Promise.resolve({ id: "pc-1" }),
    });
    expect(res.status).toBe(400);
  });
});
