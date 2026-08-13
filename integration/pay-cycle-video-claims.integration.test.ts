import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Prisma, type PrismaClient } from "@prisma/client";
import { makeTestPrisma, truncate } from "./db";
import { createBrandUser, createCampaign, createOpenPayCycle } from "./fixtures";
import {
  calculateLivePayCycleOwedEntries,
  payCycleEarningsCampaignSelect,
} from "@/lib/pay-cycle-service";

/**
 * DURABLE PER-VIDEO PAY CLAIMS — real Postgres.
 *
 * Owner ruling 2026-08-13: "once a pay cycle closes the vid linking and pay gets
 * locked in, no matter if the vid and accounts are unlinked in the future, there
 * shouldnt be double counting".
 *
 * These four properties are exactly the ones the unit suite CANNOT prove,
 * because its Prisma stubs ignore WHERE filters and enforce no constraint:
 *
 *   1. UNIQUE(brandId, identityKey) genuinely REJECTS a second claim (P2002).
 *      A uniqueness guarantee proven against a mock is not proven at all.
 *   2. A claim SURVIVES deleting every row it names — the PlatformPost, the
 *      UnifiedVideo (and its link), the ScheduledPost, even the PayCycle. Only
 *      a real DB can demonstrate the absence of a cascade; a mock has no FKs to
 *      cascade in the first place. This is the ruling's core requirement: model
 *      the claim with cascading FKs and unlinking a video silently makes it
 *      payable again.
 *   3. A LATER cycle cannot pay a claimed identity, through the real shared
 *      resolver (`calculateLivePayCycleOwedEntries` → selectPayCycleVideoGroupRows)
 *      against real rows.
 *   4. TIER CHANGE — a video claimed as `p:` that is LATER linked into a
 *      UnifiedVideo and re-presents as `u:` is STILL excluded. This is the
 *      single most important correctness question in the change: a naive
 *      canonical-key comparison misses the claim and double-pays.
 *
 * Runs ONLY under vitest.integration.config.ts against a disposable database
 * (integration/db.ts refuses anything that is not loopback + a name containing
 * "test"). Never touches an existing row: every test truncates its own tables
 * and seeds from scratch.
 */

const prisma = makeTestPrisma();

// Order is irrelevant (CASCADE), but these are every table these tests write.
const TABLES = [
  "PayCycleVideoClaim",
  "PayCycleEntry",
  "PayCycle",
  "UnifiedVideoLink",
  "UnifiedVideo",
  "PlatformPost",
  "PostTarget",
  "ScheduledPost",
  "ConnectedAccount",
  "Campaign",
  "User",
] as const;

const PERIOD_1_START = new Date("2026-01-01T00:00:00.000Z");
const PERIOD_1_END = new Date("2026-02-01T00:00:00.000Z");
const PERIOD_2_START = PERIOD_1_END;
const PERIOD_2_END = new Date("2026-03-01T00:00:00.000Z");

let seq = 0;
function uid(): string {
  seq += 1;
  return `${Date.now().toString(36)}-${seq}`;
}

interface World {
  brandId: string;
  creatorId: string;
  campaignId: string;
  accountId: string;
  cycle1Id: string;
  cycle2Id: string;
}

