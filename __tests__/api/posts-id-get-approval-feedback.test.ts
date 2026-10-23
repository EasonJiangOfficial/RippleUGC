/**
 * GET /api/posts/[id] — approval-feedback payload (Auto Feedback).
 *
 * Covers the creator-facing decision feedback added to the post GET:
 *   - the OWNER sees `rejectionReason` + `approvalDecision`
 *     ({ status, decidedByName, decidedAt }) for a rejected post;
 *   - the raw `approvalRecords` relation is NOT leaked (mapped to the single
 *     `approvalDecision` object, latest decided record);
 *   - a NON-owner / foreign post still 404s (ownership is in the WHERE);
 *   - an undecided post has `approvalDecision: null` and a null reason.
 *
 * The prisma mock honors the route's actual `include.approvalRecords`
 * arguments (status filter, decidedAt desc, take 1) so a regression in the
 * include shape fails here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const resolveActingUserIdMock = vi.fn();
const findFirstMock = vi.fn();

const store = vi.hoisted(() => ({
  posts: [] as any[],
  approvalRecords: [] as any[],
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => resolveActingUserIdMock(),
}));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: vi.fn(), getJob: vi.fn() },
  engagementQueue: { getJob: vi.fn() },
  cancelWarmupJobs: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(async () => "https://signed.example/v.mp4"),
  deleteStorageObject: vi.fn(),
  getPublicUrl: vi.fn(() => "https://public.example/v.mp4"),
}));
vi.mock("@/lib/plan", () => ({ canCreatePost: vi.fn() }));
vi.mock("@/lib/approval/gate", () => ({ postNeedsApproval: vi.fn(() => false) }));
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn() }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findFirst: (args: any) => findFirstMock(args),
    },
    platformPost: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
    },
    unifiedVideo: { findFirst: vi.fn(async () => null) },
  },
}));

import { GET } from "@/app/api/posts/[id]/route";

/** Emulate the route's findFirst: ownership in the WHERE + the
 *  approvalRecords include args (status filter / orderBy / take). */
