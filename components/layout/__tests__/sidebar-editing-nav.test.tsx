// @vitest-environment jsdom
/**
 * Sidebar * the "Editing" nav item EXISTS, points at `/editing`, and is not
 * plan-gated in the nav.
 *
 * === THIS FILE HAS NOW BEEN INVERTED THREE TIMES, AND NEVER DELETED =========
 * v1 (owner spec Q12.5) pinned a `proOnly` item pointing at `/editing`.
 *
 * v2 (owner, 2026-08-08) pinned its ABSENCE: *"editing shouldnt be it's own
 * page. this should be built into the plan post flow and also the auto poster
 * slideout when I click on a row."*
 *
 * v3 (owner, 2026-08-14): *"add a editing page too showing all things editing
 * in que"* - a nav row again, pointing at V2's `/auto-edit` deliveries library.
 *
 * v4 (owner, 2026-08-27) - THIS FILE: *"the editing page on v2 should be fully
 * replaced by the one on production"*. V2 had TWO editing surfaces and
 * production has one. `components/auto-edit/**` is deleted, `/auto-edit` is a
 * redirect stub, and the row points at `/editing` - production's
 * `EditingQueueView`. The second row that used to sit beside it (labelled
 * "Editor Queue", server-gated on having an assigned editor) is gone too,
 * because it pointed at this same href and rendered as a duplicate.
 *
 * === TWO THINGS THIS FILE STILL PINS, BECAUSE THEY DID NOT CHANGE ==========
 *
 *   1. THERE IS EXACTLY ONE CREATOR ROW READING "Editing", AND IT REACHES THE
 *      REAL EDITING PAGE. Only the page moved. The source walk below now
 *      asserts the nav carries NO `/auto-edit` href at all, which is strictly
 *      stronger than the old "the Editing row goes to /auto-edit": a nav row
 *      pointing at a redirect stub is a bug in either direction.
 *
 *   2. THE ITEM IS STILL NOT `proOnly`, and still in the ALWAYS-VISIBLE core
 *      list. `proOnly` HIDES the item and also excludes a trial-funded
 *      account. Editing is a trial capability. Owner 2026-08-17: LITE still
 *      SEES Editing (upsell), but the item is greyed, not clickable, and the
 *      hover title is "Upgrade to Pro or Max". `applyLiteEditingLock` +
 *      `redirectIfLiteEditingLocked` are the two halves. FREE stays a normal
 *      link (page-level honesty); LITE is locked.
 *
 * framer-motion is mocked with a CACHED per-tag proxy (uncached proxies
 * remount subtrees per render - a known flake source, matches the other
 * Sidebar test files in this directory).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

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
            // 2026-08-15: owner ruling "give LITE everything except boosted".
            // A paying LITE subscriber gets this too, so it is NOT the same
            // predicate as `proFeaturesAvailable` above.
            softwareFeaturesAvailable:
              plan === "LITE" || plan === "PRO" || plan === "MAX" || plan === "ADMIN",
            // ⛳ 2026-09-03: the sidebar's `proOnly` nav filter (Inspiration)
            // reads THIS now, not `softwareFeaturesAvailable`. Owner: *"limit
            // the inspiration page to pro and max plan no lite"*. It matters in
            // this file because the Editing row's ORDER is asserted relative to
            // the Inspiration row, and on LITE that row is no longer rendered.
            inspirationAvailable:
              plan === "PRO" || plan === "MAX" || plan === "ADMIN",
          }),
      });
    }
    // THE EDITING ROW'S SERVER ANSWER (added at the v2 <- main merge,
    // 2026-08-31). `main` brought a second rule for this row: it is LIVE only
    // when GET /api/creator/editing-queue says `visible`, and greyed
    // "Coming soon" otherwise (owner, 2026-08-31). Before that rule the row was
    // live for everyone and this stub never had to answer.
    //
    // `visible` is `hasAssignedEditor || poolEligible || hasInFlightEditing`
    // (lib/editor/editing-page-access.ts). These fixtures carry no assigned
    // editor and no job in flight, so the honest answer here is the
    // POOL-ELIGIBLE arm alone — i.e. exactly the paying tiers. That keeps both
    // cases below true to production: PRO/MAX get a live row, and LITE is left
    // to the plan lock, which is what this file is really about.
    if (String(url).includes("/api/creator/editing-queue")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            visible: plan === "PRO" || plan === "MAX" || plan === "ADMIN",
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

describe("Sidebar · the Editing destination exists (owner 2026-08-14)", () => {
  it.each(["PRO", "MAX"])(
    "renders a clickable Editing nav item for a %s creator",
    async (plan) => {
      stubPlan(plan);
      render(<SidebarContent />);

      await waitFor(() =>
        expect(
          fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/user/plan")),
        ).toBe(true),
      );

      const link = await screen.findByRole("link", { name: "Editing" });
      expect(link.getAttribute("href")).toBe("/editing");
      expect(link.getAttribute("aria-disabled")).toBeNull();
      expect(link.getAttribute("title")).toBeNull();
    },
  );

  it.each(["LITE", "FREE"])(
    "keeps Editing visible for a %s (normal-only) creator but greys it and blocks navigation",
    async (plan) => {
    stubPlan(plan);
    const onNavigate = vi.fn();
    render(<SidebarContent onNavigate={onNavigate} />);

    /* ⚠️ QUERY BY THE SETTLED ACCESSIBLE NAME, DO NOT HOLD A REFERENCE. The row
       paints "Coming soon" for one tick while `/api/creator/editing-queue` is in
       flight, and becoming plan-locked also wraps it in a tooltip, which
       REPLACES the anchor node. An element captured before either settles is
       detached and reports the pre-lock attributes forever. */
    const link = await waitFor(() =>
      screen.getByRole("link", { name: "Editing: Upgrade to Pro or Max" }),
    );
    expect(link.getAttribute("href")).toBe("#");
    expect(link.getAttribute("aria-disabled")).toBe("true");
    /* ⛳ WAS `title === "Upgrade to Pro or Max"` UNTIL 2026-09-04. Owner:
       *"when you click or hover it tells you to upgrade"*. A plan-locked row
       is now wrapped in a real tooltip, which also opens on KEYBOARD FOCUS,
       something a native `title` never does - so the row drops the `title` to
       avoid painting the browser's slower duplicate on top of it. The sentence
       itself did not change and is still in the accessible name. */
    expect(link.getAttribute("title")).toBeNull();
    expect(link.getAttribute("aria-label")).toBe("Editing: Upgrade to Pro or Max");
    /* ⛳ WAS `className` MATCHING /opacity-40/ UNTIL 2026-09-04. The row is
       still greyed, but the fade now sits on the ICON and the LABEL instead of
       the whole anchor: CSS opacity is cumulative, so the "Pro" badge inside a
       40% row measured 1.73:1 and the one buy-this affordance was the least
       readable thing in the nav. Onboarding-locked rows still fade whole and
       their cases still assert it on the anchor. */
    expect(link.className).not.toMatch(/opacity-40/);
    expect(link.querySelector("span.opacity-40")?.textContent).toBe("Editing");
    expect(link.className).toMatch(/cursor-not-allowed/);
    expect(link.className).not.toMatch(/shadow-\[inset_2px_0_0_var\(--link\)\]/);

    const notPrevented = fireEvent.click(link);
    expect(notPrevented).toBe(false);
    expect(onNavigate).not.toHaveBeenCalled();
  },
  );

  it.each(["PRO", "MAX"])(
    "lets a %s creator click through to /editing",
    async (plan) => {
      stubPlan(plan);
      const onNavigate = vi.fn();
      render(<SidebarContent onNavigate={onNavigate} />);

      const link = await screen.findByRole("link", { name: "Editing" });
      expect(link.getAttribute("href")).toBe("/editing");
      link.addEventListener("click", (e) => e.preventDefault());
      fireEvent.click(link);
      expect(onNavigate).toHaveBeenCalledTimes(1);
    },
  );

  /**
   * RE-EXPRESSED 2026-08-27, DIRECTION FLIPPED, SUBJECT IDENTICAL. This case
   * used to say "never points the nav at the /editing redirect" - back when
   * `/editing` was the stub and `/auto-edit` was the page. Owner then replaced
   * V2's editing page with production's, so the two swapped roles: `/editing`
   * is the page and `/auto-edit` is the redirect. The property being pinned is
   * unchanged - THE NAV MUST NOT POINT AT A REDIRECT STUB - so the assertion
   * is the same shape with the two paths exchanged.
   */
  it.each(["PRO", "MAX"])(
    "never points the nav at the /auto-edit redirect for a %s creator",
    async (plan) => {
      stubPlan(plan);
      const { container } = render(<SidebarContent />);

      await waitFor(() =>
        expect(
          fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/user/plan")),
        ).toBe(true),
      );
      await waitFor(() =>
        expect(screen.queryByRole("link", { name: "Inspiration" })).not.toBeNull(),
      );
      const hrefs = Array.from(container.querySelectorAll("a")).map((a) =>
        a.getAttribute("href"),
      );
      // `/editing` is the one editing destination. `/auto-edit` is a redirect
      // stub kept only for bookmarks and the contextual link in
      // PostEditRequestPanel.tsx, so it must never appear in this fixture.
      expect(screen.getByRole("link", { name: "Editing" }).getAttribute("href")).toBe(
        "/editing",
      );
      expect(hrefs).not.toContain("/auto-edit");
      expect(hrefs).toContain("/editing");
    },
  );

  it("orders Editing inside the creator group, after Inspiration", async () => {
    stubPlan("MAX");
    const { container } = render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "Editing" })).not.toBeNull(),
    );

    const all = Array.from(container.querySelectorAll("a"))
      .map((a) => a.getAttribute("href"))
      .filter((h): h is string =>
        ["/posts/create", "/inspiration", "/editing", "/dashboard", "/finances"].includes(
          h ?? "",
        ),
      );
    // The masthead logo links to /dashboard and sits ABOVE the nav list, so the
    // nav group starts at the first Auto Poster href — slicing there keeps this
    // about ORDER WITHIN THE GROUP rather than about the chrome around it.
    const creatorHrefs = all.slice(all.indexOf("/posts/create"));

    // Owner directive 2026-08-01 keeps Inspiration directly under Auto Poster;
    // Editing follows it, ahead of Analytics and Finances.
    expect(creatorHrefs).toEqual([
      "/posts/create",
      "/inspiration",
      "/editing",
      "/dashboard",
      "/finances",
    ]);
  });
});

