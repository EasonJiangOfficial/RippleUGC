"use client";

/**
 * ReferenceVideoViewer — modal that plays back the linked reference video
 * and offers an on-demand transcript.
 *
 * Embed strategy (see lib/planner/reference-video#deriveEmbed):
 *   * YouTube  → privacy-enhanced iframe.
 *   * TikTok   → tiktok.com/embed/v2/<id> iframe + permalink fallback.
 *   * Instagram → permalink + /embed/ iframe + permalink fallback.
 *   * Direct .mp4/.mov/.webm → native <video> tag.
 *   * Unknown / no media → thumbnail + "View on <platform>" link.
 *
 * Transcript:
 *   * POST /api/transcribe { videoId } — only supported for
 *     PublicCreatorVideo (the route hard-fails 404 for any other source).
 *     The button is disabled for TrendVideo with VISIBLE helper text
 *     explaining why (codex-review-6: disabled controls can't be focused,
 *     so a `title` attribute is unreachable by AT/keyboard users).
 *   * Result is cached per (referenceType, referenceVideoId) in a module-
 *     level Map so re-opening the viewer doesn't re-transcribe.
 *
 * Unlink:
 *   * Delegated to a parent callback (onUnlink) that returns a Promise<bool>.
 *     The viewer only emits the "Reference video removed" toast and closes
 *     itself when the PATCH resolves true (codex-review-2: the old sync
 *     "fire and toast" pattern showed a green toast on a 4xx).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";
import { ExternalLink, FileText, Trash2 } from "lucide-react";
import {
  deriveEmbed,
  safeExternalHref,
  type EmbedKind,
  type ReferenceVideoSnapshot,
  type ReferenceVideoType,
  viewOnLabel,
} from "@/lib/planner/reference-video";

// Module-level transcript cache so the panel doesn't re-transcribe the
// same video when re-opened mid-session. Keyed by (type, id). Cleared
// on full page reload, which is fine — DB-side caching kicks in there.
const transcriptCache = new Map<string, string>();

function cacheKey(type: ReferenceVideoType, id: string): string {
  return `${type}:${id}`;
}

// Async-transcription polling cadence. The backend enqueues a worker job and
// answers 202 { status: "processing" }; the viewer then re-POSTs the same
// endpoint until it returns 200 { transcript }. Deterministic jobId keeps the
// enqueue idempotent, so repeated polls don't pile up worker jobs.
const POLL_INTERVAL_MS = 5_000;
const POLL_MAX_ATTEMPTS = 24; // ~2 min ceiling.

// ─── Props ──────────────────────────────────────────────────────────────────

export interface ReferenceVideoViewerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly snapshot: ReferenceVideoSnapshot;
  readonly referenceType: ReferenceVideoType;
  readonly referenceVideoId: string;
  /**
   * Run the actual unlink PATCH. Resolves to `true` on success and
   * `false` on failure / rollback. The viewer only toasts success
   * and closes itself when this resolves true (codex-review-2).
   */
  readonly onUnlink: () => Promise<boolean>;
}

// ─── Component ──────────────────────────────────────────────────────────────

