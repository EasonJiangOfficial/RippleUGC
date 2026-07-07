"use client";

import { useCallback, useEffect, useState } from "react";
import type { CreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";

export function useCreatorOnboardingRoadmap() {
  const [roadmap, setRoadmap] = useState<CreatorOnboardingRoadmap | null>(null);
  const [loading, setLoading] = useState(true);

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
    void reload();
  }, [reload]);

  return { roadmap, loading, reload };
}
