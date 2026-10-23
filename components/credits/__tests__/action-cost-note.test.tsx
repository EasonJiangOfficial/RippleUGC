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

import * as ActionCostNote from "@/components/credits/ActionCostNote";
import {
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

// ⛔ SPEC CHANGE 2026-10-23 (owner: "Just offer editing services for Pro and
// Max. Don't offer any credits."). Editing is INCLUDED in Pro and Max, so the
// always-on "Costs 4 credits, taken when it is sent..." line is deleted. A
// credit figure now appears only on a send button past the month's included
// edits. The export is gone, not merely unmounted: a deleted symbol cannot be
// re-mounted by accident.
describe("EditCostNote (deleted 2026-10-23)", () => {
  it("is no longer exported", () => {
    expect("EditCostNote" in ActionCostNote).toBe(false);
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
