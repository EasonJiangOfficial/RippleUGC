"use client";

/**
 * useExampleVideoPolling — live-status polling for the admin Trending Formats
 * tab. Polls `GET /api/admin/trending-formats` every `intervalMs` and stops
 * automatically when none of the example videos are in PENDING anymore.
 *
 * Behaviour:
 *   - Default cadence: 4 seconds.
 *   - Stops when ALL example videos across ALL formats are terminal (OK/FAILED).
 *   - Pauses when `document.visibilityState !== "visible"` (hidden tab).
 *   - Resumes immediately when the tab becomes visible again if there is still
 *     any PENDING video.
 *   - `applyLocal()` can be called by the UI to optimistically mark a video
 *     PENDING locally; the next poll then catches the eventual OK/FAILED
 *     transition.
 *
 * The hook is intentionally view-agnostic: the consumer wires the returned
 * `formats` into its UI and feeds successive snapshots through the pure
 * `detectTransitions()` helper to fire toasts.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { TrendingFormatView } from "@/lib/inspiration/trending-formats";
import { hasAnyPending } from "@/lib/inspiration/example-video-status";

export interface UseExampleVideoPollingOptions {
  /** Poll cadence in milliseconds. Default: 4000ms. */
  readonly intervalMs?: number;
  /** Initial enable flag — set false to defer polling until the UI mounts. */
  readonly enabled?: boolean;
  /**
   * Hard timeout for a single GET in milliseconds. Default: 15_000ms. Caps
   * how long a hung request can keep the hook in `loading`/`isPolling=true`
   * without re-arming. The fetch is aborted via AbortController so the
   * promise always resolves and `finally` runs.
   */
  readonly fetchTimeoutMs?: number;
}

export interface UseExampleVideoPollingResult {
  readonly formats: readonly TrendingFormatView[];
  readonly loading: boolean;
  readonly isPolling: boolean;
  readonly error: string | null;
  /** Force an immediate refetch and replace the snapshot. */
  readonly refetch: () => Promise<void>;
  /**
   * Optimistically apply a local mutation to the cached snapshot (e.g. after
   * a refetch click flips a single row back to PENDING). Triggers a
   * re-evaluation of `isPolling` so the loop resumes if it had stopped.
   */
  readonly applyLocal: (
    mutator: (formats: TrendingFormatView[]) => TrendingFormatView[],
  ) => void;
}

/**
 * Default poll cadence in milliseconds. Exported so the unit tests can lock
 * the "every 4 seconds" guarantee called out in the feature spec.
 */
export const DEFAULT_INTERVAL_MS = 4_000;

/**
 * Default hard timeout for a single GET. Picked so a transient hung request
 * can't pin the "Live" indicator forever (codex audit P1) while still
 * leaving generous headroom for the admin endpoint's worst-case latency.
 */
export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

/**
 * Aggregate every example video across every format into a single flat list
 * for the `hasAnyPending` check.
 */
function flattenVideos(formats: readonly TrendingFormatView[]) {
  return formats.flatMap((f) => f.exampleVideos);
}

/**
 * Pure decision: should we schedule another poll given the current state?
 *
 * Exported (and split from the hook body) so the polling rules — "skip when
 * hidden, skip when nothing pending, skip when disabled" — can be unit-tested
 * without spinning up a DOM. The React hook just wires this into a setTimeout
 * loop and a visibilitychange listener.
 */
export interface PollDecisionInput {
  readonly enabled: boolean;
  readonly visibility: "visible" | "hidden" | "prerender" | "unloaded";
  readonly hasPending: boolean;
}

export function shouldPoll(input: PollDecisionInput): boolean {
  if (!input.enabled) return false;
  if (input.visibility !== "visible") return false;
  if (!input.hasPending) return false;
  return true;
}

