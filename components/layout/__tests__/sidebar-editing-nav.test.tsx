// @vitest-environment jsdom
/**
 * Sidebar · the "Editing" nav item EXISTS, points at `/auto-edit`, and is not
 * plan-gated in the nav.
 *
 * ═══ THIS FILE HAS NOW BEEN INVERTED TWICE, AND NEVER DELETED ══════════════
 * v1 (owner spec Q12.5) pinned a `proOnly` item pointing at `/editing`.
 *
 * v2 (owner, 2026-08-08) pinned its ABSENCE: *"editing shouldnt be it's own
 * page. this should be built into the plan post flow and also the auto poster
 * slideout when I click on a row."*
 *
 * v3 (owner, 2026-08-14) — THIS FILE: *"add a editing page too showing all
 * things editing in que"*, clarified as *"for the creator side, all the jobs
 * htey sent out, the finished ones, ect"*.
 *
 * ⚠️ v2 IS NOT REVERSED, IT IS SCOPED. Where a request is RAISED is still the
 * composer's Plan path and the planner row slideout — nothing here adds a
 * second raise surface. What v2 could not provide is a view of ALL the
 * creator's jobs at once, and a standalone job (`scheduledPostId` null) has no
 * planner row to hold a slideout at all. So the nav item is additive.
 *
 * ⚠️ TWO THINGS THIS FILE STILL PINS FROM v2, BECAUSE THEY DID NOT CHANGE:
 *
 *   1. THE ROW READING "Editing" GOES TO `/auto-edit`. ⚠️ UPDATED 2026-08-26:
 *      this clause used to say `/editing` is not a nav href at all, because it
 *      was a 307 redirect. It is now a real server page (the V2 editing port)
 *      and it DOES have a row — labelled "Editor Queue", precisely so the two
 *      surfaces are tellable apart. The source walk below was re-expressed to
 *      the surviving rule; see its docblock for what changed and why.
 *
 *   2. THE ITEM IS STILL NOT `proOnly`. `proOnly` HIDES the item and also
 *      excludes a trial-funded account. Auto-editing is a trial capability.
 *      Owner 2026-08-17: LITE still SEES Editing (upsell), but the item is
 *      greyed, not clickable, and the hover title is "Upgrade to Pro or Max".
 *      `applyLiteEditingLock` + `redirectIfLiteEditingLocked` are the two
 *      halves. FREE stays a normal link (page-level honesty); LITE is locked.
 *
 * framer-motion is mocked with a CACHED per-tag proxy (uncached proxies
 * remount subtrees per render — a known flake source, matches the other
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
            // 2026-08-15: the sidebar's `proOnly` nav filter (Inspiration) now
            // reads `hasSoftwareFeatureAccess` (`softwareFeaturesAvailable`),
            // not `proFeaturesAvailable` — owner ruling "give LITE everything
            // except boosted". A paying LITE subscriber gets this too, so it is
            // NOT the same predicate as `proFeaturesAvailable` above.
            softwareFeaturesAvailable:
              plan === "LITE" || plan === "PRO" || plan === "MAX" || plan === "ADMIN",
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
      expect(link.getAttribute("href")).toBe("/auto-edit");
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

    const link = await screen.findByRole("link", { name: /Editing/ });
    await waitFor(() => expect(link.getAttribute("href")).toBe("#"));
    expect(link.getAttribute("aria-disabled")).toBe("true");
    expect(link.getAttribute("title")).toBe("Upgrade to Pro or Max");
    expect(link.className).toMatch(/opacity-40/);
    expect(link.className).toMatch(/cursor-not-allowed/);
    expect(link.className).not.toMatch(/shadow-\[inset_2px_0_0_var\(--link\)\]/);

    const notPrevented = fireEvent.click(link);
    expect(notPrevented).toBe(false);
    expect(onNavigate).not.toHaveBeenCalled();
  },
  );

  it.each(["PRO", "MAX"])(
    "lets a %s creator click through to /auto-edit",
    async (plan) => {
      stubPlan(plan);
      const onNavigate = vi.fn();
      render(<SidebarContent onNavigate={onNavigate} />);

      const link = await screen.findByRole("link", { name: "Editing" });
      expect(link.getAttribute("href")).toBe("/auto-edit");
      link.addEventListener("click", (e) => e.preventDefault());
      fireEvent.click(link);
      expect(onNavigate).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["PRO", "MAX"])(
    "never points the nav at the /editing redirect for a %s creator",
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
      // The auto-editing library is the destination of the "Editing" row.
      // `/editing` is a DIFFERENT surface (the human-editor queue, labelled
      // "Editor Queue") whose row is server-gated and hidden here, so it must
      // not appear under this name or in this fixture.
      expect(screen.getByRole("link", { name: "Editing" }).getAttribute("href")).toBe(
        "/auto-edit",
      );
      expect(hrefs).not.toContain("/editing");
      expect(hrefs).toContain("/auto-edit");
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
        ["/posts/create", "/inspiration", "/auto-edit", "/dashboard", "/finances"].includes(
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
      "/auto-edit",
      "/dashboard",
      "/finances",
    ]);
  });
});

describe("Sidebar source · the nav table names /auto-edit, never /editing", () => {
  /**
   * The rendered assertions above can only see what the CURRENT plan stub
   * makes visible. This reads the nav table itself, so a re-added `/editing`
   * href behind some other condition (an admin branch, a feature flag) still
   * trips.
   *
   * COMMENTS ARE STRIPPED FIRST: Sidebar.tsx explains at length WHY the item
   * points where it does, and names `/editing` while doing so. Punishing a file
   * for documenting the rule it obeys is the failure mode this repo has shipped
   * four times.
   */
  const source = readFileSync(
    path.join(process.cwd(), "components/layout/Sidebar.tsx"),
    "utf8",
  );
  const codeOnly = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

  /**
   * ⚠️ RE-EXPRESSED 2026-08-26, NOT DELETED OR WEAKENED.
   *
   * This used to read `expect(codeOnly).not.toMatch(/"\/editing"/)` — "the
   * sidebar must contain no `/editing` href at all" — on the v2 premise that
   * `/editing` was only a 307 redirect kept alive for links already sitting in
   * inboxes. That premise is gone: app/editing/page.tsx is now a real server
   * page (the granted V2 editing port) that renders `EditingQueueView` behind
   * `redirectIfLiteEditingLocked` + `requireEditingAccess`. A row pointing
   * there no longer lands on a redirect.
   *
   * THE PROPERTY THAT SURVIVES, and the only one the old assertion was ever
   * really protecting, is that **the row a creator reads as "Editing" reaches
   * `/auto-edit`** — the auto-editing deliveries library. What made the old
   * form necessary was that both rows were LABELLED "Editing", so "no
   * `/editing` anywhere" was the only way to state it. Now that the human-editor
   * row is labelled "Editor Queue", the rule can be stated directly, and it
   * catches strictly more: the old form said nothing about which row a
   * `/editing` href belonged to.
   */
  it("pairs the /editing href with a row that is NOT labelled 'Editing'", () => {
    const item = codeOnly.match(/\{[^{}]*["'`]\/editing["'`][^{}]*\}/);
    expect(item).not.toBeNull();
    expect(item![0]).toMatch(/name:\s*["'`]Editor Queue["'`]/);
    expect(item![0]).not.toMatch(/name:\s*["'`]Editing["'`]/);
  });

  it("gives the 'Editing' name to the /auto-edit row and to nothing else", () => {
    const editingRows = Array.from(
      codeOnly.matchAll(/\{[^{}]*name:\s*["'`]Editing["'`][^{}]*\}/g),
    ).map((m) => m[0]);
    // The impersonation-preview row (`/editor`) is a THIRD "Editing" row, but
    // it is an editor-seat surface rendered only during a leader's view-as, and
    // a creator never sees it beside the other two.
    const creatorRows = editingRows.filter((r) => !r.includes("/editor"));
    expect(creatorRows).toHaveLength(1);
    expect(creatorRows[0]).toMatch(/["'`]\/auto-edit["'`]/);
  });

  it("carries the /auto-edit href", () => {
    expect(codeOnly).toMatch(/["'`]\/auto-edit["'`]/);
  });

  it("still carries the Inspiration item (the walker is not vacuously passing)", () => {
    expect(codeOnly).toMatch(/["'`]\/inspiration["'`]/);
  });

  it("does not mark the Editing item proOnly (the trial keeps its editing)", () => {
    // The nav entry and any `proOnly` flag sit in ONE object literal, so a flag
    // added later lands between the href and the closing brace.
    const item = codeOnly.match(/\{[^{}]*["'`]\/auto-edit["'`][^{}]*\}/);
    expect(item).not.toBeNull();
    expect(item![0]).not.toMatch(/proOnly/);
  });
});
