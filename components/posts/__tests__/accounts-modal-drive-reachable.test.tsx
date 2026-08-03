// @vitest-environment jsdom
/**
 * The Drive entry point must never be scrolled out of existence.
 *
 * #1255 deleted the "Set up / Edit Drive" header button and folded Drive
 * auto-posting into this modal. That made the collapsed "Posting source" row
 * the ONLY way to reach it — and the row renders after the entire accounts
 * list inside a `max-h-[75vh] overflow-y-auto` box. With a handful of accounts
 * connected it sits below the fold, so a creator who does not think to scroll
 * a modal sees no Drive option anywhere in the product.
 *
 * Fix: pin the collapsed row to the bottom of the scroll area, and scroll it
 * into view on ANY expansion (not just the `initialSection` deep-link, which
 * no caller uses since #1255).
 *
 * HONEST LIMIT OF THESE TESTS: jsdom does no layout, so "is it actually
 * visible" is not observable here — `sticky` has no computed effect and
 * scrollIntoView is a stub. What is asserted is the mechanism that produces
 * visibility: the positioning classes while collapsed, that they are dropped
 * once expanded (a sticky box taller than its container fights the scroll),
 * and that expanding scrolls the section into view. Real visibility was
 * checked in a browser.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { AccountsModal } from "@/components/posts/AccountsModal";

vi.mock("@/components/accounts/AccountsContent", () => ({
  // Stand-in for a long accounts list — the thing that pushes the row down.
  AccountsContent: () => <div data-testid="accounts-content">accounts</div>,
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
  render(
    <AccountsModal open onClose={() => {}} roadmapSteps={UNLOCKED} />,
  );
  return screen.getByTestId("posting-source-section");
}

describe("the Drive entry point survives a long accounts list", () => {
  it("pins the collapsed row to the bottom of the scrolling body", () => {
    const section = open();
    expect(section.className).toContain("sticky");
    expect(section.className).toContain("bottom-0");
  });

  it("gives the pinned row an opaque background", () => {
    // Account cards scroll underneath it; a transparent row would render as
    // overlapping text rather than as a control.
    expect(open().className).toContain("bg-[var(--surface)]");
  });

  it("stops pinning once expanded, so the form can scroll normally", () => {
    const section = open();
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(section.className).not.toContain("sticky");
  });

  it("scrolls the section into view when the user expands it", async () => {
    // Without this the form grows downward off-screen from the pinned
    // position and the click looks like it did nothing.
    open();
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    // The component schedules it inside requestAnimationFrame, which lands
    // after React has flushed the effect — poll rather than race one frame.
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
  });

  it("still renders the Drive form once expanded", () => {
    open();
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(screen.getByTestId("drive-settings")).toBeInTheDocument();
  });

  it("keeps the row collapsed by default — an ops feature must not greet a new creator", () => {
    open();
    expect(screen.queryByTestId("drive-settings")).toBeNull();
  });
});
