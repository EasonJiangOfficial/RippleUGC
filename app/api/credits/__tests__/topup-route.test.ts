/**
 * `POST /api/credits/topup` — the credit-pack Checkout opener.
 *
 * Two contracts it exists to hold, both of them failure-shaped:
 *   1. FAIL CLOSED on missing config. `STRIPE_CREDIT_TOPUP_PRICE_ID` is a human
 *      config step (a one-time Stripe price must be created by hand). Unset, the
 *      route must 503 with a CRITICAL alert — never hand Stripe an empty price,
 *      and never silently no-op a Buy button.
 *   2. Q8. LITE is outside the credit system, so it cannot BUY credits either;
 *      selling a pack that plan can never spend takes money for nothing.
 *
 * It also pins that NOTHING is credited here — the balance moves only when the
 * paid webhook posts the TOPUP entry.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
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
    userId: session.userId,
    plan: session.plan,
    creditMetered:
      session.creditMetered ?? ["PRO", "MAX"].includes(session.plan as string),
    trialFunded: session.trialFunded,
    error: session.error,
  })),
}));

const guard = vi.hoisted(() => ({ response: null as unknown }));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: vi.fn(async () => guard.response),
}));

const mockSessionsCreate = vi.fn(async (..._a: unknown[]) => ({ id: "cs_1", url: "https://stripe.test/cs_1" }));
/** The Stripe Price's fixed amount. Default: well above every pack's floor. */
const mockPriceRetrieve = vi.fn(async (..._a: unknown[]): Promise<{ unit_amount: number | null }> => ({ unit_amount: 1_000_000 }));
vi.mock("@/lib/stripe", () => ({
  stripe: {
    checkout: { sessions: { create: (...a: unknown[]) => mockSessionsCreate(...a) } },
    prices: { retrieve: (...a: unknown[]) => mockPriceRetrieve(...a) },
  },
}));

vi.mock("@/lib/stripe-customer", () => ({
  getOrCreateStripeCustomer: vi.fn(async () => "cus_1"),
}));

const mockUserFindUnique = vi.fn(async (..._a: unknown[]) => ({
  id: "u1",
  email: "creator@example.com",
  name: "Creator",
  stripeCustomerId: "cus_1",
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) } },
}));

const mockRecordAlert = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
}));

import { POST } from "../topup/route";
import { TRIAL_UPGRADE_HREF } from "@/app/trial-copy";
import { CREDIT_PACKS } from "@/lib/credits/packs";
import { minimumSellablePackCents } from "@/lib/credits/pack-floor";
import { CREDIT_TOPUP_KIND, CREDIT_TOPUP_PACK_CREDITS } from "@/lib/stripe/credit-topup";

const PREV_PRICE = process.env.STRIPE_CREDIT_TOPUP_PRICE_ID;

beforeEach(() => {
  session.userId = "u1";
  session.plan = "PRO";
  session.error = null;
  session.creditMetered = null;
  session.trialFunded = false;
  guard.response = null;
  process.env.NEXTAUTH_URL = "http://localhost:3000";
  process.env.STRIPE_CREDIT_TOPUP_PRICE_ID = "price_topup";
  mockSessionsCreate.mockClear();
  mockPriceRetrieve.mockClear();
  mockRecordAlert.mockClear();
});

