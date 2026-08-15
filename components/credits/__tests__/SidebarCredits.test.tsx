// @vitest-environment jsdom
/**
 * SidebarCredits — the credit readout pinned in the creator nav.
 *
 * It is chrome on EVERY page, which raises the stakes on the two states that
 * must show no figure: a LITE/FREE creator (owner spec Q8 — outside the credit
 * system entirely) and an ADMIN (never charged; the API deliberately sends no
 * numeric field). A wrong number here follows the creator around the whole app.
 *
 * The Q8 assertions query the RENDERED TEXT rather than the branch, for the
 * same reason CreditBalanceCard's do: "the component returned null" and "no
 * credit figure is on screen" are different claims, and only the second is the
 * requirement.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup, fireEvent } from "@testing-library/react";
import { SidebarCredits } from "@/components/credits/SidebarCredits";
import type { CreditBalanceView } from "@/components/credits/use-credit-balance";

const METERED: CreditBalanceView = {
  metered: true,
  plan: "PRO",
  balanceCredits: 142,
  monthlyAllotmentCredits: 500,
  postCostCredits: 1,
  editCostCredits: 4,
  accountStatus: "ACTIVE",
  currentCycleKey: "2026-08",
  lowBalance: false,
};

const originalLocation = window.location;

beforeEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: { href: "https://app.test/dashboard" },
  });
});

afterEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: originalLocation,
  });
  cleanup();
  vi.unstubAllGlobals();
});

describe("metered (PRO/MAX)", () => {
  it("shows the balance, the allotment and the top-up action", () => {
    render(<SidebarCredits balance={METERED} />);
    expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("142 credits");
    expect(screen.getByText("/ 500")).toBeTruthy();
    expect(screen.getByTestId("sidebar-credits-topup")).toBeTruthy();
  });

  it("plots the balance against the monthly allotment", () => {
    render(<SidebarCredits balance={METERED} />);
    const meter = screen.getByTestId("sidebar-credits-meter");
    expect(meter.getAttribute("aria-valuenow")).toBe("142");
    expect(meter.getAttribute("aria-valuemax")).toBe("500");
    // 142/500 ≈ 28%.
    expect((meter.firstElementChild as HTMLElement).style.width).toBe("28%");
  });

  it("CLAMPS a rolled-over balance at full instead of overflowing the meter", () => {
    // Credits roll over (spec Q2, reversed 2026-07-31), so a balance ABOVE the
    // month's allotment is normal, not a bug — the bar must not run past 100%.
    render(<SidebarCredits balance={{ ...METERED, balanceCredits: 900 }} />);
    const meter = screen.getByTestId("sidebar-credits-meter");
    expect((meter.firstElementChild as HTMLElement).style.width).toBe("100%");
  });

  it("uses the singular for exactly one credit", () => {
    render(<SidebarCredits balance={{ ...METERED, balanceCredits: 1, lowBalance: true }} />);
    expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("1 credit");
  });

  it("marks a low balance without hiding the top-up", () => {
    render(<SidebarCredits balance={{ ...METERED, balanceCredits: 3, lowBalance: true }} />);
    expect(screen.getByTestId("sidebar-credits-status").textContent).toBe("Low");
    expect(screen.getByTestId("sidebar-credits-topup")).toBeTruthy();
  });

  it("a FROZEN account is told the truth and is NOT sold credits", () => {
    // An operator freeze is not a shortfall: a top-up here would take money for
    // work that still could not be scheduled. Same rule as CreditBalanceCard.
    render(<SidebarCredits balance={{ ...METERED, accountStatus: "FROZEN" }} />);
    expect(screen.getByTestId("sidebar-credits-status").textContent).toBe("On hold");
    expect(screen.queryByTestId("sidebar-credits-topup")).toBeNull();
  });

  /**
   * This used to assert the button POSTed straight to /api/credits/topup and
   * surfaced the server's refusal. It now NAVIGATES to /credits instead, where
   * the packs and the sizing slider live.
   *
   * The intent behind the old test — "this button is not a dead end" — is what
   * still matters, and it is now stronger: the direct-to-Stripe version WAS a
   * dead end for any non-metered plan, which 403s with "Your plan doesn't use
   * credits". A link cannot 403.
   */
  it("links to the credits page rather than firing a checkout from the sidebar", () => {
    render(<SidebarCredits balance={METERED} />);
    const link = screen.getByTestId("sidebar-credits-topup");
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("/credits");
  });

  /**
   * ⬅️ ADDED 2026-08-08. A balance is only actionable NEXT TO A PRICE: "142
   * credits" answers nothing on its own, and the two figures that turn it into
   * an answer were already on the wire and being dropped on the floor here.
   *
   * The expected strings are DERIVED FROM THE FIXTURE, never typed as 1 and 4.
   * The rate table is versioned (`CREDIT_RATE_VERSION`); a literal would keep
   * passing after a rate change while the component rendered the new number,
   * which is the exact failure this guard exists to catch.
   */
  /**
   * ⛳ UPDATED 2026-08-14 — THE LINE GREW ITS UNITS, AND THAT IS THE ASSERTION.
   * It used to read `Post 2 · Edit 4` and this test pinned exactly that. Owner:
   * *"make sure it's pretty obvious editing costs 4 credits while posting costs
   * .50 per platform"* — and the old line was wrong in two ways that a
   * fixture-derived assertion happily let through:
   *   • "Post" is NOT metered. `postCostCredits` prices the PREMIUM phone-farm
   *     rail; ordinary auto-posting is free on every plan.
   *   • the two figures are in DIFFERENT units (per platform vs per video), and
   *     printing them as two bare numbers implied they were comparable.
   * The prices are still derived from the fixture, never typed.
   */
  it("says what the next actions cost, IN THEIR UNITS, read from the wire", () => {
    render(<SidebarCredits balance={METERED} />);
    const costs = screen.getByTestId("sidebar-credits-costs").textContent ?? "";
    expect(costs).toContain(`Edit ${METERED.editCostCredits}/video`);
    expect(costs).toContain(`Premium post ${METERED.postCostCredits}/platform`);
    // The free rail is named, so the balance is not read as a posting budget.
    expect(costs).toMatch(/normal posting is free/i);
  });

  it("moves with the rate table instead of pinning today's prices", () => {
    // Not vacuous: the SAME query above found the fixture's prices, so this
    // proves the numbers are rendered from props rather than hard-coded.
    render(
      <SidebarCredits balance={{ ...METERED, postCostCredits: 7, editCostCredits: 9 }} />,
    );
    const costs = screen.getByTestId("sidebar-credits-costs").textContent ?? "";
    expect(costs).toContain("Edit 9/video");
    expect(costs).toContain("Premium post 7/platform");
  });

  it("a FROZEN account still sees the prices — it is a price list, not an offer", () => {
    render(<SidebarCredits balance={{ ...METERED, accountStatus: "FROZEN" }} />);
    expect(screen.getByTestId("sidebar-credits-costs")).toBeTruthy();
    // …and still no way to buy. The two are independent.
    expect(screen.queryByTestId("sidebar-credits-topup")).toBeNull();
  });
});

