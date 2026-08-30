"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";
import { useOnboardingDisplayChanged } from "@/lib/onboarding/display-sync";

/**
 * @param initial A roadmap the CALLER already resolved (app/roadmap/page.tsx).
 * When present the mount fetch is skipped. Absent ⇒ fetch on mount.
 */
export function useCreatorOnboardingRoadmap(initial?: CreatorOnboardingRoadmap) {
  const skipFetch = useRef(initial !== undefined);
  const [roadmap, setRoadmap] = useState<CreatorOnboardingRoadmap | null>(
    initial ?? null,
  );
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

  // Same reason as the editor hook: the dismiss control is in another subtree
  // and navigates client-side, so the Sidebar kept a stale roadmap (and its
  // Onboarding row) until a hard reload. Re-FETCH — the server stays the one
  // source of truth. See lib/onboarding/display-sync.ts.
  useOnboardingDisplayChanged(reload);

  return { roadmap, loading, reload };
}
