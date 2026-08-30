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
 * Pins:
 *  1. dismiss → the row is gone, no remount, no reload;
 *  2. un-dismiss → the row is back, same way;
 *  3. a REFUSED write leaves the row exactly where it was. The write is best
 *     effort — a failure costs a repeated press, never a wrong answer.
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
let patchOk = true;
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

beforeEach(() => {
  vi.clearAllMocks();
  serverDismissed = false;
  patchOk = true;
  patchBodies.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const href = typeof input === "string" ? input : input.toString();
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as { roadmapDismissed?: boolean };
        patchBodies.push(body);
        if (!patchOk) return { ok: false, json: async () => ({}) };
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
  it("disappears the moment the dismissal is accepted", async () => {
    render(
      <>
        <SidebarContent />
        {/* The page body holds the SERVER-resolved roadmap, exactly as
            app/roadmap/page.tsx hands it over. */}
        <CreatorRoadmapPageBody roadmap={roadmap(false) as never} />
      </>,
    );
    await waitFor(() => expect(onboardingLink()).not.toBeNull());

    fireEvent.click(screen.getByTestId("roadmap-dismiss"));

    await waitFor(() => expect(patchBodies).toEqual([{ roadmapDismissed: true }]));
    await waitFor(() => expect(onboardingLink()).toBeNull());
  });

  it("comes back the moment an un-dismiss is accepted", async () => {
    serverDismissed = true;
    render(<SidebarContent />);
    await waitFor(() => expect(onboardingLink()).toBeNull());

    // What the Settings "Bring back" button does once its PATCH is accepted.
    serverDismissed = false;
    const { notifyOnboardingDisplayChanged } = await import(
      "@/lib/onboarding/display-sync"
    );
    notifyOnboardingDisplayChanged();

    await waitFor(() => expect(onboardingLink()).not.toBeNull());
  });

  it("⛔ a REFUSED write leaves the row visible", async () => {
    patchOk = false;
    render(
      <>
        <SidebarContent />
        <CreatorRoadmapPageBody roadmap={roadmap(false) as never} />
      </>,
    );
    await waitFor(() => expect(onboardingLink()).not.toBeNull());

    fireEvent.click(screen.getByTestId("roadmap-dismiss"));

    await waitFor(() => expect(patchBodies).toEqual([{ roadmapDismissed: true }]));
    // The optimistic local hide on the PAGE is reverted, and the SIDEBAR was
    // never told anything: the stamp did not land, so the row stays.
    await waitFor(() => expect(screen.getByTestId("roadmap-dismiss")).toBeInTheDocument());
    expect(onboardingLink()).not.toBeNull();
  });
});
