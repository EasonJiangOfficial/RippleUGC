"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/**
 * Per-user × per-slideout-instance draft persistence for the planner / scheduler.
 *
 * Why this exists
 * ───────────────
 * The planner slideout holds a non-trivial amount of in-progress state — an
 * uploaded video reference, selected accounts, caption + hashtags, scheduled
 * time, per-platform settings. When the user accidentally refreshes the tab
 * mid-edit (or the laptop sleeps and reloads), all of that disappears unless
 * we persist it. This hook is the persistence layer.
 *
 * Storage shape
 * ─────────────
 *   key:   `ripple:planner-draft:v1:<userId>:<contextKey>`
 *   value: JSON-serialised `PlannerDraft`
 *
 * `userId` scoping keeps drafts from leaking across accounts on a shared
 * machine. `contextKey` differentiates "new post" slideout instances from
 * "edit existing post" instances — see `buildContextKey` for the canonical
 * format used by the planner.
 *
 * Binary data is NOT persisted
 * ────────────────────────────
 * The video file itself can't fit in localStorage. What we persist instead
 * is `videoUploadedPath` — the storage reference assigned after the upload
 * to Supabase completes. On reload the slideout uses that reference to
 * rehydrate the "video already uploaded" UI state without re-uploading.
 * If the user refreshed BEFORE the upload finished, `videoUploadedPath`
 * stays null and the slideout should prompt them to re-attach.
 *
 * Lifecycle
 * ─────────
 *   - read on mount  (synchronous, schema-version + TTL guarded)
 *   - write on state change  (debounced 500ms)
 *   - clear on successful submit  (call `clearDraft` from the form handler)
 *   - auto-expire after 30 days
 */

export const PLANNER_DRAFT_VERSION = 1 as const;
export const PLANNER_DRAFT_KEY_PREFIX = `ripple:planner-draft:v${PLANNER_DRAFT_VERSION}`;
export const PLANNER_DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const PLANNER_DRAFT_OLD_THRESHOLD_MS = 60 * 60 * 1000; // 1 hour
const DEBOUNCE_MS = 500;

export interface PlannerDraft {
  version: typeof PLANNER_DRAFT_VERSION;
  /** ISO timestamp of the most recent write — used for staleness + TTL. */
  updatedAt: string;
  /**
   * Storage reference for the video the user already uploaded. Null when
   * the user hasn't started or finished the upload. Binary data is never
   * persisted — only the reference (e.g. a Prisma Video.id) so the UI can
   * re-attach the same uploaded file without round-tripping the bytes.
   */
  videoUploadedPath: string | null;
  /** Original filename of the uploaded video — surfaced in the rehydrated UI. */
  videoFilename?: string | null;
  selectedAccountIds: string[];
  caption: string;
  hashtags: string;
  /** ISO datetime string of the user-picked schedule time. */
  scheduledAt: string | null;
  campaignId: string | null;
  /** Inspiration video the draft was created from, if any. */
  inspirationVideoId?: string | null;

  // TikTok per-post settings — flat shape because this hook is platform-agnostic
  // about *which* TikTok account; the slideout maps these onto the selected
  // account ids at restore time. For multi-account drafts we serialise the
  // whole map as JSON inside `tiktokSettingsByAccountJson`.
  tiktokPrivacy?: string;
  tiktokAllowComment?: boolean;
  tiktokAllowDuet?: boolean;
  tiktokAllowStitch?: boolean;
  tiktokIsBrandOrganic?: boolean;
  tiktokIsBrandedContent?: boolean;
  /**
   * Optional serialised per-account TikTok settings map. The slideout knows
   * the shape; this hook treats it as opaque JSON string so the type is
   * stable across schema bumps.
   */
  tiktokSettingsByAccountJson?: string;

  // YouTube per-post settings
  youtubeTitle?: string;
  youtubePrivacy?: string;
  youtubeCategoryId?: string;
  /** null = unanswered (COPPA requires an explicit choice). */
  youtubeMadeForKids?: boolean | null;
  youtubeSettingsByAccountJson?: string;

  /**
   * Serialised per-account Instagram settings map (Trial Reel toggle +
   * graduation strategy). Opaque JSON string, same contract as the TikTok/
   * YouTube maps above — the slideout owns the shape.
   */
  instagramSettingsByAccountJson?: string;
}

export type DraftStaleness = "fresh" | "old" | "expired";

