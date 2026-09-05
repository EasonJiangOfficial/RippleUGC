// @vitest-environment jsdom
/**
 * Sidebar · onboarding-roadmap nav locking.
 *
 * Owner directive: a creator page gated by the onboarding roadmap must STAY
 * in the sidebar — greyed out, unclickable, with copy explaining what
 * unlocks it — never disappear from the nav. This file pins that contract
 * for the routes the sidebar actually links to (Finances, the pro-gated
 * Inspiration item, Analytics, and Portfolio — the Tools and Campaigns nav
 * items were removed in UI cleanup batch 2; Campaigns/Accounts now live as
 * tabs on the Auto Poster); the full NAV_RULES → copy matrix (including
 * routes no longer in the nav, e.g. /accounts, /video-feedback) is pinned in
 * lib/creator/__tests__/onboarding-roadmap-shared.test.ts.
 *
 * Analytics (owner directive, 2026-07-22): while the roadmap gate is active
 * (the SAME "accounts" step that gates Referrals and drives the /dashboard
 * page's own "Complete your roadmap … to unlock your full dashboard"
 * header), the Analytics nav item greys out + shows the lock icon
 * identically to Finances/Referrals — never disappears, never hard-redirects.
 *
 * framer-motion is mocked with a CACHED per-tag proxy (uncached proxies
 * remount subtrees per render — a known flake source, matches the other
 * Sidebar test files in this directory).
 */
/*
 * ⛳ THIS FILE DROVE THE NAV LOCK THROUGH THE "plan" STEP UNTIL 2026-08-27.
 * Owner: *"open planner shouldnt even be a step"*. "Open your planner" was
 * removed from the roadmap, and every NAV_RULES entry it carried (/tools,
 * /referrals, /video-feedback, /inspiration, /dashboard) moved to "accounts",
 * the surviving prerequisite. The cases below are unchanged in what they
 * assert — a locked row is greyed, named and not clickable — only the step
 * driving them moved.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { CreatorOnboardingStep } from "@/lib/creator/onboarding-roadmap-shared";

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

const mockRoadmapHook = vi.hoisted(() => vi.fn());
vi.mock("@/components/creator/useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: () => mockRoadmapHook(),
}));

import { SidebarContent } from "@/components/layout/Sidebar";

/** Full step set, all UNLOCKED by default — tests override the one step
 * under examination via `overrides`.
 *
 * UPDATED 2026-08-08: this was a 5-step set whose second entry was
 * `{ id: "drive", … skipped: true }`. The owner dropped the Google Drive
 * onboarding requirement, so there is no drive step to stub — and it could not
 * have affected any lock here anyway: NAV_RULES never named "drive", which is
 * exactly why removing the step could not strand a sidebar item behind a
 * prerequisite that no longer exists. See
 * lib/creator/__tests__/no-drive-onboarding.test.ts, which derives that from
 * the rule table rather than asserting it by hand. */
function buildSteps(
  overrides: Partial<Record<CreatorOnboardingStep["id"], Partial<CreatorOnboardingStep>>> = {},
): CreatorOnboardingStep[] {
  const base: CreatorOnboardingStep[] = [
    { id: "campaign", title: "Set up your campaign", description: "d", href: "/campaigns", completed: true, skipped: false },
    { id: "accounts", title: "Connect your accounts", description: "d", href: ACCOUNTS_SURFACE_PATH, completed: true, skipped: false },
    { id: "publish", title: "Publish your first video", description: "d", href: "/posts/create", completed: true, skipped: false },
  ];
  return base.map((s) => (overrides[s.id] ? { ...s, ...overrides[s.id] } : s));
}

function stubRoadmap(steps: CreatorOnboardingStep[] | null) {
  mockRoadmapHook.mockReturnValue({
    roadmap: steps ? { steps } : null,
    loading: steps === null,
    reload: vi.fn(),
  });
}

