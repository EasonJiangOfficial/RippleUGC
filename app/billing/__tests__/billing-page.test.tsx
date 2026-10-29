// @vitest-environment jsdom
/**
 * ═══ `/billing` HAD FOUR LIVE CONSUMERS AND NO PAGE ═════════════════════════
 *
 * `app/billing/` did not exist, while four shipped things sent creators there:
 * the checkout route's downgrade refusal, the inspiration picker's "Upgrade to
 * Pro" link, `planRefusalAction`'s "Manage billing" button, and — the busiest —
 * `lib/plan.ts`'s `redirectIfMissingAccess`, which redirects any creator who
 * opens a page above their plan.
 *
 * ⚠️ THE REASON NOTHING CAUGHT IT is worth more than the fix.
 * `lib/__tests__/plan-access-guards-edge-cases.test.ts` asserts
 * `expectRedirect(redirectIfNotPro, "/billing")` — three times. Every one of
 * those passed against a 404, because a redirect test asserts the STRING the
 * code redirects to and nothing in the suite asserted the string resolved to a
 * page. So the first test here is not about billing at all: it is the missing
 * link between "we route to X" and "X exists", and it fails for a `/billing`
 * page deleted OR for a new dead route added next to it.
 *
 * The rest render the real server component and pin what a customer is told:
 * which tiers are offered, and who sees a credits row (metered PRO/MAX only).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// ── mocks ──────────────────────────────────────────────────────────────────
const mockGetServerSession = vi.fn();
vi.mock("next-auth", () => ({
  getServerSession: () => mockGetServerSession(),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));

const mockRedirect = vi.fn((_path: string): never => {
  throw new Error("NEXT_REDIRECT");
});
vi.mock("next/navigation", () => ({
  redirect: (path: string) => mockRedirect(path),
}));

const mockUserFindUnique = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) } },
}));

const mockCreditView = vi.fn();
vi.mock("@/lib/credits/adjust", () => ({
  readAdminCreditView: (...a: unknown[]) => mockCreditView(...a),
}));

vi.mock("@/lib/stripe", () => ({
  PLANS: {
    LITE: { name: "Lite" },
    PRO: { name: "Pro" },
    MAX: { name: "Max" },
  },
}));

// The client island is exercised by its own props, not React's client boundary.
vi.mock("../BillingActions", () => ({
  BillingActions: (props: Record<string, unknown>) => (
    <div data-testid="billing-actions" data-props={JSON.stringify(props)} />
  ),
}));

import BillingPage from "../page";
import { MAX_UPGRADE_REASONS, PRO_UPGRADE_REASONS } from "@/lib/plan/upgrade-offer";

const REPO_ROOT = join(__dirname, "..", "..", "..");

function user(over: Record<string, unknown> = {}) {
  return {
    plan: "PRO",
    trialEndsAt: null,
    stripeSubscriptionId: "sub_1",
    trialDecisionMade: true,
    stripePriceId: "price_pro_month",
    stripePriceAmountCents: 9900,
    stripePriceInterval: "month",
    planExpiresAt: null,
    stripeCustomerId: "cus_1",
    ...over,
  };
}

/** Render the async server component. */
async function renderPage() {
  render(await BillingPage());
}

function actionProps(): Record<string, unknown> {
  const el = screen.getByTestId("billing-actions");
  return JSON.parse(el.getAttribute("data-props") ?? "{}");
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetServerSession.mockResolvedValue({ user: { id: "u1" } });
  mockUserFindUnique.mockResolvedValue(user());
  mockCreditView.mockResolvedValue({ hasAccount: true, balanceCredits: 0 });
});