export function ReferenceVideoViewer({
  open,
  onClose,
  snapshot,
  referenceType,
  referenceVideoId,
  onUnlink,
}: ReferenceVideoViewerProps) {
  const toast = useToast();
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [transcript, setTranscript] = useState<string | null>(() => {
    return transcriptCache.get(cacheKey(referenceType, referenceVideoId)) ?? null;
  });
  const [transcribing, setTranscribing] = useState(false);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);
  // Helper line shown beneath the spinner while a worker job is in flight
  // (and the timeout notice once polling gives up).
  const [transcriptStatus, setTranscriptStatus] = useState<string | null>(null);

  // Holds the timer for the next scheduled poll and a generation counter that
  // invalidates any in-flight poll loop. Bumping `pollGenerationRef` makes a
  // running loop bail before it touches state — this is how we guard against
  // overlapping polls and prevent leaked timers on unmount / video change.
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollGenerationRef = useRef(0);

  // Cancel any scheduled poll + invalidate the running loop. Called on unmount
  // and whenever the underlying video changes.
  const cancelPolling = useCallback(() => {
    pollGenerationRef.current += 1;
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  // Refs scraped from a pasted URL have no direct CDN media URL — `videoUrl`
  // is null but `postUrl` holds the original permalink. Fall back to it for
  // both the embed and the "open original" link so those refs aren't silently
  // un-viewable (codex MEDIUM-3).
  const effectiveUrl = snapshot.videoUrl ?? snapshot.postUrl;

  const embed: EmbedKind = useMemo(
    () => deriveEmbed({ platform: snapshot.platform, videoUrl: effectiveUrl }),
    [snapshot.platform, effectiveUrl],
  );

  // Reset transient state when the underlying video changes. Also tear down
  // any in-flight transcription poll so a stale loop can't write the previous
  // video's transcript onto the new one (and so we never leak a timer).
  useEffect(() => {
    cancelPolling();
    setConfirmUnlink(false);
    setTranscriptError(null);
    setTranscriptStatus(null);
    setTranscribing(false);
    setTranscript(
      transcriptCache.get(cacheKey(referenceType, referenceVideoId)) ?? null,
    );
  }, [referenceType, referenceVideoId, cancelPolling]);

  // Tear down any scheduled poll on unmount (no leaked intervals).
  useEffect(() => cancelPolling, [cancelPolling]);

  // Transcript is only supported for PublicCreatorVideo because the
  // /api/transcribe route is wired to that table. TrendVideo lacks the
  // necessary post-URL columns (caption only).
  const transcriptSupported = referenceType === "PUBLIC_CREATOR_VIDEO";

  const handleTranscript = useCallback(async () => {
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

    // POST /api/transcribe once and act on the shared response contract:
    //   200 { transcript } → cache + render, done.
    //   202 { status:"processing" } (or res.status === 202) → schedule a poll.
    //   4xx/5xx { error } → surface the error, stop.
    // Returns true when the loop is finished (success or hard failure), false
    // when another poll has been scheduled.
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

      // Parse the body once; tolerate a non-JSON body on error responses.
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

    // Drives `step`, flipping the spinner off once the loop terminates (a
    // hard failure, success, or timeout) — but NOT while a poll is pending.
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

  const handleConfirmUnlink = useCallback(async () => {
    if (unlinking) return;
    setUnlinking(true);
    try {
      const ok = await onUnlink();
      // Only toast on success — failures are surfaced by the cell's own
      // toast.error inside performUnlink (codex-review-2).
      if (ok) toast.info("Reference video removed.");
    } finally {
      setUnlinking(false);
    }
  }, [onUnlink, toast, unlinking]);

  return (
    <Modal isOpen={open} onClose={onClose} title="Reference video">
      <div className="space-y-4">
        {/* Embed */}
        <div className="rounded-xl overflow-hidden bg-black aspect-[9/16] max-h-[60vh]">
          <EmbedFrame embed={embed} snapshot={snapshot} externalUrl={effectiveUrl} />
        </div>

        {/* Title + platform + view-original link */}
        <div className="space-y-1">
          <div className="text-sm font-medium text-themed">
            {snapshot.title?.trim() || "Untitled"}
          </div>
          <div className="flex items-center gap-2 text-xs text-themed-dim">
            <span className="uppercase tracking-wider">{snapshot.platform ?? "—"}</span>
            {/* Anchors only render for parseable http(s) URLs. A poisoned
             *  snapshot containing `javascript:alert(1)` would otherwise
             *  execute on click (codex-review-pass-2). */}
            {(() => {
              const href = safeExternalHref(effectiveUrl);
              return href ? (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 underline"
                >
                  {viewOnLabel(snapshot.platform)}
                  <ExternalLink className="w-3 h-3" />
                </a>
              ) : null;
            })()}
          </div>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex flex-col items-start gap-0.5">
            <Button
              type="button"
              variant="secondary"
              onClick={handleTranscript}
              disabled={!transcriptSupported || transcribing}
              aria-describedby={
                !transcriptSupported ? "transcript-unsupported" : undefined
              }
            >
              {transcribing ? (
                <span className="inline-flex items-center gap-2">
                  <Spinner size="sm" />
                  Transcribing…
                </span>
              ) : (
                <span className="inline-flex items-center gap-2">
                  <FileText className="w-4 h-4" />
                  {transcript ? "Show transcript" : "Generate transcript"}
                </span>
              )}
            </Button>
            {!transcriptSupported && (
              // Visible helper text so the disabled reason is conveyed to
              // keyboard users + AT (codex-review-6: a `title` attribute
              // on a disabled button is unreachable).
              <span
                id="transcript-unsupported"
                className="text-[10px] text-themed-dim"
              >
                Transcripts are only available for creator videos.
              </span>
            )}
            {transcriptSupported && transcriptStatus && (
              // Worker-job progress / timeout line shown while (or just after)
              // an async transcription poll is in flight. aria-live so AT users
              // hear the "this can take up to a minute" update.
              <span
                className="text-[10px] text-themed-dim"
                role="status"
                aria-live="polite"
              >
                {transcriptStatus}
              </span>
            )}
          </div>

          {confirmUnlink ? (
            <div className="inline-flex items-center gap-2 text-xs">
              <span className="text-themed-muted">Remove reference?</span>
              <Button
                type="button"
                variant="danger"
                onClick={handleConfirmUnlink}
                disabled={unlinking}
              >
                {unlinking ? "Removing…" : "Confirm"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setConfirmUnlink(false)}
                disabled={unlinking}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="ghost"
              onClick={() => setConfirmUnlink(true)}
            >
              <span className="inline-flex items-center gap-2">
                <Trash2 className="w-4 h-4" />
                Unlink
              </span>
            </Button>
          )}
        </div>

        {/* Transcript display */}
        {transcript && (
          <div className="rounded-lg border border-themed bg-black/5 dark:bg-white/5 p-3 max-h-48 overflow-y-auto">
            <pre className="text-xs text-themed-muted whitespace-pre-wrap font-sans">
              {transcript}
            </pre>
          </div>
        )}
        {transcriptError && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-xs text-red-700 dark:text-red-300">
            {transcriptError}
          </div>
        )}
      </div>
    </Modal>
  );
}

// ─── Embed frame ────────────────────────────────────────────────────────────

function EmbedFrame({
  embed,
  snapshot,
  externalUrl,
}: {
  embed: EmbedKind;
  snapshot: ReferenceVideoSnapshot;
  /** Effective open-original URL — videoUrl ?? postUrl (codex MEDIUM-3). */
  externalUrl: string | null;
}) {
  if (embed.kind === "youtube") {
    return (
      <iframe
        src={embed.embedUrl}
        title="YouTube video player"
        allow="accelerometer; clipboard-write; encrypted-media; picture-in-picture"
        allowFullScreen
        className="w-full h-full"
      />
    );
  }
  if (embed.kind === "tiktok") {
    return (
      <iframe
        src={embed.embedUrl}
        title="TikTok video player"
        allow="encrypted-media; picture-in-picture"
        allowFullScreen
        className="w-full h-full"
      />
    );
  }
  if (embed.kind === "instagram") {
    return (
      <iframe
        src={embed.embedUrl}
        title="Instagram video player"
        allow="encrypted-media; picture-in-picture"
        allowFullScreen
        className="w-full h-full"
      />
    );
  }
  if (embed.kind === "mp4") {
    return (
      <video
        src={embed.src}
        controls
        playsInline
        className="w-full h-full object-contain"
      />
    );
  }
  // thumbnail-fallback
  return (
    <div className="w-full h-full relative flex items-center justify-center">
      {snapshot.thumbnailUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={snapshot.thumbnailUrl}
          alt={snapshot.title ?? ""}
          className="w-full h-full object-contain"
        />
      ) : (
        <div className="text-themed-dim text-xs">No preview available</div>
      )}
      {(() => {
        // Same gate as the title-row link — render anchor only for
        // parseable http(s) URLs (codex-review-pass-2).
        const href = safeExternalHref(externalUrl);
        return href ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="absolute bottom-3 right-3 px-3 py-1.5 rounded-lg bg-white/90 text-black text-xs font-medium inline-flex items-center gap-1.5"
          >
            {viewOnLabel(snapshot.platform)}
            <ExternalLink className="w-3 h-3" />
          </a>
        ) : null;
      })()}
    </div>
  );
}

// Export the cache for testing — pure module-internal state.
export const __transcriptCacheForTests = transcriptCache;
