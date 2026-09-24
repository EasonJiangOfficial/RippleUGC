/**
 * `assertTrialEditBudget` — WHAT ACTUALLY COUNTS AGAINST THE FIVE.
 *
 * Regression cover for editing-intake-03. The cap used to count EVERY
 * non-cancelled EditRequest the account had ever made, so a creator who bought
 * six edits at 4 credits each on PRO, lapsed, and was restored to a trial was
 * told *"Your free trial includes 5 edited videos and you have used all 5"* on
 * their FIRST trial edit — with `trialEditsRemaining: 0` on the gate and every
 * submit 403'd. Nothing about those six was ever subsidised.
 *
 * TRIAL_FREE_EDITS bounds RIPPLE'S editor spend on THIS trial, so the count is
 * scoped to (a) requests this very verdict stamped `trialSubsidised` and (b)
 * the current trial window. Asserted on the WHERE that is actually sent,
 * because that clause IS the rule, and end-to-end through the counts too.
 */
import { describe, expect, it, vi } from "vitest";
import { assertTrialEditBudget } from "@/lib/editor/trial-subsidy";
import { TRIAL_DURATION_MS, TRIAL_FREE_EDITS } from "@/lib/trial-gate";

type Where = Record<string, unknown>;

/** A client whose only job is to record the WHERE and answer a fixed count. */
function client(count: number, videoCounts?: number[]) {
  const seen: Where[] = [];
  return {
    seen,
    client: {
      editRequest: {
        findMany: vi.fn(async ({ where }: { where: Where }) => {
          seen.push(where);
          return (videoCounts ?? Array.from({ length: count }, () => 1))
            .map((videoCount) => ({ videoCount }));
        }),
      },
    } as never,
  };
}

const NOW = new Date("2026-09-06T12:00:00.000Z");
const trialEndsAt = new Date(NOW.getTime() + 3 * 86_400_000);
const trialingUser = {
  stripeSubscriptionId: null,
  trialEndsAt,
  plan: "MAX" as const,
};

describe("editing-intake-03 — the trial cap counts only THIS trial's subsidised edits", () => {
  it("counts purchased videos within jobs and refuses a bundle that exceeds the remaining subsidy", async () => {
    const c = client(0, [3]);
    const accepted = await assertTrialEditBudget(c.client, "u1", trialingUser, NOW, 2);
    expect(accepted).toMatchObject({ allowed: true, used: 3, remaining: 2 });
    const refused = await assertTrialEditBudget(c.client, "u1", trialingUser, NOW, 3);
    expect(refused).toMatchObject({ allowed: false, used: 3, remaining: 0 });
  });
  it("scopes the count to trialSubsidised rows inside the current trial window", async () => {
    const c = client(0);
    await assertTrialEditBudget(c.client, "u1", trialingUser, NOW);

    expect(c.seen).toHaveLength(1);
    expect(c.seen[0]).toEqual({
      creatorUserId: "u1",
      // A withdrawn or timed-out request was refunded and accrued nothing.
      status: { not: "CANCELLED" },
      // THE MONEY TERM — only Ripple-funded edits spend Ripple's subsidy.
      trialSubsidised: true,
      // THE WINDOW TERM — five per trial, not five per account forever.
      createdAt: { gte: new Date(trialEndsAt.getTime() - TRIAL_DURATION_MS) },
    });
  });

  it("a creator with six FULLY-CHARGED pre-trial edits still has all five", async () => {
    // The count comes back 0 because none of the six is `trialSubsidised`.
    const c = client(0);
    const verdict = await assertTrialEditBudget(c.client, "u1", trialingUser, NOW);

    expect(verdict.subsidised).toBe(true);
    expect(verdict.allowed).toBe(true);
    expect(verdict.subsidised && verdict.allowed && verdict.remaining).toBe(TRIAL_FREE_EDITS);
  });

  it("the cap still BITES on this trial's own subsidised edits", async () => {
    const c = client(TRIAL_FREE_EDITS);
    const verdict = await assertTrialEditBudget(c.client, "u1", trialingUser, NOW);

    expect(verdict.allowed).toBe(false);
    expect(verdict.subsidised).toBe(true);
    if (verdict.allowed) return;
    expect(verdict.message).toContain(`used all ${TRIAL_FREE_EDITS}`);
  });

  it("a creator who is not trial-funded is never counted at all", async () => {
    const c = client(99);
    const verdict = await assertTrialEditBudget(
      c.client,
      "u1",
      { stripeSubscriptionId: "sub_live", trialEndsAt, plan: "MAX" },
      NOW,
    );

    expect(verdict).toEqual({ subsidised: false, allowed: true });
    expect(c.seen).toHaveLength(0);
  });
});
