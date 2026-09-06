// @vitest-environment jsdom
/**
 * PUTTING ONBOARDING AWAY HIDES NOTHING IN THE NAV — AND UNLOCKS NOTHING.
 *
 * ⛳ MOVED 2026-09-05, and the assertion it replaces is the ruling. This file
 * used to demand that dismissal REMOVED the Onboarding row (owner, 2026-08-28:
 * *"there should be a button to basically dismiss onboarding or something That
 * gets rid of the page"*). Owner, shown the Max account's sidebar with no such
 * row: *"wheres onboarding in the nav bar"*, against his own V2 ruling of
 * 2026-09-04: *"everyone should get the onboarding roadmap page, people who are
 * already onboarded too"*.
 *
 * The 08-28 sentence was said about a CHECKLIST a finished creator had no
 * further use for. The roadmap carries the lesson videos in its own step rows
 * now (owner, 2026-09-05: *"cancel this course thing, revert it to the video in
 * the onbaridng"* — the /roadmap/course page this line once named is deleted),
 * so the row stays for everybody.
 *
 * ⚠️ AND PUT-AWAY HAS NO OTHER JOB. This header said it "keeps its other job,
 * hiding the dashboard card", and that sentence was never true: the dashboard
 * card has always self-hidden at `done >= total` from the live predicates
 * (`CreatorOnboardingRoadmapCard`), and dismissal is only offered once the
 * roadmap is complete, so by the time the stamp can exist that card has already
 * gone. With the row and the /roadmap redirect both retired by the 2026-09-04
 * ruling, the stamp changed nothing a creator could see — which is why the
 * "Put onboarding away" button went with them on 2026-09-05. The COLUMN, and
 * Settings -> Setup Guide -> "Bring back", are untouched.
 *
 * ⚠️ THE PROPERTY THAT MATTERS IS THE LAST TEST, AND IT DID NOT MOVE.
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

  it("KEEPS the Onboarding entry once the creator puts it away", () => {
    // *"wheres onboarding in the nav bar"* — the row a finished creator needs
    // to re-open the course is exactly the row put-away used to delete.
    mockRoadmap.mockReturnValue(roadmapWith(true));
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
