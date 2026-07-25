"use client";

import { useState } from "react";
import { RefreshCw, ArrowUpRight } from "lucide-react";

export interface InlineVideoPlayerProps {
  readonly id: string;
  readonly source: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | "TRENDING_FORMAT_EXAMPLE";
  readonly posterUrl: string | null;
  readonly platform: string;
  /**
   * Original platform post URL — rendered as an "Open on <Platform>" fallback
   * link ONLY in the failed/unavailable state below. Optional: a caller that
   * omits it simply gets no fallback link (no URL is ever invented here).
   */
  readonly postUrl?: string;
}

/**
 * Platforms with literally no playable-media resolution path — Retry can
 * never succeed for these, so offering it would be dishonest (zero cost,
 * zero chance of ever recovering). This mirrors the platform gate in
 * `lib/inspiration/media-proxy.ts:139` —
 * `if (platform !== "INSTAGRAM") return { status: "unsupported", ... }` —
 * which runs BEFORE any liveness probe or re-scrape and is the actual source
 * of truth for what the server can ever resolve. That module is server-only
 * (it pulls in `lib/inspiration/transcript-recovery.ts`'s RapidAPI client)
 * and can't be imported into this `"use client"` component, so this
 * predicate duplicates the rule ONCE, here, rather than hardcoding a second
 * platform list elsewhere. If the media-proxy.ts gate ever changes, this
 * must change with it.
 */
function isPermanentlyUnsupported(platform: string): boolean {
  return platform.toUpperCase() !== "INSTAGRAM";
}

/** Display name for the "Open on <platform>" fallback link and message copy. */
function platformLabel(platform: string): string {
  switch (platform.toUpperCase()) {
    case "INSTAGRAM":
      return "Instagram";
    case "TIKTOK":
      return "TikTok";
    case "YOUTUBE":
      return "YouTube";
    default:
      return platform || "the source";
  }
}

/**
 * Inline, on-RippleUGC playback for a trending/popular inspiration video —
 * the owner's explicit ask: "the video should be playable on RippleUGC ...
 * you shouldn't have to go to Instagram or TikTok to watch it. There
 * shouldn't be a button to do that." That holds for the WORKING player: no
 * link ever renders alongside a video that's actually playing, for any
 * platform.
 *
 * It does NOT hold for a playback FAILURE, which splits into two genuinely
 * different cases (owner's direct question: "for the retry button is it
 * rescraping when I hit retry?" — the answer depends entirely on which of
 * these two a failure is):
 *
 *   - TRANSIENT (INSTAGRAM only, today): the stored CDN url expired, or the
 *     RapidAPI recovery scrape hit a budget/quota hiccup. Retry re-issues the
 *     play request, which re-runs `resolvePlayableVideoUrl` server-side and
 *     genuinely attempts a fresh `recoverFreshMediaUrl` re-scrape — this can
 *     recover. Retry stays.
 *   - PERMANENT (everything else — TIKTOK, YOUTUBE, anything not INSTAGRAM):
 *     `resolvePlayableVideoUrl` refuses at the platform gate
 *     (`lib/inspiration/media-proxy.ts:139`) BEFORE any scrape is attempted.
 *     Retry would re-issue a request that is refused the exact same way every
 *     time — zero cost, zero chance of ever succeeding. Offering it would be
 *     dishonest, so it isn't offered; see `isPermanentlyUnsupported` above.
 *
 * Both cases are dead ends without an escape hatch (once the tile itself
 * stopped being a working `<a>`), so the failed state below renders an
 * "Open on <Platform>" fallback built from the caller-supplied `postUrl` —
 * in EITHER case, since every platform today is one or the other — ONLY in
 * the failed state and ONLY when a `postUrl` was actually supplied (no URL is
 * ever invented/reconstructed here).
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
 * both failure modes land in the same degraded UI shell: poster + a short,
 * honest, platform-aware message + (transient only) Retry + the fallback
 * link described above.
 */
export function InlineVideoPlayer({ id, source, posterUrl, platform, postUrl }: InlineVideoPlayerProps) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  const src = `/api/inspiration/video/${encodeURIComponent(id)}/play?source=${source}&attempt=${attempt}`;

  // Retry only has a chance of working for INSTAGRAM (see this file's module
  // doc + isPermanentlyUnsupported's doc comment) — for every other platform
  // it is a guaranteed no-op refused at the same server-side gate every time,
  // so it must not be offered at all.
  const permanentlyUnsupported = isPermanentlyUnsupported(platform);

  const unavailableMessage = permanentlyUnsupported
    ? `${platformLabel(platform)} playback isn't available on RippleUGC yet.`
    : "Playback isn't available for this video right now.";

  // Fallback escape hatch for a failed playback attempt — see this file's
  // module doc. Never rendered alongside a working player (gated on
  // `failed`), and never rendered without a caller-supplied postUrl (no URL
  // is ever invented/reconstructed here). Every platform today is either
  // INSTAGRAM (transient — Retry may recover it) or permanently unsupported
  // (Retry can't), so once `failed && postUrl` holds there's always a
  // platform-appropriate link worth offering.
  const showFallbackLink = failed && !!postUrl;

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
          {!permanentlyUnsupported && (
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
          )}
          {showFallbackLink && (
            <a
              href={postUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-white/90 underline underline-offset-2 hover:text-white"
            >
              Open on {platformLabel(platform)}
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