describe("every in-app route we send customers to actually exists", () => {
  /** Walk `app/` for the page files an App Router route resolves to. */
  function routeHasPage(route: string): boolean {
    const dir = join(REPO_ROOT, "app", route.replace(/^\//, ""));
    if (existsSync(dir) && statSync(dir).isDirectory()) {
      return readdirSync(dir).some((f) => /^page\.(tsx|ts|jsx|js)$/.test(f));
    }
    // A route group — `app/(dashboard)/billing/page.tsx` also serves /billing.
    const appDir = join(REPO_ROOT, "app");
    return readdirSync(appDir).some((entry) => {
      if (!entry.startsWith("(")) return false;
      const grouped = join(appDir, entry, route.replace(/^\//, ""));
      return (
        existsSync(grouped) &&
        statSync(grouped).isDirectory() &&
        readdirSync(grouped).some((f) => /^page\.(tsx|ts|jsx|js)$/.test(f))
      );
    });
  }

  it("the detector actually detects — a route with no page reads as missing", () => {
    // Without this, a `routeHasPage` that returned `true` unconditionally
    // (a bad join, a swallowed throw) would make every assertion below pass
    // while proving nothing — the same shape of false green that let the
    // redirect tests pass against a 404 for as long as they did.
    expect(routeHasPage("/definitely-not-a-real-route")).toBe(false);
  });

  it("/billing resolves to a page — the assertion that was missing", () => {
    expect(routeHasPage("/billing")).toBe(true);
  });

  it("every destination planRefusalAction can hand out is a real page", () => {
    // The refusal module is the ONE place a refusal turns into a route, so its
    // label table is the exact list of destinations the product promises.
    const src = readFileSync(
      join(REPO_ROOT, "lib", "plan", "refusal-action.ts"),
      "utf8",
    );
    const table = src.slice(src.indexOf("const LABELS"), src.indexOf("const UPGRADE_HREF"));
    const routes = [...table.matchAll(/"(\/[a-z0-9/-]*)":/g)].map((m) => m[1]);

    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) {
      expect(routeHasPage(route), `${route} has no page.tsx`).toBe(true);
    }
  });
});

describe("the page tells a customer where they stand", () => {
  it("names the current plan and what is actually billed, from the stored columns", async () => {
    await renderPage();

    expect(screen.getByTestId("billing-plan-name")).toHaveTextContent("Pro");
    // `stripePriceInterval` existed all along and was read only by admin code —
    // this is the first surface that shows the customer their own interval.
    expect(screen.getByText(/\$99\.00 a month/)).toBeInTheDocument();
  });

  it("shows the YEARLY interval as yearly, and drops the switch-to-yearly offer", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({ stripePriceInterval: "year", stripePriceAmountCents: 99000 }),
    );
    await renderPage();

    expect(screen.getByText(/\$990\.00 a year/)).toBeInTheDocument();
    expect(actionProps().yearlySwitch).toBeNull();
  });

  it("offers the monthly→yearly switch to a monthly subscriber", async () => {
    await renderPage();
    expect(actionProps().yearlySwitch).toEqual({
      tier: "PRO",
      label: "Switch to yearly billing",
    });
    expect(actionProps().upgradeInterval).toBe("monthly");
  });

  it("a yearly subscriber upgrading keeps yearly — never silently shortens the commitment", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({ stripePriceInterval: "year", stripePriceAmountCents: 99000 }),
    );
    await renderPage();
    expect(actionProps().upgradeInterval).toBe("yearly");
  });

  it("a live subscriber with a missing interval is upgraded as yearly, never shortened to monthly", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({ stripePriceInterval: null, stripePriceAmountCents: null }),
    );
    await renderPage();
    expect(actionProps().upgradeInterval).toBe("yearly");
    expect(actionProps().yearlySwitch).toBeNull();
  });

  it("never shows a trial countdown — the trial is five videos, not a date", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({
        plan: "MAX",
        stripeSubscriptionId: null,
        trialDecisionMade: false,
        trialEndsAt: new Date("2026-09-01T00:00:00Z"),
      }),
    );
    await renderPage();
    expect(screen.queryByText(/trial ends/i)).not.toBeInTheDocument();
  });

  it("never invents an amount when Stripe never told us one", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({ stripePriceAmountCents: null, stripePriceInterval: null }),
    );
    await renderPage();

    expect(screen.getByText("Amount unavailable")).toBeInTheDocument();
    expect(screen.queryByText(/\$0\.00/)).not.toBeInTheDocument();
  });

  it("says a cancelling subscription will not renew, and when access ends", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({ planExpiresAt: new Date("2026-11-02T00:00:00Z") }),
    );
    await renderPage();

    expect(screen.getByTestId("billing-expiry")).toHaveTextContent(
      /November 2026|November 1, 2026|November 2, 2026/,
    );
    expect(screen.getByTestId("billing-expiry")).toHaveTextContent(
      /will not renew/,
    );
  });

  it("offers only tiers ABOVE the current one in-app — a step down is the portal's job", async () => {
    await renderPage();
    expect(actionProps().upgrades).toEqual([
      { tier: "MAX", label: "Move to Max" },
    ]);
  });

  // ⬅️ LITE IS A PLAN AGAIN (owner, 2026-10-23: "make sure lite plan is still a
  // thing"). It was never offered 2026-10-21 to 2026-10-23.
  it("a FREE account is offered Lite, Pro and Max", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({ plan: "FREE", stripeSubscriptionId: null, stripePriceId: null }),
    );
    await renderPage();
    expect(actionProps().upgrades).toEqual([
      { tier: "LITE", label: "Move to Lite" },
      { tier: "PRO", label: "Move to Pro" },
      { tier: "MAX", label: "Move to Max" },
    ]);
  });

  it("a FREE account's plan reads 'Trial ended', never 'Free' (owner, 2026-10-23: \"there is no free tier\")", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({ plan: "FREE", stripeSubscriptionId: null, stripePriceId: null }),
    );
    await renderPage();
    const name = screen.getByTestId("billing-plan-name");
    expect(name).toHaveTextContent("Trial ended");
    expect(name.textContent).not.toMatch(/free/i);
  });

  it("a LITE monthly subscriber is offered Pro and Max, plus the yearly switch", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({ plan: "LITE", stripePriceId: "price_lite_month", stripePriceAmountCents: 4900 }),
    );
    await renderPage();
    expect(screen.getByTestId("billing-plan-name")).toHaveTextContent("Lite");
    expect(screen.getByText(/\$49\.00 a month/)).toBeInTheDocument();
    // Only tiers ABOVE the current one: never "Move to Lite" for a Lite subscriber.
    expect(actionProps().upgrades).toEqual([
      { tier: "PRO", label: "Move to Pro" },
      { tier: "MAX", label: "Move to Max" },
    ]);
    expect(actionProps().yearlySwitch).toEqual({
      tier: "LITE",
      label: "Switch to yearly billing",
    });
  });

  // Owner, 2026-10-23 ("1. A"): a legacy Lite subscriber keeps the old price
  // and the old 3 / 40 limits. Yearly is the NEW $288 price, which would end them.
  it("a LEGACY LITE monthly subscriber gets no yearly switch (it would move them to the new price)", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({ plan: "LITE", stripePriceId: "price_lite_month", stripePriceAmountCents: 4900, liteLegacyLimits: true }),
    );
    await renderPage();
    expect(actionProps().yearlySwitch).toBeNull();
    expect(actionProps().upgrades).toEqual([
      { tier: "PRO", label: "Move to Pro" },
      { tier: "MAX", label: "Move to Max" },
    ]);
  });

  it("a LITE yearly subscriber gets no yearly switch", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({
        plan: "LITE",
        stripePriceId: "price_lite_year",
        stripePriceAmountCents: 52800,
        stripePriceInterval: "year",
      }),
    );
    await renderPage();
    expect(actionProps().yearlySwitch).toBeNull();
    expect(actionProps().upgradeInterval).toBe("yearly");
  });

  // Review UI-4 (2026-10-22): the LITE page offered "Move to Max" beside a
  // block that only described Pro. Each button is described now, and the Max
  // block is what Max adds OVER Pro, so no Pro line is said twice.
  it("a LITE subscriber's Max button is described too: what Max adds over Pro, said once", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({ plan: "LITE", stripePriceId: "price_lite_month", stripePriceAmountCents: 4900 }),
    );
    await renderPage();
    const offer = screen.getByTestId("billing-upgrade-offer");
    expect(offer).toHaveTextContent("What you get on Pro");
    const next = screen.getByTestId("billing-upgrade-next");
    expect(next).toHaveTextContent("What Max adds over Pro");
    for (const reason of MAX_UPGRADE_REASONS) expect(next).toHaveTextContent(reason);
    for (const reason of PRO_UPGRADE_REASONS) expect(next).not.toHaveTextContent(reason);
  });

  it("a PRO subscriber sees one block: the Max sell, with no 'adds over' repeat", async () => {
    await renderPage();
    expect(screen.getByTestId("billing-upgrade-offer")).toHaveTextContent("What you get on Max");
    expect(screen.queryByTestId("billing-upgrade-next")).toBeNull();
  });

  it("a MAX subscriber is offered no in-app tier change at all", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({ plan: "MAX", stripePriceId: "price_max_month" }),
    );
    await renderPage();

    expect(actionProps().upgrades).toEqual([]);
    // …but still gets the portal, which is the only surface that can step down.
    expect(actionProps().hasSubscription).toBe(true);
  });

  it("hides the portal controls when there is no real subscription to manage", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({ plan: "FREE", stripeSubscriptionId: null, stripePriceId: null }),
    );
    await renderPage();

    expect(actionProps().hasSubscription).toBe(false);
    expect(screen.getByText(/no active subscription/i)).toBeInTheDocument();
  });
});

