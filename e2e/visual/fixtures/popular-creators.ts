/**
 * Fixture data for the admin popular-creator panel visual harness.
 *
 * Shape mirrors `AdminCreator` in `app/admin/components/AdminInspirationTab.tsx`
 * on branch `feat/popular-creator-manual-promote` (PR #1090, as of SHA
 * c35e44d2 — read READ-ONLY from `.claude/worktrees/popular-promote`, never
 * edited). Kept as a local, structural copy rather than an import because
 * that branch had not merged to `origin/main` at harness-build time.
 *
 * The four rows below are the four visually-distinct states `popularState()`
 * produces (Auto-qualified / Manual / Excluded / Below bar), each combined
 * with the dimensions most likely to crowd a narrow row: a "Connected"
 * provenance chip, an assigned campaign (populates the "Assign to
 * campaign…" <select>), a derived-campaign metadata suffix, and a
 * long/realistic username. This is deliberately the worst case for the
 * "chip crowding at narrow widths" risk called out in the harness brief —
 * the real row's outer flex container has no `flex-wrap`.
 */

export interface HarnessAdminCreator {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  username: string;
  isPopular: boolean;
  popularNicheId: string | null;
  popularCampaignId: string | null;
  derivedNicheId: string | null;
  derivedCampaignId: string | null;
  derivedCampaignName: string | null;
  videoCount: number;
  lastScrapedAt: string | null;
  scrapeError: string | null;
  source: "ADMIN" | "PLATFORM";
  excludedByAdmin: boolean;
  promotedByAdmin: boolean;
  maxVideoViews: number;
}

export const HARNESS_NICHES = [
  { id: "niche-fitness", name: "Fitness" },
  { id: "niche-beauty", name: "Beauty" },
];

export const HARNESS_CAMPAIGNS = [
  { id: "camp-1", name: "Summer Glow Launch", nicheName: "Beauty" },
  { id: "camp-2", name: "Home Gym Challenge", nicheName: "Fitness" },
];

const now = Date.now();
const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString();

export const HARNESS_POPULAR_CREATORS: HarnessAdminCreator[] = [
  {
    id: "row-auto-qualified",
    platform: "TIKTOK",
    username: "auto.qualified.creator",
    isPopular: true,
    popularNicheId: "niche-fitness",
    popularCampaignId: null,
    derivedNicheId: null,
    derivedCampaignId: null,
    derivedCampaignName: null,
    videoCount: 42,
    lastScrapedAt: hoursAgo(2),
    scrapeError: null,
    source: "ADMIN",
    excludedByAdmin: false,
    promotedByAdmin: false,
    maxVideoViews: 184_300,
  },
  {
    id: "row-manual-promote",
    platform: "INSTAGRAM",
    username: "manually.promoted.beauty.creator.official",
    isPopular: true,
    popularNicheId: "niche-beauty",
    popularCampaignId: "camp-1",
    derivedNicheId: "niche-beauty",
    derivedCampaignId: "camp-1",
    derivedCampaignName: "Summer Glow Launch",
    videoCount: 9,
    lastScrapedAt: hoursAgo(26),
    scrapeError: null,
    source: "PLATFORM",
    excludedByAdmin: false,
    promotedByAdmin: true,
    maxVideoViews: 6_200,
  },
  {
    id: "row-excluded",
    platform: "TIKTOK",
    username: "excluded.repeat.offender.spam.account",
    isPopular: false,
    popularNicheId: null,
    popularCampaignId: null,
    derivedNicheId: "niche-fitness",
    derivedCampaignId: "camp-2",
    derivedCampaignName: "Home Gym Challenge",
    videoCount: 128,
    lastScrapedAt: hoursAgo(5),
    scrapeError: "Rate limited by TikTok (429) — retry in 6h",
    source: "PLATFORM",
    excludedByAdmin: true,
    promotedByAdmin: false,
    maxVideoViews: 512_000,
  },
  {
    id: "row-below-bar",
    platform: "YOUTUBE",
    username: "new.creator",
    isPopular: false,
    popularNicheId: null,
    popularCampaignId: null,
    derivedNicheId: null,
    derivedCampaignId: null,
    derivedCampaignName: null,
    videoCount: 3,
    lastScrapedAt: null,
    scrapeError: null,
    source: "ADMIN",
    excludedByAdmin: false,
    promotedByAdmin: false,
    maxVideoViews: 1_240,
  },
];
