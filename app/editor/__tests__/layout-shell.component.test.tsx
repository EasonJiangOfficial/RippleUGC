// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: { user: { teamRole: "EDITOR" } },
  }),
}));

// No seat preview in these cases. Stubbed rather than left to a real fetch:
// the hook resolves asynchronously, and the guard deliberately WAITS on an
// unresolved answer (bouncing on "we don't know yet" is the blank/bounce bug),
// so an unstubbed hook would hold every one of these at the wait screen.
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

vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => ({
    impersonating: false,
    target: null,
    loading: false,
    status: "not-impersonating",
    retry: vi.fn(),
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  // The layout reads the pathname so its onboarding nudge never redirects an
  // editor who is ALREADY on /editor/onboarding.
  usePathname: () => "/editor/dashboard",
}));

vi.mock("@/lib/editor/session", () => ({
  sessionIsEditor: () => true,
  sessionIsHeadEditor: () => false,
  // The layout gates the seat-preview admission on the canonical staff-role
  // list; a mock that omits it makes the guard crash rather than fail a check.
  EDITOR_STAFF_ROLES: ["EDITOR", "HEAD_EDITOR"],
}));

// This suite renders a session-carried editor and asserts on the shell/nav —
// not on onboarding. A CONFIRMED complete roadmap keeps the (unrelated)
// onboarding-lock effect from firing and keeps this file network-free.
vi.mock("@/components/editor/useEditorOnboardingRoadmap", () => ({
  useEditorOnboardingRoadmap: () => ({
    status: "ready",
    roadmap: { complete: true, steps: [], trail: [], done: 0, total: 0, pct: 100 },
    refresh: vi.fn(),
  }),
}));

vi.mock("@/components/layout/WorkspaceShell", () => ({
  WorkspaceShell: ({
    roleLabel,
    navItems,
    assigneeNav,
    mobileBadge,
    settingsHref,
    children,
  }: {
    roleLabel: string;
    navItems: { name: string; href: string }[];
    assigneeNav?: { sectionLabel: string };
    mobileBadge?: React.ReactNode;
    settingsHref?: string;
    children: React.ReactNode;
  }) => (
    <div
      data-testid="workspace-shell"
      data-role={roleLabel}
      data-settings-href={settingsHref ?? ""}
    >
      {assigneeNav && <span>{assigneeNav.sectionLabel}</span>}
      <nav>
        {navItems.map((item) => (
          <a key={item.href} href={item.href}>
            {item.name}
          </a>
        ))}
      </nav>
      <div data-testid="mobile-badge-slot">{mobileBadge}</div>
      {children}
    </div>
  ),
}));

import EditorLayout from "../layout";

describe("EditorLayout", () => {
  it("renders WorkspaceShell with clients section and Dashboard, no Queue", () => {
    render(
      <EditorLayout>
        <div>child</div>
      </EditorLayout>,
    );

    expect(screen.getByTestId("workspace-shell")).toHaveAttribute(
      "data-role",
      "Editor",
    );
    expect(screen.getByText("Your clients")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute(
      "href",
      "/editor/dashboard",
    );
    // The pool Queue nav row was removed with the Ultra editor pool.
    expect(screen.queryByRole("link", { name: "Queue" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Overall" })).toBeNull();
    expect(screen.getByText("child")).toBeInTheDocument();
  });

  /**
   * ⚠️ RE-EXPRESSED, NOT DELETED (owner, 2026-08-27). These tests used to
   * assert that Course and Roadmap were PRESENT, each on its own earlier owner
   * directive. The owner overruled them, verbatim: *"why si the editor seeing
   * roadmap, course, resources, group calls, and settings, all these things
   * are org side"*. The contract inverted, so the assertions invert with it —
   * the rows must now be ABSENT, and this file is what stops them drifting
   * back in when someone reads the original directive in git history.
   *
   * ⚠️ "Resources" IS NO LONGER IN THIS LIST. Later the same day the owner
   * reversed that one route specifically: *"editor resoruces keep, recorded
   * calls get rid of"*. Its presence is pinned by the test below. "Group
   * calls" stays absent for the stronger reason that its page is now DELETED.
   *
   * The Course and Roadmap ROUTES are untouched and still serve; only their
   * nav rows are gone. See the tombstone block above EDITOR_NAV in
   * app/editor/layout.tsx.
   */
  it.each(["Course", "Roadmap", "Group calls"])(
    "does NOT show a %s nav row (owner 2026-08-27: these are org side)",
    (name) => {
      render(
        <EditorLayout>
          <div>child</div>
        </EditorLayout>,
      );

      expect(screen.queryByRole("link", { name })).toBeNull();
    },
  );

  /**
   * Owner, 2026-08-27: *"editor resoruces keep, recorded calls get rid of"* —
   * a reversal of the nav cut for this ONE route. It is not chrome: it is the
   * same org Resources library and builder the leader uses, and the middleware
   * confinement (middleware.ts:553) bounces a confined editor off every page
   * outside /editor, so this nav row is the ONLY door to it. Deleting this
   * test would let the row be swept up again by the "all these things are org
   * side" ruling it is exempt from.
   */
  it("DOES show the Resources nav row (owner 2026-08-27 kept this one)", () => {
    render(
      <EditorLayout>
        <div>child</div>
      </EditorLayout>,
    );

    expect(screen.getByRole("link", { name: "Resources" })).toHaveAttribute(
      "href",
      "/editor/resources",
    );
  });

  /**
   * Owner, same day: *"editor settings shoudl be in the [account] popup"*.
   * MOVED, not removed — so this asserts BOTH halves at this layer: gone from
   * the nav, and handed to the shell as `settingsHref`. That the shell then
   * renders it inside the popup is pinned on the real component, in
   * components/layout/__tests__/workspace-sidebar-nav.test.tsx.
   */
  it("moves Settings out of the nav and passes it to the shell as settingsHref", () => {
    render(
      <EditorLayout>
        <div>child</div>
      </EditorLayout>,
    );

    expect(screen.queryByRole("link", { name: "Settings" })).toBeNull();
    expect(screen.getByTestId("workspace-shell")).toHaveAttribute(
      "data-settings-href",
      "/editor/settings",
    );
  });

  // Owner, verbatim: "for the editor tag in nav bar it's on mobile view with
  // the hamburger menu where it's not showing up". This proves the EDITOR
  // layout actually PASSES a mobile-bar badge into WorkspaceShell — the DOM
  // wiring from WorkspaceShell's `mobileBadge` prop into the real mobile top
  // bar is covered separately (WorkspaceShell.mobile-badge.component.test.tsx,
  // AppShellFrame.badge.component.test.tsx), and VA's layout (which never
  // passes `mobileBadge`) is proven unaffected there too.
  it("passes an EDITOR mobile-bar badge into WorkspaceShell", () => {
    render(
      <EditorLayout>
        <div>child</div>
      </EditorLayout>,
    );
    expect(screen.getByTestId("mobile-badge-slot").textContent).toMatch(
      /editor/i,
    );
  });
});
