// @vitest-environment jsdom
/**
 * Sidebar · the Support entry in the account dropdown.
 *
 * Owner, 2026-08-15: *"in the menu that pops up if someone clicks the name in
 * the nav bar should be a support page with faqs on what to do"*. The menu is
 * the ONLY entry point to /support, so if this item stops rendering the page is
 * unreachable and nothing else in the suite would notice.
 *
 * Mock set is lifted from `sidebar-referrals-menu.test.tsx` — the same dropdown,
 * the same module graph.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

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

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })),
  );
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
});

describe("Sidebar · Support lives in the account dropdown", () => {
  it("renders a Support link to /support once the name is clicked", () => {
    render(<SidebarContent />);

    // Closed menu: nothing yet — this is a dropdown item, not a nav item.
    expect(screen.queryByRole("link", { name: "Support" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "User menu" }));

    const link = screen.getByRole("link", { name: "Support" });
    expect(link.getAttribute("href")).toBe("/support");
  });

  it("matches the existing Settings item: same element, classes and placement", () => {
    render(<SidebarContent />);
    fireEvent.click(screen.getByRole("button", { name: "User menu" }));

    const settings = screen.getByRole("link", { name: /settings/i });
    const support = screen.getByRole("link", { name: "Support" });

    // The menu is EXTENDED, not restyled — an item that drifts from its
    // siblings is the defect this asserts against.
    expect(support.className).toBe(settings.className);
    expect(support.tagName).toBe(settings.tagName);

    // Sits directly after Settings, and above Log Out.
    expect(
      settings.compareDocumentPosition(support) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const logOut = screen.getByRole("button", { name: /log out/i });
    expect(
      support.compareDocumentPosition(logOut) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
