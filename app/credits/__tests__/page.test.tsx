// @vitest-environment jsdom
/**
 * `/credits` — the page every credit refusal state now leads to.
 *
 * ═══ WHY THIS FILE EXISTS ══════════════════════════════════════════════════
 * The page shipped with NO tests at all, which is a bad place for a gap: it is
 * the only surface in the product that takes money for credits, and it is the
 * destination of the sidebar's "Get more credits" and of every INSUFFICIENT_
 * CREDITS block. The three properties pinned here are the three that were
 * actually broken or absent when it was reviewed on 2026-08-08:
 *
 *   1. IT SHOWED PACKS IT COULD NOT SELL. `sellablePacks()` reads process.env
 *      and this is a client component, so the page rendered all declared packs
 *      unconditionally — three of four Buy buttons led to a pack with no Stripe
 *      price. It now asks `GET /api/credits/packs`.
 *   2. IT QUOTED THE WRONG PRICE IN PROSE. "1 credit is one post plus its
 *      warmup" was a literal, and the v2 rate table prices `PREMIUM_POST` at 2.
 *      A page that sells credits was understating the price of the thing
 *      credits buy by half, and nothing could fail — a string does not
 *      participate in arithmetic. Every figure is read from `priceCredits` now.
 *   3. IT NEVER SHOWED THE BALANCE. It fetched one and used it for a single
 *      boolean. Buying blind is how people buy the wrong size.
 *
 * 2026-10-23 (owner: "Just offer editing services for Pro and Max. Don't offer
 * any credits."): the page is for Pro and Max only (`layout.tsx` redirects
 * everyone else, pinned in layout.test.tsx), so it carries the balance, "That
 * buys", the packs and the statement, and NO allowance, trial or calculator.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup, fireEvent } from "@testing-library/react";

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toast }));

const nav = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
}));

import CreditsPage from "@/app/credits/page";
import { priceCredits } from "@/lib/credits/rates";
import { CREDIT_PACKS } from "@/lib/credits/packs";
import type { CreditBalanceView } from "@/components/credits/use-credit-balance";

const METERED: CreditBalanceView = {
  metered: true,
  plan: "PRO",
  balanceCredits: 38,
  monthlyAllotmentCredits: 56,
  postCostCredits: 0,
  editCostCredits: priceCredits("EDIT"),
  accountStatus: "ACTIVE",
  currentCycleKey: "2026-08",
  lowBalance: false,
};

const SELLABLE = CREDIT_PACKS.map(({ priceEnvVar: _e, ...rest }) => rest);

const originalLocation = window.location;

/**
 * One fetch stub for the page's TWO endpoints, routed by URL. Routing by URL
 * rather than by call order matters: the balance hook and the packs effect race
 * on mount, and an order-keyed stub would make these tests fail on a scheduling
 * change rather than on a behaviour change.
 */
