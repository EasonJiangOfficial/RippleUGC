/**
 * Fixtures for the AskProposalCard harness — see
 * e2e/visual/harness-components/AskProposalCardStates.tsx.
 *
 * Every shape here is the REAL wire shape of a route this card talks to
 * (`GET /api/inspiration/ask/proposal/[id]` and the `proposalId` branch of
 * `POST /api/posts/batch-plan`), not a convenient approximation — a harness
 * that renders a shape the server never sends verifies the wrong picture.
 *
 * Thumbnails are inline `data:` SVGs: the harness must never reach the network,
 * and a broken remote image would make every capture ambiguous about whether
 * the layout or the CDN was at fault.
 */

/** A flat placeholder tile, so the row's image slot is judged at real size. */
function swatch(hex: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="110"><rect width="80" height="110" fill="${hex}"/></svg>`,
  )}`;
}

export const HARNESS_PROPOSAL_ITEMS = [
  {
    ref: "p:0",
    source: "TREND_VIDEO",
    videoId: "v1",
    handle: "skincarequeen",
    thumbnailUrl: swatch("#c9a227"),
    postedAt: "2026-08-03T00:00:00.000Z",
    hasScript: true,
  },
  {
    ref: "p:1",
    source: "PUBLIC_CREATOR_VIDEO",
    videoId: "v2",
    handle: "glowupdaily",
    thumbnailUrl: swatch("#2f6f6f"),
    postedAt: "2026-08-07T00:00:00.000Z",
    hasScript: false,
  },
  {
    ref: "p:2",
    source: "TREND_VIDEO",
    videoId: "v3",
    // A creator the corpus has no handle for, and no post date. Both are real
    // (the store's `handle` and `postedAt` are nullable), and both must still
    // produce a readable row rather than a blank one.
    handle: null,
    thumbnailUrl: null,
    postedAt: null,
    hasScript: true,
  },
  {
    ref: "p:3",
    source: "PUBLIC_CREATOR_VIDEO",
    videoId: "v4",
    handle: "a-deliberately-very-long-creator-handle-for-truncation",
    thumbnailUrl: swatch("#7a3b8f"),
    postedAt: "2026-08-14T00:00:00.000Z",
    hasScript: true,
  },
] as const;

/** `GET /api/inspiration/ask/proposal/[id]` — a live, unconfirmed proposal. */
export const HARNESS_PENDING_READ = {
  status: "pending",
  proposalId: "harness",
  campaignId: "camp-1",
  createdAt: "2026-08-16T09:00:00.000Z",
  items: HARNESS_PROPOSAL_ITEMS,
};

/**
 * The same proposal, carrying the schedule the agent asked for.
 *
 * ⛳ `startDate` IS AN `America/New_York` CALENDAR DATE, not an instant — that
 * is the shape the store holds (see `AskProposalSchedule`), and rendering it
 * is where a browser in another zone can silently show the day before.
 */
export const HARNESS_SCHEDULED_READ = {
  ...HARNESS_PENDING_READ,
  schedule: { startDate: "2026-09-01", perDay: 3 },
};

/** Same proposal, landing in a non-default planner stage (off-platform posted). */
export const HARNESS_POSTED_READ = {
  ...HARNESS_PENDING_READ,
  phase: "POSTED" as const,
};

/** The recorded summary a second confirm is replayed from. */
export const HARNESS_APPLIED_READ = {
  status: "applied",
  proposalId: "harness",
  createdPostIds: ["p1", "p2", "p3", "p4"],
  skippedRefs: [],
};

/** `POST /api/posts/batch-plan` — every kept row landed. */
export const HARNESS_FRESH_CONFIRM = {
  proposalId: "harness",
  applied: true,
  createdPostIds: ["p1", "p2", "p3", "p4"],
  skippedRefs: [],
  outcomes: HARNESS_PROPOSAL_ITEMS.map((i) => ({
    ref: i.ref,
    status: "planned",
    postId: "p",
  })),
  summary: { total: 4, planned: 4, failed: 0, retryable: 0, editsCreated: 0, editsFailed: 0 },
  retryable: [],
};

/** Three landed, one did not, and the one that did not carries its reason. */
export const HARNESS_PARTIAL_CONFIRM = {
  proposalId: "harness",
  applied: true,
  createdPostIds: ["p1", "p2", "p3"],
  skippedRefs: ["p:3"],
  outcomes: [
    { ref: "p:0", status: "planned", postId: "p1" },
    { ref: "p:1", status: "planned", postId: "p2" },
    { ref: "p:2", status: "planned", postId: "p3" },
    {
      ref: "p:3",
      status: "failed",
      phase: "commit",
      code: "NO_LINKED_ACCOUNT",
      message:
        "Connect a TikTok account for this campaign before planning this one.",
    },
  ],
  summary: { total: 4, planned: 3, failed: 1, retryable: 0, editsCreated: 0, editsFailed: 0 },
  retryable: [],
};

export const HARNESS_CAMPAIGN_NAMES = { "camp-1": "Phrasly" };

/** The server's one sentence for a dead proposal, copied from batch-plan.ts. */
export const HARNESS_STALE_MESSAGE =
  "That suggestion has expired. Ask again and confirm the new list.";

export const HARNESS_PROPOSAL_CASES = [
  "pending",
  "pending-scheduled",
  "pending-posted",
  "applying",
  "applied-fresh",
  "applied-replay",
  "partial",
  "expired",
  "failed-permanent",
  "failed-transient",
] as const;

export type HarnessProposalCaseId = (typeof HARNESS_PROPOSAL_CASES)[number];
