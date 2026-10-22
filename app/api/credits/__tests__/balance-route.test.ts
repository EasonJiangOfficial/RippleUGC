/**
 * `GET /api/credits/balance` — the balance surface, and the Q8 silence at the
 * API boundary.
 *
 * The component test proves a LITE creator sees nothing on screen. This one
 * proves something stronger and one layer earlier: the SERVER never sends them
 * a number to render. `{ metered: false }` carries no balance, no price and no
 * allotment, so no client refactor, no optimistic `?? 0` and no copy-paste of
 * the metered branch can leak a credit figure to a creator who is outside the
 * credit system.
 *
 * It also pins the read-side of Q8's stronger clause — "a credit check must
 * never run for a LITE user" — by asserting that `CreditAccount` is never
 * touched at all on that path, rather than that a zero came back.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Plan } from "@prisma/client";

const session = vi.hoisted(() => ({
  userId: "u1" as string | null,
  plan: "PRO" as Plan | null,
  error: null as unknown,
  /**
   * Mirrors what `requireCreatorWithPlan` now resolves (2026-08-13): PRO/MAX
   * are metered UNLESS the account is on a free trial. `null` means "derive it
   * from `plan`", which is what every pre-existing test in this file wants; a
   * test modelling a TRIALING creator sets it to `false` explicitly.
   */
  creditMetered: null as boolean | null,
}));

vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: vi.fn(async () => ({
    userId: session.userId,
    plan: session.plan,
    creditMetered:
      session.creditMetered ?? ["PRO", "MAX"].includes(session.plan as string),
    error: session.error,
  })),
}));

const balanceReads = vi.hoisted(() => ({ count: 0 }));

/** Is the session user a FULL admin (`isCreditExempt`, lib/credits/debit.ts)? */
const exempt = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/credits/debit", () => ({
  isCreditExempt: vi.fn(async () => exempt.value),
}));

vi.mock("@/lib/credits/account", () => ({
  getCreditBalance: vi.fn(async (userId: string) => {
    balanceReads.count += 1;
    return {
      creditAccountId: "acct_1",
      userId,
      balanceCredits: 42,
      planBalanceCredits: 0,
      currentCycleKey: "2026-07",
      status: "ACTIVE" as const,
      lifetimeGrantedCredits: 100,
      lifetimeSpentCredits: 58,
    };
  }),
}));

import { GET } from "../balance/route";
import { LOW_BALANCE_THRESHOLD_CREDITS } from "@/lib/credits/low-balance";
import { getCreditBalance } from "@/lib/credits/account";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";

beforeEach(() => {
  session.userId = "u1";
  session.plan = "PRO";
  session.error = null;
  session.creditMetered = null;
  exempt.value = false;
  balanceReads.count = 0;
  vi.mocked(getCreditBalance).mockClear();
});

async function call() {
  const res = await GET();
  return { status: res.status, body: await res.json() };
}

describe("OWNER SPEC Q8 — a non-metered plan gets NO numbers", () => {
  // ADMIN is excluded here and asserted separately below: it is still
  // `metered: false` and still carries no number, but it now also carries
  // `unlimited: true` so the credit surface is visible to an admin walking the
  // funnel. LITE/FREE keep the exact two-key shape.
  //
  // ⬅️ ULTRA dropped 2026-08-26: the tier is gone from the Prisma enum (owner:
  // "ultra tier shouldn't exist anywhere"; production held zero such rows), so
  // it is no longer a value `session.plan` can hold.
  it.each(["LITE", "FREE"] as const)(
    "%s receives { metered: false } and no numeric field whatsoever",
    async (plan) => {
      session.plan = plan;
      const { status, body } = await call();

      expect(status).toBe(200);
      expect(body.metered).toBe(false);
      expect(Object.keys(body).sort()).toEqual(["metered", "plan"]);
      // Belt and braces: nothing numeric anywhere in the payload.
      expect(JSON.stringify(body)).not.toMatch(/\d/);
    },
  );

  it("ADMIN is unmetered AND flagged unlimited — still with no number", () => {
    // The distinction that matters: LITE is outside the credit system because
    // its tier does not buy credits; ADMIN is outside it because it is never
    // charged. Collapsing them (the old shared assertion) meant an admin saw a
    // blank space where the credit surface should be, which made the funnel
    // untestable from an admin login.
    //
    // ⚠️ The Q8 guarantee is UNCHANGED and still enforced below: `unlimited` is
    // a boolean, so the payload still contains no digit. A future
    // `balanceCredits: Infinity` would serialise to `null`, and a literal
    // number would trip the same regex — either way this test catches it.
    return (async () => {
      session.plan = "ADMIN";
      const { status, body } = await call();

      expect(status).toBe(200);
      expect(body.metered).toBe(false);
      expect(body.unlimited).toBe(true);
      expect(Object.keys(body).sort()).toEqual(["metered", "plan", "unlimited"]);
      expect(JSON.stringify(body)).not.toMatch(/\d/);
    })();
  });

  it.each(["LITE", "FREE", "ADMIN"] as const)(
    "%s never READS a credit balance — the query is inside the metered branch",
    async (plan) => {
      // Q8: "A credit check must never run for a LITE user." Returning a zero
      // and letting the client decide would satisfy the letter of that and not
      // the substance — and it would materialise nothing, but it would still
      // put a LITE creator on the credit read path.
      session.plan = plan;
      await call();
      expect(balanceReads.count).toBe(0);
      expect(getCreditBalance).not.toHaveBeenCalled();
    },
  );

  it("PROVES THE ABOVE IS NOT VACUOUS: a PRO creator DOES get read", async () => {
    session.plan = "PRO";
    await call();
    expect(balanceReads.count).toBe(1);
  });

  it("⚠️ A TRIALING creator gets NO numbers either — even though their tier is MAX", async () => {
    // The trial is harder than LITE and this is where it shows. LITE is safe
    // because its TIER is unmetered; a trialing creator resolves to MAX, which
    // IS metered, and has no CreditAccount at all since `grantTrialCredits` was
    // deleted (owner, 2026-08-13). A route that asked the tier-level question
    // would read a balance for an account that has none and render a credit
    // card to a creator who is never charged.
    session.plan = "MAX";
    session.creditMetered = false; // what requireCreatorWithPlan resolves mid-trial

    const { status, body } = await call();

    expect(status).toBe(200);
    expect(body.metered).toBe(false);
    expect(balanceReads.count).toBe(0);
    expect(getCreditBalance).not.toHaveBeenCalled();
    // No balance, no allotment, no prices — nothing numeric to render.
    expect(body.balanceCredits).toBeUndefined();
    expect(body.monthlyAllotmentCredits).toBeUndefined();
    expect(JSON.stringify(body)).not.toMatch(/\d/);
  });
});

