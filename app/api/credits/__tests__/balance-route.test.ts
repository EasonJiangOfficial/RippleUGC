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
   * Mirrors what `requireCreatorWithPlan` resolves: PRO/MAX are metered (a Max
   * trial included); a full admin is not. `null` means "derive it from
   * `plan`"; a test modelling a full admin sets it to `false` explicitly.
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

// The included edits (trial or the month's Pro / Max edits). Default: the
// month's edits are used, so the next edit needs credits.
const included = vi.hoisted(() => ({
  value: {
    trialEditsRemaining: null as number | null,
    monthlyEditsRemaining: 0 as number | null,
    editingPaused: false,
  },
}));
vi.mock("@/lib/editor/creator-requests", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/editor/creator-requests")>()),
  includedEditsLeft: vi.fn(async () => included.value),
}));

import { GET } from "../balance/route";
import { LOW_BALANCE_THRESHOLD_CREDITS } from "@/lib/credits/low-balance";
import { getCreditBalance } from "@/lib/credits/account";
import { priceCredits } from "@/lib/credits/rates";

beforeEach(() => {
  session.userId = "u1";
  session.plan = "PRO";
  session.error = null;
  session.creditMetered = null;
  included.value = { trialEditsRemaining: null, monthlyEditsRemaining: 0, editingPaused: false };
  balanceReads.count = 0;
  vi.mocked(getCreditBalance).mockClear();
});

async function call() {
  const res = await GET();
  return { status: res.status, body: await res.json() };
}

describe("OWNER SPEC Q8 — a non-metered plan gets NO numbers", () => {
  // SPEC CHANGED 2026-10-23: ADMIN used to also carry `unlimited: true`. That
  // branch is deleted, so ADMIN gets the exact two-key shape LITE/FREE get.
  //
  // ⬅️ ULTRA dropped 2026-08-26: the tier is gone from the Prisma enum (owner:
  // "ultra tier shouldn't exist anywhere"; production held zero such rows), so
  // it is no longer a value `session.plan` can hold.
  it.each(["LITE", "FREE", "ADMIN"] as const)(
    "%s receives { metered: false } and no numeric field whatsoever",
    async (plan) => {
      session.plan = plan;
      const { status, body } = await call();

      expect(status).toBe(200);
      expect(body).toEqual({ metered: false, plan });
      expect(body).not.toHaveProperty("unlimited");
      // Belt and braces: nothing numeric anywhere in the payload.
      expect(JSON.stringify(body)).not.toMatch(/\d/);
    },
  );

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

  // SPEC CHANGED 2026-10-23: a Max trial is credit-metered (it may buy packs
  // and spend them on over-limit edits), so it gets real numbers — with no
  // allotment, because no plan grants credits.
  it("a Max trial is metered and reads its balance, with a 0 allotment", async () => {
    session.plan = "MAX";

    const { status, body } = await call();

    expect(status).toBe(200);
    expect(body.metered).toBe(true);
    expect(balanceReads.count).toBe(1);
    expect(body.monthlyAllotmentCredits).toBe(0);
  });
});

// SPEC CHANGED 2026-10-23: a full admin used to get `unlimited: true`.
describe("a FULL admin (adminRole ADMIN) gets the plain unmetered shape", () => {
  it("returns { metered: false, plan: MAX }, no unlimited key, and reads no balance", async () => {
    // requireCreatorWithPlan maps adminRole=ADMIN to the MAX creator plan for
    // FEATURES, and `isCreditMeteredUser` is false for them.
    session.plan = "MAX";
    session.creditMetered = false;
    const { status, body } = await call();

    expect(status).toBe(200);
    expect(body).toEqual({ metered: false, plan: "MAX" });
    expect(body).not.toHaveProperty("unlimited");
    expect(getCreditBalance).not.toHaveBeenCalled();
  });
});

describe("a metered creator", () => {
  it("returns the balance, a 0 allotment, and the edit price", async () => {
    session.plan = "PRO";
    const { body } = await call();

    expect(body.metered).toBe(true);
    expect(body.plan).toBe("PRO");
    expect(body.balanceCredits).toBe(42);
    // SPEC CHANGED 2026-10-23 (owner: "Don't offer any credits."): this was
    // PRO's monthly 56. No plan grants credits, so the deprecated field is
    // always 0 until the integrator removes it.
    expect(body.monthlyAllotmentCredits).toBe(0);
    // `postCostCredits` stays on the wire at 0: posting costs no credits.
    expect(body.postCostCredits).toBe(0);
    expect(body.editCostCredits).toBe(priceCredits("EDIT"));
    expect(body.editCostCredits).toBe(4);
    expect(body.accountStatus).toBe("ACTIVE");
    expect(body.currentCycleKey).toBe("2026-07");
  });

  // SPEC CHANGED 2026-10-23: this was MAX's monthly 80.
  it("reports a 0 allotment for a MAX creator too", async () => {
    session.plan = "MAX";
    const { body } = await call();
    expect(body.metered).toBe(true);
    expect(body.monthlyAllotmentCredits).toBe(0);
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

  // ui-F1: a Pro creator with included edits left must not be told "low".
  it.each([
    ["included Pro edits left", { trialEditsRemaining: null, monthlyEditsRemaining: 7, editingPaused: false }],
    ["an unlimited month", { trialEditsRemaining: null, monthlyEditsRemaining: null, editingPaused: false }],
    ["a paused month", { trialEditsRemaining: null, monthlyEditsRemaining: null, editingPaused: true }],
    ["a trial (credits never pay for its edits)", { trialEditsRemaining: 0, monthlyEditsRemaining: null, editingPaused: false }],
  ])("a 0 balance is NOT low with %s", async (_label, value) => {
    included.value = value;
    vi.mocked(getCreditBalance).mockResolvedValueOnce({
      creditAccountId: "acct_1",
      userId: "u1",
      balanceCredits: 0,
      planBalanceCredits: 0,
      currentCycleKey: "2026-07",
      status: "ACTIVE",
      lifetimeGrantedCredits: 0,
      lifetimeSpentCredits: 0,
    });
    const { body } = await call();
    expect(body).toMatchObject({ balanceCredits: 0, nextEditNeedsCredits: false, lowBalance: false });
    // The monthly limit itself is never sent.
    expect(body).not.toHaveProperty("monthlyEditsRemaining");
    // r1-NEW-1: paused is said, not folded into "included".
    expect(body.editingPaused).toBe(value.editingPaused);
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
