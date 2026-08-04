// @vitest-environment jsdom
/**
 * Sidebar · "Editing" nav item (V2 marketplace reachability).
 *
 * `/editing` (the creator edit-request board, owner spec Q12.5) was fully
 * built but linked from nowhere in the creator nav — reachable only by typing
 * the URL. This pins the fix: the item is gated exactly like the existing
 * `proOnly` convention (Inspiration) — PRESENT for a PRO/MAX/trialing/ADMIN
 * creator, ABSENT for a FREE/LITE one — matching `hasProAccess`, a superset
 * of the page's own server-side gate (`isEditRequestEligiblePlan`, PRO/MAX
 * only). `/editing` is not in onboarding-roadmap `NAV_RULES`, so it never
 * renders locked-but-visible — only present/absent on plan.
 *
 * framer-motion is mocked with a CACHED per-tag proxy (uncached proxies
 * remount subtrees per render — a known flake source, matches the other
 * Sidebar test files in this directory).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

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
vi.mock("@/lib/theme-context", () => ({ useTheme: () => ({ theme: "dark", toggle: vi.fn() }) }));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }),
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

const fetchMock = vi.fn((url: RequestInfo | URL) => {
  return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
});

function stubPlan(plan: string) {
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    if (String(url).includes("/api/user/plan")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            plan,
            trialUser: false,
            trial: { isTrialing: false, trialExpired: false, daysLeft: 0 },
          }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  mockUseSession.mockReturnValue({
    data: {
      user: {
        id: "creator-1",
        role: "CREATOR",
        name: "Jamie Creator",
        email: "jamie@example.com",
      },
    },
    status: "authenticated",
  });
  stubPlan("FREE");
});

import { SidebarContent } from "@/components/layout/Sidebar";

describe("Sidebar · Editing nav item", () => {
  it("is ABSENT for a FREE creator", async () => {
    stubPlan("FREE");
    render(<SidebarContent />);

    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/user/plan"))).toBe(true),
    );
    expect(screen.queryByRole("link", { name: /editing/i })).toBeNull();
  });

  it("links to /editing for a PRO creator", async () => {
    stubPlan("PRO");
    render(<SidebarContent />);

    const link = await screen.findByRole("link", { name: "Editing" });
    expect(link.getAttribute("href")).toBe("/editing");
    expect(link.getAttribute("aria-disabled")).toBeNull();
  });

  it("links to /editing for a MAX creator", async () => {
    stubPlan("MAX");
    render(<SidebarContent />);

    const link = await screen.findByRole("link", { name: "Editing" });
    expect(link.getAttribute("href")).toBe("/editing");
  });
});