function stubFetch(opts: {
  balance?: CreditBalanceView | null;
  packs?: unknown;
  packsOk?: boolean;
  topup?: unknown;
  topupOk?: boolean;
}) {
  const mock = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.startsWith("/api/credits/balance")) {
      if (!opts.balance) return { ok: false, json: async () => ({}) };
      return { ok: true, json: async () => opts.balance };
    }
    if (url.startsWith("/api/credits/packs")) {
      return {
        ok: opts.packsOk ?? true,
        json: async () => opts.packs ?? { purchasable: true, packs: SELLABLE },
      };
    }
    if (url.startsWith("/api/credits/topup")) {
      return {
        ok: opts.topupOk ?? true,
        json: async () => opts.topup ?? { url: "https://checkout.stripe.test/cs_1" },
      };
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

beforeEach(() => {
  nav.search = "";
  toast.error.mockClear();
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: { href: "https://app.test/credits" },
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

describe("it offers only what this runtime can charge for", () => {
  it("renders exactly the packs the server said are sellable", async () => {
    stubFetch({
      balance: METERED,
      packs: { purchasable: true, packs: SELLABLE.filter((p) => p.id === "starter") },
    });

    render(<CreditsPage />);

    await waitFor(() => expect(screen.getByTestId("credit-pack-starter")).toBeTruthy());
    // Not vacuous: the other three ARE declared in the table and would have
    // rendered under the old unconditional map.
    for (const id of ["refill", "creator", "studio"]) {
      expect(screen.queryByTestId(`credit-pack-${id}`)).toBeNull();
    }
    expect(CREDIT_PACKS.length).toBeGreaterThan(1);
  });

  it("says so honestly when NOTHING is sellable, instead of a button that 503s", async () => {
    stubFetch({ balance: METERED, packs: { purchasable: true, packs: [] } });

    render(<CreditsPage />);

    await waitFor(() =>
      expect(screen.getByTestId("credit-packs-unavailable")).toBeTruthy(),
    );
    expect(screen.getByTestId("credit-packs-unavailable").textContent).toMatch(
      /contact support/i,
    );
  });

  it("distinguishes 'your plan cannot buy' from 'nothing is configured'", async () => {
    stubFetch({
      balance: { metered: false, plan: "LITE" },
      packs: { purchasable: false, packs: [] },
    });

    render(<CreditsPage />);

    await waitFor(() =>
      expect(screen.getByTestId("credit-packs-unavailable")).toBeTruthy(),
    );
    expect(screen.getByTestId("credit-packs-unavailable").textContent).toMatch(
      /nothing here to buy on yours/i,
    );
  });

  it("FAILS QUIET on a broken lookup — it never invents a pack it wasn't told about", async () => {
    stubFetch({ balance: METERED, packsOk: false });

    render(<CreditsPage />);

    await waitFor(() =>
      expect(screen.getByTestId("credit-packs-unavailable")).toBeTruthy(),
    );
    for (const p of CREDIT_PACKS) {
      expect(screen.queryByTestId(`credit-pack-${p.id}`)).toBeNull();
    }
  });
});

// ⛔ SPEC CHANGE 2026-10-21 (owner: "disable the credits system except for
// editing"). Credits pay for edits only and posting is free, so the page
// quotes the edit price and nothing else. The posting-price and platform
// fan-out cases below were replaced, not loosened.
describe("every price on the page is READ from the rate table", () => {
  it("quotes the edit at its table price in a one-line header", async () => {
    stubFetch({ balance: METERED });
    const { container } = render(<CreditsPage />);
    await waitFor(() => expect(screen.getByTestId("credit-pack-starter")).toBeTruthy());

    const text = container.textContent ?? "";
    expect(text).toContain(`costs ${priceCredits("EDIT")} credits`);
    const header = container.querySelector("header p");
    expect(header?.textContent).toBe(
      `Credits pay for edits past the ones your plan includes. One edit costs ${priceCredits("EDIT")} credits.`,
    );
  });

  it("⛔ says nothing about boosted, premium, warm-up or a posting cost", async () => {
    stubFetch({ balance: METERED });
    const { container } = render(<CreditsPage />);
    await waitFor(() => expect(screen.getByTestId("credit-pack-starter")).toBeTruthy());
    expect(container.textContent ?? "").not.toMatch(/boost|premium|warm|per platform|platforms per post/i);
  });
});

describe("balance visibility", () => {
  it("shows the creator what they have before asking them to buy", async () => {
    stubFetch({ balance: METERED });
    render(<CreditsPage />);

    await waitFor(() =>
      expect(screen.getByTestId("credits-page-balance-amount").textContent).toBe(
        "38 credits",
      ),
    );
  });

  it("turns the balance into an EDIT count, at the wire's edit price", async () => {
    stubFetch({ balance: METERED });
    render(<CreditsPage />);

    await waitFor(() => expect(screen.getByTestId("credits-page-balance")).toBeTruthy());
    const text = screen.getByTestId("credits-page-balance").textContent ?? "";
    // 38 / 4 = 9 edits.
    expect(text).toContain(`${Math.floor(METERED.balanceCredits / METERED.editCostCredits)} edits`);
    expect(text).not.toMatch(/posts|platform/i);
  });

  it("says plainly when the balance cannot buy another edit", async () => {
    stubFetch({ balance: { ...METERED, balanceCredits: 3, lowBalance: true } });
    render(<CreditsPage />);

    await waitFor(() =>
      expect(screen.getByTestId("credits-page-balance").textContent).toMatch(
        /not enough for another edit/i,
      ),
    );
  });

  // ui-F1: a Pro / Max month with included edits left is not a credit wall.
  it("says the next edit is included, not 'a pack unblocks you', while the plan covers it", async () => {
    stubFetch({ balance: { ...METERED, balanceCredits: 0, nextEditNeedsCredits: false } });
    render(<CreditsPage />);

    await waitFor(() =>
      expect(screen.getByTestId("credits-page-balance").textContent).toContain(
        "Your next edit is included.",
      ),
    );
    expect(screen.getByTestId("credits-page-balance").textContent).not.toMatch(/unblocks/i);
  });

  // r1-NEW-1: a paused plan (limit 0) is not told its next edit is included.
  it("says editing is paused, never 'included' or an edit count, when an admin paused it", async () => {
    for (const balanceCredits of [0, 40]) {
      stubFetch({ balance: { ...METERED, balanceCredits, nextEditNeedsCredits: false, editingPaused: true } });
      const { unmount } = render(<CreditsPage />);
      await waitFor(() =>
        expect(screen.getByTestId("credits-page-balance").textContent).toContain(
          "Editing is paused right now.",
        ),
      );
      const text = screen.getByTestId("credits-page-balance").textContent ?? "";
      expect(text).not.toContain("included");
      expect(text).not.toMatch(/\d+ edits/);
      unmount();
    }
  });

  it("a trial is told to pick a plan, not that its plan does not use credits", async () => {
    stubFetch({ balance: METERED, packs: { purchasable: false, reason: "TRIAL", packs: [] } });
    render(<CreditsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("credit-packs-unavailable").textContent).toBe(
        "Pick a plan to buy credit packs.",
      ),
    );
  });

  // ⬅️ REPLACED 2026-10-23. A non-metered creator never reaches this page (the
  // layout redirects them), so the page has no "not metered" or "Unlimited"
  // state to show. If one arrives anyway, it shows no figure and no admin copy.
  it.each([
    ["LITE", { metered: false, plan: "LITE" }],
    ["ADMIN", { metered: false, unlimited: true, plan: "ADMIN" }],
  ] as const)("a %s balance renders no balance strip, no Unlimited and no figure", async (_who, balance) => {
    stubFetch({ balance: balance as CreditBalanceView, packs: { purchasable: false, packs: [] } });
    const { container } = render(<CreditsPage />);

    await waitFor(() => expect(screen.getByTestId("credit-packs-unavailable")).toBeTruthy());
    expect(screen.queryByTestId("credits-page-balance")).toBeNull();
    expect(screen.queryByTestId("credits-page-unlimited")).toBeNull();
    expect(screen.queryByTestId("credits-page-not-metered")).toBeNull();
    expect(container.textContent ?? "").not.toMatch(/unlimited|included for admins/i);
  });

  it("the balance strip has two tiles only: no 'Every month', no 'Trial credits'", async () => {
    stubFetch({ balance: METERED });
    render(<CreditsPage />);

    await waitFor(() => expect(screen.getByTestId("credits-page-balance")).toBeTruthy());
    const strip = screen.getByTestId("credits-page-balance");
    expect(strip.textContent).toContain("Your balance");
    expect(strip.textContent).toContain("That buys");
    expect(strip.textContent ?? "").not.toMatch(/every month|trial credits|granted once|added on top/i);
    // The allowance figure is on the wire but must never be drawn.
    expect(strip.textContent ?? "").not.toContain(String(METERED.monthlyAllotmentCredits));
  });

  it("a trial refusal from the packs route draws no trial copy and no trial link", async () => {
    stubFetch({
      balance: METERED,
      packs: { purchasable: false, reason: "TRIAL", packs: [] },
    });
    const { container } = render(<CreditsPage />);

    await waitFor(() => expect(screen.getByTestId("credit-packs-unavailable")).toBeTruthy());
    expect(container.textContent ?? "").not.toMatch(/trial/i);
    expect(screen.queryByTestId("credit-packs-trial-upgrade")).toBeNull();
  });
});

describe("buying", () => {
  it("sends the pack TOKEN and lets the server resolve the price", async () => {
    // The security property: a browser that could name a price — or an amount —
    // could mint credits at a price of its choosing.
    const mock = stubFetch({ balance: METERED });
    render(<CreditsPage />);
    await waitFor(() => expect(screen.getByTestId("credit-pack-buy-studio")).toBeTruthy());

    fireEvent.click(screen.getByTestId("credit-pack-buy-studio"));

    await waitFor(() => expect(window.location.href).toBe("https://checkout.stripe.test/cs_1"));
    const call = mock.mock.calls.find((c) => String(c[0]).startsWith("/api/credits/topup"))!;
    const body = JSON.parse((call[1] as { body: string }).body) as Record<string, unknown>;
    expect(body.pack).toBe("studio");
    expect(Object.keys(body).sort()).toEqual(["from", "pack"]);
  });

  /**
   * ⬅️ ADDED 2026-08-31 with the redesign. `58439157c` landed the post-purchase
   * celebration (`components/credits/TopupReturnCelebration.tsx`), and the ONLY
   * thing that lets it tell "the webhook already landed" from "it has not
   * landed yet" is the pre-purchase baseline this page stashes on the way out.
   * Nothing else writes it. A redesign that reshuffled this page could have
   * dropped the call and every symptom would have appeared on the RETURN leg,
   * on a different page, after a real payment — so it is pinned here.
   */
  it("stashes the pre-purchase baseline the return celebration compares against", async () => {
    window.sessionStorage.clear();
    stubFetch({
      balance: METERED,
      topup: { url: "https://checkout.stripe.test/cs_1", credits: 300 },
    });
    render(<CreditsPage />);
    await waitFor(() => expect(screen.getByTestId("credit-pack-buy-creator")).toBeTruthy());

    fireEvent.click(screen.getByTestId("credit-pack-buy-creator"));

    await waitFor(() =>
      expect(window.sessionStorage.getItem("ripple.topup.pending")).toBeTruthy(),
    );
    expect(JSON.parse(window.sessionStorage.getItem("ripple.topup.pending")!)).toEqual({
      // The SERVER's pack size off the top-up response, never the client's.
      credits: 300,
      balanceBefore: METERED.balanceCredits,
    });
  });

  it("carries the origin token through so a blocked creator is returned where they were", async () => {
    nav.search = "?from=editing";
    const mock = stubFetch({ balance: METERED });
    render(<CreditsPage />);
    await waitFor(() => expect(screen.getByTestId("credit-pack-buy-refill")).toBeTruthy());

    fireEvent.click(screen.getByTestId("credit-pack-buy-refill"));

    await waitFor(() =>
      expect(mock.mock.calls.some((c) => String(c[0]).startsWith("/api/credits/topup"))).toBe(
        true,
      ),
    );
    const call = mock.mock.calls.find((c) => String(c[0]).startsWith("/api/credits/topup"))!;
    expect(JSON.parse((call[1] as { body: string }).body).from).toBe("editing");
  });

  it("⛔ never forwards an arbitrary origin — the server's map is closed, and so is this", async () => {
    nav.search = "?from=https://evil.test/steal";
    const mock = stubFetch({ balance: METERED });
    render(<CreditsPage />);
    await waitFor(() => expect(screen.getByTestId("credit-pack-buy-refill")).toBeTruthy());

    fireEvent.click(screen.getByTestId("credit-pack-buy-refill"));

    await waitFor(() =>
      expect(mock.mock.calls.some((c) => String(c[0]).startsWith("/api/credits/topup"))).toBe(
        true,
      ),
    );
    const call = mock.mock.calls.find((c) => String(c[0]).startsWith("/api/credits/topup"))!;
    expect(JSON.parse((call[1] as { body: string }).body).from).toBe("create");
  });

  it("surfaces the server's refusal instead of silently doing nothing", async () => {
    stubFetch({
      balance: METERED,
      topupOk: false,
      topup: { error: "Credit top-ups aren't available yet. Please contact support." },
    });
    render(<CreditsPage />);
    await waitFor(() => expect(screen.getByTestId("credit-pack-buy-starter")).toBeTruthy());

    fireEvent.click(screen.getByTestId("credit-pack-buy-starter"));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Credit top-ups aren't available yet. Please contact support.",
      ),
    );
    expect(window.location.href).toBe("https://app.test/credits");
  });
});

