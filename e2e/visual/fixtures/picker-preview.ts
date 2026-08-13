/**
 * Fixtures for the reference-video picker's PREVIEW sub-view — the surface the
 * owner reported on 2026-07-29 ("why doesnt this slidout have all the metrics
 * And allow the user just to play on the component ... The slide out should be
 * the same").
 *
 * Plain objects only. Nothing here queries a database or reaches a real
 * endpoint; the harness component answers every request from these values via
 * a stubbed `window.fetch`.
 *
 * ## Why the player states are `preparing` / `unavailable`, not `playing`
 *
 * The capture script drives Chromium from /Applications, which ships WITHOUT
 * an H.264 decoder, and this machine has no ffmpeg to author a VP8/WebM
 * fixture. A `playable` probe would therefore mount a <video> whose `src`
 * cannot decode, fire `onError`, and land in the unavailable shell anyway —
 * a screenshot of an accident rather than of a state.
 *
 * `preparing` and `unavailable` are not a consolation prize. Production mirror
 * coverage on this picker's first page is ~38.5% (Instagram 48%, TikTok 10%),
 * so MOST first plays are cold: "Preparing this video…" for a few seconds, and
 * a retryable failure panel often enough to matter. These are the two states
 * real users see most, and the video box is a fixed 9:16 frame in every state,
 * so the layout being verified here is identical to the playing one.
 */

/** One catalogue row, exactly as GET /api/inspiration/videos now serves it. */
export interface HarnessPickerCard {
  readonly id: string;
  readonly type: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO";
  readonly title: string | null;
  readonly thumbnailUrl: string | null;
  readonly videoUrl: string | null;
  /** On the wire as of the picker-preview unification. */
  readonly postUrl: string | null;
  readonly platform: string;
  readonly createdAt: string;
  readonly viewCount: number;
  readonly likeCount: number;
}

/**
 * A local, same-origin poster. Deliberately NOT a remote CDN URL: the harness
 * must never make a real off-origin request, and a catalogue `thumbnailUrl`
 * arrives already-healed from the server so the picker passes it straight to
 * <img> without re-wrapping it.
 */
const LOCAL_POSTER = "/hero-dashboard.webp";

export const HARNESS_PICKER_CARDS: readonly HarnessPickerCard[] = [
  {
    id: "pcv-preview",
    type: "PUBLIC_CREATOR_VIDEO",
    title: "3 hooks that stopped the scroll this week",
    thumbnailUrl: LOCAL_POSTER,
    videoUrl: "https://www.instagram.com/reel/Cxyz123/",
    postUrl: "https://www.instagram.com/reel/Cxyz123/",
    platform: "INSTAGRAM",
    createdAt: "2026-07-26T10:00:00.000Z",
    viewCount: 185_000,
    likeCount: 9_400,
  },
  {
    id: "tv-preview",
    type: "TREND_VIDEO",
    title: "The 'day in my life' format is back",
    thumbnailUrl: LOCAL_POSTER,
    videoUrl: "https://www.tiktok.com/@creator/video/7412",
    postUrl: "https://www.tiktok.com/@creator/video/7412",
    platform: "TIKTOK",
    createdAt: "2026-07-25T09:00:00.000Z",
    viewCount: 42_000,
    likeCount: 1_180,
  },
  {
    id: "tv-preview-2",
    type: "TREND_VIDEO",
    title: "Two-shot transition, no cuts",
    thumbnailUrl: LOCAL_POSTER,
    videoUrl: "https://www.tiktok.com/@other/video/7413",
    postUrl: "https://www.tiktok.com/@other/video/7413",
    platform: "TIKTOK",
    createdAt: "2026-07-24T09:00:00.000Z",
    viewCount: 6_200,
    likeCount: 240,
  },
  {
    id: "tv-preview-3",
    type: "TREND_VIDEO",
    title: "Voiceover over B-roll, 11 seconds",
    thumbnailUrl: LOCAL_POSTER,
    videoUrl: "https://www.tiktok.com/@third/video/7414",
    postUrl: "https://www.tiktok.com/@third/video/7414",
    platform: "TIKTOK",
    createdAt: "2026-07-23T09:00:00.000Z",
    viewCount: 900,
    likeCount: 12,
  },
];

