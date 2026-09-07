"use client";

/**
 * ReferenceVideoViewer — elevated slide-out that plays back the linked
 * reference video and surfaces the same detail sections as the inspiration
 * trending-video slide-outs (VideoPreviewSlideout / AddToPlannerSlideout).
 *
 * Layout is no longer expressed here: it is `VideoDetailBody`, the ONE shared
 * body every inspiration slide-out now composes (see that component's module
 * doc for the owner report that forced the extraction). This surface supplies
 * only what is specific to an ATTACHED reference:
 *   * `actions`           — Unlink (campaign / "Add to Auto Poster" are
 *                           intentionally absent: the user is already on a
 *                           planner post row)
 *   * `transcriptActions` — "Transcribe → Script" / "Use as Script"
 *   * `player`            — the YouTube iframe override
 *
 * One deliberate change came with that migration: the SCRIPT block used to sit
 * inside the right-hand insights column here, while both inspiration
 * slide-outs already rendered it full-width beneath both columns. Full-width is
 * correct and is what `VideoTranscriptSection` was extracted to make possible —
 * a narrow script column is the exact thing the owner called "cramped". This
 * surface was the last one still doing it the old way.
 *
 * Why a SlideoutPanel (not Modal): the owner asked for the same UI as the
 * inspiration trending slideout. Nesting above PlannerSlideout uses
 * SLIDEOUT_LAYER_ELEVATED — the same layer InspirationPickerPanel uses when
 * it opens from inside the posting slideout (PR #1156 elevated the old Modal
 * for the same reason; the slideout elevated layer is the matching pattern).
 *
 * Transcript:
 *   * A STORED script from GET /api/inspiration/video/[id]/insights renders
 *     immediately via VideoInsightsPanel → onTranscript (no click, no ASR).
 *   * "Transcribe → Script" is offered when there is no stored/generated
 *     script — pressing it spends ASR budget via useReferenceTranscript and
 *     then PATCHes the post's Script field (same auto-fill as before).
 *   * "Use as Script" is offered when a stored/generated script is already
 *     on screen — late enrichment used to hide the generate button with no
 *     apply path; this restores the planner-script fill without re-spending ASR.
 *
 * Unlink:
 *   * Delegated to a parent callback (onUnlink) that returns a Promise<bool>.
 *     The viewer only emits the "Reference video removed" toast and closes
 *     itself when the PATCH resolves true (codex-review-2).
 *
 * EmbedFrame remains exported for InspirationPickerPanel / ReadOnlyPostDetail
 * preview surfaces that still need the thumbnail/iframe fallback UI.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  SlideoutPanel,
  SLIDEOUT_LAYER_ELEVATED,
} from "@/components/ui/SlideoutPanel";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";
import { ExternalLink, FileText, Play, Trash2, Video } from "lucide-react";
import {
  deriveEmbed,
  safeExternalHref,
  toPlayerPlatform,
  type EmbedKind,
  type ReferenceVideoSnapshot,
  type ReferenceVideoType,
  viewOnLabel,
} from "@/lib/planner/reference-video";
import { useReferenceTranscript } from "@/components/posts/useReferenceTranscript";
import { TranscriptStatusLine } from "@/components/posts/TranscriptStatusLine";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import { VideoDetailBody } from "@/components/inspiration/VideoDetailBody";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";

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
  // Retain the last open payload so the slide-out EXIT animation doesn't
  // flash empty — same pattern as AddToPlannerSlideout / VideoPreviewSlideout.
  const [rendered, setRendered] = useState<{
    postId: string;
    snapshot: ReferenceVideoSnapshot;
    referenceType: ReferenceVideoType;
    referenceVideoId: string;
  } | null>(null);
  if (
    open &&
    (rendered === null ||
      rendered.referenceVideoId !== referenceVideoId ||
      rendered.referenceType !== referenceType ||
      rendered.postId !== postId ||
      rendered.snapshot !== snapshot)
  ) {
    setRendered({ postId, snapshot, referenceType, referenceVideoId });
  }

  // Esc support — SlideoutPanel doesn't listen for Escape itself.
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, onClose]);

  return (
    // Elevated layer: this viewer opens from inside PlannerSlideout (base
    // z-[101]) and must render above it — same nesting reason InspirationPicker
    // uses SLIDEOUT_LAYER_ELEVATED.
    <SlideoutPanel
      open={open}
      onClose={onClose}
      title="Reference video"
      width="max-w-5xl"
      layer={SLIDEOUT_LAYER_ELEVATED}
    >
      {rendered && (
        <ReferenceVideoBody
          key={`${rendered.referenceType}:${rendered.referenceVideoId}`}
          postId={rendered.postId}
          snapshot={rendered.snapshot}
          referenceType={rendered.referenceType}
          referenceVideoId={rendered.referenceVideoId}
          onUnlink={onUnlink}
          onScriptFilled={onScriptFilled}
        />
      )}
    </SlideoutPanel>
  );
}

// ─── Body (mounted while a video is shown) ──────────────────────────────────

function ReferenceVideoBody({
  postId,
  snapshot,
  referenceType,
  referenceVideoId,
  onUnlink,
  onScriptFilled,
}: {
  readonly postId: string;
  readonly snapshot: ReferenceVideoSnapshot;
  readonly referenceType: ReferenceVideoType;
  readonly referenceVideoId: string;
  readonly onUnlink: () => Promise<boolean>;
  readonly onScriptFilled?: (script: string) => void;
}) {
  const toast = useToast();
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [fillingScript, setFillingScript] = useState(false);

  const platform = toPlayerPlatform(snapshot.platform);
  const effectiveUrl = snapshot.videoUrl ?? snapshot.postUrl;
  const postUrl = snapshot.postUrl ?? snapshot.videoUrl ?? "";
  const posterUrl = selfHealingThumbUrl(
    referenceVideoId,
    referenceType,
    snapshot.thumbnailUrl,
  );
  // YouTube has no playable media path in InlineVideoPlayer (permanently
  // unsupported). Keep the privacy-enhanced iframe via EmbedFrame so YT refs
  // still play in-panel — same deriveEmbed path the pre-slideout viewer used.
  const youtubeEmbed = useMemo(
    () =>
      platform === "YOUTUBE"
        ? deriveEmbed({ platform: snapshot.platform, videoUrl: effectiveUrl })
        : null,
    [platform, snapshot.platform, effectiveUrl],
  );

  const {
    transcript,
    transcribing,
    transcriptError,
    transcriptStatus,
    budgetExhausted,
    pollExpired,
    requestTranscript,
  } = useReferenceTranscript({ referenceType, referenceVideoId });

  // STORED script from the insights payload (no ASR spend). Freshly-transcribed
  // text wins when the user pressed Transcribe → Script.
  const [storedTranscript, setStoredTranscript] = useState<string | null>(null);
  const effectiveTranscript = transcript ?? storedTranscript;

  // ─── Fill the post's Script from transcript text ──────────────────────────
  //
  // SCRIPT_MAX mirrors the PATCH route's zod cap (`script.max(5000)`).
  // Shared by (1) auto-fill after an explicit Transcribe → Script generate and
  // (2) the "Use as Script" button when a stored/generated transcript is already
  // on screen (late enrichment used to hide the generate affordance with no
  // apply path — see code-review follow-up on #1157).
  const SCRIPT_MAX = 5000;
  // Ref is the real lock — state only drives the busy label (same pattern as
  // AddToPlannerSlideout's submittingRef).
  const fillingScriptRef = useRef(false);
  const fillScriptFromText = useCallback(
    async (raw: string) => {
      if (fillingScriptRef.current) return;
      fillingScriptRef.current = true;
      setFillingScript(true);
      const wasClamped = raw.length > SCRIPT_MAX;
      const text = raw.slice(0, SCRIPT_MAX);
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
          let msg =
            "Couldn't add the transcript to your script. Copy it below instead.";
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
          "Network error adding the transcript to your script. Copy it below instead.",
        );
      } finally {
        fillingScriptRef.current = false;
        setFillingScript(false);
      }
    },
    [postId, onScriptFilled, toast],
  );

  // Auto-fill only after an EXPLICIT generate click that actually STARTS a
  // transcription (the ref flag arms only when no transcript exists yet).
  const pendingScriptFill = useRef(false);
  useEffect(() => {
    if (!transcript || !pendingScriptFill.current) return;
    pendingScriptFill.current = false;
    void fillScriptFromText(transcript);
  }, [transcript, fillScriptFromText]);

  const handleGenerateTranscript = useCallback(() => {
    // Arm the auto-fill ONLY when this click starts a real transcription.
    if (!transcript) pendingScriptFill.current = true;
    void requestTranscript();
  }, [requestTranscript, transcript]);

  const handleUseAsScript = useCallback(() => {
    if (!effectiveTranscript) return;
    void fillScriptFromText(effectiveTranscript);
  }, [effectiveTranscript, fillScriptFromText]);

  useEffect(() => {
    setConfirmUnlink(false);
    pendingScriptFill.current = false;
  }, [referenceType, referenceVideoId]);

  const handleConfirmUnlink = useCallback(async () => {
    if (unlinking) return;
    setUnlinking(true);
    try {
      const ok = await onUnlink();
      if (ok) toast.info("Reference video removed.");
    } finally {
      setUnlinking(false);
    }
  }, [onUnlink, toast, unlinking]);

  const viewHref = useMemo(() => safeExternalHref(effectiveUrl), [effectiveUrl]);

  return (
    <VideoDetailBody
      id={referenceVideoId}
      source={referenceType}
      platform={platform}
      posterUrl={posterUrl}
      postUrl={postUrl}
      title={snapshot.title?.trim() || "Untitled"}
      subtitle={
        <>
          <span className="uppercase tracking-wider">
            {snapshot.platform ?? "—"}
          </span>
          {viewHref ? (
            <a
              href={viewHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 underline"
            >
              {viewOnLabel(snapshot.platform)}
              <ExternalLink className="w-3 h-3" />
            </a>
          ) : null}
        </>
      }
      // YouTube has no playable media path in InlineVideoPlayer (permanently
      // unsupported), so the privacy-enhanced iframe stays the player for it.
      player={
        youtubeEmbed ? (
          <EmbedFrame
            embed={youtubeEmbed}
            snapshot={snapshot}
            externalUrl={effectiveUrl}
          />
        ) : undefined
      }
      // Unlink — reference-specific; campaign / Add-to-Auto-Poster are
      // intentionally omitted (user is already on a planner post row).
      actions={
        <div className="border-t border-themed pt-4">
          {confirmUnlink ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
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
      }
      transcript={effectiveTranscript}
      onStoredTranscript={setStoredTranscript}
      transcriptActions={
        effectiveTranscript ? (
          <Button
            type="button"
            variant="secondary"
            onClick={handleUseAsScript}
            disabled={fillingScript}
          >
            {fillingScript ? (
              <span className="inline-flex items-center gap-2">
                <Spinner size="sm" />
                Adding…
              </span>
            ) : (
              <span className="inline-flex items-center gap-2">
                <FileText className="w-4 h-4" />
                Use as Script
              </span>
            )}
          </Button>
        ) : (
          <Button
            type="button"
            variant="secondary"
            onClick={handleGenerateTranscript}
            disabled={transcribing || budgetExhausted}
          >
            {transcribing ? (
              <span className="inline-flex items-center gap-2">
                <Spinner size="sm" />
                Transcribing…
              </span>
            ) : (
              <span className="inline-flex items-center gap-2">
                <FileText className="w-4 h-4" />
                Transcribe → Script
              </span>
            )}
          </Button>
        )
      }
      transcriptExtra={
        <>
          <TranscriptStatusLine
            status={transcriptStatus}
            onResume={
              pollExpired && !budgetExhausted
                ? () => void requestTranscript()
                : null
            }
          />
          {transcriptError && (
            <div className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] p-3 text-xs text-[var(--color-danger)]">
              {transcriptError}
            </div>
          )}
        </>
      }
    />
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
          /* A MEDIA surface, not a themed one: this stands in for the video
             frame itself and sits under the same black scrim and white CTA as
             a real thumbnail would, so it stays dark in both themes. Stated
             as black rather than borrowed from Tailwind's neutral ramp. */
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-black text-[color-mix(in_srgb,#ffffff_50%,transparent)]">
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
