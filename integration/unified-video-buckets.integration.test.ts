/**
 * The exact-bucket rule (lib/matching/deal-rule.ts) and the multi-deal repair
 * against REAL Postgres: the raw SQL, the FOR UPDATE row lock, the unique
 * link constraint and the cascades are production's, not a double's.
 *
 *   QA_LANE=<lane> scripts/qa/infra/qa.sh vitest -c vitest.integration.config.ts \
 *     integration/unified-video-buckets.integration.test.ts
 *
 * (The lane name must contain "test" so integration/db.ts accepts its DB.)
 * Everything it writes hangs off one user keyed `uvb-<pid>-<time>` and is
 * removed in afterAll.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { makeTestPrisma } from "./db";
import { prisma as appPrisma } from "@/lib/prisma";
import { matchByCaption } from "@/lib/matching/caption-match";
import { splitMixedBucketGroups } from "@/lib/matching/split-mixed-groups";

// The two money routes below run for real against this database; only the
// session / impersonation lookups are stubbed to "the test user, no View-as".
const session = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ userId: session.userId, error: null }),
}));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: async () => ({
    actingUserId: session.userId,
    sessionUserId: session.userId,
    scopeOrgId: null,
    impersonating: false,
    error: null,
  }),
}));
vi.mock("@/lib/community/session-scope", () => ({ sessionControlsCampaign: async () => true }));
import { PATCH as postPayment } from "@/app/api/finances/post-payment/route";
import { updateGroupUnderLock } from "@/app/api/brand/posts/_group-lock";
import { GET as campaignEarnings } from "@/app/api/campaigns/[id]/videos/earnings/route";

const db = makeTestPrisma();
const prefix = `uvb-${process.pid}-${Date.now()}`;
const U = `${prefix}-user`;
const DEAL_A = `${prefix}-deal-a`;
const DEAL_B = `${prefix}-deal-b`;
const PLATFORMS = ["INSTAGRAM", "TIKTOK", "FACEBOOK", "YOUTUBE"] as const;
type P = (typeof PLATFORMS)[number];

/** account id per platform, created once; their campaignId is reset per test. */
const acct = (p: P) => `${prefix}-acct-${p.toLowerCase()}`;
const T0 = new Date("2026-11-01T15:00:00Z");
const CAPTIONS = [
  "morning routine day one with coffee",
  "gym session leg day crushing it",
  "cooking pasta at midnight again",
];

let postSeq = 0;
async function post(p: P, video: number): Promise<string> {
  const id = `${prefix}-post-${String(++postSeq).padStart(3, "0")}`;
  await db.platformPost.create({
    data: {
      id,
      connectedAccountId: acct(p),
      platformPostId: `${id}-native`,
      platform: p,
      mediaType: "VIDEO",
      caption: CAPTIONS[video],
      postedAt: new Date(T0.getTime() + video * 86_400_000),
    },
  });
  return id;
}
async function bind(p: P, campaignId: string | null) {
  await db.connectedAccount.update({ where: { id: acct(p) }, data: { campaignId } });
}
/** Seed an existing group directly, as a past matcher pass left it. */
async function seedGroup(postIds: string[], manual = false): Promise<string> {
  const g = await db.unifiedVideo.create({
    data: {
      userId: U,
      links: { create: postIds.map((platformPostId) => ({ platformPostId, manualOverride: manual })) },
    },
  });
  return g.id;
}
async function groups(): Promise<{ id: string; posts: string[]; deals: string[] }[]> {
  const rows = await db.unifiedVideo.findMany({
    where: { userId: U },
    select: {
      id: true,
      links: { select: { platformPostId: true, platformPost: { select: { connectedAccount: { select: { campaignId: true } } } } } },
    },
    orderBy: { id: "asc" },
  });
  return rows.map((g) => ({
    id: g.id,
    posts: g.links.map((l) => l.platformPostId).sort(),
    deals: [...new Set(g.links.map((l) => l.platformPost.connectedAccount.campaignId))].filter(
      (d): d is string => d !== null,
    ),
  }));
}
/** The invariants every test ends on. */
async function expectInvariants() {
  for (const g of await groups()) {
    expect(g.posts.length, `group ${g.id} has < 2 links`).toBeGreaterThanOrEqual(2);
    expect(g.deals.length, `group ${g.id} spans two deals`).toBeLessThanOrEqual(1);
  }
  expect(await db.matchExclusion.count({ where: { userId: U } })).toBe(0);
}

