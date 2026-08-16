"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";

/**
 * @param initial A roadmap the CALLER already resolved (a server component that
 * read it straight from the database — see app/roadmap/page.tsx). When present
 * the mount fetch is SKIPPED entirely: the data is already correct, and firing
 * `GET /api/creator/onboarding-roadmap` again would re-run ~10 counts plus the
 * Discord membership check for an answer we are already holding. `reload()`
 * still works, so an explicit refresh is unaffected.
 *
 * Absent (every existing caller) ⇒ today's behaviour exactly: null + loading,
 * then fetch on mount.
 */
export function useCreatorOnboardingRoadmap(initial?: CreatorOnboardingRoadmap) {
  // Captured ONCE. `initial` is an object, so putting it in the effect's deps
  // would refetch on every parent render; the decision "was I given data?" is
  // taken at mount and never revisited.
  const skipFetch = useRef(initial !== undefined);
  const [roadmap, setRoadmap] = useState<CreatorOnboardingRoadmap | null>(initial ?? null);
  const [loading, setLoading] = useState(initial === undefined);

  const reload = useCallback(async () => {
    try {
      const res = await fetch("/api/creator/onboarding-roadmap");
      if (res.ok) setRoadmap(await res.json());
      else setRoadmap(null);
    } catch {
      setRoadmap(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (skipFetch.current) return;
    void reload();
  }, [reload]);

  return { roadmap, loading, reload };
}
