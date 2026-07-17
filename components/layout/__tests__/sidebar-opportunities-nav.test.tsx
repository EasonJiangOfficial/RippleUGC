// @vitest-environment jsdom
/**
 * Sidebar · the Opportunities nav entry (community, opportunitiesEnabled gate).
 *
 * The community nav's Opportunities link (/community/opportunities) is gated by
 * the org's opportunitiesEnabled master toggle via filterOrgNavByFeatureFlags,
 * exactly like Roadmap/Alerts. Contract:
 *   - DEFAULT SHOWING while /api/community/settings is in flight (never
 *     flash-hide the item then reveal it).
 *   - opportunitiesEnabled:false → the Opportunities link disappears.
 *   - opportunitiesEnabled:true  → the Opportunities link is present.
 *   - The Creators link (Creator List) is ALWAYS present — it is NOT gated on
 *     opportunitiesEnabled.
 *
 * framer-motion is mocked with a CACHED per-tag proxy, matching the sibling
 * sidebar tests (uncached proxies remount subtrees per render → flake).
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
  usePathname: () => "/community/dashboard",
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

function stubCommunitySession() {
  mockUseSession.mockReturnValue({
    data: {
      user: {
        id: "org-1",
        role: "BRAND",
        orgType: "COMMUNITY",
        name: "Catalyst",
        email: "catalyst@example.com",
      },
    },
    status: "authenticated",
  });
}

function stubFetch(
  settings:
    | { roadmapEnabled?: boolean; alertsEnabled?: boolean; opportunitiesEnabled?: boolean }
    | "pending",
) {
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    const u = String(url);
    if (u.includes("/settings")) {
      if (settings === "pending") return new Promise(() => {});
      return Promise.resolve({ ok: true, json: () => Promise.resolve(settings) });
    }
    if (u.includes("/alerts?")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ alerts: [], unreadCount: 0, total: 0 }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

describe("Sidebar · community Opportunities nav entry", () => {
  it("shows Opportunities by default while /api/community/settings is in flight (no flash-hide)", async () => {
    stubCommunitySession();
    stubFetch("pending");
    render(<SidebarContent />);
    expect(
      screen.getByRole("link", { name: /opportunities/i }).getAttribute("href"),
    ).toBe("/community/opportunities");
  });

  it("HIDES the Opportunities link when opportunitiesEnabled resolves false", async () => {
    stubCommunitySession();
    stubFetch({
      roadmapEnabled: true,
      alertsEnabled: true,
      opportunitiesEnabled: false,
    });
    render(<SidebarContent />);
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /opportunities/i })).toBeNull(),
    );
    // Creator List (Creators) is NOT gated — always present.
    expect(
      screen.getByRole("link", { name: /creators/i }).getAttribute("href"),
    ).toBe("/community/creators");
  });

  it("KEEPS the Opportunities link when opportunitiesEnabled resolves true", async () => {
    stubCommunitySession();
    stubFetch({
      roadmapEnabled: true,
      alertsEnabled: true,
      opportunitiesEnabled: true,
    });
    render(<SidebarContent />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(
      screen.getByRole("link", { name: /opportunities/i }).getAttribute("href"),
    ).toBe("/community/opportunities");
  });

  it("Creator List (Creators) is present regardless of the flag — even when opportunitiesEnabled is false", async () => {
    stubCommunitySession();
    stubFetch({
      roadmapEnabled: true,
      alertsEnabled: true,
      opportunitiesEnabled: false,
    });
    render(<SidebarContent />);
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /opportunities/i })).toBeNull(),
    );
    expect(screen.getByRole("link", { name: /creators/i })).toBeTruthy();
  });
});
