import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";

const identity = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: identity.userId, error: null }) }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("next/server", async (original) => ({
  ...await original<typeof import("next/server")>(), after: () => {},
}));

import { POST } from "@/app/api/pricing/decision/trial/route";
import { prisma as handlerDb } from "@/lib/prisma";
import { downgradeExpiredUnpaidMax } from "@/lib/plan/unpaid-trial-downgrade";
import { isCreatorRolloutTrialActive } from "@/lib/plan/creator-trial-rollout";
import { needsFreePlanUpgrade } from "@/lib/trial-gate";

const db = makeTestPrisma();
const id = `trial-auto-free-${process.pid}-${Date.now()}`;

beforeAll(async () => db.$connect());
afterAll(async () => {
  await db.creditLedgerEntry.deleteMany({ where: { userId: id } });
  await db.creditAccount.deleteMany({ where: { userId: id } });
  await db.user.deleteMany({ where: { id } });
  await db.$disconnect();
  await handlerDb.$disconnect();
});

describe("due rollout offer after automatic FREE persistence", () => {
  it("accepts the offer and preserves the remaining legacy trial clock", async () => {
    const end = new Date(Date.now() + 2 * 86_400_000);
    await db.user.create({ data: {
      id, email: `${id}@ripple.test`, role: "CREATOR", plan: "MAX",
      creatorTrialOfferAt: new Date(Date.now() - 60_000),
      trialEndsAt: end, trialDecisionMade: false,
    } });
    identity.userId = id;

    expect(await downgradeExpiredUnpaidMax(id, new Date(), null, (args) => db.user.updateMany(args))).toBe(true);
    const downgraded = await db.user.findUniqueOrThrow({ where: { id } });
    expect(downgraded.plan).toBe("FREE");
    expect(needsFreePlanUpgrade(downgraded)).toBe(true);

    const response = await POST();
    expect(response.status).toBe(200);
    const accepted = await db.user.findUniqueOrThrow({ where: { id } });
    expect(accepted.plan).toBe("FREE");
    expect(accepted.trialEndsAt).toEqual(end);
    expect(accepted.trialDecisionMade).toBe(false);
    expect(isCreatorRolloutTrialActive(accepted)).toBe(true);
  });
});
