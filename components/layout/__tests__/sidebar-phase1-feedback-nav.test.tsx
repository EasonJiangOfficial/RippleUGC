// @vitest-environment jsdom
/**
 * Sidebar · redesign Phase 1 — "Feedback Received" nav entry.
 *
 * Pins the nav-array wiring added for the Phase 1 P0 net-new surface
 * (app/dashboard/feedback): a creator-only dedicated item, NOT plan-gated
 * (rejections/revisions can happen on any plan — Discord/Slack auto-feedback
 * requires PRO, but the on-site approval queue rejects on every plan), but
 * onboarding-locked behind the "publish" step exactly like its
 * /dashboard/portfolio and /video-feedback siblings (NAV_RULES).
 *
 * Mirrors the conventions of sidebar-phase0-nav.test.tsx (same framer-motion
 * mock, same stub helpers) — kept as a SEPARATE file per-phase rather than
 * appended to Phase 0's file, matching this repo's one-test-file-per-phase
 * pattern for Sidebar reachability regressions.
 */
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

describe("Sidebar Phase 1 · Feedback Received — reachability", () => {
  it("a FREE creator sees the Feedback Received item pointed at /dashboard/feedback (NOT plan-gated)", () => {
    stubSession({ role: "CREATOR" });
    stubPlan("FREE");
    const { container } = render(<SidebarContent />);

    expect(href(container, "/dashboard/feedback")).toBeTruthy();
    expect(screen.getByRole("link", { name: /feedback received/i })).toBeTruthy();
  });

  it("a MAX creator also sees Feedback Received", () => {
    stubSession({ role: "CREATOR" });
    stubPlan("MAX");
    const { container } = render(<SidebarContent />);
    expect(href(container, "/dashboard/feedback")).toBeTruthy();
  });

  it("a brand session does NOT see Feedback Received", () => {
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: false });
    mockPathname = "/brand/dashboard";
    const { container } = render(<SidebarContent />);
    expect(href(container, "/dashboard/feedback")).toBeNull();
  });

  it("a community session does NOT see Feedback Received", () => {
    stubSession({ role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: false });
    mockPathname = "/community/dashboard";
    const { container } = render(<SidebarContent />);
    expect(href(container, "/dashboard/feedback")).toBeNull();
  });
});

describe("Sidebar Phase 1 · Feedback Received — active state", () => {
  it("/dashboard/feedback highlights the Feedback Received item, NOT Dashboard", () => {
    stubSession({ role: "CREATOR" });
    mockPathname = "/dashboard/feedback";
    render(<SidebarContent />);

    const feedbackLink = screen.getByRole("link", { name: /feedback received/i });
    const dashboardLink = screen.getByRole("link", { name: "Dashboard" });
    expect(feedbackLink.className).toMatch(/text-blue-700/);
    expect(dashboardLink.className).not.toMatch(/text-blue-700/);
  });
});

describe("Sidebar Phase 1 · Feedback Received — onboarding-lock (NAV_RULES: /dashboard/feedback -> publish)", () => {
  it("renders greyed/locked when the 'publish' step is incomplete", () => {
    stubSession({ role: "CREATOR" });
    stubRoadmap(buildSteps({ publish: { completed: false, skipped: false } }));
    render(<SidebarContent />);

    const link = screen.getByRole("link", { name: /^Feedback Received/ });
    expect(link.getAttribute("href")).toBe("#");
    expect(link.getAttribute("aria-disabled")).toBe("true");
    expect(link.getAttribute("title")).toBe("Locked — Publish your first video to unlock");
  });

  it("is a normal unlocked link once the publish step completes", () => {
    stubSession({ role: "CREATOR" });
    stubRoadmap(buildSteps({ publish: { completed: true, skipped: false } }));
    render(<SidebarContent />);

    const link = screen.getByRole("link", { name: "Feedback Received" });
    expect(link.getAttribute("href")).toBe("/dashboard/feedback");
    expect(link.getAttribute("aria-disabled")).toBeNull();
  });
});

describe("Sidebar Phase 1 · impersonation nav resolution unchanged", () => {
  it("while impersonating, the full creator nav renders Feedback Received", async () => {
    mockImpersonation = { impersonating: true, name: "Creator X", image: null };
    stubSession({ role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: false });
    stubPlan("FREE");
    const { container } = render(<SidebarContent />);

    await waitFor(() => expect(href(container, "/dashboard/feedback")).toBeTruthy());
  });
});
