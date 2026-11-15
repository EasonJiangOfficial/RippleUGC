/**
 * ONE drag feel for the planner: the Board (PlannerBoard) and the Calendar
 * (PostCalendar) share these, so a card lifts, follows and settles the same
 * way in both. Owner, 2026-11-14: "there should be an animation where the
 * block is being dragged for calendar view, weekly, daily, monthly, same with
 * board view".
 *
 *  - Lift: the DragOverlay copy wears a shadow, a slight scale and tilt.
 *  - Settle: on drop the overlay animates into the card's slot, ~200ms
 *    ease-out. An accepted drop has already moved the card (optimistic), so it
 *    settles into the NEW slot; a refused drop has not, so it returns home.
 *  - prefers-reduced-motion: no tilt, no scale, no drop animation; the card
 *    still follows the pointer, which IS the move.
 */
import { useSyncExternalStore } from "react";
import { defaultDropAnimationSideEffects, type DropAnimation } from "@dnd-kit/core";

type DropAnimationOptions = Exclude<DropAnimation, (...args: never[]) => unknown>;

/** Mouse: a 6px move starts a drag, so a click stays a click. Touch: a 220ms press-and-hold, so a swipe still scrolls. */
export const MOUSE_ACTIVATION = { distance: 6 } as const;
export const TOUCH_ACTIVATION = { delay: 220, tolerance: 6 } as const;

export const DROP_ANIMATION: DropAnimationOptions = {
  duration: 200,
  easing: "cubic-bezier(0.2, 0, 0, 1)",
  // The in-place source stays dimmed until the overlay lands on it.
  sideEffects: defaultDropAnimationSideEffects({ styles: { active: { opacity: "0.4" } } }),
};

export function dropAnimationFor(reducedMotion: boolean): DropAnimation | null {
  return reducedMotion ? null : DROP_ANIMATION;
}

/** Classes for the lifted (overlay) copy of a card. */
export function liftClass(reducedMotion: boolean): string {
  return reducedMotion
    ? "cursor-grabbing shadow-lg"
    : "cursor-grabbing shadow-lg scale-[1.03] rotate-[1.5deg]";
}

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";
function subscribe(cb: () => void) {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const mq = window.matchMedia(REDUCED_QUERY);
  mq.addEventListener?.("change", cb);
  return () => mq.removeEventListener?.("change", cb);
}
function read() {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia(REDUCED_QUERY).matches;
}

export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}