describe("a FULL admin (adminRole ADMIN) is unlimited, on MAX (2026-10-12)", () => {
  it("returns { metered: false, unlimited: true, plan: MAX } and reads no balance", async () => {
    // requireCreatorWithPlan maps adminRole=ADMIN to the MAX creator plan for
    // FEATURES, and `isCreditMeteredUser` is false for them because the debit
    // never charges them (lib/credits/debit.ts check 0a). Replaces the
    // 2026-09-14 case that showed a real admin metered numbers.
    session.plan = "MAX";
    session.creditMetered = false;
    exempt.value = true;
    const { status, body } = await call();

    expect(status).toBe(200);
    expect(body).toEqual({ metered: false, unlimited: true, plan: "MAX" });
    expect(getCreditBalance).not.toHaveBeenCalled();
  });

  it("PROVES THE ABOVE IS NOT VACUOUS: the same unmetered MAX, NOT an admin, gets no unlimited flag", async () => {
    session.plan = "MAX";
    session.creditMetered = false;
    const { body } = await call();
    expect(body).toEqual({ metered: false, plan: "MAX" });
  });
});

describe("a metered creator", () => {
  it("returns the balance, the allotment, and the edit price (editing only, 2026-10-21)", async () => {
    session.plan = "PRO";
    const { body } = await call();

    expect(body.metered).toBe(true);
    expect(body.plan).toBe("PRO");
    expect(body.balanceCredits).toBe(42);
    // ⬅️ 2026-08-08: PRO's allotment was re-derived to 90, and `postCostCredits`
    // is now the PREMIUM (partner warmup+post) price of 2 — API posting is not
    // credit-metered at all, so there is no "cost of a post" to report. The
    // field name is unchanged deliberately (it is the wire contract two credit
    // cards and the visual fixtures already read); what it MEANS is documented
    // on the route.
    expect(body.monthlyAllotmentCredits).toBe(MONTHLY_CREDIT_ALLOTMENT.PRO);
    // ⬅️ 2026-10-21 (owner: "Pro 56 / Max 80", credits for editing only).
    // `postCostCredits` stays on the wire for one release at 0: posting costs
    // no credits.
    expect(body.monthlyAllotmentCredits).toBe(56);
    expect(body.postCostCredits).toBe(0);
    expect(body.editCostCredits).toBe(priceCredits("EDIT"));
    expect(body.editCostCredits).toBe(4);
    expect(body.accountStatus).toBe("ACTIVE");
    expect(body.currentCycleKey).toBe("2026-07");
  });

  it("uses MAX's allotment for a MAX creator (2026-10-21: 80)", async () => {
    session.plan = "MAX";
    const { body } = await call();
    expect(body.monthlyAllotmentCredits).toBe(MONTHLY_CREDIT_ALLOTMENT.MAX);
    expect(body.monthlyAllotmentCredits).toBe(80);
  });

  it("does not flag a healthy balance as low", async () => {
    const { body } = await call();
    expect(body.lowBalance).toBe(false);
  });

  it("flags a balance at or below the threshold as low", async () => {
    vi.mocked(getCreditBalance).mockResolvedValueOnce({
      creditAccountId: "acct_1",
      userId: "u1",
      balanceCredits: LOW_BALANCE_THRESHOLD_CREDITS,
      planBalanceCredits: 0,
      currentCycleKey: "2026-07",
      status: "ACTIVE",
      lifetimeGrantedCredits: 100,
      lifetimeSpentCredits: 95,
    });
    const { body } = await call();
    expect(body.lowBalance).toBe(true);
  });

  it("passes an operator FREEZE through, so the client can say so instead of selling credits", async () => {
    vi.mocked(getCreditBalance).mockResolvedValueOnce({
      creditAccountId: "acct_1",
      userId: "u1",
      balanceCredits: 120,
      planBalanceCredits: 0,
      currentCycleKey: "2026-07",
      status: "FROZEN",
      lifetimeGrantedCredits: 500,
      lifetimeSpentCredits: 380,
    });
    const { body } = await call();
    expect(body.accountStatus).toBe("FROZEN");
  });
});

describe("auth", () => {
  it("returns the session helper's error response untouched", async () => {
    const { NextResponse } = await import("next/server");
    session.error = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const res = await GET();
    expect(res.status).toBe(401);
    // No balance was read for an unauthenticated caller.
    expect(getCreditBalance).not.toHaveBeenCalled();
  });
});
