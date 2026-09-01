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

import { GET } from "../packs/route";
import { CREDIT_PACKS } from "@/lib/credits/packs";

const ALL_ENV_VARS = CREDIT_PACKS.map((p) => p.priceEnvVar);
const PREV: Record<string, string | undefined> = {};

beforeEach(() => {
  session.plan = "PRO";
  session.error = null;
  session.creditMetered = null;
  session.trialFunded = false;
  for (const v of ALL_ENV_VARS) {
    PREV[v] ??= process.env[v];
    delete process.env[v];
  }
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

  it("returns every pack once all four are configured, smallest first", async () => {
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
    expect(packsSrc).toMatch(
      /const purchasable = !trialFunded && \(creditMetered \|\| plan === "ADMIN"\)/,
    );
    expect(topupSrc).toMatch(/if \(!creditMetered && plan !== "ADMIN"\)/);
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
