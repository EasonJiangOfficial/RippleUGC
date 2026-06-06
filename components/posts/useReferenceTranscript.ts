"use client";

/**
 * useReferenceTranscript — shared on-demand transcript state + polling for a
 * reference video (PublicCreatorVideo / TrendVideo). Lifted out of
 * ReferenceVideoViewer so BOTH the attached-reference viewer modal AND the
 * inspiration picker's inline preview can transcribe a video with identical
 * behaviour (no duplicated polling logic).
 *
 * Backend contract (POST /api/transcribe { videoId }):
 *   200 { transcript }            → cache + return, done.
 *   202 { status: "processing" }  → a worker job is in flight; re-POST the
 *                                    same endpoint every 5s (idempotent jobId)
 *                                    until it returns 200 (~2 min ceiling).
 *   4xx/5xx { error }             → surface the error, stop.
 *
 * Transcription is only supported for PublicCreatorVideo — the route is wired
 * to that table; TrendVideo lacks the post-URL columns. `transcriptSupported`
 * reflects that so callers can disable the control with a visible reason.
 *
 * Results are cached per (referenceType, referenceVideoId) in a module-level
 * Map so re-opening the viewer / re-previewing the same card doesn't
 * re-transcribe. Cleared on full page reload (DB-side caching covers that).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReferenceVideoType } from "@/lib/planner/reference-video";

const transcriptCache = new Map<string, string>();

function cacheKey(type: ReferenceVideoType, id: string): string {
  return `${type}:${id}`;
}

const POLL_INTERVAL_MS = 5_000;
const POLL_MAX_ATTEMPTS = 24; // ~2 min ceiling.

export interface UseReferenceTranscriptArgs {
  readonly referenceType: ReferenceVideoType;
  readonly referenceVideoId: string;
}

export interface ReferenceTranscriptState {
  readonly transcript: string | null;
  readonly transcribing: boolean;
  readonly transcriptError: string | null;
  /** Progress / timeout helper line shown while a worker job is in flight. */
  readonly transcriptStatus: string | null;
  /** False for TrendVideo (route only supports PublicCreatorVideo). */
  readonly transcriptSupported: boolean;
  readonly requestTranscript: () => Promise<void>;
}

export function useReferenceTranscript({
  referenceType,
  referenceVideoId,
}: UseReferenceTranscriptArgs): ReferenceTranscriptState {
  const [transcript, setTranscript] = useState<string | null>(() => {
    return transcriptCache.get(cacheKey(referenceType, referenceVideoId)) ?? null;
  });
  const [transcribing, setTranscribing] = useState(false);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);
  const [transcriptStatus, setTranscriptStatus] = useState<string | null>(null);

  // Holds the timer for the next scheduled poll and a generation counter that
  // invalidates any in-flight poll loop. Bumping `pollGenerationRef` makes a
  // running loop bail before it touches state — guards against overlapping
  // polls and leaked timers on unmount / video change.
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollGenerationRef = useRef(0);

  const cancelPolling = useCallback(() => {
    pollGenerationRef.current += 1;
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  // Reset transient state when the underlying video changes; tear down any
  // in-flight poll so a stale loop can't write the previous video's transcript
  // onto the new one.
  useEffect(() => {
    cancelPolling();
    setTranscriptError(null);
    setTranscriptStatus(null);
    setTranscribing(false);
    setTranscript(
      transcriptCache.get(cacheKey(referenceType, referenceVideoId)) ?? null,
    );
  }, [referenceType, referenceVideoId, cancelPolling]);

  // Tear down any scheduled poll on unmount (no leaked intervals).
  useEffect(() => cancelPolling, [cancelPolling]);

  const transcriptSupported = referenceType === "PUBLIC_CREATOR_VIDEO";

  const requestTranscript = useCallback(async () => {
    if (!transcriptSupported || transcribing) return;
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

    // POST once and act on the shared response contract. Returns true when the
    // loop is finished (success or hard failure), false when a poll is queued.
    const step = async (attempt: number): Promise<boolean> => {
      let res: Response;
      try {
        res = await fetch("/api/transcribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ videoId: referenceVideoId }),
        });
      } catch (err) {
        if (!isCurrent()) return true;
        setTranscriptError(
          err instanceof Error ? err.message : "Network error transcribing.",
        );
        return true;
      }
      if (!isCurrent()) return true;

      let body: { transcript?: string; status?: string; error?: string } = {};
      try {
        body = (await res.json()) as typeof body;
      } catch {
        /* ignore — handled per status below */
      }
      if (!isCurrent()) return true;

      // Worker job enqueued — no transcript yet. Keep the spinner up and poll.
      if (res.status === 202 || body?.status === "processing") {
        if (attempt + 1 >= POLL_MAX_ATTEMPTS) {
          setTranscriptStatus("Still transcribing — check back in a moment.");
          return true;
        }
        setTranscriptStatus("Transcribing… this can take up to a minute.");
        pollTimerRef.current = setTimeout(() => {
          if (!isCurrent()) return;
          void runLoop(attempt + 1);
        }, POLL_INTERVAL_MS);
        return false;
      }

      if (!res.ok) {
        setTranscriptError(body?.error ?? "Transcript service error.");
        return true;
      }

      const text = body?.transcript ?? "";
      if (!text) {
        setTranscriptError("Empty transcript — try again later.");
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
        setTranscribing(false);
        setTranscriptStatus((prev) =>
          prev === "Transcribing… this can take up to a minute." ? null : prev,
        );
      }
    };

    await runLoop(0);
  }, [
    transcriptSupported,
    transcribing,
    referenceType,
    referenceVideoId,
    cancelPolling,
  ]);

  return {
    transcript,
    transcribing,
    transcriptError,
    transcriptStatus,
    transcriptSupported,
    requestTranscript,
  };
}

// Exported for tests — pure module-internal state.
export const __transcriptCacheForTests = transcriptCache;