beforeAll(async () => {
  session.userId = U;
  await db.user.create({ data: { id: U, email: `${prefix}@ripple.test`, role: "CREATOR" } });
  await db.campaign.createMany({
    data: [DEAL_A, DEAL_B].map((id) => ({ id, userId: U, name: id })),
  });
  for (const p of PLATFORMS) {
    await db.connectedAccount.create({
      data: {
        id: acct(p),
        userId: U,
        campaignId: null,
        platform: p,
        platformUserId: `${prefix}-${p}`,
        username: `${prefix}-${p}`,
        accessToken: "encrypted-qa-fixture",
        provider: "POST_FOR_ME",
      },
    });
  }
});

beforeEach(async () => {
  await db.unifiedVideo.deleteMany({ where: { userId: U } });
  await db.platformPost.deleteMany({ where: { connectedAccount: { userId: U } } });
  await db.connectedAccount.updateMany({ where: { userId: U }, data: { campaignId: null } });
});

afterAll(async () => {
  await db.campaign.updateMany({ where: { id: { in: [DEAL_A, DEAL_B] } }, data: { brandId: null } });
  await db.user.deleteMany({ where: { id: `${prefix}-brand` } });
  await db.unifiedVideo.deleteMany({ where: { userId: U } });
  await db.matchExclusion.deleteMany({ where: { userId: U } });
  await db.connectedAccount.deleteMany({ where: { userId: U } });
  await db.campaign.deleteMany({ where: { id: { in: [DEAL_A, DEAL_B] } } });
  await db.user.deleteMany({ where: { id: U } });
  await db.$disconnect();
});

describe("the exact-bucket rule", () => {
  it("groups a no-deal creator's copies: 3 videos -> 3 groups, each counted once", async () => {
    // Meer's shape: every account on no deal, each video on several platforms.
    const v0 = await Promise.all(PLATFORMS.map((p) => post(p, 0)));
    const v1 = await Promise.all(PLATFORMS.map((p) => post(p, 1)));
    const v2 = await Promise.all((["INSTAGRAM", "TIKTOK"] as const).map((p) => post(p, 2)));

    await matchByCaption(U);

    expect((await groups()).map((g) => g.posts)).toEqual(
      expect.arrayContaining([v0.sort(), v1.sort(), v2.sort()]),
    );
    expect(await groups()).toHaveLength(3);
    await expectInvariants();
  });

  it("never groups a deal copy with a no-deal copy, nor deal A with deal B", async () => {
    await bind("INSTAGRAM", DEAL_A);
    await bind("TIKTOK", DEAL_B);
    await Promise.all(PLATFORMS.map((p) => post(p, 0)));

    await matchByCaption(U);

    // Only FACEBOOK + YOUTUBE share a bucket (no deal).
    const g = await groups();
    expect(g).toHaveLength(1);
    expect(g[0].posts).toHaveLength(2);
    expect(g[0].deals).toEqual([]);
    await expectInvariants();
  });

  it("(c) a deal-A copy and a deal-B copy never backfill into an existing no-deal group", async () => {
    const noDeal = await Promise.all((["FACEBOOK", "YOUTUBE"] as const).map((p) => post(p, 0)));
    await matchByCaption(U);
    expect((await groups())[0].posts).toEqual([...noDeal].sort());

    // Same video, now posted on accounts bound to two different deals.
    await bind("INSTAGRAM", DEAL_A);
    await bind("TIKTOK", DEAL_B);
    const dealPosts = await Promise.all((["INSTAGRAM", "TIKTOK"] as const).map((p) => post(p, 0)));
    await matchByCaption(U);

    const g = await groups();
    expect(g).toHaveLength(1);
    expect(g[0].posts).toEqual([...noDeal].sort());
    expect(await db.unifiedVideoLink.count({ where: { platformPostId: { in: dealPosts } } })).toBe(0);
    await expectInvariants();
  });
});

