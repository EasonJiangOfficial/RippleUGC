// @vitest-environment jsdom
/**
 * ADMIN vs CREATOR on every credit surface (2026-10-12).
 *
 * An admin is never charged. The display rule, in one line: say "Unlimited"
 * where a balance would be, say "Included for admins" where a price would be,
 * invent NO number, and raise NO low-balance or shortfall prompt. A creator's
 * surfaces are unchanged, and each test below pairs the admin case with the
 * creator case so a regression in either direction fails here.
 *
 * "Unlimited" has two equal sources: the wire balance's `unlimited: true`, and
 * `creditUnlimited` off `GET /api/user/plan` (the sidebar's prop).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { SidebarCredits } from "@/components/credits/SidebarCredits";
import { CreditBalanceCard } from "@/components/credits/CreditBalanceCard";
import {
  EditCostNote,
  PremiumPostCostNote,
  PremiumPostCostSuffix,
} from "@/components/credits/ActionCostNote";
import {
  INCLUDED_FOR_ADMINS,
  isUnlimitedCredits,
  type CreditBalanceView,
} from "@/components/credits/use-credit-balance";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ADMIN: CreditBalanceView = { metered: false, unlimited: true, plan: "ADMIN" };
const LITE: CreditBalanceView = { metered: false, plan: "LITE" };
const CREATOR: CreditBalanceView = {
  metered: true,
  plan: "PRO",
  balanceCredits: 42,
  monthlyAllotmentCredits: 90,
  postCostCredits: 0.5,
  editCostCredits: 4,
  accountStatus: "ACTIVE",
  currentCycleKey: "2026-10",
  lowBalance: false,
};
const CREATOR_LOW: CreditBalanceView = { ...CREATOR, balanceCredits: 1, lowBalance: true };

/** What an admin must never read: a prompt about running out. */
const SHORTFALL_COPY = [/running low/i, /out of credits/i, /top up to keep/i, /credits short/i];

function stubBalance(body: unknown) {
  vi.stubGlobal("fetch", async () => ({ ok: true, status: 200, json: async () => body }) as Response);
}

describe("isUnlimitedCredits", () => {
  it("is true for the wire's unlimited flag OR the plan flag, false otherwise", () => {
    expect(isUnlimitedCredits(ADMIN)).toBe(true);
    expect(isUnlimitedCredits(LITE, true)).toBe(true);
    expect(isUnlimitedCredits(null, true)).toBe(true);
    expect(isUnlimitedCredits(LITE)).toBe(false);
    expect(isUnlimitedCredits(CREATOR)).toBe(false);
    expect(isUnlimitedCredits(null)).toBe(false);
  });
});

describe("sidebar pill", () => {
  it("admin: Unlimited + Included for admins, no number, keeps Get more credits", () => {
    const { container } = render(<SidebarCredits balance={ADMIN} />);
    expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("Unlimited");
    expect(screen.getByTestId("sidebar-credits-admin-note").textContent).toBe(INCLUDED_FOR_ADMINS);
    expect(screen.getByTestId("sidebar-credits-topup").textContent).toMatch(/get more credits/i);
    expect(container.textContent ?? "").not.toMatch(/\d/);
    for (const re of SHORTFALL_COPY) expect(screen.queryByText(re)).toBeNull();
  });

  it("admin by the PLAN flag alone: still Unlimited, even before the balance loads", () => {
    render(<SidebarCredits balance={null} unlimited />);
    expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("Unlimited");
  });

  it("admin by the plan flag wins over a non-metered wire payload", () => {
    render(<SidebarCredits balance={LITE} unlimited />);
    expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("Unlimited");
  });

  it("admin, collapsed rail: Unlimited, no figure", () => {
    const { container } = render(<SidebarCredits balance={ADMIN} collapsed />);
    expect(screen.getByTestId("sidebar-credits").getAttribute("title")).toMatch(/Unlimited credits/);
    expect(container.textContent ?? "").not.toMatch(/\d/);
  });

  it("creator: a figure, never the word Unlimited or the admin note", () => {
    render(<SidebarCredits balance={CREATOR} />);
    expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("42 credits");
    expect(screen.queryByText(/unlimited/i)).toBeNull();
    expect(screen.queryByText(INCLUDED_FOR_ADMINS)).toBeNull();
  });

  it("LITE creator: still nothing at all", () => {
    const { container } = render(<SidebarCredits balance={LITE} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("balance card", () => {
  it("admin: Unlimited + Included for admins, no number, no buy button, no shortfall copy", () => {
    const { container } = render(<CreditBalanceCard balance={ADMIN} />);
    expect(screen.getByTestId("credit-balance-amount").textContent).toBe("Unlimited");
    expect(container.textContent).toContain(INCLUDED_FOR_ADMINS);
    expect(container.textContent ?? "").not.toMatch(/\d/);
    expect(screen.queryByTestId("credit-balance-buy")).toBeNull();
    for (const re of SHORTFALL_COPY) expect(screen.queryByText(re)).toBeNull();
  });

  it("creator: the figure, unchanged", () => {
    const { container } = render(<CreditBalanceCard balance={CREATOR} />);
    expect(screen.getByTestId("credit-balance-amount").textContent).toBe("42 credits");
    expect(container.textContent).not.toContain(INCLUDED_FOR_ADMINS);
  });

  it("creator, low: still gets the low-balance prompt and the buy button", () => {
    render(<CreditBalanceCard balance={CREATOR_LOW} />);
    expect(screen.getByText(/running low|out of credits/i)).toBeTruthy();
    expect(screen.getByTestId("credit-balance-buy")).toBeTruthy();
  });
});

describe("cost notes", () => {
  it("EditCostNote — admin: Included for admins; creator: a price", async () => {
    stubBalance(ADMIN);
    const first = render(<EditCostNote />);
    expect((await screen.findByTestId("edit-cost-note")).textContent).toBe(`${INCLUDED_FOR_ADMINS}.`);
    first.unmount();

    stubBalance(CREATOR);
    render(<EditCostNote />);
    expect((await screen.findByTestId("edit-cost-note")).textContent).toContain("Costs 4 credits");
  });

  // Posting costs no credits since 2026-10-21 (editing only), so the posting
  // notes are silent for admins and creators alike.
  it("posting notes render nothing for an admin or a creator", async () => {
    for (const balance of [ADMIN, CREATOR]) {
      stubBalance(balance);
      const { container, unmount } = render(
        <>
          <PremiumPostCostNote partnerRail boostLive platformCount={3} />
          <PremiumPostCostSuffix partnerRail boostLive platformCount={2} />
        </>,
      );
      await new Promise((r) => setTimeout(r, 0));
      expect(container.textContent).toBe("");
      unmount();
    }
  });

  it("LITE creator: every note stays silent", async () => {
    stubBalance(LITE);
    const { container } = render(
      <>
        <EditCostNote />
        <PremiumPostCostNote partnerRail boostLive platformCount={2} />
        <PremiumPostCostSuffix partnerRail boostLive platformCount={2} />
      </>,
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(container.textContent).toBe("");
  });
});