describe("unlimited (ADMIN)", () => {
  const UNLIMITED: CreditBalanceView = { metered: false, unlimited: true, plan: "ADMIN" };

  // This used to assert the admin readout "sells nothing". The owner reversed
  // that: *"there should be a buy credits button that goes to a page where I
  // can buy credits"* — an admin runs the marketplace and still buys packages,
  // even though their own posting is never charged. What has NOT changed is
  // the no-synthesised-number rule: the API sends no numeric field here.
  it("says Unlimited, invents NO number, and offers a top-up", () => {
    const { container } = render(<SidebarCredits balance={UNLIMITED} />);
    expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("Unlimited");
    expect(container.textContent ?? "").not.toMatch(/\d/);
    expect(screen.getByTestId("sidebar-credits-topup")).toBeInTheDocument();
    // A FULL bar, not the metered progressbar — there is no max to plot.
    expect(screen.queryByTestId("sidebar-credits-meter")).toBeNull();
    expect(screen.getByTestId("sidebar-credits-meter-unlimited")).toBeInTheDocument();
  });
});

describe("OWNER SPEC Q8 — a non-metered creator sees NOTHING", () => {
  const LITE: CreditBalanceView = { metered: false, plan: "LITE" };

  it("renders no DOM at all", () => {
    const { container } = render(<SidebarCredits balance={LITE} />);
    expect(container).toBeEmptyDOMElement();
  });

  it.each([/credit/i, /top.?up/i, /unlimited/i])("never renders %s", (pattern) => {
    render(<SidebarCredits balance={LITE} />);
    expect(screen.queryByText(pattern)).toBeNull();
  });

  it("renders NO NUMBER of any kind — not even a zero", () => {
    const { container } = render(<SidebarCredits balance={LITE} />);
    expect(container.textContent ?? "").not.toMatch(/\d/);
  });

  it("stays silent in the collapsed rail too", () => {
    const { container } = render(<SidebarCredits balance={LITE} collapsed />);
    expect(container).toBeEmptyDOMElement();
  });

  it("PROVES THE ASSERTIONS ARE NOT VACUOUS: the same queries find a metered creator", () => {
    // Without this, every assertion above would still pass if the component
    // were deleted outright.
    render(<SidebarCredits balance={METERED} />);
    expect(screen.getByTestId("sidebar-credits")).toBeTruthy();
    expect(screen.queryAllByText(/credit/i).length).toBeGreaterThan(0);
  });
});