describe("the credits row", () => {
  // The row shows only for a metered PRO/MAX creator. The "Before you move to
  // Lite" warning, the stranded-credits text and the admin "Unlimited" row are
  // gone (owner, 2026-10-23: credits are for Pro and Max only).
  it("a PRO creator sees their balance and a Get more link", async () => {
    mockCreditView.mockResolvedValue({ hasAccount: true, balanceCredits: 300 });
    await renderPage();

    expect(screen.getByText("300")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: /get more/i });
    expect(link).toHaveAttribute("href", "/credits");
  });

  it("a LITE creator sees no credits row and no stranded-credits text, even holding a balance", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({ plan: "LITE", stripePriceId: "price_lite_month" }),
    );
    mockCreditView.mockResolvedValue({ hasAccount: true, balanceCredits: 300 });
    await renderPage();

    expect(screen.queryByText("300")).not.toBeInTheDocument();
    expect(screen.queryByTestId("billing-stranded-credits")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /get more/i })).not.toBeInTheDocument();
  });

  it("a FREE creator sees no credits row", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({ plan: "FREE", stripeSubscriptionId: null, stripePriceId: null }),
    );
    mockCreditView.mockResolvedValue({ hasAccount: true, balanceCredits: 40 });
    await renderPage();
    expect(screen.queryByRole("link", { name: /get more/i })).not.toBeInTheDocument();
  });

  it("a full admin on MAX sees no credits row at all, not even an Unlimited one", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({ plan: "MAX", adminRole: "ADMIN", stripePriceId: "price_max_month" }),
    );
    mockCreditView.mockResolvedValue({ hasAccount: true, balanceCredits: 300, planBalanceCredits: 90 });
    await renderPage();

    expect(screen.queryByTestId("billing-credits-unlimited")).not.toBeInTheDocument();
    expect(screen.queryByText(/unlimited/i)).not.toBeInTheDocument();
    expect(screen.queryByText("300")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /get more/i })).not.toBeInTheDocument();
  });

  // SPEC CHANGE 2026-10-23: plans grant no credits, so a PRO/MAX creator who
  // never bought a pack has no account. They see 0 and Get more (as the
  // sidebar chip does), not a hidden row.
  it("a metered creator with no credit account yet sees 0 and Get more", async () => {
    mockCreditView.mockResolvedValue({ hasAccount: false, balanceCredits: 0 });
    await renderPage();

    // A pure read: it must never create a CreditAccount as a side effect.
    expect(mockCreditView).toHaveBeenCalledWith("u1");
    expect(screen.getByRole("link", { name: /get more/i })).toHaveAttribute("href", "/credits");
  });
});

describe("access", () => {
  it("sends a signed-out visitor to /login", async () => {
    mockGetServerSession.mockResolvedValue(null);
    await expect(BillingPage()).rejects.toThrow("NEXT_REDIRECT");
    expect(mockRedirect).toHaveBeenCalledWith("/login");
  });
});
