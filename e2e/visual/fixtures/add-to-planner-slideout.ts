/**
 * Fixture data for the AddToPlannerSlideout visual harness — verifying the
 * shared VideoDetailBody layout, SCRIPT full-width below both columns (see
 * AddToPlannerSlideout.tsx's module doc for the 2026-10-29 ruling).
 *
 * Three `TrendingItem` cases, each wired to its own `/api/inspiration/video/
 * [id]/insights` fixture response so the harness's stubbed fetch can answer
 * per-id (see AddToPlannerSlideoutStates.tsx):
 *   - `stored-script`  — insights.transcript is present; VideoTranscriptSection
 *     renders on open with no transcribe button (the common case).
 *   - `no-script`      — insights.transcript is null; the "Get script" button
 *     renders instead.
 *   - `long-script`    — a ~20-line transcript, the owner's real example and
 *     the state that proves the full-width script reads at a comfortable
 *     measure and scrolls inside its own box.
 *   - `instagram-link` / `tiktok-link` / `no-post-url` — the POST DETAILS
 *     "View on <Platform>" link added for the owner's 2026-09-01 ask, in its
 *     two named-platform states and in the state where the row carries no
 *     usable URL (the panel must show no link AND no empty gap).
 *
 * `thumbnailUrl: null` on every item so `selfHealingThumbUrl` resolves to
 * `null` and InlineVideoPlayer never issues a real `<img src>` request —
 * nothing here may reach a real endpoint or the (production) database.
 */
import type { TrendingItem } from "@/components/inspiration/trending-item";
import type { VideoInsights } from "@/lib/inspiration/video-insights";

export type HarnessPlannerCaseId =
  | "stored-script"
  | "no-script"
  | "long-script"
  | "instagram-link"
  | "tiktok-link"
  | "no-post-url";

const LONG_SCRIPT = [
  "Okay so I was today years old when I found out you've been folding your fitted sheets wrong this whole time.",
  "Stick with me because this is about to change your laundry day forever.",
  "First, grab the sheet by the two corners on one short end, tucking one hand inside each corner like a little pocket.",
  "Bring your hands together and fold the right corner over the left, so one pocket is now tucked inside the other.",
  "Now you're holding what looks like a lumpy triangle, and that is exactly correct, don't panic.",
  "Reach down and grab the two bottom corners the same way and repeat the tuck.",
  "You should now have all four corners nested into one single pocket in your hand.",
  "Lay the whole thing down flat on your bed or table — it'll look like a rough oval with elastic edges, totally normal.",
  "Tuck the raw edges under and toward the center so you get a neat rectangle instead of a lumpy blob.",
  "Fold that rectangle in half lengthwise, then in half again the other way.",
  "At this point it should look like a clean, flat square, not a stress ball you're about to throw across the room.",
  "One more fold in half and you've got a compact little bundle that actually fits on a shelf.",
  "I know, I know, you're probably thinking 'I've been doing this for twenty years and just balling it up,' and honestly, valid.",
  "But once you try the corner-tuck method twice, your hands basically remember it without thinking.",
  "The biggest trick is not fighting the elastic — let the corners find each other instead of pulling them straight.",
  "If your sheet still looks messy after step three, just smooth it flat on a surface before you start folding in half.",
  "This works for crib sheets, queen sheets, even those weird deep-pocket ones that never seem to fit right.",
  "Bonus tip: fold your matching pillowcase into the bundle so the whole set stays together in the closet.",
  "Save this one for laundry day, you will thank yourself later I promise.",
  "Follow for more oddly satisfying home hacks that actually work in real life, not just in the video.",
].join(" ");

const SHORT_SCRIPT =
  "Three things I wish someone told me before my first apartment: label your circuit breaker box on day one, keep a small tool kit under the sink, and always test smoke detectors the day you move in, not the day the alarm chirps at 3am.";

interface HarnessPlannerCase {
  readonly id: HarnessPlannerCaseId;
  readonly label: string;
  readonly item: TrendingItem;
  readonly insights: VideoInsights;
}

