"use client";

/**
 * lib/onboarding/display-sync.ts — "the onboarding display stamp just changed,
 * re-read it".
 *
 * ═══ THE BUG THIS EXISTS FOR ═══════════════════════════════════════════════
 * Owner, 2026-08-29: *"when I hit put onboarding away the nav bar item remains
 * until i reload the page fix that for editor and creator side"*.
 *
 * Both navs are CLIENT components that fetch their own roadmap
 * (`useEditorOnboardingRoadmap` in app/editor/layout.tsx,
 * `useCreatorOnboardingRoadmap` in components/layout/Sidebar.tsx). The dismiss
 * control lives in a different subtree and does a CLIENT navigation, which
 * remounts neither layout — so the nav kept the roadmap it fetched on the first
 * page load, dismissed row and all, until a hard reload.
 *
 * ⚠️ `router.refresh()` DOES NOT FIX THIS. It re-renders SERVER components;
 * neither of these navs has a server component in the path of that state.
 *
 * ═══ WHAT THIS IS, AND WHAT IT DELIBERATELY IS NOT ═════════════════════════
 * One window event. The listeners RE-FETCH; they do not receive a value. So
 * there is exactly one source of truth (the server), no second copy of
 * "is it dismissed" that can drift, and any later real fetch corrects whatever
 * this triggered.
 *
 * ⛔ FIRE IT ONLY ON A WRITE THE SERVER ACCEPTED. Every dismissal here is
 * BEST EFFORT on purpose — a failed write costs a repeated press, never a wrong
 * answer. Notifying on a failed PATCH would re-fetch, get back the OLD stamp,
 * and be harmless; notifying INSTEAD of writing, or hiding the row locally,
 * would leave the row hidden on a write that never landed. Hence: no local
 * optimistic hiding in the navs, and no event unless `res.ok`.
 *
 * Not a store, not a context: two listeners and four writers, in two route
 * groups that share no provider. A `window` event is the smallest thing that
 * crosses them.
 */
import { useEffect } from "react";

const EVENT = "ripple:onboarding-display-changed";

/** Announce an ACCEPTED write to an onboarding display stamp. */
export function notifyOnboardingDisplayChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(EVENT));
}

/**
 * Re-read on any accepted display write. `onChange` should be a stable
 * callback (the roadmap hooks pass their own `useCallback` refresh/reload).
 */
export function useOnboardingDisplayChanged(onChange: () => void): void {
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handler = () => onChange();
    window.addEventListener(EVENT, handler);
    return () => window.removeEventListener(EVENT, handler);
  }, [onChange]);
}
