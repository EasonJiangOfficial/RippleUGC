// @vitest-environment jsdom
/**
 * WorkspaceSidebar icon-rail (collapsed) + WorkspaceShell mobile Sheet drawer.
 *
 * Same LOGIC-UNCHANGED reskin contract as the creator sidebar: the rail keeps
 * every nav item as an accessible icon+tooltip link with its real href, and the
 * mobile drawer (now a shadcn Sheet) opens/closes exposing the IDENTICAL nav
 * entries. Money-safety (no plan/earnings fetch) is unchanged and guarded by the
 * sibling workspace-sidebar-nav suite.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { LayoutDashboard, Flame } from "lucide-react";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, layoutId, ...rest } =
            props;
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

let mockPathname = "/va";
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

const mockUseSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({
  useSession: () => mockUseSession(),
  signOut: vi.fn(),
}));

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
// Stub the notification inbox — WorkspaceShell renders it twice; its internals
// are irrelevant here and pull unrelated deps.
vi.mock("@/components/notifications/NotificationInbox", () => ({
  NotificationInbox: () => null,
}));

import {
  WorkspaceSidebarContent,
  type WorkspaceNavItem,
} from "@/components/layout/WorkspaceSidebar";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";

const VA_NAV: readonly WorkspaceNavItem[] = [
  { name: "Dashboard", href: "/va", icon: LayoutDashboard },
  { name: "Warmup", href: "/va/warmup", icon: Flame },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockPathname = "/va";
  window.localStorage.clear();
  mockUseSession.mockReturnValue({
    data: { user: { id: "staff-1", name: "Sam VA", email: "sam@studio.test", image: null } },
    status: "authenticated",
  });
});

describe("WorkspaceSidebar icon rail (collapsed)", () => {
  it("renders each nav item as an accessible link with its real href", () => {
    render(
      <WorkspaceSidebarContent
        roleLabel="VA"
        homeHref="/va"
        navItems={VA_NAV}
        collapsed
        onToggleCollapse={vi.fn()}
      />,
    );
    expect(screen.getByRole("link", { name: /dashboard/i }).getAttribute("href")).toBe("/va");
    expect(screen.getByRole("link", { name: /warmup/i }).getAttribute("href")).toBe("/va/warmup");
  });

  it("hides the role badge + visible label in the rail (icon-only)", () => {
    render(
      <WorkspaceSidebarContent
        roleLabel="VA"
        homeHref="/va"
        navItems={VA_NAV}
        collapsed
        onToggleCollapse={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("workspace-role-badge")).toBeNull();
    expect(screen.getByText("Dashboard").className).toContain("sr-only");
  });

  it("wires rail items as shadcn Tooltip triggers and reveals the label on focus", async () => {
    render(
      <WorkspaceSidebarContent
        roleLabel="VA"
        homeHref="/va"
        navItems={VA_NAV}
        collapsed
        onToggleCollapse={vi.fn()}
      />,
    );
    const link = screen.getByRole("link", { name: /warmup/i });
    expect(link).toHaveAttribute("data-state");
    fireEvent.focus(link);
    await waitFor(() => expect(screen.getAllByText("Warmup").length).toBeGreaterThan(0));
  });

  it("exposes an 'Expand sidebar' toggle that fires onToggleCollapse; items stay focusable", () => {
    const onToggle = vi.fn();
    render(
      <WorkspaceSidebarContent
        roleLabel="VA"
        homeHref="/va"
        navItems={VA_NAV}
        collapsed
        onToggleCollapse={onToggle}
      />,
    );
    const toggle = screen.getByRole("button", { name: "Expand sidebar" });
    toggle.focus();
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);

    const link = screen.getByRole("link", { name: /warmup/i });
    link.focus();
    expect(document.activeElement).toBe(link);
  });

  it("expanded mode (default) keeps the role badge + full labels", () => {
    render(
      <WorkspaceSidebarContent roleLabel="VA" homeHref="/va" navItems={VA_NAV} />,
    );
    expect(screen.getByTestId("workspace-role-badge").textContent).toBe("VA");
    expect(screen.getByText("Dashboard").className).not.toContain("sr-only");
  });
});

describe("WorkspaceShell mobile Sheet drawer", () => {
  it("opens the Sheet on the hamburger and shows the identical nav entries", async () => {
    render(
      <WorkspaceShell roleLabel="VA" homeHref="/va" navItems={VA_NAV}>
        <div>content</div>
      </WorkspaceShell>,
    );
    // Closed initially — no dialog.
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));

    const dialog = await screen.findByRole("dialog");
    const inDrawer = within(dialog);
    expect(inDrawer.getByRole("link", { name: /dashboard/i }).getAttribute("href")).toBe("/va");
    expect(inDrawer.getByRole("link", { name: /warmup/i }).getAttribute("href")).toBe("/va/warmup");
  });

  it("closes the Sheet via its Close control", async () => {
    render(
      <WorkspaceShell roleLabel="VA" homeHref="/va" navItems={VA_NAV}>
        <div>content</div>
      </WorkspaceShell>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    const dialog = await screen.findByRole("dialog");

    fireEvent.click(within(dialog).getByRole("button", { name: /close/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("closes the Sheet when a nav entry is clicked (onNavigate)", async () => {
    render(
      <WorkspaceShell roleLabel="VA" homeHref="/va" navItems={VA_NAV}>
        <div>content</div>
      </WorkspaceShell>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("link", { name: /warmup/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
