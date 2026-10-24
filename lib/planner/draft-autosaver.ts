import {
  diffDraftFields,
  hasChanges,
  type DraftServerFields,
} from "./draft-field-sync";

const DEFAULT_DEBOUNCE_MS = 500;

export interface DraftAutosaverConfig {
  postId: string | null;
  enabled: boolean;
  /** Injectable fetch (defaults to global fetch). */
  fetchImpl?: typeof fetch;
  debounceMs?: number;
  /** Injectable timers so tests can drive the debounce with a manual clock. */
  setTimeoutImpl?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutImpl?: (handle: ReturnType<typeof setTimeout>) => void;
}

export interface DraftAutosaver {
  /** Queue a debounced save. Pass the FULL current field set on every call. */
  queueSave(fields: DraftServerFields): void;
  /** Flush a pending save immediately. */
  flush(): void;
  /** Seed the known-server baseline (suppresses redundant PATCHes). Resets pending. */
  setBaseline(fields: DraftServerFields): void;
  /**
   * Record fields another request just wrote on the server (e.g. the
   * reference-video attach auto-fill) so mirroring them into the form does not
   * PATCH them back. Merges into the baseline; other fields and their pending
   * edits are untouched.
   */
  markSaved(fields: DraftServerFields): void;
  /** The values last known to be on the server (a copy). */
  baseline(): DraftServerFields;
  /** Update mutable config (postId / enabled) without recreating the instance. */
  update(config: { postId: string | null; enabled: boolean }): void;
  /** Flush a pending save and tear down (call on unmount). */
  dispose(): void;
}

/**
 * Framework-agnostic core of usePlannerServerDraft: a debounced, diff-minimal
 * autosaver that PATCHes /api/posts/[postId]. Pure of React so it can be driven
 * by a manual clock + mock fetch in node tests (no jsdom). See the hook for the
 * React binding.
 */
export function createDraftAutosaver(
  config: DraftAutosaverConfig,
): DraftAutosaver {
  let postId = config.postId;
  let enabled = config.enabled;
  const debounceMs = config.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const doFetch = config.fetchImpl ?? ((...args: Parameters<typeof fetch>) =>
    fetch(...args));
  const setT =
    config.setTimeoutImpl ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearT =
    config.clearTimeoutImpl ??
    ((handle: ReturnType<typeof setTimeout>) => clearTimeout(handle));

  let lastSent: DraftServerFields = {};
  let pending: DraftServerFields = {};
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearT(timer);
      timer = null;
    }
  };

  const send = (): void => {
    const id = postId;
    const body = pending;
    pending = {};
    if (!id || !enabled || !hasChanges(body)) return;
    // Optimistically record what we're sending so we don't resend it.
    lastSent = { ...lastSent, ...body };
    void Promise.resolve(
      doFetch(`/api/posts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    ).catch(() => {
      /* best-effort: a dropped save re-sends on the next edit */
    });
  };

  return {
    queueSave(fields) {
      if (!enabled || !postId) return;
      // `fields` is the full current set → the diff IS the complete pending set.
      // Replace (not merge) so reverting an edit before flush cancels it.
      const changed = diffDraftFields(lastSent, fields);
      pending = changed;
      clearTimer();
      if (!hasChanges(changed)) return;
      timer = setT(() => {
        timer = null;
        send();
      }, debounceMs);
    },
    flush() {
      clearTimer();
      send();
    },
    setBaseline(fields) {
      lastSent = { ...fields };
      pending = {};
      clearTimer();
    },
    markSaved(fields) {
      lastSent = { ...lastSent, ...fields };
    },
    baseline() {
      return { ...lastSent };
    },
    update(next) {
      postId = next.postId;
      enabled = next.enabled;
    },
    dispose() {
      if (timer !== null) {
        clearTimer();
        send();
      }
    },
  };
}
