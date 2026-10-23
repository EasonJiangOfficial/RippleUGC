// @vitest-environment jsdom
/**
 * A PAYING CREATOR IS NEVER SOLD THEIR OWN PLAN, OR A LOWER ONE.
 *
 * Owner, 2026-08-28: *"the subscribe to pro button is still showing up on my
 * max local account"* — and, earlier the same day, *"I logged in on a max
 * account but then it had a thing that said upgrade to pro when I hit my
 * profil in the nav bar"*. One bug, reported twice.
 *
 * The account menu tested `userPlan === "PRO" || userPlan === "ADMIN"` inline
 * for its "Manage Subscription" entry. MAX was simply missing, so a MAX
 * creator fell through the entire chain to the final else and was offered
 * **"Subscribe to Pro"** — a downgrade, sold to the top paying tier.
 *
 * It is fixed by `SUBSCRIBED_PLANS` in components/layout/Sidebar.tsx, which is
 * deliberately NOT the inverse of `UPGRADEABLE_PLANS`: PRO belongs to both,
 * because a PRO creator can manage a subscription AND upgrade to MAX. Two
 * questions, two lists. This file pins the behaviour rather than the constant,
 * so a future refactor that re-inlines the check still fails here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import { SidebarContent } from "@/components/layout/Sidebar";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, layoutId, ...rest } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    LayoutGroup: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

const mockUseSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({ useSession: () => mockUseSession() }));
vi.mock("@/lib/auth/logout", () => ({ fullLogout: vi.fn() }));
vi.mock("@/lib/theme-context", () => ({
  useTheme: () => ({ theme: "dark", toggle: vi.fn() }),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));
vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => ({ impersonating: false, name: null, image: null }),
}));
vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => ({ impersonating: false, target: null, loading: false }),
}));
vi.mock("@/components/creator/useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: () => ({ roadmap: null, loading: false, reload: vi.fn() }),
}));

/** The shape GET /api/user/plan returns, as far as the sidebar reads it. */
function planPayload(plan: string, trialUser = false) {
  return {
    plan,
    trial: { isTrialing: trialUser, trialExpired: false, trialEndsAt: null },
    trialUser,
    planExpiresAt: null,
  };
}

/**
 * A creator on an ACTIVE trial. `effectivePlan` resolves an active trial to
 * MAX, so `/api/user/plan` reports plan MAX — which is precisely why the
 * account menu cannot decide "can they manage a subscription?" from the plan
 * alone.
 */
function renderTrialUser() {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve(
            String(url).includes("/api/user/plan") ? planPayload("MAX", true) : {},
          ),
      }),
    ),
  );
  render(<SidebarContent />);
}

function renderWithPlan(plan: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve(
            String(url).includes("/api/user/plan") ? planPayload(plan) : {},
          ),
      }),
    ),
  );
  render(<SidebarContent />);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUseSession.mockReturnValue({
    data: {
      user: { id: "creator-1", role: "CREATOR", name: "Max Creator", email: "max@example.com" },
    },
    status: "authenticated",
  });
});

describe("the account menu never sells a paying creator a plan they are on or above", () => {
  it("⛔ MAX is never offered 'Subscribe to Pro'", async () => {
    renderWithPlan("MAX");
    fireEvent.click(await screen.findByRole("button", { name: "User menu" }));
    expect(screen.queryByText(/subscribe to pro/i)).toBeNull();
    // Nor any other sell: an upgrade CTA on the top tier is a dead end.
    expect(screen.queryByText(/^upgrade$/i)).toBeNull();
  });

  it("MAX gets the same 'Manage Subscription' entry PRO gets", async () => {
    renderWithPlan("MAX");
    fireEvent.click(await screen.findByRole("button", { name: "User menu" }));
    expect(await screen.findByRole("button", { name: /manage subscription/i })).toBeTruthy();
  });

  it("ADMIN, which is not a billing tier, is not sold anything either", async () => {
    renderWithPlan("ADMIN");
    fireEvent.click(await screen.findByRole("button", { name: "User menu" }));
    expect(screen.queryByText(/subscribe to pro/i)).toBeNull();
  });

  /**
   * ⚠️ THE REGRESSION `SUBSCRIBED_PLANS` ALMOST CAUSED. A trial creator reads
   * as plan MAX (effectivePlan resolves an active trial to MAX), so widening
   * the menu test from `PRO || ADMIN` to a list CONTAINING MAX sweeps them in
   * and offers them the billing portal. They have no Stripe customer by
   * definition — `trialUser` means trialing AND no subscription — so
   * POST /api/stripe/portal answers 404 "No billing account found". The menu
   * must keep agreeing with the sidebar's "Stay Max" instead.
   */
  it("a TRIAL creator is not offered a billing portal they have no account for", async () => {
    renderTrialUser();
    fireEvent.click(await screen.findByRole("button", { name: "User menu" }));
    expect(screen.queryByRole("button", { name: /manage subscription/i })).toBeNull();
    // TWO "Stay Max" — the sidebar trial block and the account menu — and that
    // is the point: one coherent message, not two CTAs contradicting.
    const stayMax = await screen.findAllByText(/stay max/i);
    expect(stayMax.length).toBeGreaterThanOrEqual(2);
    expect(stayMax.every((el) => el.closest("a")?.getAttribute("href") === "/pricing")).toBe(true);
  });

  it("the guard is not vacuous: a FREE creator IS still offered a plan", async () => {
    // Without this, deleting the sell entirely would make every case above
    // pass and quietly remove the product's only in-menu upgrade path.
    renderWithPlan("FREE");
    fireEvent.click(await screen.findByRole("button", { name: "User menu" }));
    expect(await screen.findByText(/subscribe to pro/i)).toBeTruthy();
  });
});
