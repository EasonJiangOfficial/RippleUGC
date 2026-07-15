/**
 * Tests for PATCH /api/posts/[id]/irrelevant — the CREATOR-side Mark
 * Irrelevant toggle (the owner twin of the brand POST/DELETE route).
 *
 * Focus is OWNERSHIP authorization, group propagation through the locked
 * creator-scoped sweep, and the MONEY-SAFETY clear rules:
 *  - 401 unauthenticated, 400 invalid body, 404 unknown post, 404 not-owner
 *  - setting stamps markedIrrelevantAt + markedIrrelevantBy: "CREATOR" on
 *    still-null rows only (idempotent; a BRAND stamp is never overwritten)
 *  - the in-tx member sweep is scoped to the CREATOR's own posts
 *    (connectedAccount.userId), mirroring the brand helper's campaign scope
 *  - clearing is allowed ONLY for CREATOR marks; a BRAND mark or a legacy
 *    mark (null / old brand-side userId actor) returns 403 — a creator can
 *    never un-disown a video the brand disowned
 *  - the clear sweep re-applies the CREATOR-mark filter (defense in depth)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    // findMany backs the F4 TOCTOU re-check inside the locked sweep (reads the
    // members' STORED override under the row/group locks); findUnique +
    // updateMany back the ownership read and the sweep write.
    platformPost: { findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    unifiedVideoLink: { findMany: vi.fn(), findUnique: vi.fn() },
    // The locked membership re-resolution runs in a transaction whose tx
    // client is THIS same mock (the $transaction impl below passes it
    // through), so updateMany assertions see the in-tx writes.
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { PATCH } from "@/app/api/posts/[id]/irrelevant/route";

const USER_ID = "creator-1";

function params(id = "pp-1") {
  return { params: Promise.resolve({ id }) };
}
function req(body: unknown, id = "pp-1") {
  return new NextRequest(`http://localhost/api/posts/${id}/irrelevant`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function ownPost(over: Record<string, unknown> = {}) {
  return {
    id: "pp-1",
    markedIrrelevantAt: null,
    markedIrrelevantBy: null,
    connectedAccount: { userId: USER_ID },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getServerSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.prisma.platformPost.findUnique.mockResolvedValue(ownPost());
  mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 1 });
  // F4 in-tx re-check default: members are CLEAN under the lock, so the sweep
  // proceeds. Tests that simulate a concurrent brand write override this.
  mocks.prisma.platformPost.findMany.mockResolvedValue([
    { manualEarningsOverride: null, overrideSource: null },
  ]);
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => unknown) => fn(mocks.prisma),
  );
  mocks.prisma.$queryRaw.mockResolvedValue([{ id: "pp-1" }]);
  // Ungrouped by default — the in-tx re-read finds no UnifiedVideo link.
  mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue(null);
  mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([]);
});

describe("PATCH /api/posts/[id]/irrelevant — auth + validation", () => {
  it("returns 401 when unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await PATCH(req({ irrelevant: true }), params());
    expect(res.status).toBe(401);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 400 for a missing/invalid body", async () => {
    const res = await PATCH(req({}), params());
    expect(res.status).toBe(400);
    const res2 = await PATCH(req({ irrelevant: "yes" }), params());
    expect(res2.status).toBe(400);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the post does not exist", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(null);
    const res = await PATCH(req({ irrelevant: true }), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the post belongs to ANOTHER user (no IDOR)", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      ownPost({ connectedAccount: { userId: "someone-else" } }),
    );
    const res = await PATCH(req({ irrelevant: true }), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/posts/[id]/irrelevant — set (irrelevant: true)", () => {
  it("stamps markedIrrelevantAt + markedIrrelevantBy: 'CREATOR' on still-null rows only", async () => {
    const res = await PATCH(req({ irrelevant: true }), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, markedIrrelevant: true });

    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledTimes(1);
    const arg = mocks.prisma.platformPost.updateMany.mock.calls[0][0];
    // Idempotency + brand-stamp preservation: only unmarked rows are touched.
    expect(arg.where).toEqual({
      id: { in: ["pp-1"] },
      markedIrrelevantAt: null,
    });
    expect(arg.data.markedIrrelevantAt).toBeInstanceOf(Date);
    expect(arg.data.markedIrrelevantBy).toBe("CREATOR");
  });

  it("propagates the mark to EVERY post in the cross-platform group", async () => {
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue({
      unifiedVideoId: "uv-1",
    });
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPostId: "pp-1" },
      { platformPostId: "pp-2" },
    ]);
    mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 2 });

    const res = await PATCH(req({ irrelevant: true }), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.updatedRows).toBe(2);
    const arg = mocks.prisma.platformPost.updateMany.mock.calls[0][0];
    expect(arg.where.id).toEqual({ in: ["pp-1", "pp-2"] });
  });

  it("scopes the locked member sweep to the CREATOR's own posts", async () => {
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue({
      unifiedVideoId: "uv-1",
    });
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPostId: "pp-1" },
    ]);
    await PATCH(req({ irrelevant: true }), params());
    // The in-tx member re-read pins the OWNER — a corrupt cross-user group
    // can never let one creator flag another user's posts.
    const txWhere = mocks.prisma.unifiedVideoLink.findMany.mock.calls.at(-1)![0]
      .where;
    expect(txWhere).toMatchObject({
      unifiedVideoId: "uv-1",
      platformPost: { connectedAccount: { userId: USER_ID } },
    });
  });

  it("re-marking an already-marked group is an idempotent no-op (0 rows)", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      ownPost({
        markedIrrelevantAt: new Date("2026-06-01"),
        markedIrrelevantBy: "BRAND",
      }),
    );
    mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 0 });
    const res = await PATCH(req({ irrelevant: true }), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      markedIrrelevant: true,
      updatedRows: 0,
    });
  });
});

describe("PATCH /api/posts/[id]/irrelevant — brand-lock (SET direction)", () => {
  // Marking a video irrelevant zeroes its WHOLE group's pay, so a creator must
  // not mark-irrelevant a video whose group carries a brand-set override — the
  // same money-erasure the finances route blocks for the exclude verb.

  it("403s SET-irrelevant when a GROUP member carries a brand-set override — DB untouched", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      ownPost({
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
        manualEarningsOverride: null,
        overrideSource: null,
      }),
    );
    // My guard reads the group members' override state (platformPost shape).
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPost: { manualEarningsOverride: null, overrideSource: null } },
      { platformPost: { manualEarningsOverride: 42.5, overrideSource: "BRAND" } },
    ]);
    const res = await PATCH(req({ irrelevant: true }), params());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/your brand set this payout amount/i);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("403s SET-irrelevant on a STANDALONE post that itself carries a brand override", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      ownPost({ manualEarningsOverride: 42.5, overrideSource: "BRAND" }),
    );
    const res = await PATCH(req({ irrelevant: true }), params());
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
    // Ungrouped → no group query needed.
    expect(mocks.prisma.unifiedVideoLink.findMany).not.toHaveBeenCalled();
  });

  it("ALLOWS SET-irrelevant when the group has NO brand-locked member", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      ownPost({ unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
    );
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue({
      unifiedVideoId: "uv-1",
    });
    // Dual-shape rows satisfy BOTH my guard (platformPost) and the in-tx sweep
    // (platformPostId) — the mock backs both unifiedVideoLink.findMany calls.
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      {
        platformPostId: "pp-1",
        platformPost: { manualEarningsOverride: null, overrideSource: null },
      },
      {
        platformPostId: "pp-2",
        platformPost: { manualEarningsOverride: 15, overrideSource: "SELF" },
      },
    ]);
    mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 2 });
    const res = await PATCH(req({ irrelevant: true }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalled();
  });

  it("ALLOWS SET-irrelevant on an ungrouped video with a SELF override", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      ownPost({ manualEarningsOverride: 15, overrideSource: "SELF" }),
    );
    const res = await PATCH(req({ irrelevant: true }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalled();
  });

  it("403s SET-irrelevant when the UNDER-LOCK re-read finds a brand override the pre-read missed (F4 TOCTOU)", async () => {
    // Pre-read sees a CLEAN group; the brand override commits AFTER it but
    // BEFORE the locked sweep. The authoritative in-tx re-check (under the
    // same row/group FOR UPDATE locks) must still catch the lock and fail
    // closed — no row is marked, the brand's payout survives.
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      ownPost({ unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
    );
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue({
      unifiedVideoId: "uv-1",
    });
    // Dual-shape rows: the pre-read guard reads `.platformPost` (both CLEAN, so
    // the fast-path guard lets it through); the in-tx membership re-read reads
    // `.platformPostId`.
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      {
        platformPostId: "pp-1",
        platformPost: { manualEarningsOverride: null, overrideSource: null },
      },
      {
        platformPostId: "pp-2",
        platformPost: { manualEarningsOverride: null, overrideSource: null },
      },
    ]);
    // The concurrent brand write has landed by the time the locked re-read
    // runs: pp-2 now carries a BRAND override.
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      { manualEarningsOverride: null, overrideSource: null },
      { manualEarningsOverride: 42.5, overrideSource: "BRAND" },
    ]);

    const res = await PATCH(req({ irrelevant: true }), params());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(
      /your brand set this payout amount/i,
    );
    // Fail closed: the group-zeroing mark never hits the DB.
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/posts/[id]/irrelevant — clear (irrelevant: false)", () => {
  it("clears the creator's OWN mark on every group row", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      ownPost({
        markedIrrelevantAt: new Date("2026-06-01"),
        markedIrrelevantBy: "CREATOR",
      }),
    );
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue({
      unifiedVideoId: "uv-1",
    });
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPostId: "pp-1" },
      { platformPostId: "pp-2" },
    ]);
    mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 2 });

    const res = await PATCH(req({ irrelevant: false }), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, markedIrrelevant: false });
    // Defense in depth: even under the locks, ONLY CREATOR marks are cleared.
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1", "pp-2"] }, markedIrrelevantBy: "CREATOR" },
      data: { markedIrrelevantAt: null, markedIrrelevantBy: null },
    });
  });

  it("returns 403 for a BRAND mark (money safety) with a clear message", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      ownPost({
        markedIrrelevantAt: new Date("2026-06-01"),
        markedIrrelevantBy: "BRAND",
      }),
    );
    const res = await PATCH(req({ irrelevant: false }), params());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(
      "Your brand marked this video; ask them to undo it.",
    );
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 403 for a legacy mark with a NULL actor (treated as BRAND)", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      ownPost({
        markedIrrelevantAt: new Date("2026-06-01"),
        markedIrrelevantBy: null,
      }),
    );
    const res = await PATCH(req({ irrelevant: false }), params());
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 403 for a legacy mark stamped with a brand-side userId (treated as BRAND)", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(
      ownPost({
        markedIrrelevantAt: new Date("2026-06-01"),
        markedIrrelevantBy: "some-brand-user-id",
      }),
    );
    const res = await PATCH(req({ irrelevant: false }), params());
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("clearing an UNMARKED post is an idempotent no-op success", async () => {
    mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 0 });
    const res = await PATCH(req({ irrelevant: false }), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      markedIrrelevant: false,
      updatedRows: 0,
    });
  });
});
