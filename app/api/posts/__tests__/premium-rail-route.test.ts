/**
 * `GET /api/posts/premium-rail` — the gate the composer decides from.
 *
 * The predicate suite proves the hide/disable RULE. This one proves the SERVER
 * feeds it the truth, and it pins the two things a route can be uniquely wrong
 * about:
 *
 *   1. IT REPORTS THE DEPLOYMENT'S REAL CAPABILITY. `railAvailable` must come
 *      from the SAME handoff-Sheet check `lib/scheduling/destination.ts` and
 *      `lib/scheduling/hooks.ts` pass as `premiumRailAvailable`. If it were
 *      re-derived — or hard-coded true — the composer would offer a rail this
 *      service silently downgrades, which is the entire failure mode.
 *   2. SPEC Q8'S STRONGER CLAUSE: "a credit check must never run for a LITE
 *      user." Asserted as "CreditAccount is never touched", not as "a zero came
 *      back" — the same standard app/api/credits/__tests__/balance-route.test.ts
 *      holds itself to.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import type { Plan } from "@prisma/client";

const session = vi.hoisted(() => ({
  userId: "u1" as string | null,
  plan: "MAX" as Plan | null,
  error: null as unknown,
}));

vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: vi.fn(async () => ({
    userId: session.userId,
    plan: session.plan,
    error: session.error,
  })),
}));

const balanceReads = vi.hoisted(() => ({ count: 0, balance: 50, status: "ACTIVE" }));

vi.mock("@/lib/credits/account", () => ({
  getCreditBalance: vi.fn(async (userId: string) => {
    balanceReads.count += 1;
    return {
      creditAccountId: "acct_1",
      userId,
      balanceCredits: balanceReads.balance,
      currentCycleKey: "2026-08",
      status: balanceReads.status as "ACTIVE" | "FROZEN",
      lifetimeGrantedCredits: BigInt(190),
      lifetimeSpentCredits: BigInt(140),
    };
  }),
}));

import { GET } from "../premium-rail/route";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";
import { priceCredits } from "@/lib/credits/rates";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";
import { PLAN_TIERS } from "@/lib/plan-tiers";
import { evaluatePremiumRailOffer } from "@/lib/plan/premium-rail";

const SAVED: Record<string, string | undefined> = {};

function configureSheet() {
  for (const name of HANDOFF_SHEET_ENV_VARS) process.env[name] = `set-${name}`;
}
function unconfigureSheet() {
  for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];
}

beforeEach(() => {
  session.userId = "u1";
  session.plan = "MAX";
  session.error = null;
  balanceReads.count = 0;
  balanceReads.balance = 50;
  balanceReads.status = "ACTIVE";
  for (const name of HANDOFF_SHEET_ENV_VARS) SAVED[name] = process.env[name];
  unconfigureSheet();
});

afterEach(() => {
  for (const name of HANDOFF_SHEET_ENV_VARS) {
    if (SAVED[name] === undefined) delete process.env[name];
    else process.env[name] = SAVED[name];
  }
});

async function call() {
  const res = await GET();
  return { status: res.status, body: await res.json() };
}

describe("railAvailable reports THIS deployment's real capability", () => {
  it("is FALSE with no handoff-Sheet configuration — the state of every environment today", () => {
    // lib/sheets/handoff-config.ts: "NOTHING HERE IS PRESENT IN THE REPO TODAY".
    // The composer hides the control on this, which is why the rail is
    // unreachable in practice and nobody can be sold something undeliverable.
    return call().then(({ body }) => {
      expect(body.railAvailable).toBe(false);
      expect(evaluatePremiumRailOffer(body).offered).toBe(false);
    });
  });

  it("is TRUE once every required variable is present", async () => {
    configureSheet();
    const { body } = await call();
    expect(body.railAvailable).toBe(true);
    expect(evaluatePremiumRailOffer(body).offered).toBe(true);
  });

  it("a PARTIALLY configured Sheet is NOT available", async () => {
    // Three of four variables is not a working integration — the same answer
    // lib/scheduling/__tests__/destination.test.ts pins for the routing side.
    configureSheet();
    delete process.env.HANDOFF_SHEET_REFRESH_TOKEN;
    const { body } = await call();
    expect(body.railAvailable).toBe(false);
  });

  it("never leaks WHICH variables are missing", async () => {
    // The server knows; the browser has no business knowing. Asserted on the
    // serialised payload so a future field cannot smuggle them out.
    const { body } = await call();
    const wire = JSON.stringify(body);
    for (const name of HANDOFF_SHEET_ENV_VARS) expect(wire).not.toContain(name);
  });
});

describe("planEligible is the routing table, tier for tier", () => {
  it.each(PLAN_TIERS)("%s matches isExternalHandoffPlan", async (plan) => {
    session.plan = plan;
    const { body } = await call();
    expect(body.planEligible).toBe(isExternalHandoffPlan(plan));
  });
});

describe("SPEC Q8 — a non-metered plan's gate never touches CreditAccount", () => {
  it.each(["LITE", "FREE", "ADMIN", "ULTRA"] as const)(
    "%s: no balance read, no account created",
    async (plan) => {
      session.plan = plan;
      const { status, body } = await call();
      expect(status).toBe(200);
      expect(body.creditMetered).toBe(false);
      expect(balanceReads.count).toBe(0);
      expect(body.accountStatus).toBeNull();
    },
  );

  it("a METERED plan DOES read the balance (guards the guard)", async () => {
    // Without this the assertions above would pass on a route that never reads
    // a balance for anyone.
    session.plan = "PRO";
    const { body } = await call();
    expect(balanceReads.count).toBe(1);
    expect(body.creditMetered).toBe(true);
    expect(body.balanceCredits).toBe(50);
  });
});

describe("the price on the wire is the rate table's", () => {
  it("requiredCredits === priceCredits('PREMIUM_POST', 1) on every plan", async () => {
    for (const plan of PLAN_TIERS) {
      session.plan = plan;
      const { body } = await call();
      expect(body.requiredCredits).toBe(priceCredits("PREMIUM_POST", 1));
    }
  });
});

describe("the operator freeze reaches the client", () => {
  it("FROZEN is reported and blocks the offer", async () => {
    configureSheet();
    balanceReads.status = "FROZEN";
    const { body } = await call();
    expect(body.accountStatus).toBe("FROZEN");
    const offer = evaluatePremiumRailOffer(body);
    expect(offer).toMatchObject({
      offered: true,
      blocked: { reason: "ACCOUNT_FROZEN" },
    });
  });
});

describe("auth", () => {
  it("passes the session helper's error straight through", async () => {
    const { NextResponse } = await import("next/server");
    session.userId = null;
    session.plan = null;
    session.error = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const res = await GET();
    expect(res.status).toBe(401);
    expect(balanceReads.count).toBe(0);
  });
});
