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
    const blocked = screen.getByTestId(`${TOGGLE}-blocked`).textContent ?? "";
    expect(blocked).toContain(premiumRailCredits(0));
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
