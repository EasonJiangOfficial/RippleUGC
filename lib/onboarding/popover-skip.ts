/**
 * "Skip for now" injection for driver.js tour popovers.
 *
 * Why this exists: while a driver.js step is shown, driver's stylesheet sets
 * `pointer-events: none` on EVERYTHING outside the highlighted element and
 * the popover (`.driver-active * { pointer-events: none }`), and both tours
 * run with `allowClose: false` + `onDestroyStarted → false`. The popover is
 * therefore the only surface guaranteed to be interactive on every step —
 * so the skip control must live inside it.
 *
 * `appendSkipToPopover` is wired into the driver config's `onPopoverRender`
 * hook on BOTH onboarding tours (creator `/onboarding` and brand/community
 * `/onboarding/brand`), placing a ghost-style "Skip for now" button in the
 * footer of every step. Styling lives in app/tutorial.css
 * (`.tutorial-popover button.tutorial-skip-btn`).
 *
 * Client-only DOM helper — never import from server code.
 */

/** Class hook for the injected button — styled in app/tutorial.css. */
export const POPOVER_SKIP_CLASS = "tutorial-skip-btn";

/** Default label for the injected control. */
export const POPOVER_SKIP_LABEL = "Skip for now";

/**
 * The slice of driver.js's `PopoverDOM` this helper needs. Structural typing
 * keeps the helper unit-testable without constructing a full driver popover.
 */
export interface SkipPopoverDom {
  /** The `.driver-popover-navigation-btns` container (Back / Next live here). */
  footerButtons: HTMLElement;
}

/**
 * Idempotently append a "Skip for now" button to a driver.js popover footer.
 *
 * driver.js REUSES the popover DOM across steps of the same drive, so any
 * previously injected button is removed first — this both prevents
 * duplicates and guarantees the freshest `onSkip` closure is the one wired
 * up. The button is inserted BEFORE the navigation buttons so the footer
 * reads: [Skip for now] [Back] [Next].
 *
 * Fail-soft by design: a malformed popover logs an explicit error instead of
 * throwing, because an exception inside `onPopoverRender` would break the
 * tour step entirely — strictly worse for the user than a missing skip
 * button (the persistent chrome skip control still exists as a fallback).
 */
export function appendSkipToPopover(
  popover: SkipPopoverDom,
  onSkip: () => void,
  label: string = POPOVER_SKIP_LABEL,
): void {
  const host = popover?.footerButtons;
  if (!(host instanceof HTMLElement)) {
    console.error(
      "[onboarding] appendSkipToPopover: popover.footerButtons missing — skip button not injected",
    );
    return;
  }

  // Remove any stale instance (popover DOM persists across steps).
  host
    .querySelectorAll(`.${POPOVER_SKIP_CLASS}`)
    .forEach((el) => el.remove());

  const button = document.createElement("button");
  button.type = "button";
  button.className = POPOVER_SKIP_CLASS;
  button.textContent = label;
  button.addEventListener("click", onSkip);

  host.insertBefore(button, host.firstChild);
}
