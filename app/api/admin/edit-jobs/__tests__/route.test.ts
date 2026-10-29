/**
 * GET /api/admin/edit-jobs — the read-only editing-lane list.
 *
 * What is worth pinning:
 *  1. The lane predicate (both arms), so a delivered row does not vanish.
 *  2. The status filters map onto the real ScheduledPost columns.
 *  3. `heldReason` comes from lib/posts/editor-hold.ts and is NOT restated —
 *     the raw editor-hold copy is asserted, so a local paraphrase goes red.
 *  4. The route exports NO mutating handler. It is a window, not an inbox.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { editorHoldReason } from "@/lib/posts/editor-hold";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

const postFindManyMock = vi.hoisted(() => vi.fn());
const postCountMock = vi.hoisted(() => vi.fn());
const rawQueryMock = vi.hoisted(() => vi.fn());
const namedIdsMock = vi.hoisted(() => vi.fn());
const userFindManyMock = vi.hoisted(() => vi.fn());
const requestFindManyMock = vi.hoisted(() => vi.fn());
const requestCountMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: (...args: unknown[]) => rawQueryMock(...args),
    editRequest: {
      findMany: (...args: unknown[]) => requestFindManyMock(...args),
      count: (...args: unknown[]) => requestCountMock(...args),
    },
    scheduledPost: {
      findMany: (...args: unknown[]) => postFindManyMock(...args),
      count: (...args: unknown[]) => postCountMock(...args),
    },
    user: { findMany: (...args: unknown[]) => userFindManyMock(...args) },
  },
}));

import * as route from "@/app/api/admin/edit-jobs/route";

const { GET } = route;

function makeReq(query = ""): NextRequest {
  return new NextRequest(`http://localhost/api/admin/edit-jobs${query}`, {
    method: "GET",
  });
}

function namedQueries() {
  return rawQueryMock.mock.calls.map(([query]) => (query as { sql: string }).sql);
}

function row(over: Record<string, unknown> = {}) {
  return {
    id: "p1",
    description: "A post",
    scheduledAt: new Date("2026-08-20T10:00:00.000Z"),
    createdAt: new Date("2026-08-19T10:00:00.000Z"),
    creativePhase: "EDITING",
    editorState: "IN_PROGRESS",
    editedByUserId: "editor-1",
    editRevisionCount: 2,
    editNetMs: 5_400_000,
    editBreakCount: 1,
    editStartedAt: new Date("2026-08-19T11:00:00.000Z"),
    editDoneAt: null,
    editorDeliveredAt: null,
    videoId: "v-raw",
    editedVideoId: null,
    user: { name: "Casey", email: "casey@example.com" },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  postFindManyMock.mockResolvedValue([]);
  postCountMock.mockResolvedValue(0);
  namedIdsMock.mockImplementation(async () => (await postFindManyMock()).map((p: { id: string }) => ({ id: p.id })));
  rawQueryMock.mockImplementation(async (query: { sql: string }) =>
    query.sql.includes("COUNT(*)")
      ? [{ total: BigInt(await postCountMock()) }]
      : namedIdsMock(),
  );
  userFindManyMock.mockResolvedValue([]);
  requestFindManyMock.mockResolvedValue([]);
  requestCountMock.mockResolvedValue(0);
});

describe("GET /api/admin/edit-jobs", () => {
  it("shows a claimed public request linked to an untouched planner row, once", async () => {
    requestFindManyMock.mockResolvedValue([{
      id: "er_941344bfc1d897458c7dc61f", title: "Quadri edit", status: "CLAIMED",
      createdAt: new Date("2026-09-24T10:00:00Z"), claimedAt: new Date("2026-09-24T11:00:00Z"),
      deliveredAt: null, scheduledPostId: "cmuf61g940001gm0abn4egci5",
      scheduledPost: { description: "Planner text", scheduledAt: new Date("2026-09-25T10:00:00Z") },
      creator: { name: "Quadri", email: "quadri@example.com" },
      editor: { name: "Editor", email: "editor@example.com" },
      _count: { revisions: 0 },
    }]);
    requestCountMock.mockResolvedValue(1);
    postFindManyMock.mockResolvedValue([]);
    postCountMock.mockResolvedValue(0);

    const body = await (await GET(makeReq())).json();
    expect(body.total).toBe(1);
    expect(body.jobs).toEqual([expect.objectContaining({
      id: "er_941344bfc1d897458c7dc61f", editorState: "CLAIMED",
      creator: { name: "Quadri", email: "quadri@example.com" },
      editor: { name: "Editor", email: "editor@example.com" },
    })]);
    expect(namedQueries()[1]).toContain('SELECT p."id"');
  });

  it("keeps genuine named work beside a historical pool request, but removes a delivery mirror", async () => {
    const deliveredAt = new Date("2026-09-24T12:00:00Z");
    const history = { id: "er-old", status: "DELIVERED", editorUserId: "pool-editor", deliveredAt };
    postFindManyMock.mockResolvedValue([
      row({ id: "named", editClaimDueAt: new Date(), plannedEditRequests: [history] }),
      row({ id: "mirror", editorState: "DONE", editedByUserId: "pool-editor", editDoneAt: deliveredAt, editorDeliveredAt: deliveredAt, editClaimDueAt: null, editDeliveryDueAt: null, plannedEditRequests: [history] }),
    ]);
    postCountMock.mockResolvedValue(2);
    namedIdsMock.mockResolvedValue([{ id: "named" }]);
    postCountMock.mockResolvedValue(1);
    requestCountMock.mockResolvedValue(1);
    requestFindManyMock.mockResolvedValue([{
      id: "er-old", title: "Public edit", status: "DELIVERED", createdAt: new Date(), deliveredAt,
      editorUserId: "pool-editor", creator: null, editor: null,
      scheduledPost: { description: "Public edit", scheduledAt: new Date(), videoId: "raw", editedVideoId: "cut", editorDeliveredAt: deliveredAt, editedByUserId: "pool-editor" },
      _count: { revisions: 0 },
    }]);
    const body = await (await GET(makeReq())).json();
    expect(body.jobs.map((j: { id: string }) => j.id)).toEqual(expect.arrayContaining(["named", "er-old"]));
    expect(body.jobs.map((j: { id: string }) => j.id)).not.toContain("mirror");
    expect(body.total).toBe(2);
  });

  it("excludes a delivered batch sibling mirror from both count and list, including the delivered tab", async () => {
    const deliveredAt = new Date("2026-09-24T12:00:00Z");
    const sibling = row({
      id: "batch-output-2", creativePhase: "EDITING", editorState: "DONE",
      editClaimDueAt: null, editDeliveryDueAt: null,
      editedByUserId: "pool-editor", editDoneAt: deliveredAt,
      editorDeliveredAt: deliveredAt, plannedEditRequests: [],
      batchEditRequestId: "batch-request",
    });
    postFindManyMock.mockResolvedValue([sibling]);
    requestFindManyMock.mockResolvedValue([{
      id: "batch-request", title: "Three output edit", status: "DELIVERED",
      createdAt: deliveredAt, deliveredAt, editorUserId: "pool-editor",
      scheduledPost: null, creator: null, editor: null, _count: { revisions: 0 },
    }]);
    requestCountMock.mockResolvedValue(1);
    // The SQL layer excludes this sibling; the post fetch must receive no ID.
    namedIdsMock.mockResolvedValue([]);
    postCountMock.mockResolvedValue(0);

    for (const query of ["", "?status=DELIVERED"]) {
      const body = await (await GET(makeReq(query))).json();
      expect(body.total).toBe(1);
      expect(body.jobs.map((job: { id: string }) => job.id)).toEqual(["batch-request"]);
      const [countSql, listSql] = namedQueries().slice(-2);
      expect(countSql).toContain('delivered."id" = p."batchEditRequestId"');
      expect(listSql).toContain('delivered."id" = p."batchEditRequestId"');
      expect(countSql.slice(countSql.indexOf("WHERE")).trim())
        .toBe(listSql.slice(listSql.indexOf("WHERE"), listSql.indexOf("ORDER BY")).trim());
    }
  });

  it("retains a later named job on a row with batch history (the clock is the job)", async () => {
    const deliveredAt = new Date("2026-09-24T12:00:00Z");
    const laterNamed = row({
      id: "later-named", creativePhase: "EDITING", editorState: "IN_PROGRESS",
      editClaimDueAt: new Date("2026-09-25T12:00:00Z"),
      plannedEditRequests: [], batchEditRequestId: "batch-request",
      batchEditRequest: { id: "batch-request", status: "DELIVERED" },
    });
    namedIdsMock.mockResolvedValue([{ id: "later-named" }]);
    postFindManyMock.mockResolvedValue([laterNamed]);
    postCountMock.mockResolvedValue(1);
    const body = await (await GET(makeReq())).json();
    expect(body.jobs.map((job: { id: string }) => job.id)).toEqual(["later-named"]);
    expect(body.total).toBe(1);
    const [countSql] = namedQueries();
    // No Editing-column arm any more (owner, 2026-10-13): the SQL mirror is
    // the clocks, exactly like OUT_AT_EDITOR_WHERE.
    expect(countSql).not.toContain('p."creativePhase" = \'EDITING\'');
    expect(countSql).toContain('p."editClaimDueAt" IS NOT NULL');
    expect(countSql).toContain('p."editorState" <> \'NOT_STARTED\'');
  });

  it("uses the shared post hold for linked active and unaccepted delivered pool work", async () => {
    const deliveredAt = new Date("2026-09-24T12:00:00Z");
    requestFindManyMock.mockResolvedValue([
      { id: "er-live", title: "Open", status: "CLAIMED", createdAt: new Date(), deliveredAt: null, editorUserId: "ed", creator: null, editor: null,
        scheduledPost: { description: "Open", scheduledAt: new Date(), videoId: "raw", editedVideoId: null, editorDeliveredAt: null, editedByUserId: null }, _count: { revisions: 0 } },
      { id: "er-done", title: "Done", status: "DELIVERED", createdAt: new Date(), deliveredAt, editorUserId: "ed", creator: null, editor: null,
        scheduledPost: { description: "Done", scheduledAt: new Date(), videoId: "raw", editedVideoId: "cut", editorDeliveredAt: deliveredAt, editedByUserId: "ed" }, _count: { revisions: 0 } },
      { id: "er-cancel", title: "Cancel", status: "CANCELLED", createdAt: new Date(), deliveredAt: null, editorUserId: null, creator: null, editor: null,
        scheduledPost: { description: "Cancel", scheduledAt: new Date(), videoId: "raw", editedVideoId: "cut", editorDeliveredAt: null, editedByUserId: null }, _count: { revisions: 0 } },
      { id: "er-alone", title: "Alone", status: "CLAIMED", createdAt: new Date(), deliveredAt: null, editorUserId: "ed", creator: null, editor: null,
        scheduledPost: null, _count: { revisions: 0 } },
    ]);
    const body = await (await GET(makeReq())).json();
    const byId = Object.fromEntries(body.jobs.map((j: { id: string }) => [j.id, j]));
    // 2026-10-23 ruling: an included edit is not "paid", so the hold names "an edit".
    expect(byId["er-live"].heldReason).toContain("an edit for this post is still with Ripple editors");
    expect(byId["er-done"].heldReason).toContain("not been chosen yet");
    expect(byId["er-cancel"].heldReason).toBeNull();
    expect(byId["er-alone"].heldReason).toBeNull();
  });

  it("uses two SQL queries and one bounded ID fetch even with 20,000 older mirrors", async () => {
    // The database has filtered 20,000 mirrors and returns one genuine named
    // row. A JS scan would issue 101 post pages; this endpoint must not.
    namedIdsMock.mockResolvedValue([{ id: "older-named" }]);
    postFindManyMock.mockResolvedValue([row({ id: "older-named", editClaimDueAt: new Date(), plannedEditRequests: [] })]);
    postCountMock.mockResolvedValue(1);
    const body = await (await GET(makeReq())).json();
    expect(rawQueryMock).toHaveBeenCalledTimes(2);
    expect(postFindManyMock).toHaveBeenCalledTimes(1);
    expect(postFindManyMock.mock.calls[0][0].where).toEqual({ id: { in: ["older-named"] } });
    expect(namedQueries()[1]).toContain('LIMIT ?');
    expect(namedQueries()[0]).toContain('delivered."deliveredAt" = p."editDoneAt"');
    expect((rawQueryMock.mock.calls[1][0] as { values: unknown[] }).values).toEqual([200]);
    expect(body.total).toBe(1);
    expect(body.jobs.map((j: { id: string }) => j.id)).toEqual(["older-named"]);
    expect(body.truncated).toBe(false);
  });

  it("shows a cancelled public request beside real named work on its linked post", async () => {
    postFindManyMock.mockResolvedValue([row({
      id: "planner", editClaimDueAt: new Date(),
      plannedEditRequests: [{ id: "er-cancelled", status: "CANCELLED", editorUserId: null, deliveredAt: null }],
    })]);
    postCountMock.mockResolvedValue(1);
    requestFindManyMock.mockResolvedValue([{
      id: "er-cancelled", title: "Withdrawn public job", status: "CANCELLED",
      createdAt: new Date(), deliveredAt: null, editorUserId: null,
      scheduledPost: { description: "Planner", scheduledAt: new Date(), videoId: "raw", editedVideoId: null, editorDeliveredAt: null, editedByUserId: null },
      creator: { name: "Quadri", email: "quadri@example.com" }, editor: null,
      _count: { revisions: 0 },
    }]);
    requestCountMock.mockResolvedValue(1);
    const body = await (await GET(makeReq())).json();
    expect(body.total).toBe(2);
    expect(body.jobs.map((j: { id: string }) => j.id)).toEqual(expect.arrayContaining(["planner", "er-cancelled"]));
    expect(body.jobs.find((j: { id: string }) => j.id === "er-cancelled")).toEqual(expect.objectContaining({
      editorState: "CANCELLED", heldReason: null,
      creator: { name: "Quadri", email: "quadri@example.com" },
    }));
  });

  it("keeps cancelled requests truthful in All, but out of active tabs", async () => {
    requestFindManyMock.mockResolvedValue([{
      id: "cancelled", title: "Withdrawn", status: "CANCELLED",
      createdAt: new Date(), claimedAt: null, deliveredAt: null, scheduledPostId: null,
      scheduledPost: null, creator: null, editor: null, _count: { revisions: 0 },
    }]);
    const body = await (await GET(makeReq())).json();
    expect(body.jobs[0].editorState).toBe("CANCELLED");
    await GET(makeReq("?status=IN_PROGRESS"));
    expect(requestFindManyMock.mock.calls[1][0].where).toEqual({ status: "CLAIMED" });
  });

  it("maps waiting and delivered tabs to public request states", async () => {
    await GET(makeReq("?status=UNCLAIMED"));
    await GET(makeReq("?status=DELIVERED"));
    expect(requestFindManyMock.mock.calls[0][0].where).toEqual({ status: "AVAILABLE" });
    expect(requestCountMock.mock.calls[0][0].where).toEqual({ status: "AVAILABLE" });
    expect(requestFindManyMock.mock.calls[1][0].where).toEqual({ status: "DELIVERED" });
    expect(requestCountMock.mock.calls[1][0].where).toEqual({ status: "DELIVERED" });
  });
  it("refuses a non-admin with the requireAdmin response", async () => {
    const forbidden = new Response(null, { status: 403 });
    requireAdminMock.mockResolvedValue({ error: forbidden });

    const res = await GET(makeReq());

    expect(res.status).toBe(403);
    expect(rawQueryMock).not.toHaveBeenCalled();
  });

  it("the lane keeps BOTH arms — handed off, and touched by an editor", async () => {
    await GET(makeReq());

    const sql = namedQueries()[0];
    expect(sql).toContain('p."editClaimDueAt" IS NOT NULL');
    expect(sql).toContain('p."editDeliveryDueAt" IS NOT NULL');
    // The Editing column is a label, never a lane arm (2026-10-13).
    expect(sql).not.toContain('p."creativePhase" = \'EDITING\'');
    expect(sql).toContain('p."editorState" <> \'NOT_STARTED\'');
  });

  it("?status=UNCLAIMED narrows to a handed-off row nobody has started", async () => {
    await GET(makeReq("?status=UNCLAIMED"));

    const sql = namedQueries()[0];
    expect(sql).toContain('p."editClaimDueAt" IS NOT NULL');
    expect(sql).toContain('p."editorState" = \'NOT_STARTED\'');
  });

  it("?status=DELIVERED narrows to editorState DONE", async () => {
    await GET(makeReq("?status=DELIVERED"));

    expect(namedQueries()[0]).toContain('p."editorState" = \'DONE\'');
  });

  it("an unknown ?status is ignored rather than 400ing or filtering to nothing", async () => {
    await GET(makeReq("?status=BANANAS"));

    expect(namedQueries()[0]).toContain('p."editorState" <> \'NOT_STARTED\'');
  });

  it("a prototype key is not a status filter (?status=constructor)", async () => {
    await GET(makeReq("?status=constructor"));

    expect(namedQueries()[0]).toContain('p."editorState" <> \'NOT_STARTED\'');
  });

  it("counts with the SAME where as the list (the badge cannot disagree)", async () => {
    await GET(makeReq("?status=IN_PROGRESS"));

    const [countSql, listSql] = namedQueries();
    expect(countSql.slice(countSql.indexOf("WHERE")).trim()).toBe(listSql.slice(listSql.indexOf("WHERE"), listSql.indexOf("ORDER BY")).trim());
  });

  it("resolves the editor name through the bare editedByUserId column", async () => {
    postFindManyMock.mockResolvedValue([row()]);
    postCountMock.mockResolvedValue(1);
    userFindManyMock.mockResolvedValue([
      { id: "editor-1", name: "Sam", email: "sam@example.com" },
    ]);

    const body = await (await GET(makeReq())).json();

    expect(userFindManyMock).toHaveBeenCalledWith({
      where: { id: { in: ["editor-1"] } },
      select: { id: true, name: true, email: true },
    });
    expect(body.jobs[0].editor).toEqual({ name: "Sam", email: "sam@example.com" });
    expect(body.jobs[0].creator).toEqual({ name: "Casey", email: "casey@example.com" });
    expect(body.total).toBe(1);
    expect(body.truncated).toBe(false);
  });

  it("skips the editor lookup entirely when no row has an editor", async () => {
    postFindManyMock.mockResolvedValue([row({ editedByUserId: null })]);

    const body = await (await GET(makeReq())).json();

    expect(userFindManyMock).not.toHaveBeenCalled();
    expect(body.jobs[0].editor).toBeNull();
  });

  it("heldReason is editor-hold's own sentence, not a local paraphrase", async () => {
    const held = row({
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      videoId: "v-raw",
      editedVideoId: "v-cut",
    });
    postFindManyMock.mockResolvedValue([held]);

    const body = await (await GET(makeReq())).json();

    expect(body.jobs[0].heldReason).toBe(
      editorHoldReason({ creativePhase: "FEEDBACK", videoId: "v-raw", editedVideoId: "v-cut" }),
    );
    expect(body.jobs[0].heldReason).toContain("Use this video");
  });

  it("an accepted cut is not held (videoId === editedVideoId)", async () => {
    postFindManyMock.mockResolvedValue([
      row({
        creativePhase: "FEEDBACK",
        editorState: "DONE",
        videoId: "v-cut",
        editedVideoId: "v-cut",
      }),
    ]);

    const body = await (await GET(makeReq())).json();

    expect(body.jobs[0].heldReason).toBeNull();
  });

  it("reports truncation instead of lying about the lane size", async () => {
    postFindManyMock.mockResolvedValue([row()]);
    postCountMock.mockResolvedValue(999);

    const body = await (await GET(makeReq())).json();

    expect(body.truncated).toBe(true);
    expect(body.total).toBe(999);
  });

  it("exports NO mutating handler — read only, and never a publish gate", () => {
    for (const verb of ["POST", "PATCH", "PUT", "DELETE"]) {
      expect(verb in route).toBe(false);
    }
  });
});