function req(body: unknown = {}): NextRequest {
  return new NextRequest("http://localhost/api/credits/topup", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

async function call(body: unknown = {}) {
  const res = await POST(req(body));
  return { status: res.status, body: await res.json() };
}

describe("FAIL CLOSED — unconfigured price id", () => {
  it("503s with a CRITICAL alert instead of calling Stripe", async () => {
    delete process.env.STRIPE_CREDIT_TOPUP_PRICE_ID;

    const { status, body } = await call();

    expect(status).toBe(503);
    expect(body.error).toMatch(/contact support/i);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert.mock.calls[0][0]).toMatchObject({ severity: "CRITICAL" });

    process.env.STRIPE_CREDIT_TOPUP_PRICE_ID = PREV_PRICE ?? "price_topup";
  });

  it("treats a blank price id as unconfigured (never sends '' to Stripe)", async () => {
    process.env.STRIPE_CREDIT_TOPUP_PRICE_ID = "   ";
    const { status } = await call();
    expect(status).toBe(503);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });
});

describe("OWNER SPEC Q8 — LITE cannot buy credits", () => {
  it.each(["LITE", "FREE"] as const)("%s is refused with 403", async (plan) => {
    session.plan = plan;
    const { status } = await call();
    expect(status).toBe(403);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });

  /**
   * ⬅️ ADMIN MOVED OUT OF THIS LIST ON 2026-08-31, and the case was rewritten
   * rather than dropped: the requirement inverted, so the assertion inverts
   * with it. ADMIN is unmetered because it is never CHARGED, not because it is
   * outside the product, and the blanket 403 turned the sidebar's deliberate
   * "Get more credits" link (owner: *"there should be a buy credits button
   * that goes to a page where I can buy credits"*, pinned by
   * `components/credits/__tests__/SidebarCredits.test.tsx`) into a dead end
   * that answered *"there is nothing here to buy on yours"*. Two owner rulings
   * were in contradiction and the refusal was winning.
   *
   * LITE and FREE above are what keeps this from being a hole: the gate was
   * narrowed to one named plan, not removed.
   */
  it("ADMIN is admitted — it is never charged, but it may still buy", async () => {
    session.plan = "ADMIN";
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(body.url).toBe("https://stripe.test/cs_1");
    expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
  });
});

/**
 * ═══ NO BUYING CREDITS ON THE TRIAL (owner, 2026-08-31) ════════════════════
 * Verbatim: *"don't allow them to buy credits on trial. If they try to, tell
 * them to upgrade to one of the plans"*.
 *
 * ⚠️ THE REFUSAL IS SERVER-SIDE BECAUSE HIDING IS NOT ENFORCEMENT. /credits
 * asks GET /api/credits/packs and renders what it gets, so a trialing creator
 * sees no packs — but this route is reachable with a bare fetch and it mints a
 * real Stripe Checkout session against a real card. The rule has to live here.
 */
describe("NO CREDIT TOP-UPS ON THE TRIAL", () => {
  it("refuses a trialing creator and never reaches Stripe", async () => {
    // The trial resolves to MAX — a plan that otherwise buys freely. Only the
    // trial flag distinguishes them, which is why the route reads it directly.
    session.plan = "MAX";
    session.trialFunded = true;

    const { status, body } = await call();

    expect(status).toBe(403);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
    // The owner asked for a way forward, not a bare refusal.
    expect(body.error).toMatch(/pick a plan/i);
    expect(body.upgrade).toBe(true);
    // ═══ AND THE WAY FORWARD IS A DESTINATION, NOT A SENTENCE ══════════════
    // Owner, 2026-08-31: *"For the trial period allow them to top up if they
    // decide to choose an upgraded plan. Obviously put them through the type
    // form if they haven't done it. If they have then just show the plan
    // cards..."*. The route names ONE href and /pricing/decide decides between
    // typeform and cards, so this route never grows a second copy of that rule.
    expect(body.upgradeHref).toBe(TRIAL_UPGRADE_HREF);
    expect(body.upgradeHref).toBe("/pricing/decide");
  });

  /**
   * ⚠️ THE REGRESSION THIS EXISTS TO CATCH. A funded trial is not
   * credit-metered today, so the pre-existing `!creditMetered` gate already
   * refuses it — by accident. The SAME 2026-08-31 ruling funds the trial with
   * real credits (lib/credits/trial-grant.ts). If that ever makes a trial read
   * as METERED, the old gate opens and starts charging trial users' cards.
   * Here the trial is metered AND still refused.
   */
  it("still refuses when the trial reads as credit-metered", async () => {
    session.plan = "MAX";
    session.trialFunded = true;
    session.creditMetered = true;

    const { status, body } = await call();

    expect(status).toBe(403);
    expect(body.error).toMatch(/pick a plan/i);
    expect(body.upgradeHref).toBe(TRIAL_UPGRADE_HREF);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });

  // ⚠️ THE OTHER HALF OF THE OWNER'S SENTENCE: *"allow them to top up if they
  // decide to choose an upgraded plan"*. The refusal keys on `trialFunded`,
  // which is false for any account with a real subscription, so upgrading is
  // itself the unlock — there is no flag anyone has to remember to clear.
  it("does not refuse a paying MAX creator who is not on a trial", async () => {
    session.plan = "MAX";
    session.trialFunded = false;

    const { status, body } = await call();

    expect(status).toBe(200);
    expect(body.upgradeHref).toBeUndefined();
    expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
  });
});

describe("the happy path", () => {
  it("opens a one-time session for exactly one pack and returns its URL", async () => {
    const { status, body } = await call();

    expect(status).toBe(200);
    expect(body).toMatchObject({
      url: "https://stripe.test/cs_1",
      credits: CREDIT_TOPUP_PACK_CREDITS,
    });

    const params = mockSessionsCreate.mock.calls[0][0] as Record<string, unknown>;
    expect(params.mode).toBe("payment");
    expect(params.line_items).toEqual([{ price: "price_topup", quantity: 1 }]);
    // NO adjustable_quantity: what Stripe charges and what the metadata claims
    // must not be separately variable, because the webhook credits the metadata.
    expect(JSON.stringify(params)).not.toContain("adjustable_quantity");
    expect(params.metadata).toEqual({
      kind: CREDIT_TOPUP_KIND,
      userId: "u1",
      credits: String(CREDIT_TOPUP_PACK_CREDITS),
    });
  });

  /**
   * ⚠️ INVERTED 2026-08-08, NOT DELETED. `from: "editing"` used to return the
   * creator to `/editing` — the standalone edit-request board. The owner
   * retired that page ("editing shouldnt be it's own page. this should be built
   * into the plan post flow and also the auto poster slideout when I click on a
   * row"), so the surface a creator was blocked on IS the planner now. The
   * token is kept in the closed map because a browser tab holding the previous
   * bundle still sends it, and this pins WHERE it lands.
   */
  it("returns a creator who bought from the retired /editing token to the planner", async () => {
    await call({ from: "editing" });
    const params = mockSessionsCreate.mock.calls[0][0] as Record<string, string>;
    expect(params.success_url).toBe("http://localhost:3000/posts/create?topup=success");
    expect(params.cancel_url).toBe("http://localhost:3000/posts/create?topup=cancelled");
  });

  /**
   * The map's VALUES may never carry a query string: `success_url`/`cancel_url`
   * append `?topup=…`, so a path that already had a `?` would produce a URL
   * with two of them. Cheap to state, impossible to notice by reading.
   */
  it.each([["create"], ["editing"]])(
    "the %s return path carries no query string of its own",
    async (from) => {
      await call({ from });
      const params = mockSessionsCreate.mock.calls[0][0] as Record<string, string>;
      expect(params.success_url.split("?").length).toBe(2);
      expect(params.cancel_url.split("?").length).toBe(2);
    },
  );

  it.each([
    ["an unknown token", { from: "somewhere-else" }],
    ["an absolute URL", { from: "https://evil.test/steal" }],
    ["a path", { from: "//evil.test" }],
    ["nothing at all", {}],
  ])(
    "never lets the caller steer the Stripe redirect — %s falls back to /posts/create",
    async (_label, body) => {
      await call(body);
      const params = mockSessionsCreate.mock.calls[0][0] as Record<string, string>;
      expect(params.success_url).toBe("http://localhost:3000/posts/create?topup=success");
      expect(params.cancel_url).toBe("http://localhost:3000/posts/create?topup=cancelled");
    },
  );

  it("blocks the purchase while an admin is acting as this account", async () => {
    guard.response = new Response(JSON.stringify({ error: "blocked" }), { status: 403 });
    const res = await POST(req());
    expect(res.status).toBe(403);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });

  it("502s (never 500) when Stripe throws", async () => {
    mockSessionsCreate.mockRejectedValueOnce(new Error("stripe down"));
    const { status, body } = await call();
    expect(status).toBe(502);
    expect(body.error).toMatch(/try again/i);
    expect(mockRecordAlert).toHaveBeenCalled();
  });
});

/**
 * ═══ THE BUY-STUDIO-GET-STARTER BUG (fixed 2026-08-08) ════════════════════
 *
 * `resolvePack` returned `null` for BOTH "no such pack" and "that pack has no
 * Stripe price configured here", and the caller wrote:
 *
 *     const packCredits = picked?.credits ?? CREDIT_TOPUP_PACK_CREDITS;
 *     const packPriceId = picked?.priceId ?? priceId;
 *
 * So pressing **Buy Studio** (750 credits) in a runtime where
 * `STRIPE_CREDIT_PACK_STUDIO_PRICE_ID` was unset charged the **Starter** price
 * and stamped `credits: 100` into the metadata the webhook credits. Both halves
 * were consistent with each other — the customer was charged $100 and credited
 * 100 — so no reconciliation check would ever have flagged it. What they were
 * not consistent with is WHAT THE CREATOR PRESSED.
 *
 * The route's own docblock asserted the opposite ("an unconfigured pack 503s …
 * rather than charging for one pack and crediting another"), which is the worst
 * kind of split: the comment was right, the code was wrong, and a reader
 * checking the comment would stop looking.
 *
 * These tests exist because the bug is INVISIBLE to every other assertion in
 * this file — the happy path sends no `pack` at all and is unaffected.
 */
describe("a named pack is fulfilled EXACTLY, or not at all", () => {
  const PACK_ENV = {
    refill: "STRIPE_CREDIT_PACK_REFILL_PRICE_ID",
    creator: "STRIPE_CREDIT_PACK_CREATOR_PRICE_ID",
    studio: "STRIPE_CREDIT_PACK_STUDIO_PRICE_ID",
  } as const;

  beforeEach(() => {
    for (const v of Object.values(PACK_ENV)) delete process.env[v];
  });

  it.each(Object.keys(PACK_ENV) as (keyof typeof PACK_ENV)[])(
    "⛔ %s with no Stripe price 503s — it NEVER falls back to the Starter",
    async (packId) => {
      // The default IS configured (beforeEach sets it), which is precisely the
      // condition under which the old code silently substituted it.
      expect(process.env.STRIPE_CREDIT_TOPUP_PRICE_ID).toBe("price_topup");

      const { status } = await call({ pack: packId });

      expect(status).toBe(503);
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expect(mockRecordAlert).toHaveBeenCalledTimes(1);
      expect(mockRecordAlert.mock.calls[0][0]).toMatchObject({ severity: "CRITICAL" });
    },
  );

  it("charges the pack's OWN price and credits the pack's OWN size", async () => {
    process.env[PACK_ENV.studio] = "price_studio";

    const { status, body } = await call({ pack: "studio" });

    expect(status).toBe(200);
    const params = mockSessionsCreate.mock.calls[0][0] as Record<string, unknown>;
    // Both halves derived from the SAME table entry — that is the invariant.
    const studio = CREDIT_PACKS.find((p) => p.id === "studio")!;
    expect(params.line_items).toEqual([{ price: "price_studio", quantity: 1 }]);
    expect(params.metadata).toMatchObject({ credits: String(studio.credits) });
    expect(body.credits).toBe(studio.credits);
    // Not vacuous, and the heart of the bug: it is NOT the default pack.
    expect(studio.credits).not.toBe(CREDIT_TOPUP_PACK_CREDITS);
  });

  it("every declared pack charges its own price when configured", async () => {
    // Derived from the TABLE, not a list typed here, so a pack added tomorrow
    // is covered without touching this test.
    for (const pack of CREDIT_PACKS) {
      mockSessionsCreate.mockClear();
      process.env[pack.priceEnvVar] = `price_${pack.id}`;

      const { status, body } = await call({ pack: pack.id });

      expect(status).toBe(200);
      const params = mockSessionsCreate.mock.calls[0][0] as Record<string, unknown>;
      expect(params.line_items).toEqual([
        { price: `price_${pack.id}`, quantity: 1 },
      ]);
      expect((params.metadata as Record<string, string>).credits).toBe(
        String(pack.credits),
      );
      expect(body.credits).toBe(pack.credits);

      if (pack.priceEnvVar !== "STRIPE_CREDIT_TOPUP_PRICE_ID") {
        delete process.env[pack.priceEnvVar];
      }
    }
  });

  it("an unknown pack token 400s and never charges anything", async () => {
    // A client bug, not an operator gap — distinguishable from the 503 in the
    // logs, and no CRITICAL alert for something no operator can fix.
    const { status } = await call({ pack: "platinum-deluxe" });
    expect(status).toBe(400);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("a pack the runtime CAN sell is unaffected by an unconfigured default", async () => {
    // The old ordering checked the default price FIRST and 503'd on it, so a
    // runtime that had configured only `studio` could sell nothing at all.
    delete process.env.STRIPE_CREDIT_TOPUP_PRICE_ID;
    process.env[PACK_ENV.studio] = "price_studio";

    const { status } = await call({ pack: "studio" });

    expect(status).toBe(200);
    process.env.STRIPE_CREDIT_TOPUP_PRICE_ID = "price_topup";
  });

  it("an OLDER client that sends no pack still gets the default, unchanged", async () => {
    // The back-compat half. A browser tab holding a pre-/credits bundle POSTs
    // `{ from }` with no `pack`, and must keep working exactly as before.
    const { status, body } = await call({ from: "create" });
    expect(status).toBe(200);
    expect(body.credits).toBe(CREDIT_TOPUP_PACK_CREDITS);
    const params = mockSessionsCreate.mock.calls[0][0] as Record<string, unknown>;
    expect(params.line_items).toEqual([{ price: "price_topup", quantity: 1 }]);
  });

  it("an explicit null pack is treated as absent, not as unknown", async () => {
    // `JSON.stringify({ pack: undefined })` drops the key, but a hand-rolled
    // client can send `null`. Both mean "no choice made".
    const { status, body } = await call({ pack: null });
    expect(status).toBe(200);
    expect(body.credits).toBe(CREDIT_TOPUP_PACK_CREDITS);
  });
});

/**
 * ═══ A PACK THE WEBHOOK WOULD NOT CREDIT IS NEVER SOLD (2026-10-22) ═══════
 *
 * The paid webhook refuses any amount below the editing floor
 * (lib/credits/pack-floor.ts), AFTER the money is taken. So checkout reads the
 * Stripe Price first and refuses a price under that floor, and a price with no
 * fixed amount. Quantity 1 and no promotion code means the charge is the
 * price's unit_amount, so a pack this route sells always clears the floor.
 */
describe("checkout never sells a pack below the editing floor", () => {
  it.each(CREDIT_PACKS.map((p) => [p.id, p.credits] as const))(
    "%s (%i credits): one cent under the floor 503s, the floor itself sells",
    async (id, credits) => {
      const env = CREDIT_PACKS.find((p) => p.id === id)!.priceEnvVar;
      const prev = process.env[env];
      process.env[env] = `price_${id}`;
      const floor = minimumSellablePackCents(credits);

      mockUserFindUnique.mockClear();
      mockPriceRetrieve.mockResolvedValueOnce({ unit_amount: floor - 1 });
      const refused = await call({ pack: id });
      expect(refused.status).toBe(503);
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      // Refused before the buyer is looked up or a Stripe customer is made.
      expect(mockUserFindUnique).not.toHaveBeenCalled();
      expect(mockRecordAlert.mock.calls[0][0]).toMatchObject({
        severity: "CRITICAL",
        context: { packCredits: credits, amountCents: floor - 1, floorCents: floor },
      });

      mockPriceRetrieve.mockResolvedValueOnce({ unit_amount: floor });
      const sold = await call({ pack: id });
      expect(sold.status).toBe(200);
      expect(mockPriceRetrieve).toHaveBeenLastCalledWith(`price_${id}`);
      // ⛔ The charge IS the unit amount: one unit, no discount of any kind,
      // so amount_total can never fall under the floor the webhook checks.
      const params = mockSessionsCreate.mock.calls[0][0] as Record<string, unknown>;
      expect(params.line_items).toEqual([{ price: `price_${id}`, quantity: 1 }]);
      expect(params).not.toHaveProperty("allow_promotion_codes");
      expect(params).not.toHaveProperty("discounts");
      expect(params.metadata).toMatchObject({ credits: String(credits) });

      if (prev === undefined) delete process.env[env];
      else process.env[env] = prev;
    },
  );

  it("refuses a price with no fixed amount: it cannot be checked before the charge", async () => {
    mockPriceRetrieve.mockResolvedValueOnce({ unit_amount: null });
    const { status } = await call();
    expect(status).toBe(503);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });

  it("502s when Stripe cannot say what the price is", async () => {
    mockPriceRetrieve.mockRejectedValueOnce(new Error("stripe down"));
    const { status } = await call();
    expect(status).toBe(502);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });
});
