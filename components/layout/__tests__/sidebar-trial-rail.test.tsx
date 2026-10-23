// @vitest-environment jsdom
/**
 * The trial card retains its seven-day countdown, progress and Stay Max link.
 * Credits appear only in the main balance widget, with its Get more credits
 * action. No trial balance or obsolete video-budget row should return.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

import { SidebarContent } from "@/components/layout/Sidebar";
import { TRIAL_CREDIT_GRANT } from "@/lib/credits/trial-grant";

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

/** The shape GET /api/user/plan returns for a TRIALING creator. */
function trialPayload(over: Record<string, unknown> = {}) {
  const days = Number(over.daysLeft ?? 5);
  return {
    plan: "MAX",
    trialUser: true,
    planExpiresAt: null,
    trial: {
      isTrialing: true,
      trialExpired: false,
        // ⚠️ MINUS A SECOND. `trialDaysLeft` rounds UP so the last part-day still
      // counts, and the rail's clock is read a moment BEFORE this payload is
      // built — an exact N-day offset therefore lands a hair over N and renders
      // N+1. Shaving a second makes the fixture mean what it says.
      trialEndsAt: new Date(
        Date.now() + days * 24 * 60 * 60 * 1000 - 1000,
      ).toISOString(),
      trialPostsUsed: Number(over.postsUsed ?? 2),
      trialPostsLimit: 5,
      postsUsed: Number(over.postsUsed ?? 2),
      postsLimit: 5,
      creditsRemaining:
        over.creditsRemaining === undefined ? TRIAL_CREDIT_GRANT : over.creditsRemaining,
    },
  };
}

function renderTrial(over: Record<string, unknown> = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve(
            String(url).includes("/api/user/plan") ? trialPayload(over) :
            String(url).includes("/api/credits/balance") ? {
              metered: true, plan: "MAX", balanceCredits: 12,
              monthlyAllotmentCredits: TRIAL_CREDIT_GRANT, postCostCredits: 0.5,
              editCostCredits: 4, accountStatus: "ACTIVE", currentCycleKey: null,
              lowBalance: false,
            } : {},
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
      user: {
        id: "creator-1",
        role: "CREATOR",
        name: "Trial Creator",
        email: "trial@ripple.local",
      },
    },
    status: "authenticated",
  });
});

describe("the trial rail shows days without duplicating the main credit balance", () => {
  it("keeps the main balance and top-up action, without a second trial balance", async () => {
    renderTrial({ creditsRemaining: TRIAL_CREDIT_GRANT });
    await screen.findByTestId("sidebar-trial-days");
    expect(await screen.findByText("12 credits")).toBeTruthy();
    // SPEC CHANGE 2026-10-23: the chip's link reads "Get more".
    expect(screen.getByText("Get more")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-trial-credits")).toBeNull();
    expect(screen.queryByText("in your trial")).toBeNull();
    expect(screen.getByRole("link", { name: "Stay Max" }).getAttribute("href")).toBe("/pricing");
  });

  it("does not duplicate a changed trial balance", async () => {
    renderTrial({ creditsRemaining: 12 });
    await screen.findByTestId("sidebar-trial-days");
    expect(screen.queryByTestId("sidebar-trial-credits")).toBeNull();
  });

  // Fail-quiet, the same rule SidebarCredits documents: a balance that did not
  // load renders NOTHING. A fabricated 0 tells a funded creator they are broke.
  it("renders NO credit figure when the server sent none", async () => {
    renderTrial({ creditsRemaining: null });
    await screen.findByTestId("sidebar-trial-days");
    expect(screen.queryByTestId("sidebar-trial-credits")).toBeNull();
  });

  it("counts the seven days down", async () => {
    renderTrial({ daysLeft: 5 });
    expect((await screen.findByTestId("sidebar-trial-days")).textContent).toContain(
      "5 days left",
    );
  });

  // ⛔ THE ONE THAT MATTERS. Every walled account has a past `trialEndsAt`.
  it("NEVER renders a negative day count", async () => {
    renderTrial({ daysLeft: -9 });
    const el = await screen.findByTestId("sidebar-trial-days");
    expect(el.textContent).not.toContain("-");
    expect(el.textContent).toContain("Trial ended");
  });

  // ⚠️ INVERTED 2026-08-31 (later), NOT DELETED. It read "still shows the
  // video budget alongside the days", with the note "the post budget is NOT
  // silently dropped — it is still a real bound". It is no longer a bound:
  // owner, *"theres no 5 posts and the trial is over, the person can use
  // normal api posting, they have enough credits for 5 boosted posts"*. A
  // counter nobody is gated by, on the most-seen surface in the product, reads
  // as a limit — so the row is gone and this fails if it comes back.
  it("⛔ shows NO video budget — the days are the whole rail", async () => {
    renderTrial({ postsUsed: 2 });
    // The days row is still there…
    expect(await screen.findByTestId("sidebar-trial-days")).toBeTruthy();
    // …and the post row is not.
    expect(screen.queryByTestId("sidebar-trial-posts")).toBeNull();
    expect(document.body.textContent).not.toMatch(/free videos left/i);
  });

  it("keeps the progress bar tied to the remaining days", async () => {
    renderTrial({ daysLeft: 5 });
    const el = await screen.findByTestId("sidebar-trial-days");
    const rail = el.parentElement!.parentElement!;
    expect(rail.textContent).toContain("of 7 days");
    expect(rail.querySelector<HTMLElement>("[style]")!.style.width).toBe(`${5 / 7 * 100}%`);
  });
});
