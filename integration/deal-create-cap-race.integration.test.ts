import { afterAll, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";

/**
 * Proving test — createCreatorDeal (lib/campaigns/deal-write.ts) under REAL
 * concurrency. A coach and the student adding a UGC deal at the same moment
 * must not both pass a cap with room for one.
 *
 * Before deal-write, POST /api/campaigns checked the cap, then the name, then
 * created, with no transaction: two creates at cap-1 both read the same count
 * and both wrote. The cap check and the create now run in ONE transaction that
 * first takes the owner's pg_advisory_xact_lock, so the second create waits,
 * then counts the first one's committed row.
 *
 * The production function runs as-is; only `@/lib/prisma` is bound to the test
 * database, so the real lock, the real READ COMMITTED reads and the real
 * partial unique index are what is under test.
 */
vi.mock("@/lib/prisma", async () => {
  const { makeTestPrisma } = await import("./db");
  return { prisma: makeTestPrisma() };
});

import { createCreatorDeal } from "@/lib/campaigns/deal-write";

const db = makeTestPrisma();
const userIds: string[] = [];

let seq = 0;
const uniq = () => `${process.pid}-${Date.now().toString(36)}-${++seq}`;

/** A PRO creator (UGC deal cap 3) holding `held` active personal deals. */
async function proCreatorHolding(held: number): Promise<string> {
  const user = await db.user.create({
    data: {
      email: `deal-cap-race-${uniq()}@integration.test`,
      role: "CREATOR",
      plan: "PRO",
      stripeSubscriptionId: `sub_integration_${uniq()}`,
      trialDecisionMade: true,
    },
  });
  userIds.push(user.id);
  for (let i = 0; i < held; i++) {
    await db.campaign.create({ data: { userId: user.id, name: `Held ${i}` } });
  }
  return user.id;
}

const activeCount = (userId: string) =>
  db.campaign.count({ where: { userId, archivedAt: null, masterCampaignId: null } });

afterAll(async () => {
  await db.campaign.deleteMany({ where: { userId: { in: userIds } } });
  await db.user.deleteMany({ where: { id: { in: userIds } } });
  await db.$disconnect();
});

describe("createCreatorDeal — two creates at cap-1, real Postgres", () => {
  it.each([1, 2, 3, 4, 5])("round %i: exactly one wins, the other is the cap", async () => {
    const owner = await proCreatorHolding(2);
    const results = await Promise.all([
      createCreatorDeal({ ownerUserId: owner, name: "Coach's deal" }),
      createCreatorDeal({ ownerUserId: owner, name: "Student's deal" }),
    ]);

    const kinds = results.map((r) => r.kind).sort();
    expect(kinds).toEqual(["cap", "ok"]);
    const refusal = results.find((r) => r.kind === "cap");
    expect(refusal).toMatchObject({ kind: "cap", reason: "LIMIT", plan: "PRO", limit: 3, count: 3 });
    expect(await activeCount(owner)).toBe(3);
  });

  it("two creates of the same name: one deal, the other is name-taken", async () => {
    const owner = await proCreatorHolding(0);
    const results = await Promise.all([
      createCreatorDeal({ ownerUserId: owner, name: "Spring" }),
      createCreatorDeal({ ownerUserId: owner, name: "Spring" }),
    ]);
    expect(results.map((r) => r.kind).sort()).toEqual(["name-taken", "ok"]);
    expect(await activeCount(owner)).toBe(1);
  });
});
