// @vitest-environment jsdom
/**
 * PUTTING ONBOARDING AWAY HIDES THE NAV ROW — AND UNLOCKS NOTHING.
 *
 * ⛳ MOVED 2026-09-06, and the assertion it replaces is the ruling. This file
 * demanded that dismissal KEPT the Onboarding row (owner, 2026-09-05: *"wheres
 * onboarding in the nav bar"*). Owner, 2026-09-06, shown a 100%-complete
 * Onboarding page: *"You should be able to dismiss it. This page should not
 * stay there. Videos will always be in settings."*
 *
 * ⚠️ THE 09-05 SENTENCE IS NOT DISCARDED, IT IS NARROWED — and the narrowing is
 * the second case below. `creatorRoadmapHidden` ANDs the stamp with a FINISHED
 * roadmap, so the row is hidden only from a creator who has nothing outstanding.
 * A dismissed creator whose roadmap re-opened (dismiss at 100%, then disconnect
 * every account) gets the row back from live data, because
 * `creatorOnboardingBounce` is sending them to /roadmap on every navigation and
 * a bounce destination with no entry point in the nav is the 2026-08-31
 * blank-page ping-pong wearing a different hat.
 *
 * ⛳ AND THE PAGE ITSELF IS NEVER HIDDEN. Only the ROW. `/roadmap` still renders
 * for a dismissed creator, which is what makes Settings -> Setup Guide ->
 * "Watch videos" — the owner's third sentence — a door and not a blank page.
 *
 * ⚠️ THE PROPERTY THAT MATTERS IS THE LAST TEST, AND IT HAS NEVER MOVED.
 * Dismissal is a DISPLAY preference read off `display.dismissed`, never
 * progress. The roadmap's locks come from live predicates — accounts actually
 * connected, a deal actually existing — and a creator who puts the checklist
 * away keeps every one of them. If hiding the entry ever started unlocking
 * rows, a "hide this" button would have become a way to skip setup.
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
 * A roadmap whose "publish" step is still undone, so there is a real live lock
 * in play. `dismissed` only changes the display stamp; `finished` decides
 * `nextStep`, the other half of `creatorRoadmapHidden`.
 *
 * ⚠️ `nextStep: null` with an incomplete step is not a contradiction here — the
 * builder excludes an OPTIONAL step from `nextStep` — and it is the shape that
 * keeps the lock and the hide independent, which is what the last case needs.
 */
function roadmapWith(dismissed: boolean, finished = true) {
  const publish = { id: "publish", completed: false };
  return {
    roadmap: {
      done: 3,
      total: 4,
      pct: 75,
      steps: [publish],
      navRules: { "/analytics": "publish" },
      trail: [],
      nextStep: finished ? null : publish,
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

  it("REMOVES the Onboarding entry once a finished creator puts it away", () => {
    // *"You should be able to dismiss it. This page should not stay there."*
    mockRoadmap.mockReturnValue(roadmapWith(true));
    render(<SidebarContent />);
    expect(screen.queryByRole("link", { name: /onboarding/i })).toBeNull();
  });

  it("KEEPS the entry for a dismissed creator whose roadmap RE-OPENED", () => {
    // The stamp survives; `nextStep` came back. `creatorOnboardingBounce` will
    // send this creator to /roadmap on every navigation, so the row has to be
    // there — hiding on the bare stamp is the bug this AND closes.
    mockRoadmap.mockReturnValue(roadmapWith(true, false));
    render(<SidebarContent />);
    expect(screen.getByRole("link", { name: /onboarding/i })).toBeTruthy();
  });

  it("KEEPS the entry while the roadmap has not loaded (fails OPEN)", () => {
    // A null roadmap is an unresolved read, not a dismissal. Hiding a
    // destination on one would flash the row away on every cold navigation.
    mockRoadmap.mockReturnValue({ roadmap: null, loading: true, reload: vi.fn() });
    render(<SidebarContent />);
    expect(screen.getByRole("link", { name: /onboarding/i })).toBeTruthy();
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
