// @vitest-environment jsdom
/**
 * PUTTING ONBOARDING AWAY HIDES ITS NAV ENTRY — AND NOTHING ELSE.
 *
 * Owner, 2026-08-28: *"there should be a button to basically dismiss
 * onboarding or something That gets rid of the page"*. The page itself was
 * handled in `d9e478f14`; the sidebar entry is the other half of "the page"
 * going away, and it lives in a file that change could not touch.
 *
 * ⚠️ THE PROPERTY THAT MATTERS IS THE SECOND TEST, NOT THE FIRST. Dismissal is
 * a DISPLAY preference read off `display.dismissed`, never progress. The
 * roadmap's locks come from live predicates — accounts actually connected, a
 * deal actually existing — and a creator who puts the checklist away keeps
 * every one of them. If hiding the entry ever started unlocking rows, a
 * "hide this" button would have become a way to skip setup.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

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
    success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn(),
  }),
}));
vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => ({ impersonating: false, name: null, image: null }),
}));
vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => ({ impersonating: false, target: null, loading: false }),
}));

const mockRoadmap = vi.hoisted(() => vi.fn());
vi.mock("@/components/creator/useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: () => mockRoadmap(),
}));

/**
 * A FINISHED roadmap whose "publish" step is still undone, so there is a real
 * live lock in play. `dismissed` only changes the display stamp.
 */
function roadmapWith(dismissed: boolean) {
  return {
    roadmap: {
      done: 3,
      total: 4,
      pct: 75,
      steps: [{ id: "publish", completed: false }],
      navRules: { "/analytics": "publish" },
      trail: [],
      nextStep: null,
      display: { dismissed },
    },
    loading: false,
    reload: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })),
  );
  mockUseSession.mockReturnValue({
    data: {
      user: { id: "creator-1", role: "CREATOR", name: "Max Creator", email: "max@example.com" },
    },
    status: "authenticated",
  });
});

describe("onboarding put away", () => {
  it("shows the Onboarding entry while it has not been put away", () => {
    mockRoadmap.mockReturnValue(roadmapWith(false));
    render(<SidebarContent />);
    expect(screen.getByRole("link", { name: /onboarding/i })).toBeTruthy();
  });

  it("hides the Onboarding entry once the creator puts it away", () => {
    mockRoadmap.mockReturnValue(roadmapWith(true));
    render(<SidebarContent />);
    expect(screen.queryByRole("link", { name: /onboarding/i })).toBeNull();
  });

  it("⛔ putting it away unlocks NOTHING — the live locks still apply", () => {
    // Analytics is locked on the undone "publish" step in both fixtures. If
    // dismissal ever leaked into gating, this row would come unlocked and a
    // display preference would have become a way to skip setup.
    mockRoadmap.mockReturnValue(roadmapWith(false));
    const { unmount } = render(<SidebarContent />);
    const lockedBefore = screen.getByRole("link", { name: /analytics/i }).getAttribute("aria-disabled");
    unmount();

    mockRoadmap.mockReturnValue(roadmapWith(true));
    render(<SidebarContent />);
    const lockedAfter = screen.getByRole("link", { name: /analytics/i }).getAttribute("aria-disabled");

    expect(lockedAfter).toBe(lockedBefore);
  });
});