const fetchMock = vi.fn((url: RequestInfo | URL) => {
  if (String(url).includes("/api/user/plan")) {
    return Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve({
          plan: "FREE",
          trialUser: false,
          trial: { isTrialing: false, trialExpired: false, daysLeft: 0 },
          proFeaturesAvailable: false,
          // 2026-08-15: FREE gets neither field — see the note on `stubPlan`
          // below for what this field now gates.
          softwareFeaturesAvailable: false,
          // 2026-09-03: FREE gets the library field too, and it is false for
          // the same reason — FREE is in no entitlement set at all.
          inspirationAvailable: false,
        }),
    });
  }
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
            // These fixtures are genuinely-paying accounts (never trialing —
            // see `trial.isTrialing: false` above), so `proFeaturesAvailable`
            // mirrors real PRO/MAX/ADMIN tier membership exactly like the
            // server's isProTierFeatureEligible would for a non-trial user.
            proFeaturesAvailable: plan === "PRO" || plan === "MAX" || plan === "ADMIN",
            // 2026-08-15: LITE gets every SOFTWARE feature — only boosted
            // campaigns and credit-metered work stay PRO+. A paying LITE
            // subscriber is `softwareFeaturesAvailable: true` even though
            // `proFeaturesAvailable` (narrowed to VA seats) is false, so this
            // is deliberately a DIFFERENT predicate from the one above. Still
            // shipped, still true for LITE — it now answers for Drive batch
            // import, AI Video Feedback and view refreshes.
            softwareFeaturesAvailable:
              plan === "LITE" || plan === "PRO" || plan === "MAX" || plan === "ADMIN",
            // ⛳ 2026-09-03: the `proOnly` nav filter (Inspiration) moved OFF
            // the field above and onto this one. Owner: *"limit the inspiration
            // page to pro and max plan no lite"*. LITE is deliberately excluded
            // here and deliberately included above — that difference IS the
            // ruling, and a fixture that sets both the same way would stop
            // testing it.
            inspirationAvailable:
              plan === "PRO" || plan === "MAX" || plan === "ADMIN",
          }),
      });
    }
    // THE EDITING ROW'S SERVER ANSWER (v2 <- main merge, 2026-08-31). The row is
    // LIVE only when GET /api/creator/editing-queue says `visible`, and greyed
    // "Coming soon" otherwise (owner, 2026-08-31, arriving via `main` b39221dba).
    // These fixtures carry no assigned editor and no job in flight, so the honest
    // answer is the POOL-ELIGIBLE arm of lib/editor/editing-page-access.ts alone:
    // the paying tiers. Without this the row would read "Coming soon" and the
    // onboarding-unlock case below could no longer see the lock it is asserting on.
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
  stubRoadmap(buildSteps());
});

describe("Sidebar · onboarding-locked items are RENDERED, not absent", () => {
  it.each([
    ["Finances", "/finances", "accounts" as const, "Locked: Connect your accounts to unlock"],
    // ⛳ MOVED, not weakened. Analytics asserted the lock copy of the deleted
    // "plan" step ("Locked: Plan your first week to unlock"). Owner 2026-08-27:
    // *"open planner shouldnt even be a step"* — NAV_RULES["/dashboard"] now
    // names "accounts", so the SAME property (Analytics is greyed, href-neutral
    // and titled with its blocking step) is asserted against that step's copy.
    ["Analytics", "/dashboard", "accounts" as const, "Locked: Connect your accounts to unlock"],
    // ⛳ MOVED. Portfolio was gated on "campaign". Owner 2026-08-27:
    // *"portoflio should be gated until connect accounts is done"* — the gate is
    // one step LATER now, so the case still proves Portfolio is locked by its
    // prerequisite, just the correct (stricter) one.
    ["Portfolio", "/dashboard/portfolio", "accounts" as const, "Locked: Connect your accounts to unlock"],
  ])("%s is present, greyed, and href-neutralized when %s is incomplete", (name, href, stepId, reason) => {
    stubRoadmap(buildSteps({ [stepId]: { completed: false, skipped: false } }));
    render(<SidebarContent />);

    const link = screen.getByRole("link", { name: new RegExp(name, "i") });
    expect(link).toBeTruthy();
    expect(link.getAttribute("href")).toBe("#");
    expect(link.getAttribute("aria-disabled")).toBe("true");
    expect(link.getAttribute("title")).toBe(reason);
    expect(link.className).toMatch(/opacity-40/);
    expect(link.className).toMatch(/cursor-not-allowed/);
    // Accessible label carries the reason for screen readers.
    expect(link.getAttribute("aria-label")).toBe(`${name}: ${reason}`);
    // sr-only text repeats the reason.
    expect(link.textContent).toContain(reason);
    // Lock icon (lucide) renders — same visual language as CreatorToolsHub's badge.
    expect(link.querySelector("svg.lucide-lock")).toBeTruthy();
  });
});