/** A dense insights payload — every section populated, so nothing is hidden
 *  by the omit-when-missing rules and the full right column is visible. */
export const HARNESS_PICKER_INSIGHTS = {
  viewCount: 185_000,
  likeCount: 9_400,
  commentCount: 312,
  viewsPerHour: 2_140,
  engagementRate: 0.0525,
  rank: { position: 2, of: 37 },
  caption:
    "3 hooks that stopped the scroll this week — save this before you film your next one. #ugc #hooks #creatoreconomy",
  hashtags: ["#ugc", "#hooks", "#creatoreconomy"],
  postedAt: "2026-07-26T10:00:00.000Z",
  creatorHandle: "studioflint",
  followerCount: 128_400,
  transcript:
    "Stop scrolling. If your first three seconds look like everyone else's, nobody finishes the video. Here are three hooks that worked this week. One: start mid-sentence, like the camera caught you already talking. Two: show the result before you show the process. Three: ask a question the viewer has to answer in their head. Try one on your next post and watch the retention curve.",
};

/** The campaign tab's own scraped videos, as GET /api/campaigns/[id]/inspiration serves them. */
export const HARNESS_CAMPAIGN_SOURCES = [
  {
    id: "src-harness",
    platform: "INSTAGRAM" as const,
    username: "rivalstudio",
    lastScrapedAt: "2026-07-26T08:00:00.000Z",
    scrapeError: null,
    publicCreatorId: "pc-harness",
    videos: [
      {
        id: "cv-preview",
        platformVideoId: "cv_abc",
        caption: "Their best performing reel this month",
        // Raw provider URLs on this endpoint — the picker now routes them
        // through /api/thumbnail. Null here so the harness never issues that
        // (session-gated) request; the shells render their no-poster variant.
        thumbnailUrl: null,
        postUrl: "https://www.instagram.com/reel/Crival1/",
        viewCount: 61_000,
        likeCount: 2_900,
        commentCount: 88,
        postedAt: "2026-07-26T08:00:00.000Z",
        transcript:
          "We tried the same hook three times with different openers. The one that won opened on the product already in frame. Here is the exact structure we used.",
      },
      {
        id: "cv-preview-2",
        platformVideoId: "cv_def",
        caption: "Behind the scenes, one take",
        thumbnailUrl: null,
        postUrl: "https://www.instagram.com/reel/Crival2/",
        viewCount: 4_300,
        likeCount: 190,
        commentCount: 6,
        postedAt: "2026-07-25T08:00:00.000Z",
        transcript: null,
      },
    ],
  },
];

export const HARNESS_CAMPAIGN_INSIGHTS = {
  viewCount: 61_000,
  likeCount: 2_900,
  commentCount: 88,
  viewsPerHour: 840,
  engagementRate: 0.049,
  rank: { position: 1, of: 12 },
  caption: "Their best performing reel this month #brand #ugc",
  hashtags: ["#brand", "#ugc"],
  postedAt: "2026-07-26T08:00:00.000Z",
  creatorHandle: "rivalstudio",
  followerCount: 54_000,
  transcript:
    "We tried the same hook three times with different openers. The one that won opened on the product already in frame. Here is the exact structure we used.",
};

/**
 * The Niche tab's page, as GET /api/campaigns/[id]/inspiration/niche-videos
 * serves it: the same catalogue cards plus the resolved niche.
 */
export const HARNESS_NICHE_PAGE = {
  niche: { id: "niche-harness", name: "Fitness & wellness" },
  items: HARNESS_PICKER_CARDS,
  nextCursor: null,
};

/** Niche resolved, but the library has no rows tagged to it yet. */
export const HARNESS_NICHE_PAGE_EMPTY = {
  niche: { id: "niche-harness", name: "Fitness & wellness" },
  items: [],
  nextCursor: null,
};

/** The campaign carries no niche at all — a first-class answer, not an error. */
export const HARNESS_NICHE_PAGE_NONE = {
  niche: null,
  items: [],
  nextCursor: null,
};

