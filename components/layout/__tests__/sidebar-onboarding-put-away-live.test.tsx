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
 * ⛳ WHAT IS OBSERVED MOVED 2026-09-05; THE MECHANISM DID NOT. The row used to
 * DISAPPEAR on the press, and that is what these cases watched. Owner, shown
 * the Max account's sidebar: *"wheres onboarding in the nav bar"*, against his
 * V2 ruling *"everyone should get the onboarding roadmap page, people who are
 * already onboarded too"* — so put-away no longer hides the row at all.
 *
 * ⛳ AND THE PRESS ITSELF WENT LATER THE SAME DAY. Two of these cases clicked
 * `roadmap-dismiss` on /roadmap. With the row and the /roadmap redirect both
 * retired by the ruling above, and the dashboard card never having read the
 * stamp, the only thing that button still did was hand a put-away creator a
 * BLANK /roadmap — so it was retired and the page is always the roadmap. See
 * `CreatorRoadmapPageBody`'s docblock. Its writer moved: the one caller of
 * `notifyOnboardingDisplayChanged` for this stamp is now Settings -> Setup
 * Guide -> "Bring back".
 *
 * The live re-read is still exactly as load-bearing, because the sidebar's
 * roadmap is what every OTHER row's padlock is computed from. So these cases
 * watch the RE-READ (a fresh GET, no remount, no reload) and assert the
 * Onboarding row survives it, which is the pair of facts the 08-29 sentence and
 * the 09-05 rulings ask for together.
 *
 * Pins:
 *  1. a put-away creator gets the row AND the page, and is offered no control
 *     that could take either away;
 *  2. the Settings un-dismiss → the sidebar re-reads live, and the row stays.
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
const patchBodies: unknown[] = [];

function roadmap(dismissed: boolean) {
  return {
    done: 4,
    total: 4,
    pct: 100,
    steps: [{ id: "publish", completed: true }],
    navRules: {},
    trail: [],
    nextStep: null,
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
        return { ok: true, json: async () => roadmap(serverDismissed) };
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
  it("a put-away creator gets the row, the page, and no way to lose either", async () => {
    serverDismissed = true;
    render(
      <>
        <SidebarContent />
        {/* The page body holds the SERVER-resolved roadmap, exactly as
            app/roadmap/page.tsx hands it over — dismissed and complete, which
            is the only creator the old button was ever offered to. */}
        <CreatorRoadmapPageBody roadmap={roadmap(true) as never} />
      </>,
    );
    // *"wheres onboarding in the nav bar"* — put away on the server, still here.
    await waitFor(() => expect(onboardingLink()).not.toBeNull());
    // ⛔ AND THE PAGE IS NOT BLANK. This is the regression the button's removal
    // closes: the row pointed at a `<main>` with no text in it.
    expect(screen.getByTestId("roadmap-card")).toBeInTheDocument();
    // Nothing on the page can set the stamp any more…
    expect(screen.queryByTestId("roadmap-dismiss")).toBeNull();
    // …so no PATCH is sent at all (the celebration already played).
    expect(patchBodies).toEqual([]);
  });

  it("an already put-away creator has the row, and an un-dismiss re-reads without one", async () => {
    serverDismissed = true;
    render(<SidebarContent />);
    // *"wheres onboarding in the nav bar"* — put away on the server, still here.
    await waitFor(() => expect(onboardingLink()).not.toBeNull());
    const before = roadmapReads();

    // What the Settings "Bring back" button does once its PATCH is accepted.
    serverDismissed = false;
    const { notifyOnboardingDisplayChanged } = await import(
      "@/lib/onboarding/display-sync"
    );
    notifyOnboardingDisplayChanged();

    await waitFor(() => expect(roadmapReads()).toBeGreaterThan(before));
    expect(onboardingLink()).not.toBeNull();
  });

});
