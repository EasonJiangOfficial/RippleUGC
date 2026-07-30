/**
 * PATCH /api/community/courses/lessons/[id] — the two ordering defects a
 * cross-model review (GPT-5.6, 2026-07-30) found in the "one atomic
 * `$transaction`" rewrite.
 *
 * B1 — THE DESTRUCTIVE STEP WAS OUTSIDE THE ATOMIC UNIT. The old video/PDF
 * object was deleted from S3 BEFORE the transaction ran. A PATCH that replaces
 * `old.mp4` with `new.mp4` and also reconciles attachments could delete
 * `old.mp4`, then have the transaction roll back (e.g. an attachment upsert
 * fails its FK because the resource was concurrently deleted). The route 500s,
 * the lesson row still points at `old.mp4` — and `old.mp4` is gone forever.
 * A destructive storage delete may only happen AFTER the transaction COMMITS.
 *
 * B7 — REMOVALS WERE DERIVED FROM A READ OUTSIDE THE TRANSACTION. The route
 * pre-read `lessonOrgResource` to compute which joins to drop, then deleted
 * exactly that snapshot inside the transaction. A link inserted between the
 * read and the transaction is in NEITHER set, so a "full replace" left an
 * attachment the leader never selected — and then echoed it back in the
 * response. Full replace must be expressed as a single set predicate
 * (`resourceId NOT IN <requested>`) evaluated by the DATABASE inside the
 * transaction, never as a client-side diff of a stale snapshot.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireOrgLeader: vi.fn(),
  findOwnedLesson: vi.fn(),
  recomputeStepsForAllMembers: vi.fn(),
  deleteStorageObject: vi.fn(),
  findOwnedOrgResourceIds: vi.fn(),
  /** Every observable side effect, in the order it happened. */
  order: [] as string[],
  prisma: {
    lesson: { update: vi.fn(), delete: vi.fn() },
    roadmapStepLesson: { findMany: vi.fn() },
    lessonOrgResource: { findMany: vi.fn(), deleteMany: vi.fn(), upsert: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/community/auth", () => ({ requireOrgLeader: mocks.requireOrgLeader }));
vi.mock("@/lib/storage", () => ({ deleteStorageObject: mocks.deleteStorageObject }));
vi.mock("@/lib/community/roadmap", () => ({
  recomputeStepsForAllMembers: mocks.recomputeStepsForAllMembers,
}));
vi.mock("@/lib/org/resources", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/org/resources")>();
  return { ...actual, findOwnedOrgResourceIds: mocks.findOwnedOrgResourceIds };
});
vi.mock("@/lib/community/courses", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/community/courses")>();
  return { ...actual, findOwnedLesson: mocks.findOwnedLesson };
});

import { PATCH } from "@/app/api/community/courses/lessons/[id]/route";

const LESSON_ID = "lesson-1";

