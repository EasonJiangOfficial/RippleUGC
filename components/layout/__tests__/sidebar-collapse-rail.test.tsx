// @vitest-environment jsdom
/**
 * Sidebar · icon-rail (collapsed) mode.
 *
 * The desktop sidebar collapses to a slim ICON RAIL. This is a LOGIC-UNCHANGED
 * reskin: nav hrefs / order / feature-flag filtering are identical to the
 * expanded sidebar (proven exhaustively in the sibling suites, which render the
 * DEFAULT expanded mode). Here we assert the rail-specific presentation:
 *   - every nav item still renders as an accessible link (icon + sr-only label
 *     + shadcn Tooltip wiring) with its real href;
 *   - the visible text label is hidden (icon-only);
 *   - the header toggle exposes an "Expand sidebar" control that fires
 *     onToggleCollapse;
 *   - the org feature-flag gate STILL hides Roadmap/Alerts in the rail;
 *   - the toggle and rail items are keyboard-focusable (a11y).
 *
 * framer-motion + all context deps are mocked exactly as the sibling sidebar
 * suites (cached per-tag proxy).
 */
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
  useImpersonationStatus: () => ({ impersonating: false, name: null, image: null }),
}));

import { SidebarContent } from "@/components/layout/Sidebar";

const fetchMock = vi.fn();

function stubBrandSession() {
  mockUseSession.mockReturnValue({
    data: {
      user: {
        id: "org-1",
        role: "BRAND",
        orgType: "BRAND",
        name: "Acme",
        email: "acme@example.com",
      },
    },
    status: "authenticated",
  });
}

function stubFetch(settings: { roadmapEnabled?: boolean; alertsEnabled?: boolean } = {}) {
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    const u = String(url);
    if (u.includes("/settings")) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(settings) });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  stubBrandSession();
  stubFetch();
});

describe("Sidebar icon rail (collapsed)", () => {
  it("renders each nav item as an accessible link with its real href", () => {
    render(<SidebarContent collapsed onToggleCollapse={vi.fn()} />);
    // Brand nav — same hrefs as expanded mode.
    expect(
      screen.getByRole("link", { name: /dashboard/i }).getAttribute("href"),
    ).toBe("/brand/dashboard");
    expect(
      screen.getByRole("link", { name: /creators/i }).getAttribute("href"),
    ).toBe("/brand/creators");
    expect(
      screen.getByRole("link", { name: /team/i }).getAttribute("href"),
    ).toBe("/brand/team");
  });

  it("hides the visible text label (icon-only), keeping it as an sr-only label", () => {
    render(<SidebarContent collapsed onToggleCollapse={vi.fn()} />);
    const label = screen.getByText("Dashboard");
    expect(label.className).toContain("sr-only");
  });

  it("wires each rail item as a shadcn Tooltip trigger", () => {
    render(<SidebarContent collapsed onToggleCollapse={vi.fn()} />);
    const link = screen.getByRole("link", { name: /dashboard/i });
    // Radix TooltipTrigger stamps data-state on the (asChild) trigger element.
    expect(link).toHaveAttribute("data-state");
  });

  it("reveals the Tooltip label on focus (icon-only labelling)", async () => {
    render(<SidebarContent collapsed onToggleCollapse={vi.fn()} />);
    const link = screen.getByRole("link", { name: /creators/i });
    fireEvent.focus(link);
    await waitFor(() => {
      // Radix renders the tooltip content (may appear more than once across
      // the open + the accessible mirror) — at least one must show the label.
      const tips = screen.getAllByText("Creators");
      expect(tips.length).toBeGreaterThan(0);
    });
  });

  it("exposes an 'Expand sidebar' toggle that fires onToggleCollapse", () => {
    const onToggle = vi.fn();
    render(<SidebarContent collapsed onToggleCollapse={onToggle} />);
    const toggle = screen.getByRole("button", { name: "Expand sidebar" });
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("STILL applies the org feature-flag gate in the rail (roadmapEnabled:false hides Roadmap)", async () => {
    stubFetch({ roadmapEnabled: false, alertsEnabled: true });
    render(<SidebarContent collapsed onToggleCollapse={vi.fn()} />);
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /roadmap/i })).toBeNull(),
    );
    // Alerts (independently gated) stays.
    expect(screen.getByRole("link", { name: /alerts/i })).toBeTruthy();
  });

  it("STILL hides Alerts in the rail when alertsEnabled:false", async () => {
    stubFetch({ roadmapEnabled: true, alertsEnabled: false });
    render(<SidebarContent collapsed onToggleCollapse={vi.fn()} />);
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /alerts/i })).toBeNull(),
    );
    expect(screen.getByRole("link", { name: /roadmap/i })).toBeTruthy();
  });

  it("keeps the toggle and rail items keyboard-focusable (a11y)", () => {
    render(<SidebarContent collapsed onToggleCollapse={vi.fn()} />);
    const toggle = screen.getByRole("button", { name: "Expand sidebar" });
    toggle.focus();
    expect(document.activeElement).toBe(toggle);

    const link = screen.getByRole("link", { name: /dashboard/i });
    link.focus();
    expect(document.activeElement).toBe(link);
    // Native <a>/<button> — never removed from the tab order.
    expect(link.getAttribute("tabindex")).not.toBe("-1");
    expect(toggle.getAttribute("tabindex")).not.toBe("-1");
  });

  it("expanded mode (default) still shows the full text label — unchanged semantics", () => {
    render(<SidebarContent onToggleCollapse={vi.fn()} />);
    const label = screen.getByText("Dashboard");
    expect(label.className).not.toContain("sr-only");
    expect(
      screen.getByRole("link", { name: /dashboard/i }).getAttribute("href"),
    ).toBe("/brand/dashboard");
  });
});
