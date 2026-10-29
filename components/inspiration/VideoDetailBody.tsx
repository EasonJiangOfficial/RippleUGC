"use client";

/**
 * VideoDetailBody — THE shared body of every "look at one inspiration video"
 * slide-out in the app.
 *
 * ## Why this exists
 *
 * Owner report (2026-07-29), verbatim, about the planner's reference-video
 * picker: *"why doesnt this slidout have all the metrics And allow the user
 * just to play on the component instead of having to go to Instagram or
 * TikTok. I feel like the slide out is like an old component or something. You
 * made a new slide out for the inspiration page on the creator side for when
 * you click on a video card. This should still be the same component. The slide
 * out should be the same."*
 *
 * Four surfaces had independently grown a "video + details" body:
 *
 *   1. `VideoPreviewSlideout`  — Popular Creators / Trending Formats
 *   2. `AddToPlannerSlideout`  — Trending Now
 *   3. `ReferenceVideoViewer`  — the ATTACHED reference on a planner post
 *   4. `InspirationPickerPanel` — the picker's two preview sub-views
 *
 * (1)-(3) had already converged on the same three children, and all four now
 * mount THIS component. `AddToPlannerSlideout` was the last to hand-build its
 * own copy (the script inside its insights column, by an earlier ruling); it
 * moved onto this body on the owner's 2026-10-28 ask, verbatim: *"why are
 * there multiple different variations of the slideout for reference video
 * attaching? Just use one component, like the main one from the inspiration
 * page."*, with the script *"Full width below"*. (4) had not converged: its
 * `PickerPreview` rendered ZERO metrics and its `CampaignPreview` rendered two
 * (views + likes), and BOTH played through `EmbedFrame`, which only truly plays
 * YouTube iframes and raw `.mp4` URLs — so every Instagram and TikTok card fell
 * through to a static poster with a full-bleed "View on Instagram" pill. That
 * is the screenshot the owner sent.
 *
 * A fifth caller, `components/org/CreatorPostSlideout` (the coach's view of
 * one member post), mounts it with the `insights` slot. Owner, 2026-10-24,
 * verbatim: *"I should be able to play these videos on ripple, why is this a
 * differnet slideout component I swear theres already a slideout component
 * that shows this for isnpraitoni posts, just use that but wihtout the add to
 * planner thing"*.
 *
 * Rather than copy the composition a fourth time, the composition itself is now
 * a component. "The slide out should be the same" is enforced structurally: a
 * change to the video/insights/script arrangement lands on every surface at
 * once, and a fifth surface cannot diverge without deliberately not using this.
 *
 * ## What it is, and is not
 *
 * PRESENTATIONAL: it fetches nothing itself. `VideoInsightsPanel` is
 * self-fetching (GET /api/inspiration/video/[id]/insights) and
 * `InlineVideoPlayer` runs its own probe state machine (GET .../play?probe=1) —
 * both own their transport, as they already did. This component only decides
 * WHERE they sit.
 *
 * Everything surface-specific is a slot:
 *   * `player`            — replaces the inline player outright. The ONLY
 *                           current use is YouTube, which `canPlayInline`
 *                           reports false for (no playable-media path exists
 *                           anywhere in this codebase) and which therefore
 *                           still plays through the privacy-enhanced iframe.
 *                           The coach slideout also uses it for an IMAGE or
 *                           CAROUSEL post's poster (nothing to play).
 *   * `actions`           — the left column's surface-specific controls
 *                           (Attach as reference / Unlink / Use transcript /
 *                           the UGC deal picker + Add to Auto Poster…).
 *   * `transcriptActions` — the control in the SCRIPT header row.
 *   * `transcriptExtra`   — status/error lines under the script.
 *   * `insights`          — replaces `VideoInsightsPanel` in the right column.
 *                           For a row that is NOT an inspiration row (the
 *                           coach slideout's PlatformPost, whose metrics and
 *                           feedback come from its own org-gated contract).
 *                           Pairs with `playUrl`, which points the inline
 *                           player at that row's own play route.
 *
 * ## Transcript ownership is the CALLER's, deliberately
 *
 * `VideoInsightsPanel`'s payload already carries the STORED transcript, and it
 * hands that up via `onTranscript` rather than making anyone issue a second
 * request. But the four surfaces disagree about what "the transcript" is:
 * `ReferenceVideoViewer` and the picker prefer a freshly-ASR'd one over the
 * stored one and drive different buttons off which exists;
 * `CampaignPreview` already holds one from the campaign endpoint;
 * `VideoPreviewSlideout` only ever shows the stored one.
 *
 * So this component holds no transcript state: `transcript` is whatever the
 * caller decided to display, and `onStoredTranscript` is a straight pass-through
 * to `VideoInsightsPanel`. Keep its identity stable (a `useState` setter or a
 * `useCallback`) — the panel reads it from a ref, but a fresh closure every
 * render is still wasted work.
 *
 * ## Layout
 *
 * Portrait video in a fixed 280px left column, insights beside it, script
 * FULL-WIDTH beneath both. The script's width is not cosmetic: it is prose,
 * it is the one thing here that wants measure, and confining it to the narrow
 * insights column is precisely what the owner twice called "cramped" (see
 * `VideoTranscriptSection`'s module doc). Below `lg` everything stacks — a
 * narrow viewport has no second column to put anything beside.
 */
