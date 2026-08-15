// @vitest-environment jsdom
/**
 * THE RENDERED PREMIUM-RAIL CONTROL — the half `evaluatePremiumRailOffer` cannot
 * be wrong about on its own.
 *
 * The predicate suite (lib/plan/__tests__/premium-rail-offer.test.ts) pins the
 * DECISION. This one pins that the component OBEYS it, because the failure this
 * lane exists to prevent is a rendered switch, not a wrong boolean:
 *
 *   1. NOTHING IS RENDERED where the server would silently downgrade. A hidden
 *      control promises nothing; a visible one that changes nothing is a sale we
 *      do not honour.
 *   2. THE PRICE COMES FROM THE RATE TABLE, and it is asserted against
 *      `priceCredits("PREMIUM_POST", 1)` rather than against "2" — the literal
 *      is what the module under test is forbidden to contain.
 *   3. A CREATOR WHO CANNOT AFFORD IT CANNOT SWITCH IT ON. Not merely greyed:
 *      the change handler refuses, so a click that gets past the disabled
 *      attribute (a test, an automation, a stale render) still cannot opt in.
 *   4. THEY CAN ALWAYS SWITCH IT *OFF*. A balance that falls between the toggle
 *      and the submit must not strand a creator opted-in with no way back.
 *   5. SPEC Q8 — a plan outside the credit system sees no number at all.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { PremiumRailControl } from "@/components/posts/composer/PremiumRailControl";
import { priceCredits } from "@/lib/credits/rates";
import {
  PREMIUM_RAIL_CREDIT_COST,
  premiumRailCredits,
  type PremiumRailGate,
} from "@/lib/plan/premium-rail";

function gate(over: Partial<PremiumRailGate> = {}): PremiumRailGate {
  return {
    plan: "MAX",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 50,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
    ...over,
  };
}

const TOGGLE = "premium-rail-toggle";

describe("it renders NOTHING where the server would silently downgrade", () => {
  it.each([
    ["an ineligible tier (LITE/FREE/ADMIN)", gate({ planEligible: false })],
    ["an unconfigured handoff Sheet", gate({ railAvailable: false })],
  ])("%s", (_label, g) => {
    const { container } = render(
      <PremiumRailControl gate={g} checked={false} onChange={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId(TOGGLE)).toBeNull();
  });

  it("renders nothing while the gate is loading or the fetch failed", () => {
    const { container } = render(
      <PremiumRailControl gate={null} checked={false} onChange={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("GUARDS THE GUARD — it DOES render for an eligible, available creator", () => {
    // Without this, every assertion above would pass on a component that
    // rendered nothing at all, and the control could ship permanently invisible.
    render(<PremiumRailControl gate={gate()} checked={false} onChange={vi.fn()} />);
    expect(screen.getByTestId(TOGGLE)).toBeTruthy();
  });
});

describe("the offer", () => {
  it("quotes the RATE TABLE's price, not a literal", () => {
    render(<PremiumRailControl gate={gate()} checked={false} onChange={vi.fn()} />);
    const cost = screen.getByTestId(`${TOGGLE}-cost`).textContent ?? "";
    expect(cost).toContain(premiumRailCredits(priceCredits("PREMIUM_POST", 1)));
  });

  it("sells DISTRIBUTION, not 'posting' — the pitch names the real device", () => {
    // Every plan already posts free. The copy has to say what the money buys,
    // or the control reads as a charge for something the creator already has.
    render(<PremiumRailControl gate={gate()} checked={false} onChange={vi.fn()} />);
    const block = screen.getByTestId(`${TOGGLE}-block`).textContent ?? "";
    expect(block).toMatch(/real phone/i);
    expect(block).toMatch(/API|datacentre/i);
  });

  it("says the OFF state is free, so the default never reads as a downgrade", () => {
    render(<PremiumRailControl gate={gate()} checked={false} onChange={vi.fn()} />);
    expect(screen.getByTestId(`${TOGGLE}-block`).textContent ?? "").toMatch(
      /free/i,
    );
  });

  it("is switchable ON by a creator who can pay", async () => {
    const onChange = vi.fn();
    render(<PremiumRailControl gate={gate()} checked={false} onChange={onChange} />);
    await userEvent.click(screen.getByTestId(TOGGLE));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("is OFF unless the parent says otherwise — the default is the parent's", () => {
    render(<PremiumRailControl gate={gate()} checked={false} onChange={vi.fn()} />);
    expect(screen.getByTestId(TOGGLE).getAttribute("aria-checked")).toBe("false");
  });
});

describe("⛳ THE AFFORDABILITY PRE-CHECK, ENFORCED", () => {
  it("a creator below the price cannot switch it on — the handler refuses, not just the attribute", async () => {
    const onChange = vi.fn();
    render(
      <PremiumRailControl
        gate={gate({ balanceCredits: PREMIUM_RAIL_CREDIT_COST - 1 })}
        checked={false}
        onChange={onChange}
      />,
    );
    const toggle = screen.getByTestId(TOGGLE) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    // Fire the click past the disabled attribute the way a stale render or an
    // automation would. The invariant is that nothing opts in.
    toggle.click();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("says how short they are, and what to do about it", () => {
    render(
      <PremiumRailControl
        gate={gate({ balanceCredits: 0 })}
        checked={false}
        onChange={vi.fn()}
      />,
    );
    // ⛳ UPDATED 2026-08-14, NOT WEAKENED — THE FIGURES MOVED, THEY DID NOT GO.
    // "How short they are" used to be prose inside the blocked line, which was
    // also the only place the price appeared. It is now rendered as its own
    // typographic mark (`CostMark`, the spec's status recipe) with the unit,
    // the total and the gap, directly above; the blocked line kept the half a
    // sentence cannot be replaced by a figure — the WAY OUT. Both halves are
    // still asserted, each where it now lives.
    const cost = screen.getByTestId(`${TOGGLE}-cost`);
    expect(cost.getAttribute("data-tone")).toBe("short");
    expect(
      screen.getByTestId(`${TOGGLE}-cost-detail`).textContent ?? "",
    ).toContain("short");
    expect(
      screen.getByTestId(`${TOGGLE}-cost-amount`).textContent ?? "",
    ).toBe(premiumRailCredits(PREMIUM_RAIL_CREDIT_COST));

    const blocked = screen.getByTestId(`${TOGGLE}-blocked`).textContent ?? "";
    expect(blocked).toMatch(/top up/i);
  });

  it("a FROZEN account is blocked WITHOUT a top-up upsell", () => {
    render(
      <PremiumRailControl
        gate={gate({ accountStatus: "FROZEN", balanceCredits: 500 })}
        checked={false}
        onChange={vi.fn()}
      />,
    );
    const blocked = screen.getByTestId(`${TOGGLE}-blocked`).textContent ?? "";
    expect(blocked).toMatch(/hold/i);
    expect(blocked).not.toMatch(/top up/i);
  });

  it("an ALREADY-opted-in creator whose balance fell can still switch it OFF", async () => {
    // The balance is advisory and can move between the toggle and the submit.
    // Locking the control outright would strand them opted-in and facing a 402
    // with no way back — the exact failure this lane was opened to remove.
    const onChange = vi.fn();
    render(
      <PremiumRailControl
        gate={gate({ balanceCredits: 0 })}
        checked
        onChange={onChange}
      />,
    );
    const toggle = screen.getByTestId(TOGGLE) as HTMLButtonElement;
    expect(toggle.disabled).toBe(false);
    await userEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith(false);
  });
});

describe("SPEC Q8 — no credit words on a plan outside the credit system", () => {
  it("renders NO cost, NO balance and NO shortfall for an unmetered plan", () => {
    render(
      <PremiumRailControl
        gate={gate({ creditMetered: false, balanceCredits: 0 })}
        checked={false}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId(TOGGLE)).toBeTruthy();
    expect(screen.queryByTestId(`${TOGGLE}-cost`)).toBeNull();
    expect(screen.queryByTestId(`${TOGGLE}-blocked`)).toBeNull();
    expect(screen.getByTestId(`${TOGGLE}-block`).textContent ?? "").not.toMatch(
      /credit/i,
    );
  });
});

describe("⛳ THE LIVE PRICE TRACKS SELECTED PLATFORMS (owner, 2026-08-12)", () => {
  // The owner's actual ask: "when they de-select platforms to post on, it
  // charges them less." `platformCount` is how the composer's selected-account
  // count reaches this control — these tests are the proof the number on
  // screen actually moves when it changes, not just that the rate table does.
  it("quotes 1/2/3/4 platforms at 0.5/1/1.5/2 credits — deselecting a platform lowers the shown price", () => {
    for (const [platformCount, expectedCredits] of [
      [1, 0.5],
      [2, 1],
      [3, 1.5],
      [4, 2],
    ] as const) {
      const { unmount } = render(
        <PremiumRailControl
          gate={gate()}
          checked={false}
          onChange={vi.fn()}
          platformCount={platformCount}
        />,
      );
      const cost = screen.getByTestId(`${TOGGLE}-cost`).textContent ?? "";
      expect(cost).toContain(premiumRailCredits(expectedCredits));
      unmount();
    }
  });

  it("re-renders with a LOWER price when the parent passes a SMALLER platformCount — the actual toggle behaviour", () => {
    const { rerender } = render(
      <PremiumRailControl gate={gate()} checked={false} onChange={vi.fn()} platformCount={4} />,
    );
    expect(screen.getByTestId(`${TOGGLE}-cost`).textContent ?? "").toContain(
      premiumRailCredits(2),
    );

    // The creator deselects three of the four platforms.
    rerender(
      <PremiumRailControl gate={gate()} checked={false} onChange={vi.fn()} platformCount={1} />,
    );
    expect(screen.getByTestId(`${TOGGLE}-cost`).textContent ?? "").toContain(
      premiumRailCredits(0.5),
    );
  });

  it("defaults to the 1-platform floor when the parent omits platformCount", () => {
    render(<PremiumRailControl gate={gate()} checked={false} onChange={vi.fn()} />);
    expect(screen.getByTestId(`${TOGGLE}-cost`).textContent ?? "").toContain(
      premiumRailCredits(PREMIUM_RAIL_CREDIT_COST),
    );
  });

  it("the AFFORDABILITY check is against the PLATFORM-SCALED total, not the 1-platform floor", async () => {
    // A creator who can afford ONE platform but not FOUR must be blocked when
    // all four are selected — an affordability check pinned to the per-unit
    // price would wrongly let this through.
    const onChange = vi.fn();
    render(
      <PremiumRailControl
        gate={gate({ balanceCredits: 1 })}
        checked={false}
        onChange={onChange}
        platformCount={4}
      />,
    );
    const toggle = screen.getByTestId(TOGGLE) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    toggle.click();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("⛳ THE CAMPAIGN GATE (owner, 2026-08-12): blocked, not hidden", () => {
  it("a NON-boosted campaign renders the control BLOCKED, not hidden", () => {
    render(
      <PremiumRailControl
        gate={gate()}
        checked={false}
        onChange={vi.fn()}
        campaignBoosted={false}
      />,
    );
    expect(screen.getByTestId(TOGGLE)).toBeTruthy();
    const blocked = screen.getByTestId(`${TOGGLE}-blocked`).textContent ?? "";
    expect(blocked).toMatch(/boosted campaign/i);
  });

  it("cannot be switched ON while the campaign is not boosted — the handler refuses", async () => {
    const onChange = vi.fn();
    render(
      <PremiumRailControl
        gate={gate()}
        checked={false}
        onChange={onChange}
        campaignBoosted={false}
      />,
    );
    const toggle = screen.getByTestId(TOGGLE) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    toggle.click();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("an already-opted-in post can still be switched OFF even on a non-boosted campaign", async () => {
    // Same "you can always undo" rule as the affordability block: a campaign
    // un-boosted after the toggle was flipped must not strand the creator.
    const onChange = vi.fn();
    render(
      <PremiumRailControl
        gate={gate()}
        checked
        onChange={onChange}
        campaignBoosted={false}
      />,
    );
    const toggle = screen.getByTestId(TOGGLE) as HTMLButtonElement;
    expect(toggle.disabled).toBe(false);
    await userEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it("defaults to TRUE when the parent omits it — production callers always pass the real value", () => {
    // Guards the guard: without this default every test above that omits
    // `campaignBoosted` would already be exercising the blocked state, which
    // would make the assertions above meaningless.
    const onChange = vi.fn();
    render(
      <PremiumRailControl gate={gate()} checked={false} onChange={onChange} />,
    );
    expect(screen.queryByTestId(`${TOGGLE}-blocked`)).toBeNull();
  });

  it("GUARDS THE GUARD — a BOOSTED campaign is offered and switchable", async () => {
    const onChange = vi.fn();
    render(
      <PremiumRailControl
        gate={gate()}
        checked={false}
        onChange={onChange}
        campaignBoosted
      />,
    );
    const toggle = screen.getByTestId(TOGGLE) as HTMLButtonElement;
    expect(toggle.disabled).toBe(false);
    await userEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe("the parent can suspend it while a save is in flight", () => {
  it("disabled blocks both directions", async () => {
    const onChange = vi.fn();
    render(
      <PremiumRailControl
        gate={gate()}
        checked={false}
        onChange={onChange}
        disabled
      />,
    );
    const toggle = screen.getByTestId(TOGGLE) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    await userEvent.click(toggle);
    expect(onChange).not.toHaveBeenCalled();
  });
});
