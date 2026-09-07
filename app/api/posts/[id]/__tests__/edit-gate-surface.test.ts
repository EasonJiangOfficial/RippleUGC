/**
 * GET /api/posts/[id] — the AUTO-EDIT HOLD, on the surface the hold
 * notification links to.
 *
 * Owner, 2026-08-04: an auto-edited post stops at its scheduled time until the
 * edit is delivered, attached and approved. The creator-facing half of that is
 * `POST_HELD_EDIT_GATE`, whose `linkUrl` is `/posts/<id>` — so THIS payload is
 * where a creator who follows the notification finds out what is happening. A
 * page that cannot answer "why didn't this go out?" turns a deliberate hold back
 * into an apparent disappearance.
 *
 * What is pinned:
 *   1. The route SELECTS the linked editing requests through the gate module's
 *      own projection (a forgotten column reads as `undefined` and silently
 *      changes the verdict).
 *   2. The derived `editGate` object matches the pure evaluator exactly.
 *   3. It is `null` for an ordinary post — every post in the product today.
 *   4. The raw `plannedEditRequests` relation is NOT leaked into the payload:
 *      it is an internal marketplace record, and post-detail is an
 *      impersonation-readable surface.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const resolveActingUserIdMock = vi.fn();
const findFirstMock = vi.fn();

const store = vi.hoisted(() => ({
  posts: [] as any[],
  editRequests: [] as any[],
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
    scheduledPost: { findFirst: (args: any) => findFirstMock(args) },
    platformPost: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
    },
    unifiedVideo: { findFirst: vi.fn(async () => null) },
  },
}));

import { GET } from "@/app/api/posts/[id]/route";
import {
  EDIT_GATE,
  editGateSurface,
  type EditGateRequestInput,
} from "@/lib/posts/edit-gates";

/**
 * Emulate the route's `findFirst`, HONOURING the `plannedEditRequests` include
 * arguments. A route that stopped selecting the relation would hand the
 * evaluator an empty array here and every gate assertion below would flip —
 * which is exactly the regression this models.
 */
function installFindFirst() {
  findFirstMock.mockImplementation(async ({ where, include }: any) => {
    const post = store.posts.find(
      (p) => p.id === where.id && p.userId === where.userId,
    );
    if (!post) return null;

    const reqArgs = include?.plannedEditRequests;
    const plannedEditRequests = reqArgs
      ? store.editRequests
          .filter((r) => r.scheduledPostId === post.id)
          // Project through EXACTLY the columns the route asked for.
          .map((r) =>
            Object.fromEntries(
              Object.keys(reqArgs.select ?? {}).map((k) => [k, r[k]]),
            ),
          )
      : undefined;

    return {
      ...post,
      video: null,
      campaign: null,
      targets: [],
      logs: [],
      engagementSessions: [],
      approvalRecords: [],
      ...(plannedEditRequests ? { plannedEditRequests } : {}),
    };
  });
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = new NextRequest("http://localhost/api/posts/x");

const HOUR = 60 * 60 * 1000;

function seedPost(over: Record<string, unknown> = {}) {
  store.posts.push({
    id: "post-1",
    userId: "creator-1",
    description: "d",
    status: "SCHEDULED",
    videoId: "vid-1",
    // An hour in the past — the case the gates exist for.
    scheduledAt: new Date(Date.now() - HOUR),
    createdAt: new Date(),
    reviewDecidedVideoId: null,
    trendingFormatId: null,
    autoFeedbackOverride: null,
    reviewPublicId: null,
    reviewLinkExpiresAt: null,
    reviewLinkRevokedAt: null,
    ...over,
  });
}

function seedRequest(over: Partial<EditGateRequestInput> = {}) {
  store.editRequests.push({
    scheduledPostId: "post-1",
    autoEdit: true,
    status: "CLAIMED",
    // Deliberately present and deliberately NOT selected — proves the route's
    // projection is what reaches the evaluator, not the whole row.
    deliveredAssetPath: "edit-deliveries/secret/final.mp4",
    creditsCharged: 4,
    ...over,
  });
}

beforeEach(() => {
  store.posts.length = 0;
  store.editRequests.length = 0;
  findFirstMock.mockReset();
  installFindFirst();
  resolveActingUserIdMock.mockResolvedValue({
    actingUserId: "creator-1",
    error: null,
  });
});

async function get() {
  const res = await GET(req, ctx("post-1") as never);
  expect(res.status).toBe(200);
  return res.json();
}

describe("the route asks for the columns the gates read", () => {
  it("selects plannedEditRequests through the gate module's own projection", async () => {
    seedPost();
    await get();
    const args = findFirstMock.mock.calls[0][0];
    expect(args.include.plannedEditRequests.select).toEqual({
      autoEdit: true,
      status: true,
    });
  });
});

describe("editGate is derived, and matches the pure evaluator", () => {
  it("is null for an ordinary post — every post in the product today", async () => {
    seedPost();
    const body = await get();
    expect(body.editGate).toBeNull();
  });

  it("names the blocking gate for a held auto-edit post", async () => {
    seedPost();
    seedRequest({ status: "CLAIMED" });
    const body = await get();
    expect(body.editGate).not.toBeNull();
    expect(body.editGate.gate).toBe(EDIT_GATE.EDIT_DELIVERED);
    expect(body.editGate.held).toBe(true);
    expect(body.editGate.needsReschedule).toBe(false);
  });

  it("names EDIT_ATTACHED when the delivered cut is not on the row", async () => {
    seedPost({ videoId: null });
    seedRequest({ status: "DELIVERED" });
    const body = await get();
    expect(body.editGate.gate).toBe(EDIT_GATE.EDIT_ATTACHED);
  });

  it("asks for a new time once the gates clear on a stale post", async () => {
    seedPost({ reviewDecidedVideoId: "vid-1" });
    seedRequest({ status: "DELIVERED" });
    const body = await get();
    expect(body.editGate.gate).toBeNull();
    expect(body.editGate.needsReschedule).toBe(true);
  });

  it("agrees with `editGateSurface` computed independently on the same facts", async () => {
    // The route must not be a second implementation. Same inputs, same object.
    seedPost({ videoId: null });
    seedRequest({ status: "DELIVERED" });
    const body = await get();
    expect(body.editGate).toEqual(
      editGateSurface(
        {
          status: "SCHEDULED",
          videoId: null,
          scheduledAt: store.posts[0].scheduledAt,
          reviewDecidedVideoId: null,
        },
        [{ autoEdit: true, status: "DELIVERED" }],
      ),
    );
  });
});

describe("the raw marketplace relation never reaches the client", () => {
  it("strips plannedEditRequests from the payload", async () => {
    // Post-detail is an impersonation-readable surface, and the relation
    // carries delivery paths and credit amounts. Only the derived surface goes
    // out.
    seedPost();
    seedRequest({ status: "CLAIMED" });
    const body = await get();
    expect(body.plannedEditRequests).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("edit-deliveries/secret");
  });
});
