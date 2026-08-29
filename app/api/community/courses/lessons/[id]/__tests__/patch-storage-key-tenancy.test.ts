/**
 * PATCH /api/community/courses/lessons/[id] — CROSS-TENANT STORAGE KEY.
 *
 * ── The vulnerability (found by an independent cross-model audit, 2026-08-28) ─
 * `videoPath` and `pdfPath` arrive on this route as free-form strings and were
 * written straight onto the lesson row. Every org shares ONE S3 bucket, and both
 * downstream primitives take an arbitrary key, so that single missing check was
 * two separate cross-tenant defects:
 *
 *   READ    `play/route.ts` calls `createSignedDownloadUrl(path)` on whatever
 *           the row holds. Point a lesson at another org's private object and
 *           every member of your own community can download it.
 *
 *   DELETE  This handler destroys the PREVIOUS path whenever the slot changes.
 *           PATCH `videoPath` to a victim's key, then PATCH again — the victim's
 *           object is gone. That half is UNRECOVERABLE.
 *
 * Neither needed special access: any community leader could do it.
 *
 * ── Why it survived a 98-agent audit ─────────────────────────────────────────
 * That audit named the pattern — "two doors to one write, only one door does the
 * work" — and still missed its worst instance, because it verified tenancy by
 * reading the AUTH HELPERS (which are genuinely tight) rather than asking
 * whether every WRITER calls the guard. `requireOrgLeader` + `findOwnedLesson`
 * both pass here: the caller really is a leader and really does own this lesson.
 * What they never constrained is the KEY the leader then names. Authorisation of
 * the actor is not authorisation of the operand.
 *
 * The guard was not missing from the codebase — `isLessonUploadPath` already
 * existed and the three multipart routes (sign/complete/abort) already called
 * it. PATCH was simply the fourth door onto the same write, and the one without
 * a lock. Hence the companion source guard,
 * `__tests__/security/storage-key-writers-guard.test.ts`, which fails when a
 * FIFTH door appears: this file pins the fix, that one pins the class.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireOrgLeader: vi.fn(),
  findOwnedLesson: vi.fn(),
  deleteStorageObject: vi.fn(),
  enqueueLessonTranscode: vi.fn(),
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
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
  isNavFeatureVisible: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/community/roadmap", () => ({
  recomputeStepsForAllMembers: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/community/courses", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/community/courses")>();
  return { ...actual, findOwnedLesson: mocks.findOwnedLesson };
});
vi.mock("@/lib/queue", () => ({
  enqueueLessonTranscode: (...a: unknown[]) => mocks.enqueueLessonTranscode(...a),
}));

import { PATCH, DELETE } from "@/app/api/community/courses/lessons/[id]/route";
import { lessonUploadKey } from "@/lib/community/lesson-upload-limits";

/** The attacker: a real leader of a real org, acting on a lesson they really own. */
const ATTACKER_ORG = "org-attacker";
const LESSON_ID = "lesson-1";
/** The victim: a different org, whose objects sit in the SAME bucket. */
const VICTIM_ORG = "org-victim";
const VICTIM_LESSON = "lesson-victim";

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";
const UUID_V = "99999999-9999-4999-8999-999999999999";

/** A key this leader IS entitled to — exactly what upload-url/multipart mint. */
const OWN_VIDEO = lessonUploadKey(ATTACKER_ORG, LESSON_ID, UUID_A, "mp4");
const OWN_PDF = lessonUploadKey(ATTACKER_ORG, LESSON_ID, UUID_B, "pdf");
/** The victim's private object. Same bucket, different org segment. */
const VICTIM_VIDEO = lessonUploadKey(VICTIM_ORG, VICTIM_LESSON, UUID_V, "mp4");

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
    textContent: "keeps the lesson non-empty",
    _count: { orgResources: 0 },
    module: { course: { kind: "COURSE" } },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgLeader.mockResolvedValue({ orgId: ATTACKER_ORG, userId: "u1", error: null });
  mocks.findOwnedLesson.mockResolvedValue(stored());
  mocks.prisma.lesson.update.mockImplementation(({ data }: { data: unknown }) =>
    Promise.resolve({ id: LESSON_ID, ...(data as object) }),
  );
  mocks.prisma.$transaction.mockImplementation((ops: unknown[]) => Promise.all(ops));
  mocks.deleteStorageObject.mockResolvedValue(undefined);
  mocks.enqueueLessonTranscode.mockResolvedValue(true);
  mocks.prisma.roadmapStepLesson.findMany.mockResolvedValue([]);
  mocks.prisma.lesson.delete.mockResolvedValue({ id: LESSON_ID });
});

