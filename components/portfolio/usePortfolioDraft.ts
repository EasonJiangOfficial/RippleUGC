"use client";

import { useCallback, useEffect, useState } from "react";
import type { PortfolioFormValues } from "@/lib/portfolio/schema";

/** localStorage key for the in-progress portfolio draft. */
const DRAFT_KEY = "rippleugc:portfolio-draft:v1";

/** A partial brief — every field optional while the form is in progress. */
export type PortfolioDraft = Partial<PortfolioFormValues>;

/** Sensible empty draft so controlled inputs always have a value. */
export const EMPTY_DRAFT: PortfolioDraft = {
  email: "",
  displayName: "",
  preferredSlug: "",
  tagline: "",
  bio: "",
  location: "",
  lifestylePhotos: [],
  niches: [],
  handles: [],
  metrics: [],
  metricScreenshots: [],
  viralScreenshots: [],
  featuredVideos: [],
  brands: [],
  testimonials: [],
  aesthetic: { vibe: "BOLD_EDITORIAL" },
};

/**
 * Draft persistence hook — keeps the multi-step form's state in localStorage so
 * a refresh or accidental close never loses progress.
 */
export function usePortfolioDraft(): {
  draft: PortfolioDraft;
  update: (patch: PortfolioDraft) => void;
  clear: () => void;
  loaded: boolean;
} {
  const [draft, setDraft] = useState<PortfolioDraft>(EMPTY_DRAFT);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as PortfolioDraft;
        setDraft({ ...EMPTY_DRAFT, ...parsed });
      }
    } catch {
      /* corrupt draft — ignore and start fresh */
    }
    setLoaded(true);
  }, []);

  const update = useCallback((patch: PortfolioDraft) => {
    setDraft((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify(next));
      } catch {
        /* storage full / unavailable — keep state in memory anyway */
      }
      return next;
    });
  }, []);

  const clear = useCallback(() => {
    try {
      localStorage.removeItem(DRAFT_KEY);
    } catch {
      /* ignore */
    }
    setDraft(EMPTY_DRAFT);
  }, []);

  return { draft, update, clear, loaded };
}
