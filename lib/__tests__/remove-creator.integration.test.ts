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
 *   2. after remove: membership gone (drops off roster), brand-scoped views go to
 *      0 (accounts detached), the creator's brand campaign is unlinked (brandId
 *      cleared), their CreatorPayoutInfo for the org is gone, and the
 *      bidirectional inspiration links are cleaned — while the User +
 *      PlatformPost rows survive;
 *   3. IDOR: removing from ORG never touches the creator's OTHER-org data;
 *   4. concurrent/double remove is safe (no throw, no re-detach);
 *   5. re-invite (recreate membership + relink campaign + reattach account)
 *      restores both.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const ORG = "org-1";
const OTHER_ORG = "org-2";
const CREATOR = "creator-1";
const OTHER_CREATOR = "creator-2";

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
  platform: string;
  username: string;
}
interface Campaign {
  id: string;
  userId: string;
  brandId: string | null;
}
interface PPost {
  id: string;
  connectedAccountId: string;
  viewCount: number;
  postedAt: Date | null;
  unifiedVideoId: string | null;
}
interface PayoutInfo {
  id: string;
  creatorId: string;
  brandId: string;
}
interface PublicCreatorRow {
  id: string;
  platform: string;
  username: string;
}
interface InspSource {
  id: string;
  campaignId: string;
  publicCreatorId: string;
}
// (G1) warmup surfaces, modelled faithfully so the org-scoped teardown can be
// proven end-to-end: a per-post VaWarmupTask reaches a brand only via its
// ScheduledPost.campaignId; a daily WarmupTask via its ConnectedAccount.
interface SPostRow {
  id: string;
  userId: string;
  campaignId: string | null;
}
interface VaWarmupRow {
  id: string;
  scheduledPostId: string;
  vaUserId: string;
  status: "PENDING" | "DONE" | "MISSED";
  claimedAt: Date | null;
  windowEnd: Date;
}
interface DailyWarmupRow {
  id: string;
  creatorUserId: string;
  connectedAccountId: string;
  vaUserId: string;
  day: number;
  status: "PENDING" | "CLAIMED" | "DONE";
  claimedAt: Date | null;
}

const db = vi.hoisted(() => ({
  memberships: [] as Membership[],
  accounts: [] as Account[],
  campaigns: [] as Campaign[],
  posts: [] as PPost[],
  users: [] as { id: string }[],
  payouts: [] as PayoutInfo[],
  publicCreators: [] as PublicCreatorRow[],
  refreshLinks: [] as InspSource[],
  scheduledPosts: [] as SPostRow[],
  vaWarmupTasks: [] as VaWarmupRow[],
  warmupTasks: [] as DailyWarmupRow[],
}));

function accountById(id: string): Account | undefined {
  return db.accounts.find((a) => a.id === id);
}
function campaignById(id: string | null): Campaign | undefined {
  return id ? db.campaigns.find((c) => c.id === id) : undefined;
}

