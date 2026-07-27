/**
 * Fixtures for the "Trending Now" harness surface.
 *
 * Shaped as the API payload `GET /api/inspiration/trending` returns, because
 * the harness renders the REAL `components/inspiration/TrendingNowSection.tsx`
 * with `window.fetch` stubbed — no copy of the component, no database.
 *
 * The three states are the ones the popular-creators-only rule actually
 * produces in production (read-only probe, 2026-07-26):
 *
 *  - `full`  — the "All" range: the popular-creator pool is deep (3,049 videos
 *              in 30 days), so the feed fills and paginates.
 *  - `thin`  — the "Daily" range: only 10 popular-creator videos were posted in
 *              the last 24h, so the grid is one short page with NO pager. This
 *              is the state the ruling newly makes common, and the one worth
 *              looking at hardest.
 *  - `empty` — a niche with no popular-creator posts in range. Reachable
 *              today: 6 of 15 niches have fewer than 100 popular-creator
 *              videos in 30 days, and one has exactly 1.
 */
export interface HarnessTrendingItem {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  creatorHandle: string;
  caption: string | null;
  hook: string | null;
  format: string | null;
  thumbnailUrl: string | null;
  postUrl: string;
  viewCount: number;
  velocity: number;
  trendScore: number;
  direction: "rising" | "played-out" | "steady";
  postedAt: string | null;
  source: "TREND_VIDEO" | "PUBLIC_CREATOR";
}

const HOUR = 3_600_000;

/** Handles taken from real popular creators in the production corpus. */
const CREATORS: ReadonlyArray<{
  handle: string;
  platform: "INSTAGRAM" | "TIKTOK";
}> = [
  { handle: "rence", platform: "TIKTOK" },
  { handle: "vincent", platform: "TIKTOK" },
  { handle: "capital nikoo", platform: "INSTAGRAM" },
  { handle: "loki | fitness and health", platform: "TIKTOK" },
  { handle: "studywithemmane", platform: "INSTAGRAM" },
  { handle: "henryscreations", platform: "TIKTOK" },
  { handle: "phrasly_yaz", platform: "TIKTOK" },
  { handle: "creating digital art with ryan", platform: "INSTAGRAM" },
];

const CAPTIONS = [
  "3 AI tools that replaced my whole study routine 📚",
  "POV: you finally understand compound interest",
  "The 20-minute workout I do before every 9am lecture",
  "How I write 2,000 words in an hour (no, really)",
  "Nobody talks about this part of moving abroad",
  "I tracked every dollar for 30 days — here's what broke",
  "Reading this changed how I take notes forever",
  "Day 41 of learning Spanish in public",
  "The one setting that fixed my sleep",
  "Why your first draft is supposed to be bad",
  "Building a $0 portfolio site in one afternoon",
  "This is the only meal-prep video you need",
];

const DIRECTIONS = ["rising", "steady", "played-out"] as const;

function item(i: number): HarnessTrendingItem {
  const creator = CREATORS[i % CREATORS.length];
  // Descending views so the rendered order matches a real ranked feed.
  const viewCount = Math.round(2_400_000 / (i + 1.4));
  const ageHours = 2 + i * 1.7;
  return {
    id: `harness-${i}`,
    platform: creator.platform,
    creatorHandle: creator.handle,
    caption: CAPTIONS[i % CAPTIONS.length],
    hook: i % 3 === 0 ? CAPTIONS[(i + 5) % CAPTIONS.length] : null,
    format: i % 4 === 0 ? "Talking head + b-roll" : null,
    // Null thumbnails on purpose: the harness has no network, and the real
    // card's gradient-and-icon fallback is exactly what a dead/absent
    // thumbnail renders as in production. Verifying THAT is worth more than
    // verifying a photo loads.
    thumbnailUrl: null,
    postUrl: `https://www.tiktok.com/@${creator.handle}/video/${1000 + i}`,
    viewCount,
    velocity: Math.round(viewCount / ageHours),
    trendScore: 1000 - i,
    direction: DIRECTIONS[i % DIRECTIONS.length],
    postedAt: new Date(Date.now() - ageHours * HOUR).toISOString(),
    // Every row is PUBLIC_CREATOR because that is what the feed is made of
    // today: inside the 7/14/30-day windows, ZERO TrendVideo rows are from a
    // popular creator, so the gate admits none of them.
    source: "PUBLIC_CREATOR",
  };
}

/** 24 items — the server cap, two full pages of 10 plus a short third. */
export const TRENDING_FULL: HarnessTrendingItem[] = Array.from(
  { length: 24 },
  (_, i) => item(i),
);

/** 10 items — the measured "Daily" volume. Exactly one page, no pager. */
export const TRENDING_THIN: HarnessTrendingItem[] = TRENDING_FULL.slice(0, 10);

/** No popular-creator posts in range. */
export const TRENDING_EMPTY: HarnessTrendingItem[] = [];
