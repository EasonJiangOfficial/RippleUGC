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
 *      so `startCreditTopup` (components/credits/start-topup.ts:73-75) returns
 *      "Your plan doesn't use credits." — toasted as an error next to a card that just
 *      said the creator is 3.5 credits short.
 *   4. POST /api/credits/topup → 403 "Credit top-ups aren't part of the free trial…"
 *
 * The comment at components/posts/PostEditRequestSection.tsx:341-342 states the assumption
 * that fails here: a PRO/MAX subscriber is NOT "the only creator who ever sees this button" —
 * a trial resolves to MAX, is credit-metered, and can be short.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);
const { startCreditTopup } = await import("@/components/credits/start-topup");

beforeEach(() => fetchMock.mockReset());

describe("credits-plans-billing-03: the credits upsell must not tell a metered trial it has no credits", () => {
  it("does not answer a drained trial's Buy-top-up-credits with 'Your plan doesn't use credits.'", async () => {
    // Exactly what GET /api/credits/packs returned for the live trial account.
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ purchasable: false, packs: [] }),
    });

    const res = await startCreditTopup("create");

    expect(res).not.toEqual({ ok: false, error: "Your plan doesn't use credits." });
  });
});
