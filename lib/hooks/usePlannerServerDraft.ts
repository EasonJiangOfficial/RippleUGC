"use client";

import { useCallback, useEffect, useRef } from "react";
import {
  createDraftAutosaver,
  type DraftAutosaver,
} from "@/lib/planner/draft-autosaver";
import { type DraftServerFields } from "@/lib/planner/draft-field-sync";

export interface UsePlannerServerDraftOptions {
  /** Only autosaves when true (e.g. the slideout is in blank-draft mode). */
  enabled: boolean;
  /** Injectable fetch for tests. Defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /** Debounce window; defaults to 500ms (mirrors usePlannerDraft). */
  debounceMs?: number;
}

export interface UsePlannerServerDraftResult {
  /** Queue a debounced save. Pass the FULL current field set on every call. */
  queueSave: (fields: DraftServerFields) => void;
  /** Flush a pending debounced save immediately (e.g. on slideout close). */
  flush: () => void;
  /**
   * Seed the known-server baseline (e.g. after hydrating the form from the
   * loaded draft) so those values don't trigger a redundant PATCH — and can't
   * accidentally clear a field on the first post-hydration render.
   */
  setBaseline: (fields: DraftServerFields) => void;
  /** Merge fields another request just wrote into the baseline (no PATCH). */
  markSaved: (fields: DraftServerFields) => void;
  /** The values last known to be on the server. */
  baseline: () => DraftServerFields;
}

/**
 * React binding for {@link createDraftAutosaver}. Server-side autosave for the
 * planner slideout's blank-draft create form — mirrors usePlannerDraft's
 * debounce + flush-on-unmount contract but persists to PATCH /api/posts/[id].
 * The core logic lives in the framework-agnostic factory (node-tested); this
 * wrapper just owns its lifetime and keeps {postId, enabled} live.
 */
export function usePlannerServerDraft(
  postId: string | null,
  options: UsePlannerServerDraftOptions,
): UsePlannerServerDraftResult {
  const ref = useRef<DraftAutosaver | null>(null);
  if (ref.current === null) {
    ref.current = createDraftAutosaver({
      postId,
      enabled: options.enabled,
      fetchImpl: options.fetchImpl,
      debounceMs: options.debounceMs,
    });
  }
  // Keep mutable config live across renders without recreating the instance.
  ref.current.update({ postId, enabled: options.enabled });

  // Flush a pending save on unmount (the slideout tearing down).
  useEffect(() => {
    const instance = ref.current;
    return () => instance?.dispose();
  }, []);

  // Stable callbacks (the instance is stable) so the slideout's autosave effect
  // doesn't re-fire every render.
  const queueSave = useCallback(
    (fields: DraftServerFields) => ref.current?.queueSave(fields),
    [],
  );
  const flush = useCallback(() => ref.current?.flush(), []);
  const setBaseline = useCallback(
    (fields: DraftServerFields) => ref.current?.setBaseline(fields),
    [],
  );

  const markSaved = useCallback(
    (fields: DraftServerFields) => ref.current?.markSaved(fields),
    [],
  );
  const baseline = useCallback(() => ref.current?.baseline() ?? {}, []);

  return { queueSave, flush, setBaseline, markSaved, baseline };
}
