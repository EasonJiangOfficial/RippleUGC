"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Instagram,
  Eye,
  Heart,
  MessageCircle,
  ExternalLink,
  Play,
  FileText,
  Copy,
  Check,

  X,
  Link as LinkIcon,
  Youtube,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import { AddToPlannerSlideout } from "@/components/inspiration/AddToPlannerSlideout";
import type { TrendingItem } from "@/components/inspiration/trending-item";
import { useToast } from "@/lib/toast-context";
import { format } from "date-fns";
import { timeAgo } from "@/lib/relative-time";
import { formatCompactCount } from "@/lib/format-views";
import { useUnmountSafeTimeout } from "@/lib/hooks/useUnmountSafeTimeout";
import { useReferenceTranscript } from "@/components/posts/useReferenceTranscript";
import { TranscriptStatusLine } from "@/components/posts/TranscriptStatusLine";


interface InspirationCardProps {
  id: string;
  campaignId: string;
  thumbnailUrl: string | null;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: string;
  caption: string | null;
  postUrl: string;
  cachedTranscript?: string | null;
  /** When provided, shows "Use Transcript" button that passes transcript to parent (e.g. script field) */
  onUseTranscript?: (transcript: string) => void;
  /** Highlights the card to indicate its transcript was used */
  usedAsInspiration?: boolean;
}

