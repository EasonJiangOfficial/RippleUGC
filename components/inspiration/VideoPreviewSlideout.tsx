"use client";

/**
 * VideoPreviewSlideout — right-side slide-out for
 * catalog-browsing surfaces (Popular Creators, Trending Formats) whose video
 * tiles used to be a bare `<a href={postUrl} target="_blank">` straight to
 * Instagram/TikTok. Owner's explicit ask: "the video should be playable on
 * RippleUGC ... you shouldn't have to go to Instagram or TikTok to watch a
 * video. There shouldn't be a button to do that." Honored for both INSTAGRAM
 * and TIKTOK tiles, which open THIS slide-out and play inline with NO link
 * alongside a working player — TikTok's video is lazily mirrored to our own
 * S3 storage on first play (fetched via yt-dlp on the Railway worker; see
 * `lib/inspiration/video-mirror.ts` and InlineVideoPlayer.tsx's module doc)
 * rather than played directly from TikTok. Only YOUTUBE tiles still link out
 * directly instead of opening this slide-out at all (see the VideoThumb /
 * ExampleVideoThumb doc comments in PopularCreatorCard.tsx /
 * TrendingFormatCard.tsx): YouTube has no playable-media path anywhere in
 * this codebase (see lib/inspiration/media-proxy.ts), so routing it here
 * would open a panel that can never play anything.
 *
 * ── The two rulings COEXIST; the second did not replace the first ───────────
 * Owner, 2026-09-01, verbatim: "on inspriatoin posts there should be a link
 * to the actual post on the social media platform". That is NOT a reversal of
 * the "there shouldn't be a button to do that" ruling above, and neither one
 * has expired:
 *   - The 2026 earlier ruling is about WATCHING: nobody should have to leave
 *     RippleUGC to see the video. The inline player stays, the tiles stay
 *     buttons (not link-outs), and the TikTok S3 mirroring stays. Do NOT turn
 *     a tile back into an <a href={postUrl}>.
 *   - The 2026-09-01 ruling is about CITING: beside a working player, a link
 *     to the source post is a reference, not an escape hatch. It lives in
 *     VideoInsightsPanel's POST DETAILS section ("View on <Platform>"), a
 *     plain secondary text link, never a competing button.
 * The link's URL comes from the insights payload
 * (lib/inspiration/video-insights.ts `postUrl`, already passed through
 * `safeExternalHref`), so it reaches every surface that renders post details
 * — this slide-out, AddToPlannerSlideout, and the editor job slide-out —
 * without any new prop plumbing. YOUTUBE items never reach this slide-out at
 * all (see above), so the change adds no second link anywhere a YouTube tile
 * already links out on its own.
 *
 * NOT playback-only. An earlier revision of this module doc described the
 * panel that way and metrics were deliberately left out on that reading of
 * an earlier owner instruction — the owner's direct follow-up reversed that:
 * "where are the metrics on the side I wanted you to add to the slideout?"
 * The space beside the video is filled by VideoInsightsPanel (performance
 * numbers, why the video is trending, post details, transcript — see that
 * component's module doc for the full per-field data-availability audit). Do
 * NOT re-remove it on a future reading of "minimal" — the owner has now
 * asked for it explicitly, twice.
 *
 * Playback CAN still fail for an INSTAGRAM or TIKTOK video (RapidAPI
 * budget/quota exhausted, post deleted, a TikTok mirror fetch failing,
 * etc.) — owner's follow-up ruling once that happened in practice: a
 * failure must not be a dead end, since the tile itself no longer offers
 * its own escape hatch. So InlineVideoPlayer's failed state renders an
 * "Open on <Platform>" fallback link built from `item.postUrl`, ONLY in
 * that failed state. In practice only INSTAGRAM and TIKTOK items ever reach
 * this slide-out (see above), but the fallback itself is not
 * platform-specific in InlineVideoPlayer — it renders for any platform in
 * its failed state, regardless of whether Retry is also offered. Whether
 * Retry is offered is driven by the server's probe response, not by a
 * hardcoded platform list — a TikTok mirror failure is retryable, while a
 * genuinely-unsupported platform (YouTube today) withholds Retry — see
 * InlineVideoPlayer.tsx's doc comment (`isPermanentlyUnsupported`) for the
 * mechanics.
 *
 * Deliberately NOT a reuse of AddToPlannerSlideout (transcribe + campaign
 * picker + "Add to Auto Poster"): that flow is scoped to Trending Now's "pick
 * something to post" workflow, and its reference-video attach path only
 * supports TREND_VIDEO/PUBLIC_CREATOR_VIDEO (see
 * lib/planner/reference-video.ts's `ReferenceVideoType`). Trending Formats'
 * example videos are backed by a THIRD, distinct Prisma model
 * (TrendingFormatExampleVideo) that has no reference-video support at all —
 * wiring "Add to Auto Poster" onto it would need a schema/route change
 * outside this fix's scope, and the owner never asked for an add-to-planner
 * affordance on these curated, browse-only cards to begin with (only: play
 * inline, never link out). (It DOES have a cached `mediaUrl` column for
 * inline playback — see app/api/inspiration/video/[id]/play/route.ts — that
 * caching is unrelated to the planner's reference-video attach path.)
 *
 * This component's entire body is now `VideoDetailBody`, the one shared
 * composition every inspiration slide-out uses, so all four surfaces have the
 * identical "plays on RippleUGC" experience by construction. This one supplies
 * none of the optional action slots — none of the planner-specific actions
 * apply to either card.
 */
