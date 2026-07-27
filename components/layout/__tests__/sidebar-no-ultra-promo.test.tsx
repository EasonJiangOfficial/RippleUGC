// @vitest-environment jsdom
/**
 * Sidebar · Ultra apply promo removal (owner directive 2026-07-23).
 *
 * "There should no longer be an 'Upgrade to Ultra Boost tier' button. Every
 * mention of Ultra tier should be deleted from the frontend and the user
 * side." This is a regression test for exactly the condition that used to
 * render the promo: a paid, non-trial PRO/MAX subscriber (the old
 * `isPaidNonTrialSubscriber` gate) — the case most likely to accidentally
 * resurrect it. It also proves the card no longer fires the
 * GET /api/ultra/apply status poll it used to depend on (dead network call
 * removed along with the dead UI).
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

import { SidebarContent } from "@/components/layout/Sidebar";

const fetchMock = vi.fn((url: RequestInfo | URL) => {
  const href = String(url);
  if (href.includes("/api/user/plan")) {
    return Promise.resolve({
      ok: true,
      // A paid, non-trial MAX subscriber — exactly the old
      // `isPaidNonTrialSubscriber` gate the Ultra promo depended on.
      json: () =>
        Promise.resolve({
          plan: "MAX",
          trialUser: false,
          trial: { isTrialing: false, trialExpired: false, daysLeft: 0 },
        }),
    });
  }
  return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  mockUseSession.mockReturnValue({
    data: { user: { id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" } },
    status: "authenticated",
  });
});

describe("Sidebar · no Ultra apply promo (paid MAX, non-trial creator)", () => {
  it("never renders 'Apply for Ultra' or an Ultra application-pending card", async () => {
    render(<SidebarContent />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/user/plan");
    });

    expect(screen.queryByText(/apply for ultra/i)).toBeNull();
    expect(screen.queryByText(/ultra application pending/i)).toBeNull();
    expect(screen.queryByRole("link", { name: /apply for ultra/i })).toBeNull();
  });

  it("never polls the old Ultra-hub status endpoint (dead promo, dead fetch)", async () => {
    render(<SidebarContent />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/user/plan");
    });

    expect(fetchMock).not.toHaveBeenCalledWith("/api/ultra/apply");
  });

  it("never links to the removed /dashboard/ultra route", async () => {
    render(<SidebarContent />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/user/plan");
    });

    const allLinks = screen.getAllByRole("link");
    expect(allLinks.some((l) => l.getAttribute("href") === "/dashboard/ultra")).toBe(false);
  });
});
