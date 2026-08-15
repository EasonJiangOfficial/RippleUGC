// @vitest-environment jsdom
/**
 * Sidebar · there is NO "Editing" nav item, and that is the assertion.
 *
 * ═══ THIS FILE WAS INVERTED, NOT DELETED (2026-08-08) ══════════════════════
 * It used to pin the OPPOSITE: `/editing` (the standalone creator edit-request
 * board, owner spec Q12.5) had been built and linked from nowhere, so this test
 * pinned a `proOnly` nav item — PRESENT for PRO/MAX/trialing/ADMIN, ABSENT for
 * FREE/LITE — pointing at `/editing`.
 *
 * Owner, 2026-08-08, reversing that: *"editing shouldnt be it's own page. this
 * should be built into the plan post flow and also the auto poster slideout
 * when I click on a row."* The feature moved into Auto Poster (the composer's
 * Plan path raises the request; the row slideout shows its state and puts the
 * finished cut on the post), so a nav entry would now point at a destination
 * that no longer holds it. `/editing` survives ONLY as a redirect for links
 * already sitting in inboxes.
 *
 * ⚠️ THE PLAN GATE DID NOT MOVE WITH THE FEATURE, so this file still tests it —
 * from the other end. Removing a `proOnly` item must not hand editing to a FREE
 * creator: `isEditRequestEligiblePlan` (PRO/MAX, off the EFFECTIVE plan) still
 * decides in `resolveCreatorEditRequestGate`, which every edit-request route
 * calls, and the slideout's section renders the plan refusal instead of an
 * uploader. That server-side half is pinned by
 * `lib/editor/__tests__/creator-request-link.test.ts` and the panel's own test;
 * what is pinned HERE is that no nav surface offers `/editing` to anybody.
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

function stubPlan(plan: string) {
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    if (String(url).includes("/api/user/plan")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            plan,
            trialUser: false,
            trial: { isTrialing: false, trialExpired: false, daysLeft: 0 },
            // Genuinely-paying fixtures (never trialing), so this mirrors real
            // PRO/MAX/ADMIN tier membership — see the note on the equivalent
            // helper in sidebar-onboarding-lock.test.tsx.
            proFeaturesAvailable: plan === "PRO" || plan === "MAX" || plan === "ADMIN",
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

describe("Sidebar · the Editing destination is gone (owner 2026-08-08)", () => {
  it.each(["FREE", "LITE", "PRO", "MAX"])(
    "renders no Editing nav item for a %s creator",
    async (plan) => {
      stubPlan(plan);
      render(<SidebarContent />);

      // Wait for the plan fetch to settle, so "absent" is a resolved state and
      // not merely "the nav has not finished deciding yet".
      await waitFor(() =>
        expect(
          fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/user/plan")),
        ).toBe(true),
      );
      expect(screen.queryByRole("link", { name: "Editing" })).toBeNull();
    },
  );

  it.each(["PRO", "MAX"])(
    "renders no link to /editing anywhere in the nav for a %s creator",
    async (plan) => {
      stubPlan(plan);
      const { container } = render(<SidebarContent />);

      await waitFor(() =>
        expect(
          fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/user/plan")),
        ).toBe(true),
      );
      // The PRO nav is the one that used to carry it — a `proOnly` item is
      // invisible to FREE either way, so FREE alone could never catch a
      // regression here.
      await waitFor(() =>
        expect(
          screen.queryByRole("link", { name: "Inspiration" }),
        ).not.toBeNull(),
      );
      const hrefs = Array.from(container.querySelectorAll("a")).map((a) =>
        a.getAttribute("href"),
      );
      expect(hrefs).not.toContain("/editing");
    },
  );
});

describe("Sidebar source · the nav table itself no longer names /editing", () => {
  /**
   * The rendered assertions above can only see what the CURRENT plan stub
   * makes visible. This reads the nav table itself, so a re-added item behind
   * some other condition (an admin branch, a feature flag) still trips.
   *
   * COMMENTS ARE STRIPPED FIRST: Sidebar.tsx explains at length WHY the item
   * is gone and names `/editing` while doing so. Punishing a file for
   * documenting the rule it obeys is the failure mode this repo has shipped
   * four times.
   */
  const source = readFileSync(
    path.join(process.cwd(), "components/layout/Sidebar.tsx"),
    "utf8",
  );
  const codeOnly = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

  it("has no /editing href", () => {
    expect(codeOnly).not.toMatch(/["'`]\/editing["'`]/);
  });

  it("still carries the Inspiration item (the walker is not vacuously passing)", () => {
    expect(codeOnly).toMatch(/["'`]\/inspiration["'`]/);
  });
});