import { useEffect, useState } from "react";
import { SlideoutPanel } from "@/components/ui/SlideoutPanel";
import { VideoDetailBody } from "@/components/inspiration/VideoDetailBody";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";

export interface VideoPreviewItem {
  readonly id: string;
  readonly platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  /** Backing Prisma model — selects both the self-healing thumbnail route's
   *  `type` and the inline-player play route's `source`. */
  readonly source: "PUBLIC_CREATOR_VIDEO" | "TRENDING_FORMAT_EXAMPLE";
  readonly thumbnailUrl: string | null;
  /** Optional title line (e.g. a caption). Null renders no title line. */
  readonly title: string | null;
  /** Optional subtitle line (e.g. "@creator" or a format name). */
  readonly subtitle: string | null;
  /**
   * Original platform post URL. Required (not optional) — both current
   * construction sites (PopularCreatorCard's VideoThumb, TrendingFormatCard's
   * ExampleVideoThumb) always have it. Used ONLY as the "Open on <Platform>"
   * fallback link InlineVideoPlayer renders in its failed/unavailable state
   * (never alongside a working player) — owner's ruling: a playback failure
   * (e.g. RapidAPI quota exhaustion, a failed TikTok mirror fetch) must not
   * be a dead end now that the tile itself no longer links out on the
   * working path.
   */
  readonly postUrl: string;
}

export interface VideoPreviewSlideoutProps {
  /** The video to preview. Null = the slide-out is closed. */
  readonly item: VideoPreviewItem | null;
  readonly onClose: () => void;
}

export function VideoPreviewSlideout({
  item,
  onClose,
}: VideoPreviewSlideoutProps) {
  const open = item !== null;

  // Retain the last non-null item so the panel's slide-out EXIT animation
  // doesn't flash empty — SlideoutPanel keeps children mounted until the exit
  // transition finishes, but `item` is already null by then (same pattern as
  // AddToPlannerSlideout).
  const [renderedItem, setRenderedItem] = useState<VideoPreviewItem | null>(
    item,
  );
  if (item !== null && item !== renderedItem) setRenderedItem(item);

  // The stored script, handed up by VideoInsightsPanel from the insights
  // payload it already fetches (no second request). Lives HERE rather than in
  // the keyed child so it can be rendered full-width below both columns;
  // VideoInsightsPanel clears it to null at the start of every fetch, so
  // switching videos can never show the previous one's script.
  const [transcript, setTranscript] = useState<string | null>(null);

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
    // Widened twice. First from max-w-xl: a single portrait video column left
    // roughly half the panel as dead space (see VideoInsightsPanel's module
    // doc). Now from max-w-3xl to max-w-5xl, because the SCRIPT moved out of
    // the insights column into a full-width row below (VideoTranscriptSection)
    // — the owner's word for the old arrangement was "cramped". `width` only
    // ever caps `w-full`, so mobile is unaffected: SlideoutPanel is still the
    // full viewport width below the lg breakpoint the layout switches on.
    <SlideoutPanel
      open={open}
      onClose={onClose}
      title="Preview"
      width="max-w-5xl"
    >
      {renderedItem && (
        // Keyed by video id so switching videos resets InlineVideoPlayer's
        // internal retry/error state even if the panel never fully closed.
        //
        // Everything below the key is VideoDetailBody, the shared inspiration
        // slide-out body: portrait player, insights beside it, script
        // full-width beneath both. This surface adds no slots at all — it is
        // the plainest of the four callers, which is exactly why it is the
        // one that reads as "just the shared body".
        //
        // Plays ON RippleUGC; no link alongside a working player. On a playback
        // FAILURE, InlineVideoPlayer offers an "Open on <Platform>" fallback
        // built from postUrl, so a failure isn't a dead end — see its doc.
        <VideoDetailBody
          key={renderedItem.id}
          id={renderedItem.id}
          source={renderedItem.source}
          platform={renderedItem.platform}
          posterUrl={selfHealingThumbUrl(
            renderedItem.id,
            renderedItem.source,
            renderedItem.thumbnailUrl,
          )}
          postUrl={renderedItem.postUrl}
          title={renderedItem.title}
          subtitle={renderedItem.subtitle}
          transcript={transcript}
          onStoredTranscript={setTranscript}
        />
      )}
    </SlideoutPanel>
  );
}
