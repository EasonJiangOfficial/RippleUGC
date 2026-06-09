// @vitest-environment jsdom
/**
 * Tests for lib/onboarding/popover-skip.ts — the per-step "Skip for now"
 * button injected into every driver.js tour popover.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  appendSkipToPopover,
  POPOVER_SKIP_CLASS,
  POPOVER_SKIP_LABEL,
} from "../popover-skip";

function makeFooter(): HTMLElement {
  const footerButtons = document.createElement("div");
  const prev = document.createElement("button");
  prev.textContent = "Back";
  const next = document.createElement("button");
  next.textContent = "Next";
  footerButtons.append(prev, next);
  return footerButtons;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("appendSkipToPopover", () => {
  it("inserts a ghost skip button BEFORE the navigation buttons", () => {
    const footerButtons = makeFooter();
    appendSkipToPopover({ footerButtons }, vi.fn());

    const first = footerButtons.firstElementChild as HTMLButtonElement;
    expect(first.classList.contains(POPOVER_SKIP_CLASS)).toBe(true);
    expect(first.textContent).toBe(POPOVER_SKIP_LABEL);
    expect(first.type).toBe("button");
    expect(footerButtons.children).toHaveLength(3);
  });

  it("invokes onSkip when clicked", () => {
    const footerButtons = makeFooter();
    const onSkip = vi.fn();
    appendSkipToPopover({ footerButtons }, onSkip);

    (footerButtons.firstElementChild as HTMLButtonElement).click();
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it("is idempotent across re-renders — no duplicates, freshest handler wins", () => {
    const footerButtons = makeFooter();
    const stale = vi.fn();
    const fresh = vi.fn();

    // driver.js reuses the popover DOM across steps → the hook fires again.
    appendSkipToPopover({ footerButtons }, stale);
    appendSkipToPopover({ footerButtons }, fresh);

    const buttons = footerButtons.querySelectorAll(`.${POPOVER_SKIP_CLASS}`);
    expect(buttons).toHaveLength(1);

    (buttons[0] as HTMLButtonElement).click();
    expect(stale).not.toHaveBeenCalled();
    expect(fresh).toHaveBeenCalledTimes(1);
  });

  it("supports a custom label", () => {
    const footerButtons = makeFooter();
    appendSkipToPopover({ footerButtons }, vi.fn(), "Skip tour");
    expect(footerButtons.firstElementChild?.textContent).toBe("Skip tour");
  });

  it("fails soft (logs, never throws) when the popover footer is missing", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      appendSkipToPopover(
        { footerButtons: undefined as unknown as HTMLElement },
        vi.fn(),
      ),
    ).not.toThrow();
    expect(errorSpy).toHaveBeenCalled();
  });
});