describe("Sidebar · Editing is gated on the UGC-deal (campaign) step", () => {
  /**
   * Owner, 2026-08-26: *"in onboarding editing page should be gated"* …
   * *"it should be gated till someone creates their ugc account"*. A UGC deal
   * is a `Campaign`, so the prerequisite is the "campaign" step — the same one
   * Portfolio already waits on, through the same NAV_RULES path.
   *
   * MAX, not the FREE default: `applyLiteEditingLock` runs AFTER
   * `applyOnboardingLock` and overwrites the Editing row's lockReason with the
   * plan upsell, so a FREE fixture would prove the plan gate, not this one.
   *
   * DESTINATION RE-EXPRESSED 2026-08-27 (the old path -> `/editing`, owner:
   * *"the editing page on v2 should be fully replaced by the one on
   * production"*). The property is unchanged: the Editing row waits on the
   * campaign step. Only the href it carries when unlocked moved.
   */
  it("locks Editing with the roadmap's own copy when no campaign exists", async () => {
    stubPlan("MAX");
    stubRoadmap(buildSteps({ campaign: { completed: false, skipped: false } }));
    render(<SidebarContent />);

    const link = await screen.findByRole("link", { name: /Editing/i });
    const reason = "Locked: Set up your campaign to unlock";
    expect(link.getAttribute("href")).toBe("#");
    expect(link.getAttribute("aria-disabled")).toBe("true");
    expect(link.getAttribute("title")).toBe(reason);
    expect(link.getAttribute("aria-label")).toBe(`Editing: ${reason}`);
    expect(link.className).toMatch(/opacity-40/);
    expect(link.className).toMatch(/cursor-not-allowed/);
    // Same padlock the four neighbouring locked rows render.
    expect(link.querySelector("svg.lucide-lock")).toBeTruthy();
  });

  it("unlocks Editing once the campaign step is done", async () => {
    stubPlan("MAX");
    stubRoadmap(buildSteps());
    render(<SidebarContent />);

    const link = await screen.findByRole("link", { name: "Editing" });
    expect(link.getAttribute("href")).toBe("/editing");
    expect(link.getAttribute("aria-disabled")).toBeNull();
    expect(link.getAttribute("title")).toBeNull();
  });
});