/** A brand + creator + campaign paying $10/video, with one connected account. */
async function seedWorld(): Promise<World> {
  const brand = await createBrandUser(prisma);
  const creator = await prisma.user.create({
    data: { email: `creator-${uid()}@integration.test`, name: "Creator" },
  });
  const campaign = await createCampaign(prisma, brand.id);
  await prisma.campaign.update({
    where: { id: campaign.id },
    data: { paymentPerVideo: new Prisma.Decimal("10.00") },
  });
  const account = await prisma.connectedAccount.create({
    data: {
      userId: creator.id,
      campaignId: campaign.id,
      platform: "INSTAGRAM",
      platformUserId: `ig-${uid()}`,
      username: `creator_${uid()}`,
      accessToken: "encrypted-not-a-real-token",
    },
  });
  const cycle1 = await createOpenPayCycle(prisma, {
    campaignId: campaign.id,
    brandId: brand.id,
    periodStart: PERIOD_1_START,
  });
  const cycle2 = await createOpenPayCycle(prisma, {
    campaignId: campaign.id,
    brandId: brand.id,
    periodStart: PERIOD_2_START,
  });
  // createOpenPayCycle derives a 7-day window; widen to the month boundaries the
  // fixtures above use so each cycle owns a whole month.
  await prisma.payCycle.update({
    where: { id: cycle1.id },
    data: { periodStart: PERIOD_1_START, periodEnd: PERIOD_1_END },
  });
  await prisma.payCycle.update({
    where: { id: cycle2.id },
    data: { periodStart: PERIOD_2_START, periodEnd: PERIOD_2_END },
  });
  return {
    brandId: brand.id,
    creatorId: creator.id,
    campaignId: campaign.id,
    accountId: account.id,
    cycle1Id: cycle1.id,
    cycle2Id: cycle2.id,
  };
}

async function seedPost(
  world: World,
  postedAt: Date,
  viewCount = 5_000,
): Promise<{ id: string }> {
  return prisma.platformPost.create({
    data: {
      connectedAccountId: world.accountId,
      platformPostId: `pp-${uid()}`,
      platform: "INSTAGRAM",
      mediaType: "REEL",
      viewCount,
      postedAt,
    },
    select: { id: true },
  });
}

/** The REAL shared resolver, through the exported preview entry point. */
async function owedCents(
  world: World,
  cycleId: string,
  periodStart: Date,
  periodEnd: Date,
): Promise<number> {
  const campaign = await prisma.campaign.findUniqueOrThrow({
    where: { id: world.campaignId },
    select: payCycleEarningsCampaignSelect,
  });
  const entries = await calculateLivePayCycleOwedEntries({
    brandId: world.brandId,
    periodStart,
    periodEnd,
    campaign,
    campaignId: world.campaignId,
    payCycleId: cycleId,
  });
  return entries.get(world.creatorId)?.totalPay ?? 0;
}

/** Write a claim exactly as `recordPayCycleVideoClaims` does at close. */
async function claim(
  world: World,
  payCycleId: string,
  identityKeys: string[],
): Promise<void> {
  await prisma.payCycleVideoClaim.createMany({
    data: identityKeys.map((identityKey) => ({
      brandId: world.brandId,
      payCycleId,
      identityKey,
    })),
  });
}

beforeAll(async () => {
  // Belt-and-braces on top of integration/setup.ts: never let this file run
  // against anything but a disposable database.
  expect(process.env.DATABASE_URL ?? "").toMatch(/test/i);
  await prisma.$connect();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await truncate(prisma as unknown as PrismaClient, TABLES);
});

describe("PayCycleVideoClaim — the database itself refuses a second claim", () => {
  it("rejects a duplicate (brandId, identityKey) with P2002", async () => {
    const world = await seedWorld();
    const post = await seedPost(world, new Date("2026-01-10T00:00:00.000Z"));

    await claim(world, world.cycle1Id, [`p:${post.id}`]);

    // A DIFFERENT cycle of the same brand trying to claim the same video.
    await expect(
      claim(world, world.cycle2Id, [`p:${post.id}`]),
    ).rejects.toMatchObject({ code: "P2002" });

    expect(
      await prisma.payCycleVideoClaim.count({
        where: { brandId: world.brandId, identityKey: `p:${post.id}` },
      }),
    ).toBe(1);
  });

  it("scopes the uniqueness to the brand — a different brand is unaffected", async () => {
    const world = await seedWorld();
    const other = await seedWorld();
    const post = await seedPost(world, new Date("2026-01-10T00:00:00.000Z"));

    await claim(world, world.cycle1Id, [`p:${post.id}`]);
    await expect(
      claim(other, other.cycle1Id, [`p:${post.id}`]),
    ).resolves.toBeUndefined();
  });
});

