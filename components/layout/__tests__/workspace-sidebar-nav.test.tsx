// @vitest-environment jsdom
/**
 * WorkspaceSidebar (editor + VA shell) tests.
 *
 * Guards the two things that MUST hold for the org-staff workspaces:
 *   1. Chrome parity — the Ripple logo, a role-indicator pill, and the
 *      role-scoped nav all render inside the shared shell.
 *   2. MONEY-SAFETY — the staff sidebar renders NO earnings/pay surface and
 *      fetches nothing plan-related. If a future change wires the creator
 *      SidebarContent (Finances / plan / upgrade / /api/user/plan) into the
 *      staff shell, these tests fail loudly.
 *
 * framer-motion is mocked with a CACHED per-tag proxy (uncached proxies remount
 * subtrees per render — a known flake source).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { LayoutDashboard, Flame } from "lucide-react";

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

let mockPathname = "/editor";
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

const mockSignOut = vi.hoisted(() => vi.fn());
const mockUseSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({
  useSession: () => mockUseSession(),
  signOut: (...args: unknown[]) => mockSignOut(...args),
}));

vi.mock("@/lib/theme-context", () => ({
  useTheme: () => ({ theme: "dark", toggle: vi.fn() }),
}));

import {
  WorkspaceSidebarContent,
  type WorkspaceNavItem,
} from "@/components/layout/WorkspaceSidebar";

const EDITOR_NAV: readonly WorkspaceNavItem[] = [
  { name: "Dashboard", href: "/editor", icon: LayoutDashboard },
];
const VA_NAV: readonly WorkspaceNavItem[] = [
  { name: "Dashboard", href: "/va", icon: LayoutDashboard },
  { name: "Warmup", href: "/va/warmup", icon: Flame },
];

// Substrings that money/earnings/plan chrome would introduce. Names/emails in
// these tests deliberately avoid every one of them so a hit is a REAL leak.
const FORBIDDEN =
  /(finance|earning|payout|payment|revenue|\bpay\b|\bplan\b|upgrade|subscription|billing|invoice|stripe|\$)/i;

const fetchMock = vi.fn(() =>
  Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
);

function stubStaffSession() {
  mockUseSession.mockReturnValue({
    data: {
      user: {
        id: "staff-1",
        name: "Sam Editor",
        email: "sam@studio.test",
        image: null,
      },
    },
    status: "authenticated",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPathname = "/editor";
  vi.stubGlobal("fetch", fetchMock);
  stubStaffSession();
});

describe("WorkspaceSidebar · editor chrome", () => {
  it("renders the Ripple logo, an 'Editor' role pill, and the Dashboard nav", () => {
    render(
      <WorkspaceSidebarContent
        roleLabel="Editor"
        homeHref="/editor"
        navItems={EDITOR_NAV}
      />,
    );

    // Ripple logo (both theme variants) — the shared shell brand.
    expect(screen.getAllByAltText("RippleUGC logo").length).toBe(2);

    // Role indicator pill.
    const badge = screen.getByTestId("workspace-role-badge");
    expect(badge.textContent).toBe("Editor");

    // Nav item → /editor.
    const dash = screen.getByRole("link", { name: /dashboard/i });
    expect(dash.getAttribute("href")).toBe("/editor");
  });

  it("shows NO money/earnings/plan surface and fetches nothing", () => {
    const { container } = render(
      <WorkspaceSidebarContent
        roleLabel="Editor"
        homeHref="/editor"
        navItems={EDITOR_NAV}
      />,
    );

    expect(container.textContent ?? "").not.toMatch(FORBIDDEN);
    // No Finances / Payments links leaked into the staff nav.
    expect(container.querySelector('a[href*="finance"]')).toBeNull();
    expect(container.querySelector('a[href*="payment"]')).toBeNull();
    expect(container.querySelector('a[href="/pricing"]')).toBeNull();
    // The staff sidebar must NOT call /api/user/plan (or anything) on mount —
    // the creator sidebar does; staff earnings must never be fetched here.
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("WorkspaceSidebar · VA chrome", () => {
  beforeEach(() => {
    mockPathname = "/va";
  });

  it("renders a 'VA' role pill and BOTH VA nav items with correct hrefs", () => {
    render(
      <WorkspaceSidebarContent
        roleLabel="VA"
        homeHref="/va"
        navItems={VA_NAV}
      />,
    );

    expect(screen.getByTestId("workspace-role-badge").textContent).toBe("VA");
    expect(
      screen.getByRole("link", { name: /dashboard/i }).getAttribute("href"),
    ).toBe("/va");
    expect(
      screen.getByRole("link", { name: /warmup/i }).getAttribute("href"),
    ).toBe("/va/warmup");
  });

  it("marks ONLY the warmup item active on /va/warmup (home matches exactly)", () => {
    mockPathname = "/va/warmup";
    render(
      <WorkspaceSidebarContent
        roleLabel="VA"
        homeHref="/va"
        navItems={VA_NAV}
      />,
    );

    // A naive startsWith("/va") home match would light up BOTH — assert the
    // home item is NOT active while the deeper route is.
    expect(
      screen.getByRole("link", { name: /warmup/i }).getAttribute("aria-current"),
    ).toBe("page");
    expect(
      screen.getByRole("link", { name: /dashboard/i }).getAttribute("aria-current"),
    ).toBeNull();
  });

  it("marks ONLY the home item active on /va", () => {
    mockPathname = "/va";
    render(
      <WorkspaceSidebarContent
        roleLabel="VA"
        homeHref="/va"
        navItems={VA_NAV}
      />,
    );

    expect(
      screen.getByRole("link", { name: /dashboard/i }).getAttribute("aria-current"),
    ).toBe("page");
    expect(
      screen.getByRole("link", { name: /warmup/i }).getAttribute("aria-current"),
    ).toBeNull();
  });
});

describe("WorkspaceSidebar · profile menu", () => {
  it("signs out to /login (preserving the workspace's sign-out target)", () => {
    render(
      <WorkspaceSidebarContent
        roleLabel="Editor"
        homeHref="/editor"
        navItems={EDITOR_NAV}
      />,
    );

    // Menu is closed initially — sign out is not reachable yet.
    expect(screen.queryByRole("button", { name: /sign out/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "User menu" }));
    fireEvent.click(screen.getByRole("button", { name: /sign out/i }));

    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockSignOut).toHaveBeenCalledWith({ callbackUrl: "/login" });
  });

  it("shows the staff identity (name + email), never a plan/upgrade CTA", () => {
    render(
      <WorkspaceSidebarContent
        roleLabel="Editor"
        homeHref="/editor"
        navItems={EDITOR_NAV}
      />,
    );

    expect(screen.getByText("Sam Editor")).toBeTruthy();
    expect(screen.getByText("sam@studio.test")).toBeTruthy();
    // Even with the profile menu OPEN there is no upgrade / manage-subscription.
    fireEvent.click(screen.getByRole("button", { name: "User menu" }));
    expect(screen.queryByText(/upgrade/i)).toBeNull();
    expect(screen.queryByText(/subscription/i)).toBeNull();
    expect(screen.queryByText(/manage subscription/i)).toBeNull();
  });
});