export function InspirationCard({
  id,
  thumbnailUrl,
  platform,
  viewCount,
  likeCount,
  commentCount,
  postedAt,
  caption,
  postUrl,
  cachedTranscript,
  onUseTranscript,
  usedAsInspiration,
}: InspirationCardProps) {
  const toast = useToast();
  // Use proxy to avoid expired CDN URLs
  const proxiedThumb = `/api/thumbnail?id=${encodeURIComponent(id)}`;

  // Detail slideout state
  const [detailOpen, setDetailOpen] = useState(false);
  // Standalone inspiration (no planner-transcript callback) → open the same
  // add-to-planner slide-out the Trending grid uses (owner 2026-07-02).
  const [plannerItem, setPlannerItem] = useState<TrendingItem | null>(null);

  // Transcript state — driven by the SHARED hook, not a private copy.
  //
  // ⚠️ This card used to POST /api/transcribe once and treat ANY ok response
  // as done. A 202 ("worker job queued, poll me") is `res.ok`, so an enqueued
  // job showed "Transcript retrieved successfully" and then rendered nothing
  // — the card had no poll loop at all. The shared hook owns the 200/202/429/
  // 502 contract, the backing-off poll window and the resume affordance, so
  // there is exactly one implementation of it (components/posts/
  // transcript-poll.ts).
  //
  // `budgetExhausted` keeps its old meaning: true ONLY for the shared daily
  // ASR budget denial (429 code: "asr_budget_exhausted"), never for a genuine
  // failure, so the button stops inviting a retry that is guaranteed to fail
  // identically until the daily counter resets.
  const {
    transcript,
    transcribing,
    transcriptError,
    transcriptStatus,
    budgetExhausted,
    pollExpired,
    requestTranscript,
  } = useReferenceTranscript({
    referenceType: "PUBLIC_CREATOR_VIDEO",
    referenceVideoId: id,
    initialTranscript: cachedTranscript,
  });

  // Errors keep reaching the user as toasts (this card has no inline error
  // slot). The wording is unchanged: a budget denial is rendered VERBATIM,
  // everything else keeps the "Failed to get transcript: …" framing.
  const reportedErrorRef = useRef<string | null>(null);
  useEffect(() => {
    if (!transcriptError || reportedErrorRef.current === transcriptError) return;
    reportedErrorRef.current = transcriptError;
    toast.error(
      budgetExhausted
        ? transcriptError
        : `Failed to get transcript: ${transcriptError}`,
    );
  }, [transcriptError, budgetExhausted, toast]);
  const [copied, setCopied] = useState(false);
  // Separate from the transcript `copied` flag — this is the "copy IG/TikTok
  // source link" affordance so the user doesn't have to open the thumbnail,
  // land on the platform, and copy the URL by hand.
  const [linkCopied, setLinkCopied] = useState(false);
  const armTimeout = useUnmountSafeTimeout();

  const handleCopyLink = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!postUrl) return;
    try {
      await navigator.clipboard.writeText(postUrl);
      setLinkCopied(true);
      toast.success("Link copied");
      armTimeout(() => setLinkCopied(false), 2000);
    } catch {
      toast.error("Couldn't copy link");
    }
  };

  const handleGetTranscript = (e: React.MouseEvent) => {
    e.stopPropagation();
    void requestTranscript();
  };

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!transcript) return;

    try {
      await navigator.clipboard.writeText(transcript);
      setCopied(true);
      toast.success("Transcript copied to clipboard");
      armTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Failed to copy transcript");
    }
  };

  const PlatformIcon =
    platform === "INSTAGRAM" ? (
      <Instagram className="w-3.5 h-3.5 text-[var(--color-instagram)]" />
    ) : platform === "YOUTUBE" ? (
      <Youtube className="w-3.5 h-3.5 text-[var(--color-danger)]" />
    ) : (
      <TikTokIcon className="w-3 h-3 text-themed-muted" />
    );

  // One label for all three platforms — the old inline
  // `platform === "INSTAGRAM" ? "Instagram" : "TikTok"` ternaries silently
  // relabelled anything that was not Instagram as TikTok, which is exactly the
  // badge-lying bug lib/platform-display.ts#platformShortLabel documents.
  const platformLabel =
    platform === "INSTAGRAM"
      ? "Instagram"
      : platform === "YOUTUBE"
        ? "YouTube"
        : "TikTok";

  return (
    <>
      {/* ── Compact Card ──────────────────────────────────────────── */}
      <div
        onClick={() =>
          onUseTranscript
            ? setDetailOpen(true)
            : setPlannerItem({
                id,
                platform,
                creatorHandle: "",
                caption,
                hook: null,
                format: null,
                thumbnailUrl,
                postUrl,
                viewCount,
                postedAt,
                velocity: 0,
                trendScore: 0,
                direction: "steady",
                source: "PUBLIC_CREATOR",
              })
        }
        className={`rounded-xl border transition-colors group cursor-pointer ${
          usedAsInspiration
            ? "border-[color-mix(in_srgb,var(--color-success)_45%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] ring-1 ring-[color-mix(in_srgb,var(--color-success)_35%,transparent)]"
            : "surface-secondary border-themed hover:border-[color-mix(in_srgb,var(--color-primary)_52%,transparent)]"
        }`}
      >
        <div className="flex gap-4 p-4">
          {/* Thumbnail — clicking opens the platform link */}
          <a
            href={postUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="shrink-0 w-16 h-28 rounded-lg overflow-hidden bg-[var(--surface-hover)] relative"
          >
            {thumbnailUrl ? (
              <img
                src={proxiedThumb}
                alt={caption ?? "Video thumbnail"}
                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center surface-secondary border border-themed">
                <Eye className="w-5 h-5 text-[color-mix(in_srgb,var(--link)_70%,transparent)]" />
              </div>
            )}
            <div className="absolute inset-0 flex items-center justify-center bg-black/20 opacity-0 group-hover:opacity-100 transition-opacity">
              {/* The disc is bg-white/90 in BOTH themes because it sits on
                  video, so its glyph is theme-independent too. A token here
                  is the bug, not the fix: --foreground is #ffffff in dark,
                  which made the play arrow vanish on hover. */}
              <div className="w-8 h-8 rounded-full bg-white/90 flex items-center justify-center shadow-lg">
                <Play
                  className="w-4 h-4 text-black ml-0.5"
                  fill="currentColor"
                />
              </div>
            </div>
          </a>

          {/* Content preview */}
          <div className="flex-1 min-w-0">
            <p className="text-themed text-sm leading-relaxed line-clamp-2 mb-2">
              {caption || (
                <span className="text-themed-dim">No caption</span>
              )}
            </p>

            <div className="flex items-center gap-3 mb-2 flex-wrap">
              <div className="flex items-center gap-1 text-xs text-themed-muted">
                {PlatformIcon}
                <span>
                  {platformLabel}
                </span>
              </div>
              <span className="text-[10px] text-themed-dim">
                {timeAgo(postedAt)}
              </span>
            </div>

            <div className="flex items-center gap-3 text-xs text-themed-muted">
              {/* NOT formatViewCount: the `> 0` guard already hides a
                  never-measured count entirely, so this never renders a
                  misleading "0". See lib/format-views.ts. */}
              {viewCount > 0 && (
                <span className="flex items-center gap-1">
                  <Eye className="w-3 h-3" />
                  {formatCompactCount(viewCount)}
                </span>
              )}
              <span className="flex items-center gap-1">
                <Heart className="w-3 h-3" />
                {formatCompactCount(likeCount)}
              </span>
              <span className="flex items-center gap-1">
                <MessageCircle className="w-3 h-3" />
                {formatCompactCount(commentCount)}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* ── Detail Slideout (portalled to body to escape stacking contexts) ── */}
      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {detailOpen && (
              <>
                {/* Backdrop — elevated layer (z-[110]) so this detail slideout
                    renders ABOVE the Auto Poster slideout (z-[101]) when it's
                    opened from the planner's inspiration section. At the old
                    z-[100] it rendered BEHIND the planner and the user saw
                    nothing on click. */}
                <motion.div
                  className="fixed inset-0 z-[110] bg-black/40 backdrop-blur-sm"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={() => setDetailOpen(false)}
            />

            {/* Panel — elevated layer (z-[111]), above the planner panel. */}
            <motion.div
              className="fixed inset-y-0 right-0 z-[111] w-full max-w-md flex flex-col bg-[var(--glass-bg)] border-l border-themed"
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ type: "spring", damping: 30, stiffness: 300 }}
            >
              {/* Header */}
              <div className="flex items-center justify-between px-6 py-4 border-b border-themed shrink-0">
                <h2 className="text-lg font-semibold text-themed">
                  Video Details
                </h2>
                <button
                  type="button"
                  onClick={() => setDetailOpen(false)}
                  className="p-2 rounded-lg surface-secondary text-themed-muted hover:text-themed hover:bg-[var(--surface-hover)] transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Scrollable body */}
              <div className="flex-1 overflow-y-auto px-6 py-6 space-y-6">
                {/* Large Thumbnail — links to platform */}
                <a
                  href={postUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block relative w-full aspect-[9/16] max-h-[400px] rounded-xl overflow-hidden bg-[var(--surface-hover)] group/thumb"
                >
                  {thumbnailUrl ? (
                    <img
                      src={proxiedThumb}
                      alt={caption ?? "Video thumbnail"}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center">
                      <Eye className="w-10 h-10 text-[color-mix(in_srgb,var(--link)_50%,transparent)]" />
                    </div>
                  )}
                  <div className="absolute inset-0 flex items-center justify-center bg-black/30 opacity-0 group-hover/thumb:opacity-100 transition-opacity">
                    <div className="w-14 h-14 rounded-full bg-white/90 flex items-center justify-center shadow-xl">
                      <Play
                        className="w-7 h-7 text-black ml-1"
                        fill="currentColor"
                      />
                    </div>
                  </div>
                  <div className="absolute bottom-3 left-3 flex items-center gap-1.5 bg-black/60 backdrop-blur-sm text-white text-xs px-2.5 py-1 rounded-full">
                    <ExternalLink className="w-3 h-3" />
                    Open in {platformLabel}
                  </div>
                </a>

                {/* Platform & Date */}
                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-1.5 text-sm text-themed-muted">
                    {PlatformIcon}
                    <span>
                      {platformLabel}
                    </span>
                  </div>
                  <span className="text-xs text-themed-dim">
                    {format(new Date(postedAt), "MMM d, yyyy")} &middot;{" "}
                    {timeAgo(postedAt)}
                  </span>
                </div>

                {/* Copy source link — saves the open-platform-and-copy round
                    trip. Copies the original IG/TikTok post permalink. */}
                {postUrl && (
                  <button
                    type="button"
                    onClick={handleCopyLink}
                    className="w-full flex items-center justify-center gap-2 surface-secondary border border-themed text-themed hover:border-[color-mix(in_srgb,var(--color-primary)_52%,transparent)] px-4 py-2.5 rounded-xl text-sm font-medium transition-colors"
                  >
                    {linkCopied ? (
                      <>
                        <Check className="w-4 h-4 text-[var(--color-success)]" />
                        Link copied
                      </>
                    ) : (
                      <>
                        <LinkIcon className="w-4 h-4" />
                        Copy {platformLabel} link
                      </>
                    )}
                  </button>
                )}

                {/* Metrics */}
                <div className="grid grid-cols-3 gap-3">
                  {/* NOT formatViewCount: the `> 0` guard already hides a
                      never-measured count entirely. See lib/format-views.ts. */}
                  {viewCount > 0 && (
                    <div className="flex flex-col items-center gap-1 surface-secondary rounded-xl p-3">
                      <Eye className="w-4 h-4 text-themed-dim" />
                      <span className="text-lg font-semibold text-themed">
                        {formatCompactCount(viewCount)}
                      </span>
                      <span className="text-[10px] text-themed-dim uppercase tracking-wider">
                        Views
                      </span>
                    </div>
                  )}
                  <div className="flex flex-col items-center gap-1 surface-secondary rounded-xl p-3">
                    <Heart className="w-5 h-5 text-[var(--color-danger)]" />
                    <span className="text-lg font-semibold text-themed">
                      {formatCompactCount(likeCount)}
                    </span>
                    <span className="text-[10px] text-themed-dim uppercase tracking-wider">
                      Likes
                    </span>
                  </div>
                  <div className="flex flex-col items-center gap-1 surface-secondary rounded-xl p-3">
                    <MessageCircle className="w-4 h-4 text-themed-dim" />
                    <span className="text-lg font-semibold text-themed">
                      {formatCompactCount(commentCount)}
                    </span>
                    <span className="text-[10px] text-themed-dim uppercase tracking-wider">
                      Comments
                    </span>
                  </div>
                </div>

                {/* Caption */}
                {caption && (
                  <div>
                    <h4 className="text-xs font-medium text-themed-muted uppercase tracking-wider mb-2">
                      Caption
                    </h4>
                    <p className="text-sm text-themed leading-relaxed">
                      {caption}
                    </p>
                  </div>
                )}

                {/* Transcript section */}
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="text-xs font-medium text-themed-muted uppercase tracking-wider">
                      Transcript
                    </h4>
                    {transcript && (
                      <div className="flex items-center gap-2">
                        {onUseTranscript && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onUseTranscript(transcript);
                              setDetailOpen(false);
                              toast.success("Transcript added to script field");
                            }}
                            className="flex items-center gap-1 text-xs font-medium text-[var(--color-success)] hover:text-[var(--color-success)] transition-colors"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            Use Transcript
                          </button>
                        )}
                        <button
                          onClick={handleCopy}
                          className="flex items-center gap-1 text-xs font-medium text-[var(--link)] hover:text-[var(--color-primary)] transition-colors"
                        >
                          {copied ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              Copy
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>

                  {transcript ? (
                    <div className="rounded-xl surface-secondary p-4 text-sm text-themed leading-relaxed whitespace-pre-wrap max-h-64 overflow-y-auto">
                      {transcript}
                    </div>
                  ) : (
                    <button
                      onClick={handleGetTranscript}
                      // Budget-exhausted denials must not offer a retry
                      // that's a guaranteed no-op until the daily counter
                      // resets — same reasoning as InlineVideoPlayer's
                      // isPermanentlyUnsupported. The disabled label states
                      // WHY (visible text, not a title attribute an AT/
                      // keyboard user on a disabled control can't reach).
                      disabled={transcribing || budgetExhausted}
                      className="w-full flex items-center justify-center gap-2 bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] disabled:opacity-60 disabled:cursor-not-allowed text-[var(--color-primary-foreground)] px-4 py-3 rounded-xl text-sm font-medium transition-colors"
                    >
                      {transcribing ? (
                        <>
                          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
                          Transcribing...
                        </>
                      ) : budgetExhausted ? (
                        <>
                          <FileText className="w-4 h-4" />
                          At capacity, try again later
                        </>
                      ) : (
                        <>
                          <FileText className="w-4 h-4" />
                          Get Transcript
                        </>
                      )}
                    </button>
                  )}

                  {/* Window expired — the job is still running on the
                      worker, so offer to resume watching in place rather than
                      leaving a dead end that only a page reload clears. Never
                      offered for a budget denial (guaranteed no-op). */}
                  {!transcribing && !transcript && (
                    <TranscriptStatusLine
                      status={transcriptStatus}
                      className="block text-[10px] text-themed-dim mt-2"
                      onResume={
                        pollExpired && !budgetExhausted
                          ? () => void requestTranscript()
                          : null
                      }
                    />
                  )}

                  {/* Transcribing progress */}
                  {transcribing && (
                    <div className="mt-3">
                      <div className="w-full h-1.5 bg-[var(--surface-hover)] rounded-full overflow-hidden">
                        <div className="h-full bg-[var(--color-primary)] rounded-full animate-[transcribe-progress_2s_ease-in-out_infinite]" />
                      </div>
                      <TranscriptStatusLine
                        status={transcriptStatus}
                        className="block text-[10px] text-themed-dim mt-1.5"
                      />
                      <style jsx>{`
                        @keyframes transcribe-progress {
                          0% {
                            width: 0%;
                          }
                          50% {
                            width: 70%;
                          }
                          100% {
                            width: 100%;
                          }
                        }
                      `}</style>
                    </div>
                  )}
                </div>
              </div>
            </motion.div>
          </>
        )}
          </AnimatePresence>,
          document.body,
        )}
      <AddToPlannerSlideout item={plannerItem} onClose={() => setPlannerItem(null)} />
    </>
  );
}
