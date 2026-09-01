// @vitest-environment jsdom
/**
 * CreditBalanceCard — the balance surface, and the Q8 silence.
 *
 * ═══ THE SUITE THIS FILE REALLY IS ═════════════════════════════════════════
 * Owner spec Q8: "LITE isn't credit-metered at all." A LITE creator must see no
 * balance, no price and no upsell — anywhere.
 *
 * The LITE assertions below deliberately query the RENDERED TEXT for the words
 * and the numbers, not the component's branch. "The component returned null"
 * and "the word `credit` is not on screen" are different claims, and only the
 * second is the product requirement: a future refactor that renders a wrapper,
 * a heading, or a helpful "you have 0 credits" empty state would satisfy the
 * first and violate the second. So the test is written against what a creator
 * would read.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup, fireEvent } from "@testing-library/react";
import {
  CreditBalanceCard,
  credits,
  type CreditBalanceView,
} from "@/components/credits/CreditBalanceCard";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const METERED: CreditBalanceView = {
  metered: true,
  plan: "PRO",
  balanceCredits: 42,
  monthlyAllotmentCredits: 100,
  postCostCredits: 1,
  editCostCredits: 4,
  accountStatus: "ACTIVE",
  currentCycleKey: "2026-07",
  lowBalance: false,
};

/** Every way a credit could leak onto a LITE creator's screen. */
const CREDIT_WORDS = [/credit/i, /top.?up/i, /balance/i, /allotment/i, /roll over/i];

