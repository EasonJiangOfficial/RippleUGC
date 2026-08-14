// @vitest-environment jsdom
/**
 * `WorkspaceShell` → `AppShellFrame` wiring for the mobile-bar badge.
 *
 * This is the seam between the editor layout (which passes `mobileBadge`)
 * and the shell VA also renders through (which does not). Rendering the REAL
 * `WorkspaceShell` and the REAL `AppShellFrame` here — only the sidebar body
 * and the notification inbox are stubbed, since neither has anything to do
 * with the mobile top bar — is what proves the prop actually reaches the DOM
 * rather than merely being accepted by a type.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";

vi.mock("@/components/notifications/NotificationInbox", () => ({
  NotificationInbox: () => <button aria-label="notifications">bell</button>,
}));

vi.mock("@/components/layout/WorkspaceSidebar", () => ({
  WorkspaceSidebar: () => <div>desktop sidebar</div>,
  WorkspaceSidebarContent: () => <div>drawer nav</div>,
}));

describe("WorkspaceShell — mobileBadge reaches the mobile top bar", () => {
  it("VA-shaped call (no mobileBadge) leaves the mobile bar exactly as before", () => {
    render(
      <WorkspaceShell roleLabel="VA" homeHref="/va/dashboard" navItems={[]}>
        <div>page</div>
      </WorkspaceShell>,
    );
    const bar = screen.getByTestId("app-shell-mobile-bar");
    expect(bar.querySelector('[data-testid="editor-mobile-role-badge"]')).toBeNull();
  });

  it("editor-shaped call (mobileBadge passed) renders it in the mobile bar", () => {
    render(
      <WorkspaceShell
        roleLabel="Editor"
        homeHref="/editor/dashboard"
        navItems={[]}
        mobileBadge={
          <span data-testid="editor-mobile-role-badge">Editor</span>
        }
      >
        <div>page</div>
      </WorkspaceShell>,
    );
    const bar = screen.getByTestId("app-shell-mobile-bar");
    expect(
      bar.querySelector('[data-testid="editor-mobile-role-badge"]')
        ?.textContent,
    ).toBe("Editor");
  });
});
