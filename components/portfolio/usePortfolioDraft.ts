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

/** Options for {@link usePortfolioDraft}. */
export interface UsePortfolioDraftOptions {
  /**
   * Seed the draft from an existing brief (the EDIT flow loads the saved
   * portfolio). When provided, the localStorage create-draft is NOT read — the
   * server brief is the source of truth, not a stale half-finished create.
   */
  seed?: PortfolioDraft;
  /**
   * Persist edits to localStorage. Default true (the create flow, so a refresh
   * never loses progress). The edit flow passes false: its source of truth is
   * the server brief, and it must never write into — or read from — the
   * create-draft key.
   */
  persist?: boolean;
}

/**
 * Draft persistence hook — keeps the multi-step form's state in localStorage so
 * a refresh or accidental close never loses progress (create flow). The EDIT
 * flow opts out of persistence and seeds from the saved brief instead.
 */
export function usePortfolioDraft(options: UsePortfolioDraftOptions = {}): {
  draft: PortfolioDraft;
  update: (patch: PortfolioDraft) => void;
  clear: () => void;
  loaded: boolean;
} {
  const { seed, persist = true } = options;
  const [draft, setDraft] = useState<PortfolioDraft>(
    seed ? { ...EMPTY_DRAFT, ...seed } : EMPTY_DRAFT,
  );
  // A seeded (edit) draft is ready immediately; the create flow waits for the
  // localStorage read so controlled inputs don't flash empty then refill.
  const [loaded, setLoaded] = useState(!!seed);

  useEffect(() => {
    if (seed) return; // edit flow — already seeded, never touch localStorage
    if (!persist) {
      setLoaded(true);
      return;
    }
    const parsed = readDraftWithMigration();
    if (parsed) {
      setDraft({ ...EMPTY_DRAFT, ...parsed });
    }
    setLoaded(true);
    // Seed identity is stable for a given mount; we intentionally read it once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const update = useCallback(
    (patch: PortfolioDraft) => {
      setDraft((prev) => {
        const next = { ...prev, ...patch };
        if (persist) {
          try {
            localStorage.setItem(DRAFT_KEY, JSON.stringify(next));
          } catch {
            /* storage full / unavailable — keep state in memory anyway */
          }
        }
        return next;
      });
    },
    [persist],
  );

  const clear = useCallback(() => {
    if (persist) {
      try {
        localStorage.removeItem(DRAFT_KEY);
      } catch {
        /* ignore */
      }
    }
    setDraft(seed ? { ...EMPTY_DRAFT, ...seed } : EMPTY_DRAFT);
  }, [persist, seed]);

  return { draft, update, clear, loaded };
}
