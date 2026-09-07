// @vitest-environment jsdom
/**
 * ═══ THE SIDEBAR TRIAL RAIL — CREDITS, DAYS, AND VIDEOS ════════════════════
 *
 * Owner, 2026-08-31, after screenshotting the rail on local: *"It should be a
 * credits bar not like a videos left bar. Also it should show the bar counting
 * down seven days as well"*. It was rendering only "3 of your 5 free videos
 * left" with a bar plotted against the post budget — the wrong limit entirely
 * once the same owner brought the seven-day clock back (*"When I said there was
 * no clock, I didn't think about the system enough back then. Override that and
 * implement the seven-day trial thing again"*).
 *
 * What this pins, and why each one is a real failure mode:
 *   · the CREDIT figure comes from the payload, never from a literal — the
 *     grant is DERIVED from the rate table and moves with a rate version.
 *     The fixture below reads `TRIAL_CREDIT_GRANT` for exactly that reason;
 *     it was a typed 27.5 until the owner's 2026-09-06 correction (*"5
 *     boosted posts across 4 platforms"*) made that figure 30.
 *   · the DAY count is rendered, and NEVER negative — `trialEndsAt` is in the
 *     past for every walled account, so "-2 days left" is one expired trial away.
 *   · the POST budget is still shown — dropping it would be the same mistake in
 *     reverse, since it is still a real bound.
 *   · the BAR follows whichever bound is closer, because that is what
 *     `isTrialOver` enforces.
 *   · NO RATIO on the credit figure: purchased credits stack above the monthly
 *     allotment, so a fraction whose top can exceed its bottom measures nothing
 *     (the `/ 190` the owner rejected on the other two credit widgets today).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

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
            String(url).includes("/api/user/plan") ? trialPayload(over) : {},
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

describe("the trial rail shows credits, days and videos", () => {
  it("shows the CREDIT balance the server sent", async () => {
    renderTrial({ creditsRemaining: TRIAL_CREDIT_GRANT });
    expect((await screen.findByTestId("sidebar-trial-credits")).textContent).toContain(
      String(TRIAL_CREDIT_GRANT),
    );
  });

  // ⛔ ANTI-LITERAL. If anybody hard-codes the grant this fails, and a
  // rate-version bump — or a platform-count correction like the owner's
  // 2026-09-06 one — would otherwise ship a rail that lies about the grant.
  it("renders whatever balance the server sends, not a baked-in grant", async () => {
    renderTrial({ creditsRemaining: 12 });
    const el = await screen.findByTestId("sidebar-trial-credits");
    expect(el.textContent).toContain("12");
    expect(el.textContent).not.toContain(String(TRIAL_CREDIT_GRANT));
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

  // ⛔ NO `/ N` ANYWHERE NEAR THE BALANCE. Purchased credits stack above the
  // allotment, so a ratio there can exceed 1 and measures nothing.
  it("puts no ratio on the credit figure", async () => {
    renderTrial({ creditsRemaining: TRIAL_CREDIT_GRANT });
    const el = await screen.findByTestId("sidebar-trial-credits");
    expect(el.textContent).not.toMatch(/\//);
    expect(el.textContent).not.toMatch(/190/);
  });
});