import React from "react";
import { InlineVideoPlayer } from "@/components/inspiration/InlineVideoPlayer";
import { VideoInsightsPanel } from "@/components/inspiration/VideoInsightsPanel";
import { VideoTranscriptSection } from "@/components/inspiration/VideoTranscriptSection";
import type { VideoInsightsSource } from "@/lib/inspiration/video-insights";

/**
 * The backing Prisma model. Selects the play route's `source`, the insights
 * route's `source`, and `/api/thumbnail`'s `type` — one value, three routes,
 * which is why the three children can all take it verbatim.
 */
export type VideoDetailSource = VideoInsightsSource;

/** The normalised platform every child of this body demands. */
export type VideoDetailPlatform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

interface VideoDetailBodyCommonProps {
  readonly id: string;
  /**
   * Poster behind the player's probing / preparing / failed shells. Callers
   * pass an ALREADY self-healed URL (`selfHealingThumbUrl`) — this component
   * doesn't heal, because one caller (the picker's catalogue tab) receives a
   * URL the server already healed and re-wrapping it would point
   * `/api/thumbnail` at itself.
   */
  readonly posterUrl: string | null;
  /**
   * Original platform permalink. Used ONLY for the "Open on <Platform>"
   * escape hatch `InlineVideoPlayer` renders in its FAILED state — never
   * alongside a working player. Omit and there simply is no fallback link;
   * no URL is ever invented.
   */
  readonly postUrl?: string;
  readonly title?: string | null;
  /** Line under the title — typically platform + an "open original" link. */
  readonly subtitle?: React.ReactNode;
  /** Replaces the inline player entirely (today: the YouTube iframe). */
  readonly player?: React.ReactNode;
  /** Surface-specific controls, beneath the title in the LEFT column. */
  readonly actions?: React.ReactNode;
  /** The script to display, or null. Owned by the caller — see module doc. */
  readonly transcript?: string | null;
  /** Control rendered in the SCRIPT header row. */
  readonly transcriptActions?: React.ReactNode;
  /** Status / error lines rendered under the script. */
  readonly transcriptExtra?: React.ReactNode;
  /**
   * Forwarded to `VideoInsightsPanel.onTranscript` — the STORED transcript
   * from the insights payload (null when there is none, when the fetch fails,
   * or at the start of every fetch so video A's script can't sit beside video
   * B's). Keep the identity stable.
   */
  readonly onStoredTranscript?: (transcript: string | null) => void;
  /**
   * Forwarded to `VideoInsightsPanel.showPerformance`. FALSE hides the
   * Performance and "Why it's trending" sections; the caption, the hashtags
   * and the post details stay. Defaults to TRUE, so every creator-side caller
   * keeps today's behaviour without passing anything.
   *
   * The one opt-out is the editor's job slide-out — owner, verbatim: *"why si
   * the reference video performance here, it doesnt matter for the editor"*.
   */
  readonly showInsightsPerformance?: boolean;
}