describe("Sidebar · clicking a locked item never navigates", () => {
  it("Finances: preventDefault fires, onNavigate is NOT called", () => {
    stubRoadmap(buildSteps({ accounts: { completed: false, skipped: false } }));
    const onNavigate = vi.fn();
    render(<SidebarContent onNavigate={onNavigate} />);

    const link = screen.getByRole("link", { name: /finances/i });
    const notPrevented = fireEvent.click(link);
    // fireEvent returns false when a handler called preventDefault.
    expect(notPrevented).toBe(false);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("Analytics: behaves identically to locked Finances — preventDefault fires, onNavigate is NOT called", () => {
    stubRoadmap(buildSteps({ accounts: { completed: false, skipped: false } }));
    const onNavigate = vi.fn();
    render(<SidebarContent onNavigate={onNavigate} />);

    const link = screen.getByRole("link", { name: /analytics/i });
    const notPrevented = fireEvent.click(link);
    expect(notPrevented).toBe(false);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("Auto Poster (unlocked, always-on item): click DOES call onNavigate — contrast case", () => {
    const onNavigate = vi.fn();
    render(<SidebarContent onNavigate={onNavigate} />);

    const link = screen.getByRole("link", { name: /auto poster/i });
    // Unlike the locked Finances case above, this item's click handler does
    // NOT call preventDefault (by design — an unlocked item lets the real
    // <a href> navigate). jsdom doesn't implement navigation, so clicking a
    // real href here schedules a "Not implemented: navigation" error via a
    // setTimeout that fires after this test ends. Stub jsdom's own default
    // action; preventDefault only cancels the browser's built-in reaction,
    // not other listeners, so onNavigate below still fires normally.
    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link);
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });
});

describe("Sidebar · unlocked states render a normal link", () => {
  it("completed required step unlocks Finances", () => {
    stubRoadmap(buildSteps({ accounts: { completed: true, skipped: false } }));
    render(<SidebarContent />);

    const link = screen.getByRole("link", { name: "Finances" });
    expect(link.getAttribute("href")).toBe("/finances");
    expect(link.getAttribute("aria-disabled")).toBeNull();
    expect(link.getAttribute("title")).toBeNull();
    expect(link.querySelector("svg.lucide-lock")).toBeNull();
  });

  it("SKIPPED required step also unlocks (completed || skipped, not completed-only)", () => {
    // The real roadmap builder never marks "accounts" skippable — this is a
    // synthetic state exercising the isNavUnlocked/navLockReason contract's
    // skip branch directly (their signature accepts skipped=true for any
    // step id), not a state the app currently produces for this route.
    stubRoadmap(buildSteps({ accounts: { completed: false, skipped: true } }));
    render(<SidebarContent />);

    const link = screen.getByRole("link", { name: "Finances" });
    expect(link.getAttribute("href")).toBe("/finances");
    expect(link.getAttribute("aria-disabled")).toBeNull();
  });

  // ⛳ MOVED: "completed plan step" → "completed accounts step". Same property.
  it("completed accounts step unlocks Analytics — returns to normal, matching the roadmap-unlock condition (owner directive)", () => {
    stubRoadmap(buildSteps({ accounts: { completed: true, skipped: false } }));
    render(<SidebarContent />);

    const link = screen.getByRole("link", { name: "Analytics" });
    expect(link.getAttribute("href")).toBe("/dashboard");
    expect(link.getAttribute("aria-disabled")).toBeNull();
    expect(link.getAttribute("title")).toBeNull();
    expect(link.querySelector("svg.lucide-lock")).toBeNull();
  });
});

describe("Sidebar · the proOnly plan gate GREYS the row now, it does not hide it", () => {
  /**
   * ⛳ THIS CASE WAS INVERTED ON 2026-09-04, AND THE OWNER INVERTED IT. It read
   * *"Inspiration is ABSENT (not locked-visible) for a FREE creator"* and
   * asserted `queryByRole(...)` was null. Owner: *"pages not accessible to lite
   * plan should still showed up but greyed out in nav bar and when you click or
   * hover it tells you to upgrade"*. A hidden row is a row with nowhere for
   * that sell to live, so the plan gate now does what the onboarding gate has
   * always done - keep the row, grey it, explain it.
   *
   * The property this file exists for is UNCHANGED and is asserted below: the
   * plan gate and the onboarding gate STACK, and the plan wins the copy.
   */
  it("Inspiration is PRESENT but plan-locked for a FREE creator, regardless of roadmap state", async () => {
    stubPlan("FREE");
    stubRoadmap(buildSteps({ accounts: { completed: false, skipped: false } }));
    render(<SidebarContent />);

    /* The PLAN reason, not the onboarding one - plan-locked wins the wording on
       a row that is both, because it is the one the creator can act on today.
       Queried BY that name rather than asserted on a held reference: the row
       wears the onboarding reason until `/api/user/plan` resolves, and becoming
       plan-locked wraps it in a tooltip, which replaces the anchor node. */
    const link = await waitFor(() =>
      screen.getByRole("link", { name: "Inspiration: Upgrade to Pro or Max" }),
    );
    expect(link.getAttribute("href")).toBe("#");
    expect(link.getAttribute("aria-disabled")).toBe("true");
  });

  // ⛳ MOVED from the "plan" step to "accounts" (owner 2026-08-27, *"open
  // planner shouldnt even be a step"*). The property under test is the proOnly
  // gate and the onboarding lock STACKING — a PRO creator sees Inspiration but
  // it stays locked while its prerequisite step is incomplete. Only the name of
  // that prerequisite (and therefore the lock copy) changed.
  it("Inspiration is present but LOCKED for a PRO creator who hasn't connected accounts", async () => {
    stubPlan("PRO");
    stubRoadmap(buildSteps({ accounts: { completed: false, skipped: false } }));
    render(<SidebarContent />);

    const link = await screen.findByRole("link", { name: /inspiration/i });
    expect(link.getAttribute("href")).toBe("#");
    expect(link.getAttribute("aria-disabled")).toBe("true");
    expect(link.getAttribute("title")).toBe("Locked: Connect your accounts to unlock");
  });

  it("Inspiration is a normal unlocked link for a PRO creator who connected accounts", async () => {
    stubPlan("PRO");
    stubRoadmap(buildSteps({ accounts: { completed: true, skipped: false } }));
    render(<SidebarContent />);

    const link = await screen.findByRole("link", { name: "Inspiration" });
    expect(link.getAttribute("href")).toBe("/inspiration");
    expect(link.getAttribute("aria-disabled")).toBeNull();
  });
});

describe("Sidebar · Portfolio nav item", () => {
  it("renders Portfolio pointing at /dashboard/portfolio", () => {
    render(<SidebarContent />);
    const link = screen.getByRole("link", { name: "Portfolio" });
    expect(link.getAttribute("href")).toBe("/dashboard/portfolio");
  });
});

describe("Sidebar · UI cleanup batch 2 nav contract (creator)", () => {
  it("renames the creator home item to 'Auto Poster' (was 'Auto Posting')", () => {
    const { container } = render(<SidebarContent />);
    const link = container.querySelector('a[href="/posts/create"]');
    expect(link).toBeTruthy();
    expect(link!.textContent).toContain("Auto Poster");
    expect(link!.textContent).not.toContain("Auto Posting");
  });

  it("no longer renders Campaigns or Tools nav items (both live inside the Auto Poster now)", () => {
    const { container } = render(<SidebarContent />);
    expect(container.querySelector('a[href="/campaigns"]')).toBeNull();
    expect(container.querySelector('a[href="/tools"]')).toBeNull();
    expect(screen.queryByRole("link", { name: /^tools/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /^campaigns/i })).toBeNull();
  });
});

describe("Sidebar · roadmap still loading", () => {
  it("renders items unlocked (no false-locked flash) while steps are null", () => {
    stubRoadmap(null);
    render(<SidebarContent />);

    const link = screen.getByRole("link", { name: "Finances" });
    expect(link.getAttribute("href")).toBe("/finances");
    expect(link.getAttribute("aria-disabled")).toBeNull();
  });
});