export type HarnessPickerCaseId =
  | "catalogue-preparing"
  | "catalogue-failed"
  | "catalogue-grid"
  | "campaign-preparing"
  | "campaign-failed"
  | "niche-grid"
  | "niche-empty"
  | "niche-none"
  | "no-campaign";

export interface HarnessPickerCase {
  readonly id: HarnessPickerCaseId;
  /** Which tab's preview to open — or none, for the grid. */
  readonly tab: "catalogue" | "campaign" | null;
  /** The probe answer InlineVideoPlayer receives. */
  readonly probe: Record<string, unknown>;
  /**
   * Force the `campaignId` prop. Omitted ⇒ the legacy rule (a campaign id only
   * for the campaign-preview cases), so the pre-existing captures are
   * unchanged. `"none"` is the composer-before-the-campaign-step case: a
   * campaign-SCOPED surface with no campaign yet.
   */
  readonly campaign?: "with" | "none";
  /** Pass `campaignScoped` — four tabs even when there is no campaign id. */
  readonly scoped?: boolean;
  /**
   * The campaigns the opener offers inside the "No campaign picked yet" notice.
   * Present ⇒ the notice renders its inline chooser, which is what the composer
   * does: its own campaign `<select>` is three steps further on and hidden
   * behind this slideout, so the choice has to be takeable here.
   */
  readonly campaigns?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  /** Which niche-videos payload the stub answers with. Default `"rows"`. */
  readonly niche?: "rows" | "empty" | "null";
}

export const HARNESS_PICKER_CASES: readonly HarnessPickerCase[] = [
  {
    id: "catalogue-preparing",
    tab: "catalogue",
    // The cold-TikTok path: a mirror job is running. ~6s p50 in production.
    probe: { state: "preparing", reason: "tiktok-mirror-pending" },
  },
  {
    id: "catalogue-failed",
    tab: "catalogue",
    // Retryable failure — must offer BOTH Retry and the "Open on <Platform>"
    // escape hatch, the latter only possible now that postUrl is on the wire.
    probe: { state: "unavailable", reason: "tiktok-mirror-failed" },
  },
  {
    id: "catalogue-grid",
    tab: null,
    probe: { state: "preparing", reason: "tiktok-mirror-pending" },
  },
  {
    id: "campaign-preparing",
    tab: "campaign",
    probe: { state: "preparing", reason: "tiktok-mirror-pending" },
  },
  {
    id: "campaign-failed",
    tab: "campaign",
    probe: { state: "unavailable", reason: "tiktok-mirror-failed" },
  },
  // ── The Niche tab. Every one of these opens on "This campaign" (that is the
  // default when a campaign id is present); the capture clicks "Niche".
  {
    id: "niche-grid",
    tab: null,
    campaign: "with",
    niche: "rows",
    probe: { state: "preparing", reason: "tiktok-mirror-pending" },
  },
  {
    id: "niche-empty",
    tab: null,
    campaign: "with",
    niche: "empty",
    probe: { state: "preparing", reason: "tiktok-mirror-pending" },
  },
  {
    id: "niche-none",
    tab: null,
    campaign: "with",
    niche: "null",
    probe: { state: "preparing", reason: "tiktok-mirror-pending" },
  },
  // The composer before its campaign step: four tabs, no campaign id. Opens on
  // "All"; the capture clicks "This campaign" and "Niche" for the two notices.
  // THREE campaigns, because that is the case the composer's single-campaign
  // auto-select hides — with one, a campaign is already chosen and the notice
  // never appears at all.
  {
    id: "no-campaign",
    tab: null,
    campaign: "none",
    scoped: true,
    campaigns: [
      { id: "camp-1", name: "Summer drops" },
      { id: "camp-2", name: "Gym reels" },
      { id: "camp-3", name: "Recipe shorts" },
    ],
    probe: { state: "preparing", reason: "tiktok-mirror-pending" },
  },
];

export function harnessPickerCase(id: string | undefined): HarnessPickerCase {
  return (
    HARNESS_PICKER_CASES.find((c) => c.id === id) ?? HARNESS_PICKER_CASES[0]
  );
}
