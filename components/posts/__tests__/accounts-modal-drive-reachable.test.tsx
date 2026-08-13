// @vitest-environment jsdom
/**
 * The Drive entry point — now a top-of-modal button, not a scrolled row.
 *
 * History: #1255 deleted the page header's "Set up / Edit Drive" button and
 * folded Drive auto-posting into this modal as a collapsed "Posting source"
 * row. #1256 then had to PIN that row (`sticky bottom-0`) because it was the
 * ONLY way to reach Drive and rendered below the whole accounts list, past
 * the `max-h-[75vh]` scroll fold.
 *
 * Owner, 2026-08-03 (screenshot of the four coloured connect buttons + the
 * pinned row): "have another button beside that for the Google Drive. Right
 * now the Google Drive looks out of place." Drive now gets its own button at
 * the TOP of the modal, beside the "Connect account" dropdown — reachable by
 * construction, so the sticky pin is redundant and removed. These tests move
 * with it: they now pin the NEW entry point (the top button + the panel it
 * reveals) instead of the deleted collapsed row.
 *
 * HONEST LIMIT OF THESE TESTS: jsdom does no layout, so "is it actually
 * visible" is not observable here — scrollIntoView is a stub. What is
 * asserted is the mechanism: the button is always rendered (not pinned,
 * not scrolled away), it is the ONLY Drive entry point, it toggles the panel,
 * and expanding scrolls the panel into view. Real visibility was checked in
 * a browser (see the visual verification pass).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { AccountsModal } from "@/components/posts/AccountsModal";

vi.mock("@/components/accounts/AccountsContent", () => ({
  // Stand-in for the real accounts list + connect dropdown. Accepts
  // `headerAccessory` exactly like the real component does, so the Drive
  // button's placement (beside the dropdown, inside the SAME header row) is
  // exercised the same way production wires it.
  AccountsContent: ({
    headerAccessory,
  }: {
    headerAccessory?: ReactNode;
  }) => (
    <div data-testid="accounts-content">
      accounts
      {headerAccessory}
    </div>
  ),
}));
vi.mock("@/components/posts/DriveAutoPostSettings", () => ({
  DriveAutoPostSettings: () => <div data-testid="drive-settings">drive form</div>,
}));

const scrollIntoView = vi.fn();

beforeEach(() => {
  scrollIntoView.mockClear();
  // jsdom does not implement it; the component calls it via rAF.
  // vitest.setup.ts already stubs it on HTMLElement.prototype, which shadows
  // Element.prototype — patch the same one it did or the spy never sees it.
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
});
afterEach(cleanup);

/** Roadmap steps that leave the accounts surface unlocked. */
const UNLOCKED: never[] = [];

function open() {
  render(<AccountsModal open onClose={() => {}} roadmapSteps={UNLOCKED} />);
  return screen.getByTestId("drive-source-button");
}

describe("Google Drive has exactly one entry point, at the top of the modal", () => {
  it("renders the Drive button beside the accounts content, not below a scroll fold", () => {
    open();
    // Not pinned, not sticky — it's a normal button in the header row.
    const button = screen.getByTestId("drive-source-button");
    expect(button.className).not.toContain("sticky");
    expect(button.tagName).toBe("BUTTON");
  });

  it("is the ONLY Drive entry point in the modal", () => {
    open();
    // Exactly one control that mentions Drive/posting-source anywhere in the
    // modal — no second row, no leftover collapsed disclosure.
    expect(screen.getAllByTestId("drive-source-button")).toHaveLength(1);
    expect(screen.queryByTestId("posting-source-section")).toBeNull();
  });

  it("starts collapsed — an ops feature must not greet a new creator", () => {
    open();
    expect(screen.queryByTestId("drive-settings")).toBeNull();
    expect(screen.getByTestId("drive-source-button")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("clicking it reveals the Drive settings panel", () => {
    const button = open();
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("drive-settings")).toBeInTheDocument();
  });

  it("clicking it again hides the panel", () => {
    const button = open();
    fireEvent.click(button);
    expect(screen.getByTestId("drive-settings")).toBeInTheDocument();
    fireEvent.click(button);
    expect(screen.queryByTestId("drive-settings")).toBeNull();
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("scrolls the revealed panel into view", async () => {
    // The panel still renders below the accounts list; without this the
    // click looks like it did nothing on a long accounts list.
    const button = open();
    fireEvent.click(button);
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
  });
});
