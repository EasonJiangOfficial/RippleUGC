// @vitest-environment jsdom
/**
 * Sidebar · Referrals moved from the nav bar into the account dropdown.
 *
 * Owner directive (2026-08-01): "move the referrals item from the nav bar
 * into this modal" — "this modal" being the account dropdown that opens off
 * the sidebar's profile button (Settings / Manage Subscription / Dark Mode /
 * Log Out).
 *
 * `Sidebar.tsx` reads `NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED` at MODULE load
 * time (`referralsNavItem` is a top-level const), so each case here resets
 * the module registry and re-imports after setting `process.env` — a plain
 * top-of-file mock can't flip that per test.
 */
// ⛳ The "plan" step ("Open your planner") was REMOVED from the roadmap on
// 2026-08-27 (owner: *"open planner shouldnt even be a step"*). Every
// NAV_RULES entry it carried moved to "accounts", the surviving
// prerequisite. These cases assert the same property against that step.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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

const mockToastInfo = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: mockToastInfo,
    dismiss: vi.fn(),
  }),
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

/** Full step set, all UNLOCKED by default — the "accounts" step is the one
 *  Referrals is gated on (NAV_RULES["/referrals"] === "accounts").
 *
 *  UPDATED 2026-08-08: the "drive" step (2nd entry, always `skipped: true`
 *  here) was removed with the Google Drive onboarding requirement. It gated
 *  nothing — Referrals waits on "accounts" and always did. */
function buildSteps(
  overrides: Partial<Record<CreatorOnboardingStep["id"], Partial<CreatorOnboardingStep>>> = {},
): CreatorOnboardingStep[] {
  const base: CreatorOnboardingStep[] = [
    { id: "campaign", title: "Set up your campaign", description: "d", href: "/campaigns", completed: true, skipped: false },
    { id: "accounts", title: "Connect your accounts", description: "d", href: "/accounts", completed: true, skipped: false },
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
          // FREE gets none of the entitlement fields — it is in no set in
          // lib/plan-entitlement.ts.
          softwareFeaturesAvailable: false,
          inspirationAvailable: false,
        }),
    });
  }
  return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
});

const ORIGINAL_FLAG = process.env.NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED;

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
  stubRoadmap(buildSteps());
});

afterEach(() => {
  if (ORIGINAL_FLAG === undefined) delete process.env.NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED;
  else process.env.NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED = ORIGINAL_FLAG;
  vi.resetModules();
});

/** Re-imports Sidebar fresh so its module-level `referralsNavItem` picks up
 *  the `process.env` flag set just before calling this. */
async function importSidebarWithFlag(enabled: boolean) {
  vi.resetModules();
  if (enabled) process.env.NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED = "true";
  else delete process.env.NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED;
  const mod = await import("@/components/layout/Sidebar");
  return mod.SidebarContent;
}