describe("no monthly calculator", () => {
  // The "Not sure which size?" slider, its `credits / month` quote and the
  // "Covers your month" badge are gone (owner, 2026-10-23). Credits are bought
  // as packs; there is no monthly allowance to size against.
  it("renders no sizing slider, no monthly quote and no recommendation badge", async () => {
    stubFetch({ balance: METERED });
    const { container } = render(<CreditsPage />);
    await waitFor(() => expect(screen.getByTestId("credit-pack-agency")).toBeTruthy());

    expect(screen.queryByTestId("credits-estimate")).toBeNull();
    expect(screen.queryByLabelText("Edits a month")).toBeNull();
    expect(container.querySelector('input[type="range"]')).toBeNull();
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/covers your month|not sure which size|credits \/ month|monthly allowance/i);
  });

  it("still sells every pack the server named, each with a Buy button", async () => {
    stubFetch({ balance: METERED });
    render(<CreditsPage />);
    await waitFor(() => expect(screen.getByTestId("credit-pack-agency")).toBeTruthy());
    for (const p of CREDIT_PACKS) {
      expect(screen.getByTestId(`credit-pack-buy-${p.id}`)).toBeTruthy();
    }
  });
});

/**
 * ═══ THE VOLUME DISCOUNT IS RENDERED FROM STRIPE'S OWN AMOUNT ══════════════
 * Owner, 2026-09-01: *"As the credit packages increase add some discounts"*.
 * The page never states a percentage; it divides the price the packs route
 * sent by the pack size and compares that to the entry rung. So these tests
 * feed prices, not percentages.
 */
