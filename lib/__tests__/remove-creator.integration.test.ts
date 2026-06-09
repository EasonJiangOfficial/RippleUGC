/**
 * End-to-end behavior test for remove-creator, driven through a small in-memory
 * Prisma stand-in shared by:
 *   - removeCreatorFromOrg           (lib/remove-creator.ts)
 *   - getCommunityMemberIds          (the roster source — community + brand)
 *   - aggregateMemberViewStats       (brand-scoped view counting)
 *
 * Proves the REQUIREMENT end-to-end against the SAME query shapes production
 * uses:
 *   1. before remove: creator is on the roster and their views count for the org;
 *   2. after remove: membership gone (drops off roster) AND brand-scoped views
 *      go to 0 (accounts detached) — while the User + PlatformPost rows survive;
 *   3. re-invite (recreate membership + reattach account) restores both.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const ORG = "org-1";
const OTHER_ORG = "org-2";
const CREATOR = "creator-1";

// ── In-memory store shaped to the exact fields the queries touch ────────────
interface Membership {
  id: string;
  brandId: string;
  creatorId: string;
}
interface Account {
  id: string;
  userId: string;
  campaignId: string | null;
  disconnectedAt: Date | null;
}
interface Campaign {
  id: string;
  brandId: string | null;
}
interface PPost {
  id: string;
  connectedAccountId: string;
  viewCount: number;
  postedAt: Date | null;
  unifiedVideoId: string | null;
}

const db = vi.hoisted(() => ({
  memberships: [] as Membership[],
  accounts: [] as Account[],
  campaigns: [] as Campaign[],
  posts: [] as PPost[],
  users: [] as { id: string }[],
}));

function accountById(id: string): Account | undefined {
  return db.accounts.find((a) => a.id === id);
}
function campaignById(id: string | null): Campaign | undefined {
  return id ? db.campaigns.find((c) => c.id === id) : undefined;
}

// Minimal prisma mock implementing ONLY the operations the three helpers call,
// with the exact `where` semantics they pass.
const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(async (cb: (tx: unknown) => unknown) => cb(mockPrisma)),
  brandMembership: {
    findUnique: vi.fn(
      async ({
        where,
      }: {
        where: { brandId_creatorId: { brandId: string; creatorId: string } };
      }) => {
        const { brandId, creatorId } = where.brandId_creatorId;
        return (
          db.memberships.find(
            (m) => m.brandId === brandId && m.creatorId === creatorId,
          ) ?? null
        );
      },
    ),
    findMany: vi.fn(
      async ({ where }: { where: { brandId: string } }) =>
        db.memberships
          .filter((m) => m.brandId === where.brandId)
          .map((m) => ({ creatorId: m.creatorId })),
    ),
    delete: vi.fn(async ({ where }: { where: { id: string } }) => {
      db.memberships = db.memberships.filter((m) => m.id !== where.id);
      return { id: where.id };
    }),
  },
  connectedAccount: {
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: {
          userId: string;
          disconnectedAt: null;
          campaign: { brandId: string };
        };
        data: { disconnectedAt: Date; campaignId: null };
      }) => {
        let count = 0;
        for (const a of db.accounts) {
          const camp = campaignById(a.campaignId);
          if (
            a.userId === where.userId &&
            a.disconnectedAt === null &&
            camp?.brandId === where.campaign.brandId
          ) {
            a.disconnectedAt = data.disconnectedAt;
            a.campaignId = data.campaignId;
            count++;
          }
        }
        return { count };
      },
    ),
  },
  // aggregateMemberViewStats: platformPost.findMany with a nested
  // connectedAccount filter (userId in / disconnectedAt null / campaign.brandId).
  platformPost: {
    findMany: vi.fn(
      async ({
        where,
      }: {
        where: {
          connectedAccount: {
            userId: { in: string[] };
            disconnectedAt: null;
            campaign?: { brandId: string };
          };
          postedAt?: { gte: Date };
        };
      }) => {
        const ca = where.connectedAccount;
        return db.posts
          .filter((p) => {
            const acc = accountById(p.connectedAccountId);
            if (!acc) return false;
            if (!ca.userId.in.includes(acc.userId)) return false;
            if (acc.disconnectedAt !== null) return false;
            if (ca.campaign) {
              const camp = campaignById(acc.campaignId);
              if (camp?.brandId !== ca.campaign.brandId) return false;
            }
            if (where.postedAt?.gte && (!p.postedAt || p.postedAt < where.postedAt.gte))
              return false;
            return true;
          })
          .map((p) => ({
            viewCount: p.viewCount,
            connectedAccount: { userId: accountById(p.connectedAccountId)!.userId },
            unifiedVideoLink: p.unifiedVideoId
              ? { unifiedVideoId: p.unifiedVideoId }
              : null,
          }));
      },
    ),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { removeCreatorFromOrg } from "@/lib/remove-creator";
import { getCommunityMemberIds } from "@/app/api/community/dashboard/aggregate";
import { aggregateMemberViewStats } from "@/lib/brand-view-stats";

/** Seed: creator is a member of ORG with one account on ORG's campaign + a post. */
function seed() {
  db.users = [{ id: CREATOR }];
  db.memberships = [
    { id: "mem-1", brandId: ORG, creatorId: CREATOR },
    // Decoy membership in ANOTHER org — must never be touched by removing from ORG.
    { id: "mem-2", brandId: OTHER_ORG, creatorId: CREATOR },
  ];
  db.campaigns = [
    { id: "camp-org", brandId: ORG },
    { id: "camp-other", brandId: OTHER_ORG },
  ];
  db.accounts = [
    { id: "acc-1", userId: CREATOR, campaignId: "camp-org", disconnectedAt: null },
    // A second account on the OTHER org's campaign — stays attached.
    { id: "acc-2", userId: CREATOR, campaignId: "camp-other", disconnectedAt: null },
  ];
  db.posts = [
    { id: "pp-1", connectedAccountId: "acc-1", viewCount: 1000, postedAt: new Date("2026-01-01"), unifiedVideoId: null },
    { id: "pp-2", connectedAccountId: "acc-2", viewCount: 500, postedAt: new Date("2026-01-02"), unifiedVideoId: null },
  ];
}

