"use client";

import { useCallback, useEffect, useState } from "react";
import type { PortfolioFormValues } from "@/lib/portfolio/schema";

/**
 * localStorage key for the in-progress portfolio draft.
 *
 * Bumped from `:v1` → `:v2` when the legacy `featuredVideos` step was removed
 * and `viralScreenshots[].brand` / `viewCount` were added to the schema. The
 * loader below MIGRATES a v1 draft into v2 in place (strips the dead
 * `featuredVideos` array, rewrites under the v2 key, removes the v1 key) so
 * in-progress users don't lose their saved form state on the schema bump.
 */
const DRAFT_KEY = "rippleugc:portfolio-draft:v2";
const LEGACY_DRAFT_KEY = "rippleugc:portfolio-draft:v1";

/**
 * Read the in-progress draft from localStorage, migrating a legacy v1 entry
 * to v2 on the fly. Returns `null` when no usable draft is present.
 *
 * The migration is one-shot per browser: we read v2 first; on a v1 hit we
 * strip the removed `featuredVideos` field, write the cleaned draft under
 * the v2 key, and remove the v1 key. Subsequent reads see only v2.
 *
 * Safe against `JSON.parse` failures, storage-disabled browsers, and partial
 * drafts (missing fields are filled by `EMPTY_DRAFT` at the call site).
 */
function readDraftWithMigration(): PortfolioDraft | null {
  // 1. Try the current key first — the common case.
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw) return JSON.parse(raw) as PortfolioDraft;
  } catch {
    /* corrupt v2 entry — fall through to v1 path */
  }

  // 2. Migrate from v1 if present.
  try {
    const legacy = localStorage.getItem(LEGACY_DRAFT_KEY);
    if (!legacy) return null;
    const parsedLegacy = JSON.parse(legacy) as Record<string, unknown>;
    // Strip the field that no longer exists on the schema. Anything else
    // passes through — the schema silently strips unknown keys on submit.
    const { featuredVideos: _drop, ...migrated } = parsedLegacy;
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(migrated));
      localStorage.removeItem(LEGACY_DRAFT_KEY);
    } catch {
      /* storage full / disabled — keep migrated value in memory only */
    }
    return migrated as PortfolioDraft;
  } catch {
    return null;
  }
}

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
  exampleVideos: [],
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
    const parsed = readDraftWithMigration();
    if (parsed) {
      setDraft({ ...EMPTY_DRAFT, ...parsed });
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
