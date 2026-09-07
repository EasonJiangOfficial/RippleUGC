import { OUT_AT_EDITOR_WHERE } from "@/lib/posts/editor-hold";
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
const userFindManyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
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
  userFindManyMock.mockResolvedValue([]);
});

describe("GET /api/admin/edit-jobs", () => {
  it("refuses a non-admin with the requireAdmin response", async () => {
    const forbidden = new Response(null, { status: 403 });
    requireAdminMock.mockResolvedValue({ error: forbidden });

    const res = await GET(makeReq());

    expect(res.status).toBe(403);
    expect(postFindManyMock).not.toHaveBeenCalled();
  });

  it("the lane keeps BOTH arms — handed off, and touched by an editor", async () => {
    await GET(makeReq());

    const where = (postFindManyMock.mock.calls[0][0] as { where: { OR: unknown[] } }).where;
    expect(where.OR).toEqual([
      OUT_AT_EDITOR_WHERE,
      { editorState: { not: "NOT_STARTED" } },
    ]);
  });

  it("?status=UNCLAIMED narrows to a handed-off row nobody has started", async () => {
    await GET(makeReq("?status=UNCLAIMED"));

    const where = postFindManyMock.mock.calls[0][0] as {
      where: { creativePhase?: string; editorState?: unknown; OR?: unknown; AND?: unknown };
    };
    expect(where.where.OR).toEqual(OUT_AT_EDITOR_WHERE.OR);
    expect(where.where.editorState).toBe("NOT_STARTED");
    // The lane still bounds the query — the filter narrows it, never replaces it.
    expect(where.where.OR).toBeDefined();
  });

  it("?status=DELIVERED narrows to editorState DONE", async () => {
    await GET(makeReq("?status=DELIVERED"));

    const where = (postFindManyMock.mock.calls[0][0] as { where: { editorState?: unknown } })
      .where;
    expect(where.editorState).toBe("DONE");
  });

  it("an unknown ?status is ignored rather than 400ing or filtering to nothing", async () => {
    await GET(makeReq("?status=BANANAS"));

    const where = (postFindManyMock.mock.calls[0][0] as { where: Record<string, unknown> })
      .where;
    expect(Object.keys(where)).toEqual(["OR"]);
  });

  it("a prototype key is not a status filter (?status=constructor)", async () => {
    await GET(makeReq("?status=constructor"));

    const where = (postFindManyMock.mock.calls[0][0] as { where: Record<string, unknown> })
      .where;
    expect(Object.keys(where)).toEqual(["OR"]);
  });

  it("counts with the SAME where as the list (the badge cannot disagree)", async () => {
    await GET(makeReq("?status=IN_PROGRESS"));

    const listWhere = (postFindManyMock.mock.calls[0][0] as { where: unknown }).where;
    const countWhere = (postCountMock.mock.calls[0][0] as { where: unknown }).where;
    expect(countWhere).toEqual(listWhere);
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
