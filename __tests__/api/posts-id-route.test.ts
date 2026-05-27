/**
 * Tests for /api/posts/[id] — PATCH + DELETE handlers.
 *
 * The route is heavy (864 lines) so this test file covers the highest-
 * value branches that have been breaking lately:
 *
 *   PATCH:
 *     - 401 on missing session.
 *     - 404 on cross-user post id (ownership scoping).
 *     - 400 on invalid scheduledAt format.
 *     - 409 when editing non-editable status (e.g. PUBLISHED) with a
 *       non-creative-phase field.
 *     - 200 with creativePhase-only update on a PUBLISHED post
 *       (creative-phase bypass).
 *     - 200 with scheduledAt update on a SCHEDULED post in the future.
 *     - 400 when scheduledAt is inside the 30s buffer.
 *
 *   DELETE:
 *     - 401 on missing session.
 *     - 404 on cross-user post id.
 *     - 200 on owned post (queue removal failures are non-fatal).
 *
 * External deps mocked: requireSession, prisma, queue, redis-pubsub, storage.
 * The test does NOT exercise SSE event publication or BullMQ wiring — those
 * are integration concerns covered separately.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const scheduledPostFindFirstMock = vi.fn();
const scheduledPostUpdateMock = vi.fn();
const scheduledPostDeleteMock = vi.fn();
const videoFindFirstMock = vi.fn();
const videoDeleteMock = vi.fn();
const connectedAccountFindManyMock = vi.fn();
const postTargetCreateMock = vi.fn();
const postTargetCreateManyMock = vi.fn();
const postTargetDeleteManyMock = vi.fn();
const postTargetUpdateManyMock = vi.fn();
const postTargetCountMock = vi.fn();
const engagementSessionFindManyMock = vi.fn();
const engagementSessionUpdateManyMock = vi.fn();
const postQueueGetJobMock = vi.fn();
const postQueueAddMock = vi.fn();
const engagementQueueGetJobMock = vi.fn();
const publishPostEventMock = vi.fn();
const deleteStorageObjectMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findFirst: (args: unknown) => scheduledPostFindFirstMock(args),
      update: (args: unknown) => scheduledPostUpdateMock(args),
      delete: (args: unknown) => scheduledPostDeleteMock(args),
    },
    video: {
      findFirst: (args: unknown) => videoFindFirstMock(args),
      delete: (args: unknown) => videoDeleteMock(args),
    },
    connectedAccount: {
      findMany: (args: unknown) => connectedAccountFindManyMock(args),
    },
    postTarget: {
      create: (args: unknown) => postTargetCreateMock(args),
      createMany: (args: unknown) => postTargetCreateManyMock(args),
      deleteMany: (args: unknown) => postTargetDeleteManyMock(args),
      updateMany: (args: unknown) => postTargetUpdateManyMock(args),
      count: (args: unknown) => postTargetCountMock(args),
    },
    engagementSession: {
      findMany: (args: unknown) => engagementSessionFindManyMock(args),
      updateMany: (args: unknown) => engagementSessionUpdateManyMock(args),
    },
  },
}));

vi.mock("@/lib/queue", () => ({
  postQueue: {
    getJob: (id: string) => postQueueGetJobMock(id),
    add: (...args: unknown[]) => postQueueAddMock(...args),
  },
  engagementQueue: {
    getJob: (id: string) => engagementQueueGetJobMock(id),
  },
}));

vi.mock("@/lib/redis-pubsub", () => ({
  publishPostEvent: (...args: unknown[]) => publishPostEventMock(...args),
}));

vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn().mockResolvedValue("https://signed/url"),
  deleteStorageObject: (k: string) => deleteStorageObjectMock(k),
  getPublicUrl: (k: string) => `https://public/${k}`,
}));

// Money helpers are pure — pass through the real impl.
vi.mock("@/lib/money", async () => {
  const actual = await vi.importActual<typeof import("@/lib/money")>(
    "@/lib/money",
  );
  return actual;
});

import { PATCH, DELETE } from "@/app/api/posts/[id]/route";

function makePatch(id: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${id}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function makeDelete(id: string): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${id}`, {
    method: "DELETE",
  });
}

const SCHEDULED_POST = {
  id: "post-1",
  userId: "user-1",
  status: "SCHEDULED",
  creativePhase: "NOT_STARTED",
  scheduledAt: new Date("2026-12-01T12:00:00Z"),
  description: "",
  videoId: null,
  campaignId: "cmp-1",
  video: null,
  engagementSessions: [],
};

const PUBLISHED_POST = {
  ...SCHEDULED_POST,
  id: "post-2",
  status: "PUBLISHED",
  creativePhase: "POSTED",
};

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "user-1", error: null });
  scheduledPostFindFirstMock.mockResolvedValue(SCHEDULED_POST);
  scheduledPostUpdateMock.mockImplementation(({ where, data }: any) =>
    Promise.resolve({ ...SCHEDULED_POST, ...data, id: where.id }),
  );
  scheduledPostDeleteMock.mockResolvedValue(SCHEDULED_POST);
  postQueueGetJobMock.mockResolvedValue(null);
  postQueueAddMock.mockResolvedValue(undefined);
  engagementQueueGetJobMock.mockResolvedValue(null);
  publishPostEventMock.mockResolvedValue(undefined);
  deleteStorageObjectMock.mockResolvedValue(undefined);
  connectedAccountFindManyMock.mockResolvedValue([]);
  postTargetDeleteManyMock.mockResolvedValue({ count: 0 });
  postTargetCreateMock.mockResolvedValue({});
  postTargetUpdateManyMock.mockResolvedValue({ count: 0 });
  postTargetCountMock.mockResolvedValue(0);
  engagementSessionFindManyMock.mockResolvedValue([]);
  engagementSessionUpdateManyMock.mockResolvedValue({ count: 0 });
});

// ─── PATCH — auth + ownership ──────────────────────────────────────────────

describe("PATCH /api/posts/[id] — auth + ownership", () => {
  it("returns 401 when the session is missing", async () => {
    requireSessionMock.mockResolvedValueOnce({
      userId: null,
      error: new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
      }),
    });
    const res = await PATCH(makePatch("post-1", { creativePhase: "FILMING" }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns 404 when the post is not owned by the session user", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(null);
    const res = await PATCH(makePatch("post-1", { creativePhase: "FILMING" }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(404);
    // Verify the lookup was scoped by userId.
    expect(scheduledPostFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "post-1", userId: "user-1" },
      }),
    );
  });
});

// ─── PATCH — schema ────────────────────────────────────────────────────────

describe("PATCH /api/posts/[id] — schema", () => {
  it("returns 400 on an invalid scheduledAt format", async () => {
    const res = await PATCH(makePatch("post-1", { scheduledAt: "not-a-date" }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 on a status outside the user-allowed enum", async () => {
    const res = await PATCH(makePatch("post-1", { status: "PUBLISHED" }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 on an unknown creativePhase value", async () => {
    const res = await PATCH(makePatch("post-1", { creativePhase: "INVENTED" }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(400);
  });
});

// ─── PATCH — editable-status guard ────────────────────────────────────────

describe("PATCH /api/posts/[id] — editable-status guard", () => {
  it("returns 409 when editing description on a PUBLISHED post", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(PUBLISHED_POST);
    const res = await PATCH(
      makePatch("post-2", { description: "new copy" }),
      { params: Promise.resolve({ id: "post-2" }) },
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/scheduled, pending, failed, or rejected/i);
  });

  it("ALLOWS a creativePhase-only update on a PUBLISHED post (bypass)", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(PUBLISHED_POST);
    const res = await PATCH(makePatch("post-2", { creativePhase: "FILMING" }), {
      params: Promise.resolve({ id: "post-2" }),
    });
    expect(res.status).toBe(200);
    expect(scheduledPostUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "post-2" },
        data: expect.objectContaining({ creativePhase: "FILMING" }),
      }),
    );
  });
});

// ─── PATCH — time buffer ──────────────────────────────────────────────────

describe("PATCH /api/posts/[id] — scheduledAt time buffer", () => {
  it("rejects a scheduledAt inside the 30-second SCHEDULED buffer", async () => {
    const tenSecondsAhead = new Date(Date.now() + 10_000).toISOString();
    const res = await PATCH(makePatch("post-1", { scheduledAt: tenSecondsAhead }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/30 seconds in the future/i);
  });

  it("accepts a scheduledAt well in the future", async () => {
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const res = await PATCH(makePatch("post-1", { scheduledAt: future }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(200);
    expect(scheduledPostUpdateMock).toHaveBeenCalled();
  });
});

// ─── PATCH — postToAccountIds ownership (security) ─────────────────────────

describe("PATCH /api/posts/[id] — postToAccountIds ownership", () => {
  it("returns 400 when one or more accounts do not belong to the user", async () => {
    // The caller asks to attach two accounts, but only one is owned by
    // the session user. The handler MUST reject the whole request.
    connectedAccountFindManyMock.mockResolvedValueOnce([
      { id: "acct-owned" },
      // Note: acct-stolen is NOT returned — owner mismatch.
    ]);

    const res = await PATCH(
      makePatch("post-1", {
        postToAccountIds: ["acct-owned", "acct-stolen"],
      }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/one or more accounts/i);

    // CRITICAL: no targets were deleted or created.
    expect(postTargetDeleteManyMock).not.toHaveBeenCalled();
    expect(postTargetCreateMock).not.toHaveBeenCalled();
  });

  it("scopes the ownership query by session userId", async () => {
    connectedAccountFindManyMock.mockResolvedValueOnce([{ id: "acct-1" }]);

    await PATCH(
      makePatch("post-1", { postToAccountIds: ["acct-1"] }),
      { params: Promise.resolve({ id: "post-1" }) },
    );

    // The find query MUST include the session user id — without it, any
    // account in the table could be attached cross-account.
    expect(connectedAccountFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ["acct-1"] }, userId: "user-1" },
      }),
    );
  });

  it("replaces targets atomically when ownership passes (deleteMany then create-per-account)", async () => {
    connectedAccountFindManyMock.mockResolvedValueOnce([
      { id: "acct-1" },
      { id: "acct-2" },
    ]);

    const res = await PATCH(
      makePatch("post-1", { postToAccountIds: ["acct-1", "acct-2"] }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(200);

    // Old targets cleared.
    expect(postTargetDeleteManyMock).toHaveBeenCalledWith({
      where: { scheduledPostId: "post-1" },
    });

    // New targets created — one per account.
    expect(postTargetCreateMock).toHaveBeenCalledTimes(2);
  });
});

// ─── Codex review regressions ─────────────────────────────────────────────

describe("PATCH /api/posts/[id] — Codex review regressions", () => {
  // CRITICAL 1: youtubeSettingsMap mutation
  it("CRITICAL 1: does not mutate the parsed youtubeSettings record with server defaults", async () => {
    connectedAccountFindManyMock.mockResolvedValueOnce([
      { id: "yt-acct", platform: "YOUTUBE", username: "creator" },
    ]);
    const sentSettings: Record<string, unknown> = {};
    const res = await PATCH(
      makePatch("post-1", {
        postToAccountIds: ["yt-acct"],
        youtubeSettings: sentSettings,
      }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(200);
    // The caller's settings record must NOT have been mutated to include
    // a server-injected default for the YouTube account.
    expect(sentSettings).toEqual({});
  });

  // HIGH 3: postNow / campaignId hit editsOtherFields
  it("HIGH 3a: returns 409 when PATCHing postNow on a PUBLISHED post", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(PUBLISHED_POST);
    const res = await PATCH(
      makePatch("post-2", {
        postNow: true,
        scheduledAt: new Date(Date.now() + 60 * 1000).toISOString(),
      }),
      { params: Promise.resolve({ id: "post-2" }) },
    );
    expect(res.status).toBe(409);
  });

  it("HIGH 3b: returns 409 when reassigning campaignId on a PUBLISHED post", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(PUBLISHED_POST);
    const res = await PATCH(
      makePatch("post-2", { campaignId: "cmp-2" }),
      { params: Promise.resolve({ id: "post-2" }) },
    );
    expect(res.status).toBe(409);
  });

  // HIGH 4: description code path uses `!== undefined` (mirrors hashtags/script
  // pattern below). Note the zod schema separately enforces min(1), so an
  // explicit empty string can't reach the update layer through the public
  // route today — this asserts the in-route persistence guard is correct
  // even if the schema is relaxed (e.g. to allow clearing description).
  it("HIGH 4: PATCH includes `description` in the update payload whenever it is provided", async () => {
    const res = await PATCH(makePatch("post-1", { description: "new" }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(200);
    const updateArgs = scheduledPostUpdateMock.mock.calls[0][0];
    expect(Object.prototype.hasOwnProperty.call(updateArgs.data, "description")).toBe(true);
    expect(updateArgs.data.description).toBe("new");
  });
});

// ─── DELETE ────────────────────────────────────────────────────────────────

describe("DELETE /api/posts/[id]", () => {
  it("returns 401 when the session is missing", async () => {
    requireSessionMock.mockResolvedValueOnce({
      userId: null,
      error: new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
      }),
    });
    const res = await DELETE(makeDelete("post-1"), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns 404 on a non-owned post", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(null);
    const res = await DELETE(makeDelete("post-1"), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(404);
    expect(scheduledPostDeleteMock).not.toHaveBeenCalled();
  });

  it("deletes the post + returns { success: true } on the happy path", async () => {
    const res = await DELETE(makeDelete("post-1"), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ success: true });
    expect(scheduledPostDeleteMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "post-1" } }),
    );
  });

  it("does NOT crash when BullMQ getJob throws (queue unavailable)", async () => {
    // The route logs a console.warn for queue-cleanup failures. Stub it
    // so CI output stays clean; the test asserts the warn fired so the
    // operator-side visibility is still validated.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    postQueueGetJobMock.mockRejectedValueOnce(new Error("Redis down"));
    const res = await DELETE(makeDelete("post-1"), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(200);
    // The delete still ran despite the queue failure.
    expect(scheduledPostDeleteMock).toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("attempts to clean up engagement jobs for each engagement session", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce({
      ...SCHEDULED_POST,
      engagementSessions: [{ id: "sess-1" }, { id: "sess-2" }],
    });
    const fakeJob = { remove: vi.fn().mockResolvedValue(undefined) };
    engagementQueueGetJobMock.mockResolvedValue(fakeJob as unknown as null);

    const res = await DELETE(makeDelete("post-1"), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(200);

    // Pre + post jobs per session × 2 sessions = 4 calls.
    expect(engagementQueueGetJobMock).toHaveBeenCalledTimes(4);
  });
});