/** Shared base fields so each case only overrides what actually differs. */
function baseItem(
  id: HarnessPlannerCaseId,
  caption: string,
  platform: TrendingItem["platform"] = "YOUTUBE",
): TrendingItem {
  return {
    id,
    // YOUTUBE deliberately: InlineVideoPlayer's isPermanentlyUnsupported is
    // true for it, so the stubbed play-probe response below lands in a
    // terminal "unavailable" shell with no retry loop and no polling timers
    // left running while the harness captures a screenshot.
    platform,
    creatorHandle: "homehacks.daily",
    caption,
    hook: "You've been doing this wrong",
    format: "tutorial",
    thumbnailUrl: null,
    postUrl: "https://www.youtube.com/watch?v=harness-fixture",
    viewCount: 482_300,
    velocity: 1250,
    trendScore: 0.87,
    direction: "rising",
    postedAt: "2026-07-20T14:30:00.000Z",
    source: "TREND_VIDEO",
  };
}

function baseInsights(
  transcript: string | null,
  postUrl: string | null = "https://www.tiktok.com/@homehacks.daily/video/7412345678901234567",
): VideoInsights {
  return {
    viewCount: 482_300,
    likeCount: 61_200,
    commentCount: 2_140,
    viewsPerHour: 1250,
    engagementRate: 0.1314,
    rank: { position: 2, of: 18 },
    caption:
      "You've been folding your fitted sheets wrong this whole time 😳 #laundryhacks #cleaningtips #homehacks",
    hashtags: ["#laundryhacks", "#cleaningtips", "#homehacks"],
    postedAt: "2026-07-20T14:30:00.000Z",
    creatorHandle: "homehacks.daily",
    followerCount: 318_900,
    postUrl,
    transcript,
  };
}

export const HARNESS_PLANNER_CASES: readonly HarnessPlannerCase[] = [
  {
    id: "stored-script",
    label: "Stored script present — renders on open, no transcribe button",
    item: baseItem(
      "stored-script",
      "You've been folding your fitted sheets wrong this whole time 😳",
    ),
    insights: baseInsights(SHORT_SCRIPT),
  },
  {
    id: "no-script",
    label: "No stored script — transcribe (\"Get script\") button shown instead",
    item: baseItem(
      "no-script",
      "Apartment tips nobody tells you until it's too late",
    ),
    insights: baseInsights(null),
  },
  {
    id: "long-script",
    label: "Long script (~20 lines) — the state most likely to look cramped",
    item: baseItem(
      "long-script",
      "You've been folding your fitted sheets wrong this whole time 😳",
    ),
    insights: baseInsights(LONG_SCRIPT),
  },
  {
    id: "instagram-link",
    label: "Instagram item — POST DETAILS shows \"View on Instagram\"",
    item: baseItem(
      "instagram-link",
      "You've been folding your fitted sheets wrong this whole time 😳",
      "INSTAGRAM",
    ),
    insights: baseInsights(
      SHORT_SCRIPT,
      "https://www.instagram.com/reel/AbCdEf123/",
    ),
  },
  {
    id: "tiktok-link",
    label: "TikTok item — POST DETAILS shows \"View on TikTok\"",
    item: baseItem(
      "tiktok-link",
      "You've been folding your fitted sheets wrong this whole time 😳",
      "TIKTOK",
    ),
    insights: baseInsights(SHORT_SCRIPT),
  },
  {
    id: "no-post-url",
    label: "No usable postUrl — no link rendered, and no empty gap left behind",
    item: baseItem(
      "no-post-url",
      "You've been folding your fitted sheets wrong this whole time 😳",
      "INSTAGRAM",
    ),
    insights: baseInsights(SHORT_SCRIPT, null),
  },
];

/** Shared `GET /api/campaigns` fixture — one eligible campaign is enough to
 *  exercise the picker without the "no campaigns yet" empty state, which is
 *  not part of what this harness is verifying. */
export const HARNESS_CAMPAIGNS = [
  { id: "camp-1", name: "Q3 Home & Lifestyle", brand: { orgType: null } },
  { id: "camp-2", name: "Evergreen UGC", brand: { orgType: null } },
];