export interface UsePlannerDraftResult {
  /** Loaded draft on mount, or null if no valid draft existed. */
  draft: PlannerDraft | null;
  /** Staleness category of the loaded draft; null when no draft was loaded. */
  staleness: DraftStaleness | null;
  /** Debounced write — merges `next` into the current draft and persists. */
  saveDraft: (next: Partial<PlannerDraft>) => void;
  /** Synchronously remove the draft from storage. Call on successful submit. */
  clearDraft: () => void;
  /**
   * Flush the pending debounced write immediately. Useful before navigation
   * to make sure the latest edit is on disk before the page tears down.
   */
  flushDraft: () => void;
}

/**
 * Synchronous read for callers that need the draft RIGHT NOW (e.g. inside
 * an open-side-effect that runs before the hook's read effect has flushed).
 * Returns the same null-on-failure semantics as the hook's mount read.
 *
 * Side-effect: removes corrupt / expired entries (same as the hook).
 */
export function readPlannerDraftSync(
  userId: string | null | undefined,
  contextKey: string,
): { draft: PlannerDraft; staleness: DraftStaleness } | null {
  if (!userId || !contextKey) return null;
  const storage = getStorage();
  if (!storage) return null;
  const draft = readDraftFromStorage(storage, storageKeyFor(userId, contextKey));
  if (!draft) return null;
  return { draft, staleness: classifyStaleness(draft.updatedAt) };
}

/**
 * Build the canonical key for the planner slideout. The slideout uses two
 * instance shapes:
 *
 *   1. "new"  — a brand-new post being composed. Keyed by initial campaign
 *      id + prefill date + slot index so each calendar slot has its own
 *      independent draft.
 *   2. "edit" — editing an existing scheduled post. Keyed by the post id.
 *
 * Keeping the format documented here means PostPlanner's draft scanner can
 * decode the same shape if it ever needs to surface a "you have unfinished
 * work" indicator on the calendar.
 */
export function buildContextKey(args: {
  mode: "new" | "edit";
  campaignId?: string;
  prefillDate?: string;
  slotIndex?: number;
  postId?: string;
}): string {
  if (args.mode === "edit") {
    if (!args.postId) {
      throw new Error("buildContextKey(edit) requires postId");
    }
    return `edit:${args.postId}`;
  }
  const campaignId = args.campaignId ?? "";
  const prefillDate = args.prefillDate ?? "";
  const slotIndex = args.slotIndex ?? 0;
  return `new:${campaignId}:${prefillDate}:${slotIndex}`;
}

function storageKeyFor(userId: string, contextKey: string): string {
  return `${PLANNER_DRAFT_KEY_PREFIX}:${userId}:${contextKey}`;
}

function safeNow(): number {
  return Date.now();
}

function classifyStaleness(updatedAtIso: string): DraftStaleness {
  const t = Date.parse(updatedAtIso);
  if (Number.isNaN(t)) return "expired";
  const age = safeNow() - t;
  if (age >= PLANNER_DRAFT_TTL_MS) return "expired";
  if (age >= PLANNER_DRAFT_OLD_THRESHOLD_MS) return "old";
  return "fresh";
}

/**
 * Validate a parsed object against the draft schema. Returns the draft when
 * it matches the current version and has the required scalar fields;
 * otherwise null. Unknown extra fields are stripped to keep storage clean.
 */
