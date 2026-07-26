/**
 * D8 (lesson content) + D5 (delete must not strand a step) at the lesson CRUD
 * boundary.
 *
 * D8's shape matters as much as its existence. There are 24 EMPTY lessons in
 * production and one of the two courses is PUBLISHED, so "a lesson must have at
 * least one content type" cannot be a blanket invariant — enforcing it at create
 * time, or at publish time, would strand real rows and break a live course.
 * What IS enforced is the no-regression rule: a mutation may never take a lesson
 * that HAS content down to zero.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireOrgLeader: vi.fn(),
  findOwnedLesson: vi.fn(),
  recomputeStepsForAllMembers: vi.fn(),
  deleteStorageObject: vi.fn(),
  prisma: {
    lesson: { update: vi.fn(), delete: vi.fn() },
    roadmapStepLesson: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/community/auth", () => ({ requireOrgLeader: mocks.requireOrgLeader }));
vi.mock("@/lib/storage", () => ({ deleteStorageObject: mocks.deleteStorageObject }));
vi.mock("@/lib/community/roadmap", () => ({
  recomputeStepsForAllMembers: mocks.recomputeStepsForAllMembers,
}));
// `lessonHasContent` runs FOR REAL — it is the predicate under test.
vi.mock("@/lib/community/courses", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/community/courses")>();
  return { ...actual, findOwnedLesson: mocks.findOwnedLesson };
});

import { PATCH, DELETE } from "@/app/api/community/courses/lessons/[id]/route";

const LESSON_ID = "lesson-1";

function patchReq(body: unknown) {
  return new NextRequest(`http://localhost/api/community/courses/lessons/${LESSON_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
function deleteReq() {
  return new NextRequest(`http://localhost/api/community/courses/lessons/${LESSON_ID}`, {
    method: "DELETE",
  });
}
const ctx = () => ({ params: Promise.resolve({ id: LESSON_ID }) });

/** The lesson as currently stored. */
function stored(over: Record<string, unknown> = {}) {
  return { id: LESSON_ID, videoPath: null, pdfPath: null, textContent: null, ...over };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgLeader.mockResolvedValue({ orgId: "org-1", error: null });
  mocks.prisma.lesson.update.mockImplementation(({ data }: { data: unknown }) =>
    Promise.resolve({ id: LESSON_ID, ...(data as object) }),
  );
  mocks.prisma.lesson.delete.mockResolvedValue({});
  mocks.prisma.roadmapStepLesson.findMany.mockResolvedValue([]);
  mocks.deleteStorageObject.mockResolvedValue(undefined);
  mocks.recomputeStepsForAllMembers.mockResolvedValue(0);
});

describe("PATCH lesson — multi-format writes (formats are independent, not a switch)", () => {
  it("adds a PDF to a lesson that already has a video WITHOUT clearing the video", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "v.mp4" }));

    const res = await PATCH(patchReq({ pdfPath: "n.pdf" }), ctx());

    expect(res.status).toBe(200);
    const data = mocks.prisma.lesson.update.mock.calls[0][0].data;
    expect(data.pdfPath).toBe("n.pdf");
    // The other formats are simply untouched — no implicit exclusivity.
    expect(data.videoPath).toBeUndefined();
    expect(data).not.toHaveProperty("contentType");
  });

  it("sets all three formats in one PATCH", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "v.mp4" }));

    await PATCH(
      patchReq({ videoPath: "v2.mp4", pdfPath: "n.pdf", textContent: "words" }),
      ctx(),
    );

    const data = mocks.prisma.lesson.update.mock.calls[0][0].data;
    expect(data).toMatchObject({
      videoPath: "v2.mp4",
      pdfPath: "n.pdf",
      textContent: "words",
    });
  });

  it("normalises whitespace-only text to null so `hasText` can't be faked", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "v.mp4" }));

    await PATCH(patchReq({ textContent: "   \n " }), ctx());

    expect(mocks.prisma.lesson.update.mock.calls[0][0].data.textContent).toBeNull();
  });

  it("ignores a deprecated `contentType` from a stale client instead of 400ing on it", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "v.mp4" }));

    const res = await PATCH(patchReq({ contentType: "PDF", title: "New title" }), ctx());

    expect(res.status).toBe(200);
    const data = mocks.prisma.lesson.update.mock.calls[0][0].data;
    expect(data.title).toBe("New title");
    expect(data).not.toHaveProperty("contentType");
  });

  it("400s a PATCH carrying ONLY the deprecated contentType (nothing left to update)", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "v.mp4" }));

    const res = await PATCH(patchReq({ contentType: "PDF" }), ctx());

    expect(res.status).toBe(400);
    expect(mocks.prisma.lesson.update).not.toHaveBeenCalled();
  });
});

