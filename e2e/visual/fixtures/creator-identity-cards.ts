/**
 * Fixtures for the creator-card identity harness.
 *
 * Every username/displayName pair below is a REAL production row, read from
 * the database on 2026-07-26 (before) and after the dedupe/canonicalization
 * run (after). No live query happens at render time — these are frozen
 * literals, which is the whole point of the harness.
 *
 * The set is chosen to cover the cases that actually stress the card:
 *   - a short handle whose display name differs only in case ("Rence")
 *   - a very long YouTube channel TITLE (the truncation worst case)
 *   - a title containing a pipe, which reads badly if it wraps
 *   - a Post-for-Me `spc_…` placeholder id, the ugliest thing in the corpus
 *   - an Instagram row that legitimately still has NO display name, so the
 *     `@handle` fallback stays covered after the change
 *
 * KNOWN, PRE-EXISTING, NOT INTRODUCED HERE: the YOUTUBE row below renders with
 * INSTAGRAM branding (Instagram glyph in the avatar placeholder, Instagram mark
 * top-right, an instagram.com profile link). `PopularCreatorCard` branches only
 * on `platform === "TIKTOK"` and treats everything else as Instagram, so it has
 * no YouTube case at all. Unreachable in production today — the card renders
 * only popular creators and zero of the 97 YouTube rows are popular (none has
 * ever been scraped; there is no YouTube scraper) — so it is a latent bug, not
 * a live one. Left alone deliberately: components/ is outside this change's
 * owned paths. Fix it when a YouTube scraper lands and those rows can qualify.
 */
import type { PopularCreatorCardData } from "@/components/inspiration/PopularCreatorCard";

const TOP_VIDEOS: PopularCreatorCardData["topVideos"] = [
  {
    id: "v1",
    thumbnailUrl: null,
    postUrl: "https://www.tiktok.com/@rence/video/7360096943382580522",
    viewCount: 4_500_000,
    likeCount: 312_400,
  },
  {
    id: "v2",
    thumbnailUrl: null,
    postUrl: "https://www.tiktok.com/@rence/video/7358583050046835999",
    viewCount: 1_300_000,
    likeCount: 88_120,
  },
  {
    id: "v3",
    thumbnailUrl: null,
    postUrl: "https://www.tiktok.com/@rence/video/7350520027013025054",
    viewCount: 220_500,
    likeCount: 9_940,
  },
];

/** (username, displayName-after, platform, followers, videoCount) */
const ROWS: Array<{
  username: string;
  displayName: string;
  platform: PopularCreatorCardData["platform"];
  followerCount: number | null;
  videoCount: number;
}> = [
  {
    username: "rence",
    displayName: "Rence",
    platform: "TIKTOK",
    followerCount: 412_000,
    videoCount: 20,
  },
  {
    username: "henryscreations",
    displayName: "HENRYSCreations",
    platform: "TIKTOK",
    followerCount: 18_400,
    videoCount: 18,
  },
  {
    username: "creating digital art with ryan",
    displayName: "Creating Digital Art with Ryan",
    platform: "YOUTUBE",
    followerCount: null,
    videoCount: 0,
  },
  {
    username: "loki | fitness and health",
    displayName: "Loki | Fitness and Health",
    platform: "TIKTOK",
    followerCount: null,
    videoCount: 0,
  },
  {
    username: "spc_zn5iuhjmvd6u",
    displayName: "spc_zN5IuhJMvD6U",
    platform: "TIKTOK",
    followerCount: null,
    videoCount: 0,
  },
];

function card(
  i: number,
  row: (typeof ROWS)[number],
  displayName: string | null,
): PopularCreatorCardData {
  return {
    id: `${displayName === null ? "before" : "after"}-${i}`,
    platform: row.platform,
    username: row.username,
    displayName,
    profilePicUrl: null,
    followerCount: row.followerCount,
    videoCount: row.videoCount,
    recencyFallback: false,
    topVideos: row.videoCount > 0 ? TOP_VIDEOS : [],
  };
}

/** An Instagram row that genuinely has no display name in either state. */
const IG_NO_NAME: PopularCreatorCardData = {
  id: "ig-no-name",
  platform: "INSTAGRAM",
  username: "flowstatejayc",
  displayName: null,
  profilePicUrl: null,
  followerCount: 2_310,
  videoCount: 0,
  recencyFallback: false,
  topVideos: [],
};

export const HARNESS_CARDS_BEFORE: PopularCreatorCardData[] = [
  ...ROWS.map((r, i) => card(i, r, null)),
  IG_NO_NAME,
];

export const HARNESS_CARDS_AFTER: PopularCreatorCardData[] = [
  ...ROWS.map((r, i) => card(i, r, r.displayName)),
  IG_NO_NAME,
];