function coerceDraft(raw: unknown): PlannerDraft | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Record<string, unknown>;
  if (candidate.version !== PLANNER_DRAFT_VERSION) return null;
  if (typeof candidate.updatedAt !== "string") return null;

  const selectedAccountIds = Array.isArray(candidate.selectedAccountIds)
    ? (candidate.selectedAccountIds.filter((x) => typeof x === "string") as string[])
    : [];

  const draft: PlannerDraft = {
    version: PLANNER_DRAFT_VERSION,
    updatedAt: candidate.updatedAt,
    videoUploadedPath:
      typeof candidate.videoUploadedPath === "string"
        ? candidate.videoUploadedPath
        : null,
    videoFilename:
      typeof candidate.videoFilename === "string" ? candidate.videoFilename : null,
    selectedAccountIds,
    caption: typeof candidate.caption === "string" ? candidate.caption : "",
    hashtags: typeof candidate.hashtags === "string" ? candidate.hashtags : "",
    scheduledAt:
      typeof candidate.scheduledAt === "string" ? candidate.scheduledAt : null,
    campaignId:
      typeof candidate.campaignId === "string" ? candidate.campaignId : null,
    inspirationVideoId:
      typeof candidate.inspirationVideoId === "string"
        ? candidate.inspirationVideoId
        : null,
  };

  if (typeof candidate.tiktokPrivacy === "string") {
    draft.tiktokPrivacy = candidate.tiktokPrivacy;
  }
  if (typeof candidate.tiktokAllowComment === "boolean") {
    draft.tiktokAllowComment = candidate.tiktokAllowComment;
  }
  if (typeof candidate.tiktokAllowDuet === "boolean") {
    draft.tiktokAllowDuet = candidate.tiktokAllowDuet;
  }
  if (typeof candidate.tiktokAllowStitch === "boolean") {
    draft.tiktokAllowStitch = candidate.tiktokAllowStitch;
  }
  if (typeof candidate.tiktokIsBrandOrganic === "boolean") {
    draft.tiktokIsBrandOrganic = candidate.tiktokIsBrandOrganic;
  }
  if (typeof candidate.tiktokIsBrandedContent === "boolean") {
    draft.tiktokIsBrandedContent = candidate.tiktokIsBrandedContent;
  }
  if (typeof candidate.tiktokSettingsByAccountJson === "string") {
    draft.tiktokSettingsByAccountJson = candidate.tiktokSettingsByAccountJson;
  }
  if (typeof candidate.youtubeTitle === "string") {
    draft.youtubeTitle = candidate.youtubeTitle;
  }
  if (typeof candidate.youtubePrivacy === "string") {
    draft.youtubePrivacy = candidate.youtubePrivacy;
  }
  if (typeof candidate.youtubeCategoryId === "string") {
    draft.youtubeCategoryId = candidate.youtubeCategoryId;
  }
  if (
    candidate.youtubeMadeForKids === null ||
    typeof candidate.youtubeMadeForKids === "boolean"
  ) {
    draft.youtubeMadeForKids = candidate.youtubeMadeForKids;
  }
  if (typeof candidate.youtubeSettingsByAccountJson === "string") {
    draft.youtubeSettingsByAccountJson = candidate.youtubeSettingsByAccountJson;
  }
  if (typeof candidate.instagramSettingsByAccountJson === "string") {
    draft.instagramSettingsByAccountJson =
      candidate.instagramSettingsByAccountJson;
  }

  return draft;
}

/**
 * Safe read — returns null on any failure (missing storage, corrupt JSON,
 * mismatched version, expired TTL). Side-effect: removes invalid / expired
 * entries so we don't accumulate garbage in localStorage.
 */
function readDraftFromStorage(
  storage: Storage,
  fullKey: string,
): PlannerDraft | null {
  let raw: string | null;
  try {
    raw = storage.getItem(fullKey);
  } catch {
    return null; // Safari private browsing throws on access
  }
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Corrupted entry — drop it so it never haunts the user again.
    try {
      storage.removeItem(fullKey);
    } catch {
      /* ignore */
    }
    return null;
  }

  const draft = coerceDraft(parsed);
  if (!draft) {
    try {
      storage.removeItem(fullKey);
    } catch {
      /* ignore */
    }
    return null;
  }

  if (classifyStaleness(draft.updatedAt) === "expired") {
    try {
      storage.removeItem(fullKey);
    } catch {
      /* ignore */
    }
    return null;
  }

  return draft;
}

function getStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null; // Some sandboxed iframes throw on access
  }
}

/**
 * Persistence hook for the planner slideout.
 *
 * The hook only reads from localStorage once — on mount — and caches the
 * result in `draft`. Subsequent state changes go through `saveDraft`, which
 * coalesces writes through a 500ms debounce so a typing-heavy session
 * doesn't flood the synchronous storage API.
 *
 * `enabled = false` short-circuits everything (no read, no write). The
 * slideout passes `enabled=false` until it has the user's id from the
 * session — without an id we can't safely scope the storage key.
 */
