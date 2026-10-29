// @vitest-environment jsdom
/**
 * The rail's credit chip, who sees it (reversed 2026-10-23: "Just offer editing
 * services for Pro and Max. Don't offer any credits."). PRO and MAX see
 * "Credits {n}" plus "Get more". LITE, FREE and admins see nothing: an admin on
 * a stored tier the old `hasProAccess` test does not name no longer gets an
 * "Unlimited" pill through `creditUnlimited`, and an admin who does pass the
 * test gets an unmetered balance, which renders nothing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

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

function renderRail(plan: Record<string, unknown>, balance: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve(
            String(url).includes("/api/user/plan")
              ? { planExpiresAt: null, ...plan }
              : String(url).includes("/api/credits/balance")
                ? balance
                : {},
          ),
      }),
    ),
  );
  render(<SidebarContent />);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUseSession.mockReturnValue({
    data: { user: { id: "u1", role: "CREATOR", name: "Rail Tester", email: "rail@ripple.local" } },
    status: "authenticated",
  });
});

describe("sidebar credit chip", () => {
  it("an admin on a tier hasProAccess does not name: no chip, even with the plan flag", async () => {
    renderRail(
      { plan: "LITE", creditUnlimited: true },
      { metered: false, unlimited: true, plan: "LITE" },
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("sidebar-credits")).toBeNull();
    expect(screen.queryByText(/unlimited/i)).toBeNull();
  });

  it("an admin on the ADMIN plan: the balance is unmetered, so no chip and no Unlimited", async () => {
    renderRail(
      { plan: "ADMIN", creditUnlimited: true },
      { metered: false, unlimited: true, plan: "ADMIN" },
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("sidebar-credits")).toBeNull();
    expect(screen.queryByText(/unlimited|included for admins/i)).toBeNull();
    expect(screen.queryByText(/get more/i)).toBeNull();
  });

  it("LITE creator: no chip at all", async () => {
    renderRail({ plan: "LITE", creditUnlimited: false }, { metered: false, plan: "LITE" });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("sidebar-credits")).toBeNull();
  });

  it("LITE creator never even asks for the balance", async () => {
    renderRail({ plan: "LITE", creditUnlimited: false }, { metered: false, plan: "LITE" });
    await new Promise((r) => setTimeout(r, 50));
    const urls = (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) =>
      String(c[0]),
    );
    expect(urls.some((u) => u.includes("/api/credits/balance"))).toBe(false);
  });

  it("FREE creator: no chip", async () => {
    renderRail({ plan: "FREE" }, { metered: false, plan: "FREE" });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("sidebar-credits")).toBeNull();
  });

  const METERED = (plan: string) => ({
    metered: true,
    plan,
    balanceCredits: 12,
    monthlyAllotmentCredits: 190,
    postCostCredits: 0,
    editCostCredits: 4,
    accountStatus: "ACTIVE",
    currentCycleKey: null,
    lowBalance: false,
  });

  it("MAX creator: the figure and Get more, not Unlimited", async () => {
    renderRail({ plan: "MAX", creditUnlimited: false }, METERED("MAX"));
    expect(await screen.findByText("12 credits")).toBeTruthy();
    expect(screen.getByTestId("sidebar-credits-topup").textContent).toBe("Get more");
    expect(screen.queryByText(/unlimited/i)).toBeNull();
  });

  it("PRO creator: the figure and Get more", async () => {
    renderRail({ plan: "PRO" }, METERED("PRO"));
    expect(await screen.findByText("12 credits")).toBeTruthy();
    expect(screen.getByTestId("sidebar-credits-topup").getAttribute("href")).toBe("/credits");
  });

  it("a Max TRIAL creator (stored plan MAX, trialing): the chip shows", async () => {
    renderRail(
      { plan: "FREE", trial: { isTrialing: true, trialExpired: false, trialEndsAt: null } },
      METERED("MAX"),
    );
    expect(await screen.findByText("12 credits")).toBeTruthy();
  });
});
