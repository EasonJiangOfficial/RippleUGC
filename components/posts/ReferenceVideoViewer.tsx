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
import { ExternalLink, FileText, Play, Trash2, Video } from "lucide-react";
import {
  deriveEmbed,
  safeExternalHref,
  type EmbedKind,
  type ReferenceVideoSnapshot,
  type ReferenceVideoType,
  viewOnLabel,
} from "@/lib/planner/reference-video";
import { useReferenceTranscript } from "@/components/posts/useReferenceTranscript";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import { normalizeScriptSentences } from "@/lib/planner/script-sentences";

// ─── Props ──────────────────────────────────────────────────────────────────

export interface ReferenceVideoViewerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** The planner post this reference is attached to — used to write the
   *  generated transcript straight into the post's Script field. */
  readonly postId: string;
  readonly snapshot: ReferenceVideoSnapshot;
  readonly referenceType: ReferenceVideoType;
  readonly referenceVideoId: string;
  /**
   * Run the actual unlink PATCH. Resolves to `true` on success and
   * `false` on failure / rollback. The viewer only toasts success
   * and closes itself when this resolves true (codex-review-2).
   */
  readonly onUnlink: () => Promise<boolean>;
  /**
   * Called after the generated transcript is written into the post's
   * Script field, so the planner row can reflect it immediately without
   * waiting for the next poll. Optional — the write still persists
   * server-side even when omitted.
   */
  readonly onScriptFilled?: (script: string) => void;
}

// ─── Component ──────────────────────────────────────────────────────────────

export function ReferenceVideoViewer({
  open,
  onClose,
  postId,
  snapshot,
  referenceType,
  referenceVideoId,
  onUnlink,
  onScriptFilled,
}: ReferenceVideoViewerProps) {
  const toast = useToast();
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  // On-demand transcript + 202-polling — shared with the picker preview via
  // the useReferenceTranscript hook.
  const {
    transcript,
    transcribing,
    transcriptError,
    transcriptStatus,
    transcriptSupported,
    requestTranscript,
  } = useReferenceTranscript({ referenceType, referenceVideoId });

  // ─── "Generate transcript" → auto-fill the post's Script ──────────────────
  //
  // The old flow generated the transcript then made the user copy-paste it
  // into the Script field. Now clicking Generate writes it straight in. We
  // only fill after an EXPLICIT generate click that actually STARTS a
  // transcription (the ref flag arms only when no transcript exists yet, so a
  // cache-hit "Show transcript" click can never arm a deferred overwrite),
  // then PATCH `script` and toast. The planner also pulls `script` from the
  // server on its next refetch, so the field updates even if the optimistic
  // callback is omitted.
  //
  // SCRIPT_MAX mirrors the PATCH route's zod cap (`script.max(5000)` in
  // app/api/posts/[id]/route.ts) — an over-limit write would 400.
  const SCRIPT_MAX = 5000;
  const pendingScriptFill = useRef(false);
  useEffect(() => {
    if (!transcript || !pendingScriptFill.current) return;
    pendingScriptFill.current = false;
    const wasClamped = transcript.length > SCRIPT_MAX;
    const text = transcript.slice(0, SCRIPT_MAX);
    void (async () => {
      try {
        const res = await fetch(`/api/posts/${postId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ script: text }),
        });
        if (res.ok) {
          onScriptFilled?.(text);
          toast.info(
            wasClamped
              ? "Transcript added to your script (trimmed to the 5000-character limit)."
              : "Transcript added to your script.",
          );
        } else {
          // Surface the server's reason (e.g. "Only scheduled, pending,
          // failed, or rejected posts can be edited") — the transcript is
          // still shown below for manual copy.
          let msg =
            "Couldn't add the transcript to your script — copy it below instead.";
          try {
            const body = (await res.json()) as { error?: unknown };
            if (typeof body?.error === "string" && body.error) {
              msg = `Couldn't add the transcript to your script: ${body.error}`;
            }
          } catch {
            /* non-JSON body — keep the generic message */
          }
          toast.error(msg);
        }
      } catch {
        toast.error(
          "Network error adding the transcript to your script — copy it below instead.",
        );
      }
    })();
  }, [transcript, postId, toast, onScriptFilled]);

  const handleGenerateTranscript = useCallback(() => {
    // Arm the auto-fill ONLY when this click starts a real transcription.
    // With a cached transcript this button is just "Show transcript" — arming
    // then would leave a live flag that a later transcript change could
    // consume as an unintended script overwrite.
    if (!transcript) pendingScriptFill.current = true;
    void requestTranscript();
  }, [requestTranscript, transcript]);

  // Refs scraped from a pasted URL have no direct CDN media URL — `videoUrl`
  // is null but `postUrl` holds the original permalink. Fall back to it for
  // both the embed and the "open original" link so those refs aren't silently
  // un-viewable (codex MEDIUM-3).
  const effectiveUrl = snapshot.videoUrl ?? snapshot.postUrl;

  const embed: EmbedKind = useMemo(
    () => deriveEmbed({ platform: snapshot.platform, videoUrl: effectiveUrl }),
    [snapshot.platform, effectiveUrl],
  );

  // Reset the unlink-confirm toggle when the underlying video changes (the
  // hook owns transcript-state reset + poll teardown). Also disarm any pending
  // auto-fill so a cached transcript for the NEW video can't write itself into
  // the script unprompted.
  useEffect(() => {
    setConfirmUnlink(false);
    pendingScriptFill.current = false;
  }, [referenceType, referenceVideoId]);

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
    <Modal isOpen={open} onClose={onClose} title="Reference video" size="3xl">
      <div className="flex flex-col gap-5 md:flex-row md:items-start">
        {/* LEFT — portrait video + title (fixed width on desktop) */}
        <div className="w-full space-y-3 md:w-[300px] md:shrink-0">
        {/* Embed */}
        <div className="rounded-xl overflow-hidden bg-black aspect-[9/16] max-h-[70vh]">
          <EmbedFrame embed={embed} snapshot={snapshot} externalUrl={effectiveUrl} />
        </div>

        {/* Title + platform + view-original link */}
        <div className="space-y-1">
          <div className="text-sm font-medium text-themed">
            {snapshot.title?.trim() || "Untitled"}
          </div>
          <div className="flex items-center gap-2 text-xs text-themed-dim">
            <span className="uppercase tracking-wider">{snapshot.platform ?? "-"}</span>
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
        </div>
        {/* end LEFT column */}

        {/* RIGHT — actions + transcript (fills the remaining width) */}
        <div className="min-w-0 flex-1 space-y-4">
        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex flex-col items-start gap-0.5">
            <Button
              type="button"
              variant="secondary"
              onClick={handleGenerateTranscript}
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
                  {transcript ? "Show transcript" : "Transcribe → Script"}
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
          <div className="rounded-lg border border-themed bg-black/5 dark:bg-white/5 p-3 max-h-[55vh] overflow-y-auto">
            {/* Display-only reflow — one sentence per line; the stored
             *  transcript itself is never mutated. */}
            <pre
              data-testid="transcript-text"
              className="text-xs text-themed-muted whitespace-pre-wrap font-sans"
            >
              {normalizeScriptSentences(transcript)}
            </pre>
          </div>
        )}
        {transcriptError && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-xs text-red-700 dark:text-red-300">
            {transcriptError}
          </div>
        )}
        </div>
        {/* end RIGHT column */}
      </div>
    </Modal>
  );
}

