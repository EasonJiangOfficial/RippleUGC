/**
 * ⛔ DEFECT C — A FAILED STORAGE DELETE MUST NOT LEAVE A LIE ON SCREEN.
 *    (recorded defect, 2026-08-14)
 *
 * ═══ THE DIVERGENCE ════════════════════════════════════════════════════════
 * `DELETE /api/posts/[id]` neutralizes the row FIRST — the locked cancel gate
 * writes `status: CANCELLED, publishJobId: null` inside its transaction, on
 * purpose, so a worker cannot claim the post while we are doing external I/O
 * (route.ts ~4369). It then removes the BullMQ publish job, cancels the
 * reminder, revokes the review link, and only then deletes the storage object.
 *
 * If that storage call throws, the handler answers 502 "Could not delete the
 * video file from storage. Please try again." and stops. The row is still there
 * — CANCELLED, jobless, with its review link revoked and its queue job gone. It
 * will never publish again.
 *
 * The client reads a 502 as "nothing happened" and puts the row back untouched.
 * A client-side retry/refetch does NOT rescue this: `GET /api/posts` still
 * returns the row, and the planner groups on `creativePhase`, not `PostStatus`,
 * so the creator sees their post exactly where it was — alive and scheduled.
 * The server thinks it is cancelled. Nothing reconciles the two.
 *
 * ═══ THE FIX IS SERVER-SIDE, AND IT IS "TELL THE TRUTH" ════════════════════
 * Rolling the gate back is not available: the publish job has already been
 * removed from Redis, the reminder cancelled and the review token revoked, so a
 * row restored to SCHEDULED would be a post that says it will publish and
 * cannot. So the 502 states plainly what DID happen — the post is cancelled,
 * only the video file is left — and the same `publishPostEvent` the soft-cancel
 * path emits goes out, so anything listening learns the row's real status.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  prismaMock,
  deleteStorageObjectMock,
  publishPostEventMock,
  revokeReviewLinksMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  deleteStorageObjectMock: vi.fn(),
  publishPostEventMock: vi.fn(),
  revokeReviewLinksMock: vi.fn(),
  prismaMock: {
    scheduledPost: {
      // How many OTHER scheduled posts point at this post's video. The DELETE
      // handler counts it fresh before it may touch the Video row, because
      // `ScheduledPost.video` is `onDelete: Cascade` and deleting that row
      // takes every sibling post with it (publishing-07). These fixtures model
      // one post owning one video, so nothing else references it: 0.
      // A plain function, not `vi.fn()`, so `vi.clearAllMocks()` in beforeEach
      // cannot turn the answer into `undefined` — which would read as "no
      // sibling" and silently re-arm the cascade this guard exists to stop.
      count: async () => 0,
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    campaign: {
      findUnique: async () => null,
      findFirst: async () => null,
    },
    postTarget: { findMany: vi.fn() },
    video: { delete: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: vi.fn(), getJob: vi.fn(async () => null) },
  engagementQueue: { add: vi.fn(), getJob: vi.fn() },
  cancelWarmupJobs: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/va/warmup-reminder", () => ({
  cancelVaWarmupReminderJobs: vi.fn(),
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: publishPostEventMock }));
vi.mock("@/lib/review-link/token", () => ({
  revokeReviewLinksForVideo: revokeReviewLinksMock,
  buildReviewLinkUrl: (t: string) => `https://app.test/review/${t}`,
}));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(),
  deleteStorageObject: deleteStorageObjectMock,
  // The Video's own object now goes through `deleteVideoObject` (the original
  // PLUS the derived Instagram-compat sibling that no column stores). Routed
  // to the SAME spy, so every assertion below still sees the original's key.
  deleteVideoObject: deleteStorageObjectMock,
  getPublicUrl: vi.fn(),
}));
vi.mock("@/lib/plan", () => ({
  canCreatePost: vi.fn(async () => ({ allowed: true })),
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: () => "MAX",
}));
vi.mock("@/lib/ultra/snap-schedule", () => ({
  isVaGridManaged: vi.fn(() => false),
  rescheduleManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/messaging", () => ({
  notifyApprovalRequest: vi.fn(),
  handleApprovalDecision: vi.fn(),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@/lib/notification-service", () => ({
  notifyEditorsRevisionRequested: vi.fn(),
  notifyEditorsVideoHandedOff: vi.fn(),
  notifyVaVideoScheduled: vi.fn(),
  createNotification: vi.fn(),
}));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(), resolveAlert: vi.fn() }));
vi.mock("@/lib/sheets/handoff-writer", () => ({
  writeScheduledPostToHandoffSheet: vi.fn(),
}));
vi.mock("@/lib/ultra/pool", () => ({ voidPoolTaskForCancelledPost: vi.fn(async () => {}) }));

import { DELETE } from "@/app/api/posts/[id]/route";

const USER_ID = "user-1";
const POST_ID = "post-1";

type Row = Record<string, unknown> & {
  id: string;
  status: string;
  publishJobId: string | null;
};

let currentRow: Row;

/** A REAL post — a video, targets and a description, so the auto-shell
 *  soft-cancel branch cannot claim it and the hard-delete path runs. */
