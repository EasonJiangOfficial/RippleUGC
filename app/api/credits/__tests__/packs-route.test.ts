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
   * Mirrors what `requireCreatorWithPlan` now resolves (2026-08-13): PRO/MAX
   * are metered UNLESS the account is on a free trial. `null` means "derive it
   * from `plan`", which is what every pre-existing test in this file wants; a
   * test modelling a TRIALING creator sets it to `false` explicitly.
   */
  creditMetered: null as boolean | null,
  /**
   * Is Ripple's trial paying for this account? Owner, 2026-08-31: *"don't allow
   * them to buy credits on trial. If they try to, tell them to upgrade to one
   * of the plans"*. Defaults false — only a test modelling a TRIALING creator
   * sets it.
   */
  trialFunded: false,
}));
vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: vi.fn(async () => ({
    userId: "u1",
    plan: session.plan,
    creditMetered:
      session.creditMetered ?? ["PRO", "MAX"].includes(session.plan as string),
    trialFunded: session.trialFunded,
    error: session.error,
  })),
}));

/** Is the session user a FULL admin (`isCreditExempt`, lib/credits/debit.ts)? */
const exempt = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/credits/debit", () => ({
  isCreditExempt: vi.fn(async () => exempt.value),
}));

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
  session.trialFunded = false;
  exempt.value = false;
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

describe("a TRIALING creator is never sold credits", () => {
  it("is not purchasable and is sent an EMPTY pack list", async () => {
    // Not merely hidden by the client: a non-metered creator is never SENT the
    // list, so no future render path can surface a Buy button to an account
    // that is outside the credit system (owner, 2026-08-13).
    process.env.STRIPE_CREDIT_TOPUP_PRICE_ID = "price_starter";
    session.plan = "MAX";
    session.creditMetered = false;

    const { status, body } = await call();

    expect(status).toBe(200);
    expect(body.purchasable).toBe(false);
    expect(body.packs).toEqual([]);
  });

  it("PROVES THE ABOVE IS NOT VACUOUS: the same MAX plan, NOT trialing, is sold packs", async () => {
    process.env.STRIPE_CREDIT_TOPUP_PRICE_ID = "price_starter";
    session.plan = "MAX";
    session.creditMetered = true;

    const { body } = await call();

    expect(body.purchasable).toBe(true);
    expect(body.packs).toHaveLength(1);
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
   * ⬅️ ADMIN LEFT THE Q8 LIST ON 2026-08-31. It used to be asserted here as
   * `purchasable: false` alongside LITE/FREE; the owner walked the sidebar's
   * admin-only "Get more credits" link into the refusal this produced and
   * called the resulting page a dead end. See the route docblock. The case is
   * REWRITTEN, not deleted — Q8 itself is untouched, and LITE/FREE above prove
   * it still bites.
   */
  it("ADMIN gets purchasable:true and the full pack list", async () => {
    for (const p of CREDIT_PACKS) process.env[p.priceEnvVar] = `price_${p.id}`;
    session.plan = "ADMIN";

    const { body } = await call();

    expect(body.purchasable).toBe(true);
    expect(body.packs.map((p: { id: string }) => p.id)).toEqual(
      CREDIT_PACKS.map((p) => p.id),
    );
  });

  it("a FULL admin (MAX, unmetered since 2026-10-12) may still buy, like ADMIN", async () => {
    for (const p of CREDIT_PACKS) process.env[p.priceEnvVar] = `price_${p.id}`;
    session.plan = "MAX";
    session.creditMetered = false;
    exempt.value = true;

    const { body } = await call();

    expect(body.purchasable).toBe(true);
    expect(body.packs).toHaveLength(CREDIT_PACKS.length);
  });

  /**
   * ⚠️ Companion to the topup route's own trial case. A trial that ever reads
   * as credit-metered must STILL be sent an empty pack list, or /credits
   * renders Buy buttons that the top-up route then 403s — the exact
   * list/purchase disagreement the ADMIN reversal was about.
   */
  it("a funded trial is never sold packs, even if it reads as credit-metered", async () => {
    for (const p of CREDIT_PACKS) process.env[p.priceEnvVar] = `price_${p.id}`;
    session.plan = "MAX";
    session.trialFunded = true;
    session.creditMetered = true;

    const { body } = await call();

    expect(body.purchasable).toBe(false);
    // Q8: a non-purchasable creator is sent no figures at all, not even a size.
    expect(body.packs).toEqual([]);
  });

  it("list purchasable and topup admit the SAME set — a Buy button never 403s", () => {
    // The invariant was never "ADMIN is refused"; it is that the list and the
    // purchase agree. Both read `creditMetered` plus the one named plan, and
    // — since 2026-08-31 — both exclude a funded trial FIRST.
    const packsSrc = readFileSync(join(__dirname, "../packs/route.ts"), "utf8");
    const topupSrc = readFileSync(join(__dirname, "../topup/route.ts"), "utf8");
    // Since 2026-10-12 both also admit a FULL admin by the same predicate.
    expect(packsSrc).toMatch(
      /const purchasable =\s*!trialFunded && \(creditMetered \|\| plan === "ADMIN" \|\| \(await isCreditExempt\(userId\)\)\)/,
    );
    expect(topupSrc).toMatch(
      /if \(!creditMetered && plan !== "ADMIN" && !\(await isCreditExempt\(userId\)\)\)/,
    );
  });

  /**
   * ═══ NO CREDIT TOP-UPS ON THE TRIAL (owner, 2026-08-31) ══════════════════
   * Verbatim: *"don't allow them to buy credits on trial. If they try to, tell
   * them to upgrade to one of the plans"*.
   *
   * ⚠️ PINNED ON `trialFunded`, NOT ON `creditMetered`, AND THAT IS THE WHOLE
   * POINT OF THE TEST. A funded trial is not credit-metered TODAY, so both
   * routes would already refuse it by accident. The SAME 2026-08-31 ruling
   * funds the trial with real credits (lib/credits/trial-grant.ts) — the
   * change most likely to make a trial read as metered and silently re-open
   * both surfaces to the one cohort the owner excluded.
   */
  it("both routes exclude a funded trial on its OWN flag, not via creditMetered", () => {
    const packsSrc = readFileSync(join(__dirname, "../packs/route.ts"), "utf8");
    const topupSrc = readFileSync(join(__dirname, "../topup/route.ts"), "utf8");
    expect(packsSrc).toMatch(/!trialFunded/);
    expect(topupSrc).toMatch(/if \(trialFunded\)/);
    // And the refusal must send them somewhere, not just say no.
    expect(topupSrc).toMatch(/Upgrade to one of the plans/i);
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