describe("PayCycleVideoClaim — the claim outlives everything it names", () => {
  it("survives deleting the PlatformPost, the UnifiedVideo, the ScheduledPost and the PayCycle", async () => {
    const world = await seedWorld();
    const post = await seedPost(world, new Date("2026-01-10T00:00:00.000Z"));

    const unified = await prisma.unifiedVideo.create({
      data: { userId: world.creatorId },
      select: { id: true },
    });
    await prisma.unifiedVideoLink.create({
      data: { unifiedVideoId: unified.id, platformPostId: post.id },
    });
    const scheduled = await prisma.scheduledPost.create({
      data: {
        userId: world.creatorId,
        description: "seeded",
        scheduledAt: new Date("2026-02-01T00:00:00.000Z"),
      },
      select: { id: true },
    });
    const target = await prisma.postTarget.create({
      data: {
        scheduledPostId: scheduled.id,
        connectedAccountId: world.accountId,
      },
      select: { id: true },
    });
    await prisma.platformPost.update({
      where: { id: post.id },
      data: { scheduledPostTargetId: target.id },
    });

    await claim(world, world.cycle1Id, [
      `u:${unified.id}`,
      `s:${scheduled.id}`,
      `p:${post.id}`,
    ]);
    expect(
      await prisma.payCycleVideoClaim.count({ where: { brandId: world.brandId } }),
    ).toBe(3);

    // THE unlink + delete storm the ruling is about. Cascading FKs to any of
    // these would take the claims with them.
    await prisma.unifiedVideoLink.deleteMany({ where: { platformPostId: post.id } });
    await prisma.unifiedVideo.delete({ where: { id: unified.id } });
    await prisma.scheduledPost.delete({ where: { id: scheduled.id } }); // cascades PostTarget
    await prisma.platformPost.delete({ where: { id: post.id } });
    await prisma.payCycle.delete({ where: { id: world.cycle1Id } });

    const survivors = await prisma.payCycleVideoClaim.findMany({
      where: { brandId: world.brandId },
      select: { identityKey: true },
    });
    expect(new Set(survivors.map((s) => s.identityKey))).toEqual(
      new Set([`u:${unified.id}`, `s:${scheduled.id}`, `p:${post.id}`]),
    );
  });

  it("has no foreign key constraints at all (catalog check)", async () => {
    const fks = await prisma.$queryRaw<Array<{ conname: string }>>`
      SELECT conname FROM pg_constraint
      WHERE conrelid = '"PayCycleVideoClaim"'::regclass AND contype = 'f'
    `;
    expect(fks).toEqual([]);
  });
});

describe("a later cycle cannot pay a claimed identity (real shared resolver)", () => {
  it("excludes a claimed standalone video from a future cycle, and only that one", async () => {
    const world = await seedWorld();
    // Both posted in cycle 2's window; one will be claimed by cycle 1.
    const claimedPost = await seedPost(world, new Date("2026-02-10T00:00:00.000Z"));
    await seedPost(world, new Date("2026-02-11T00:00:00.000Z"));

    expect(await owedCents(world, world.cycle2Id, PERIOD_2_START, PERIOD_2_END)).toBe(20);

    await claim(world, world.cycle1Id, [`p:${claimedPost.id}`]);

    expect(await owedCents(world, world.cycle2Id, PERIOD_2_START, PERIOD_2_END)).toBe(10);
  });

  it("does NOT hide a cycle's own videos from its own recompute (self-exclusion)", async () => {
    const world = await seedWorld();
    const post = await seedPost(world, new Date("2026-02-10T00:00:00.000Z"));

    // Exactly what closePayCycle writes for its own cycle.
    await claim(world, world.cycle2Id, [`p:${post.id}`]);

    // Cycle 2 recomputing itself still sees its own video (the maturity
    // settlement delta recomputes CLOSED cycles this way).
    expect(await owedCents(world, world.cycle2Id, PERIOD_2_START, PERIOD_2_END)).toBe(10);
    // …while cycle 1 previewing the same window does not.
    expect(await owedCents(world, world.cycle1Id, PERIOD_2_START, PERIOD_2_END)).toBe(0);
  });
});

