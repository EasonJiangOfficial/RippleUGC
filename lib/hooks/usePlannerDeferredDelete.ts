"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  createDeferredDeleteController,
  type DeferredDeleteController,
  type DeferredDeleteItem,
} from "@/lib/planner/deferred-delete";
import { isUndoDeleteShortcut } from "@/lib/planner/undo-shortcut";

export interface UsePlannerDeferredDeleteOptions<TSnapshot> {
  /** Undo, or a failed deferred DELETE — re-insert the row. */
  readonly onRestore: (snapshot: TSnapshot, id: string) => void;
  /** Deferred DELETE succeeded — sweep the row back out in case a poll
   *  raced it back in while the request was in flight. */
  readonly onSweep: (id: string) => void;
  readonly onError: (message: string) => void;
  /** Defaults to `/api/posts/${id}`. */
  readonly deleteUrl?: (id: string) => string;
}

export interface UsePlannerDeferredDeleteResult<TSnapshot> {
  /** The live undo-popup stack, most-recently-scheduled first. */
  readonly pending: readonly DeferredDeleteItem[];
  scheduleDelete: (id: string, title: string, snapshot: TSnapshot) => void;
  undoDelete: (id: string) => boolean;
  /** True for the whole deferred+in-flight window — gate poll-restores on
   *  this so a 15s poll can never resurrect a row mid-countdown. */
  isDeletePending: (id: string) => boolean;
}

/**
 * React binding for {@link createDeferredDeleteController}. Owns the
 * controller's lifetime, mirrors its pending list into state for rendering
 * the undo popup, flushes every still-pending delete on unmount AND
 * `beforeunload` (edge case: navigating away or closing the tab inside the
 * window must SEND the delete, not silently drop it), and wires the global
 * Cmd+Z / Ctrl+Z shortcut to undo the most recent one — except inside a text
 * input, where the browser's own text-undo must win.
 */
export function usePlannerDeferredDelete<TSnapshot>(
  options: UsePlannerDeferredDeleteOptions<TSnapshot>,
): UsePlannerDeferredDeleteResult<TSnapshot> {
  const [pending, setPending] = useState<readonly DeferredDeleteItem[]>([]);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const controllerRef = useRef<DeferredDeleteController<TSnapshot> | null>(
    null,
  );
  if (controllerRef.current === null) {
    controllerRef.current = createDeferredDeleteController<TSnapshot>({
      deleteUrl: options.deleteUrl ?? ((id) => `/api/posts/${id}`),
      onListChange: setPending,
      onRestore: (snapshot, id) => optionsRef.current.onRestore(snapshot, id),
      onSweep: (id) => optionsRef.current.onSweep(id),
      onError: (message) => optionsRef.current.onError(message),
    });
  }

  // Flush every still-pending delete on unmount (navigating away inside the
  // app) AND on beforeunload (tab close / reload) — the pending fetch uses
  // `keepalive: true` so it survives the latter.
  useEffect(() => {
    const controller = controllerRef.current!;
    const flush = () => controller.flushAll();
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, []);

  // Global Cmd+Z / Ctrl+Z → undo the most recent pending delete, unless the
  // event targets a text-editing surface (its own undo must win).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (
        !isUndoDeleteShortcut({
          key: event.key,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          shiftKey: event.shiftKey,
          target,
        })
      ) {
        return;
      }
      const id = controllerRef.current!.mostRecentId();
      if (!id) return;
      event.preventDefault();
      controllerRef.current!.undo(id);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const scheduleDelete = useCallback(
    (id: string, title: string, snapshot: TSnapshot) => {
      controllerRef.current!.schedule(id, title, snapshot);
    },
    [],
  );
  const undoDelete = useCallback(
    (id: string) => controllerRef.current!.undo(id),
    [],
  );
  const isDeletePending = useCallback(
    (id: string) => controllerRef.current!.isPending(id),
    [],
  );

  return { pending, scheduleDelete, undoDelete, isDeletePending };
}
