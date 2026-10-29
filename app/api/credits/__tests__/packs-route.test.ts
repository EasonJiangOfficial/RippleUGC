/**
 * `GET /api/credits/packs` — what this runtime can actually SELL.
 *
 * ═══ WHY THIS ROUTE EXISTS AT ALL ═════════════════════════════════════════
 * `sellablePacks()` shipped with the pack table and had ZERO production
 * callers for its whole life — reachable only from its own unit test. That was
 * structural: sellability is `Boolean(process.env[pack.priceEnvVar])`, and
 * /credits is a client component, so the page could not ask and rendered all
 * declared packs unconditionally. Three of four Buy buttons led to a pack the
 * runtime has no Stripe price for.
 *
 * So the contracts under test are the two that make the page honest:
 *   1. a pack with no configured price is NEVER offered;
 *   2. the wire carries no `priceEnvVar` — not its value, and not its NAME.
 */
import { readFileSync } from "fs";
import { join } from "path";
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Plan } from "@prisma/client";

const session = vi.hoisted(() => ({
  plan: "PRO" as Plan | null,
  error: null as unknown,
  /**
   * Mirrors what `requireCreatorWithPlan` resolves. `null` means "derive it
   * with the REAL `isCreditMeteredUser`" from `plan` + `adminRole`, so the
   * route is fed the same answer production computes.
   */
  creditMetered: null as boolean | null,
  adminRole: "USER" as string,
  /**
   * Is Ripple's trial paying for this account? Owner, 2026-08-31: *"don't allow
   * them to buy credits on trial. If they try to, tell them to upgrade to one
   * of the plans"*. Defaults false — only a test modelling a TRIALING creator
   * sets it.
   */
  trialFunded: false,
}));
vi.mock("@/lib/editor/creator-session", async () => {
  const { isCreditMeteredUser } = await vi.importActual<typeof import("@/lib/credits/plans")>("@/lib/credits/plans");
  return {
    requireCreatorWithPlan: vi.fn(async () => ({
      userId: "u1",
      plan: session.plan,
      creditMetered:
        session.creditMetered ??
        (session.plan !== null &&
          isCreditMeteredUser({
            plan: session.plan,
            adminRole: session.adminRole,
            stripeSubscriptionId: null,
            trialEndsAt: null,
          })),
      trialFunded: session.trialFunded,
      error: session.error,
    })),
  };
});

const editing = vi.hoisted(() => ({ paused: false }));
vi.mock("@/lib/editor/monthly-edit-budget", () => ({
  monthlyEditingPaused: vi.fn(async () => editing.paused),
}));

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

const stripeMock = vi.hoisted(() => ({
  /** priceId -> unit_amount, or a thrown error when the id is absent. */
  amounts: new Map<string, number>(),
  retrieved: [] as string[],
}));
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    prices: {
      retrieve: async (id: string) => {
        stripeMock.retrieved.push(id);
        const amount = stripeMock.amounts.get(id);
        if (amount === undefined) throw new Error("No such price");
        return { unit_amount: amount };
      },
    },
  }),
}));

import { GET } from "../packs/route";
import { CREDIT_PACKS } from "@/lib/credits/packs";
import { __resetPackPriceCache } from "@/lib/stripe/pack-prices";

const ALL_ENV_VARS = CREDIT_PACKS.map((p) => p.priceEnvVar);
const PREV: Record<string, string | undefined> = {};

beforeEach(() => {
  session.plan = "PRO";
  session.error = null;
  session.creditMetered = null;
  session.adminRole = "USER";
  session.trialFunded = false;
  editing.paused = false;
  for (const v of ALL_ENV_VARS) {
    PREV[v] ??= process.env[v];
    delete process.env[v];
  }
  stripeMock.amounts.clear();
  stripeMock.retrieved.length = 0;
  // The route caches an amount for the life of the process (a Stripe Price's
  // unit_amount is immutable), so a test that changed the fixture would
  // otherwise read the previous test's answer.
  __resetPackPriceCache();
});

async function call() {
  const res = await GET();
  return { status: res.status, body: await res.json() };
}

// billing-F2: a trialing creator is never sold credits. Trial edits are never
// debited and stop at TRIAL_EDIT_LIMIT, so a pack would buy nothing.
describe("a Max trial is NOT sold packs", () => {
  it("is not purchasable, is told TRIAL, and gets no pack list", async () => {
    process.env.STRIPE_CREDIT_TOPUP_PRICE_ID = "price_starter";
    session.plan = "MAX";
    session.trialFunded = true;

    const { status, body } = await call();

    expect(status).toBe(200);
    expect(body.purchasable).toBe(false);
    expect(body.reason).toBe("TRIAL");
    expect(body.packs).toEqual([]);
  });
});