async function brandScopedViews(orgId: string): Promise<number> {
  const agg = await aggregateMemberViewStats([CREATOR], undefined, orgId);
  return agg.byCreator.get(CREATOR)?.totalViews ?? 0;
}

describe("remove-creator end-to-end", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seed();
  });

  it("before remove: creator is on the org roster and their views count for the org", async () => {
    const roster = await getCommunityMemberIds(ORG);
    expect(roster).toContain(CREATOR);
    expect(await brandScopedViews(ORG)).toBe(1000);
  });

  it("after remove: drops off the roster AND org-scoped views go to 0", async () => {
    const result = await removeCreatorFromOrg(ORG, CREATOR);
    expect(result).toEqual({ removed: true, detachedAccounts: 1 });

    // Off THIS org's roster…
    expect(await getCommunityMemberIds(ORG)).not.toContain(CREATOR);
    // …and their views no longer count for THIS org (account detached).
    expect(await brandScopedViews(ORG)).toBe(0);
  });

  it("keeps the creator's User + PlatformPost data (non-destructive)", async () => {
    await removeCreatorFromOrg(ORG, CREATOR);
    // The user row and BOTH posts survive — only the membership + account link
    // were touched.
    expect(db.users.find((u) => u.id === CREATOR)).toBeTruthy();
    expect(db.posts).toHaveLength(2);
    // The account itself still exists (soft-detached), not deleted.
    expect(db.accounts.find((a) => a.id === "acc-1")).toBeTruthy();
  });

  it("IDOR: removing from ORG never touches the creator's OTHER-org membership or account", async () => {
    await removeCreatorFromOrg(ORG, CREATOR);
    // Still a member of the OTHER org…
    expect(await getCommunityMemberIds(OTHER_ORG)).toContain(CREATOR);
    // …and their OTHER-org views still count.
    expect(await brandScopedViews(OTHER_ORG)).toBe(500);
  });

  it("re-invite restores: recreating the membership + reattaching the account brings views back", async () => {
    await removeCreatorFromOrg(ORG, CREATOR);
    expect(await getCommunityMemberIds(ORG)).not.toContain(CREATOR);
    expect(await brandScopedViews(ORG)).toBe(0);

    // Re-invite (mirrors the accept flow: recreate membership + reattach the
    // account to the org's campaign, clearing disconnectedAt).
    db.memberships.push({ id: "mem-3", brandId: ORG, creatorId: CREATOR });
    const acc = db.accounts.find((a) => a.id === "acc-1")!;
    acc.campaignId = "camp-org";
    acc.disconnectedAt = null;

    expect(await getCommunityMemberIds(ORG)).toContain(CREATOR);
    expect(await brandScopedViews(ORG)).toBe(1000);
  });

  it("idempotent: a second remove is a no-op (removed:false, nothing re-detached)", async () => {
    await removeCreatorFromOrg(ORG, CREATOR);
    const second = await removeCreatorFromOrg(ORG, CREATOR);
    expect(second).toEqual({ removed: false, detachedAccounts: 0 });
  });
});
