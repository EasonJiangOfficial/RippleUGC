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
