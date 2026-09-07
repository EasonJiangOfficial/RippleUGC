// @vitest-environment jsdom
/**
 * /billing shows month vs year from the stored Stripe interval.
 *
 * Refusals send creators here (PLAN_BILLING_HREF). A monthly subscriber is
 * offered the yearly switch. A yearly subscriber keeps yearly on upgrade.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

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

vi.mock("@/app/billing/BillingActions", () => ({
  BillingActions: (props: Record<string, unknown>) => (
    <div data-testid="billing-actions" data-props={JSON.stringify(props)} />
  ),
}));

import BillingPage from "@/app/billing/page";
import { PLAN_BILLING_HREF } from "@/lib/plan/refusal-action";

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

describe("/billing month vs year", () => {
  it("refusals send the creator to the real /billing page", () => {
    expect(PLAN_BILLING_HREF).toBe("/billing");
  });

  it("a monthly subscriber sees $99.00 a month and the yearly switch", async () => {
    await renderPage();
    expect(screen.getByText(/\$99\.00 a month/)).toBeInTheDocument();
    expect(actionProps().yearlySwitch).toEqual({
      tier: "PRO",
      label: "Switch to yearly billing",
    });
    expect(actionProps().upgradeInterval).toBe("monthly");
  });

  it("a yearly subscriber sees $990.00 a year, no switch, and upgrades stay yearly", async () => {
    mockUserFindUnique.mockResolvedValue(
      user({ stripePriceInterval: "year", stripePriceAmountCents: 99000 }),
    );
    await renderPage();
    expect(screen.getByText(/\$990\.00 a year/)).toBeInTheDocument();
    expect(actionProps().yearlySwitch).toBeNull();
    expect(actionProps().upgradeInterval).toBe("yearly");
  });
});
