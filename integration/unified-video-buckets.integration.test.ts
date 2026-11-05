/**
 * The no-deal bucket and the mixed-bucket repair against REAL Postgres: the
 * raw SQL, the FOR UPDATE row lock, the unique link constraint and the
 * cascades are production's, not a double's.
 *
 *   QA_LANE=<lane> scripts/qa/infra/qa.sh vitest -c vitest.integration.config.ts \
 *     integration/unified-video-buckets.integration.test.ts
 *
 * (The lane name must contain "test" so integration/db.ts accepts its DB.)
 * Everything it writes hangs off one user keyed `uvb-<pid>-<time>` and is
 * removed in afterAll.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { makeTestPrisma } from "./db";
import { matchByCaption } from "@/lib/matching/caption-match";
import { splitMixedBucketGroups } from "@/lib/matching/split-mixed-groups";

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
async function groups(): Promise<{ id: string; posts: string[]; buckets: (string | null)[] }[]> {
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
    buckets: [...new Set(g.links.map((l) => l.platformPost.connectedAccount.campaignId))],
  }));
}
/** The invariants every test ends on. */
async function expectInvariants() {
  for (const g of await groups()) {
    expect(g.posts.length, `group ${g.id} has < 2 links`).toBeGreaterThanOrEqual(2);
    expect(g.buckets.length, `group ${g.id} spans buckets`).toBe(1);
  }
  expect(await db.matchExclusion.count({ where: { userId: U } })).toBe(0);
}

beforeAll(async () => {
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
  await db.unifiedVideo.deleteMany({ where: { userId: U } });
  await db.matchExclusion.deleteMany({ where: { userId: U } });
  await db.connectedAccount.deleteMany({ where: { userId: U } });
  await db.campaign.deleteMany({ where: { id: { in: [DEAL_A, DEAL_B] } } });
  await db.user.deleteMany({ where: { id: U } });
  await db.$disconnect();
});

describe("the no-deal bucket", () => {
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
    expect(g[0].buckets).toEqual([null]);
    expect(g[0].posts).toHaveLength(2);
    await expectInvariants();
  });
});

describe("splitMixedBucketGroups", () => {
  it("a rebind after grouping: the next pass splits the group and regroups each bucket", async () => {
    const v0 = await Promise.all(PLATFORMS.map((p) => post(p, 0)));
    await matchByCaption(U);
    expect(await groups()).toHaveLength(1);

    // The coach puts IG + TikTok on deal A. The 4-post group is now 2 + 2.
    await bind("INSTAGRAM", DEAL_A);
    await bind("TIKTOK", DEAL_A);
    await matchByCaption(U);

    const g = await groups();
    expect(g).toHaveLength(2);
    expect(g.map((x) => x.buckets[0]).sort()).toEqual([DEAL_A, null].sort());
    expect(g.flatMap((x) => x.posts).sort()).toEqual([...v0].sort());
    await expectInvariants();
  });

  it("splits an auto deal-A + deal-B group, leaves manual and brand-locked groups alone, idempotently", async () => {
    await bind("INSTAGRAM", DEAL_A);
    await bind("TIKTOK", DEAL_A);
    await bind("YOUTUBE", DEAL_B);
    const auto = await Promise.all((["INSTAGRAM", "TIKTOK", "YOUTUBE"] as const).map((p) => post(p, 0)));
    const manual = await Promise.all((["INSTAGRAM", "YOUTUBE"] as const).map((p) => post(p, 1)));
    const locked = await Promise.all((["INSTAGRAM", "YOUTUBE"] as const).map((p) => post(p, 2)));
    await db.platformPost.updateMany({
      where: { id: { in: locked } },
      data: { manualEarningsOverride: 40, overrideSource: "BRAND" },
    });
    const gAuto = await seedGroup(auto);
    const gManual = await seedGroup(manual, true);
    const gLocked = await seedGroup(locked);

    const first = await splitMixedBucketGroups(U);
    expect(first).toEqual({ groupsSplit: 1, groupsDissolved: 0, linksRemoved: 1, groupsSkipped: 2 });

    const byId = new Map((await groups()).map((g) => [g.id, g.posts]));
    expect(byId.get(gAuto)).toEqual([auto[0], auto[1]].sort());
    expect(byId.get(gManual)).toEqual([...manual].sort());
    expect(byId.get(gLocked)).toEqual([...locked].sort());
    expect(await db.unifiedVideoLink.count({ where: { platformPostId: auto[2] } })).toBe(0);
    expect(await db.matchExclusion.count({ where: { userId: U } })).toBe(0);

    const second = await splitMixedBucketGroups(U);
    expect(second).toEqual({ groupsSplit: 0, groupsDissolved: 0, linksRemoved: 0, groupsSkipped: 2 });
  });

  it("three concurrent passes (Promise.all) split each mixed group exactly once", async () => {
    await bind("INSTAGRAM", DEAL_A);
    const seeded: string[] = [];
    for (const video of [0, 1, 2]) {
      // IG on deal A + TikTok/Facebook on no deal: keep no deal, unlink IG.
      seeded.push(await seedGroup(await Promise.all((["INSTAGRAM", "TIKTOK", "FACEBOOK"] as const).map((p) => post(p, video)))));
    }
    // And one 1 + 1 group that must be dissolved exactly once.
    await bind("YOUTUBE", DEAL_B);
    seeded.push(await seedGroup([await post("YOUTUBE", 0), await post("TIKTOK", 0)]));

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
      // Meanwhile the coach also binds TikTok to deal A: one bucket again.
      await tx.connectedAccount.update({ where: { id: acct("TIKTOK") }, data: { campaignId: DEAL_A } });
    });
    await lockTaken;

    const split = splitMixedBucketGroups(U); // scans "mixed", then blocks on the lock
    await new Promise((r) => setTimeout(r, 300));
    release();
    await writer;

    expect(await split).toEqual({ groupsSplit: 0, groupsDissolved: 0, linksRemoved: 0, groupsSkipped: 0 });
    expect((await groups())[0].posts).toEqual([...ids].sort());
  });

  it("death between unlink and regroup: the state is valid, and the next pass regroups", async () => {
    await bind("INSTAGRAM", DEAL_A);
    await bind("TIKTOK", DEAL_A);
    const ids = await Promise.all(PLATFORMS.map((p) => post(p, 0)));
    const g = await seedGroup(ids);

    // The pass "dies" right after the repair: nothing regrouped yet.
    await splitMixedBucketGroups(U);
    let now = await groups();
    expect(now).toHaveLength(1);
    expect(now[0].id).toBe(g);
    expect(now[0].buckets).toEqual([DEAL_A]);
    await expectInvariants(); // no 1-link group, no exclusion

    // The retry (next nightly pass) regroups the freed no-deal pair.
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
