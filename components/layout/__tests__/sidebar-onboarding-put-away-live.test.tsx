// @vitest-environment jsdom
/**
 * THE CREATOR SIDEBAR ROW GOES AWAY ON THE PRESS, NOT ON THE RELOAD.
 *
 * Owner, 2026-08-29: *"when I hit put onboarding away the nav bar item remains
 * until i reload the page fix that for editor and creator side"*.
 *
 * `components/layout/Sidebar.tsx` is a client component that FETCHES its own
 * roadmap through `useCreatorOnboardingRoadmap`, and the dismiss control lives
 * in `CreatorRoadmapPageBody` in a different subtree. Neither a client
 * navigation nor `router.refresh()` re-runs that fetch, so the Onboarding row
 * survived on the stale roadmap until a hard reload.
 *
 * ⚠️ REAL HOOK, REAL PATCH. `sidebar-onboarding-put-away.test.tsx` mocks the
 * roadmap hook, so it pins WHICH state hides the row but structurally cannot
 * see whether the state ever changes. Both components are rendered in ONE tree
 * and nothing between the press and the assertion remounts either of them.
 *
 * ⛳ WHAT IS OBSERVED MOVED BACK 2026-09-06, AND THE MECHANISM NEVER CHANGED.
 * On 2026-09-05 these cases were rewritten to watch the row SURVIVE the stamp
 * (owner: *"wheres onboarding in the nav bar"*). Owner, 2026-09-06, shown a
 * 100%-complete Onboarding page: *"You should be able to dismiss it. This page
 * should not stay there. Videos will always be in settings."* So the row goes
 * again — and the 09-05 lesson is kept as its own case rather than deleted: the
 * row must come back on its own for a creator whose roadmap RE-OPENED, and the
 * PAGE must never go blank, because `creatorOnboardingBounce` sends an
 * unfinished creator here on every navigation.
 *
 * Pins:
 *  1. the press hides the row LIVE (a fresh GET, no remount, no reload) and the
 *     page itself keeps rendering;
 *  2. a dismissed creator whose roadmap re-opened KEEPS the row;
 *  3. the Settings un-dismiss → the sidebar re-reads live and the row is back.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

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
    useReducedMotion: () => true,
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => "/roadmap",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), refresh: vi.fn() }),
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
// The card under the dismiss button does its own live-state rendering; this
// file is about the NAV ROW, so it is stubbed out to keep the tree small.
vi.mock("@/components/creator/CreatorOnboardingRoadmapCard", () => ({
  CreatorOnboardingRoadmapCard: () => <div data-testid="roadmap-card" />,
}));

import { SidebarContent } from "@/components/layout/Sidebar";
import { CreatorRoadmapPageBody } from "@/components/creator/CreatorRoadmapPageBody";

let serverDismissed = false;
/** Does the server's roadmap still have an outstanding step? See `roadmap()`. */
let serverFinished = true;
const patchBodies: unknown[] = [];

function roadmap(dismissed: boolean, finished = true) {
  const publish = { id: "publish", completed: finished };
  return {
    done: finished ? 4 : 3,
    total: 4,
    pct: finished ? 100 : 75,
    steps: [publish],
    navRules: {},
    trail: [],
    // The ONE field `creatorRoadmapHidden` reads besides the stamp. Non-null is
    // a re-opened roadmap — the creator `creatorOnboardingBounce` is throwing
    // back to /roadmap on every navigation.
    nextStep: finished ? null : publish,
    display: { celebrated: true, dismissed },
  };
}

const onboardingLink = () => screen.queryByRole("link", { name: /onboarding/i });

/** How many times the sidebar has READ the roadmap. A re-read is the mechanism. */
function roadmapReads(): number {
  const calls = (globalThis.fetch as unknown as { mock: { calls: [unknown, RequestInit?][] } })
    .mock.calls;
  return calls.filter(
    ([input, init]) =>
      init?.method !== "PATCH" && String(input).includes("/api/creator/onboarding-roadmap"),
  ).length;
}

