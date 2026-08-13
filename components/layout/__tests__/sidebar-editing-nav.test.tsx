// @vitest-environment jsdom
/**
 * Sidebar · there IS an "Auto Editing" nav item, and eligibility is the
 * assertion.
 *
 * ═══ THIS FILE WAS INVERTED TWICE — READ BOTH REVERSALS BEFORE TOUCHING IT ═
 *
 *   1. 2026-08-08 — this file pinned the OPPOSITE: NO Editing nav item at
 *      all. Before that date, `/editing` (the standalone creator edit-request
 *      board, owner spec Q12.5) had been built and linked from nowhere, so
 *      this test pinned a `proOnly` nav item — PRESENT for PRO/MAX/trialing/
 *      ADMIN, ABSENT for FREE/LITE — pointing at `/editing`. Owner,
 *      2026-08-08, reversing that: *"editing shouldnt be it's own page. this
 *      should be built into the plan post flow and also the auto poster
 *      slideout when I click on a row."* The feature moved into Auto Poster
 *      (the composer's Plan path raises the request; the row slideout shows
 *      its state and puts the finished cut on the post), so a nav entry would
 *      have pointed at a destination that no longer held it. `/editing`
 *      survived only as a redirect for links already sitting in inboxes.
 *
 *   2. 2026-08-13 — reversed again, back to PRESENT. The condition reversal
 *      (1) depended on no longer holds: `/auto-edit` (app/auto-edit/page.tsx)
 *      is now a real destination with content that lives nowhere else —
 *      delivered edits in batch folders, download, add-to-planner — reachable
 *      only from a contextual link buried in the row slideout. This is not
 *      overturning (1)'s logic; the destination it said didn't exist now
 *      does. So this file pins the item PRESENT again, at `/auto-edit`
 *      (never `/editing` — that route is still just the redirect).
 *
 * ⚠️ THE PLAN GATE DID NOT MOVE WITH THE FEATURE (true in both reversals), so
 * this file still tests it from the render side: `isEditRequestEligiblePlan`
 * (PRO/MAX/ADMIN, off the EFFECTIVE plan) still decides in
 * `resolveCreatorEditRequestGate`, which every edit-request route calls, and
 * `/auto-edit` itself renders the plan refusal instead of the deliveries
 * library for an ineligible session. What is pinned HERE is that the nav
 * item's OWN gate (`hasProAccess` in Sidebar.tsx, mirroring the same
 * PRO/MAX/ADMIN/trialing set) matches: eligible plans see it, LITE and FREE
 * do not — asserted in BOTH directions, and trialing is asserted separately
 * since the trial no longer carries credits and must not be mistaken for a
 * credit-balance gate.
 *
 * framer-motion is mocked with a CACHED per-tag proxy (uncached proxies
 * remount subtrees per render — a known flake source, matches the other
 * Sidebar test files in this directory).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { render, screen, waitFor } from "@testing-library/react";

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
vi.mock("@/lib/theme-context", () => ({ useTheme: () => ({ theme: "dark", toggle: vi.fn() }) }));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }),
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

const fetchMock = vi.fn((url: RequestInfo | URL) => {
  return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
});

function stubPlan(plan: string, opts: { trialing?: boolean } = {}) {
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    if (String(url).includes("/api/user/plan")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            plan,
            trialUser: opts.trialing ?? false,
            trial: {
              isTrialing: opts.trialing ?? false,
              trialExpired: false,
              daysLeft: opts.trialing ? 5 : 0,
            },
          }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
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
  stubPlan("FREE");
});

import { SidebarContent } from "@/components/layout/Sidebar";

async function renderAndAwaitPlan() {
  const utils = render(<SidebarContent />);
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/user/plan")),
    ).toBe(true),
  );
  return utils;
}

describe("Sidebar · Auto Editing nav item eligibility (owner 2026-08-13, reversal #2)", () => {
  it.each(["PRO", "MAX", "ADMIN"])(
    "renders the Auto Editing nav item, pointing at /auto-edit, for a %s creator",
    async (plan) => {
      stubPlan(plan);
      await renderAndAwaitPlan();

      const link = await screen.findByRole("link", { name: "Auto Editing" });
      expect(link).not.toBeNull();
      expect(link.getAttribute("href")).toBe("/auto-edit");
    },
  );

  it("renders the Auto Editing nav item for a trialing creator, with no credit-balance dependency", async () => {
    // Stored plan FREE + isTrialing true is exactly the shape a trial account
    // resolves to server-side — the trial is metered by 5 actually-posted
    // posts now, not credits, so this stub deliberately carries no balance.
    stubPlan("FREE", { trialing: true });
    await renderAndAwaitPlan();

    const link = await screen.findByRole("link", { name: "Auto Editing" });
    expect(link).not.toBeNull();
    expect(link.getAttribute("href")).toBe("/auto-edit");
  });

  it.each(["FREE", "LITE"])(
    "renders NO Auto Editing nav item for a %s (non-trialing) creator",
    async (plan) => {
      stubPlan(plan);
      const { container } = await renderAndAwaitPlan();

      expect(screen.queryByRole("link", { name: "Auto Editing" })).toBeNull();
      const hrefs = Array.from(container.querySelectorAll("a")).map((a) =>
        a.getAttribute("href"),
      );
      expect(hrefs).not.toContain("/auto-edit");
    },
  );
});

describe("Sidebar source · the nav table names /auto-edit, never the retired /editing route", () => {
  /**
   * The rendered assertions above can only see what the CURRENT plan stub
   * makes visible. This reads the nav table itself, so a re-added/removed
   * item behind some other condition (an admin branch, a feature flag) still
   * trips.
   *
   * COMMENTS ARE STRIPPED FIRST: Sidebar.tsx explains at length WHY the item
   * is present and names both `/editing` and `/auto-edit` while doing so.
   * Punishing a file for documenting the rule it obeys is the failure mode
   * this repo has shipped four times.
   */
  const source = readFileSync(
    path.join(process.cwd(), "components/layout/Sidebar.tsx"),
    "utf8",
  );
  const codeOnly = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

  it("has an /auto-edit href", () => {
    expect(codeOnly).toMatch(/["'`]\/auto-edit["'`]/);
  });

  it("never points a nav item at the retired /editing redirect", () => {
    expect(codeOnly).not.toMatch(/["'`]\/editing["'`]/);
  });

  it("still carries the Inspiration item (the walker is not vacuously passing)", () => {
    expect(codeOnly).toMatch(/["'`]\/inspiration["'`]/);
  });
});
