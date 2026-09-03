"use client";

/**
 * useReferenceTranscript — shared on-demand transcript state + polling for a
 * reference video (PublicCreatorVideo / TrendVideo). Lifted out of
 * ReferenceVideoViewer so BOTH the attached-reference viewer modal AND the
 * inspiration picker's inline preview can transcribe a video with identical
 * behaviour (no duplicated polling logic).
 *
 * Backend contract (POST /api/transcribe { videoId, referenceType }):
 *   200 { transcript }            → cache + return, done.
 *   202 { status: "processing" }  → a worker job is in flight; re-POST the
 *                                    same endpoint (idempotent jobId) on the
 *                                    BACKING-OFF cadence in
 *                                    ./transcript-poll until it returns 200.
 *                                    When the window there expires the loop
 *                                    stops and flips `pollExpired` — the job
 *                                    is still running, so callers offer a
 *                                    control that calls `requestTranscript`
 *                                    again and resumes watching IN PLACE (no
 *                                    reload, so `transcriptCache` survives).
 *   429 { error, code:
 *     "asr_budget_exhausted" }     → the shared daily ASR budget is spent —
 *                                    NOT a transcription failure. `transcript
 *                                    Error` carries the route's own honest
 *                                    "temporarily at capacity" message
 *                                    unchanged, and `budgetExhausted` flips
 *                                    true so callers can withdraw the
 *                                    "Transcribe" affordance instead of
 *                                    inviting an immediate re-click that is
 *                                    guaranteed to fail identically until the
 *                                    daily counter resets (same reasoning as
 *                                    InlineVideoPlayer's isPermanentlyUnsupported
 *                                    — a retry with zero chance of succeeding
 *                                    right now shouldn't be offered as one).
 *   4xx/5xx { error }             → surface the error, stop (retry stays on).
 *
 * Transcription is supported for BOTH reference types — PublicCreatorVideo
 * and TrendVideo both carry mediaUrl/postUrl/transcript columns, and the
 * route dispatches on `referenceType` to the matching table (see
 * lib/transcription.ts's loadReferenceVideoMedia/persistTranscript).
 *
 * Results are cached per (referenceType, referenceVideoId) in a module-level
 * Map so re-opening the viewer / re-previewing the same card doesn't
 * re-transcribe. Cleared on full page reload (DB-side caching covers that).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReferenceVideoType } from "@/lib/planner/reference-video";
import {
  TRANSCRIBE_LONG_JOB_MS,
  TRANSCRIBE_POLL_WINDOW_MS,
  TRANSCRIBE_STATUS_EXPIRED,
  TRANSCRIBE_STATUS_LINES,
  TRANSCRIBE_STATUS_STILL_WORKING,
  TRANSCRIBE_STATUS_WORKING,
  transcribePollDelayMs,
} from "./transcript-poll";

const transcriptCache = new Map<string, string>();

function cacheKey(type: ReferenceVideoType, id: string): string {
  return `${type}:${id}`;
}

export interface UseReferenceTranscriptArgs {
  readonly referenceType: ReferenceVideoType;
  readonly referenceVideoId: string;
  /**
   * A transcript the caller already has (e.g. server-rendered onto the card).
   * Seeds the shared cache so no request is made for it at all.
   */
  readonly initialTranscript?: string | null;
}

export interface ReferenceTranscriptState {
  readonly transcript: string | null;
  readonly transcribing: boolean;
  readonly transcriptError: string | null;
  /** Progress / timeout helper line shown while a worker job is in flight. */
  readonly transcriptStatus: string | null;
  /**
   * True when `transcriptError` is specifically the shared daily ASR budget
   * denial (429 `code: "asr_budget_exhausted"`), never a genuine
   * transcription failure. Callers should disable their "Transcribe"/"Retry"
   * control while this is true — a re-click before the daily counter resets
   * is a guaranteed no-op, not a real retry.
   */
  readonly budgetExhausted: boolean;
  /**
   * True when the poll window elapsed with the worker job STILL running —
   * not a failure and not a timeout of the transcription itself. Callers
   * render a resume control that calls `requestTranscript` again; the server
   * job is untouched and the next poll picks it up where it is. Never true
   * at the same time as `budgetExhausted` (a budget denial ends the loop
   * before any polling), so the "no retry when the budget is exhausted" rule
   * is unaffected.
   */
  readonly pollExpired: boolean;
  readonly requestTranscript: () => Promise<void>;
}

