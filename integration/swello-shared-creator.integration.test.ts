import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Platform } from "@prisma/client";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
import { verifySwelloCreatorMapping, syncVerifiedSwelloAccounts } from "@/lib/swello/account-mapping";
import { prisma as appDb } from "@/lib/prisma";

// Production 2026-10-05: Swello creator 42 "Kent" backs two customers' boosted
// deals (Higgsfield, Invo). One creator may back several deals; one remote
// account may belong to only one of them.
const db = makeTestPrisma();
const admin = "shared-test-admin", userA = "shared-test-user-a", userB = "shared-test-user-b";
const campA = "shared-test-campaign-a", campB = "shared-test-campaign-b";
const X = 987800, Y = 987900;
type Acc = { id: number; platform: "instagram" | "tiktok" | "youtube"; username: string };
const acc = (a: Acc) => ({ ...a, schedulable: true, unschedulable_reason: null, facebook_linked: false });
const snapshot = (creators: { id: number; accounts: Acc[] }[]) => ({ data: {
  creators: creators.map(c => ({ id: c.id, name: "display-only", status: "active", accounts: c.accounts.map(acc) })), unassigned_accounts: [],
} });
const KENT: Acc[] = [{ id: 987801, platform: "instagram", username: "kenthustles" }, { id: 987802, platform: "tiktok", username: "kentinvests" }, { id: 987803, platform: "youtube", username: "investingwithkent007" }];
const verify = (campaignId: string, creatorUserId: string, remoteCreatorId: number, remote = snapshot([{ id: X, accounts: KENT }, { id: Y, accounts: [] }])) =>
  verifySwelloCreatorMapping({ remoteCreatorId, creatorUserId, campaignId, adminUserId: admin }, remote);

async function clear() {
  await db.swelloAccountMapping.deleteMany(); await db.swelloCreatorMapping.deleteMany();
  await db.adminAccountConnection.deleteMany({ where: { creatorUserId: { in: [userA, userB] } } });
  await db.connectedAccount.deleteMany({ where: { userId: { in: [userA, userB] } } });
  await db.campaign.deleteMany({ where: { id: { in: [campA, campB] } } });
  await db.user.deleteMany({ where: { id: { in: [userA, userB, admin] } } });
}
async function seed() {
  await clear();
  await db.user.createMany({ data: [
    { id: userA, email: "shared-a@example.invalid", role: "CREATOR" }, { id: userB, email: "shared-b@example.invalid", role: "CREATOR" },
    { id: admin, email: "shared-admin@example.invalid", role: "BRAND", adminRole: "ADMIN", plan: "ADMIN" },
  ] });
  await db.campaign.createMany({ data: [
    { id: campA, userId: userA, name: "Higgsfield-shaped", fulfilment: "BOOSTED" }, { id: campB, userId: userB, name: "Invo-shaped", fulfilment: "BOOSTED" },
  ] });
}
/** An account already adopted into a deal, shaped exactly like the sync's own import. */
async function adopt(mappingId: string, userId: string, campaignId: string, a: Acc, observedAt: Date) {
  const platform = a.platform.toUpperCase() as Platform;
  const connected = await db.connectedAccount.create({ data: { userId, campaignId, platform, platformUserId: `partner:swello:${a.id}`, username: a.username, accessToken: "", provider: "PARTNER", providerAccountId: String(a.id) } });
  return db.swelloAccountMapping.create({ data: { remoteAccountId: a.id, creatorMappingId: mappingId, connectedAccountId: connected.id, platform, schedulable: true, observedAt, facebookLinked: platform === "INSTAGRAM" ? false : null } });
}

beforeAll(async () => { await db.$connect(); });
beforeEach(seed);
afterAll(async () => { await clear(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); });

describe("one Swello creator backing several boosted deals (real Postgres)", () => {
  it("links one remote creator to two campaigns of two users", async () => {
    const a = await verify(campA, userA, X), b = await verify(campB, userB, X);
    expect(a.id).not.toBe(b.id);
    expect(await db.swelloCreatorMapping.findMany({ where: { remoteCreatorId: X }, orderBy: { campaignId: "asc" }, select: { campaignId: true, creatorUserId: true } }))
      .toEqual([{ campaignId: campA, creatorUserId: userA }, { campaignId: campB, creatorUserId: userB }]);
    expect((await verify(campB, userB, X)).id).toBe(b.id); // idempotent retry
  });

  it("a campaign already mapped to creator X refuses creator Y", async () => {
    await verify(campA, userA, X);
    await expect(verify(campA, userA, Y)).rejects.toMatchObject({ reason: "MAPPING_CONFLICT" });
  });

  it("a shared creator never imports an unmapped account, but still refreshes BOTH deals' adopted accounts", async () => {
    const a = await verify(campA, userA, X), b = await verify(campB, userB, X);
    const old = new Date("2026-10-01T00:00:00Z"), now = new Date("2026-10-05T00:00:00Z");
    const ownA = await adopt(a.id, userA, campA, KENT[0], old), ownB = await adopt(b.id, userB, campB, KENT[1], old);
    const result = await syncVerifiedSwelloAccounts(snapshot([{ id: X, accounts: KENT }]), now);
    // Each deal: its own account updated, the sibling's account refused, the unmapped youtube refused.
    expect(result.counts).toEqual({ updated: 2, identity_conflict: 2, shared_creator: 2 });
    expect(await db.connectedAccount.count({ where: { userId: { in: [userA, userB] } } })).toBe(2);
    expect(await db.swelloAccountMapping.findUnique({ where: { remoteAccountId: KENT[2].id } })).toBeNull();
    expect((await db.swelloAccountMapping.findUniqueOrThrow({ where: { id: ownA.id } })).observedAt).toEqual(now);
    expect((await db.swelloAccountMapping.findUniqueOrThrow({ where: { id: ownB.id } })).observedAt).toEqual(now);
  });

  it("a creator backing one deal still imports into an empty slot (regression guard)", async () => {
    await verify(campA, userA, X);
    const result = await syncVerifiedSwelloAccounts(snapshot([{ id: X, accounts: [KENT[2]] }]));
    expect(result.counts).toEqual({ created: 1 });
    expect(await db.connectedAccount.findFirst({ where: { campaignId: campA, platformUserId: `partner:swello:${KENT[2].id}` } })).not.toBeNull();
  });

  it("race: once deal B's link commits, deal A never imports again", async () => {
    const remote = snapshot([{ id: X, accounts: [KENT[2]] }]);
    for (let round = 0; round < 10; round++) {
      await seed();
      await verify(campA, userA, X);
      await Promise.all([verify(campB, userB, X, remote), syncVerifiedSwelloAccounts(remote)]);
      const linkB = await db.swelloCreatorMapping.findUniqueOrThrow({ where: { campaignId: campB } });
      const imported = await db.connectedAccount.findMany({ where: { campaignId: campA, provider: "PARTNER" }, select: { createdAt: true } });
      for (const row of imported) expect(row.createdAt.getTime()).toBeLessThanOrEqual(linkB.createdAt.getTime());
      expect(await db.connectedAccount.count({ where: { campaignId: campB } })).toBe(0);
    }
  });
});
