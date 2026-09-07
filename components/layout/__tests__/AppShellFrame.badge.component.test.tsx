// @vitest-environment jsdom
/**
 * AppShellFrame's MOBILE top-bar badge slot.
 *
 * Owner, verbatim: *"for the editor tag in nav bar it's on mobile view with
 * the hamburger menu where it's not showing up"* — he was looking at THIS bar
 * (hamburger + wordmark, below `lg`), not the desktop sidebar. `badge` is the
 * slot that fixes it.
 *
 * ⚠️ THE DEFAULT MUST BE BYTE-IDENTICAL TO BEFORE. `badge` is optional and
 * every existing caller (brand/community/VA/creator shells, and the editor
 * shell before this change) omits it — so the regression that matters is not
 * "does the badge render", it's "does everything else stay exactly as it
 * was when nobody passes one".
 */
import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { AppShellFrame } from "@/components/layout/AppShellFrame";

function renderFrame(badge?: React.ReactNode) {
  return render(
    <AppShellFrame
      homeHref="/editor/dashboard"
      sidebar={<div>sidebar</div>}
      drawer={<div>drawer</div>}
      sidebarCollapsed={false}
      mobileOpen={false}
      onMobileOpenChange={() => {}}
      topBarActions={<button aria-label="notifications">bell</button>}
      badge={badge}
    >
      <div>page content</div>
    </AppShellFrame>,
  );
}

describe("AppShellFrame — mobile top-bar badge slot", () => {
  it("renders nothing extra when no badge is passed — every shell but one", () => {
    renderFrame();
    const bar = screen.getByTestId("app-shell-mobile-bar");
    expect(within(bar).getByRole("button", { name: "Open menu" })).toBeTruthy();
    expect(within(bar).getByRole("link")).toBeTruthy(); // the wordmark
    expect(within(bar).queryByTestId("editor-mobile-role-badge")).toBeNull();
  });

  it("renders the badge in the mobile bar, beside the wordmark, when passed", () => {
    renderFrame(<span data-testid="editor-mobile-role-badge">Editor</span>);
    const bar = screen.getByTestId("app-shell-mobile-bar");
    const badge = within(bar).getByTestId("editor-mobile-role-badge");
    expect(badge.textContent).toBe("Editor");

    // Structural adjacency: hamburger → wordmark → badge → (right-aligned)
    // notifications. The badge sits with the wordmark, not off in the
    // actions slot, and it does not reorder the hamburger or the actions.
    const hamburger = within(bar).getByRole("button", { name: "Open menu" });
    const wordmarkLink = within(bar).getByRole("link");
    const notifications = within(bar).getByRole("button", {
      name: "notifications",
    });

    expect(
      hamburger.compareDocumentPosition(wordmarkLink) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      wordmarkLink.compareDocumentPosition(badge) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      badge.compareDocumentPosition(notifications) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("the wordmark+badge group can shrink (the wordmark clips first)", () => {
    renderFrame(
      <span data-testid="editor-mobile-role-badge" className="shrink-0">
        Editor
      </span>,
    );
    const badge = screen.getByTestId("editor-mobile-role-badge");
    const group = badge.parentElement!;
    expect(group.className).toMatch(/min-w-0/);
  });
});
