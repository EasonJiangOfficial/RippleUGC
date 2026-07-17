// @vitest-environment jsdom
/**
 * Sidebar · redesign Phase 0 — nav reachability quick-win.
 *
 * Pins the nav-array wiring added for the P0 orphan pages that previously had
 * ZERO inbound nav Link/href:
 *   - Creator: /dashboard/profile ("Profile & Portfolio"), /video-feedback
 *     ("Video Feedback", MAX-tier gated), /accounts ("Accounts") — all three
 *     were previously reachable ONLY as tabs inside the Tools junk-drawer
 *     (components/creator/CreatorToolsHub.tsx).
 *   - Brand: /brand/approvals ("Approvals").
 *   - Community: /community/warmup-qa ("Warmup QA").
 * Also pins the isToolsRoute active-highlight rewire (Tools no longer steals
 * the active state from the three routes it used to lump in — /dashboard
 * /portfolio and /dashboard/inbox now roll up under the new Profile &
 * Portfolio item instead) and that the onboarding-lock (applyOnboardingLock/
 * NAV_RULES) and MAX-tier plan gate (hasMaxAccess, mirroring hasProAccess one
 * tier up) apply correctly to the new items.
 *
 * NOT added (see redesign-program-plan.md CONCERNS, and code comments at the
 * add sites): a community "Approvals" item (app/brand/layout.tsx explicitly
 * bounces COMMUNITY-org sessions away from /brand/approvals — there is no
 * community route to mirror), and brand/community "Campaigns" nav entries
 * (deferred to Phase 6 to avoid a dead link — no list route exists yet).
 * This file also pins those two as ABSENT so a later phase can't silently
 * reintroduce a dangling link without a test noticing.
 *
 * framer-motion is mocked with a CACHED per-tag proxy (uncached proxies
 * remount subtrees per render — a known flake source, matches the other
 * Sidebar test files in this directory).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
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

let mockPathname = "/dashboard";
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

const mockUseSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({ useSession: () => mockUseSession() }));
vi.mock("@/lib/auth/logout", () => ({ fullLogout: vi.fn() }));
vi.mock("@/lib/theme-context", () => ({ useTheme: () => ({ theme: "dark", toggle: vi.fn() }) }));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }),
}));

let mockImpersonation: { impersonating: boolean; name: string | null; image: string | null } = {
  impersonating: false,
  name: null,
  image: null,
};
vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => mockImpersonation,
}));
vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => ({
    impersonating: false,
    target: null,
    loading: false,
    status: "not-impersonating",
    retry: vi.fn(),
  }),
}));

const mockRoadmapHook = vi.hoisted(() => vi.fn());
vi.mock("@/components/creator/useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: () => mockRoadmapHook(),
}));

import { SidebarContent } from "@/components/layout/Sidebar";

type UserShape = {
  role?: string;
  orgType?: string;
  isCreatorEnabled?: boolean;
  name?: string;
  email?: string;
  teamMemberships?: { orgType?: string; role?: string }[];
};

function stubSession(user: UserShape) {
  mockUseSession.mockReturnValue({
    data: { user: { id: "u-1", name: "Test User", email: "u@x.test", ...user } },
    status: "authenticated",
    update: vi.fn().mockResolvedValue(undefined),
  });
}

function href(container: HTMLElement, path: string): Element | null {
  return container.querySelector(`a[href="${path}"]`);
}

/** Full 5-step onboarding roadmap, all UNLOCKED by default. */
function buildSteps(
  overrides: Partial<Record<CreatorOnboardingStep["id"], Partial<CreatorOnboardingStep>>> = {},
): CreatorOnboardingStep[] {
  const base: CreatorOnboardingStep[] = [
    { id: "campaign", title: "Set up your campaign", description: "d", href: "/campaigns", completed: true, skipped: false },
    { id: "drive", title: "Connect Google Drive", description: "d", href: "/posts/create", completed: true, skipped: true },
    { id: "accounts", title: "Connect your accounts", description: "d", href: "/accounts", completed: true, skipped: false },
    { id: "plan", title: "Plan your first week", description: "d", href: "/posts/create", completed: true, skipped: false },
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

const fetchMock = vi.fn();

function stubPlan(plan: string, trialing = false) {
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    if (String(url).includes("/api/user/plan")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            plan,
            trialUser: trialing,
            trial: { isTrialing: trialing, trialExpired: false, daysLeft: trialing ? 7 : 0 },
          }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPathname = "/dashboard";
  mockImpersonation = { impersonating: false, name: null, image: null };
  vi.stubGlobal("fetch", fetchMock);
  stubPlan("FREE");
  stubRoadmap(buildSteps());
});

describe("Sidebar Phase 0 · orphan-link guard — every new nav href resolves to a real route", () => {
  const APP_DIR = path.resolve(process.cwd(), "app");

  function routeExists(routePath: string): boolean {
    const segments = routePath.split("/").filter(Boolean);
    const dir = path.join(APP_DIR, ...segments);
    return fs.existsSync(path.join(dir, "page.tsx"));
  }

  it.each([
    "/dashboard/profile",
    "/video-feedback",
    "/accounts",
    "/brand/approvals",
    "/community/warmup-qa",
  ])("%s has a page.tsx under app/", (route) => {
    expect(routeExists(route)).toBe(true);
  });
});

describe("Sidebar Phase 0 · orphan-link regression — creator", () => {
  it("a MAX creator sees all three new dedicated nav items with correct hrefs", async () => {
    stubSession({ role: "CREATOR" });
    stubPlan("MAX");
    const { container } = render(<SidebarContent />);

    await waitFor(() => expect(href(container, "/video-feedback")).toBeTruthy());
    expect(href(container, "/dashboard/profile")).toBeTruthy();
    expect(href(container, "/accounts")).toBeTruthy();

    expect(screen.getByRole("link", { name: /profile & portfolio/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /video feedback/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Accounts" })).toBeTruthy();
  });

  it("a brand session does NOT see any of the three new creator items", () => {
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: false });
    mockPathname = "/brand/dashboard";
    const { container } = render(<SidebarContent />);

    expect(href(container, "/dashboard/profile")).toBeNull();
    expect(href(container, "/video-feedback")).toBeNull();
    expect(href(container, "/accounts")).toBeNull();
  });

  it("a community session does NOT see any of the three new creator items", () => {
    stubSession({ role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: false });
    mockPathname = "/community/dashboard";
    const { container } = render(<SidebarContent />);

    expect(href(container, "/dashboard/profile")).toBeNull();
    expect(href(container, "/video-feedback")).toBeNull();
    expect(href(container, "/accounts")).toBeNull();
  });
});

describe("Sidebar Phase 0 · orphan-link regression — brand Approvals", () => {
  it("a brand session sees the Approvals item pointed at /brand/approvals", () => {
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: false });
    mockPathname = "/brand/dashboard";
    const { container } = render(<SidebarContent />);

    const link = href(container, "/brand/approvals");
    expect(link).toBeTruthy();
    expect(screen.getByRole("link", { name: "Approvals" })).toBeTruthy();
  });

  it("a community session does NOT see the brand Approvals item (no community route exists — see CONCERNS)", () => {
    stubSession({ role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: false });
    mockPathname = "/community/dashboard";
    const { container } = render(<SidebarContent />);
    expect(href(container, "/brand/approvals")).toBeNull();
  });
});

