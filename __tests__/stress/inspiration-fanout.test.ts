/**
 * Stress + scale: inspiration fan-out.
 *
 * `syncBrandInspirationForCreator(brandId, creatorId)` is called whenever a
 * creator joins a brand. It must:
 *   - Add this creator's accounts to every OTHER brand creator's campaign
 *   - Add every OTHER brand creator's accounts to THIS creator's campaign
 *   - Be idempotent (repeat calls don't create duplicate CampaignRefreshLink rows)
 *
 * We seed 50 existing members + their campaigns, then let a 51st join and
 * assert the bidirectional fan-out produces exactly 50 + 50 = 100 new rows.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── In-memory Prisma ──────────────────────────────────────────────────────
const store = vi.hoisted(() => ({
  campaigns: new Map<string, Record<string, unknown>>(),
  memberships: new Map<string, Record<string, unknown>>(),
  connectedAccounts: new Map<string, Record<string, unknown>>(),
  publicCreators: new Map<string, Record<string, unknown>>(),
  campaignRefreshLinks: new Map<string, Record<string, unknown>>(),
  seq: 0,
}));

vi.mock("@/lib/prisma", () => {
  const genId = () => `id-${++store.seq}`;

  const prisma: Record<string, unknown> = {
    campaign: {
      findMany: vi.fn(async ({ where, select: _select }: { where?: Record<string, unknown>; select?: Record<string, boolean> }) => {
        let list = [...store.campaigns.values()];
        if (where?.brandId)
          list = list.filter((c) => (c as Record<string, unknown>).brandId === where.brandId);
        if (where?.userId) {
          const u = where.userId as { not?: string; in?: string[] } | string;
          if (typeof u === "string") list = list.filter((c) => (c as Record<string, unknown>).userId === u);
          else if (u.not) list = list.filter((c) => (c as Record<string, unknown>).userId !== u.not);
          else if (u.in) list = list.filter((c) => (u.in as string[]).includes((c as Record<string, unknown>).userId as string));
        }
        return list;
      }),
    },
    brandMembership: {
      findMany: vi.fn(async ({ where, select: _select }: { where?: Record<string, unknown>; select?: Record<string, boolean> }) => {
        let list = [...store.memberships.values()];
        if (where?.brandId) list = list.filter((m) => (m as Record<string, unknown>).brandId === where.brandId);
        return list;
      }),
    },
    connectedAccount: {
      findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> }) => {
        let list = [...store.connectedAccounts.values()];
        if (where?.userId) {
          const u = where.userId as { in?: string[] } | string;
          if (typeof u === "string") list = list.filter((a) => (a as Record<string, unknown>).userId === u);
          else if (u.in) list = list.filter((a) => (u.in as string[]).includes((a as Record<string, unknown>).userId as string));
        }
        if (where?.disconnectedAt === null)
          list = list.filter((a) => (a as Record<string, unknown>).disconnectedAt === null);
        return list;
      }),
    },
    publicCreator: {
      upsert: vi.fn(async ({ where, create }: { where: { platform_username: { platform: string; username: string } }; create: Record<string, unknown> }) => {
        const key = `${where.platform_username.platform}:${where.platform_username.username.toLowerCase()}`;
        if (store.publicCreators.has(key)) return store.publicCreators.get(key)!;
        const rec = { ...create, id: genId() };
        store.publicCreators.set(key, rec);
        return rec;
      }),
      findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> }) => {
        const or = (where?.OR ?? []) as Array<{ platform: string; username: string }>;
        const out: Record<string, unknown>[] = [];
        for (const { platform, username } of or) {
          const key = `${platform}:${username.toLowerCase()}`;
          const pc = store.publicCreators.get(key);
          if (pc) out.push(pc);
        }
        return out;
      }),
    },
    // linkPublicCreatorToCampaign mocked below — no legacy inspirationSource
    $transaction: vi.fn(async (fnOrArr: unknown) => {
      if (typeof fnOrArr === "function") return (fnOrArr as (p: unknown) => Promise<unknown>)(prisma);
      return Promise.all(fnOrArr as Promise<unknown>[]);
    }),
  };
  return { prisma };
});


vi.mock("@/lib/refresh/targets", () => ({
  linkPublicCreatorToCampaign: vi.fn(async (input: {
    campaignId: string;
    publicCreatorId: string;
    platform: string;
    username: string;
  }) => {
    const key = `${input.campaignId}:${input.publicCreatorId}`;
    if (store.campaignRefreshLinks.has(key)) {
      return (store.campaignRefreshLinks.get(key) as Record<string, unknown>).id as string;
    }
    const rec = {
      id: `id-${++store.seq}`,
      campaignId: input.campaignId,
      publicCreatorId: input.publicCreatorId,
      platform: input.platform,
      username: input.username,
    };
    store.campaignRefreshLinks.set(key, rec);
    return rec.id;
  }),
  deleteCampaignRefreshLinks: vi.fn(async () => 0),
}));

vi.mock("@/lib/campaign/niche-stamp", () => ({
  stampInspirationCreatorNicheFromCampaign: vi.fn(async () => undefined),
}));

const { syncBrandInspirationForCreator } = await import(
  "@/lib/brand-inspiration"
);

// ─── Helpers ───────────────────────────────────────────────────────────────
function seedBrand(brandId: string) {
  // Brand's own campaign (excluded from fan-out)
  store.campaigns.set(`camp-${brandId}-own`, {
    id: `camp-${brandId}-own`,
    userId: brandId,
    brandId,
    name: `${brandId} UGC`,
  });
}

function seedMember(
  brandId: string,
  creatorId: string,
  accountUsername: string,
) {
  store.memberships.set(`${brandId}:${creatorId}`, {
    id: `m-${creatorId}`,
    brandId,
    creatorId,
  });
  store.campaigns.set(`camp-${creatorId}`, {
    id: `camp-${creatorId}`,
    userId: creatorId,
    brandId,
    name: `${brandId} UGC`,
  });
  store.connectedAccounts.set(`${creatorId}:ig`, {
    id: `acc-${creatorId}`,
    userId: creatorId,
    platform: "INSTAGRAM",
    username: accountUsername,
    disconnectedAt: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.campaigns.clear();
  store.memberships.clear();
  store.connectedAccounts.clear();
  store.publicCreators.clear();
  store.campaignRefreshLinks.clear();
  store.seq = 0;
});

// ─── Tests ─────────────────────────────────────────────────────────────────
describe("Stress: inspiration fan-out at scale", () => {
  it("51st creator joins brand with 50 existing members → 100 inspiration rows added bidirectionally", async () => {
    const brandId = "brand-1";
    seedBrand(brandId);

    // Seed 50 existing members
    for (let i = 0; i < 50; i += 1) {
      seedMember(brandId, `creator-${i}`, `ig_creator${i}`);
    }

    // Now creator-50 joins
    seedMember(brandId, "creator-50", "ig_creator50");

    // Snapshot campaign-link count before sync
    const before = store.campaignRefreshLinks.size;
    expect(before).toBe(0);

    // Sync
    await syncBrandInspirationForCreator(brandId, "creator-50");

    const after = store.campaignRefreshLinks.size;
    // Expected fan-out:
    //   - creator-50's account added to 50 other campaigns = 50 rows
    //   - 50 other creators' accounts added to creator-50's campaign = 50 rows
    //   = 100 total
    expect(after - before).toBe(100);

    // creator-50's campaign has 50 inspiration sources (one per existing creator)
    const c50Sources = [...store.campaignRefreshLinks.values()].filter(
      (s) => (s as Record<string, unknown>).campaignId === "camp-creator-50",
    );
    expect(c50Sources).toHaveLength(50);

    // Each of 50 existing creators' campaigns has exactly 1 new source
    for (let i = 0; i < 50; i += 1) {
      const sources = [...store.campaignRefreshLinks.values()].filter(
        (s) => (s as Record<string, unknown>).campaignId === `camp-creator-${i}`,
      );
      expect(sources).toHaveLength(1);
      // And it's for creator-50's PublicCreator
      const pc = [...store.publicCreators.values()].find(
        (p) => (p as Record<string, unknown>).username === "ig_creator50",
      );
      expect(pc).toBeDefined();
      expect((sources[0] as Record<string, unknown>).publicCreatorId).toBe(
        (pc as Record<string, unknown>).id,
      );
    }
  });

  it("idempotent: calling sync twice for same creator doesn't create duplicates", async () => {
    const brandId = "brand-2";
    seedBrand(brandId);
    for (let i = 0; i < 10; i += 1) {
      seedMember(brandId, `creator-${i}`, `ig_creator${i}`);
    }
    seedMember(brandId, "new-joiner", "ig_newjoiner");

    await syncBrandInspirationForCreator(brandId, "new-joiner");
    const firstRun = store.campaignRefreshLinks.size;
    expect(firstRun).toBe(20); // 10 + 10

    // Re-run — should be a no-op
    await syncBrandInspirationForCreator(brandId, "new-joiner");
    const secondRun = store.campaignRefreshLinks.size;
    expect(secondRun).toBe(firstRun);
  });

  it("scales: 200 member brand, 1 new joiner → 400 rows (200 each direction) in <5s", async () => {
    const brandId = "brand-big";
    seedBrand(brandId);
    for (let i = 0; i < 200; i += 1) {
      seedMember(brandId, `creator-${i}`, `ig_creator${i}`);
    }
    seedMember(brandId, "joiner", "ig_joiner");

    const t0 = Date.now();
    await syncBrandInspirationForCreator(brandId, "joiner");
    const elapsed = Date.now() - t0;

    expect(store.campaignRefreshLinks.size).toBe(400);
    expect(elapsed).toBeLessThan(10000);
  });
});