export function usePlannerDraft(
  userId: string | null | undefined,
  contextKey: string,
  options: { enabled?: boolean } = {},
): UsePlannerDraftResult {
  const enabled = (options.enabled ?? true) && Boolean(userId) && Boolean(contextKey);

  const fullKey = useMemo(() => {
    if (!enabled || !userId) return null;
    return storageKeyFor(userId, contextKey);
  }, [enabled, userId, contextKey]);

  const [draft, setDraft] = useState<PlannerDraft | null>(null);
  const [staleness, setStaleness] = useState<DraftStaleness | null>(null);

  // Latest in-memory draft state — written to by saveDraft, flushed by the
  // debounce timer. Kept in a ref so saveDraft is stable and doesn't force
  // a re-render on each keystroke.
  const pendingRef = useRef<PlannerDraft | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Tracks which key we've read for, so re-reads only happen when the
  // (userId, contextKey) pair changes — not on every render.
  const lastReadKeyRef = useRef<string | null>(null);

  // ─── Initial read (and re-read when key changes) ──────────────────────────
  useEffect(() => {
    if (lastReadKeyRef.current === fullKey) return;

    // Before switching keys, flush any in-flight debounced write to the
    // PREVIOUS key. Without this, a fast slideout-switcher could drop the
    // last-typed characters tied to the now-stale key.
    const previousKey = lastReadKeyRef.current;
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
      const pending = pendingRef.current;
      if (previousKey && pending) {
        const storage = getStorage();
        if (storage) {
          try {
            storage.setItem(previousKey, JSON.stringify(pending));
          } catch {
            /* ignore */
          }
        }
      }
    }
    lastReadKeyRef.current = fullKey;
    pendingRef.current = null;
    setDraft(null);
    setStaleness(null);

    if (!fullKey) return;
    const storage = getStorage();
    if (!storage) return;

    const loaded = readDraftFromStorage(storage, fullKey);
    if (loaded) {
      setDraft(loaded);
      setStaleness(classifyStaleness(loaded.updatedAt));
      pendingRef.current = loaded;
    }
  }, [fullKey]);

  // ─── Flush helper ─────────────────────────────────────────────────────────
  const flushPending = useCallback(() => {
    if (!fullKey) return;
    const next = pendingRef.current;
    if (!next) return;
    const storage = getStorage();
    if (!storage) return;
    try {
      storage.setItem(fullKey, JSON.stringify(next));
    } catch {
      // QuotaExceededError or Safari private mode — degrade gracefully.
    }
  }, [fullKey]);

  // ─── saveDraft (debounced) ────────────────────────────────────────────────
  const saveDraft = useCallback(
    (next: Partial<PlannerDraft>) => {
      if (!fullKey) return;

      const previous = pendingRef.current;
      const base: PlannerDraft = {
        version: PLANNER_DRAFT_VERSION,
        // updatedAt is overwritten below; the placeholder keeps the type
        // valid before the merge phase.
        updatedAt: previous?.updatedAt ?? new Date().toISOString(),
        videoUploadedPath: previous?.videoUploadedPath ?? null,
        videoFilename: previous?.videoFilename ?? null,
        selectedAccountIds: previous?.selectedAccountIds ?? [],
        caption: previous?.caption ?? "",
        hashtags: previous?.hashtags ?? "",
        scheduledAt: previous?.scheduledAt ?? null,
        campaignId: previous?.campaignId ?? null,
        inspirationVideoId: previous?.inspirationVideoId ?? null,
      };
      const merged: PlannerDraft = {
        ...base,
        ...stripUndefined(previous ?? {}),
        ...stripUndefined(next),
        // updatedAt always wins from the fresh write — kept last so neither
        // `previous` nor `next` can resurrect a stale timestamp.
        version: PLANNER_DRAFT_VERSION,
        updatedAt: new Date().toISOString(),
      };

      pendingRef.current = merged;

      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        flushPending();
      }, DEBOUNCE_MS);
    },
    [fullKey, flushPending],
  );

  // ─── clearDraft ───────────────────────────────────────────────────────────
  const clearDraft = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    pendingRef.current = null;
    setDraft(null);
    setStaleness(null);
    if (!fullKey) return;
    const storage = getStorage();
    if (!storage) return;
    try {
      storage.removeItem(fullKey);
    } catch {
      /* ignore */
    }
  }, [fullKey]);

  // ─── flushDraft (sync) ────────────────────────────────────────────────────
  const flushDraft = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    flushPending();
  }, [flushPending]);

  // ─── Unmount: flush any pending write ─────────────────────────────────────
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
        flushPending();
      }
    };
    // We deliberately don't include flushPending in deps — we only want the
    // cleanup on actual unmount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { draft, staleness, saveDraft, clearDraft, flushDraft };
}

/**
 * Strip `undefined` values from a partial so they don't overwrite real
 * data when spread into the merged draft. (Spreading `{ caption: undefined }`
 * onto `{ caption: "hi" }` replaces "hi" with undefined.)
 */
function stripUndefined<T extends Record<string, unknown>>(value: T): Partial<T> {
  const result: Partial<T> = {};
  for (const key in value) {
    if (value[key] !== undefined) {
      result[key] = value[key];
    }
  }
  return result;
}