function installFindFirst() {
  findFirstMock.mockImplementation(async ({ where, include }: any) => {
    const post = store.posts.find(
      (p) => p.id === where.id && p.userId === where.userId,
    );
    if (!post) return null;

    const recordsArgs = include?.approvalRecords;
    let approvalRecords: any[] = [];
    if (recordsArgs) {
      const allowed: string[] = recordsArgs.where?.status?.in ?? [];
      approvalRecords = store.approvalRecords
        .filter(
          (r) => r.scheduledPostId === post.id && allowed.includes(r.status),
        )
        .sort(
          (a, b) =>
            new Date(b.decidedAt ?? 0).getTime() -
            new Date(a.decidedAt ?? 0).getTime(),
        )
        .slice(0, recordsArgs.take ?? undefined)
        .map((r) => ({
          status: r.status,
          decidedByName: r.decidedByName,
          decidedAt: r.decidedAt,
        }));
    }

    return {
      ...post,
      video: null,
      campaign: null,
      targets: [],
      logs: [],
      engagementSessions: [],
      approvalRecords,
    };
  });
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = new NextRequest("http://localhost/api/posts/x");

beforeEach(() => {
  store.posts.length = 0;
  store.approvalRecords.length = 0;
  findFirstMock.mockReset();
  installFindFirst();
  resolveActingUserIdMock.mockResolvedValue({
    actingUserId: "creator-1",
    error: null,
  });
});

describe("GET /api/posts/[id] — approval feedback payload", () => {
  it("owner sees rejectionReason + approvalDecision (who/when), raw records not leaked", async () => {
    store.posts.push({
      id: "post-1",
      userId: "creator-1",
      status: "REJECTED",
      rejectionReason: "Too dark — please re-shoot",
      scheduledAt: new Date("2026-06-05T10:00:00Z"),
      createdAt: new Date("2026-06-01T10:00:00Z"),
      description: "cap",
    });
    store.approvalRecords.push(
      {
        scheduledPostId: "post-1",
        status: "PENDING", // a stale pending row must never surface
        decidedByName: null,
        decidedAt: null,
      },
      {
        scheduledPostId: "post-1",
        status: "REJECTED",
        decidedByName: "Acme Brand",
        decidedAt: new Date("2026-06-04T12:00:00Z").toISOString(),
      },
    );

    const res = await GET(req, ctx("post-1"));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.rejectionReason).toBe("Too dark — please re-shoot");
    expect(body.approvalDecision).toEqual({
      status: "REJECTED",
      decidedByName: "Acme Brand",
      decidedAt: "2026-06-04T12:00:00.000Z",
    });
    // The raw relation array is mapped away, never serialized.
    expect(body.approvalRecords).toBeUndefined();
  });

  it("picks the LATEST decided record when multiple cycles exist", async () => {
    store.posts.push({
      id: "post-2",
      userId: "creator-1",
      status: "REJECTED",
      rejectionReason: "new feedback",
      scheduledAt: new Date(),
      createdAt: new Date(),
      description: "",
    });
    store.approvalRecords.push(
      {
        scheduledPostId: "post-2",
        status: "APPROVED",
        decidedByName: "Old Approver",
        decidedAt: new Date("2026-05-01T00:00:00Z").toISOString(),
      },
      {
        scheduledPostId: "post-2",
        status: "REJECTED",
        decidedByName: "New Rejector",
        decidedAt: new Date("2026-06-01T00:00:00Z").toISOString(),
      },
    );

    const res = await GET(req, ctx("post-2"));
    const body = await res.json();
    expect(body.approvalDecision.decidedByName).toBe("New Rejector");
    expect(body.approvalDecision.status).toBe("REJECTED");
  });

  it("undecided post → approvalDecision null, reason null", async () => {
    store.posts.push({
      id: "post-3",
      userId: "creator-1",
      status: "PENDING_APPROVAL",
      rejectionReason: null,
      scheduledAt: new Date(),
      createdAt: new Date(),
      description: "",
    });
    store.approvalRecords.push({
      scheduledPostId: "post-3",
      status: "PENDING",
      decidedByName: null,
      decidedAt: null,
    });

    const res = await GET(req, ctx("post-3"));
    const body = await res.json();
    expect(body.approvalDecision).toBeNull();
    expect(body.rejectionReason).toBeNull();
  });

  it("NON-owner / foreign post → 404 (ownership scoped in the WHERE)", async () => {
    store.posts.push({
      id: "post-4",
      userId: "someone-else",
      status: "REJECTED",
      rejectionReason: "secret feedback",
      scheduledAt: new Date(),
      createdAt: new Date(),
      description: "",
    });

    const res = await GET(req, ctx("post-4"));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain("secret feedback");
  });

  // Regression test for the "Unexpected end of JSON input" schedule toast:
  // an uncaught throw from GET used to escape with no response body at all.
  // The route-wide JSON error boundary must turn it into a real envelope.
  it("returns 500 with { error: \"Internal server error\" } and logs server-side when a prisma call throws mid-handler", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    findFirstMock.mockRejectedValueOnce(new Error("connection reset by peer"));

    const res = await GET(req, ctx("post-1"));

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: "Internal server error" });
    expect(consoleErrorSpy).toHaveBeenCalled();

    consoleErrorSpy.mockRestore();
  });
});

describe("GET /api/posts/[id] — the send control learns a paid pool job is out", () => {
  // F3 (2026-10-13): the relation is stripped from the payload, so without
  // this flag the post page re-offered "Send clips" after a pool send and the
  // press 409'd "These clips are already with Ripple editors".
  it.each([
    ["an AVAILABLE planned request", { plannedEditRequests: [{ status: "AVAILABLE", autoEdit: false }] }, true],
    ["a CLAIMED batch request", { plannedEditRequests: [], batchEditRequest: { id: "b1", status: "CLAIMED" } }, true],
    ["only a DELIVERED request", { plannedEditRequests: [{ status: "DELIVERED", autoEdit: false }] }, false],
    ["no request", { plannedEditRequests: [] }, false],
  ])("openPaidEditRequest with %s", async (_label, rel, expected) => {
    store.posts.push({
      id: "post-pool", userId: "creator-1", status: "SCHEDULED",
      scheduledAt: new Date("2026-06-05T10:00:00Z"), createdAt: new Date("2026-06-01T10:00:00Z"),
      description: "cap", ...rel,
    });
    const res = await GET(req, ctx("post-pool"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.openPaidEditRequest).toBe(expected);
    expect(body.plannedEditRequests).toBeUndefined();
  });
});
