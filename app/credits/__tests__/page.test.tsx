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
 * The Q8 assertions query RENDERED TEXT rather than a branch, the same
 * discipline as CreditBalanceCard's: "the component took the other branch" and
 * "no credit figure is on screen" are different claims, and only the second is
 * the requirement.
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
  it("quotes the edit at its table price and says posting is free", async () => {
    stubFetch({ balance: METERED });
    const { container } = render(<CreditsPage />);
    await waitFor(() => expect(screen.getByTestId("credit-pack-starter")).toBeTruthy());

    const text = container.textContent ?? "";
    expect(text).toContain(`costs ${priceCredits("EDIT")} credits`);
    expect(text).toMatch(/Posting is free/);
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

  it("OWNER SPEC Q8 — a non-metered creator is shown NO balance block", async () => {
    stubFetch({
      balance: { metered: false, plan: "LITE" },
      packs: { purchasable: false, packs: [] },
    });
    render(<CreditsPage />);

    await waitFor(() => expect(screen.getByTestId("credits-page-not-metered")).toBeTruthy());
    expect(screen.queryByTestId("credits-page-balance")).toBeNull();
  });

  it("ADMIN keeps its 'never charged' note and is shown no balance figure", async () => {
    stubFetch({ balance: { metered: false, unlimited: true, plan: "ADMIN" } });
    render(<CreditsPage />);

    await waitFor(() => expect(screen.getByTestId("credit-pack-starter")).toBeTruthy());
    expect(screen.queryByTestId("credits-page-balance")).toBeNull();
    expect(screen.queryByTestId("credits-page-not-metered")).toBeNull();
  });

  it("ADMIN reads 'Unlimited' + 'Included for admins', with no figure and no shortfall copy", async () => {
    stubFetch({ balance: { metered: false, unlimited: true, plan: "ADMIN" } });
    render(<CreditsPage />);

    const strip = await screen.findByTestId("credits-page-unlimited");
    expect(strip.textContent).toContain("Unlimited");
    expect(strip.textContent).toContain("Included for admins");
    expect(strip.textContent ?? "").not.toMatch(/\d/);
    expect(screen.queryByText(/not enough for another premium post/i)).toBeNull();
    expect(screen.queryByText(/running low|out of credits/i)).toBeNull();
    // 'Get more credits' is the packs section: still there for an admin.
    await waitFor(() => expect(screen.getByTestId("credit-pack-starter")).toBeTruthy());
  });

  it("a CREATOR never sees the admin strip", async () => {
    stubFetch({ balance: METERED });
    render(<CreditsPage />);

    await waitFor(() => expect(screen.getByTestId("credits-page-balance")).toBeTruthy());
    expect(screen.queryByTestId("credits-page-unlimited")).toBeNull();
    expect(screen.queryByText("Included for admins", { exact: false })).toBeNull();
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

describe("sizing", () => {
  it("recommends from the SELLABLE packs, never from a pack it cannot charge for", async () => {
    // Only Studio is sellable, and the default estimate (8 videos / 4 edited =
    // 32 credits) would pick a smaller pack from the full table.
    stubFetch({
      balance: METERED,
      packs: { purchasable: true, packs: SELLABLE.filter((p) => p.id === "studio") },
    });

    render(<CreditsPage />);

    await waitFor(() => expect(screen.getByTestId("credit-pack-studio")).toBeTruthy());
    expect(screen.getByText(/covers your month/i)).toBeTruthy();
  });

  it("quotes the month through the same table the ledger charges from", async () => {
    stubFetch({ balance: METERED });
    render(<CreditsPage />);
    await waitFor(() => expect(screen.getByTestId("credits-estimate")).toBeTruthy());
    // Page default: 4 edits.
    expect(screen.getByTestId("credits-estimate").textContent).toBe(
      `${4 * priceCredits("EDIT")} credits / month`,
    );
  });
});

/**
 * ═══ 300 VIDEOS A MONTH — THE SCALE THE PAGE HAD TO GROW INTO ══════════════
 * Owner, 2026-09-01: *"I don't think you understand the scale of how many
 * videos UGC creators post. Some posts like 300 videos a month. There's no
 * credit package that will suit that right now. Create one and make sure the
 * sliders go up to 300."* Both halves are asserted here: the track reaches it,
 * and the pack that gets the badge there can actually pay for the month.
 */
describe("the heavy creator: 300 edits a month", () => {
  const editsSlider = () => screen.getAllByLabelText("Edits a month")[0] as HTMLInputElement;
  const setEdits = (n: number) =>
    fireEvent.change(editsSlider(), { target: { value: String(n) } });

  it("the track reaches 300", async () => {
    stubFetch({ balance: METERED });
    render(<CreditsPage />);
    await waitFor(() => expect(screen.getByTestId("credits-estimate")).toBeTruthy());
    expect(editsSlider().max).toBe("300");
  });

  it("300 edits quotes the month and badges Agency", async () => {
    stubFetch({ balance: METERED });
    render(<CreditsPage />);
    await waitFor(() => expect(screen.getByTestId("credit-pack-agency")).toBeTruthy());

    setEdits(300);

    await waitFor(() =>
      expect(screen.getByTestId("credits-estimate").textContent).toBe(
        `${300 * priceCredits("EDIT")} credits / month`,
      ),
    );
    expect(screen.getByTestId("credit-pack-agency").textContent).toMatch(/covers your month/i);
    expect(screen.getByTestId("credit-pack-studio").textContent).not.toMatch(/covers your month/i);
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
