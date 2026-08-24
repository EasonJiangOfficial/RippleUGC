"use client";

import { useEffect, type RefObject } from "react";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The focus half of the dialog contract: move focus in, keep Tab inside, put
 * it back on the trigger when the dialog closes.
 *
 * Lifted verbatim out of components/brand/PaymentIntegrationsCard.tsx (where
 * it was a private helper serving one modal) and given the two pieces it was
 * missing, because the shared overlays needed them:
 *
 *  - The keydown listener is on `document`, not on the container. A container
 *    listener only ever fires once focus is ALREADY inside, which is fine for
 *    a dialog that steals focus on mount and useless for one that does not —
 *    and the audit found exactly that: opening the Post Details slideout left
 *    focus on the trigger and 30 consecutive Tab presses walked the planner
 *    rows behind the panel instead of entering it.
 *  - Focus is restored to whatever was focused when the trap armed. Escape
 *    used to close the "New Campaign" modal and drop focus on <body>, which
 *    sends the next Tab back to the top of the page.
 *
 * Callers must still render `role="dialog"` and `aria-modal="true"`
 * themselves — `aria-modal` is only honest once this hook is active, since it
 * tells assistive tech that everything outside the node does not exist.
 */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  active: boolean,
) {
  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;

    const getFocusable = () =>
      Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));

    // Prefer the first real form control over a leading inline link, falling
    // back to the first focusable of any kind, then to the panel itself.
    const initial = getFocusable();
    const firstControl = initial.find((el) =>
      ["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(el.tagName),
    );
    const target = firstControl ?? initial[0];
    if (target) {
      target.focus();
    } else {
      container.tabIndex = -1;
      container.focus();
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== "Tab") return;
      const items = getFocusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const activeEl = document.activeElement;
      const inside = !!activeEl && container!.contains(activeEl);

      if (!inside) {
        // Focus escaped (or never entered) — pull it back to whichever end of
        // the panel the user was travelling toward.
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey ? activeEl === first : activeEl === last) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      // Only take focus back if it is still ours to give — if the close
      // handler already moved focus somewhere deliberate, leave it there.
      const activeEl = document.activeElement;
      if (
        previouslyFocused?.isConnected &&
        (!activeEl || activeEl === document.body || container.contains(activeEl))
      ) {
        previouslyFocused.focus();
      }
    };
  }, [containerRef, active]);
}
