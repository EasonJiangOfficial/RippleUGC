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
  enqueueLessonTranscode: vi.fn(),
  /** Every observable side effect, in the order it happened. */
  order: [] as string[],
  prisma: {
    lesson: { update: vi.fn(), delete: vi.fn() },
    roadmapStepLesson: { findMany: vi.fn() },
    lessonOrgResource: { findMany: vi.fn(), deleteMany: vi.fn(), upsert: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/org/nav-feature-guard", () => ({
  // Wiring only: this suite is not about the Team-members visibility toggles,
  // and the real guard reads prisma. The gate itself is covered by
  // lib/org/__tests__/nav-feature-guard.test.ts.
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
  isNavFeatureVisible: vi.fn().mockResolvedValue(true),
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
// The route enqueues a lesson-video transcode when a NEW video is attached.
// Mocked so this file never constructs a real BullMQ Queue.
vi.mock("@/lib/queue", () => ({
  enqueueLessonTranscode: (...a: unknown[]) => mocks.enqueueLessonTranscode(...a),
}));

import { PATCH, DELETE } from "@/app/api/community/courses/lessons/[id]/route";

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
    // The course `kind` the route needs to pick its nav-feature key.
    module: { course: { kind: "COURSE" } },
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
  mocks.enqueueLessonTranscode.mockImplementation((data: { lessonId: string }) => {
    mocks.order.push(`enqueue:${data.lessonId}`);
    return Promise.resolve(true);
  });
});

