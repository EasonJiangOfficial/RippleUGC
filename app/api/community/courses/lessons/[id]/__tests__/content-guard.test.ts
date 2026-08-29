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
  findOwnedOrgResourceIds: vi.fn(),
  prisma: {
    lesson: { update: vi.fn(), delete: vi.fn() },
    roadmapStepLesson: { findMany: vi.fn() },
    lessonOrgResource: { findMany: vi.fn(), deleteMany: vi.fn(), upsert: vi.fn() },
    $transaction: vi.fn((ops: unknown[]) => Promise.all(ops)),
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
// Only `findOwnedOrgResourceIds` (the ownership/IDOR check) is stubbed — the
// zod schema, the join-projection helper and the include fragment all run for
// real, same convention as the sibling roadmap-step route tests.
vi.mock("@/lib/org/resources", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/org/resources")>();
  return { ...actual, findOwnedOrgResourceIds: mocks.findOwnedOrgResourceIds };
});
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

/** The lesson as currently stored. `_count.orgResources` defaults to 0 (no
 *  attachments) — matching what `findOwnedLesson`'s real query now selects. */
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
  mocks.requireOrgLeader.mockResolvedValue({ orgId: "org-1", error: null });
  // Tagged so tests can prove the lesson update and the org-resource join
  // reconcile land inside the SAME `$transaction` array (defect 2) rather than
  // as two separately-awaited writes.
  mocks.prisma.lesson.update.mockImplementation(({ data }: { data: unknown }) => {
    const p = Promise.resolve({ id: LESSON_ID, ...(data as object) }) as Promise<unknown> & {
      __isLessonUpdate?: boolean;
    };
    p.__isLessonUpdate = true;
    return p;
  });
  mocks.prisma.lesson.delete.mockResolvedValue({});
  mocks.prisma.roadmapStepLesson.findMany.mockResolvedValue([]);
  mocks.prisma.lessonOrgResource.findMany.mockResolvedValue([]);
  mocks.prisma.lessonOrgResource.deleteMany.mockResolvedValue({ count: 0 });
  mocks.prisma.lessonOrgResource.upsert.mockImplementation(
    ({ create }: { create: unknown }) => Promise.resolve(create),
  );
  mocks.prisma.$transaction.mockImplementation((ops: unknown[]) => Promise.all(ops));
  mocks.deleteStorageObject.mockResolvedValue(undefined);
  mocks.recomputeStepsForAllMembers.mockResolvedValue(0);
  mocks.findOwnedOrgResourceIds.mockResolvedValue([]);
});

describe("PATCH lesson — multi-format writes (formats are independent, not a switch)", () => {
  it("adds a PDF to a lesson that already has a video WITHOUT clearing the video", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4" }));

    const res = await PATCH(patchReq({ pdfPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000d.pdf" }), ctx());

    expect(res.status).toBe(200);
    const data = mocks.prisma.lesson.update.mock.calls[0][0].data;
    expect(data.pdfPath).toBe("community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000d.pdf");
    // The other formats are simply untouched — no implicit exclusivity.
    expect(data.videoPath).toBeUndefined();
    expect(data).not.toHaveProperty("contentType");
  });

  it("sets all three formats in one PATCH", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4" }));

    await PATCH(
      patchReq({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000009.mp4", pdfPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000d.pdf", textContent: "words" }),
      ctx(),
    );

    const data = mocks.prisma.lesson.update.mock.calls[0][0].data;
    expect(data).toMatchObject({
      videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000009.mp4",
      pdfPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000d.pdf",
      textContent: "words",
    });
  });

  it("normalises whitespace-only text to null so `hasText` can't be faked", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4" }));

    await PATCH(patchReq({ textContent: "   \n " }), ctx());

    expect(mocks.prisma.lesson.update.mock.calls[0][0].data.textContent).toBeNull();
  });

  it("ignores a deprecated `contentType` from a stale client instead of 400ing on it", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4" }));

    const res = await PATCH(patchReq({ contentType: "PDF", title: "New title" }), ctx());

    expect(res.status).toBe(200);
    const data = mocks.prisma.lesson.update.mock.calls[0][0].data;
    expect(data.title).toBe("New title");
    expect(data).not.toHaveProperty("contentType");
  });

  it("400s a PATCH carrying ONLY the deprecated contentType (nothing left to update)", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4" }));

    const res = await PATCH(patchReq({ contentType: "PDF" }), ctx());

    expect(res.status).toBe(400);
    expect(mocks.prisma.lesson.update).not.toHaveBeenCalled();
  });
});

