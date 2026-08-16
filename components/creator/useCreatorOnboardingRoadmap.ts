"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";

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

  return { roadmap, loading, reload };
}