describe("B1 — the old file is destroyed only AFTER the write transaction commits", () => {
  it("does NOT delete the replaced video when the transaction rolls back", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000005.mp4" }));
    // The attachment upsert fails its FK — the resource was concurrently deleted
    // from the library between the ownership check and the write.
    mocks.prisma.$transaction.mockImplementation(() => {
      mocks.order.push("transaction");
      return Promise.reject(
        Object.assign(new Error("FK violation"), { code: "P2003" }),
      );
    });

    const res = await PATCH(
      patchReq({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000006.mp4", orgResourceIds: ["r1"] }),
      ctx(),
    );
    expect(res.status).toBe(500);

    // The lesson row still says `old.mp4`. If we deleted it, that row now points
    // at bytes that no longer exist, permanently and unrecoverably.
    expect(mocks.deleteStorageObject).not.toHaveBeenCalled();
  });

  it("does NOT delete the replaced PDF when the transaction rolls back", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ pdfPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000007.pdf" }));
    mocks.prisma.$transaction.mockImplementation(() => Promise.reject(new Error("boom")));

    expect((await PATCH(patchReq({ pdfPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000008.pdf" }), ctx())).status).toBe(500);
    expect(mocks.deleteStorageObject).not.toHaveBeenCalled();
  });

  it("deletes the replaced video AFTER the transaction, on the happy path", async () => {
    mocks.findOwnedLesson.mockResolvedValue(
      stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000005.mp4", pdfPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000007.pdf" }),
    );

    const res = await PATCH(
      patchReq({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000006.mp4", pdfPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000008.pdf" }),
      ctx(),
    );
    expect(res.status).toBe(200);

    // Both old objects go, and both go strictly after the commit.
    //
    // UPDATED 2026-08-02 for lesson transcoding: replacing the video also
    // orphans that video's WEB RENDITION (`old.web.mp4`), so it is destroyed in
    // the same post-commit sweep. Leaving it behind would bill forever with
    // nothing referencing it. The enqueue of the NEW video's transcode also
    // happens here, and likewise only after the commit.
    expect(mocks.order[0]).toBe("transaction");
    expect(mocks.order.slice(1).sort()).toEqual([
      "delete:community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000005.mp4",
      "delete:community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000005.web.mp4",
      "delete:community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000007.pdf",
      `enqueue:${LESSON_ID}`,
    ]);
  });

  it("still swallows a storage failure — a dead S3 must not fail a committed PATCH", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000005.mp4" }));
    mocks.deleteStorageObject.mockRejectedValue(new Error("S3 down"));

    const res = await PATCH(patchReq({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000006.mp4" }), ctx());
    expect(res.status).toBe(200);
  });
});

describe("B7 — full replace is a set predicate the DB evaluates, not a stale diff", () => {
  it("removes a join inserted AFTER the route's own read of the join table", async () => {
    mocks.findOwnedLesson.mockResolvedValue(
      stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4", _count: { orgResources: 1 } }),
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
      stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4", _count: { orgResources: 2 } }),
    );
    mocks.prisma.lessonOrgResource.findMany.mockResolvedValue([]);

    await PATCH(patchReq({ orgResourceIds: [] }), ctx());

    expect(mocks.prisma.lessonOrgResource.deleteMany).toHaveBeenCalledWith({
      where: { lessonId: LESSON_ID },
    });
  });

  it("touches no join at all when the PATCH does not mention attachments", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4" }));
    await PATCH(patchReq({ title: "Renamed" }), ctx());
    expect(mocks.prisma.lessonOrgResource.deleteMany).not.toHaveBeenCalled();
    expect(mocks.prisma.lessonOrgResource.upsert).not.toHaveBeenCalled();
  });
});

/**
 * Lesson video transcoding (2026-08-02). This PATCH is the ONE hook: it is
 * where both upload paths (single presigned PUT and multipart complete) converge
 * to persist a finished `videoPath`, so it is where a transcode is enqueued and
 * where a superseded rendition is invalidated.
 */
describe("lesson transcoding · the enqueue hook and rendition invalidation", () => {
  it("enqueues a transcode for a newly attached video, keyed on the SOURCE object", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: null }));

    const res = await PATCH(patchReq({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000006.mp4" }), ctx());
    expect(res.status).toBe(200);
    expect(mocks.enqueueLessonTranscode).toHaveBeenCalledWith({
      lessonId: LESSON_ID,
      videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000006.mp4",
    });
  });

  it("marks the lesson PENDING and clears any previous rendition IN THE SAME WRITE as the video swap", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000005.mp4" }));

    await PATCH(patchReq({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000006.mp4" }), ctx());

    // Clearing the rendition atomically with the swap is what makes it
    // impossible for a student to be served the PREVIOUS video's footage.
    expect(mocks.prisma.lesson.update).toHaveBeenCalledWith({
      where: { id: LESSON_ID },
      data: expect.objectContaining({
        videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000006.mp4",
        videoRenditionPath: null,
        videoTranscodeStatus: "PENDING",
      }),
    });
  });

  it("does NOT re-enqueue when the SAME video path is re-sent (no double transcode)", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000c.mp4" }));

    await PATCH(patchReq({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000c.mp4", title: "Renamed" }), ctx());

    expect(mocks.enqueueLessonTranscode).not.toHaveBeenCalled();
    // …and it must not reset a completed transcode back to PENDING either.
    expect(mocks.prisma.lesson.update).toHaveBeenCalledWith({
      where: { id: LESSON_ID },
      data: expect.not.objectContaining({ videoTranscodeStatus: "PENDING" }),
    });
  });

  it("does not enqueue for a PATCH that never mentions the video", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4" }));
    await PATCH(patchReq({ title: "Renamed" }), ctx());
    expect(mocks.enqueueLessonTranscode).not.toHaveBeenCalled();
  });

  it("clears the transcode state (and does not enqueue) when the video is REMOVED", async () => {
    mocks.findOwnedLesson.mockResolvedValue(
      stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000005.mp4", textContent: "keeps the lesson non-empty" }),
    );

    const res = await PATCH(patchReq({ videoPath: null }), ctx());
    expect(res.status).toBe(200);
    expect(mocks.enqueueLessonTranscode).not.toHaveBeenCalled();
    expect(mocks.prisma.lesson.update).toHaveBeenCalledWith({
      where: { id: LESSON_ID },
      data: expect.objectContaining({
        videoPath: null,
        videoRenditionPath: null,
        videoTranscodeStatus: null,
      }),
    });
    // The removed video's rendition is destroyed alongside the video itself.
    expect(mocks.order).toContain("delete:community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000005.web.mp4");
  });

  it("does NOT enqueue when the write transaction rolled back", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: null }));
    mocks.prisma.$transaction.mockImplementation(() =>
      Promise.reject(new Error("boom")),
    );

    expect((await PATCH(patchReq({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000006.mp4" }), ctx())).status).toBe(
      500,
    );
    // The row still has no video; a job for it would find nothing to transcode.
    expect(mocks.enqueueLessonTranscode).not.toHaveBeenCalled();
  });

  it("a queue outage does not fail the leader's save (enqueue is fire-and-forget)", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: null }));
    mocks.enqueueLessonTranscode.mockResolvedValue(false);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const res = await PATCH(patchReq({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000006.mp4" }), ctx());
    expect(res.status).toBe(200);
    warn.mockRestore();
  });

  /* ── AN UNCONFIRMED ENQUEUE IS NOT AN INVISIBLE ONE ────────────────────
     `enqueueLessonTranscode` returns false when Redis never confirmed the
     job, and the DB cannot tell you that happened: a dropped enqueue and a
     queued-but-unpicked job leave the row at exactly the same PENDING. The
     route used to discard the boolean, so the only symptom was a lesson
     stuck at PENDING with nothing to correlate it to. */
  it("LOGS the lesson when the enqueue is not confirmed", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: null }));
    mocks.enqueueLessonTranscode.mockResolvedValue(false);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await PATCH(patchReq({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000006.mp4" }), ctx());

    const lines = warn.mock.calls.map((c) => c.join(" "));
    warn.mockRestore();
    expect(
      lines.some(
        (l) =>
          l.includes("lesson-transcode") &&
          l.includes(LESSON_ID) &&
          l.includes("community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000006.mp4"),
      ),
    ).toBe(true);
  });

  it("stays QUIET when the enqueue IS confirmed (the log is a signal, not noise)", async () => {
    // The counterpart that stops the assertion above from being satisfiable by
    // logging unconditionally.
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: null }));
    mocks.enqueueLessonTranscode.mockResolvedValue(true);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await PATCH(patchReq({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000006.mp4" }), ctx());

    const lines = warn.mock.calls.map((c) => c.join(" "));
    warn.mockRestore();
    expect(lines.some((l) => l.includes("lesson-transcode"))).toBe(false);
  });
});

describe("lesson DELETE · the rendition is reaped with the lesson", () => {
  it("deletes the video, its rendition, and the PDF", async () => {
    mocks.findOwnedLesson.mockResolvedValue(
      stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4", pdfPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000b.pdf" }),
    );
    mocks.prisma.roadmapStepLesson.findMany.mockResolvedValue([]);
    mocks.prisma.lesson.delete.mockResolvedValue({ id: LESSON_ID });

    const res = await DELETE(patchReq({}), ctx());
    expect(res.status).toBe(200);
    expect(mocks.deleteStorageObject).toHaveBeenCalledWith("community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4");
    expect(mocks.deleteStorageObject).toHaveBeenCalledWith("community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.web.mp4");
    expect(mocks.deleteStorageObject).toHaveBeenCalledWith("community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000b.pdf");
  });
});
