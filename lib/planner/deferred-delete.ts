/**
 * Deferred-delete controller for the planner's row undo feature (owner,
 * 2026-08-13: "if I delete a row I should be able to undo it ... a popup
 * should come up with a 5 second loading circle ... that allows me to undo").
 *
 * `DELETE /api/posts/[id]` is a HARD delete with cascades — it also deletes
 * the attached `video` row and revokes review links, and `ScheduledPost` has
 * no soft-delete column. So "undo" cannot mean "restore what was deleted";
 * it means the DELETE is never sent in the first place. The row leaves the
 * UI immediately (optimistic, unchanged from before this feature), but the
 * actual `fetch` is held for `durationMs` — undo cancels it outright, and
 * expiry (or a forced flush) sends it exactly as before.
 *
 * Framework-agnostic core (mirrors lib/planner/draft-autosaver.ts): pure of
 * React, driven by an injectable clock + fetch, so the full state machine —
 * schedule / undo / expire / flush, success and failure — is node-testable
 * without booting React. See lib/hooks/usePlannerDeferredDelete.ts for the
 * binding.
 */

import { notifyCreditsChanged } from "@/components/credits/credits-changed";
export const PLANNER_UNDO_MS = 5000;

export interface DeferredDeleteItem {
  readonly id: string;
  readonly title: string;
  readonly startedAt: number;
}

export interface DeferredDeleteConfig<TSnapshot> {
  readonly durationMs?: number;
  /** Injectable fetch (defaults to global fetch). */
  readonly fetchImpl?: typeof fetch;
  /** Injectable timers so tests can drive the window with a manual clock. */
  readonly setTimeoutImpl?: (
    fn: () => void,
    ms: number,
  ) => ReturnType<typeof setTimeout>;
  readonly clearTimeoutImpl?: (handle: ReturnType<typeof setTimeout>) => void;
  readonly deleteUrl: (id: string) => string;
  /** Fires whenever the DISPLAYED pending list changes (schedule / undo /
   *  the moment a commit starts sending — the popup for that id disappears
   *  right away, matching a real in-flight, no-longer-cancellable request). */
  readonly onListChange: (items: readonly DeferredDeleteItem[]) => void;
  /** Undo, or a failed deferred DELETE — the row must reappear. */
  readonly onRestore: (snapshot: TSnapshot, id: string) => void;
  /** The deferred DELETE succeeded — sweep the row back out in case a poll
   *  raced it back into view while the request was in flight. */
  readonly onSweep: (id: string) => void;
  readonly onError: (message: string) => void;
}

export interface DeferredDeleteController<TSnapshot> {
  /** Begin the deferred window for an already-optimistically-removed row. */
  schedule(id: string, title: string, snapshot: TSnapshot): void;
  /** Cancel a still-pending delete and restore the row. No-op (returns
   *  false) once the commit has started sending — that request can no
   *  longer be cancelled. */
  undo(id: string): boolean;
  /** The most recently scheduled, still-cancellable id, or undefined. */
  mostRecentId(): string | undefined;
  /** True for the WHOLE deferred+in-flight window (schedule → settle) — the
   *  caller gates its poll-merge on this so a 15s poll can never restore a
   *  row mid-countdown. */
  isPending(id: string): boolean;
  /** Immediately commit every still-cancellable pending delete (unmount /
   *  beforeunload). Fire-and-forget — callers don't await page teardown. */
  flushAll(): void;
}

interface Entry<TSnapshot> {
  id: string;
  title: string;
  startedAt: number;
  snapshot: TSnapshot;
  timer: ReturnType<typeof setTimeout>;
  /** True once the DELETE fetch has started — no longer cancellable, and
   *  no longer shown in the popup list, but still `isPending` until it
   *  settles (success or failure). */
  committing: boolean;
}

export function createDeferredDeleteController<TSnapshot>(
  config: DeferredDeleteConfig<TSnapshot>,
): DeferredDeleteController<TSnapshot> {
  const durationMs = config.durationMs ?? PLANNER_UNDO_MS;
  const doFetch =
    config.fetchImpl ??
    ((...args: Parameters<typeof fetch>) => fetch(...args));
  const setT =
    config.setTimeoutImpl ??
    ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearT =
    config.clearTimeoutImpl ??
    ((handle: ReturnType<typeof setTimeout>) => clearTimeout(handle));

  const entries = new Map<string, Entry<TSnapshot>>();

  const notify = (): void => {
    config.onListChange(
      Array.from(entries.values())
        .filter((e) => !e.committing)
        .map((e) => ({ id: e.id, title: e.title, startedAt: e.startedAt })),
    );
  };

  const commit = async (id: string): Promise<void> => {
    const entry = entries.get(id);
    if (!entry || entry.committing) return; // already undone / already sent
    entry.committing = true;
    notify(); // the popup for this id disappears the instant it's unstoppable
    let refreshRequired = false;
    try {
      const res = await doFetch(config.deleteUrl(id), {
        method: "DELETE",
        keepalive: true,
      });
      if (!res.ok) {
        let body: unknown = null;
        try {
          body = await res.json();
        } catch {
          /* ignore */
        }
        refreshRequired = !!body && typeof body === "object" && "refreshRequired" in body && body.refreshRequired === true;
        if (refreshRequired) notifyCreditsChanged();
        const msg =
          body &&
          typeof body === "object" &&
          "error" in (body as Record<string, unknown>) &&
          typeof (body as { error: unknown }).error === "string"
            ? (body as { error: string }).error
            : "Couldn't delete post";
        config.onRestore(entry.snapshot, id);
        config.onError(msg);
      } else {
        // ⛳ A REFUND IS A BALANCE CHANGE TOO (owner, 2026-09-06). The spend
        // paths announce; these did not, so deleting a boosted post put the
        // credits back in the ledger and the rail kept the old figure until a
        // hard reload. Owner, on the planner X: *"I delted the video row with
        // the x and it didnt reufnd me the credits"* — it HAD refunded (REFUND
        // +2.00, balanceAfter 500.00); only the readout was stale.
        notifyCreditsChanged();
        config.onSweep(id);
      }
    } catch (err) {
      config.onRestore(entry.snapshot, id);
      config.onError(
        err instanceof Error ? err.message : "Network error: couldn't delete",
      );
    } finally {
      entries.delete(id);
      notify();
      // Clear the optimistic pending guard first, then fetch authoritative
      // targets after a partial provider cancellation. Legacy refusals retain
      // their existing snapshot rollback and undo semantics.
      if (refreshRequired && typeof window !== "undefined") window.dispatchEvent(new Event("ripple:planner-refresh"));
    }
  };

  return {
    schedule(id, title, snapshot) {
      const timer = setT(() => {
        void commit(id);
      }, durationMs);
      entries.set(id, {
        id,
        title,
        startedAt: Date.now(),
        snapshot,
        timer,
        committing: false,
      });
      notify();
    },
    undo(id) {
      const entry = entries.get(id);
      if (!entry || entry.committing) return false;
      clearT(entry.timer);
      entries.delete(id);
      notify();
      config.onRestore(entry.snapshot, id);
      return true;
    },
    mostRecentId() {
      const ids = Array.from(entries.values())
        .filter((e) => !e.committing)
        .map((e) => e.id);
      return ids[ids.length - 1];
    },
    isPending(id) {
      return entries.has(id);
    },
    flushAll() {
      for (const [id, entry] of entries) {
        if (entry.committing) continue;
        clearT(entry.timer);
        void commit(id);
      }
    },
  };
}
