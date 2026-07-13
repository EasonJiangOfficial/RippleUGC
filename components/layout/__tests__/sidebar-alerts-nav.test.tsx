// @vitest-environment jsdom
/**
 * Sidebar nav tests for the creator-trend-alerts entries (§9.5): the Alerts
 * item is present in BOTH the brand and community nav arrays, and the unread
 * badge renders only when unreadCount > 0 (fed by the shared
 * useUnreadAlerts hook → /api/{brand|community}/alerts).
 *
 * framer-motion is mocked with a CACHED per-tag proxy (uncached proxies
 * remount subtrees per render — known flake source).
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
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            layoutId,
            ...rest
          } = props;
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
  usePathname: () => "/brand/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

const mockUseSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({
  useSession: () => mockUseSession(),
}));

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
  useImpersonationStatus: () => ({
    impersonating: false,
    name: null,
    image: null,
  }),
}));

import { SidebarContent } from "@/components/layout/Sidebar";

const fetchMock = vi.fn();

function stubSession(orgType: "BRAND" | "COMMUNITY") {
  mockUseSession.mockReturnValue({
    data: {
      user: {
        id: "org-1",
        role: "BRAND",
        orgType,
        name: "Acme",
        email: "acme@example.com",
      },
    },
    status: "authenticated",
  });
}

function stubFetch(unreadCount: number) {
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    const u = String(url);
    if (u.includes("/alerts?")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({ alerts: [], unreadCount, total: unreadCount }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

describe("Sidebar · Alerts nav entries", () => {
  it("brand nav carries Alerts → /brand/alerts with the unread badge", async () => {
    stubSession("BRAND");
    stubFetch(3);
    render(<SidebarContent />);

    const link = screen.getByRole("link", { name: /alerts/i });
    expect(link.getAttribute("href")).toBe("/brand/alerts");
    await waitFor(() =>
      expect(screen.getByLabelText("3 unread alerts")).toBeTruthy(),
    );
    // The brand workspace polls ONLY the brand endpoint.
    const alertUrls = fetchMock.mock.calls
      .map((c) => String(c[0]))
      .filter((u) => u.includes("/alerts?"));
    expect(alertUrls.every((u) => u.startsWith("/api/brand/alerts"))).toBe(true);
  });

  it("community nav carries Alerts → /community/alerts", async () => {
    stubSession("COMMUNITY");
    stubFetch(2);
    render(<SidebarContent />);

    const link = screen.getByRole("link", { name: /alerts/i });
    expect(link.getAttribute("href")).toBe("/community/alerts");
    await waitFor(() =>
      expect(screen.getByLabelText("2 unread alerts")).toBeTruthy(),
    );
    const alertUrls = fetchMock.mock.calls
      .map((c) => String(c[0]))
      .filter((u) => u.includes("/alerts?"));
    expect(
      alertUrls.every((u) => u.startsWith("/api/community/alerts")),
    ).toBe(true);
  });

  it("renders NO badge when there are zero unread alerts", async () => {
    stubSession("BRAND");
    stubFetch(0);
    render(<SidebarContent />);

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some((c) => String(c[0]).includes("/alerts?")),
      ).toBe(true),
    );
    expect(screen.queryByLabelText(/unread alerts/)).toBeNull();
  });
});
