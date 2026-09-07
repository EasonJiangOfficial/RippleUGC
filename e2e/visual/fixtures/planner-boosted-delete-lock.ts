/**
 * Fixtures for the planner-row BOOSTED DELETE LOCK harness.
 *
 * Owner: *"I shouldn't be able to delete a row from Postponer if the post is
 * boosted and already scheduled within three hours of the relative time. It
 * shouldn't be able to be canceled"*.
 *
 * Shaped exactly as `GET /api/campaigns` and `GET /api/posts` return them, so
 * the REAL `PostPlannerTable` renders against a stubbed `fetch` with no
 * database and no auth (fidelity level 3 in `e2e/visual/README.md`).
 *
 * ⚠️ THE TIMES ARE RELATIVE TO NOW, NOT FROZEN LITERALS. The freeze is
 * `scheduledAt - now`, so a hardcoded instant would drift out of the window the
 * day after it was written and screenshot the WRONG state with no visible sign
 * that it had. `dailyVideos: 0` so the table mints no synthetic placeholder
 * slots — the capture is only about these three rows.
 */
import { BOOSTED_CHANGE_FREEZE_MS } from "@/lib/scheduling/lead-time";

const MIN = 60 * 1000;

export const LOCK_CAMPAIGNS = [
  {
    id: "camp-boosted",
    name: "Boosted Deal",
    color: "#a855f7",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
    fulfilment: "BOOSTED",
  },
  // The fourth badge combination needs a NORMAL deal: no row on it is ever
  // boosted, whatever the row itself stored.
  {
    id: "camp-normal",
    name: "Normal Deal",
    color: "#38bdf8",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
    fulfilment: "NORMAL",
  },
] as const;

function row(over: Record<string, unknown>) {
  return {
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    editorState: "NOT_STARTED",
    campaignId: "camp-boosted",
    video: { id: "vid", filename: "clip.mp4", thumbnailUrl: null },
    targets: [{ viewCount: null, connectedAccount: { platform: "TIKTOK" } }],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    filledFromDriveAt: null,
    reviewLink: null,
    ...over,
  };
}

/** `awayMs` from render time — see the module note on why this is not frozen. */
const at = (awayMs: number) => new Date(Date.now() + awayMs).toISOString();

export function lockHarnessPosts() {
  return [
    row({
      id: "p-locked",
      premiumRail: true,
      description: "Boosted, goes live in 40 minutes",
      scheduledAt: at(40 * MIN),
      sortOrder: 3000,
    }),
    row({
      id: "p-open",
      premiumRail: true,
      description: "Boosted, goes live in 5 hours",
      scheduledAt: at(BOOSTED_CHANGE_FREEZE_MS + 2 * 60 * MIN),
      sortOrder: 2000,
    }),
    row({
      id: "p-normal",
      premiumRail: false,
      description: "Normal post, goes live in 40 minutes",
      scheduledAt: at(40 * MIN),
      sortOrder: 1000,
    }),
    // ⛳ THE OTHER TWO BADGE COMBINATIONS. The badge reads the ROW's rail, so
    // the four cases are (deal boosted × row rail). `null` means the row never
    // chose, which follows the deal; a NORMAL deal is never boosted whatever
    // the row stored. Both sit well OUTSIDE the freeze so the screenshot is
    // about the badge, not the lock. Descriptions deliberately avoid the words
    // the capture's hover filter matches.
    row({
      id: "p-boosted-null",
      premiumRail: null,
      description: "Boosted deal, no rail choice",
      scheduledAt: at(BOOSTED_CHANGE_FREEZE_MS + 3 * 60 * MIN),
      sortOrder: 900,
    }),
    row({
      id: "p-normal-deal",
      campaignId: "camp-normal",
      premiumRail: true,
      description: "Normal deal, stray rail flag",
      scheduledAt: at(BOOSTED_CHANGE_FREEZE_MS + 4 * 60 * MIN),
      sortOrder: 800,
    }),
  ];
}