describe("Sidebar source: the nav table names /editing, never /auto-edit", () => {
  /**
   * The rendered assertions above can only see what the CURRENT plan stub
   * makes visible. This reads the nav table itself, so a re-added `/auto-edit`
   * href behind some other condition (an admin branch, a feature flag) still
   * trips.
   *
   * COMMENTS ARE STRIPPED FIRST: Sidebar.tsx explains at length WHY the item
   * points where it does, and names the retired path while doing so. Punishing
   * a file for documenting the rule it obeys is the failure mode this repo has
   * shipped four times.
   */
  const source = readFileSync(
    path.join(process.cwd(), "components/layout/Sidebar.tsx"),
    "utf8",
  );
  const codeOnly = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

  /**
   * RE-EXPRESSED 2026-08-27, NOT DELETED OR WEAKENED.
   *
   * The three cases here used to read: the `/editing` href must belong to a row
   * NOT named "Editing"; the "Editing" name belongs to the `/auto-edit` row and
   * to nothing else; the file carries an `/auto-edit` href. All three encoded
   * the V2 arrangement of TWO editing rows going to two surfaces, which the
   * owner retired: *"the editing page on v2 should be fully replaced by the one
   * on production"*.
   *
   * THE PROPERTY THAT SURVIVES, and the only one those forms were ever really
   * protecting, is that a creator sees ONE row reading "Editing" and it reaches
   * the page that renders the editing board. Stating it against `/editing`
   * catches strictly more than the old pair did, because it also fails if the
   * deleted surface is reintroduced as a nav destination.
   */
  it("gives the 'Editing' name to exactly one creator row, pointing at /editing", () => {
    const editingRows = Array.from(
      codeOnly.matchAll(/\{[^{}]*name:\s*["'`]Editing["'`][^{}]*\}/g),
    ).map((m) => m[0]);
    // The impersonation-preview row (`/editor`) is a SECOND "Editing" row, but
    // it is an editor-seat surface rendered only during a leader's view-as, and
    // a creator never sees it beside their own.
    const creatorRows = editingRows.filter((r) => !r.includes("/editor"));
    expect(creatorRows).toHaveLength(1);
    expect(creatorRows[0]).toMatch(/["'`]\/editing["'`]/);
  });

  it("carries no /auto-edit href at all (it is a redirect stub, not a destination)", () => {
    expect(codeOnly).not.toMatch(/["'`]\/auto-edit["'`]/);
  });

  it("still carries the Inspiration item (the walker is not vacuously passing)", () => {
    expect(codeOnly).toMatch(/["'`]\/inspiration["'`]/);
  });

  it("does not mark the Editing item proOnly (the trial keeps its editing)", () => {
    // The nav entry and any `proOnly` flag sit in ONE object literal, so a flag
    // added later lands between the href and the closing brace.
    const item = codeOnly.match(/\{[^{}]*["'`]\/editing["'`][^{}]*\}/);
    expect(item).not.toBeNull();
    expect(item![0]).not.toMatch(/proOnly/);
  });
});
