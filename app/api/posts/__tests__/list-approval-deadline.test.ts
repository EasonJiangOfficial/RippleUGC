/**
 * GET /api/posts serves `approvalDeadline` / `approvalTooLate` for every HELD
 * Boosted row (spec §2.7), computed by lib/swello/approval-deadline.ts from the
 * row's own Swello journal, so the planner row and the slideout never disagree.
 *
 * The journal is read in ONE batched query for the whole page (no N+1), and
 * not at all when no row is held.
 *
 * SIM-VS-LIVE: Prisma is mocked, so this proves the route's query shape and the
 * served fields, not Postgres.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    scheduledPost: { findMany: vi.fn(), count: vi.fn() },
    swelloOperation: { findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    trendingFormat: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: () => mocks.resolveActingUserId() }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (p: string) => `https://pub/${p}` }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: vi.fn() }, enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/plan", () => ({ canCreatePost: vi.fn(), incrementPostUsage: vi.fn(), EFFECTIVE_PLAN_SELECT: {}, effectivePlan: vi.fn(() => "FREE") }));
vi.mock("@/lib/ultra/snap-schedule", () => ({ createManagedUltraPost: vi.fn(), isVaGridManaged: vi.fn(() => false) }));
vi.mock("@/lib/ultra/dispatch-effects", () => ({ mintWarmupTasks: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/va/warmup-reminder", () => ({ scheduleVaWarmupRemindersForUltraPost: vi.fn() }));
vi.mock("@/lib/approval/gate", () => ({ postNeedsApproval: vi.fn() }));
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn() }));
vi.mock("@/lib/swello/target-schedule", () => ({ loadSwelloTargetDetails: vi.fn(async () => new Map()) }));

import { GET } from "@/app/api/posts/route";
import { loadSwelloTargetDetails } from "@/lib/swello/target-schedule";

const USER = "user-1";
const HOUR = 3_600_000;
const LEAD = 3 * HOUR;
const NOW = Date.now();

function row(id: string, over: Record<string, unknown> = {}) {
  return {
    id, userId: USER, campaignId: "camp-1", status: "PENDING_APPROVAL", creativePhase: "FILMING", sortOrder: 0,
    scheduledAt: new Date(NOW + 48 * HOUR), videoId: null, video: null, targets: [], plannedEditRequests: [],
    description: "d", trendingFormatId: null, autoFeedbackOverride: null, reviewPublicId: null, reviewLinkExpiresAt: null,
    reviewLinkRevokedAt: null, premiumRail: true, publishTransport: "SWELLO", ...over,
  };
}
function schedule(postId: string, over: Record<string, unknown> = {}) {
  return {
    id: `op-${postId}`, scheduledPostId: postId, action: "SCHEDULE", state: "RECEIPT_CONFIRMED", revision: 1, accountMappingId: "m-1",
    remoteContentId: `c-${postId}`, remotePostId: null, receiptObservedAt: null, receiptConfirmedAt: null, requestBody: null,
    remoteScheduledFor: null, ...over,
  };
}

const SWELLO_TIME = new Date(NOW + 30 * HOUR);
const SOON_TIME = new Date(NOW + 2 * HOUR); // its deadline (−3h) has already passed
const ROWS = [
  row("held-live"),
  row("held-refused"),
  row("held-past-deadline"),
  row("held-pending", { publishTransport: "SWELLO_PENDING" }),
  row("scheduled-boosted", { status: "SCHEDULED" }),
  row("held-normal", { premiumRail: false, publishTransport: null }),
];
const OPS = [
  schedule("held-live", { remoteScheduledFor: SWELLO_TIME }),
  schedule("held-refused", { state: "REFUSED", remoteContentId: null }),
  schedule("held-past-deadline", { remoteScheduledFor: SOON_TIME }),
];

let rows: ReturnType<typeof row>[];
beforeEach(() => {
  vi.clearAllMocks();
  rows = ROWS;
  mocks.resolveActingUserId.mockResolvedValue({ actingUserId: USER, sessionUserId: USER, scopeOrgId: null, impersonating: false, error: null });
  mocks.prisma.trendingFormat.findMany.mockResolvedValue([]);
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.findMany.mockResolvedValue([]);
  mocks.prisma.user.findUnique.mockResolvedValue({ reviewLinksDisabled: false });
  // Both legs of the window: everything is active, so the terminal leg is empty.
  mocks.prisma.scheduledPost.findMany.mockImplementation(async (args: { where: { creativePhase?: { in?: string[] } } }) => (args.where.creativePhase?.in ? [] : rows));
  mocks.prisma.scheduledPost.count.mockResolvedValue(rows.length);
  mocks.prisma.swelloOperation.findMany.mockImplementation(async (args: { where: { scheduledPostId: { in: string[] } } }) =>
    OPS.filter(op => args.where.scheduledPostId.in.includes(op.scheduledPostId)));
});

async function list() {
  const res = await GET(new NextRequest("http://localhost/api/posts"));
  expect(res.status).toBe(200);
  const body = (await res.json()) as Array<{ id: string; approvalDeadline?: string | null; approvalTooLate?: boolean }>;
  return new Map(body.map(p => [p.id, p]));
}

describe("GET /api/posts — the approval deadline of a held Boosted row", () => {
  it("is Swello's earliest time minus 3h, from the row's own journal", async () => {
    const byId = await list();
    expect(byId.get("held-live")).toMatchObject({ approvalDeadline: new Date(SWELLO_TIME.getTime() - LEAD).toISOString(), approvalTooLate: false });
  });

  it("is null and too late once nothing of the live revision is left at Swello", async () => {
    const byId = await list();
    expect(byId.get("held-refused")).toMatchObject({ approvalDeadline: null, approvalTooLate: true });
  });

  it("is too late once the deadline has passed, with the deadline still served", async () => {
    const byId = await list();
    expect(byId.get("held-past-deadline")).toMatchObject({ approvalDeadline: new Date(SOON_TIME.getTime() - LEAD).toISOString(), approvalTooLate: true });
  });

  it("a held post not sent yet assumes the earliest jitter, as the post GET does", async () => {
    const byId = await list();
    const scheduledAt = ROWS.find(r => r.id === "held-pending")!.scheduledAt.getTime();
    expect(byId.get("held-pending")).toMatchObject({ approvalDeadline: new Date(scheduledAt - HOUR - LEAD).toISOString(), approvalTooLate: false });
  });

  it("is absent on every row that is not a held Boosted post", async () => {
    const byId = await list();
    for (const id of ["scheduled-boosted", "held-normal"]) {
      expect(byId.get(id)).toBeDefined();
      expect(byId.get(id)).not.toHaveProperty("approvalDeadline");
      expect(byId.get(id)).not.toHaveProperty("approvalTooLate");
    }
  });

  it("reads the journal in ONE query for the whole page (no N+1), scoped to the held Boosted rows", async () => {
    await list();
    expect(mocks.prisma.swelloOperation.findMany).toHaveBeenCalledTimes(1);
    const args = mocks.prisma.swelloOperation.findMany.mock.calls[0]![0] as { where: { scheduledPostId: { in: string[] } } };
    expect(args.where.scheduledPostId.in.sort()).toEqual(["held-live", "held-past-deadline", "held-pending", "held-refused"]);
  });

  it("still one query with fifty held rows", async () => {
    rows = Array.from({ length: 50 }, (_, i) => row(`held-${i}`));
    const byId = await list();
    expect(mocks.prisma.swelloOperation.findMany).toHaveBeenCalledTimes(1);
    expect(byId.get("held-7")?.approvalDeadline).toEqual(expect.any(String));
  });

  it("makes no journal query when no row is held", async () => {
    rows = [row("scheduled-boosted", { status: "SCHEDULED" })];
    await list();
    expect(mocks.prisma.swelloOperation.findMany).not.toHaveBeenCalled();
  });
});

/**
 * 2026-11-16 audit, finding R5. After the list itself, the route reads formats,
 * the owner's review-link switch, the approval campaigns, Swello's times and
 * the held rows' journal. None needs another, and an open planner polls this
 * route every 15 s, so they must be ONE stage of round trips, not five.
 */