describe("PATCH lesson — D8 no-regression: content may never be reduced to nothing", () => {
  it("400s clearing the ONLY format a lesson has, and neither writes nor deletes the stored file", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "v.mp4" }));

    const res = await PATCH(patchReq({ videoPath: null }), ctx());

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("lesson_would_be_empty");
    expect(mocks.prisma.lesson.update).not.toHaveBeenCalled();
    // The emptiness check runs BEFORE the orphan cleanup, so a rejected PATCH
    // never destroys the file it was refusing to unlink.
    expect(mocks.deleteStorageObject).not.toHaveBeenCalled();
  });

  it("400s blanking the only text a lesson has", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ textContent: "the whole lesson" }));

    const res = await PATCH(patchReq({ textContent: "   " }), ctx());

    expect(res.status).toBe(400);
    expect(mocks.prisma.lesson.update).not.toHaveBeenCalled();
  });

  it("ALLOWS clearing one format while another remains", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "v.mp4", pdfPath: "n.pdf" }));

    const res = await PATCH(patchReq({ videoPath: null }), ctx());

    expect(res.status).toBe(200);
    expect(mocks.prisma.lesson.update).toHaveBeenCalled();
  });

  // The 24 production lessons that are already empty must keep working — a
  // blanket invariant would have made every edit to them fail.
  it("ALLOWS editing an ALREADY-EMPTY lesson (the 24 that exist in production are not stranded)", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored());

    const res = await PATCH(patchReq({ title: "Renamed but still empty" }), ctx());

    expect(res.status).toBe(200);
    expect(mocks.prisma.lesson.update).toHaveBeenCalled();
  });

  it("ALLOWS an empty lesson to stay empty while gaining a description", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored());

    expect((await PATCH(patchReq({ description: "coming soon" }), ctx())).status).toBe(200);
  });
});

describe("DELETE lesson — the step survives and its members are recomputed (D5/D6)", () => {
  it("captures the steps AND recomputes them BEFORE deleting, excluding the doomed lesson", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "v.mp4" }));
    mocks.prisma.roadmapStepLesson.findMany.mockResolvedValue([
      { stepId: "s1" },
      { stepId: "s2" },
      { stepId: "s1" }, // de-duplicated by the route
    ]);

    const res = await DELETE(deleteReq(), ctx());

    expect(res.status).toBe(200);
    // The lookup must precede the delete — the join rows CASCADE away with the
    // lesson, so afterwards there is no way to find the affected steps.
    const lookupOrder = mocks.prisma.roadmapStepLesson.findMany.mock.invocationCallOrder[0];
    const recomputeOrder = mocks.recomputeStepsForAllMembers.mock.invocationCallOrder[0];
    const deleteOrder = mocks.prisma.lesson.delete.mock.invocationCallOrder[0];
    expect(lookupOrder).toBeLessThan(recomputeOrder);
    // …and so must the RECOMPUTE. Running it after the delete leaves a window
    // where a throw loses the step ids forever and strands those members with
    // nothing to recover from; running it first means a failure aborts the whole
    // DELETE with nothing destroyed and the operation simply retryable.
    expect(recomputeOrder).toBeLessThan(deleteOrder);
    // The lesson is excluded from the required set so the recompute sees the
    // world as it WILL be, not as it still is.
    expect(mocks.recomputeStepsForAllMembers).toHaveBeenCalledWith(
      ["s1", "s2"],
      expect.any(Date),
      [LESSON_ID],
    );
  });

  it("destroys NOTHING when the pre-delete recompute fails, leaving the DELETE fully retryable", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "v.mp4" }));
    mocks.prisma.roadmapStepLesson.findMany.mockResolvedValue([{ stepId: "s1" }]);
    mocks.recomputeStepsForAllMembers.mockRejectedValue(new Error("db connection lost"));

    // The route's JSON error boundary turns the throw into a 500 rather than
    // rejecting — the point is what did NOT happen underneath it.
    const res = await DELETE(deleteReq(), ctx());
    expect(res.status).toBe(500);

    // Neither the row nor the storage objects are gone, so the leader simply
    // retries. Had the recompute run AFTER the delete, this same failure would
    // have left the lesson destroyed, the join rows cascaded away, and the
    // affected step ids unrecoverable — stranding those members permanently.
    expect(mocks.prisma.lesson.delete).not.toHaveBeenCalled();
    expect(mocks.deleteStorageObject).not.toHaveBeenCalled();
  });

  it("never deletes a roadmap step itself — only the lesson row", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "v.mp4" }));
    mocks.prisma.roadmapStepLesson.findMany.mockResolvedValue([{ stepId: "s1" }]);

    await DELETE(deleteReq(), ctx());

    expect(mocks.prisma.lesson.delete).toHaveBeenCalledWith({ where: { id: LESSON_ID } });
    // The route has no step-delete call at all; the step survives with one
    // fewer requirement, mirroring the SetNull semantics of the module link.
    expect(mocks.recomputeStepsForAllMembers).toHaveBeenCalledTimes(1);
  });

  it("recomputes with an empty list when no step required the lesson", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ textContent: "x" }));

    await DELETE(deleteReq(), ctx());

    expect(mocks.recomputeStepsForAllMembers).toHaveBeenCalledWith(
      [],
      expect.any(Date),
      [LESSON_ID],
    );
  });
});
