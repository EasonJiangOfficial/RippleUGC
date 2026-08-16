// @vitest-environment jsdom
/**
 * Sidebar · Billing lives in the account dropdown.
 *
 * `/billing` is a real page (plan, billed amount, yearly↔monthly, portal).
 * Checkout already refuses a downgrade with `nextHref: "/billing"`, and
 * Settings' Plan card used to POST the Stripe portal with no in-app path.
 * The account menu had Settings and Support and no Billing — so a customer
 * who needed the page had nowhere to click.
 *
 * Mock set is lifted from `sidebar-support-menu.test.tsx` — the same dropdown.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import { SidebarContent } from "@/components/layout/Sidebar";
import { PLAN_BILLING_HREF } from "@/lib/plan/refusal-action";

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

describe("Sidebar · Billing lives in the account dropdown", () => {
  it("renders a Billing link to /billing once the name is clicked", () => {
    render(<SidebarContent />);

    expect(screen.queryByRole("link", { name: "Billing" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "User menu" }));

    const link = screen.getByRole("link", { name: "Billing" });
    expect(link.getAttribute("href")).toBe(PLAN_BILLING_HREF);
    expect(link.getAttribute("href")).toBe("/billing");
  });

  it("matches the existing Settings item: same element, classes and placement", () => {
    render(<SidebarContent />);
    fireEvent.click(screen.getByRole("button", { name: "User menu" }));

    const settings = screen.getByRole("link", { name: /settings/i });
    const billing = screen.getByRole("link", { name: "Billing" });

    expect(billing.className).toBe(settings.className);
    expect(billing.tagName).toBe(settings.tagName);

    expect(
      settings.compareDocumentPosition(billing) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