describe("PATCH lesson — D8 no-regression: content may never be reduced to nothing", () => {
  it("400s clearing the ONLY format a lesson has, and neither writes nor deletes the stored file", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4" }));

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
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4", pdfPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000d.pdf" }));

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

  // DEFECT 3 interaction: an attached Org Resources item now counts as
  // content, so the D8 gate must track it exactly like video/pdf/text.
  it("400s clearing the ONLY attached resource on a lesson with no video/pdf/text, and writes nothing", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ _count: { orgResources: 1 } }));

    const res = await PATCH(patchReq({ orgResourceIds: [] }), ctx());

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("lesson_would_be_empty");
    expect(mocks.prisma.lesson.update).not.toHaveBeenCalled();
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("ALLOWS clearing the attached resource when a video remains", async () => {
    mocks.findOwnedLesson.mockResolvedValue(
      stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4", _count: { orgResources: 1 } }),
    );

    const res = await PATCH(patchReq({ orgResourceIds: [] }), ctx());

    expect(res.status).toBe(200);
  });

  it("ALLOWS attaching a resource to an otherwise-empty lesson (adding content is never blocked)", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored());
    mocks.findOwnedOrgResourceIds.mockResolvedValue(["resA"]);

    const res = await PATCH(patchReq({ orgResourceIds: ["resA"] }), ctx());

    expect(res.status).toBe(200);
  });
});