describe("a paused plan (monthly edit limit 0) is NOT sold packs", () => {
  it("is not purchasable, is told EDITING_PAUSED, and never reaches Stripe", async () => {
    process.env.STRIPE_CREDIT_TOPUP_PRICE_ID = "price_starter";
    stripeMock.amounts.set("price_starter", 5000);
    editing.paused = true;

    const { status, body } = await call();

    expect(status).toBe(200);
    expect(body.purchasable).toBe(false);
    expect(body.reason).toBe("EDITING_PAUSED");
    expect(body.packs).toEqual([]);
    expect(stripeMock.retrieved).toEqual([]);
  });
});

describe("only what can actually be charged for", () => {
  it("offers NOTHING when no Stripe price is configured", async () => {
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(body.packs).toEqual([]);
    // An empty list is a REAL answer, not an error — the page renders an honest
    // panel for it rather than a Buy button that 503s.
    expect(body.purchasable).toBe(true);
  });

  it("offers exactly the packs whose price id is set", async () => {
    process.env.STRIPE_CREDIT_TOPUP_PRICE_ID = "price_starter";
    const { body } = await call();
    expect(body.packs.map((p: { id: string }) => p.id)).toEqual(["starter"]);
  });

  it("counts a BLANK price id as unconfigured — never hands Stripe an empty price", async () => {
    process.env.STRIPE_CREDIT_TOPUP_PRICE_ID = "   ";
    const { body } = await call();
    expect(body.packs).toEqual([]);
  });

  it("returns every pack once they are all configured, smallest first", async () => {
    // Derived from the table so a pack added tomorrow is covered here.
    for (const p of CREDIT_PACKS) process.env[p.priceEnvVar] = `price_${p.id}`;
    const { body } = await call();
    expect(body.packs.map((p: { id: string }) => p.id)).toEqual(
      CREDIT_PACKS.map((p) => p.id),
    );
    const sizes = body.packs.map((p: { credits: number }) => p.credits);
    expect([...sizes].sort((a: number, b: number) => a - b)).toEqual(sizes);
  });
});

describe("the wire carries no server config", () => {
  it("⛔ never ships priceEnvVar — not its value, and not its NAME", async () => {
    for (const p of CREDIT_PACKS) process.env[p.priceEnvVar] = `price_secret_${p.id}`;
    const { body } = await call();

    // Not vacuous — there IS something to leak.
    expect(body.packs.length).toBe(CREDIT_PACKS.length);

    const wire = JSON.stringify(body);
    for (const p of CREDIT_PACKS) {
      // The value would be an outright leak of a Stripe price id…
      expect(wire).not.toContain(`price_secret_${p.id}`);
      // …and the NAME tells an attacker exactly which config gap to probe for.
      expect(wire).not.toContain(p.priceEnvVar);
    }
    for (const pack of body.packs) {
      expect(Object.keys(pack).sort()).toEqual(["blurb", "credits", "id", "name"]);
    }
  });
});

describe("OWNER SPEC Q8 — a non-metered plan is told, not sold", () => {
  it.each(["LITE", "FREE"] as const)("%s gets purchasable:false and NO packs", async (plan) => {
    for (const p of CREDIT_PACKS) process.env[p.priceEnvVar] = `price_${p.id}`;
    session.plan = plan;

    const { body } = await call();

    expect(body.purchasable).toBe(false);
    expect(body.reason).toBe("PLAN_NOT_METERED");
    // Not merely hidden by the client — never SENT, so no render path can
    // surface it. `POST /api/credits/topup` 403s these plans anyway; offering
    // them a pack list would be buttons that exist to fail.
    expect(body.packs).toEqual([]);
  });

  it("sends a non-metered plan NO NUMBER of any kind, not even a pack size", async () => {
    for (const p of CREDIT_PACKS) process.env[p.priceEnvVar] = `price_${p.id}`;
    session.plan = "LITE";
    const { body } = await call();
    expect(JSON.stringify(body)).not.toMatch(/\d/);
  });

  it("PROVES THAT IS NOT VACUOUS: the same config DOES send packs to PRO", async () => {
    for (const p of CREDIT_PACKS) process.env[p.priceEnvVar] = `price_${p.id}`;
    session.plan = "PRO";
    const { body } = await call();
    expect(body.packs.length).toBe(CREDIT_PACKS.length);
  });

  /**
   * SPEC CHANGED 2026-10-23 (packs: "pro and max"). The 2026-08-31 ADMIN
   * allowance and the trial refusal are gone: the ADMIN plan and a full admin
   * are refused like LITE. A trial is refused with TRIAL (see the block above).
   */
  it.each([
    { label: "plan ADMIN", plan: "ADMIN" as Plan, adminRole: "USER" },
    { label: "a full admin", plan: "MAX" as Plan, adminRole: "ADMIN" },
  ])("$label gets purchasable:false, PLAN_NOT_METERED and NO packs", async ({ plan, adminRole }) => {
    for (const p of CREDIT_PACKS) process.env[p.priceEnvVar] = `price_${p.id}`;
    session.plan = plan;
    session.adminRole = adminRole;

    const { body } = await call();

    expect(body).toEqual({ purchasable: false, reason: "PLAN_NOT_METERED", packs: [] });
    expect(stripeMock.retrieved).toEqual([]);
  });

  it("list purchasable and topup admit the SAME set — a Buy button never 403s", () => {
    // Both read `creditMetered` and `trialFunded` and nothing else: no named
    // plan, no admin carve-out.
    const packsSrc = readFileSync(join(__dirname, "../packs/route.ts"), "utf8");
    const topupSrc = readFileSync(join(__dirname, "../topup/route.ts"), "utf8");
    expect(packsSrc).toMatch(/const purchasable = creditMetered && !trialFunded && !paused;/);
    expect(topupSrc).toMatch(/if \(trialFunded\) \{/);
    expect(topupSrc).toMatch(/if \(!creditMetered\) \{/);
    for (const src of [packsSrc, topupSrc]) {
      expect(src).not.toMatch(/isCreditExempt/);
      expect(src).not.toMatch(/plan [!=]== "ADMIN"/);
    }
  });
});

describe("auth", () => {
  it("passes the session helper's own error response straight through", async () => {
    session.plan = null;
    session.error = new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
    });
    const res = await GET();
    expect(res.status).toBe(401);
  });
});

