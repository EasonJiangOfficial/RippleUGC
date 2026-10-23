/**
 * editing-intake-04 — AN ADMIN ROW CARRYING `trialEndsAt` IS A TRIAL INSIDE
 * THE SUBMIT TRANSACTION AND NOT ON THE SCREEN.
 *
 * `createEditRequest` (lib/editor/requests.ts, step 3) reads the creator with
 * `select: { stripeSubscriptionId: true, trialEndsAt: true }` and hands that
 * to `assertTrialEditBudget` → `isTrialFunded`, whose operator exemption is
 * `user.plan === "ADMIN"` on an OPTIONAL field. `remainingTrialEdits` — the
 * number the gate shows — DOES select `plan`. So the page says unlimited, the
 * sixth submit is refused with the trial sentence, and five rows are stamped
 * `trialSubsidised: true` on an account that is not funding anything.
 *
 * Reproduced black-box on the lane as `intake-admin-trial@qa.ripple.local`
 * (six POST /api/editing/requests; the sixth: 403 TRIAL_EDIT_LIMIT). This file
 * runs against the REAL Prisma client on the lane database because the defect
 * IS the `select` — the in-memory fake returns whole rows and cannot see it.
 * It skips itself anywhere that is not a `_qa` database.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { createEditRequest } from "@/lib/editor/requests";
import { remainingTrialEdits } from "@/lib/editor/trial-subsidy";
import { TRIAL_FREE_EDITS } from "@/lib/trial-gate";

const ON_QA_DB = (process.env.DATABASE_URL ?? "").split("/").pop()?.includes("_qa") === true;
const ID = "qa-hunt-intake-04-admin";

describe.skipIf(!ON_QA_DB)("editing-intake-04 — ADMIN + trialEndsAt", () => {
  beforeAll(async () => {
    await prisma.editRequest.deleteMany({ where: { creatorUserId: ID } });
    await prisma.user.deleteMany({ where: { id: ID } });
    await prisma.user.create({
      data: {
        id: ID,
        email: `${ID}@qa.ripple.local`,
        name: "hunt admin with trialEndsAt",
        plan: "ADMIN",
        adminRole: "ADMIN",
        emailVerified: true,
        onboardingCompleted: true,
        trialEndsAt: new Date(Date.now() + 3 * 86_400_000),
        stripeSubscriptionId: null,
        trialDecisionMade: false,
      },
    });
  });
  afterAll(async () => {
    await prisma.editRequest.deleteMany({ where: { creatorUserId: ID } });
    await prisma.user.deleteMany({ where: { id: ID } });
    await prisma.$disconnect();
  });

  it("control — the gate the UI reads says this account is not on a trial", async () => {
    expect(await remainingTrialEdits(ID)).toBeNull();
  });

  it("editing-intake-04 — the sixth submit is admitted and no row is stamped trialSubsidised", async () => {
    const results = [];
    for (let i = 1; i <= TRIAL_FREE_EDITS + 1; i++) {
      results.push(
        await createEditRequest({
          creatorUserId: ID,
          plan: "ADMIN",
          referenceVideoId: `https://www.tiktok.com/@ref/video/${i}`,
          title: `admin video ${i}`,
        }),
      );
    }
    // INVARIANT: the display and the in-transaction cap come from ONE
    // predicate. Today the sixth is `{ok:false, reason:"TRIAL_EDIT_LIMIT"}`.
    expect(results.map((r) => (r.ok ? "ok" : r.reason))).toEqual(Array(TRIAL_FREE_EDITS + 1).fill("ok"));
    const stamped = await prisma.editRequest.count({ where: { creatorUserId: ID, trialSubsidised: true } });
    expect(stamped).toBe(0);
  });
});