describe("Sidebar · Referrals lives in the account dropdown, not the nav", () => {
  it("FLAG ON, unlocked: Referrals is absent from the nav and present, unlocked, in the dropdown", async () => {
    const SidebarContent = await importSidebarWithFlag(true);
    render(<SidebarContent />);

    // Not in the main nav list.
    const nav = screen.getByTestId("sidebar-nav");
    expect(nav.querySelector('a[href="/referrals"]')).toBeNull();

    // Open the account dropdown.
    fireEvent.click(screen.getByRole("button", { name: "User menu" }));

    const link = screen.getByRole("link", { name: "Referrals" });
    expect(link.getAttribute("href")).toBe("/referrals");
    expect(link.getAttribute("aria-disabled")).toBeNull();
    expect(link.querySelector("svg.lucide-lock")).toBeNull();

    // Placement: above the divider — Referrals precedes Log Out in DOM order.
    const logOut = screen.getByRole("button", { name: /log out/i });
    expect(link.compareDocumentPosition(logOut) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // ⛳ MOVED. This asserted the lock through the deleted "plan" step, whose copy
  // was "Plan your first week". Owner 2026-08-27: *"open planner shouldnt even
  // be a step"* — NAV_RULES["/referrals"] now names "accounts", so the surviving
  // property (a locked Referrals row is greyed, href-neutral, shows a padlock,
  // swallows the click, and TOASTS the blocking step by name) is unchanged; only
  // the step doing the blocking, and therefore the toast copy, moved.
  it("FLAG ON, onboarding-locked (accounts step incomplete): Referrals renders greyed in the dropdown and click never navigates", async () => {
    const SidebarContent = await importSidebarWithFlag(true);
    stubRoadmap(buildSteps({ accounts: { completed: false, skipped: false } }));
    render(<SidebarContent />);

    fireEvent.click(screen.getByRole("button", { name: "User menu" }));

    const link = screen.getByRole("link", { name: "Referrals" });
    expect(link.getAttribute("href")).toBe("#");
    expect(link.getAttribute("aria-disabled")).toBe("true");
    expect(link.className).toMatch(/opacity-40/);
    expect(link.querySelector("svg.lucide-lock")).toBeTruthy();

    const notPrevented = fireEvent.click(link);
    expect(notPrevented).toBe(false); // preventDefault fired — no navigation
    expect(mockToastInfo).toHaveBeenCalledWith(
      expect.stringContaining("Locked: Connect your accounts to unlock"),
    );
  });

  it("FLAG OFF: Referrals is absent from both the nav and the dropdown", async () => {
    const SidebarContent = await importSidebarWithFlag(false);
    const { container } = render(<SidebarContent />);

    fireEvent.click(screen.getByRole("button", { name: "User menu" }));

    expect(screen.queryByRole("link", { name: "Referrals" })).toBeNull();
    expect(container.querySelector('a[href="/referrals"]')).toBeNull();
    // The rest of the dropdown is unaffected.
    expect(screen.getByRole("link", { name: /settings/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /log out/i })).toBeTruthy();
  });

  it("nav order (2026-08-01 owner ask): Inspiration sits directly under Auto Poster; Analytics moved down", async () => {
    const SidebarContent = await importSidebarWithFlag(false);
    // Inspiration is proOnly — force PRO so it actually renders for this check.
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      if (String(url).includes("/api/user/plan")) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              plan: "PRO",
              trialUser: false,
              trial: { isTrialing: false, trialExpired: false, daysLeft: 0 },
              // A genuinely paying PRO fixture (never trialing) — real
              // isProTierFeatureEligible would admit it.
              proFeaturesAvailable: true,
              softwareFeaturesAvailable: true,
              // ⛳ 2026-09-03: Inspiration's `proOnly` nav filter reads THIS
              // field now (owner: *"limit the inspiration page to pro and max
              // plan no lite"*). Without it the Inspiration link this test
              // waits for would never render. It is `true` here because the
              // fixture is a paying PRO account, which today's ruling admits.
              inspirationAvailable: true,
            }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    render(<SidebarContent />);

    await screen.findByRole("link", { name: "Inspiration" });
    const nav = screen.getByTestId("sidebar-nav");
    const links = Array.from(nav.querySelectorAll("a")).map((a) => a.textContent);
    const autoPosterIdx = links.findIndex((t) => t?.includes("Auto Poster"));
    const roadmapIdx = links.findIndex((t) => t?.includes("Onboarding"));
    const inspirationIdx = links.findIndex((t) => t?.includes("Inspiration"));
    const analyticsIdx = links.findIndex((t) => t?.includes("Analytics"));

    expect(autoPosterIdx).toBeGreaterThanOrEqual(0);
    // ⬅️ "Onboarding" is the FIRST row, above Auto Poster (owner, 2026-08-26:
    // "move onboarding to the top"). It was added between Auto Poster and
    // Inspiration earlier the same day, so this assertion has moved twice; the
    // shape below is deliberately RELATIVE so a third move does not need a
    // third edit here.
    //
    // The 2026-08-01 directive this case actually pins is itself relative
    // ("Inspiration sits directly under Auto Poster; Analytics moved down"),
    // and BOTH halves still hold: Inspiration directly follows Auto Poster now
    // that Onboarding has moved off that seam, and Analytics is still below it.
    expect(roadmapIdx).toBe(0);
    expect(autoPosterIdx).toBe(roadmapIdx + 1);
    expect(inspirationIdx).toBe(autoPosterIdx + 1);
    expect(analyticsIdx).toBeGreaterThan(inspirationIdx);
  });
});
