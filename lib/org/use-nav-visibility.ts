"use client";

/**
 * The client half of `GET /api/org/nav-visibility` — see that route's docblock
 * for why a confined staff seat needs its own endpoint at all.
 *
 * ⚠️ THREE-VALUED, LIKE EVERY OTHER GUARD IN THESE SHELLS. `null` means
 * "not answered yet, or the answer failed", and a caller must hide NOTHING on
 * it. Collapsing null to "hidden" would blank a staffer's nav on a cold start;
 * collapsing it to a stale answer would hide a row the org just switched back
 * on. Same discipline as the act-as check in app/editor/layout.tsx.
 */
import { useEffect, useState } from "react";

export function useHiddenNavKeys(): ReadonlySet<string> | null {
  const [hidden, setHidden] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/org/nav-visibility")
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { hidden?: string[] } | null) => {
        if (cancelled || !body || !Array.isArray(body.hidden)) return;
        setHidden(new Set(body.hidden));
      })
      .catch(() => {
        // Stay `null` — unknown, hide nothing. The routes still enforce.
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return hidden;
}

/** Keep a nav row unless the org has DEFINITELY switched it off for this seat. */
export function navRowVisible(
  hidden: ReadonlySet<string> | null,
  navKey?: string,
): boolean {
  if (!navKey || !hidden) return true;
  return !hidden.has(navKey);
}