describe("Sidebar Phase 0 · orphan-link regression — community Warmup QA", () => {
  it("a community session sees the Warmup QA item pointed at /community/warmup-qa", () => {
    stubSession({ role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: false });
    mockPathname = "/community/dashboard";
    const { container } = render(<SidebarContent />);

    const link = href(container, "/community/warmup-qa");
    expect(link).toBeTruthy();
    expect(screen.getByRole("link", { name: /warmup qa/i })).toBeTruthy();
  });

  it("a brand session does NOT see the community Warmup QA item", () => {
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: false });
    mockPathname = "/brand/dashboard";
    const { container } = render(<SidebarContent />);
    expect(href(container, "/community/warmup-qa")).toBeNull();
  });
});

describe("Sidebar Phase 0 · Campaigns nav entry deferred to Phase 6 (no dead link)", () => {
  it("brand nav has no dedicated brand-campaigns list link", () => {
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: false });
    mockPathname = "/brand/dashboard";
    const { container } = render(<SidebarContent />);
    // The brand nav's only "Campaigns"-shaped surface today is the creator's
    // /campaigns item, which a pure brand-only session never sees at all —
    // asserting THAT absence (already covered above) plus no brand-scoped
    // campaigns route existing yet is the actual regression guard here.
    expect(container.querySelector('a[href^="/brand/campaigns"]')).toBeNull();
  });

  it("community nav has no dedicated community-campaigns list link", () => {
    stubSession({ role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: false });
    mockPathname = "/community/dashboard";
    const { container } = render(<SidebarContent />);
    expect(container.querySelector('a[href^="/community/campaigns"]')).toBeNull();
  });
});