describe("PATCH lesson — a leader may only ever name a key inside their own org's prefix", () => {
  /**
   * SHAPE ONE — the read hijack. The victim's key is written onto a lesson in
   * the attacker's own published course; `play` then signs it for every member.
   *
   * The assertion is deliberately on the WRITE, not only on the status: a 403
   * that still committed would be worse than useless.
   */
  it("rejects a videoPath in another org's prefix, and writes nothing", async () => {
    const res = await PATCH(patchReq({ videoPath: VICTIM_VIDEO }), ctx());

    expect(res.status).toBe(403);
    // The same body the multipart routes return, on purpose — a distinguishable
    // error is itself a signal an attacker can probe.
    expect(await res.json()).toEqual({ error: "Invalid upload path" });
    expect(mocks.prisma.lesson.update).not.toHaveBeenCalled();
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  /**
   * SHAPE TWO — the delete. This is the unrecoverable half, and it takes TWO
   * requests: the first parks the victim's key on the row, the second replaces
   * it and the post-commit sweep destroys the object the row used to name.
   *
   * Modelled here as the second request against a row that ALREADY holds the
   * victim's key, which is also the exact state a pre-fix exploit would have
   * left behind — so this asserts the fix holds even starting from a poisoned
   * row: the incoming key is rejected before the sweep can run at all.
   */
  it("never deletes an object outside the caller's org, even from a poisoned row", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: VICTIM_VIDEO }));

    const res = await PATCH(patchReq({ videoPath: OWN_VIDEO }), ctx());

    // The row is poisoned but the REQUEST is legitimate, so this one is allowed
    // to proceed — what must not happen is the destruction of the victim's
    // object as this route's idea of "the stale path".
    //
    // (Cleaning a poisoned row is a data question, not a code one; the read side
    // refuses to serve it either way — see play/route.ts.)
    expect(res.status).toBe(200);
    for (const call of mocks.deleteStorageObject.mock.calls) {
      expect(String(call[0]).startsWith(`community-courses/${VICTIM_ORG}/`)).toBe(false);
    }
  });

  it("rejects a pdfPath in another org's prefix", async () => {
    const res = await PATCH(
      patchReq({ pdfPath: lessonUploadKey(VICTIM_ORG, VICTIM_LESSON, UUID_V, "pdf") }),
      ctx(),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  /**
   * Same org, DIFFERENT lesson. Not cross-tenant, but still not this caller's
   * key to name — and it matters: attaching lesson B's video to lesson A means
   * a later replace on A deletes the object B is still serving. The prefix is
   * rebuilt from BOTH ids for exactly this reason.
   */
  it("rejects a key from another lesson in the caller's OWN org", async () => {
    const res = await PATCH(
      patchReq({ videoPath: lessonUploadKey(ATTACKER_ORG, "lesson-2", UUID_A, "mp4") }),
      ctx(),
    );
    expect(res.status).toBe(403);
  });

  /**
   * Traversal, after the prefix test passes. `isLessonUploadPath` pins the
   * remainder to exactly `<uuid>.<ext>`, so there is nothing left to climb with.
   */
  it.each([
    ["dot-segment escape", `community-courses/${ATTACKER_ORG}/${LESSON_ID}/../../${VICTIM_ORG}/x.mp4`],
    ["nested key", `community-courses/${ATTACKER_ORG}/${LESSON_ID}/sub/${UUID_A}.mp4`],
    ["empty object name", `community-courses/${ATTACKER_ORG}/${LESSON_ID}/`],
    ["prefix-collision org", `community-courses/${ATTACKER_ORG}-evil/${LESSON_ID}/${UUID_A}.mp4`],
    ["not a key at all", "../../etc/passwd"],
  ])("rejects %s", async (_label, path) => {
    const res = await PATCH(patchReq({ videoPath: path }), ctx());
    expect(res.status).toBe(403);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  /** The whole point of a guard is that the legitimate flow still works. */
  it("accepts the caller's own freshly minted video key", async () => {
    const res = await PATCH(patchReq({ videoPath: OWN_VIDEO }), ctx());
    expect(res.status).toBe(200);
    expect(mocks.prisma.lesson.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ videoPath: OWN_VIDEO }) }),
    );
    // …and the transcode hook still fires, i.e. the guard sits before the write
    // without displacing anything that follows it.
    expect(mocks.enqueueLessonTranscode).toHaveBeenCalledWith({
      lessonId: LESSON_ID,
      videoPath: OWN_VIDEO,
    });
  });

  it("accepts the caller's own PDF key alongside a video", async () => {
    const res = await PATCH(patchReq({ videoPath: OWN_VIDEO, pdfPath: OWN_PDF }), ctx());
    expect(res.status).toBe(200);
  });

  /**
   * `null` is NOT a path — it is "clear this slot", and it must keep working.
   * A guard that treats null as an invalid key would make a lesson's video
   * permanently un-removable. (Emptiness is a separate, already-tested gate;
   * the text content in `stored()` is what keeps this lesson non-empty.)
   */
  it("still accepts null — clearing a slot is not naming a key", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: OWN_VIDEO }));
    const res = await PATCH(patchReq({ videoPath: null }), ctx());
    expect(res.status).toBe(200);
  });

  /** A PATCH that never mentions a path is untouched by any of this. */
  it("still accepts a title-only edit", async () => {
    const res = await PATCH(patchReq({ title: "Renamed" }), ctx());
    expect(res.status).toBe(200);
  });

  /**
   * The DELETE handler destroys BOTH slots unconditionally, straight off the
   * row — the same trust-the-row assumption as the PATCH sweep, and the same
   * consequence. A leader deleting their own lesson must not be the mechanism
   * that erases another org's object.
   */
  it("deleting a lesson never destroys a stored key outside its own prefix", async () => {
    mocks.findOwnedLesson.mockResolvedValue(
      stored({ videoPath: VICTIM_VIDEO, pdfPath: lessonUploadKey(VICTIM_ORG, VICTIM_LESSON, UUID_V, "pdf") }),
    );

    const res = await DELETE(
      new NextRequest(`http://localhost/api/community/courses/lessons/${LESSON_ID}`, {
        method: "DELETE",
      }),
      ctx(),
    );

    // The lesson row itself still goes — the leader asked for that, and it is
    // theirs. What must not follow is the destruction of the bytes.
    expect(res.status).toBe(200);
    expect(mocks.prisma.lesson.delete).toHaveBeenCalled();
    expect(mocks.deleteStorageObject).not.toHaveBeenCalled();
  });

  /** …while a normal delete of an OWN lesson still reaps its objects. */
  it("deleting a lesson still destroys its own video, rendition and PDF", async () => {
    mocks.findOwnedLesson.mockResolvedValue(stored({ videoPath: OWN_VIDEO, pdfPath: OWN_PDF }));

    await DELETE(
      new NextRequest(`http://localhost/api/community/courses/lessons/${LESSON_ID}`, {
        method: "DELETE",
      }),
      ctx(),
    );

    const deleted = mocks.deleteStorageObject.mock.calls.map((c) => c[0]);
    expect(deleted).toContain(OWN_VIDEO);
    expect(deleted).toContain(OWN_PDF);
    expect(deleted).toContain(OWN_VIDEO.replace(/\.mp4$/, ".web.mp4"));
  });
});
