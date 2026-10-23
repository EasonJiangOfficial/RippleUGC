/**
 * credits-plans-billing-07 — a cancelled subscriber is walled by the UI and admitted by the
 * only server gate on POST /api/posts.
 *
 * `deactivatePro` writes `plan: "FREE"` (app/api/stripe/webhook/route.ts:396-407) and
 * `getPlanStatus` answers `needsDecision: true`, which is what walls the creator at
 * /pricing/decide. But `canCreatePost` (lib/plan.ts:288-340) only refuses on
 * `needsTrialDecision`, and `PLAN_LIMITS.free.postsPerDay` is 3
 * (lib/plan-features.ts:93) — so `app/api/posts/route.ts:351`, the route's ONLY plan gate,
 * returns `{allowed:true}`. A cancelled, non-paying account keeps a working 3-posts-a-day
 * tier on the API rail.
 *
 * Owner ruling in the campaign registers, 2026-09-05, verbatim: "There is no longer a free
 * plan. It doesn't exist anymore."
 *
 * MEASURED in lane credits_plans_billing on the seeded cancelled account
 * (`cancelled@qa.ripple.local`, plan FREE, planExpiresAt in the past):
 *   getPlanStatus → {"plan":"FREE","needsDecision":true,"limits":{"postsPerDay":3}}
 *   canCreatePost → {"allowed":true}
 * The HTTP POST itself was not driven (it needs a real video and a connected account), so the
 * evidence is the gate the route calls, not a published post.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { canCreatePost, getPlanStatus } from "@/lib/plan";

const UID = "qa-cpb07-cancelled";

async function wipe() {
  await prisma.user.deleteMany({ where: { id: UID } });
}

beforeAll(async () => {
  await wipe();
  await prisma.user.create({
    data: {
      id: UID, email: `${UID}@qa.ripple.local`, name: "CPB07", passwordHash: "x",
      emailVerified: true, onboardingCompleted: true, plan: "FREE",
      planExpiresAt: new Date(Date.now() - 2 * 86_400_000),
      stripeCustomerId: null, createdAt: new Date("2026-05-01T10:00:00Z"),
      isCreatorEnabled: true,
    },
  });
});
afterAll(wipe);

describe("credits-plans-billing-07: a cancelled subscriber must be refused by the post gate too", () => {
  it("is walled by getPlanStatus and refused by canCreatePost, not just the first one", async () => {
    const status = await getPlanStatus(UID);
    expect((status as { needsDecision?: boolean }).needsDecision).toBe(true);

    const gate = await canCreatePost(UID);
    // THE DEFECT: the UI says locked out and the route's only plan gate says yes.
    expect(gate.allowed).toBe(false);
  });
});
