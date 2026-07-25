"use client";

import { useState } from "react";
import { RefreshCw, ArrowUpRight } from "lucide-react";

export interface InlineVideoPlayerProps {
  readonly id: string;
  readonly source: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | "TRENDING_FORMAT_EXAMPLE";
  readonly posterUrl: string | null;
  readonly platform: string;
  /**
   * Original platform post URL — rendered as an "Open on Instagram" fallback
   * link ONLY in the failed/unavailable state below, and ONLY when
   * `platform === "INSTAGRAM"`. Optional: callers that don't want this
   * fallback (today: AddToPlannerSlideout, which has never offered one and
   * is out of scope for this change) simply omit it, and no link renders.
   */
  readonly postUrl?: string;
}

/**
 * Inline, on-RippleUGC playback for a trending/popular inspiration video —
 * the owner's explicit ask: "the video should be playable on RippleUGC ...
 * you shouldn't have to go to Instagram or TikTok to watch it. There
 * shouldn't be a button to do that." That holds for the WORKING player: no
 * link ever renders alongside a video that's actually playing, for any
 * platform. It does NOT hold for a playback FAILURE: an INSTAGRAM video can
 * fail to resolve (RapidAPI budget/quota exhausted, post deleted, transient
 * error) and — once the tile itself stopped being a working `<a>` — a
 * failure with no way out is a strict regression against the pre-branch
 * behavior. Per the owner's follow-up ruling, the failed state below renders
 * an "Open on Instagram" fallback built from the caller-supplied `postUrl`,
 * ONLY in that failed state and ONLY for INSTAGRAM. TIKTOK/YOUTUBE never
 * reach this failed-state fallback from the browse-only Popular Creators /
 * Trending Formats tiles at all — those tiles link out directly instead of
 * opening the slide-out that mounts this component, because neither
 * platform has a playable media path anywhere in this codebase (see
 * lib/inspiration/media-proxy.ts). The separate "Add to Auto Poster" flow
 * (AddToPlannerSlideout) does mount this component for any platform but
 * never passes `postUrl`, so it keeps its existing no-fallback behavior
 * unchanged.
 *
 * Points a native <video> at the server-side resolve+redirect route
 * (app/api/inspiration/video/[id]/play/route.ts), which redirects to a
 * freshly-resolved playable CDN url when one can be obtained, or answers a
 * non-2xx status when it can't — see lib/inspiration/media-proxy.ts for why
 * (short answer: TikTok has no playable-media path anywhere in this codebase
 * today; Instagram's stored CDN url is signed and expires within hours, so
 * it's resolved fresh server-side instead of served as-is).
 *
 * A <video>'s `error` event can't read the failed response's HTTP status, so
 * both failure modes land in the same degraded UI: poster + a short, honest,
 * platform-aware message + a harmless Retry (re-issues the request; genuinely
 * useful for Instagram's transient/budget-exhausted case, a no-op for
 * TikTok's permanent one) + the INSTAGRAM-only fallback link described above.
 */
export function InlineVideoPlayer({ id, source, posterUrl, platform, postUrl }: InlineVideoPlayerProps) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  const src = `/api/inspiration/video/${encodeURIComponent(id)}/play?source=${source}&attempt=${attempt}`;

  const unavailableMessage =
    platform === "TIKTOK"
      ? "TikTok playback isn't available on RippleUGC yet."
      : "Playback isn't available for this video right now.";

  // Fallback escape hatch for a failed INSTAGRAM playback attempt only — see
  // this file's module doc. Never rendered alongside a working player, never
  // rendered for a platform other than INSTAGRAM, and never rendered without
  // a caller-supplied postUrl (no URL is ever invented/reconstructed here).
  const showFallbackLink = failed && platform === "INSTAGRAM" && !!postUrl;

  if (failed) {
    return (
      <div className="relative h-full w-full" data-testid="inline-video-player-unavailable">
        {posterUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- poster-only
          // fallback for a failed inline player; no next/image size context here.
          <img src={posterUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
        )}
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 px-4 text-center">
          <span className="text-xs text-white/90">{unavailableMessage}</span>
          <button
            type="button"
            onClick={() => {
              setFailed(false);
              setAttempt((n) => n + 1);
            }}
            className="inline-flex items-center gap-1.5 rounded-full bg-white/95 px-3 py-1.5 text-xs font-semibold text-black shadow"
          >
            <RefreshCw className="h-3 w-3" />
            Retry
          </button>
          {showFallbackLink && (
            <a
              href={postUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-white/90 underline underline-offset-2 hover:text-white"
            >
              Open on Instagram
              <ArrowUpRight className="h-3 w-3" />
            </a>
          )}
        </div>
      </div>
    );
  }

  return (
    <video
      key={attempt}
      src={src}
      poster={posterUrl ?? undefined}
      controls
      autoPlay
      muted
      playsInline
      className="h-full w-full object-contain"
      onError={() => setFailed(true)}
      data-testid="inline-video-player"
    />
  );
}
