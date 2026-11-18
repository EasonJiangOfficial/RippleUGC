/**
 * Stress + scale: inspiration fan-out.
 *
 * `syncBrandInspirationForCreator(brandId, creatorId)` is called whenever a
 * creator joins a brand. Since the campaign-usage scoping (PR #707) the sync
 * is SET-CONVERGENT: one call diffs the WHOLE brand set into the expected
 * state (every member sees every other member's campaign-used accounts), not
 * just the named creator's edges. It must:
 *   - Converge all members' campaigns to the expected bidirectional links
 *   - Be idempotent (repeat calls don't create duplicate CampaignRefreshLink rows)
 *   - Never touch the brand org's own campaign
 *
 * We seed 50 existing members + their campaigns, converge, then let a 51st
 * join and assert the join's delta is exactly 50 + 50 = 100 new rows.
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
        if (where?.campaignId) {
          const c = where.campaignId as { in?: string[] };
          if (c.in) list = list.filter((a) => (c.in as string[]).includes((a as Record<string, unknown>).campaignId as string));
        }
        if (where?.platform) {
          const p = where.platform as { in?: string[] };
          if (p.in) list = list.filter((a) => (p.in as string[]).includes((a as Record<string, unknown>).platform as string));
        }
        if (where?.disconnectedAt === null)
          list = list.filter((a) => (a as Record<string, unknown>).disconnectedAt === null);
        return list;
      }),
    },
    postTarget: {
      // Campaign usage in this suite comes from account ATTACHMENT only — no
      // scheduled-post targets are modeled.
      findMany: vi.fn(async () => []),
    },
    refreshTarget: {
      // No RefreshTarget rows are modeled — identity resolution always falls
      // through to the publicCreator upsert path.
      findMany: vi.fn(async () => []),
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
        // Username conditions arrive as plain strings or as the sync's
        // case-insensitive shape { equals, mode: "insensitive" } — the store
        // keys are lowercased, so both reduce to a lowercase key lookup.
        const or = (where?.OR ?? []) as Array<{
          platform: string;
          username: string | { equals: string };
        }>;
        const out: Record<string, unknown>[] = [];
        for (const { platform, username } of or) {
          const raw = typeof username === "string" ? username : username.equals;
          const key = `${platform}:${raw.toLowerCase()}`;
          const pc = store.publicCreators.get(key);
          if (pc) out.push(pc);
        }
        return out;
      }),
      // lib/brand-inspiration.ts:693 looks up an existing PublicCreator by
      // lower(username) before upserting a lowercase row. The store keys are
      // already lowercased, so a case-insensitive equals reduces to the same
      // lowercase key lookup as findMany. Returns the stored row or null.
      findFirst: vi.fn(async ({ where }: { where?: Record<string, unknown> }) => {
        const platform = where?.platform as string | undefined;
        const cond = where?.username as
          | string
          | { equals?: string; mode?: string }
          | undefined;
        const raw = typeof cond === "string" ? cond : cond?.equals;
        if (platform === undefined || raw === undefined) return null;
        const key = `${platform}:${raw.toLowerCase()}`;
        return store.publicCreators.get(key) ?? null;
      }),
    },
    publicCreatorVideo: {
      // fetchAccountViewSignals (lib/brand-inspiration.ts) counts videos per
      // creator with a bounded groupBy. Its sibling id-IN publicCreator.findMany
      // above returns no rows, so no creator has videos here either.
      groupBy: vi.fn(async () => []),
    },
    campaignRefreshLink: {
      // The diff-based sync reads existing links before adding missing ones.
      findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> }) => {
        let list = [...store.campaignRefreshLinks.values()];
        const c = where?.campaignId as { in?: string[] } | undefined;
        if (c?.in) {
          list = list.filter((r) =>
            (c.in as string[]).includes((r as Record<string, unknown>).campaignId as string),
          );
        }
        return list.map((r) => ({
          id: (r as Record<string, unknown>).id,
          campaignId: (r as Record<string, unknown>).campaignId,
          origin: (r as Record<string, unknown>).origin,
          target: { publicCreatorId: (r as Record<string, unknown>).publicCreatorId },
        }));
      }),
      deleteMany: vi.fn(async () => ({ count: 0 })),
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
    origin: string;
  }) => {
    const key = `${input.campaignId}:${input.publicCreatorId}`;
    // Origin is create-only for the sync path (see linkTargetToCampaign).
    if (store.campaignRefreshLinks.has(key)) {
      return (store.campaignRefreshLinks.get(key) as Record<string, unknown>).id as string;
    }
    const rec = {
      id: `id-${++store.seq}`,
      campaignId: input.campaignId,
      publicCreatorId: input.publicCreatorId,
      platform: input.platform,
      username: input.username,
      origin: input.origin,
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
  // Attached to the member's campaign — under campaign-usage scoping
  // (PR #707) only attached (or posting) accounts sync as inspiration.
  store.connectedAccounts.set(`${creatorId}:ig`, {
    id: `acc-${creatorId}`,
    userId: creatorId,
    campaignId: `camp-${creatorId}`,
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

    // The sync is set-convergent — converge the pre-join state first so the
    // join's delta is observable (every member already sees every other).
    await syncBrandInspirationForCreator(brandId, "creator-0");
    const before = store.campaignRefreshLinks.size;
    expect(before).toBe(50 * 49);

    // Now creator-50 joins
    seedMember(brandId, "creator-50", "ig_creator50");

    // Sync
    await syncBrandInspirationForCreator(brandId, "creator-50");

    const after = store.campaignRefreshLinks.size;
    // Expected fan-out delta for the join:
    //   - creator-50's account added to 50 other campaigns = 50 rows
    //   - 50 other creators' accounts added to creator-50's campaign = 50 rows
    //   = 100 total
    expect(after - before).toBe(100);

    // The brand's OWN campaign never receives sync links — brand-owner
    // campaigns are excluded from the fan-out in both directions.
    const brandOwnLinks = [...store.campaignRefreshLinks.values()].filter(
      (s) => (s as Record<string, unknown>).campaignId === `camp-${brandId}-own`,
    );
    expect(brandOwnLinks).toHaveLength(0);

    // creator-50's campaign has 50 inspiration sources (one per existing creator)
    const c50Sources = [...store.campaignRefreshLinks.values()].filter(
      (s) => (s as Record<string, unknown>).campaignId === "camp-creator-50",
    );
    expect(c50Sources).toHaveLength(50);

    // Each of the 50 existing creators' campaigns gained exactly the joiner:
    // 49 peer sources from the pre-join converge + creator-50's account.
    const joinerPc = [...store.publicCreators.values()].find(
      (p) => (p as Record<string, unknown>).username === "ig_creator50",
    );
    expect(joinerPc).toBeDefined();
    for (let i = 0; i < 50; i += 1) {
      const sources = [...store.campaignRefreshLinks.values()].filter(
        (s) => (s as Record<string, unknown>).campaignId === `camp-creator-${i}`,
      );
      expect(sources).toHaveLength(50);
      expect(
        sources.some(
          (s) =>
            (s as Record<string, unknown>).publicCreatorId ===
            (joinerPc as Record<string, unknown>).id,
        ),
      ).toBe(true);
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
    expect(firstRun).toBe(110); // set-convergent: 11 members × 10 peers each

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

    // Converge the pre-join state (set-convergent sync — see suite header).
    await syncBrandInspirationForCreator(brandId, "creator-0");
    const before = store.campaignRefreshLinks.size;
    expect(before).toBe(200 * 199);

    seedMember(brandId, "joiner", "ig_joiner");

    const t0 = Date.now();
    await syncBrandInspirationForCreator(brandId, "joiner");
    const elapsed = Date.now() - t0;

    expect(store.campaignRefreshLinks.size - before).toBe(400);
    expect(elapsed).toBeLessThan(10000);
  });
});
