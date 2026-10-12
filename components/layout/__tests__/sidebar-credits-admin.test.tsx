// @vitest-environment jsdom
/**
 * The rail's credit readout, admin vs creator (2026-10-12). `creditUnlimited`
 * off GET /api/user/plan is a second door into the readout: an admin whose
 * stored tier the old `hasProAccess` test does not name still gets the pill,
 * and it says "Unlimited". A LITE creator still gets nothing.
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

describe("sidebar credit readout", () => {
  it("admin on a tier hasProAccess does not name: the plan flag still mounts it, as Unlimited", async () => {
    renderRail(
      { plan: "LITE", creditUnlimited: true },
      { metered: false, unlimited: true, plan: "LITE" },
    );
    expect((await screen.findByTestId("sidebar-credits-amount")).textContent).toBe("Unlimited");
    expect(screen.getByText("Included for admins")).toBeTruthy();
    expect(screen.getByText("Get more credits")).toBeTruthy();
  });

  it("LITE creator (no flag): no readout at all", async () => {
    renderRail({ plan: "LITE", creditUnlimited: false }, { metered: false, plan: "LITE" });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("sidebar-credits")).toBeNull();
  });

  it("MAX creator: the figure, not Unlimited", async () => {
    renderRail(
      { plan: "MAX", creditUnlimited: false },
      {
        metered: true,
        plan: "MAX",
        balanceCredits: 12,
        monthlyAllotmentCredits: 190,
        postCostCredits: 0.5,
        editCostCredits: 4,
        accountStatus: "ACTIVE",
        currentCycleKey: null,
        lowBalance: false,
      },
    );
    expect(await screen.findByText("12 credits")).toBeTruthy();
    expect(screen.queryByText(/unlimited/i)).toBeNull();
  });
});
