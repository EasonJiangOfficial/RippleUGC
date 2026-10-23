// @vitest-environment jsdom
/**
 * EditorLayout — THE ONBOARDING NAV ROW.
 *
 * Owner, 2026-08-29: *"it should be in the nav bar"*, and *"After the editor
 * completes the onboarding they should be able to dismiss the page and it
 * should disappear"*.
 *
 * Before this row existed `/editor/onboarding` had NO door: an editor reached
 * it only by being bounced there by the workspace lock or by the Discord OAuth
 * callback. This is exactly the wiring that regresses silently, because
 * nothing else on the screen changes when it does.
 *
 * Pins:
 *  - the row is FIRST, and points at /editor/onboarding;
 *  - it is GONE once `display.dismissed` is set;
 *  - it comes BACK when the stamp is cleared (the Settings undo);
 *  - loading / error render no row — CONFIRMED-only, deliberately the opposite
 *    of `creatorRoadmapPutAway`'s fail-open, because a row that flashes on
 *    every page load for an editor who put it away defeats the dismissal;
 *  - ⛔ the row's absence is DISPLAY ONLY: a dismissed editor whose roadmap is
 *    incomplete is still bounced to /editor/onboarding by the lock, which
 *    reads the live predicates and never this stamp.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import type { EditorOnboardingRoadmapStatus } from "@/components/editor/useEditorOnboardingRoadmap";
import type { EditorOnboardingRoadmap } from "@/lib/editor/onboarding-roadmap-shared";

let pathname = "/editor/dashboard";
let roadmapState: {
  status: EditorOnboardingRoadmapStatus;
  roadmap: EditorOnboardingRoadmap | null;
};
const replace = vi.fn();

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: { user: { teamRole: "EDITOR" } },
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  usePathname: () => pathname,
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

vi.mock("@/lib/org/use-preview-role", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return {
    ...actual,
    usePreviewRoleStatus: () => ({
      previewing: false,
      role: null,
      status: "not-previewing" as const,
      retry: vi.fn(),
    }),
  };
});

vi.mock("@/lib/editor/session", () => ({
  sessionIsEditor: () => true,
  sessionIsHeadEditor: () => false,
  EDITOR_STAFF_ROLES: ["EDITOR", "HEAD_EDITOR"],
}));

vi.mock("@/components/editor/useEditorOnboardingRoadmap", () => ({
  useEditorOnboardingRoadmap: () => roadmapState,
}));

vi.mock("@/components/layout/WorkspaceShell", () => ({
  WorkspaceShell: ({
    navItems,
    children,
  }: {
    navItems: { name: string; href: string }[];
    children: React.ReactNode;
  }) => (
    <div data-testid="workspace-shell" data-nav-order={navItems.map((i) => i.href).join(",")}>
      <nav>
        {navItems.map((item) => (
          <a key={item.href} href={item.href}>
            {item.name}
          </a>
        ))}
      </nav>
      {children}
    </div>
  ),
}));

import EditorLayout from "@/app/editor/layout";

function roadmap(overrides: Partial<EditorOnboardingRoadmap> = {}): EditorOnboardingRoadmap {
  return {
    steps: [],
    trail: [],
    done: 3,
    total: 3,
    pct: 100,
    nextStep: null,
    complete: true,
    discord: {
      allowed: true,
      reason: "ok",
      message: "You're in.",
      joinUrl: "https://discord.gg/test",
      actionLabel: "Join the Discord",
      userActionable: false,
    },
    hasDestination: true,
    paypalEmailMasked: "ed****@example.com",
    usPerson: true,
    hasTaxForm: true,
    ...overrides,
  };
}

const renderLayout = () =>
  render(
    <EditorLayout>
      <div>editor-content</div>
    </EditorLayout>,
  );

const onboardingLink = () => screen.queryByRole("link", { name: "Onboarding" });

beforeEach(() => {
  replace.mockReset();
  pathname = "/editor/dashboard";
  roadmapState = { status: "ready", roadmap: roadmap() };
});

describe("EditorLayout — the onboarding nav row", () => {
  it("renders FIRST and points at /editor/onboarding while it is not put away", () => {
    renderLayout();
    expect(onboardingLink()).toHaveAttribute("href", "/editor/onboarding");
    expect(
      screen.getByTestId("workspace-shell").getAttribute("data-nav-order"),
    ).toMatch(/^\/editor\/onboarding,/);
  });

  it("is GONE once the editor has put onboarding away", () => {
    roadmapState = {
      status: "ready",
      roadmap: roadmap({ display: { dismissed: true } }),
    };
    renderLayout();
    expect(onboardingLink()).toBeNull();
    // Every other row is untouched — a dismissal hides one row, not a nav.
    expect(screen.getByRole("link", { name: "Dashboard" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Earnings" })).toBeInTheDocument();
  });

  it("comes BACK when the stamp is cleared (the Settings undo)", () => {
    roadmapState = {
      status: "ready",
      roadmap: roadmap({ display: { dismissed: false } }),
    };
    renderLayout();
    expect(onboardingLink()).toHaveAttribute("href", "/editor/onboarding");
  });

  it("renders no row while the roadmap is still loading", () => {
    roadmapState = { status: "loading", roadmap: null };
    renderLayout();
    expect(onboardingLink()).toBeNull();
  });

  it("renders no row on a failed roadmap read", () => {
    roadmapState = { status: "error", roadmap: null };
    renderLayout();
    expect(onboardingLink()).toBeNull();
  });

  it("⛔ hiding the row is DISPLAY ONLY — a dismissed editor with an incomplete roadmap is still locked to /editor/onboarding", () => {
    roadmapState = {
      status: "ready",
      roadmap: roadmap({ complete: false, display: { dismissed: true } }),
    };
    renderLayout();
    expect(onboardingLink()).toBeNull();
    expect(replace).toHaveBeenCalledWith("/editor/onboarding");
  });
});