/**
 * An inspiration row (`source` + a normalised platform: the default insights
 * column and the inspiration play route), OR a caller-owned `insights` column
 * with an optional `playUrl` for the player (any platform string, so FACEBOOK
 * gets through without widening `VideoInsightsItem`).
 */
export type VideoDetailBodyProps = VideoDetailBodyCommonProps &
  (
    | {
        readonly source: VideoDetailSource;
        readonly platform: VideoDetailPlatform;
        readonly insights?: never;
        readonly playUrl?: never;
        readonly preparingWaitMs?: never;
      }
    | {
        readonly insights: React.ReactNode;
        /** The probe-contract play route for this row (see InlineVideoPlayer). */
        readonly playUrl?: string;
        /** Forwarded to InlineVideoPlayer: how long its `preparing` poll may run. */
        readonly preparingWaitMs?: number;
        readonly platform: string;
        readonly source?: never;
      }
  );

export function VideoDetailBody(props: VideoDetailBodyProps) {
  const {
    id,
    platform,
    posterUrl,
    postUrl,
    title,
    subtitle,
    player,
    actions,
    transcript,
    transcriptActions,
    transcriptExtra,
    onStoredTranscript,
    showInsightsPerformance = true,
  } = props;
  const inlinePlayer =
    props.source !== undefined ? (
      <InlineVideoPlayer
        id={id}
        source={props.source}
        posterUrl={posterUrl}
        platform={platform}
        postUrl={postUrl}
      />
    ) : props.playUrl ? (
      <InlineVideoPlayer
        id={id}
        playUrl={props.playUrl}
        preparingWaitMs={props.preparingWaitMs}
        posterUrl={posterUrl}
        platform={platform}
        postUrl={postUrl}
      />
    ) : null;
  const insightsColumn =
    props.source !== undefined ? (
      <VideoInsightsPanel
        item={{ id, source: props.source, platform: props.platform }}
        onTranscript={onStoredTranscript}
        showPerformance={showInsightsPerformance}
      />
    ) : (
      props.insights
    );
  return (
    <div className="space-y-5" data-testid="video-detail-body">
      {/* Stacked below lg; side-by-side at lg+ — "beside the video" only means
          something once there is a column to put it in. */}
      <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
        <div className="space-y-4 lg:w-[280px] lg:shrink-0">
          {/* mx-auto: below lg the column is full width, and when max-h-[70vh]
              caps the 9:16 box its width shrinks with it (332px at 390x844),
              so without it the player hugs the left edge, short of the tiles. */}
          <div className="mx-auto rounded-xl overflow-hidden bg-black aspect-[9/16] max-h-[70vh]">
            {player ?? inlinePlayer}
          </div>

          {(title || subtitle) && (
            <div className="space-y-1">
              {title && (
                <div className="text-sm font-medium text-themed">{title}</div>
              )}
              {subtitle && (
                // Flex-wrap rather than a plain block: every caller but one
                // passes a platform label plus an "open original" link, and a
                // 280px column is narrow enough that they need to wrap. A bare
                // string subtitle renders identically inside it.
                <div className="flex flex-wrap items-center gap-2 text-xs text-themed-dim">
                  {subtitle}
                </div>
              )}
            </div>
          )}

          {actions}
        </div>

        <div className="min-w-0 flex-1">{insightsColumn}</div>
      </div>

      <VideoTranscriptSection
        transcript={transcript ?? null}
        actions={transcriptActions}
      >
        {transcriptExtra}
      </VideoTranscriptSection>
    </div>
  );
}
