// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: { user: { teamRole: "EDITOR" } },
  }),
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

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  // Any non-exempt path — this suite is about nav rendering, not the
  // onboarding lock, so the onboarding hook below is mocked to a CONFIRMED
  // complete roadmap and the lock effect never fires either way.
  usePathname: () => "/editor/dashboard",
}));

vi.mock("@/lib/editor/session", () => ({
  sessionIsEditor: () => true,
  sessionIsHeadEditor: () => false,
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
    children,
  }: {
    roleLabel: string;
    navItems: { name: string; href: string }[];
    assigneeNav?: { sectionLabel: string };
    mobileBadge?: React.ReactNode;
    children: React.ReactNode;
  }) => (
    <div data-testid="workspace-shell" data-role={roleLabel}>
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
  it("renders WorkspaceShell with the assigned-clients section and Dashboard, and no Overall link", () => {
    render(
      <EditorLayout>
        <div>child</div>
      </EditorLayout>,
    );

    expect(screen.getByTestId("workspace-shell")).toHaveAttribute(
      "data-role",
      "Editor",
    );
    // Renamed from "Your students" — owner, verbatim: "it should be your
    // clients not students" (the NAV section label specifically; the
    // dashboard card uses the separate "Assigned clients" string).
    expect(screen.getByText("Your clients")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute(
      "href",
      "/editor/dashboard",
    );
    // "Overall" was merged into Dashboard (2026-08-14) — the nav no longer
    // offers it. /editor/overall still resolves, as a redirect.
    expect(screen.queryByRole("link", { name: "Overall" })).toBeNull();
    expect(screen.getByText("child")).toBeInTheDocument();
  });

  it("adds a Course link (v2/editor-course, no route assertion — that branch isn't merged here) placed after Earnings", () => {
    render(
      <EditorLayout>
        <div>child</div>
      </EditorLayout>,
    );

    const courseLink = screen.getByRole("link", { name: "Course" });
    expect(courseLink).toHaveAttribute("href", "/editor/course");

    const earningsLink = screen.getByRole("link", { name: "Earnings" });
    expect(
      earningsLink.compareDocumentPosition(courseLink) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("adds a Roadmap link (owner: editor roadmap in admin) pointing at /editor/roadmap", () => {
    render(
      <EditorLayout>
        <div>child</div>
      </EditorLayout>,
    );

    expect(screen.getByRole("link", { name: "Roadmap" })).toHaveAttribute(
      "href",
      "/editor/roadmap",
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
