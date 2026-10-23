// @vitest-environment jsdom
/**
 * The cost notes the owner asked for on 2026-08-27, verbatim: *"you need to
 * mention the cost of editing in all these surfaces involvign sendign clips to
 * be edited into a vieo, I dont see a credit cost for anythign right now in
 * the ui"*, and *"for boosted campaigns on the post planner slideout button
 * for shceudlign post make sure the cost is there for if theyre posting"*.
 *
 * This is a MONEY path, so the three things that can go wrong silently are
 * pinned here rather than left to a screenshot:
 *
 *   1. THE FIGURE IS READ, NOT RESTATED. Every number rendered has to come off
 *      the wire (`postCostCredits` / `editCostCredits`, which the balance route
 *      resolves as `priceCredits(...)` against the versioned rate table). A
 *      literal in a component is how the UI drifts from the ledger, and this
 *      repo has shipped that before — so the assertions feed a DELIBERATELY
 *      WRONG rate and check the copy moves with it. A test that asserted "0.5"
 *      would pass just as happily against a hard-coded 0.5.
 *   2. SPEC Q8. A creator outside the credit system, and an ADMIN, must see NO
 *      figure at all, not even a zero.
 *   3. THE PENDING-BOOST CASE. `isPartnerRailCampaign` is true from the moment
 *      a boost is requested, but `POST /api/posts` stamps the premium rail from
 *      `fulfilment === BOOSTED` (app/api/posts/route.ts:453-456) — so a pending
 *      deal is charged NOTHING and a note that quotes it a price is a lie.
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import {
  EditCostNote,
  PremiumPostCostNote,
  PremiumPostCostSuffix,
  premiumPostTotalCredits,
} from "@/components/credits/ActionCostNote";
import { credits } from "@/components/credits/use-credit-balance";
import type { CreditBalanceView } from "@/components/credits/use-credit-balance";
import { priceCredits } from "@/lib/credits/rates";

// Not the real rates, ON PURPOSE — see (1) in the header.
const METERED: CreditBalanceView = {
  metered: true,
  plan: "PRO",
  balanceCredits: 40,
  monthlyAllotmentCredits: 60,
  postCostCredits: 3,
  editCostCredits: 7,
  accountStatus: "ACTIVE",
  currentCycleKey: "2026-08",
  lowBalance: false,
};

/**
 * `useCreditBalance()` takes a pre-fetched balance as its first argument and
 * skips the fetch entirely when one is given. The components call it with no
 * argument, so the seam here is the module's own `provided` path — reached by
 * stubbing `fetch`, which is what the components really do in a browser.
 */
function stubBalance(body: unknown | null) {
  globalThis.fetch = (async () =>
    body === null
      ? ({ ok: false, status: 500, json: async () => ({}) } as Response)
      : ({
          ok: true,
          status: 200,
          json: async () => body,
        } as Response)) as typeof fetch;
}

async function settle() {
  // One microtask turn for the hook's fetch + setState.
  await screen.findByTestId("probe").catch(() => null);
}

describe("EditCostNote", () => {
  it("reads the edit price off the wire rather than restating it", async () => {
    stubBalance(METERED);
    render(<EditCostNote />);
    const note = await screen.findByTestId("edit-cost-note");
    // 7, not 4: the number came from the payload, so a rate-table bump moves
    // this copy with it.
    expect(note.textContent).toContain("7 credits");
  });

  it("pluralises through the shared helper, so a 1-credit rate is not '1 credits'", async () => {
    stubBalance({ ...METERED, editCostCredits: 1 });
    render(<EditCostNote />);
    const note = await screen.findByTestId("edit-cost-note");
    expect(note.textContent).toContain("1 credit,");
    expect(note.textContent).not.toContain("1 credits");
  });

  it("repeats the refund promise, which is real server-side", async () => {
    // `sweepUnclaimedRequests` → `refundEditRequestCredits`
    // (lib/editor/request-sweep.ts:150), scheduled every 5 minutes in
    // worker/index.ts. Verified before this copy was propagated to a second
    // surface; a promise the server does not keep must never be repeated.
    stubBalance(METERED);
    render(<EditCostNote />);
    const note = await screen.findByTestId("edit-cost-note");
    expect(note.textContent).toMatch(/credits come back/i);
  });

  it("SPEC Q8 — says nothing at all to a plan outside the credit system", async () => {
    stubBalance({ metered: false, plan: "LITE" });
    const { container } = render(<EditCostNote />);
    await settle();
    expect(screen.queryByTestId("edit-cost-note")).toBeNull();
    expect(container.textContent).toBe("");
  });

  it("tells an ADMIN it is 'Included for admins' — and prints NO figure", async () => {
    // Was "says nothing to an ADMIN" until 2026-10-12. The slot is no longer
    // silently blank on the one account that walks the whole funnel, but the
    // no-invented-number rule is unchanged: the wire carries no price for it.
    stubBalance({ metered: false, unlimited: true, plan: "ADMIN" });
    render(<EditCostNote />);
    const note = await screen.findByTestId("edit-cost-note");
    expect(note.textContent).toBe("Included for admins.");
    expect(note.textContent).not.toMatch(/\d|credit/i);
  });

  it("says nothing when the balance cannot be read", async () => {
    // Never a fail-zero: "costs 0 credits" is worse than silence.
    stubBalance(null);
    render(<EditCostNote />);
    await settle();
    expect(screen.queryByTestId("edit-cost-note")).toBeNull();
  });
});

// ⛔ SPEC CHANGE 2026-10-21 (owner: "disable the credits system except for
// editing" / "boosted posting no longer exists"). Posting costs no credits on
// any rail, so both posting notes render NOTHING, whatever they are handed.
// The per-platform pricing cases they used to pin described a charge that no
// longer exists.
describe("posting cost notes (retired 2026-10-21)", () => {
  it.each([
    ["a live boost", { partnerRail: true, boostLive: true, platformCount: 3 }],
    ["a pending boost", { partnerRail: true, boostLive: false, platformCount: 3 }],
    ["a normal deal", { partnerRail: false, boostLive: false, platformCount: 2 }],
  ] as const)("PremiumPostCostNote renders nothing for %s", async (_label, props) => {
    stubBalance(METERED);
    const { container } = render(<PremiumPostCostNote {...props} />);
    await settle();
    expect(container.textContent).toBe("");
  });

  it("PremiumPostCostSuffix puts no charge on any button", async () => {
    stubBalance(METERED);
    const { container } = render(
      <PremiumPostCostSuffix partnerRail boostLive platformCount={4} selectedCount={4} />,
    );
    await settle();
    expect(container.textContent).toBe("");
  });

  it("the shared total is 0 for any known fan-out, null only when unknowable", () => {
    expect(premiumPostTotalCredits(priceCredits("EDIT"), 4)).toBe(0);
    expect(premiumPostTotalCredits(0.5, 1, 1)).toBe(0);
    expect(premiumPostTotalCredits(0.5, null)).toBeNull();
    expect(credits(0)).toBe("0 credits");
  });
});