describe("Sidebar Phase 0 · MAX-gating filter negative (Video Feedback)", () => {
  it("a FREE creator does NOT see Video Feedback (filtered out, not locked-visible)", async () => {
    stubSession({ role: "CREATOR" });
    stubPlan("FREE");
    render(<SidebarContent />);

    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/user/plan"))).toBe(true),
    );
    expect(screen.queryByRole("link", { name: /video feedback/i })).toBeNull();
  });

  it("a PRO creator (below MAX) does NOT see Video Feedback — proOnly !== maxOnly", async () => {
    stubSession({ role: "CREATOR" });
    stubPlan("PRO");
    render(<SidebarContent />);

    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/user/plan"))).toBe(true),
    );
    // Sanity: PRO DOES unlock the existing proOnly item (Inspiration) —
    // proves the plan fetch actually resolved before asserting the negative.
    expect(screen.getByRole("link", { name: /inspiration/i })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /video feedback/i })).toBeNull();
  });

  it("a MAX creator sees Video Feedback", async () => {
    stubSession({ role: "CREATOR" });
    stubPlan("MAX");
    render(<SidebarContent />);
    expect(await screen.findByRole("link", { name: /video feedback/i })).toBeTruthy();
  });

  it("an ULTRA creator sees Video Feedback", async () => {
    stubSession({ role: "CREATOR" });
    stubPlan("ULTRA");
    render(<SidebarContent />);
    expect(await screen.findByRole("link", { name: /video feedback/i })).toBeTruthy();
  });

  it("an ADMIN-plan creator sees Video Feedback", async () => {
    stubSession({ role: "CREATOR" });
    stubPlan("ADMIN");
    render(<SidebarContent />);
    expect(await screen.findByRole("link", { name: /video feedback/i })).toBeTruthy();
  });

  it("a trialing FREE creator sees Video Feedback (trial resolves to MAX, lib/plan.ts:108)", async () => {
    stubSession({ role: "CREATOR" });
    stubPlan("FREE", /* trialing */ true);
    render(<SidebarContent />);
    expect(await screen.findByRole("link", { name: /video feedback/i })).toBeTruthy();
  });

  it("MUTATION-SMOKE anchor: Accounts and Profile & Portfolio are NOT plan-gated (unlike Video Feedback)", async () => {
    stubSession({ role: "CREATOR" });
    stubPlan("FREE");
    const { container } = render(<SidebarContent />);
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/user/plan"))).toBe(true),
    );
    expect(href(container, "/accounts")).toBeTruthy();
    expect(href(container, "/dashboard/profile")).toBeTruthy();
  });
});

describe("Sidebar Phase 0 · active-state rewire (isToolsRoute)", () => {
  it("/video-feedback highlights the Video Feedback item, NOT Tools", async () => {
    stubSession({ role: "CREATOR" });
    stubPlan("MAX");
    mockPathname = "/video-feedback";
    render(<SidebarContent />);

    const feedbackLink = await screen.findByRole("link", { name: /video feedback/i });
    const toolsLink = screen.getByRole("link", { name: "Tools" });
    expect(feedbackLink.className).toMatch(/text-blue-700/);
    expect(toolsLink.className).not.toMatch(/text-blue-700/);
  });

  it("/accounts highlights the Accounts item, NOT Tools", async () => {
    stubSession({ role: "CREATOR" });
    stubPlan("MAX");
    mockPathname = "/accounts";
    render(<SidebarContent />);

    const accountsLink = await screen.findByRole("link", { name: "Accounts" });
    const toolsLink = screen.getByRole("link", { name: "Tools" });
    expect(accountsLink.className).toMatch(/text-blue-700/);
    expect(toolsLink.className).not.toMatch(/text-blue-700/);
  });

  it("/dashboard/portfolio highlights the Profile & Portfolio item, NOT Tools", async () => {
    stubSession({ role: "CREATOR" });
    stubPlan("MAX");
    mockPathname = "/dashboard/portfolio";
    render(<SidebarContent />);

    const profileLink = await screen.findByRole("link", { name: /profile & portfolio/i });
    const toolsLink = screen.getByRole("link", { name: "Tools" });
    expect(profileLink.className).toMatch(/text-blue-700/);
    expect(toolsLink.className).not.toMatch(/text-blue-700/);
  });

  it("/dashboard/inbox highlights the Profile & Portfolio item, NOT Tools", async () => {
    stubSession({ role: "CREATOR" });
    stubPlan("MAX");
    mockPathname = "/dashboard/inbox";
    render(<SidebarContent />);

    const profileLink = await screen.findByRole("link", { name: /profile & portfolio/i });
    const toolsLink = screen.getByRole("link", { name: "Tools" });
    expect(profileLink.className).toMatch(/text-blue-700/);
    expect(toolsLink.className).not.toMatch(/text-blue-700/);
  });

  it("/tools itself still highlights Tools (regression: isToolsRoute isn't dead)", () => {
    stubSession({ role: "CREATOR" });
    mockPathname = "/tools";
    render(<SidebarContent />);

    const toolsLink = screen.getByRole("link", { name: "Tools" });
    expect(toolsLink.className).toMatch(/text-blue-700/);
  });
});