function realRow(over: Partial<Row> = {}): Row {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "Serum routine, take 3",
    videoId: "vid-1",
    creativePhase: "READY",
    publishTransport: null,
    publishJobId: "post-post-1-1000",
    scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    ...over,
  };
}

const params = Promise.resolve({ id: POST_ID });
const del = () =>
  DELETE(new NextRequest(`http://localhost/api/posts/${POST_ID}`, { method: "DELETE" }), {
    params,
  });

beforeEach(() => {
  vi.clearAllMocks();
  currentRow = realRow();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  prismaMock.scheduledPost.findFirst.mockImplementation(async () => ({
    ...currentRow,
    video: { id: "vid-1", storagePath: "users/user-1/vid-1.mp4" },
    engagementSessions: [],
    _count: { targets: 2 },
  }));
  prismaMock.scheduledPost.findUnique.mockImplementation(async () => ({ ...currentRow }));
  prismaMock.scheduledPost.update.mockImplementation(
    async (a: { data: Record<string, unknown> }) => {
      currentRow = { ...currentRow, ...a.data } as Row;
      return { ...currentRow };
    },
  );
  prismaMock.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.scheduledPost.delete.mockResolvedValue({});
  prismaMock.postTarget.findMany.mockResolvedValue([]);
  prismaMock.video.delete.mockResolvedValue({});
  prismaMock.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      $queryRaw: vi.fn(async () => []),
      scheduledPost: {
        findUnique: prismaMock.scheduledPost.findUnique,
        update: prismaMock.scheduledPost.update,
        updateMany: prismaMock.scheduledPost.updateMany,
      },
      campaign: {
        findUnique: async () => null,
        findFirst: async () => null,
      },
      postTarget: { findMany: prismaMock.postTarget.findMany },
    }),
  );
  deleteStorageObjectMock.mockResolvedValue(undefined);
  revokeReviewLinksMock.mockResolvedValue(undefined);
});

describe("⛔ a failed storage delete reports the state the server is actually in", () => {
  it("502 says the post was CANCELLED — not 'try again' over a row the server already killed", async () => {
    deleteStorageObjectMock.mockRejectedValue(new Error("supabase 503"));

    const res = await del();

    expect(res.status).toBe(502);
    // The server's real state: neutralized, jobless, not deletable-by-refresh.
    expect(currentRow.status).toBe("CANCELLED");
    expect(currentRow.publishJobId).toBeNull();
    expect(prismaMock.scheduledPost.delete).not.toHaveBeenCalled();

    const body = await res.json();
    expect(
      body.cancelled,
      "the 502 tells the creator nothing happened, while the server has already " +
        "cancelled the post and thrown away its publish job",
    ).toBe(true);
    expect(body.status).toBe("CANCELLED");
    expect(String(body.error).toLowerCase()).toContain("cancelled");

    // And anything listening on the post's channel is told the truth too.
    expect(publishPostEventMock).toHaveBeenCalledWith(POST_ID, { status: "CANCELLED" });
  });

  it("GUARDS THE GUARD — a successful storage delete still hard-deletes and answers 200", async () => {
    const res = await del();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(prismaMock.scheduledPost.delete).toHaveBeenCalledTimes(1);
    expect(prismaMock.video.delete).toHaveBeenCalledTimes(1);
  });
});