describe("the collapsed icon rail", () => {
  it("keeps the figure and drops the meter and the button — not a clipped bar", () => {
    render(<SidebarCredits balance={METERED} collapsed />);
    expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("142");
    expect(screen.queryByTestId("sidebar-credits-meter")).toBeNull();
    expect(screen.queryByTestId("sidebar-credits-topup")).toBeNull();
    // The full readout survives for screen readers and the hover title. ⬅️
    // LOOSENED from an exact string to a substring on 2026-08-08, when the
    // prices joined the readout — the assertion is "the balance sentence is
    // still spoken", and pinning the WHOLE node made it fail on an addition it
    // was never about.
    expect(screen.getByText(/142 credits of 500 this month/)).toBeTruthy();
  });

  it("speaks the prices too — a bare figure is not actionable without them", () => {
    render(<SidebarCredits balance={METERED} collapsed />);
    // Derived from the fixture, never literals: the rate table is versioned and
    // a hard-coded 4 would keep passing after a rate change while the component
    // rendered the new number.
    // ⛳ UPDATED 2026-08-14: the spoken string now leads with the edit (the
    // larger charge) and states BOTH units, matching the visible lines.
    expect(
      screen.getByText(
        new RegExp(
          `edit costs ${METERED.editCostCredits} credits per video.*` +
            `premium post costs ${METERED.postCostCredits} credit.* per platform`,
        ),
      ),
    ).toBeTruthy();
  });
});

describe("the fetch path", () => {
  it("loads the balance from /api/credits/balance", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(METERED), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    render(<SidebarCredits />);
    await waitFor(() => expect(screen.getByTestId("sidebar-credits-amount")).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledWith("/api/credits/balance");
  });

  it("FAILS QUIET, NOT FAILS ZERO — a failed fetch shows nothing, never a zero", async () => {
    // Persistent chrome: a permanent "your balance didn't load" strip above the
    // profile row would follow the creator around the app for one flaky
    // request. Rendering "0 credits" would be worse still — it would tell a
    // creator with a full balance that they cannot post.
    // (Not vacuous: the test above proves the SAME render path DOES paint a
    // figure when the fetch succeeds.)
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<SidebarCredits />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(container.textContent ?? "").not.toMatch(/\d/);
  });

  it("does not fetch at all when a balance was supplied", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<SidebarCredits balance={METERED} />);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