describe("splitMixedBucketGroups", () => {
  it("a rebind to ANOTHER deal splits on the next pass; a rebind to no deal does not", async () => {
    for (const p of PLATFORMS) await bind(p, DEAL_A);
    const v0 = await Promise.all(PLATFORMS.map((p) => post(p, 0)));
    await matchByCaption(U);
    expect((await groups())[0].posts).toEqual([...v0].sort());

    // TikTok moves to deal B: the 4-post group now spans A and B.
    await bind("TIKTOK", DEAL_B);
    await matchByCaption(U);
    let g = await groups();
    expect(g).toHaveLength(1);
    expect(g[0].posts).toHaveLength(3);
    expect(g[0].deals).toEqual([DEAL_A]);

    // YouTube is detached (no deal): one deal + no deal is NOT split (the
    // repair only splits two DIFFERENT deals), and nothing grows it either.
    await bind("YOUTUBE", null);
    await matchByCaption(U);
    g = await groups();
    expect(g).toHaveLength(1);
    expect(g[0].posts).toHaveLength(3);
    expect(await db.unifiedVideoLink.count({ where: { platformPostId: v0[PLATFORMS.indexOf("TIKTOK")] } })).toBe(0);
    await expectInvariants();
  });

  it("splits an auto A + B group (no-deal member kept), leaves deal + no deal, manual and brand-locked groups alone, idempotently", async () => {
    await bind("INSTAGRAM", DEAL_A);
    await bind("TIKTOK", DEAL_A);
    await bind("YOUTUBE", DEAL_B);
    // FACEBOOK stays on no deal.
    const ab = await Promise.all(PLATFORMS.map((p) => post(p, 0)));
    const dealNull = await Promise.all((["INSTAGRAM", "FACEBOOK"] as const).map((p) => post(p, 1)));
    const manual = await Promise.all((["INSTAGRAM", "YOUTUBE"] as const).map((p) => post(p, 1)));
    const locked = await Promise.all((["INSTAGRAM", "YOUTUBE"] as const).map((p) => post(p, 2)));
    await db.platformPost.updateMany({
      where: { id: { in: locked } },
      data: { manualEarningsOverride: 40, overrideSource: "BRAND" },
    });
    const gAb = await seedGroup(ab);
    const gDealNull = await seedGroup(dealNull);
    const gManual = await seedGroup(manual, true);
    const gLocked = await seedGroup(locked);

    // The SQL scan must not even pick the deal + no-deal group: one locked
    // transaction per two-deal group (A+B, manual, brand-locked) and no more.
    const txSpy = vi.spyOn(appPrisma, "$transaction");
    const first = await splitMixedBucketGroups(U);
    expect(txSpy).toHaveBeenCalledTimes(3);
    txSpy.mockRestore();
    expect(first).toEqual({ groupsSplit: 1, groupsDissolved: 0, linksRemoved: 1, groupsSkipped: 2 });

    const byId = new Map((await groups()).map((g) => [g.id, g.posts]));
    const youtube = ab[PLATFORMS.indexOf("YOUTUBE")];
    expect(byId.get(gAb)).toEqual(ab.filter((id) => id !== youtube).sort()); // FB (no deal) kept
    expect(byId.get(gDealNull)).toEqual([...dealNull].sort());
    expect(byId.get(gManual)).toEqual([...manual].sort());
    expect(byId.get(gLocked)).toEqual([...locked].sort());
    expect(await db.unifiedVideoLink.count({ where: { platformPostId: youtube } })).toBe(0);
    expect(await db.matchExclusion.count({ where: { userId: U } })).toBe(0);

    const second = await splitMixedBucketGroups(U);
    expect(second).toEqual({ groupsSplit: 0, groupsDissolved: 0, linksRemoved: 0, groupsSkipped: 2 });
  });

  it("three concurrent passes (Promise.all) split each two-deal group exactly once", async () => {
    await bind("INSTAGRAM", DEAL_A);
    await bind("TIKTOK", DEAL_B);
    await bind("YOUTUBE", DEAL_B);
    const seeded: string[] = [];
    for (const video of [0, 1, 2]) {
      // IG on A + TikTok on B + Facebook on no deal: the 1-1 tie keeps the
      // smaller deal id (A) and the no-deal Facebook, and unlinks the TikTok.
      seeded.push(await seedGroup(await Promise.all((["INSTAGRAM", "TIKTOK", "FACEBOOK"] as const).map((p) => post(p, video)))));
    }
    // And one 1 + 1 two-deal group that must be dissolved exactly once.
    seeded.push(await seedGroup([await post("YOUTUBE", 0), await post("INSTAGRAM", 0)]));

    const results = await Promise.all([
      splitMixedBucketGroups(U),
      splitMixedBucketGroups(U),
      splitMixedBucketGroups(U),
    ]);

    const sum = (k: "groupsSplit" | "groupsDissolved" | "linksRemoved") =>
      results.reduce((n, r) => n + r[k], 0);
    expect(sum("groupsSplit")).toBe(3);
    expect(sum("groupsDissolved")).toBe(1);
    expect(sum("linksRemoved")).toBe(5);
    expect((await groups()).map((g) => g.id).sort()).toEqual(seeded.slice(0, 3).sort());
    await expectInvariants();
  });

  it("decides under the row lock: a writer holding the lock fixes the group first, the split then does nothing", async () => {
    await bind("INSTAGRAM", DEAL_A);
    await bind("TIKTOK", DEAL_B);
    const ids = await Promise.all((["INSTAGRAM", "TIKTOK"] as const).map((p) => post(p, 0)));
    const g = await seedGroup(ids);

    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const lockTaken = new Promise<void>((r) => (locked = r));
    // The same lock the manual link/unlink routes and the merge take.
    const writer = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "UnifiedVideo" WHERE "id" = ${g} FOR UPDATE`;
      locked();
      await held;
      // Meanwhile the coach detaches the TikTok (no deal): one deal again.
      await tx.connectedAccount.update({ where: { id: acct("TIKTOK") }, data: { campaignId: null } });
    });
    await lockTaken;

    const split = splitMixedBucketGroups(U); // scans "two deals", then blocks on the lock
    await new Promise((r) => setTimeout(r, 300));
    release();
    await writer;

    expect(await split).toEqual({ groupsSplit: 0, groupsDissolved: 0, linksRemoved: 0, groupsSkipped: 0 });
    expect((await groups())[0].posts).toEqual([...ids].sort());
  });

  it("death between unlink and regroup: the state is valid, and the next pass regroups", async () => {
    await bind("INSTAGRAM", DEAL_A);
    await bind("TIKTOK", DEAL_A);
    await bind("FACEBOOK", DEAL_B);
    await bind("YOUTUBE", DEAL_B);
    const ids = await Promise.all(PLATFORMS.map((p) => post(p, 0)));
    const g = await seedGroup(ids);

    // The pass "dies" right after the repair: nothing regrouped yet.
    await splitMixedBucketGroups(U);
    let now = await groups();
    expect(now).toHaveLength(1);
    expect(now[0].id).toBe(g);
    expect(now[0].deals).toEqual([DEAL_A]); // 2 + 2 tie -> the smaller deal id
    await expectInvariants(); // no 1-link group, no exclusion

    // The retry (next nightly pass) regroups the freed deal-B pair.
    await matchByCaption(U);
    now = await groups();
    expect(now).toHaveLength(2);
    expect(now.flatMap((x) => x.posts).sort()).toEqual([...ids].sort());
    await expectInvariants();
  });

  it("two full matcher passes at once (Promise.all) both finish, and every post lands in at most one group", async () => {
    const v0 = await Promise.all(PLATFORMS.map((p) => post(p, 0)));
    const v1 = await Promise.all(PLATFORMS.map((p) => post(p, 1)));

    await Promise.all([matchByCaption(U), matchByCaption(U)]);

    const g = await groups();
    expect(g.map((x) => x.posts).sort()).toEqual([[...v0].sort(), [...v1].sort()].sort());
    await expectInvariants();
  });
});

describe("the creator override writer (post-payment) on a mixed group", () => {
  const patch = (body: unknown) =>
    postPayment(
      new NextRequest("http://test/api/finances/post-payment", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  const earnings = async (deal: string) =>
    (await (
      await campaignEarnings(new NextRequest(`http://test/api/campaigns/${deal}/videos/earnings`), {
        params: Promise.resolve({ id: deal }),
      })
    ).json()) as { totalEarnings: number };
  const overrideOf = async (id: string) =>
    (await db.platformPost.findUniqueOrThrow({ where: { id } })).manualEarningsOverride?.toNumber() ?? null;

  it("a SELF override on {A-IG, null-TT} writes ONLY the A copy; after TT joins deal B, B pays nothing extra", async () => {
    await bind("INSTAGRAM", DEAL_A);
    const [ig, tt] = await Promise.all((["INSTAGRAM", "TIKTOK"] as const).map((p) => post(p, 0)));
    const g = await seedGroup([ig, tt]); // a no-deal group after IG was bound to A

    const res = await patch({ earningId: g, paymentOverride: 50 });
    expect(res.status).toBe(200);
    expect((await res.json()).updatedRows).toBe(1);
    expect(await overrideOf(ig)).toBe(50);
    expect(await overrideOf(tt)).toBeNull();

    await bind("TIKTOK", DEAL_B);
    expect((await earnings(DEAL_A)).totalEarnings).toBe(50);
    expect((await earnings(DEAL_B)).totalEarnings).toBe(0);
  });

  it("refuses (409) a group on no deal — nothing written", async () => {
    const ids = await Promise.all((["INSTAGRAM", "TIKTOK"] as const).map((p) => post(p, 0)));
    const g = await seedGroup(ids);
    const res = await patch({ earningId: g, paymentOverride: 50 });
    expect(res.status).toBe(409);
    for (const id of ids) expect(await overrideOf(id)).toBeNull();
  });

  it("RACE: a member removed by a writer holding the UnifiedVideo lock is never written (members re-read under the lock)", async () => {
    await bind("INSTAGRAM", DEAL_A);
    await bind("TIKTOK", DEAL_A);
    const [ig, tt] = await Promise.all((["INSTAGRAM", "TIKTOK"] as const).map((p) => post(p, 0)));
    const g = await seedGroup([ig, tt]);

    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const lockTaken = new Promise<void>((r) => (locked = r));
    // A concurrent group writer (an unlink, the repair) holds the lock and
    // removes TT's link while the override request is in flight.
    const writer = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "UnifiedVideo" WHERE "id" = ${g} FOR UPDATE`;
      locked();
      await held;
      await tx.unifiedVideoLink.deleteMany({ where: { platformPostId: tt } });
    });
    await lockTaken;

    const req = patch({ earningId: g, paymentOverride: 50 }); // pre-read sees IG + TT, then blocks
    await new Promise((r) => setTimeout(r, 300));
    release();
    await writer;

    const res = await req;
    expect(res.status).toBe(200);
    expect(await overrideOf(ig)).toBe(50);
    expect(await overrideOf(tt)).toBeNull();
  });
});

describe("ONE lock order: a brand override and a creator group write on one group", () => {
  it("queue behind each other — no deadlock, no retry — even when they arrive interleaved", async () => {
    const BRAND = `${prefix}-brand`;
    await db.user.create({ data: { id: BRAND, email: `${prefix}-brand@ripple.test`, role: "BRAND" } });
    await db.campaign.update({ where: { id: DEAL_A }, data: { brandId: BRAND } });
    await bind("INSTAGRAM", DEAL_A);
    await bind("TIKTOK", DEAL_A);
    const [ig, tt] = await Promise.all((["INSTAGRAM", "TIKTOK"] as const).map((p) => post(p, 0)));
    const g = await seedGroup([ig, tt]);
    const txSpy = vi.spyOn(appPrisma, "$transaction");

    // A third writer holds the group so the two arrive while it is locked:
    // the creator write first, then the brand override. Under the OLD brand
    // order (post row, then group) the brand would grab IG's row while queued
    // for the group, and the creator — first to get the group — would then
    // need IG's row: a deadlock, an abort and a retry.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const lockTaken = new Promise<void>((r) => (locked = r));
    const holder = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "UnifiedVideo" WHERE "id" = ${g} FOR UPDATE`;
      locked();
      await held;
    });
    await lockTaken;

    const creator = postPayment(
      new NextRequest("http://test/api/finances/post-payment", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ earningId: g, paymentOverride: 30 }),
      }),
    );
    await new Promise((r) => setTimeout(r, 300));
    const brand = updateGroupUnderLock(
      ig,
      BRAND,
      (tx, memberIds) =>
        tx.platformPost.updateMany({
          where: { id: { in: memberIds } },
          data: { manualEarningsOverride: 70, overrideSource: "BRAND" },
        }),
      { campaignId: DEAL_A },
    );
    await new Promise((r) => setTimeout(r, 300));
    release();
    await holder;

    const [creatorRes, brandRes] = await Promise.all([creator, brand]);
    expect(creatorRes.status).toBe(200);
    expect(brandRes.count).toBe(2);
    // Exactly one transaction each: nobody deadlocked, nobody retried.
    expect(txSpy).toHaveBeenCalledTimes(2);
    txSpy.mockRestore();
    // They ran one after the other: the creator's SELF write, then the brand's.
    const rows = await db.platformPost.findMany({ where: { id: { in: [ig, tt] } } });
    for (const r of rows) {
      expect(r.manualEarningsOverride?.toNumber()).toBe(70);
      expect(r.overrideSource).toBe("BRAND");
    }
    await db.campaign.update({ where: { id: DEAL_A }, data: { brandId: null } });
  });
});
