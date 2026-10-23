// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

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

const fetchMock = vi.fn((_url: RequestInfo | URL) =>
  Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  mockUseSession.mockReturnValue({
    data: {
      user: {
        id: "admin-creator",
        role: "CREATOR",
        adminRole: "ADMIN",
        name: "Admin Creator",
        email: "admin@example.com",
      },
    },
    status: "authenticated",
  });
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    if (String(url).includes("/api/user/plan")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            plan: "ADMIN",
            trialUser: false,
            trial: { isTrialing: false, trialExpired: false, daysLeft: 0 },
          }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
});

describe("Sidebar · admin + profile footer", () => {
  it("renders Admin nav and the account menu together", () => {
    render(<SidebarContent />);
    expect(screen.getByRole("link", { name: "Admin" }).getAttribute("href")).toBe("/admin");
    expect(screen.getByRole("button", { name: "User menu" })).toBeTruthy();
  });

  it("opens subscription/settings from the account menu", async () => {
    render(<SidebarContent />);
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/user/plan"))).toBe(true),
    );
    fireEvent.click(screen.getByRole("button", { name: "User menu" }));
    expect(screen.getByRole("link", { name: /settings/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /manage subscription/i })).toBeTruthy();
  });

  it("uses a scrollable nav region so the footer is not covered", () => {
    render(<SidebarContent />);
    const nav = screen.getByTestId("sidebar-nav");
    expect(nav.className).toMatch(/overflow-y-auto/);
    expect(nav.className).toMatch(/min-h-0/);
  });
});

/**
 * M7 (role-visibility audit, 2026-08-28). The Admin row was gated on
 * `adminRole === "ADMIN"` alone, which a SCOPED admin NEVER holds — there is
 * deliberately no UserRole member for one, "is a scoped admin" is
 * `adminCapabilities` being non-empty (lib/admin/surfaces.ts). So the partner
 * accounts the owner asked for on 2026-08-26 had no in-app link to /admin at
 * all and had to know the URL.
 */
describe("Sidebar · the Admin row and SCOPED admins", () => {
  function stubUser(user: Record<string, unknown>) {
    mockUseSession.mockReturnValue({
      data: {
        user: {
          id: "u1",
          role: "CREATOR",
          name: "Partner",
          email: "partner@example.com",
          ...user,
        },
      },
      status: "authenticated",
    });
  }

  it("a scoped partner admin gets the Admin row", () => {
    stubUser({
      adminRole: "USER",
      adminCapabilities: ["page:boosted-accounts"],
    });
    render(<SidebarContent />);
    expect(screen.getByRole("link", { name: "Admin" }).getAttribute("href")).toBe(
      "/admin",
    );
  });

  it("a legacy capability string counts too — the same aliases the wall uses", () => {
    stubUser({ adminRole: "USER", adminCapabilities: ["BOOSTED_CAMPAIGNS"] });
    render(<SidebarContent />);
    expect(screen.getByRole("link", { name: "Admin" })).toBeTruthy();
  });

  it("LOAD-BEARING NEGATIVE: an ordinary creator gets no Admin row", () => {
    stubUser({ adminRole: "USER", adminCapabilities: [] });
    render(<SidebarContent />);
    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
  });

  it("an unrecognised grant string grants nothing — sanitiser, not truthiness", () => {
    stubUser({ adminRole: "USER", adminCapabilities: ["not-a-real-grant"] });
    render(<SidebarContent />);
    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
  });
});
