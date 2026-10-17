/**
 * Fixtures for the HELD / AT-SWELLO / REFUSED Boosted harness (spec spec 2.7,
 * B8, B13).
 *
 * Shaped as `GET /api/campaigns`, `GET /api/posts` (the planner rows) and
 * `GET /api/posts/[id]` (the slideout) return them, so the REAL
 * `PostPlannerTable` and `PlannerSlideout` render against a stubbed `fetch`
 * with no database and no auth.
 *
 * ⚠️ TIMES ARE RELATIVE TO NOW. The approval deadline is `Swello time - 3h`
 * and is shown in Eastern time, so a frozen literal would drift into the past
 * and screenshot a different state.
 */
const HOUR = 60 * 60 * 1000;
const MIN = 60 * 1000;
const at = (awayMs: number) => new Date(Date.now() + awayMs).toISOString();

export const HELD_CAMPAIGNS = [
  { id: "camp-boosted", name: "Boosted Deal", color: "#a855f7", brandId: null, brand: null, dailyVideos: 0, driveWatchFolder: null, fulfilment: "BOOSTED" },
] as const;

const target = (platform: string, username: string, over: Record<string, unknown> = {}) => ({
  id: `t-${platform}-${username}`,
  status: "SCHEDULED",
  publishedAt: null,
  viewCount: null,
  platformPostId: null,
  connectedAccount: { id: `acc-${platform}`, platform, username },
  metrics: null,
  remoteScheduledFor: null,
  providerStatus: null,
  ...over,
});

function row(over: Record<string, unknown>) {
  return {
    status: "SCHEDULED",
    creativePhase: "FEEDBACK",
    editorState: "NOT_STARTED",
    campaignId: "camp-boosted",
    premiumRail: true,
    publishTransport: "SWELLO",
    video: { id: "vid", filename: "clip.mp4", thumbnailUrl: null },
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    filledFromDriveAt: null,
    reviewLink: null,
    ...over,
  };
}

/** The planner board: held, at Swello (editable, locked, published), refused, and an ordinary post for contrast. */
export function heldBoardPosts() {
  const swelloAt = 30 * HOUR;
  return [
    row({
      id: "p-held-times",
      status: "PENDING_APPROVAL",
      description: "Held: Swello has the times",
      scheduledAt: at(swelloAt),
      sortOrder: 1000,
      creatorRequireApproval: true,
      targets: [
        { ...target("INSTAGRAM", "ripple.ig", { status: "PENDING_APPROVAL", remoteScheduledFor: at(swelloAt - 14 * MIN), providerStatus: "queued" }), viewCount: null },
        { ...target("TIKTOK", "ripple.tt", { status: "PENDING_APPROVAL", remoteScheduledFor: at(swelloAt + 22 * MIN), providerStatus: "queued" }), viewCount: null },
      ],
    }),
    row({
      id: "p-held-near",
      status: "PENDING_APPROVAL",
      description: "Held: approve soon, a few hours out",
      scheduledAt: at(5 * HOUR),
      sortOrder: 2000,
      creatorRequireApproval: true,
      targets: [{ ...target("TIKTOK", "ripple.tt", { status: "PENDING_APPROVAL", remoteScheduledFor: at(5 * HOUR + 18 * MIN), providerStatus: "queued" }) }],
    }),
    row({
      id: "p-held-pending",
      status: "PENDING_APPROVAL",
      publishTransport: "SWELLO_PENDING",
      description: "Held: not at Swello yet (blocked), no times",
      scheduledAt: at(48 * HOUR),
      sortOrder: 3000,
      creatorRequireApproval: true,
      targets: [{ ...target("INSTAGRAM", "ripple.ig", { status: "PENDING_APPROVAL" }) }],
    }),
    row({
      id: "p-at-swello",
      description: "At Swello: approved, per-platform times",
      scheduledAt: at(26 * HOUR),
      sortOrder: 4000,
      targets: [
        target("INSTAGRAM", "ripple.ig", { remoteScheduledFor: at(26 * HOUR - 9 * MIN), providerStatus: "queued" }),
        target("TIKTOK", "ripple.tt", { remoteScheduledFor: at(26 * HOUR + 31 * MIN), providerStatus: "queued" }),
        target("YOUTUBE", "ripple.yt", { remoteScheduledFor: at(26 * HOUR + 4 * MIN), providerStatus: "queued" }),
      ],
    }),
    // Inside Swello's 2h lock (the server answers 423): chips, no picker.
    row({
      id: "p-at-swello-locked",
      description: "At Swello: inside the 2h lock",
      scheduledAt: at(100 * MIN),
      sortOrder: 4500,
      targets: [
        target("INSTAGRAM", "ripple.ig", { remoteScheduledFor: at(100 * MIN - 6 * MIN), providerStatus: "queued" }),
        target("TIKTOK", "ripple.tt", { remoteScheduledFor: at(100 * MIN + 19 * MIN), providerStatus: "queued" }),
      ],
    }),
    // Already out: chips carry View post links, no picker (lives under "Posted").
    row({
      id: "p-published",
      status: "PUBLISHED",
      creativePhase: "POSTED",
      description: "Published at Swello",
      scheduledAt: at(-20 * HOUR),
      sortOrder: 4800,
      targets: [
        target("INSTAGRAM", "ripple.ig", { status: "PUBLISHED", remoteScheduledFor: at(-20 * HOUR - 4 * MIN), providerStatus: "posted", providerPermalink: "https://www.instagram.com/p/harness" }),
        target("TIKTOK", "ripple.tt", { status: "PUBLISHED", remoteScheduledFor: at(-20 * HOUR + 12 * MIN), providerStatus: "posted", providerPermalink: "https://www.tiktok.com/@ripple.tt/video/1" }),
      ],
    }),
    row({
      id: "p-refused",
      status: "FAILED",
      description: "Refused by Swello, nothing posted",
      scheduledAt: at(2 * HOUR),
      sortOrder: 5000,
      targets: [target("TIKTOK", "ripple.tt", { status: "FAILED", providerStatus: "failed" })],
    }),
    // Never sent and FAILED, with the creator's approval on: a new time RE-HOLDS
    // it, so its calendar starts at the held 4h10m floor, not 3h (#1802 gap).
    row({
      id: "p-failed-rehold",
      status: "FAILED",
      publishTransport: "SWELLO_PENDING",
      description: "Failed, needs approval: a new time holds it again",
      scheduledAt: at(-2 * HOUR),
      sortOrder: 5500,
      creatorRequireApproval: true,
      targets: [target("TIKTOK", "ripple.tt", { status: "FAILED" })],
    }),
    row({
      id: "p-normal",
      premiumRail: false,
      publishTransport: null,
      description: "An ordinary post, for contrast",
      scheduledAt: at(20 * HOUR),
      sortOrder: 6000,
      targets: [target("INSTAGRAM", "ripple.ig")],
    }),
  ];
}

