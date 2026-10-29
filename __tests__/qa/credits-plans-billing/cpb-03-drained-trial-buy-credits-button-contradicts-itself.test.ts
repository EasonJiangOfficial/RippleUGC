/**
 * credits-plans-billing-03 — a trialing creator who runs short of credits is told to buy
 * credits, and the button that offers to sell them answers "Your plan doesn't use credits."
 *
 * MEASURED end to end in lane credits_plans_billing against a real registered trial
 * (`qa-trial-1@qa.ripple.local`, MAX trial, balance drained to 0.5):
 *   1. POST /api/editing/requests  → 402
 *      {"error":"You don't have enough credits to send this request.",
 *       "reason":"INSUFFICIENT_CREDITS","requiredCredits":4,"balanceCredits":0.5,
 *       "shortfallCredits":3.5}
 *   2. `PostEditRequestPanel` renders "Buy top-up credits" on exactly that reason
 *      (components/editing/PostEditRequestPanel.tsx:373-381) and calls `startCreditTopup`.
 *   3. GET /api/credits/packs (trial) → {"purchasable":false,"packs":[]}
 *      so `startCreditTopup` (components/credits/start-topup.ts) returned
 *      "Your plan doesn't use credits." — toasted as an error next to a card that just
 *      said the creator is 3.5 credits short, with no other exit (the 402 carries no
 *      `upgradeRequired` and no `nextHref`, so `planRefusalAction` grows no link).
 *   4. POST /api/credits/topup → 403 "Credit top-ups aren't part of the free trial…"
 *
 * The comment at components/posts/PostEditRequestSection.tsx stated the assumption that
 * fails here: a PRO/MAX subscriber is NOT "the only creator who ever sees this button" —
 * a trial resolves to MAX, is credit-metered, and can be short.
 *
 * ═══ THE RULING THIS TEST NOW PINS (fixed 2026-09-05) ═════════════════════════════
 * `purchasable: false` is TWO refusals wearing one boolean, and every client re-derived
 * the same wrong sentence from it. `GET /api/credits/packs` NAMES the refusal now, and
 * `startCreditTopup` sends the one refusal that has an answer — the trial — to
 * `TRIAL_UPGRADE_HREF` (`/pricing/decide`), the same place `POST /api/credits/topup`
 * already points its own 403's `upgradeHref`. LITE/FREE keep the sentence, because for
 * them it is true.
 *
 * ⚠️ Both halves are asserted here on purpose. Pinning only the client would let the
 * route drop `reason` and silently restore the dead end; pinning only the route would
 * let the client keep ignoring it.
 *
 * ═══ SPEC CHANGED 2026-10-23 (packs: "pro and max") ════════════════════════════════
 * A Max trial is a BUYER now: `requireCreatorWithPlan` resolves it as credit-metered,
 * and `GET /api/credits/packs` answers `purchasable: true`, so the drained trial's
 * "Buy top-up credits" opens checkout instead of a refusal. The route no longer
 * produces `reason: "TRIAL"`; the client half below still handles that token for a
 * stale server, and LITE keeps its sentence.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Plan } from "@prisma/client";
import { TRIAL_UPGRADE_HREF } from "@/app/trial-copy";

// ── The route half ────────────────────────────────────────────────────────────
const session = vi.hoisted(() => ({
  plan: "MAX" as Plan,
  // What requireCreatorWithPlan resolves for a Max trial (isCreditMeteredUser).
  creditMetered: true,
  trialFunded: true,
}));
vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: vi.fn(async () => ({
    userId: "u1",
    plan: session.plan,
    creditMetered: session.creditMetered,
    trialFunded: session.trialFunded,
    error: null,
  })),
}));

// The pack list's Stripe amounts are not under test here; never reach Stripe.
vi.mock("@/lib/stripe/pack-prices", () => ({ packPriceCents: async () => new Map() }));

// ── The client half ───────────────────────────────────────────────────────────
const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);
/** A plain stand-in, so the navigation is OBSERVABLE rather than jsdom-swallowed. */
const location = { href: "" };
vi.stubGlobal("window", { location });

const { GET } = await import("@/app/api/credits/packs/route");
const { startCreditTopup } = await import("@/components/credits/start-topup");

beforeEach(() => {
  fetchMock.mockReset();
  location.href = "";
  session.plan = "MAX";
  session.creditMetered = true;
  session.trialFunded = true;
});

describe("credits-plans-billing-03: the credits upsell must not tell a metered trial it has no credits", () => {
  it("GET /api/credits/packs sells a metered Max trial packs — no refusal at all", async () => {
    const body = await (await GET()).json();
    expect(body.purchasable).toBe(true);
    expect(body.reason).toBeUndefined();
  });

  it("a NON-metered plan is still named PLAN_NOT_METERED — the fix must not blur the two", async () => {
    session.plan = "LITE";
    session.creditMetered = false;
    session.trialFunded = false;
    const body = await (await GET()).json();
    expect(body.purchasable).toBe(false);
    expect(body.reason).toBe("PLAN_NOT_METERED");
  });

  it("does not answer a drained trial's Buy-top-up-credits with 'Your plan doesn't use credits.'", async () => {
    // Exactly what GET /api/credits/packs answers for the live trial account.
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ purchasable: false, reason: "TRIAL", packs: [] }),
    });

    const res = await startCreditTopup("create");

    expect(res).not.toEqual({ ok: false, error: "Your plan doesn't use credits." });
    // A refusal either resolves or names the one thing that resolves it.
    expect(res).toEqual({ ok: true });
    expect(location.href).toBe(TRIAL_UPGRADE_HREF);
  });

  it("LITE still gets the sentence, and still goes nowhere", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ purchasable: false, reason: "PLAN_NOT_METERED", packs: [] }),
    });

    // 2026-10-23 ruling: packs are sold to Pro and Max only, in the top-up
    // route's own words.
    expect(await startCreditTopup("create")).toEqual({
      ok: false,
      error: "Credit packs come with Pro and Max.",
    });
    expect(location.href).toBe("");
  });
});