// Minimal prisma mock implementing ONLY the operations the helpers call, with
// the exact `where` semantics they pass.
const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(async (cb: (tx: unknown) => unknown) => cb(mockPrisma)),
  // Lock-order raw locks (community FOR SHARE + opportunity FOR UPDATE, CJ-1) —
  // acquired but not gated on, so an empty result is a faithful stand-in.
  $queryRaw: vi.fn(async () => []),
  brandMembership: {
    findMany: vi.fn(
      async ({ where }: { where: { brandId: string } }) =>
        db.memberships
          .filter((m) => m.brandId === where.brandId)
          .map((m) => ({ creatorId: m.creatorId })),
    ),
    deleteMany: vi.fn(
      async ({
        where,
      }: {
        where: { brandId: string; creatorId: string };
      }) => {
        const before = db.memberships.length;
        db.memberships = db.memberships.filter(
          (m) =>
            !(m.brandId === where.brandId && m.creatorId === where.creatorId),
        );
        return { count: before - db.memberships.length };
      },
    ),
  },
  campaign: {
    findMany: vi.fn(
      async ({
        where,
      }: {
        where: { brandId: string; userId?: string | { not: string } };
      }) => {
        return db.campaigns
          .filter((c) => {
            if (c.brandId !== where.brandId) return false;
            if (where.userId === undefined) return true;
            if (typeof where.userId === "string")
              return c.userId === where.userId;
            return c.userId !== where.userId.not;
          })
          .map((c) => ({ id: c.id, userId: c.userId }));
      },
    ),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: { id: { in: string[] } };
        data: { brandId: null };
      }) => {
        let count = 0;
        for (const c of db.campaigns) {
          if (where.id.in.includes(c.id)) {
            c.brandId = data.brandId;
            count++;
          }
        }
        return { count };
      },
    ),
  },
  connectedAccount: {
    findMany: vi.fn(
      async ({
        where,
        select,
      }: {
        where: {
          userId: string | { in: string[] };
          campaignId?: { in: string[] };
        };
        select?: { id?: boolean };
      }) => {
        // (G1) org-scope account-id resolution: userId is a bare string and
        // campaignId ∈ this org's campaigns; returns account ids for the daily
        // warmup scope. Runs BEFORE the detach nulls campaignId.
        if (select?.id) {
          const camps = where.campaignId?.in ?? [];
          return db.accounts
            .filter(
              (a) =>
                a.userId === where.userId &&
                a.campaignId !== null &&
                camps.includes(a.campaignId),
            )
            .map((a) => ({ id: a.id }));
        }
        // Inspiration resolution: userId ∈ ids → platform/username.
        const ids =
          typeof where.userId === "string"
            ? [where.userId]
            : where.userId.in;
        return db.accounts
          .filter((a) => ids.includes(a.userId))
          .map((a) => ({ platform: a.platform, username: a.username }));
      },
    ),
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
  // (U09) The org's per-creator editor assignments, torn down with the
  // membership. This fake DB models no assignment table, so the delegate only
  // has to exist; the behaviour is asserted in
  // `__tests__/u09-leader-overview-cross-org.test.ts`.
  editorAssignment: {
    deleteMany: vi.fn(async () => ({ count: 0 })),
  },
  creatorPayoutInfo: {
    deleteMany: vi.fn(
      async ({
        where,
      }: {
        where: { creatorId: string; brandId: string };
      }) => {
        const before = db.payouts.length;
        db.payouts = db.payouts.filter(
          (p) =>
            !(p.creatorId === where.creatorId && p.brandId === where.brandId),
        );
        return { count: before - db.payouts.length };
      },
    ),
  },
  publicCreator: {
    findMany: vi.fn(
      async ({
        where,
      }: {
        // The real code passes `username: { equals, mode: "insensitive" }` (see
        // lib/remove-creator.ts publicCreatorIdsForUsers). Emulate BOTH a raw
        // string and that case-insensitive object shape so the match reflects the
        // DB's lower(username) semantics — this mock previously compared the
        // object to a string and silently returned nothing (pre-existing bug that
        // made removedInspirationSources read 0).
        where: {
          OR: {
            platform: string;
            username: string | { equals: string; mode?: string };
          }[];
        };
      }) =>
        db.publicCreators
          .filter((pc) =>
            where.OR.some((o) => {
              if (o.platform !== pc.platform) return false;
              const uname =
                typeof o.username === "string" ? o.username : o.username.equals;
              return uname.toLowerCase() === pc.username.toLowerCase();
            }),
          )
          .map((pc) => ({ id: pc.id })),
    ),
  },
  campaignRefreshLink: {
    deleteMany: vi.fn(
      async ({
        where,
      }: {
        where: {
          campaignId: { in: string[] };
          target: { publicCreatorId: { in: string[] } };
        };
      }) => {
        const before = db.refreshLinks.length;
        const pcIds = where.target.publicCreatorId.in;
        db.refreshLinks = db.refreshLinks.filter(
          (s) =>
            !(
              where.campaignId.in.includes(s.campaignId) &&
              pcIds.includes(s.publicCreatorId)
            ),
        );
        return { count: before - db.refreshLinks.length };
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
  // EditorAssignment teardown. This store models no assignment rows, so the
  // delete is a no-op here and the SELECTIVITY (org-scoped, so a creator who
  // also belongs to another org keeps that org's editor link) is covered by
  // the unit tests in lib/__tests__/remove-creator.test.ts.
  //
  // ⚠️ ADDED 2026-08-18 BECAUSE ITS ABSENCE BROKE THIS FILE, NOT AS A NICETY.
  // `removeCreatorFromOrg` gained an `editorAssignment.deleteMany` call, and a
  // mock missing the model does not fail as "assertion wrong" — every test in
  // the file dies with `Cannot read properties of undefined (reading
  // 'deleteMany')`. A scoped run that skips this file reports green. Any model
  // the function touches must exist here.
  editorAssignment: {
    deleteMany: vi.fn(async () => ({ count: 0 })),
  },
  // (A2) Ultra pool teardown surfaces — no pool rows in these fixtures, so the
  // EditTask/ScheduledPost cleanup is a no-op (selectivity covered by the
  // pool-org-cleanup unit tests).
  editTask: {
    findMany: vi.fn(async () => []),
    updateMany: vi.fn(async () => ({ count: 0 })),
    deleteMany: vi.fn(async () => ({ count: 0 })),
  },
  // Opportunities forced-decline surface — this store models no opportunity
  // applications, so it answers "none" and the forced-decline is a no-op here
  // (the behaviour is proven separately in the opportunities test suite).
  communityOpportunityApplication: {
    findMany: vi.fn(async () => []),
    // Post-CJ-1 the forced-decline is a per-row `update` (returns the committed
    // decisionVersion); no apps here → never called.
    update: vi.fn(async () => ({ decisionVersion: 1 })),
  },
  scheduledPost: { updateMany: vi.fn(async () => ({ count: 0 })) },
  // (G1) Warmup teardown, modelled faithfully so org scoping is provable
  // end-to-end. removeCreatorFromOrg only ever UNASSIGNS (deleteMany), never
  // transfers — updateMany stays a no-op but is asserted un-called by the test.
  vaWarmupTask: {
    updateMany: vi.fn(async () => ({ count: 0 })),
    deleteMany: vi.fn(
      async ({
        where,
      }: {
        where: {
          scheduledPost: { userId: string; campaignId?: { in: string[] } };
          status: string;
          windowEnd: { gte: Date };
        };
      }) => {
        const before = db.vaWarmupTasks.length;
        db.vaWarmupTasks = db.vaWarmupTasks.filter((w) => {
          const sp = db.scheduledPosts.find((p) => p.id === w.scheduledPostId);
          if (!sp) return true; // orphan — keep
          const rel = where.scheduledPost;
          if (sp.userId !== rel.userId) return true;
          if (
            rel.campaignId &&
            !(sp.campaignId !== null && rel.campaignId.in.includes(sp.campaignId))
          )
            return true;
          if (w.status !== where.status) return true;
          if (!(w.windowEnd.getTime() >= where.windowEnd.gte.getTime())) return true;
          return false; // fully matched → delete
        });
        return { count: before - db.vaWarmupTasks.length };
      },
    ),
  },
  warmupTask: {
    deleteMany: vi.fn(
      async ({
        where,
      }: {
        where: {
          creatorUserId: string;
          day: { gte: number };
          status: string;
          claimedAt: null;
          connectedAccountId?: { in: string[] };
        };
      }) => {
        const before = db.warmupTasks.length;
        db.warmupTasks = db.warmupTasks.filter((w) => {
          if (w.creatorUserId !== where.creatorUserId) return true;
          if (!(w.day >= where.day.gte)) return true;
          if (w.status !== where.status) return true;
          if (where.claimedAt === null && w.claimedAt !== null) return true;
          if (
            where.connectedAccountId &&
            !where.connectedAccountId.in.includes(w.connectedAccountId)
          )
            return true;
          return false; // fully matched → delete
        });
        return { count: before - db.warmupTasks.length };
      },
    ),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { removeCreatorFromOrg } from "@/lib/remove-creator";
import { getCommunityMemberIds } from "@/app/api/community/dashboard/aggregate";
import { aggregateMemberViewStats } from "@/lib/brand-view-stats";

/**
 * Seed: creator is a member of ORG with one account on ORG's campaign + a post.
 * A SECOND brand creator (OTHER_CREATOR) shares the org so the bidirectional
 * inspiration links exist in both directions.
 */
function seed() {
  db.users = [{ id: CREATOR }, { id: OTHER_CREATOR }];
  db.memberships = [
    { id: "mem-1", brandId: ORG, creatorId: CREATOR },
    { id: "mem-other", brandId: ORG, creatorId: OTHER_CREATOR },
    // Decoy membership in ANOTHER org — must never be touched by removing from ORG.
    { id: "mem-2", brandId: OTHER_ORG, creatorId: CREATOR },
  ];
  db.campaigns = [
    { id: "camp-org", userId: CREATOR, brandId: ORG },
    { id: "camp-org-other", userId: OTHER_CREATOR, brandId: ORG },
    { id: "camp-other", userId: CREATOR, brandId: OTHER_ORG },
  ];
  db.accounts = [
    {
      id: "acc-1",
      userId: CREATOR,
      campaignId: "camp-org",
      disconnectedAt: null,
      platform: "TIKTOK",
      username: "creator1",
    },
    // A second account on the OTHER org's campaign — stays attached.
    {
      id: "acc-2",
      userId: CREATOR,
      campaignId: "camp-other",
      disconnectedAt: null,
      platform: "INSTAGRAM",
      username: "creator1ig",
    },
    {
      id: "acc-other",
      userId: OTHER_CREATOR,
      campaignId: "camp-org-other",
      disconnectedAt: null,
      platform: "TIKTOK",
      username: "creator2",
    },
  ];
  db.posts = [
    { id: "pp-1", connectedAccountId: "acc-1", viewCount: 1000, postedAt: new Date("2026-01-01"), unifiedVideoId: null },
    { id: "pp-2", connectedAccountId: "acc-2", viewCount: 500, postedAt: new Date("2026-01-02"), unifiedVideoId: null },
  ];
  db.payouts = [
    { id: "pay-1", creatorId: CREATOR, brandId: ORG },
    // Decoy: payout the same creator holds with ANOTHER brand — must survive.
    { id: "pay-2", creatorId: CREATOR, brandId: OTHER_ORG },
  ];
  db.publicCreators = [
    { id: "pc-creator", platform: "TIKTOK", username: "creator1" },
    { id: "pc-creator-ig", platform: "INSTAGRAM", username: "creator1ig" },
    { id: "pc-other", platform: "TIKTOK", username: "creator2" },
  ];
  db.refreshLinks = [
    // (a) THIS creator shown in the OTHER creator's brand campaign.
    { id: "is-1", campaignId: "camp-org-other", publicCreatorId: "pc-creator" },
    // (b) OTHER creator shown in THIS creator's brand campaign.
    { id: "is-2", campaignId: "camp-org", publicCreatorId: "pc-other" },
    // Decoy: an inspiration link in the OTHER org's campaign — must survive.
    { id: "is-3", campaignId: "camp-other", publicCreatorId: "pc-other" },
  ];
  // (G1) Warmup work in BOTH brands the creator belongs to. Removing them from
  // ORG must delete ONLY ORG's pending warmup and leave OTHER_ORG's intact.
  db.scheduledPosts = [
    { id: "sp-org", userId: CREATOR, campaignId: "camp-org" },
    { id: "sp-other", userId: CREATOR, campaignId: "camp-other" },
  ];
  const futureWindow = new Date(Date.now() + 3_600_000);
  db.vaWarmupTasks = [
    { id: "vw-org", scheduledPostId: "sp-org", vaUserId: "va-1", status: "PENDING", claimedAt: null, windowEnd: futureWindow },
    { id: "vw-other", scheduledPostId: "sp-other", vaUserId: "va-1", status: "PENDING", claimedAt: null, windowEnd: futureWindow },
  ];
  const dayNow = Math.floor(Date.now() / 86_400_000);
  db.warmupTasks = [
    { id: "wt-org", creatorUserId: CREATOR, connectedAccountId: "acc-1", vaUserId: "va-1", day: dayNow + 1, status: "PENDING", claimedAt: null },
    { id: "wt-other", creatorUserId: CREATOR, connectedAccountId: "acc-2", vaUserId: "va-1", day: dayNow + 1, status: "PENDING", claimedAt: null },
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
    expect(result.removed).toBe(true);
    expect(result.detachedAccounts).toBe(1);

    // Off THIS org's roster…
    expect(await getCommunityMemberIds(ORG)).not.toContain(CREATOR);
    // …and their views no longer count for THIS org (account detached).
    expect(await brandScopedViews(ORG)).toBe(0);
  });

  it("unlinks the creator's brand campaign for this org (brandId cleared), other-org campaign untouched", async () => {
    const result = await removeCreatorFromOrg(ORG, CREATOR);
    expect(result.unlinkedCampaigns).toBe(1);

    expect(campaignById("camp-org")!.brandId).toBeNull();
    // The OTHER org's campaign keeps its brand link.
    expect(campaignById("camp-other")!.brandId).toBe(OTHER_ORG);
  });

  it("removes the creator's CreatorPayoutInfo for THIS org but keeps their other-brand payout", async () => {
    const result = await removeCreatorFromOrg(ORG, CREATOR);
    expect(result.removedPayoutInfo).toBe(1);

    expect(db.payouts.find((p) => p.brandId === ORG)).toBeUndefined();
    // Payout with the OTHER brand survives.
    expect(db.payouts.find((p) => p.brandId === OTHER_ORG)).toBeTruthy();
  });

  it("cleans the bidirectional inspiration links and leaves none orphaned", async () => {
    const result = await removeCreatorFromOrg(ORG, CREATOR);
    expect(result.removedInspirationSources).toBe(2);

    // (a) THIS creator no longer in the other creator's brand campaign.
    expect(db.refreshLinks.find((s) => s.id === "is-1")).toBeUndefined();
    // (b) OTHER creator no longer in THIS creator's brand campaign.
    expect(db.refreshLinks.find((s) => s.id === "is-2")).toBeUndefined();
    // Decoy in the OTHER org survives.
    expect(db.refreshLinks.find((s) => s.id === "is-3")).toBeTruthy();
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

  // TOMBSTONE + INVERSION (2026-08-08): "(G1) removing from ORG deletes ONLY
  // this org's pending warmup; the creator's OTHER-brand warmup survives".
  // Against a faithful in-memory model it proved end-to-end that a creator who
  // belongs to brands A and B keeps B's per-post `VaWarmupTask` (vw-other) and
  // B's daily `WarmupTask` (wt-other) when removed from A, and that removal is a
  // pure unassign (delete, never transfer). Both tables were dropped with the
  // in-app warmup product. Inverted to prove removal touches neither, and — the
  // property that actually mattered — that the OTHER org's membership survives.
  it("(G1 inverted) removing from ORG touches NO warmup table and leaves the OTHER org's membership intact", async () => {
    await removeCreatorFromOrg(ORG, CREATOR);

    expect(db.vaWarmupTasks.find((w) => w.id === "vw-org")).toBeDefined();
    expect(db.vaWarmupTasks.find((w) => w.id === "vw-other")).toBeDefined();
    expect(db.warmupTasks.find((w) => w.id === "wt-org")).toBeDefined();
    expect(db.warmupTasks.find((w) => w.id === "wt-other")).toBeDefined();
    expect(mockPrisma.vaWarmupTask.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.vaWarmupTask.updateMany).not.toHaveBeenCalled();

    // The cross-org isolation this case guarded is still asserted, on the row
    // that still exists: the creator remains a member of the OTHER org.
    expect(await getCommunityMemberIds(OTHER_ORG)).toContain(CREATOR);
    expect(await getCommunityMemberIds(ORG)).not.toContain(CREATOR);
  });

  it("concurrent/double remove is safe: second call is removed:false with no re-work, no throw", async () => {
    await removeCreatorFromOrg(ORG, CREATOR);
    const second = await removeCreatorFromOrg(ORG, CREATOR);
    expect(second.removed).toBe(false);
    expect(second.detachedAccounts).toBe(0);
    expect(second.unlinkedCampaigns).toBe(0);
    expect(second.removedPayoutInfo).toBe(0);
    expect(second.removedInspirationSources).toBe(0);
  });

  it("re-invite restores: recreating membership + relinking campaign + reattaching account brings views back", async () => {
    await removeCreatorFromOrg(ORG, CREATOR);
    expect(await getCommunityMemberIds(ORG)).not.toContain(CREATOR);
    expect(await brandScopedViews(ORG)).toBe(0);

    // Re-invite (mirrors the accept flow: recreate membership + relink campaign
    // to the brand + reattach the account, clearing disconnectedAt).
    db.memberships.push({ id: "mem-3", brandId: ORG, creatorId: CREATOR });
    campaignById("camp-org")!.brandId = ORG;
    const acc = db.accounts.find((a) => a.id === "acc-1")!;
    acc.campaignId = "camp-org";
    acc.disconnectedAt = null;

    expect(await getCommunityMemberIds(ORG)).toContain(CREATOR);
    expect(await brandScopedViews(ORG)).toBe(1000);
  });
});