// ─── Embed frame ────────────────────────────────────────────────────────────

export function EmbedFrame({
  embed,
  snapshot,
  externalUrl,
}: {
  embed: EmbedKind;
  snapshot: ReferenceVideoSnapshot;
  /** Effective open-original URL — videoUrl ?? postUrl (codex MEDIUM-3). */
  externalUrl: string | null;
}) {
  // Only YouTube's privacy-enhanced iframe and a direct video file play
  // reliably inline. TikTok/Instagram cross-site embeds are blocked or blank
  // far too often (owner: "0% of the time it loads"), so those fall through to
  // a self-healing thumbnail + a "Watch on <platform>" CTA that opens the real
  // video where it actually plays.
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

  // tiktok · instagram · unknown/no-media → reliable self-healing thumbnail
  // (never a broken-image icon: /api/thumbnail re-fetches expired CDN URLs and
  // PostThumbnail swaps to `fallback` on terminal failure) + a Watch CTA.
  const href = safeExternalHref(externalUrl);
  return (
    <div className="relative h-full w-full">
      <PostThumbnail
        src={snapshot.thumbnailUrl}
        alt={snapshot.title ?? ""}
        imgClassName="h-full w-full object-cover"
        fallback={
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-neutral-900 text-white/50">
            <Video className="h-9 w-9" />
            <span className="text-xs">Preview unavailable</span>
          </div>
        }
      />
      {/* Scrim keeps the CTA legible over any thumbnail; non-interactive so the
       *  full-bleed anchor below still receives the click. */}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-black/20" />
      {href && (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="group absolute inset-0 flex items-center justify-center"
          aria-label={viewOnLabel(snapshot.platform)}
        >
          <span className="inline-flex items-center gap-2 rounded-full bg-white/95 px-5 py-2.5 text-sm font-semibold text-black shadow-lg transition-transform duration-200 group-hover:scale-105">
            <Play className="h-4 w-4 fill-black" />
            {viewOnLabel(snapshot.platform)}
          </span>
        </a>
      )}
    </div>
  );
}
