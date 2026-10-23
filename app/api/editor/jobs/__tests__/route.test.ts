import { OUT_AT_EDITOR_WHERE } from "@/lib/posts/editor-hold";
/**
 * GET /api/editor/jobs — the ONE thing worth guarding here is the SCOPE.
 *
 * The editing surfaces already leaked once this week: every editor's admin room
 * became visible to every other editor for about an hour (#1462). This route
 * reads posts belonging to OTHER PEOPLE, so the test that matters is not what
 * it renders, it is the `where` clause it builds. If somebody later drops the
 * assignment bound or widens the second arm from "posts I worked" to "posts in
 * my org", this file fails.
 *
 * `resolveEditingState` is deliberately NOT mocked, for the same reason the
 * creator route's test does not mock it: the editor and the creator must never
 * file one job under two different names.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequireEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => mockRequireEditor(),
}));

const mockPostFindMany = vi.hoisted(() => vi.fn());
const mockRevisionFindMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: { findMany: (...a: unknown[]) => mockPostFindMany(...a) },
    postRevisionEvent: {
      findMany: (...a: unknown[]) => mockRevisionFindMany(...a),
    },
  },
}));

import { GET } from "../route";

const post = (over: Record<string, unknown> = {}) => ({
  id: "p1",
  description: "A post",
  scheduledAt: new Date("2026-09-01T10:00:00Z"),
  status: "SCHEDULED",
  creativePhase: "EDITING",
  videoId: "raw",
  editedVideoId: null,
  editorState: "NOT_STARTED",
  editRevisionCount: 0,
  editStartedAt: null,
  editorDeliveredAt: null,
  editDeliveryDueAt: null,
  user: { id: "c1", name: "Casey Reed", email: "casey@example.com", image: null },
  _count: { editAssets: 0 },
  editAssets: [],
  editBreaks: [],
  // The default fixture is a NAMED hand-off: since 2026-10-13 that is the
  // claim clock, not the Editing column. Another column is not handed off
  // unless the fixture says so.
  editClaimDueAt:
    over.creativePhase === undefined || over.creativePhase === "EDITING"
      ? new Date("2099-01-01T00:00:00Z")
      : null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireEditor.mockResolvedValue({
    userId: "e1",
    creatorUserIds: ["c1", "c2"],
    error: null,
  });
  mockPostFindMany.mockResolvedValue([]);
  mockRevisionFindMany.mockResolvedValue([]);
});

describe("GET /api/editor/jobs", () => {
  it("hands back the auth refusal untouched", async () => {
    const refusal = { status: 403 };
    mockRequireEditor.mockResolvedValue({ error: refusal });
    expect(await GET()).toBe(refusal);
    expect(mockPostFindMany).not.toHaveBeenCalled();
  });

  it("reads NOTHING when the editor has no assignments", async () => {
    mockRequireEditor.mockResolvedValue({
      userId: "e1",
      creatorUserIds: [],
      error: null,
    });
    const res = await GET();
    expect(await res.json()).toEqual({ rows: [] });
    // An unbounded `in: []` is the shape that turns "no clients" into "every
    // client", so the query must not run at all.
    expect(mockPostFindMany).not.toHaveBeenCalled();
  });

  it("bounds every row to the caller's own assigned creators", async () => {
    await GET();
    const where = mockPostFindMany.mock.calls[0][0].where;
    expect(where.userId).toEqual({ in: ["c1", "c2"] });
  });

  it("only admits a post outside EDITING when THIS editor worked it", async () => {
    await GET();
    const where = mockPostFindMany.mock.calls[0][0].where;
    expect(where.OR).toEqual([
      OUT_AT_EDITOR_WHERE,
      { editedByUserId: "e1" },
    ]);
  });

  it("projects the hand-off note on the job detail, inside the same assignment bound", async () => {
    mockPostFindMany.mockResolvedValue([
      post({ id: "p1", editorHandOffNote: "Warm colour grade", editedByUserId: "e1" }),
      post({ id: "p2", editedByUserId: "e1" }),
    ]);
    const res = await GET();
    const body = (await res.json()) as {
      rows: { id: string; detail: { handOffNote?: string | null } }[];
    };
    expect(body.rows.map((r) => r.detail.handOffNote)).toEqual(["Warm colour grade", null]);
    // Bound unchanged: only this editor's assigned creators are ever read.
    expect(mockPostFindMany.mock.calls[0][0].where.userId).toEqual({ in: ["c1", "c2"] });
  });

  it("hides the note from another editor assigned to the same creator", async () => {
    mockPostFindMany.mockResolvedValue([
      post({ id: "p1", editorHandOffNote: "Warm colour grade", editedByUserId: "e2" }),
      post({ id: "p2", editorHandOffNote: "Not named on this one", editedByUserId: null }),
    ]);
    const body = (await (await GET()).json()) as {
      rows: { detail: { handOffNote?: string | null } }[];
    };
    expect(body.rows.map((r) => r.detail.handOffNote)).toEqual([null, null]);
  });

  it("under a preview, keys the note on the previewed editor id", async () => {
    // requireEditor returns the PREVIEWED seat's id as userId.
    mockRequireEditor.mockResolvedValue({ userId: "e2", creatorUserIds: ["c1"], error: null });
    mockPostFindMany.mockResolvedValue([
      post({ id: "p1", editorHandOffNote: "For e2", editedByUserId: "e2" }),
      post({ id: "p2", editorHandOffNote: "For e1", editedByUserId: "e1" }),
    ]);
    const body = (await (await GET()).json()) as {
      rows: { detail: { handOffNote?: string | null } }[];
    };
    expect(body.rows.map((r) => r.detail.handOffNote)).toEqual(["For e2", null]);
  });

  it("an editor with no assignment to the creator never reads the post (no note)", async () => {
    mockRequireEditor.mockResolvedValue({ userId: "e9", creatorUserIds: [], error: null });
    expect(await (await GET()).json()).toEqual({ rows: [] });
    expect(mockPostFindMany).not.toHaveBeenCalled();
  });

  it("derives the state with the shared function, not a second vocabulary", async () => {
    mockPostFindMany.mockResolvedValue([
      post({ id: "working", editorState: "IN_PROGRESS" }),
      post({ id: "delivered", editedVideoId: "cut" }),
      // Never an editing job: phase moved on, no editor ever touched it.
      post({ id: "not-a-job", creativePhase: "POSTED", status: "PUBLISHED" }),
    ]);
    const res = await GET();
    const body = (await res.json()) as { rows: { id: string; state: string }[] };
    expect(body.rows.map((r) => [r.id, r.state])).toEqual([
      ["working", "EDITOR_WORKING"],
      ["delivered", "DELIVERED"],
    ]);
  });

  it("splits clips from refs and reports an open break as paused", async () => {
    mockPostFindMany.mockResolvedValue([
      post({
        editAssets: [{ kind: "VIDEO" }, { kind: "VIDEO" }, { kind: "IMAGE" }],
        editBreaks: [{ id: "b1" }],
      }),
    ]);
    const res = await GET();
    const body = (await res.json()) as {
      rows: { clipCount: number; refCount: number; paused: boolean; href: string }[];
    };
    expect(body.rows[0]).toMatchObject({
      clipCount: 2,
      refCount: 1,
      paused: true,
      href: "/editor/c1",
    });
  });

  it("names the creator, falling back to their email", async () => {
    mockPostFindMany.mockResolvedValue([
      post({ user: { id: "c1", name: "  ", email: "casey@example.com", image: null } }),
    ]);
    const res = await GET();
    const body = (await res.json()) as { rows: { counterpartName: string }[] };
    expect(body.rows[0].counterpartName).toBe("casey@example.com");
  });

  // Owner, 2026-10-16: "for the editors why cant they see the brand for each job".
  it("names the job's deal (brand) and its planner colour, null without one", async () => {
    mockPostFindMany.mockResolvedValue([
      post({ id: "p1", campaign: { id: "k1", name: " Higgsfield ", color: "#84cc16", brandId: null, brand: null } }),
      post({ id: "p2", campaign: null }),
    ]);
    const res = await GET();
    const body = (await res.json()) as { rows: { id: string; brandName: string | null; brandColor: string | null }[] };
    const byId = Object.fromEntries(body.rows.map((r) => [r.id, r]));
    expect(byId.p1).toMatchObject({ brandName: "Higgsfield", brandColor: "#84cc16" });
    expect(byId.p2).toMatchObject({ brandName: null, brandColor: null });
  });

  it("threads the latest revision note onto the job detail", async () => {
    mockPostFindMany.mockResolvedValue([
      post({ id: "p1", editorState: "NOT_STARTED", editRevisionCount: 1 }),
    ]);
    mockRevisionFindMany.mockResolvedValue([
      { scheduledPostId: "p1", note: "Recut the hook" },
      { scheduledPostId: "p1", note: "And shorten the intro" },
    ]);
    const res = await GET();
    const body = (await res.json()) as {
      rows: { detail: { latestRevisionNote?: string } }[];
    };
    expect(body.rows[0].detail.latestRevisionNote).toBe("And shorten the intro");
    expect(mockRevisionFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { scheduledPostId: { in: ["p1"] } },
      }),
    );
  });

  it("does not copy one job's revision note onto another job", async () => {
    mockPostFindMany.mockResolvedValue([
      post({ id: "p1" }),
      post({ id: "p2", user: { id: "c2", name: "Riley", email: "riley@example.com", image: null } }),
    ]);
    mockRevisionFindMany.mockResolvedValue([
      { scheduledPostId: "p1", note: "Only for p1" },
    ]);
    const res = await GET();
    const body = (await res.json()) as {
      rows: { id: string; detail: { latestRevisionNote?: string } }[];
    };
    expect(body.rows.find((r) => r.id === "p1")?.detail.latestRevisionNote).toBe(
      "Only for p1",
    );
    expect(
      body.rows.find((r) => r.id === "p2")?.detail.latestRevisionNote,
    ).toBeUndefined();
  });
});