function patchReq(body: unknown) {
  return new NextRequest(`http://localhost/api/community/courses/lessons/${LESSON_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
const ctx = () => ({ params: Promise.resolve({ id: LESSON_ID }) });

function stored(over: Record<string, unknown> = {}) {
  return {
    id: LESSON_ID,
    videoPath: null,
    pdfPath: null,
    textContent: null,
    _count: { orgResources: 0 },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.order.length = 0;
  mocks.requireOrgLeader.mockResolvedValue({ orgId: "org-1", error: null });
  mocks.prisma.lesson.update.mockImplementation(({ data }: { data: unknown }) =>
    Promise.resolve({ id: LESSON_ID, ...(data as object) }),
  );
  mocks.prisma.lessonOrgResource.findMany.mockResolvedValue([]);
  mocks.prisma.lessonOrgResource.deleteMany.mockResolvedValue({ count: 0 });
  mocks.prisma.lessonOrgResource.upsert.mockImplementation(
    ({ create }: { create: unknown }) => Promise.resolve(create),
  );
  mocks.prisma.$transaction.mockImplementation((ops: unknown[]) => {
    mocks.order.push("transaction");
    return Promise.all(ops);
  });
  mocks.deleteStorageObject.mockImplementation((p: string) => {
    mocks.order.push(`delete:${p}`);
    return Promise.resolve(undefined);
  });
  mocks.findOwnedOrgResourceIds.mockImplementation((_org: string, ids: string[]) =>
    Promise.resolve(ids),
  );
});

describe("B1 — the old file is destroyed only AFTER the write transaction commits", () => {
  it("does NOT delete the replaced video when the transaction rolls back", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "old.mp4" }));
    // The attachment upsert fails its FK — the resource was concurrently deleted
    // from the library between the ownership check and the write.
    mocks.prisma.$transaction.mockImplementation(() => {
      mocks.order.push("transaction");
      return Promise.reject(
        Object.assign(new Error("FK violation"), { code: "P2003" }),
      );
    });

    const res = await PATCH(
      patchReq({ videoPath: "new.mp4", orgResourceIds: ["r1"] }),
      ctx(),
    );
    expect(res.status).toBe(500);

    // The lesson row still says `old.mp4`. If we deleted it, that row now points
    // at bytes that no longer exist, permanently and unrecoverably.
    expect(mocks.deleteStorageObject).not.toHaveBeenCalled();
  });

  it("does NOT delete the replaced PDF when the transaction rolls back", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ pdfPath: "old.pdf" }));
    mocks.prisma.$transaction.mockImplementation(() => Promise.reject(new Error("boom")));

    expect((await PATCH(patchReq({ pdfPath: "new.pdf" }), ctx())).status).toBe(500);
    expect(mocks.deleteStorageObject).not.toHaveBeenCalled();
  });

  it("deletes the replaced video AFTER the transaction, on the happy path", async () => {
    mocks.findOwnedLesson.mockResolvedValue(
      stored({ videoPath: "old.mp4", pdfPath: "old.pdf" }),
    );

    const res = await PATCH(
      patchReq({ videoPath: "new.mp4", pdfPath: "new.pdf" }),
      ctx(),
    );
    expect(res.status).toBe(200);

    // Both old objects go, and both go strictly after the commit.
    expect(mocks.order[0]).toBe("transaction");
    expect(mocks.order.slice(1).sort()).toEqual(["delete:old.mp4", "delete:old.pdf"]);
  });

  it("still swallows a storage failure — a dead S3 must not fail a committed PATCH", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "old.mp4" }));
    mocks.deleteStorageObject.mockRejectedValue(new Error("S3 down"));

    const res = await PATCH(patchReq({ videoPath: "new.mp4" }), ctx());
    expect(res.status).toBe(200);
  });
});

describe("B7 — full replace is a set predicate the DB evaluates, not a stale diff", () => {
  it("removes a join inserted AFTER the route's own read of the join table", async () => {
    mocks.findOwnedLesson.mockResolvedValue(
      stored({ videoPath: "v.mp4", _count: { orgResources: 1 } }),
    );
    // Whatever the route reads up front is a snapshot; "r-sneaked-in" was
    // attached by a concurrent PATCH immediately afterwards, so it appears in
    // NEITHER the pre-read nor the requested set.
    mocks.prisma.lessonOrgResource.findMany.mockResolvedValue([]);

    await PATCH(patchReq({ orgResourceIds: ["r1"] }), ctx());

    // The delete must be expressed against the requested set, so the database
    // itself decides what "everything else" means at commit time.
    expect(mocks.prisma.lessonOrgResource.deleteMany).toHaveBeenCalledWith({
      where: { lessonId: LESSON_ID, resourceId: { notIn: ["r1"] } },
    });
  });

  it("clears every join when the requested set is empty", async () => {
    mocks.findOwnedLesson.mockResolvedValue(
      stored({ videoPath: "v.mp4", _count: { orgResources: 2 } }),
    );
    mocks.prisma.lessonOrgResource.findMany.mockResolvedValue([]);

    await PATCH(patchReq({ orgResourceIds: [] }), ctx());

    expect(mocks.prisma.lessonOrgResource.deleteMany).toHaveBeenCalledWith({
      where: { lessonId: LESSON_ID },
    });
  });

  it("touches no join at all when the PATCH does not mention attachments", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "v.mp4" }));
    await PATCH(patchReq({ title: "Renamed" }), ctx());
    expect(mocks.prisma.lessonOrgResource.deleteMany).not.toHaveBeenCalled();
    expect(mocks.prisma.lessonOrgResource.upsert).not.toHaveBeenCalled();
  });
});