describe("TIER CHANGE — the claim still matches after the canonical key moves", () => {
  it("p: claimed, then LINKED into a UnifiedVideo (canonical key becomes u:) — still excluded", async () => {
    const world = await seedWorld();
    const paidPost = await seedPost(world, new Date("2026-02-05T00:00:00.000Z"));

    // Cycle 1 pays it as a standalone native post.
    await claim(world, world.cycle1Id, [`p:${paidPost.id}`]);
    expect(await owedCents(world, world.cycle2Id, PERIOD_2_START, PERIOD_2_END)).toBe(0);

    // LATER the async cross-platform matcher links it to a sibling. The group's
    // canonical key is now `u:<unified>` — a key that was never claimed.
    const sibling = await seedPost(world, new Date("2026-02-06T00:00:00.000Z"));
    const unified = await prisma.unifiedVideo.create({
      data: { userId: world.creatorId },
      select: { id: true },
    });
    await prisma.unifiedVideoLink.createMany({
      data: [
        { unifiedVideoId: unified.id, platformPostId: paidPost.id },
        { unifiedVideoId: unified.id, platformPostId: sibling.id },
      ],
    });

    // A naive canonical-key comparison sees an unclaimed `u:` group and pays the
    // same video a SECOND time. Matching the group's full token set finds the
    // `p:` claim on its member and keeps it out.
    expect(await owedCents(world, world.cycle2Id, PERIOD_2_START, PERIOD_2_END)).toBe(0);
  });

  it("u: claimed, then UNLINKED (canonical key falls back to p:) — still excluded", async () => {
    const world = await seedWorld();
    const a = await seedPost(world, new Date("2026-02-05T00:00:00.000Z"));
    const b = await seedPost(world, new Date("2026-02-06T00:00:00.000Z"));
    const unified = await prisma.unifiedVideo.create({
      data: { userId: world.creatorId },
      select: { id: true },
    });
    await prisma.unifiedVideoLink.createMany({
      data: [
        { unifiedVideoId: unified.id, platformPostId: a.id },
        { unifiedVideoId: unified.id, platformPostId: b.id },
      ],
    });

    // Cycle 1 pays the linked video — claiming the u: key AND both members.
    await claim(world, world.cycle1Id, [`u:${unified.id}`, `p:${a.id}`, `p:${b.id}`]);
    expect(await owedCents(world, world.cycle2Id, PERIOD_2_START, PERIOD_2_END)).toBe(0);

    // The brand unlinks the video. Both posts become standalone `p:` groups,
    // each landing in this window on its own postedAt — the exact "unlinked in
    // the future" path the owner ruled on.
    await prisma.unifiedVideoLink.deleteMany({ where: { unifiedVideoId: unified.id } });
    await prisma.unifiedVideo.delete({ where: { id: unified.id } });

    expect(await owedCents(world, world.cycle2Id, PERIOD_2_START, PERIOD_2_END)).toBe(0);
  });

  it("s: claimed, then linked into a u: group — still excluded", async () => {
    const world = await seedWorld();
    const scheduled = await prisma.scheduledPost.create({
      data: {
        userId: world.creatorId,
        description: "seeded",
        scheduledAt: new Date("2026-02-01T00:00:00.000Z"),
      },
      select: { id: true },
    });
    const target = await prisma.postTarget.create({
      data: {
        scheduledPostId: scheduled.id,
        connectedAccountId: world.accountId,
      },
      select: { id: true },
    });
    const post = await seedPost(world, new Date("2026-02-05T00:00:00.000Z"));
    await prisma.platformPost.update({
      where: { id: post.id },
      data: { scheduledPostTargetId: target.id },
    });

    await claim(world, world.cycle1Id, [`s:${scheduled.id}`, `p:${post.id}`]);
    expect(await owedCents(world, world.cycle2Id, PERIOD_2_START, PERIOD_2_END)).toBe(0);

    const unified = await prisma.unifiedVideo.create({
      data: { userId: world.creatorId },
      select: { id: true },
    });
    await prisma.unifiedVideoLink.create({
      data: { unifiedVideoId: unified.id, platformPostId: post.id },
    });

    expect(await owedCents(world, world.cycle2Id, PERIOD_2_START, PERIOD_2_END)).toBe(0);
  });
});