describe("OWNER SPEC Q8 — a LITE creator sees NOTHING", () => {
  it("renders no DOM at all for a non-metered plan", () => {
    const { container } = render(
      <CreditBalanceCard balance={{ metered: false, plan: "LITE" }} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it.each(CREDIT_WORDS)("never renders the text %s", (pattern) => {
    render(<CreditBalanceCard balance={{ metered: false, plan: "LITE" }} />);
    expect(screen.queryByText(pattern)).toBeNull();
  });

  it("renders NO NUMBER of any kind — not even a zero", () => {
    // The trap: an empty state reading "0 credits". LITE's 0 (spec Q7) is not a
    // zero balance, it means LITE is outside the system; showing a zero would
    // tell a paying creator they are broke in a currency they do not use.
    const { container } = render(
      <CreditBalanceCard balance={{ metered: false, plan: "LITE" }} />,
    );
    expect(container.textContent ?? "").not.toMatch(/\d/);
  });

  it("offers no buy-credits control", () => {
    const onBuyCredits = vi.fn();
    render(
      <CreditBalanceCard balance={{ metered: false, plan: "LITE" }} onBuyCredits={onBuyCredits} />,
    );
    expect(screen.queryByTestId("credit-balance-buy")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("stays silent even when the SERVER says non-metered on the fetch path", async () => {
    // The other half of the enforcement: the API sends `{ metered: false }`
    // with no numeric fields at all, so there is nothing to render even if a
    // future branch tried.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ metered: false, plan: "LITE" }), { status: 200 }),
      ),
    );
    const { container } = render(<CreditBalanceCard />);
    await waitFor(() => expect(container.textContent ?? "").not.toMatch(/Loading/));
    expect(container).toBeEmptyDOMElement();
  });

  it("PROVES THE ASSERTIONS ARE NOT VACUOUS: the same queries DO find a metered creator's card", () => {
    // Without this, every LITE assertion above would still pass if the
    // component were deleted outright. The EMPTY fixture is used because it is
    // the state that renders every one of the words above, the top-up included.
    render(<CreditBalanceCard balance={{ ...METERED, balanceCredits: 0, lowBalance: true }} />);
    expect(screen.getByTestId("credit-balance-card")).toBeTruthy();
    for (const pattern of CREDIT_WORDS) {
      expect(screen.queryAllByText(pattern).length).toBeGreaterThan(0);
    }
  });
});

describe("a metered creator's balance", () => {
  it("shows the balance, the post price and the monthly allotment", () => {
    render(<CreditBalanceCard balance={METERED} />);
    expect(screen.getByTestId("credit-balance-amount").textContent).toBe("42 credits");
    expect(screen.getByText(/100 credits/)).toBeTruthy();
    expect(screen.getAllByText(/1 credit\b/).length).toBeGreaterThan(0);
  });

  /**
   * REVERSED 2026-07-31 (owner: "make it rollover, including if they buy
   * additional credits — I change my mind"). Credits no longer expire at cycle
   * end.
   *
   * The previous version of this test was `getByText(/roll over/i)` — which
   * matches "unused credits DON'T roll over" and "unused credits roll over"
   * equally well. It asserted a substring, not a meaning, so it passed happily
   * while the card told users the exact opposite of what the billing engine
   * does. That is worse than no test: it looked like coverage.
   *
   * So this asserts the CLAIM, and separately asserts the absence of the old
   * contradicting language, which is the half that actually catches a
   * regression.
   */
  it("tells the creator credits DO roll over — and never claims a reset", () => {
    render(<CreditBalanceCard balance={METERED} />);

    expect(screen.getByText(/unused credits roll over/i)).toBeTruthy();

    // The reversal, stated negatively. If someone re-adds expiry to the engine
    // and updates this copy back, these are what go red.
    expect(screen.queryByText(/do(n't| not) roll over/i)).toBeNull();
    expect(screen.queryByText(/balance resets/i)).toBeNull();
    expect(screen.queryByText(/expire/i)).toBeNull();
  });

  it("offers no top-up when the balance is healthy — an always-on upsell is noise", () => {
    render(<CreditBalanceCard balance={METERED} />);
    expect(screen.queryByTestId("credit-balance-buy")).toBeNull();
  });

  it("OWNER SPEC Q6 — a LOW balance surfaces the top-up BEFORE the creator composes", () => {
    render(<CreditBalanceCard balance={{ ...METERED, balanceCredits: 3, lowBalance: true }} />);
    expect(screen.getByTestId("credit-balance-buy")).toBeTruthy();
    expect(screen.getByText(/running low/i)).toBeTruthy();
  });

  it("an EMPTY balance says so plainly, not 'running low'", () => {
    render(<CreditBalanceCard balance={{ ...METERED, balanceCredits: 0, lowBalance: true }} />);
    expect(screen.getByText(/out of credits/i)).toBeTruthy();
    expect(screen.getByTestId("credit-balance-buy")).toBeTruthy();
  });

  it("a FROZEN account is told the truth, and is NOT sold credits", () => {
    // An operator freeze is not a shortfall. A top-up button here would take
    // money for work that still could not be scheduled.
    render(<CreditBalanceCard balance={{ ...METERED, accountStatus: "FROZEN" }} />);
    expect(screen.getByText(/on hold/i)).toBeTruthy();
    expect(screen.queryByTestId("credit-balance-buy")).toBeNull();
  });

  it("uses the singular for exactly one credit", () => {
    render(<CreditBalanceCard balance={{ ...METERED, balanceCredits: 1, lowBalance: true }} />);
    expect(screen.getByTestId("credit-balance-amount").textContent).toBe("1 credit");
  });

  it("credits() pluralises correctly", () => {
    expect(credits(0)).toBe("0 credits");
    expect(credits(1)).toBe("1 credit");
    expect(credits(2)).toBe("2 credits");
  });

  it("invokes onBuyCredits when the top-up is pressed", () => {
    const onBuyCredits = vi.fn();
    render(
      <CreditBalanceCard
        balance={{ ...METERED, balanceCredits: 0, lowBalance: true }}
        onBuyCredits={onBuyCredits}
      />,
    );
    fireEvent.click(screen.getByTestId("credit-balance-buy"));
    expect(onBuyCredits).toHaveBeenCalledTimes(1);
  });
});

describe("the fetch path", () => {
  it("loads the balance from /api/credits/balance and renders it", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(METERED), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    render(<CreditBalanceCard />);
    await waitFor(() => expect(screen.getByTestId("credit-balance-amount")).toBeTruthy());
    // ⛔ NEVER CACHED — the money readout, and the top-up return polls it.
    expect(fetchMock).toHaveBeenCalledWith("/api/credits/balance", {
      cache: "no-store",
    });
    expect(screen.getByTestId("credit-balance-amount").textContent).toBe("42 credits");
  });

  it("FAILS QUIET, NOT FAILS ZERO — a failed fetch never claims the creator is broke", async () => {
    // Rendering "0 credits" on a network error would tell a creator with a full
    // balance that they cannot post. The server is the authority either way.
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));

    render(<CreditBalanceCard />);
    await waitFor(() => expect(screen.getByTestId("credit-balance-error")).toBeTruthy());
    expect(screen.queryByTestId("credit-balance-amount")).toBeNull();
    expect(screen.queryByText(/0 credits/)).toBeNull();
  });

  it("treats a non-2xx as a failure rather than parsing it as a balance", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("nope", { status: 500 })),
    );
    render(<CreditBalanceCard />);
    await waitFor(() => expect(screen.getByTestId("credit-balance-error")).toBeTruthy());
  });

  it("does not fetch at all when a balance was supplied", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<CreditBalanceCard balance={METERED} />);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