/**
 * ═══ THE PRICE ON THE WIRE — WHAT THE DISCOUNT IS DERIVED FROM ═════════════
 * Owner, 2026-09-01: *"As the credit packages increase add some discounts"*.
 * /credits computes the badge from `priceCents`, so this route is the seam
 * where a WRONG or INVENTED price would become a wrong claim on a sales page.
 * Two properties matter: the amount is Stripe's, and its absence is survivable.
 */
describe("the Stripe amount rides along, and its absence is survivable", () => {
  it("sends what Stripe charges, per pack, in cents", async () => {
    for (const p of CREDIT_PACKS) process.env[p.priceEnvVar] = `price_${p.id}`;
    stripeMock.amounts.set("price_refill", 2_500);
    stripeMock.amounts.set("price_agency", 165_600);

    const { body } = await call();
    const byId = new Map(
      body.packs.map((p: { id: string; priceCents?: number }) => [p.id, p.priceCents]),
    );
    expect(byId.get("refill")).toBe(2_500);
    expect(byId.get("agency")).toBe(165_600);
  });

  it("⛔ OMITS the key for a pack Stripe could not answer for — never guesses", async () => {
    for (const p of CREDIT_PACKS) process.env[p.priceEnvVar] = `price_${p.id}`;
    stripeMock.amounts.set("price_agency", 165_600);

    const { body } = await call();
    for (const pack of body.packs) {
      // Every pack is still SOLD; only the priced one carries a figure.
      expect(Object.keys(pack)).toContain("id");
      if (pack.id !== "agency") expect(pack).not.toHaveProperty("priceCents");
    }
    expect(body.packs.length).toBe(CREDIT_PACKS.length);
  });

  it("a runtime Stripe never answers for still sells every pack", async () => {
    for (const p of CREDIT_PACKS) process.env[p.priceEnvVar] = `price_${p.id}`;
    const { body } = await call();
    expect(body.packs.length).toBe(CREDIT_PACKS.length);
    for (const pack of body.packs) {
      expect(Object.keys(pack).sort()).toEqual(["blurb", "credits", "id", "name"]);
    }
  });

  it("Q8: a non-purchasable plan is not even PRICED — no Stripe call, no number", async () => {
    for (const p of CREDIT_PACKS) process.env[p.priceEnvVar] = `price_${p.id}`;
    stripeMock.amounts.set("price_agency", 165_600);
    session.plan = "LITE";

    const { body } = await call();
    expect(body.packs).toEqual([]);
    expect(stripeMock.retrieved).toEqual([]);
  });

  it("asks Stripe ONCE per price id, however many times the page asks", async () => {
    process.env.STRIPE_CREDIT_PACK_AGENCY_PRICE_ID = "price_agency";
    stripeMock.amounts.set("price_agency", 165_600);
    await call();
    await call();
    expect(stripeMock.retrieved).toEqual(["price_agency"]);
  });
});

/**
 * ═══ A PACK PRICED UNDER THE EDITING FLOOR IS NEVER OFFERED (2026-10-22) ══
 * The webhook would not credit it and checkout refuses it, so the list must
 * not show it. An amount this runtime could not read stays listed: checkout
 * is the gate that decides.
 */
describe("never offers a pack below the editing floor", () => {
  it("drops a configured pack whose Stripe price loses money on editing", async () => {
    for (const p of CREDIT_PACKS) process.env[p.priceEnvVar] = `price_${p.id}`;
    // The live-on-the-day Creator price, which lost money (pack-floor.test.ts).
    stripeMock.amounts.set("price_creator", 27_000);
    stripeMock.amounts.set("price_agency", 165_600);

    const { body } = await call();
    const ids = body.packs.map((p: { id: string }) => p.id);
    expect(ids).not.toContain("creator");
    expect(ids).toContain("agency");
    expect(ids).toHaveLength(CREDIT_PACKS.length - 1);
  });
});