describe("GET /api/posts — the follow-up reads run together", () => {
  it("has all five in flight before any of them has answered", async () => {
    // One row that needs every read: a held Boosted post with a video, a deal
    // and a format.
    rows = [row("held-live", { videoId: "v-1", video: { id: "v-1", filename: "a.mp4", storagePath: "u/v-1.mp4", thumbnailPath: null }, trendingFormatId: "fmt-1" })];
    const answers: Array<() => void> = [];
    const held = <T,>(value: T) => () => new Promise<T>((resolve) => answers.push(() => resolve(value)));
    mocks.prisma.trendingFormat.findMany.mockImplementation(held([]));
    mocks.prisma.user.findUnique.mockImplementation(held({ reviewLinksDisabled: false }));
    mocks.prisma.campaign.findMany.mockImplementation(held([]));
    mocks.prisma.swelloOperation.findMany.mockImplementation(held([]));
    vi.mocked(loadSwelloTargetDetails).mockImplementation(held(new Map()) as never);
    try {
      const response = GET(new NextRequest("http://localhost/api/posts"));

      // Sequential awaits would leave four of these unstarted behind the first.
      await vi.waitFor(() => expect(answers).toHaveLength(5));
      answers.forEach((answer) => answer());

      expect((await response).status).toBe(200);
    } finally {
      vi.mocked(loadSwelloTargetDetails).mockImplementation(async () => new Map());
    }
  });
});
