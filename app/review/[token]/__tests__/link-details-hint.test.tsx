// @vitest-environment jsdom
/**
 * Regression test for the review page's link-details (eye icon) control.
 *
 * THE BUG THIS PINS: the control shipped as a Radix Tooltip, which opens on
 * pointer hover and keyboard focus ONLY — and which deliberately suppresses
 * focus arriving right after a pointer-down (so tooltips don't flash open on
 * click). A touch device has no hover, and a tap IS that suppressed
 * pointer-then-focus sequence, so tapping the eye did nothing and the expiry
 * date was unreachable on a phone.
 *
 * /review/[token] is a PUBLIC link a brand opens from a message — mostly on a
 * phone — so "inert on touch" meant the information was effectively missing for
 * most of its real audience.
 *
 * The TOUCH test is the one that fails against a Tooltip implementation. The
 * mouse tests guard the owner's explicitly requested hover behaviour, so a
 * future fix for one input type can't silently drop the other.
 *
 * Input type is driven through user-event's pointer API rather than hand-built
 * events: `user.click()` emulates a MOUSE, so using it for the "touch" case
 * would fire the hover handler AND the click and toggle the popover straight
 * back shut — a green-looking test that proves nothing. `[TouchA]` emits real
 * `pointerType: "touch"` events.
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LinkDetailsHint } from "../link-details-hint";

const TEXT = "Anyone with this link can respond. It expires Aug 8, 2026.";

afterEach(cleanup);

const trigger = () => screen.getByRole("button", { name: /link details/i });
const shown = () => screen.queryByText(TEXT);

describe("LinkDetailsHint", () => {
  it("reveals the details on TAP (touch) — the reported failure", async () => {
    const user = userEvent.setup();
    render(<LinkDetailsHint text={TEXT} />);
    expect(shown()).not.toBeInTheDocument();

    await user.pointer({ keys: "[TouchA]", target: trigger() });

    await waitFor(() => expect(screen.getByText(TEXT)).toBeInTheDocument());
  });

  it("reveals the details on mouse hover (the requested desktop behaviour)", async () => {
    const user = userEvent.setup();
    render(<LinkDetailsHint text={TEXT} />);
    expect(shown()).not.toBeInTheDocument();

    await user.hover(trigger());

    await waitFor(() => expect(screen.getByText(TEXT)).toBeInTheDocument());
  });

  it("hides again when the mouse leaves", async () => {
    const user = userEvent.setup();
    render(<LinkDetailsHint text={TEXT} />);

    await user.hover(trigger());
    await waitFor(() => expect(screen.getByText(TEXT)).toBeInTheDocument());

    await user.unhover(trigger());
    await waitFor(() => expect(shown()).not.toBeInTheDocument());
  });

  it("is reachable by keyboard", async () => {
    const user = userEvent.setup();
    render(<LinkDetailsHint text={TEXT} />);

    await user.tab();
    expect(trigger()).toHaveFocus();

    await user.keyboard("{Enter}");

    await waitFor(() => expect(screen.getByText(TEXT)).toBeInTheDocument());
  });

  it("exposes an accessible name rather than a bare icon", () => {
    render(<LinkDetailsHint text={TEXT} />);
    expect(trigger()).toBeInTheDocument();
  });
});

/**
 * Radix Popover moves focus into its content on open and restores it to the
 * trigger on close. Correct for a deliberate open; WRONG for hover — this page
 * has a feedback textarea inches from the icon, so a mouse merely passing over
 * it while someone typed would yank the caret out of their sentence.
 */
describe("LinkDetailsHint — hovering must not disturb focus", () => {
  function WithNeighbour() {
    return (
      <div>
        <textarea aria-label="Feedback for the creator" />
        <LinkDetailsHint text={TEXT} />
      </div>
    );
  }

  it("leaves the caret in the textarea across a hover in AND out", async () => {
    const user = userEvent.setup();
    render(<WithNeighbour />);

    const box = screen.getByRole("textbox", { name: /feedback/i });
    await user.click(box);
    await user.keyboard("half a sentence");
    expect(box).toHaveFocus();

    await user.hover(trigger());
    await waitFor(() => expect(screen.getByText(TEXT)).toBeInTheDocument());
    expect(box).toHaveFocus(); // open must not pull focus in

    await user.unhover(trigger());
    await waitFor(() => expect(shown()).not.toBeInTheDocument());
    expect(box).toHaveFocus(); // close must not push focus to the trigger

    expect(box).toHaveValue("half a sentence");
  });

  /**
   * MIXED INPUT. A keyboard/tap open puts focus INSIDE the content. If a stray
   * mouse then wandered across the icon and away, the hover-close suppressed
   * focus restoration and the content unmounted out from under the focused
   * element — dropping focus onto document.body, where nothing responds to the
   * keyboard and there is no way back without a mouse.
   */
  it("does not strand focus when a KEYBOARD-opened hint is closed by the mouse leaving", async () => {
    const user = userEvent.setup();
    render(<LinkDetailsHint text={TEXT} />);

    await user.tab();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByText(TEXT)).toBeInTheDocument());

    // A mouse wanders over the already-open trigger, then away.
    await user.hover(trigger());
    await user.unhover(trigger());
    await waitFor(() => expect(shown()).not.toBeInTheDocument());

    expect(document.body).not.toHaveFocus();
    expect(trigger()).toHaveFocus();
  });

  it("does not strand focus when a TAP-opened hint is closed by the mouse leaving", async () => {
    const user = userEvent.setup();
    render(<LinkDetailsHint text={TEXT} />);

    await user.pointer({ keys: "[TouchA]", target: trigger() });
    await waitFor(() => expect(screen.getByText(TEXT)).toBeInTheDocument());

    await user.hover(trigger());
    await user.unhover(trigger());
    await waitFor(() => expect(shown()).not.toBeInTheDocument());

    expect(document.body).not.toHaveFocus();
  });

  it("still returns focus to the trigger after a KEYBOARD open/close", async () => {
    const user = userEvent.setup();
    render(<LinkDetailsHint text={TEXT} />);

    await user.tab();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByText(TEXT)).toBeInTheDocument());

    await user.keyboard("{Escape}");
    await waitFor(() => expect(shown()).not.toBeInTheDocument());

    // Suppressing focus management for hover must not suppress it for
    // keyboard, or Escape would strand focus on the document body.
    expect(trigger()).toHaveFocus();
  });
});

/**
 * With hover-to-open, the popover is already open when a mouse user clicks —
 * and clicking an info icon is the obvious thing to do. Radix's trigger toggles
 * on click, so that click used to CLOSE the hint, unrecoverably until the
 * pointer moved away and back.
 */
describe("LinkDetailsHint — a mouse click must not toggle it shut", () => {
  it("stays open when the hovered icon is clicked", async () => {
    const user = userEvent.setup();
    render(<LinkDetailsHint text={TEXT} />);

    await user.hover(trigger());
    await waitFor(() => expect(screen.getByText(TEXT)).toBeInTheDocument());

    await user.click(trigger());

    // Give a toggle the chance to land before asserting it did not.
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText(TEXT)).toBeInTheDocument();
  });

  it("still closes when the pointer finally leaves", async () => {
    const user = userEvent.setup();
    render(<LinkDetailsHint text={TEXT} />);

    await user.hover(trigger());
    await waitFor(() => expect(screen.getByText(TEXT)).toBeInTheDocument());
    await user.click(trigger());

    await user.unhover(trigger());
    await waitFor(() => expect(shown()).not.toBeInTheDocument());
  });
});
