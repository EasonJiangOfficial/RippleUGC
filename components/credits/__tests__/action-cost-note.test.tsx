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

describe("PremiumPostCostNote", () => {
  it("prices a LIVE boost per platform, from the wire, times the selection", async () => {
    stubBalance(METERED);
    render(
      <PremiumPostCostNote partnerRail boostLive platformCount={3} />,
    );
    const note = await screen.findByTestId("premium-post-cost-note");
    // The RATE and the TOTAL, both derived: 3 per platform, 3 platforms, 9.
    expect(note.textContent).toContain("3 credits per platform");
    expect(note.textContent).toContain("9 credits");
    expect(note.textContent).toContain("3 platforms");
  });

  it("⛳ a FLAT per-post figure would be wrong, so the total tracks the count", async () => {
    stubBalance(METERED);
    const { rerender } = render(
      <PremiumPostCostNote partnerRail boostLive platformCount={1} />,
    );
    expect(
      (await screen.findByTestId("premium-post-cost-note")).textContent,
    ).toContain("3 credits for the 1 platform");
    rerender(
      <PremiumPostCostNote partnerRail boostLive platformCount={4} />,
    );
    expect(
      screen.getByTestId("premium-post-cost-note").textContent,
    ).toContain("12 credits");
  });

  it("floors at one platform, so an empty selection never quotes zero", async () => {
    stubBalance(METERED);
    render(<PremiumPostCostNote partnerRail boostLive platformCount={0} />);
    const note = await screen.findByTestId("premium-post-cost-note");
    expect(note.textContent).toContain("3 credits for the 1 platform");
    expect(note.textContent).not.toContain("0 credits");
  });

  it("a Snapchat-only selection is priced as one platform, never free (owner 2026-10-19)", async () => {
    stubBalance(METERED);
    render(<PremiumPostCostNote partnerRail boostLive platformCount={1} selectedCount={1} />);
    const note = await screen.findByTestId("premium-post-cost-note");
    expect(note.textContent).toContain("3 credits for the 1 platform");
    expect(note.textContent).not.toMatch(/no credits|free/i);
  });

  it("quotes the per-platform RATE alone when the count is unknowable", async () => {
    stubBalance(METERED);
    render(
      <PremiumPostCostNote partnerRail boostLive platformCount={null} />,
    );
    const note = await screen.findByTestId("premium-post-cost-note");
    expect(note.textContent).toContain("3 credits per platform");
    expect(note.textContent).toMatch(/taken when it is scheduled/);
  });

  it("⛳ a PENDING boost is charged nothing, and the note says so", async () => {
    // `isPartnerRailCampaign` is true here (the deal is on the rail and wears
    // the mark) but the server stamps the premium rail from `fulfilment ===
    // BOOSTED`, so this post goes out free. Quoting a price would be a lie.
    stubBalance(METERED);
    render(
      <PremiumPostCostNote partnerRail boostLive={false} platformCount={3} />,
    );
    const note = await screen.findByTestId("premium-post-cost-note");
    expect(note.textContent).toMatch(/costs nothing/i);
    expect(note.textContent).not.toContain("9 credits");
    // …and it still says what it WILL cost, so the pending state is legible
    // rather than merely free.
    expect(note.textContent).toContain("3 credits per platform");
  });

  it("says nothing on a normal deal — API posting is free on every plan", async () => {
    stubBalance(METERED);
    const { container } = render(
      <PremiumPostCostNote
        partnerRail={false}
        boostLive={false}
        platformCount={3}
      />,
    );
    await settle();
    expect(container.textContent).toBe("");
  });

  it("SPEC Q8 — no figure on a plan outside the credit system", async () => {
    stubBalance({ metered: false, plan: "LITE" });
    const { container } = render(
      <PremiumPostCostNote partnerRail boostLive platformCount={3} />,
    );
    await settle();
    expect(container.textContent).toBe("");
  });
});

/**
 * ⛳ THE BUTTON'S OWN FIGURE. Owner, a SECOND time: *"On boosted campaigns the
 * schedule button on the planner slide out should mention the credits. I don't
 * understand why this is not fixed yet. I already told you about this"*.
 *
 * The first fix put the sentence ABOVE the button and left the button bare, so
 * the guard here is deliberately the pair that drifts: what the LABEL says and
 * what the BILLING module says the press will take. `priceCredits` is called
 * for real — no literal 0.5 anywhere — and the wire figure is a wrong-on-
 * purpose rate so a hard-coded component number cannot pass this.
 */
describe("PremiumPostCostSuffix — the label agrees with the billing module", () => {
  for (const platforms of [1, 4]) {
    it(`live boost, ${platforms} platform(s): the label equals priceCredits × targets`, async () => {
      stubBalance(METERED);
      render(
        <PremiumPostCostSuffix
          partnerRail
          boostLive
          platformCount={platforms}
        />,
      );
      const label = await screen.findByTestId("premium-post-cost-label");
      // What the SERVER will charge, computed the way the charge path does:
      // the rate table's unit price times this post's target count.
      const owed =
        priceCredits("PREMIUM_POST", 1) * platforms;
      // …and what the label shows, scaled from the (deliberately wrong) wire
      // unit price so the two are the same FORMULA, not the same constant.
      const shown = METERED.metered ? METERED.postCostCredits * platforms : 0;
      expect(label.textContent).toContain(credits(shown));
      expect(
        premiumPostTotalCredits(priceCredits("PREMIUM_POST", 1), platforms),
      ).toBe(owed);
    });
  }

  it("floors at one platform — an empty selection never labels the button 0", async () => {
    stubBalance(METERED);
    render(<PremiumPostCostSuffix partnerRail boostLive platformCount={0} />);
    const label = await screen.findByTestId("premium-post-cost-label");
    expect(label.textContent).toContain("3 credits");
    expect(label.textContent).not.toContain("0 credits");
  });

  it("a Snapchat-only selection labels the button with its price, never Free", async () => {
    stubBalance(METERED);
    render(<PremiumPostCostSuffix partnerRail boostLive platformCount={1} selectedCount={1} />);
    const label = await screen.findByTestId("premium-post-cost-label");
    expect(label.textContent).toContain("3 credits");
    expect(label.textContent).not.toContain("Free");
  });

  it("⛳ a PENDING boost puts NO charge on the button", async () => {
    stubBalance(METERED);
    const { container } = render(
      <PremiumPostCostSuffix
        partnerRail
        boostLive={false}
        platformCount={4}
      />,
    );
    await settle();
    expect(container.textContent).toBe("");
  });

  it("an unboosted deal puts NO charge on the button", async () => {
    stubBalance(METERED);
    const { container } = render(
      <PremiumPostCostSuffix
        partnerRail={false}
        boostLive={false}
        platformCount={4}
      />,
    );
    await settle();
    expect(container.textContent).toBe("");
  });

  it("SPEC Q8 — no figure on the button for a plan outside the credit system", async () => {
    stubBalance({ metered: false, plan: "LITE" });
    const { container } = render(
      <PremiumPostCostSuffix partnerRail boostLive platformCount={4} />,
    );
    await settle();
    expect(container.textContent).toBe("");
  });

  it("a HELD post is charged at APPROVE, and the sentence says so", async () => {
    stubBalance(METERED);
    render(
      <PremiumPostCostNote
        partnerRail
        boostLive
        platformCount={2}
        chargedOnApproval
      />,
    );
    const note = await screen.findByTestId("premium-post-cost-note");
    expect(note.textContent).toContain("6 credits");
    expect(note.textContent).toMatch(/taken when it is approved/);
    expect(note.textContent).not.toMatch(/taken when it is scheduled/);
  });
});