beforeEach(() => {
  vi.clearAllMocks();
  serverDismissed = false;
  serverFinished = true;
  patchBodies.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const href = typeof input === "string" ? input : input.toString();
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as { roadmapDismissed?: boolean };
        patchBodies.push(body);
        if (body.roadmapDismissed !== undefined) serverDismissed = body.roadmapDismissed;
        return { ok: true, json: async () => ({}) };
      }
      if (href.includes("/api/creator/onboarding-roadmap")) {
        return { ok: true, json: async () => roadmap(serverDismissed, serverFinished) };
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
  mockUseSession.mockReturnValue({
    data: {
      user: { id: "creator-1", role: "CREATOR", name: "Max Creator", email: "max@example.com" },
    },
    status: "authenticated",
  });
});

describe("creator onboarding sidebar row — live, no reload", () => {
  it("the press hides the row live, and leaves the page standing", async () => {
    render(
      <>
        <SidebarContent />
        {/* The page body holds the SERVER-resolved roadmap, exactly as
            app/roadmap/page.tsx hands it over — complete and not yet put away,
            which is the only creator the button is ever offered to. */}
        <CreatorRoadmapPageBody roadmap={roadmap(false) as never} />
      </>,
    );
    await waitFor(() => expect(onboardingLink()).not.toBeNull());
    const before = roadmapReads();

    fireEvent.click(screen.getByTestId("roadmap-dismiss"));

    // ONE server write, and it is the display stamp — never a step, never a plan.
    await waitFor(() => expect(patchBodies).toEqual([{ roadmapDismissed: true }]));
    // The row goes on the PRESS (owner, 2026-08-29: *"the nav bar item remains
    // until i reload the page"*), and it goes because the sidebar RE-READ the
    // server — not because anything hid it locally.
    await waitFor(() => expect(onboardingLink()).toBeNull());
    expect(roadmapReads()).toBeGreaterThan(before);
    // ⛔ AND THE PAGE IS NOT BLANK. A hide-the-page rule served a real
    // MANUAL/MAX account 106 characters of empty `<main>` on 2026-09-05; the
    // Settings -> Setup Guide -> "Watch videos" door points straight at this.
    expect(screen.getByTestId("roadmap-card")).toBeInTheDocument();
  });

  it("a dismissed creator whose roadmap RE-OPENED keeps the row", async () => {
    // ⛳ THE 2026-09-05 LESSON, KEPT. Dismiss at 100%, then disconnect every
    // account: `nextStep` is non-null again, so `creatorOnboardingBounce` sends
    // this creator to /roadmap on every navigation. Hiding the row on the stamp
    // ALONE would leave them bounced to a page with no entry point in their own
    // nav. `creatorRoadmapHidden` ANDs the stamp with a finished roadmap, so the
    // row returns from live data with nothing to unset.
    serverDismissed = true;
    serverFinished = false;
    render(<SidebarContent />);
    await waitFor(() => expect(roadmapReads()).toBeGreaterThan(0));
    expect(onboardingLink()).not.toBeNull();
  });

  it("an un-dismiss re-reads live and brings the row back", async () => {
    serverDismissed = true;
    render(<SidebarContent />);
    // Put away AND finished — so it is gone to begin with.
    await waitFor(() => expect(roadmapReads()).toBeGreaterThan(0));
    await waitFor(() => expect(onboardingLink()).toBeNull());
    const before = roadmapReads();

    // What the Settings "Bring back" button does once its PATCH is accepted.
    serverDismissed = false;
    const { notifyOnboardingDisplayChanged } = await import(
      "@/lib/onboarding/display-sync"
    );
    notifyOnboardingDisplayChanged();

    await waitFor(() => expect(roadmapReads()).toBeGreaterThan(before));
    await waitFor(() => expect(onboardingLink()).not.toBeNull());
  });
});