export function useExampleVideoPolling(
  options: UseExampleVideoPollingOptions = {},
): UseExampleVideoPollingResult {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const enabled = options.enabled ?? true;
  const fetchTimeoutMs = options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;

  const [formats, setFormats] = useState<readonly TrendingFormatView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Monotonically-increasing counter bumped on every fetch completion (success
  // OR failure). Included in the scheduling effect deps so a transient network
  // failure still re-arms the timer — without this, a single failed poll could
  // silently stop the loop while videos remained PENDING.
  const [fetchTick, setFetchTick] = useState(0);

  // `isPolling` is derived from `formats` + visibility, but we expose it for
  // the UI (e.g. a subtle "Live" indicator).
  const [isPolling, setIsPolling] = useState(false);

  // Refs survive across renders without retriggering the effect.
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Promise of the currently in-flight fetch (if any). Allows manual
  // `refetch()` callers to await the in-flight request rather than no-op —
  // important after mutations (save/delete) that need to see fresh data.
  const inFlightPromiseRef = useRef<Promise<void> | null>(null);
  const mountedRef = useRef(true);

  /**
   * One-shot fetch — used by the timer loop AND by the manual `refetch()`
   * exposed to callers. Guards against parallel in-flight requests by
   * returning the existing promise; this prevents request storms while still
   * letting callers `await` a fresh result.
   *
   * Every request is wrapped in an `AbortController` with a hard timeout
   * (`fetchTimeoutMs`). Without this, a single hung TCP connection would
   * leave the promise unresolved, no `finally` would run, no `fetchTick`
   * bump would happen, and the polling loop would silently stall while the
   * "Live" pulse stayed lit forever (codex audit P1).
   */
  const fetchOnce = useCallback((): Promise<void> => {
    if (inFlightPromiseRef.current) return inFlightPromiseRef.current;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), fetchTimeoutMs);
    const promise = (async () => {
      try {
        const res = await fetch("/api/admin/trending-formats", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) {
          const msg = `Failed to load trending formats (${res.status})`;
          if (mountedRef.current) setError(msg);
          return;
        }
        const data = (await res.json()) as { formats?: TrendingFormatView[] };
        if (!mountedRef.current) return;
        setFormats(data.formats ?? []);
        setError(null);
      } catch (err) {
        if (mountedRef.current) {
          // Surface aborts as a timeout so the user understands what happened.
          if (controller.signal.aborted) {
            setError("Request timed out");
          } else {
            setError(err instanceof Error ? err.message : "Network error");
          }
        }
      } finally {
        clearTimeout(timeoutId);
        inFlightPromiseRef.current = null;
        if (mountedRef.current) {
          setLoading(false);
          // Bump the tick so the scheduling effect re-arms even when the
          // fetch failed (no `formats` change) — fix for "polling silently
          // stops after a transient network error".
          setFetchTick((t) => t + 1);
        }
      }
    })();
    inFlightPromiseRef.current = promise;
    return promise;
  }, [fetchTimeoutMs]);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // Initial fetch on mount / when enabled flips on.
  useEffect(() => {
    mountedRef.current = true;
    if (!enabled) return;
    void fetchOnce();
    return () => {
      mountedRef.current = false;
      clearTimer();
    };
  }, [enabled, fetchOnce, clearTimer]);

  // Whenever the formats snapshot changes, decide whether to keep polling.
  useEffect(() => {
    clearTimer();
    if (!mountedRef.current) {
      setIsPolling(false);
      return;
    }
    // SSR-safe: in the browser `document` is defined; on the server this
    // file is "use client" so this code path doesn't run.
    const visibility =
      typeof document !== "undefined"
        ? (document.visibilityState as PollDecisionInput["visibility"])
        : "visible";
    const decide = shouldPoll({
      enabled,
      visibility,
      hasPending: hasAnyPending(flattenVideos(formats)),
    });
    if (!decide) {
      setIsPolling(false);
      return;
    }
    setIsPolling(true);
    timerRef.current = setTimeout(() => {
      void fetchOnce();
    }, intervalMs);
    return () => {
      clearTimer();
    };
    // `fetchTick` is intentionally a dep: it re-arms the timer after a failed
    // fetch (which doesn't change `formats`) so the loop survives transient
    // network errors while videos are still PENDING.
  }, [formats, fetchTick, enabled, intervalMs, fetchOnce, clearTimer]);

  // Visibility change: pause when hidden, resume when visible.
  //
  // On focus-back we ALWAYS refetch, not just when local `formats` had
  // pending rows. The local snapshot may be stale: another tab/admin could
  // have added new URLs while this tab was hidden, leaving its local view
  // with no pending rows yet a server-side scrape in progress. A single
  // catch-up GET on visibility is cheap and the eventual `setFormats` will
  // re-arm polling if the new data has any pending rows (codex audit P2).
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        if (enabled) void fetchOnce();
      } else {
        // Going hidden: drop the timer; the formats-effect will re-fire on
        // return.
        clearTimer();
        setIsPolling(false);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [enabled, fetchOnce, clearTimer]);

  /**
   * Manual refetch — called after mutations (save/delete/refetch click) where
   * the caller MUST see post-mutation data. If a poll GET is already in
   * flight (started before the mutation), awaiting that in-flight promise
   * would return stale data. Chain a fresh fetch after the in-flight one
   * settles so the caller always observes the post-mutation snapshot.
   */
  const refetch = useCallback(async (): Promise<void> => {
    const inFlight = inFlightPromiseRef.current;
    if (inFlight) {
      // Wait for the stale-risk request to finish, then issue a fresh one.
      await inFlight.catch(() => {
        /* swallow — fetchOnce already surfaces the error via setError */
      });
    }
    await fetchOnce();
  }, [fetchOnce]);

  const applyLocal = useCallback(
    (mutator: (formats: TrendingFormatView[]) => TrendingFormatView[]) => {
      setFormats((prev) => mutator([...prev]));
    },
    [],
  );

  return { formats, loading, isPolling, error, refetch, applyLocal };
}
