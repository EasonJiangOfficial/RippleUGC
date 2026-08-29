"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * THREE states, never two: loading / error-with-retry / data.
 *
 * ═══ THE BUG THIS EXISTS TO KILL ═══════════════════════════════════════════
 * The shape that spread across seven screens:
 *
 *     const [data, setData] = useState(EMPTY);
 *     const [loaded, setLoaded] = useState(false);
 *     try { const res = await fetch(url); if (res.ok) setData(await res.json()); }
 *     finally { setLoaded(true); }
 *
 * There is no error branch, so a 500, an expired session, or a dropped
 * connection renders EXACTLY the same screen as a genuinely empty account: an
 * empty library, a blank panel, "Nothing here yet". That is not cosmetic.
 * Telling a creator with six live edit jobs that nothing is with their editor,
 * or a leader with twelve courses that they have none, invites them to
 * re-create work that already exists — and the screens that hide the send /
 * submit affordance behind that same flag silently remove the way OUT of the
 * broken state.
 *
 * ═══ CONTRACT ══════════════════════════════════════════════════════════════
 * `load` MUST throw (or reject) on failure. A promise that RESOLVES is taken
 * as the truth about the resource, so a loader that swallows a non-2xx and
 * returns `[]` re-creates the exact bug this hook removes. Wrap `load` in
 * `useCallback` — the hook keys its initial read off the function's identity.
 *
 * A failed REFRESH (a poll tick, a re-read after a mutation) never blanks a
 * screen that already has data: the last good value keeps rendering and the
 * status stays "ready". Only a read with nothing to fall back on becomes
 * "error".
 */

/** The sentence shown when the failure carries no server-authored message. */
export const RESOURCE_ERROR =
  "We couldn't load this. Check your connection and try again.";

export interface UseResourceResult<T> {
  readonly status: "loading" | "error" | "ready";
  /** The last successfully loaded value; null until the first one arrives. */
  readonly data: T | null;
  /** Set only while `status === "error"`. */
  readonly error: string | null;
  /** Re-read. Safe from a retry button, a poll tick, or after a mutation. */
  readonly reload: () => Promise<void>;
}

/**
 * Browser network failures ("Failed to fetch", "Load failed",
 * "NetworkError when attempting to fetch resource") are not sentences anyone
 * can act on, so only a message the API deliberately sent is passed through.
 */
function messageOf(err: unknown): string {
  const raw = err instanceof Error ? err.message.trim() : "";
  if (!raw || /fetch|network|load failed/i.test(raw)) return RESOURCE_ERROR;
  return raw;
}

export function useResource<T>(load: () => Promise<T>): UseResourceResult<T> {
  const [state, setState] = useState<{
    status: "loading" | "error" | "ready";
    data: T | null;
    error: string | null;
  }>({ status: "loading", data: null, error: null });

  // Ignore a response that a newer read has already overtaken, and any
  // response that lands after unmount.
  const seq = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    const ticket = ++seq.current;
    try {
      const data = await load();
      if (!alive.current || ticket !== seq.current) return;
      setState({ status: "ready", data, error: null });
    } catch (err) {
      if (!alive.current || ticket !== seq.current) return;
      setState((prev) =>
        prev.status === "ready"
          ? prev
          : { status: "error", data: null, error: messageOf(err) },
      );
    }
  }, [load]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { ...state, reload };
}