describe("PATCH lesson — orgResourceIds ownership guard runs BEFORE any destructive side effect (defect 1)", () => {
  it("404s a cross-tenant/stale orgResourceIds id and deletes NOTHING, updates NOTHING — replacing a video", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000001.mp4" }));
    mocks.findOwnedOrgResourceIds.mockResolvedValue([]); // "resB" belongs to another org

    const res = await PATCH(
      patchReq({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000002.mp4", orgResourceIds: ["resB"] }),
      ctx(),
    );

    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe(
      "Every attached resource must belong to this organization.",
    );
    expect(mocks.findOwnedOrgResourceIds).toHaveBeenCalledWith("org-1", ["resB"]);
    expect(mocks.deleteStorageObject).not.toHaveBeenCalled();
    expect(mocks.prisma.lesson.update).not.toHaveBeenCalled();
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("same guard, same result when the replaced asset is a PDF instead of a video", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ pdfPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000003.pdf" }));
    mocks.findOwnedOrgResourceIds.mockResolvedValue([]);

    const res = await PATCH(
      patchReq({ pdfPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000004.pdf", orgResourceIds: ["resB"] }),
      ctx(),
    );

    expect(res.status).toBe(404);
    expect(mocks.deleteStorageObject).not.toHaveBeenCalled();
    expect(mocks.prisma.lesson.update).not.toHaveBeenCalled();
  });

  it("404s and destroys NOTHING even when BOTH video and pdf would have been replaced in one request", async () => {
    mocks.findOwnedLesson.mockResolvedValue(
      stored({
        videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000001.mp4",
        pdfPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000003.pdf",
      }),
    );
    mocks.findOwnedOrgResourceIds.mockResolvedValue([]);

    const res = await PATCH(
      patchReq({
        videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000002.mp4",
        pdfPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000004.pdf",
        orgResourceIds: ["resB"],
      }),
      ctx(),
    );

    expect(res.status).toBe(404);
    expect(mocks.deleteStorageObject).not.toHaveBeenCalled();
    expect(mocks.prisma.lesson.update).not.toHaveBeenCalled();
  });

  it("a STALE resource id (deleted from the library between picker load and save) is rejected identically", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000001.mp4" }));
    // Only "res-still-here" comes back owned — "res-deleted" is gone.
    mocks.findOwnedOrgResourceIds.mockResolvedValue(["res-still-here"]);

    const res = await PATCH(
      patchReq({
        videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000006.mp4",
        orgResourceIds: ["res-still-here", "res-deleted"],
      }),
      ctx(),
    );

    expect(res.status).toBe(404);
    expect(mocks.deleteStorageObject).not.toHaveBeenCalled();
  });

  it("ALLOWS the replace when every orgResourceIds entry IS owned, and deletes the old asset", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000001.mp4" }));
    mocks.findOwnedOrgResourceIds.mockResolvedValue(["resA"]);

    const res = await PATCH(
      patchReq({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000002.mp4", orgResourceIds: ["resA"] }),
      ctx(),
    );

    expect(res.status).toBe(200);
    expect(mocks.deleteStorageObject).toHaveBeenCalledWith("community-courses/org-1/lesson-1/00000000-0000-4000-8000-000000000001.mp4");
    expect(mocks.prisma.lesson.update).toHaveBeenCalled();
  });
});

describe("PATCH lesson — the scalar update and the org-resource reconcile are ONE atomic transaction (defect 2)", () => {
  it("folds the scalar update and the join reconcile into a SINGLE $transaction call", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4" }));
    mocks.findOwnedOrgResourceIds.mockResolvedValue(["resA", "resB"]);
    // There is now exactly ONE read of this table: the POST-commit fresh read
    // that builds the response body. The route no longer pre-reads the join
    // table to diff removals — "everything not in the requested set" is a
    // `notIn` predicate the database evaluates INSIDE the transaction, so a
    // join inserted between a pre-read and the commit can no longer survive a
    // full replace (2026-07-30, review B7).
    mocks.prisma.lessonOrgResource.findMany.mockResolvedValue([
      { sortOrder: 0, resource: { id: "resA", kind: "PDF", title: "A", url: null, storagePath: null, mimeType: null, filename: null } },
      { sortOrder: 1, resource: { id: "resB", kind: "PDF", title: "B", url: null, storagePath: null, mimeType: null, filename: null } },
    ]);

    const res = await PATCH(
      patchReq({ title: "Renamed", orgResourceIds: ["resA", "resB"] }),
      ctx(),
    );

    expect(res.status).toBe(200);
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    const ops = mocks.prisma.$transaction.mock.calls[0][0] as { __isLessonUpdate?: boolean }[];
    // lesson update + 1 deleteMany (everything but resA/resB) + 2 upserts
    expect(ops.length).toBe(4);
    expect(ops.some((op) => op.__isLessonUpdate)).toBe(true);
    expect(mocks.prisma.lessonOrgResource.deleteMany).toHaveBeenCalledWith({
      where: { lessonId: LESSON_ID, resourceId: { notIn: ["resA", "resB"] } },
    });
    expect(mocks.prisma.lessonOrgResource.upsert).toHaveBeenCalledWith({
      where: { lessonId_resourceId: { lessonId: LESSON_ID, resourceId: "resA" } },
      update: { sortOrder: 0 },
      create: { lessonId: LESSON_ID, resourceId: "resA", sortOrder: 0 },
    });
  });

  it("does not touch the join tables at all when this PATCH never sent orgResourceIds", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4" }));

    const res = await PATCH(patchReq({ title: "Just a rename" }), ctx());

    expect(res.status).toBe(200);
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    const ops = mocks.prisma.$transaction.mock.calls[0][0] as unknown[];
    expect(ops.length).toBe(1); // the lesson update alone
    expect(mocks.prisma.lessonOrgResource.findMany).not.toHaveBeenCalled();
  });

  it("the scalar update is NEVER awaited standalone — a rejected transaction leaves nothing separately committed", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4" }));
    mocks.findOwnedOrgResourceIds.mockResolvedValue(["resA"]);
    mocks.prisma.$transaction.mockRejectedValueOnce(
      new Error("db connection lost mid-transaction"),
    );

    const res = await PATCH(
      patchReq({ title: "committed", orgResourceIds: ["resA"] }),
      ctx(),
    );

    expect(res.status).toBe(500);
    // The reproduced bug: `prisma.lesson.update` resolved on its own, as a
    // bare top-level await, BEFORE a completely separate `$transaction` call
    // (buried inside `replaceLessonOrgResources`) rejected — so the rename
    // landed even though the overall PATCH reported failure. The fix composes
    // both writes into the SAME `$transaction` array; proving the lesson
    // update is an ELEMENT of that one call (not a second, independent write)
    // is what distinguishes the fixed shape from the old one.
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    const ops = mocks.prisma.$transaction.mock.calls[0][0] as { __isLessonUpdate?: boolean }[];
    expect(ops.some((op) => op.__isLessonUpdate)).toBe(true);
  });
});

describe("DELETE lesson — the step survives and its members are recomputed (D5/D6)", () => {
  it("captures the steps AND recomputes them BEFORE deleting, excluding the doomed lesson", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4" }));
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
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4" }));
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
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: "community-courses/org-1/lesson-1/00000000-0000-4000-8000-00000000000a.mp4" }));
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