describe("Sidebar Phase 0 · onboarding-lock preserved on new items", () => {
  it("Accounts renders greyed/locked when the 'campaign' step is incomplete (NAV_RULES: /accounts -> campaign)", () => {
    stubSession({ role: "CREATOR" });
    stubRoadmap(buildSteps({ campaign: { completed: false, skipped: false } }));
    render(<SidebarContent />);

    // Locked items get an aria-label of `${name} — ${reason}`, which changes
    // the accessible name — an exact-string query for "Accounts" would miss
    // it, so match on the name prefix like the existing onboarding-lock
    // suite does.
    const link = screen.getByRole("link", { name: /^Accounts/ });
    expect(link.getAttribute("href")).toBe("#");
    expect(link.getAttribute("aria-disabled")).toBe("true");
    expect(link.getAttribute("title")).toBe("Locked — Set up your campaign to unlock");
    expect(link.className).toMatch(/opacity-40/);
  });

  it("Video Feedback renders greyed/locked when the 'publish' step is incomplete (NAV_RULES: /video-feedback -> publish)", async () => {
    stubSession({ role: "CREATOR" });
    stubPlan("MAX");
    stubRoadmap(buildSteps({ publish: { completed: false, skipped: false } }));
    render(<SidebarContent />);

    const link = await screen.findByRole("link", { name: /video feedback/i });
    expect(link.getAttribute("href")).toBe("#");
    expect(link.getAttribute("aria-disabled")).toBe("true");
    expect(link.getAttribute("title")).toBe("Locked — Publish your first video to unlock");
  });

  it("Profile & Portfolio is NEVER locked — /dashboard/profile has no NAV_RULES entry (fail-open, Phase 4 builds the real hub)", () => {
    stubSession({ role: "CREATOR" });
    stubRoadmap(buildSteps({ publish: { completed: false, skipped: false }, campaign: { completed: false, skipped: false } }));
    render(<SidebarContent />);

    const link = screen.getByRole("link", { name: /profile & portfolio/i });
    expect(link.getAttribute("href")).toBe("/dashboard/profile");
    expect(link.getAttribute("aria-disabled")).toBeNull();
  });

  it("Accounts is a normal unlocked link once the campaign step completes", () => {
    stubSession({ role: "CREATOR" });
    stubRoadmap(buildSteps({ campaign: { completed: true, skipped: false } }));
    render(<SidebarContent />);

    const link = screen.getByRole("link", { name: "Accounts" });
    expect(link.getAttribute("href")).toBe("/accounts");
    expect(link.getAttribute("aria-disabled")).toBeNull();
  });
});

describe("Sidebar Phase 0 · impersonation nav resolution unchanged", () => {
  it("while impersonating, the full creator nav renders Video Feedback UNFILTERED even for a FREE-plan session (matches existing proOnly impersonation behavior)", async () => {
    mockImpersonation = { impersonating: true, name: "Creator X", image: null };
    stubSession({ role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: false });
    stubPlan("FREE");
    const { container } = render(<SidebarContent />);

    // Impersonation renders the target's full creator nav regardless of the
    // impersonating leader's own plan — proven here against a FREE stub, the
    // opposite of what would normally gate Video Feedback.
    await waitFor(() => expect(href(container, "/video-feedback")).toBeTruthy());
    expect(href(container, "/dashboard/profile")).toBeTruthy();
    expect(href(container, "/accounts")).toBeTruthy();
    // No owner/org affordances while impersonating.
    expect(screen.queryByTestId("sidebar-creator-add")).toBeNull();
  });
});