describe("volume discount", () => {
  const priced = (rates: Record<string, number>) =>
    SELLABLE.map((p) =>
      rates[p.id] === undefined
        ? p
        : { ...p, priceCents: Math.round(p.credits * rates[p.id]) },
    );

  it("shows the per-credit rate and the saving off the entry rung", async () => {
    stubFetch({
      balance: METERED,
      packs: {
        purchasable: true,
        // $1.00 / $0.95 / $0.90 / $0.85 / $0.80 per credit.
        packs: priced({ refill: 100, starter: 95, creator: 90, studio: 85, agency: 80 }),
      },
    });
    render(<CreditsPage />);
    await waitFor(() => expect(screen.getByTestId("credit-pack-agency")).toBeTruthy());

    expect(screen.getByTestId("credit-pack-saving-agency").textContent).toContain(
      "Save 20%",
    );
    expect(screen.getByTestId("credit-pack-saving-studio").textContent).toContain(
      "Save 15%",
    );
    expect(screen.getByTestId("credit-pack-agency").textContent).toContain(
      "$0.80 per credit",
    );
    // ⛔ The baseline rung is the one that must say nothing.
    expect(screen.queryByTestId("credit-pack-saving-refill")).toBeNull();
    expect(screen.getByTestId("credit-pack-refill").textContent).toContain(
      "$1.00 per credit",
    );
  });

  it("⛔ a FLAT ladder badges nothing — today's real state, and not '0% off'", async () => {
    stubFetch({
      balance: METERED,
      packs: {
        purchasable: true,
        packs: priced({ refill: 100, starter: 100, creator: 100, studio: 100, agency: 100 }),
      },
    });
    render(<CreditsPage />);
    await waitFor(() => expect(screen.getByTestId("credit-pack-agency")).toBeTruthy());

    for (const p of CREDIT_PACKS) {
      expect(screen.queryByTestId(`credit-pack-saving-${p.id}`)).toBeNull();
    }
    expect(screen.queryByText(/0% off|save 0/i)).toBeNull();
    // And the promise in the section header is not made either.
    expect(screen.queryByText(/cost less per credit/i)).toBeNull();
  });

  it("says nothing at all when the runtime could not read a price", async () => {
    stubFetch({ balance: METERED });
    render(<CreditsPage />);
    await waitFor(() => expect(screen.getByTestId("credit-pack-agency")).toBeTruthy());

    for (const p of CREDIT_PACKS) {
      expect(screen.queryByTestId(`credit-pack-saving-${p.id}`)).toBeNull();
    }
    expect(screen.queryByText(/per credit$/)).toBeNull();
  });
});
