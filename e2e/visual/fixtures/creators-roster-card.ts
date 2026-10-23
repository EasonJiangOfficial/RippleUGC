/**
 * Fixtures for the creators-roster-card harness (OrgCreatorsRoster +
 * CreatorTracker) — Jomar/Discord, 2026-08-10:
 *   - "no about me yet" / "no updates yet" / "no active campaigns" should not
 *     render at all when empty (instead of a placeholder line);
 *   - the connected-account platform strip should be a dropdown (it already
 *     is — collapsed summary + click-to-expand — this proves it renders);
 *   - "date joined" + "days in program" on the Tracker view.
 *
 * Frozen literals only, never a live query — see e2e/visual/README.md.
 */
import type { OrgRosterCreator } from "@/lib/org/roster-row";
import type { TrackerCreator } from "@/components/org/CreatorTracker";

const EMPTY_TRACKER: OrgRosterCreator["tracker"] = {
  light: null,
  startDate: null,
  milestone: null,
  notes: null,
  phase: null,
};

/** Everything populated: about, >3 deals (proves "+N more"), 6 accounts
 *  across 3 platforms (proves the collapsed "IG ×2 TT ×2 YT ×2 · 6 accounts"
 *  summary + its dropdown), a status pill, and a fresh progress-log entry. */
const FULL_CREATOR: OrgRosterCreator = {
  id: "full",
  creatorId: "full",
  name: "Alicia Rivera",
  email: "alicia@example.com",
  image: null,
  username: "alicia_ig",
  totalViews: 20_887_914,
  videoCount: 213,
  connectedAccountCount: 6,
  platforms: ["INSTAGRAM", "TIKTOK", "YOUTUBE"],
  accounts: [
    { platform: "INSTAGRAM", username: "alicia_ig", profileUrl: "https://instagram.com/alicia_ig" },
    { platform: "INSTAGRAM", username: "alicia_backup", profileUrl: null },
    { platform: "TIKTOK", username: "alicia_tt", profileUrl: "https://tiktok.com/@alicia_tt" },
    { platform: "TIKTOK", username: "alicia_tt2", profileUrl: null },
    { platform: "YOUTUBE", username: "AliciaRivera", profileUrl: "https://youtube.com/@AliciaRivera" },
    { platform: "YOUTUBE", username: "AliciaClips", profileUrl: null },
  ],
  about: {
    headline: "UGC for beauty + skincare",
    bio: "I make short-form skincare demos and unboxings. 3 years of experience working with beauty and wellness brands.",
  },
  portfolioUrl: "/creators/alicia",
  publicProfileUrl: "/creators/alicia",
  deals: [
    { campaignName: "Summer Glow Drop", brandName: "Lumina Skincare" },
    { campaignName: "Back to School", brandName: "Bramble Co" },
    { campaignName: "Holiday Push", brandName: "Nordwell" },
    { campaignName: "Spring Refresh", brandName: "Petal & Co" },
  ],
  joinedAt: "2025-11-02T00:00:00.000Z",
  status: { id: "s1", label: "On track", color: "var(--color-success)" },
  tracker: EMPTY_TRACKER,
  latestEntry: {
    authorRole: "MEMBER",
    entryDate: new Date().toISOString(),
    bodyPreview: "Posted 3 new videos this week.",
  },
  totalPaid: 4200,
};

/** Everything empty — the exact card from Jomar's screenshot: high-volume
 *  creator (213 videos, 20.8M views) with no bio, no progress-log entry ever,
 *  and no deals. Proves items 2/3/4 render NOTHING, not a "No X yet" line. */
const EMPTY_STATE_CREATOR: OrgRosterCreator = {
  id: "empty",
  creatorId: "empty",
  name: "Jordan Blake",
  email: "jordan@example.com",
  image: null,
  username: "jordan_ig",
  totalViews: 20_887_914,
  videoCount: 213,
  connectedAccountCount: 6,
  platforms: ["INSTAGRAM", "TIKTOK", "YOUTUBE"],
  accounts: [
    { platform: "INSTAGRAM", username: "jordan_ig", profileUrl: null },
    { platform: "INSTAGRAM", username: "jordan_ig2", profileUrl: null },
    { platform: "TIKTOK", username: "jordan_tt", profileUrl: null },
    { platform: "TIKTOK", username: "jordan_tt2", profileUrl: null },
    { platform: "YOUTUBE", username: "JordanBlake", profileUrl: null },
    { platform: "YOUTUBE", username: "JordanClips", profileUrl: null },
  ],
  about: { headline: null, bio: null },
  portfolioUrl: null,
  publicProfileUrl: null,
  deals: [],
  joinedAt: "2026-05-01T00:00:00.000Z",
  status: null,
  tracker: EMPTY_TRACKER,
  latestEntry: null,
  totalPaid: 0,
};

/** A creator with no connected accounts at all — proves the accounts block
 *  (and its dropdown) hides cleanly rather than rendering an empty summary. */
const NO_ACCOUNTS_CREATOR: OrgRosterCreator = {
  ...EMPTY_STATE_CREATOR,
  id: "no-accounts",
  creatorId: "no-accounts",
  name: "Sam Okafor",
  email: "sam@example.com",
  username: null,
  connectedAccountCount: 0,
  platforms: [],
  accounts: [],
};

export const ROSTER_CARD_FIXTURES: OrgRosterCreator[] = [
  FULL_CREATOR,
  EMPTY_STATE_CREATOR,
  NO_ACCOUNTS_CREATOR,
];

/** Tracker-view fixtures — a same-day join (0 days), a mid-program join, and
 *  a long-tenured join, to prove "Date joined" / "Days in program" render a
 *  real, distinct value per row rather than a static placeholder. */
export const TRACKER_CARD_FIXTURES: TrackerCreator[] = [
  {
    id: "just-joined",
    name: "New Creator",
    email: "new@example.com",
    image: null,
    joinedAt: new Date().toISOString(),
    tracker: EMPTY_TRACKER,
  },
  {
    id: "full",
    name: "Alicia Rivera",
    email: "alicia@example.com",
    image: null,
    joinedAt: "2025-11-02T00:00:00.000Z",
    tracker: EMPTY_TRACKER,
  },
  {
    id: "veteran",
    name: "Priya Nair",
    email: "priya@example.com",
    image: null,
    joinedAt: "2024-01-15T00:00:00.000Z",
    tracker: {
      light: "GREEN",
      startDate: "2024-01-20T00:00:00.000Z",
      milestone: "Hit 1M views this month",
      notes: null,
      phase: { id: "p1", label: "Scaling", sortOrder: 2 },
    },
  },
];