/** One post as GET /api/posts/[id] returns it, for the slideout. */
export function heldSlideoutPost(state: string) {
  const when = 30 * HOUR;
  const base = {
    id: "harness-held-post",
    description: "Three things I wish I knew before switching to the new serum",
    script: null,
    hashtags: "#skincare #routine",
    rejectionReason: null,
    scheduledAt: at(when),
    createdAt: at(-2 * HOUR),
    warmupScheduled: false,
    video: { id: "harness-video-1", filename: "serum-routine-final.mp4", sizeBytes: "104857600", mimeType: "video/mp4" },
    videoUrl: null,
    campaign: { id: "camp-boosted", name: "Boosted Deal", color: "#a855f7", brandId: null },
    premiumRail: true,
    publishTransport: "SWELLO",
    creatorRequireApproval: true,
    approvalReady: true,
    totalViews: 0,
    revenue: null,
    logs: [],
    reviewLink: null,
  };
  const timed = (status: string) => [
    target("INSTAGRAM", "ripple.ig", { status, remoteScheduledFor: at(when - 14 * MIN), providerStatus: "queued" }),
    target("TIKTOK", "ripple.tt", { status, remoteScheduledFor: at(when + 22 * MIN), providerStatus: "queued" }),
  ];
  switch (state) {
    case "held":
      return { ...base, status: "PENDING_APPROVAL", approvalDeadline: new Date(Date.parse(at(when - 14 * MIN)) - 180 * MIN).toISOString(), approvalTooLate: false, targets: timed("PENDING_APPROVAL") };
    case "closing":
      // Past the 3h approval cutoff but still at Swello (e.g. saved near the
      // 3h minimum lead): too late to approve, the sweep takes it off soon.
      return { ...base, status: "PENDING_APPROVAL", approvalDeadline: at(-MIN), approvalTooLate: true, targets: timed("PENDING_APPROVAL") };
    case "too-late":
      return { ...base, status: "PENDING_APPROVAL", approvalDeadline: null, approvalTooLate: true, targets: [target("INSTAGRAM", "ripple.ig", { status: "PENDING_APPROVAL" }), target("TIKTOK", "ripple.tt", { status: "PENDING_APPROVAL" })] };
    case "at-swello":
      return { ...base, status: "SCHEDULED", creatorRequireApproval: false, targets: timed("SCHEDULED") };
    case "refused":
      return { ...base, status: "FAILED", creatorRequireApproval: false, targets: [target("INSTAGRAM", "ripple.ig", { status: "FAILED" }), target("TIKTOK", "ripple.tt", { status: "FAILED" })] };
    default:
      throw new Error(`unknown held-boosted state: ${state}`);
  }
}