export function useReferenceTranscript({
  referenceType,
  referenceVideoId,
  initialTranscript,
}: UseReferenceTranscriptArgs): ReferenceTranscriptState {
  // Fold any caller-supplied transcript into the shared cache, then read the
  // cache — one path, so a seeded value and a previously-fetched one behave
  // identically (including across the reset effect below).
  const readCached = useCallback((): string | null => {
    const key = cacheKey(referenceType, referenceVideoId);
    if (initialTranscript) transcriptCache.set(key, initialTranscript);
    return transcriptCache.get(key) ?? null;
  }, [referenceType, referenceVideoId, initialTranscript]);

  const [transcript, setTranscript] = useState<string | null>(readCached);
  const [transcribing, setTranscribing] = useState(false);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);
  const [transcriptStatus, setTranscriptStatus] = useState<string | null>(null);
  const [budgetExhausted, setBudgetExhausted] = useState(false);
  const [pollExpired, setPollExpired] = useState(false);

  // Holds the timer for the next scheduled poll and a generation counter that
  // invalidates any in-flight poll loop. Bumping `pollGenerationRef` makes a
  // running loop bail before it touches state — guards against overlapping
  // polls and leaked timers on unmount / video change.
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollGenerationRef = useRef(0);

  // PUSH half of the wait (see app/api/transcribe/events/route.ts). The poll
  // above is a WAIT: on a job that finishes in ~3 s it can sit on a ready
  // transcript for the rest of a backoff interval. This stream fires the
  // moment the worker is done, and its handler just wakes the SAME poll loop
  // early — one code path produces the result, so SSE can never disagree with
  // the poll about what the transcript is.
  //
  // The poll deliberately STAYS RUNNING alongside it: SSE is routinely killed
  // by corporate proxies, and losing the stream must cost latency, not the
  // transcript. First one to land wins.
  const eventSourceRef = useRef<EventSource | null>(null);
  /** Set while a poll is queued; wakes it early. Cleared once used. */
  const wakeRef = useRef<(() => void) | null>(null);

  const closeEventSource = useCallback(() => {
    wakeRef.current = null;
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
  }, []);

  const cancelPolling = useCallback(() => {
    pollGenerationRef.current += 1;
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    closeEventSource();
  }, [closeEventSource]);

  // Reset transient state when the underlying video changes; tear down any
  // in-flight poll so a stale loop can't write the previous video's transcript
  // onto the new one.
  useEffect(() => {
    cancelPolling();
    setTranscriptError(null);
    setTranscriptStatus(null);
    setTranscribing(false);
    setBudgetExhausted(false);
    setPollExpired(false);
    setTranscript(readCached());
  }, [referenceType, referenceVideoId, cancelPolling, readCached]);

  // Tear down any scheduled poll on unmount (no leaked intervals).
  useEffect(() => cancelPolling, [cancelPolling]);

  const requestTranscript = useCallback(async () => {
    if (transcribing) return;
    const key = cacheKey(referenceType, referenceVideoId);
    const cached = transcriptCache.get(key);
    if (cached) {
      setTranscript(cached);
      return;
    }

    // Open a fresh poll generation. Any previously-running loop is invalidated
    // by the bump so two clicks can never run overlapping poll loops.
    cancelPolling();
    const generation = pollGenerationRef.current;
    const isCurrent = () => pollGenerationRef.current === generation;

    setTranscribing(true);
    setTranscriptError(null);
    setTranscriptStatus(null);
    setBudgetExhausted(false);
    setPollExpired(false);

    // The window is measured from the first POST of THIS watch. Resuming
    // after an expiry starts a fresh window rather than resuming a spent one.
    const watchStartedAt = Date.now();

    // Opened lazily on the FIRST 202 — a request answered 200 from cache never
    // opens a connection at all. Idempotent, and silent on every failure: if
    // EventSource is missing (SSR / older runtime) or the stream errors, the
    // poll loop is untouched and still produces the transcript.
    const openEventSource = () => {
      if (eventSourceRef.current) return;
      if (typeof EventSource === "undefined") return;
      try {
        const es = new EventSource(
          `/api/transcribe/events?videoId=${encodeURIComponent(
            referenceVideoId,
          )}&referenceType=${encodeURIComponent(referenceType)}`,
        );
        // The payload is a bare "ready"/"failed" flag by design — the
        // transcript itself is always read back through POST /api/transcribe,
        // so there is nothing here to parse or trust.
        es.onmessage = () => {
          wakeRef.current?.();
        };
        es.onerror = () => {
          // Proxy killed it, or the route is unreachable. The poll is the
          // fallback and is already running; nothing to report to the user.
        };
        eventSourceRef.current = es;
      } catch {
        // Never let stream setup break transcription.
      }
    };

    // POST once and act on the shared response contract. Returns true when the
    // loop is finished (success or hard failure), false when a poll is queued.
    const step = async (attempt: number): Promise<boolean> => {
      let res: Response;
      try {
        res = await fetch("/api/transcribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ videoId: referenceVideoId, referenceType }),
        });
      } catch (err) {
        if (!isCurrent()) return true;
        setTranscriptError(
          err instanceof Error ? err.message : "Network error transcribing.",
        );
        return true;
      }
      if (!isCurrent()) return true;

      let body: {
        transcript?: string;
        status?: string;
        error?: string;
        code?: string;
      } = {};
      try {
        body = (await res.json()) as typeof body;
      } catch {
        /* ignore — handled per status below */
      }
      if (!isCurrent()) return true;

      // Worker job enqueued — no transcript yet. Keep the spinner up and poll.
      if (res.status === 202 || body?.status === "processing") {
        const elapsed = Date.now() - watchStartedAt;
        const delay = transcribePollDelayMs(attempt);
        // Stop once the NEXT poll would land outside the window, so the loop
        // never runs a request it has already decided not to wait for.
        if (elapsed + delay >= TRANSCRIBE_POLL_WINDOW_MS) {
          setTranscriptStatus(TRANSCRIBE_STATUS_EXPIRED);
          setPollExpired(true);
          return true;
        }
        setTranscriptStatus(
          elapsed >= TRANSCRIBE_LONG_JOB_MS
            ? TRANSCRIBE_STATUS_STILL_WORKING
            : TRANSCRIBE_STATUS_WORKING,
        );
        pollTimerRef.current = setTimeout(() => {
          if (!isCurrent()) return;
          wakeRef.current = null;
          void runLoop(attempt + 1);
        }, delay);
        // What the SSE message calls: skip the remaining wait and poll NOW.
        // Nulled first so a burst of messages wakes the loop exactly once.
        wakeRef.current = () => {
          if (!isCurrent()) return;
          if (pollTimerRef.current !== null) {
            clearTimeout(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          wakeRef.current = null;
          void runLoop(attempt + 1);
        };
        openEventSource();
        return false;
      }

      if (!res.ok) {
        setTranscriptError(body?.error ?? "Transcript service error.");
        // A budget denial is NOT a transcription failure — see the module
        // doc. Distinguishing on the route's `code` (never on message text,
        // which is free to be reworded) is what lets the UI withdraw the
        // retry affordance ONLY for the guaranteed-no-op case, while a
        // genuine failure (502, etc.) keeps the button live.
        setBudgetExhausted(body?.code === "asr_budget_exhausted");
        return true;
      }

      const text = body?.transcript ?? "";
      if (!text) {
        setTranscriptError("Empty transcript. Try again later.");
        return true;
      }
      transcriptCache.set(key, text);
      setTranscript(text);
      return true;
    };

    // Drives `step`, flipping the spinner off once the loop terminates (a hard
    // failure, success, or timeout) — but NOT while a poll is pending.
    const runLoop = async (attempt: number): Promise<void> => {
      const done = await step(attempt);
      if (done && isCurrent()) {
        pollTimerRef.current = null;
        // Nothing left to wake — drop the stream rather than leaving a live
        // connection per finished transcript.
        closeEventSource();
        setTranscribing(false);
        // Clear the in-flight progress line, but never the expired line —
        // that one is the label on the resume affordance.
        setTranscriptStatus((prev) =>
          prev !== null &&
          prev !== TRANSCRIBE_STATUS_EXPIRED &&
          TRANSCRIBE_STATUS_LINES.includes(prev)
            ? null
            : prev,
        );
      }
    };

    await runLoop(0);
  }, [
    transcribing,
    referenceType,
    referenceVideoId,
    cancelPolling,
    closeEventSource,
  ]);

  return {
    transcript,
    transcribing,
    transcriptError,
    transcriptStatus,
    budgetExhausted,
    pollExpired,
    requestTranscript,
  };
}

// Exported for tests — pure module-internal state.
export const __transcriptCacheForTests = transcriptCache;
