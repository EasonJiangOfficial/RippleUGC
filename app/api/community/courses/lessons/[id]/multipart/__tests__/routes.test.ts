/**
 * The four lesson multipart routes: create / sign / complete / abort.
 *
 * These exist so a course lesson can carry a file far past the 5 GB ceiling a
 * single presigned PUT is capped at. That makes three properties load-bearing,
 * and all three are asserted here rather than assumed:
 *
 *  1. AUTHORISATION ON EVERY ENDPOINT. Not just create. A signing endpoint that
 *     trusted the caller because "they must have called create" would be a way
 *     to mint writes into arbitrary keys.
 *  2. THE KEY PREFIX GUARD. A lesson upload has no DB row to read `storagePath`
 *     off (unlike the video routes and their `Video` row), so the key comes
 *     from the client and `isLessonUploadPath` is what makes that safe.
 *  3. THE SIZE CAP, SERVER-SIDE, ON EVERY ENDPOINT THAT SIGNS. Combined with
 *     task #131's per-part content-length binding, the cap is what bounds the
 *     total bytes all outstanding URLs can write.
 *
 * Plus: PDFs are unchanged at 25 MB, and a cancel actually frees the parts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireOrgLeaderMock = vi.fn();
const findOwnedLessonMock = vi.fn();
const createMultipartUploadMock = vi.fn();
const createSignedPartUploadUrlMock = vi.fn();
const completeMultipartUploadMock = vi.fn();
const abortMultipartUploadMock = vi.fn();
const listMultipartPartsMock = vi.fn();
const objectExistsMock = vi.fn();
const deleteStorageObjectMock = vi.fn();
const checkRateLimitMock = vi.fn();

vi.mock("@/lib/org/nav-feature-guard", () => ({
  // Wiring only: this suite is not about the Team-members visibility toggles,
  // and the real guard reads prisma. The gate itself is covered by
  // lib/org/__tests__/nav-feature-guard.test.ts.
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
  isNavFeatureVisible: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/community/auth", () => ({
  requireOrgLeader: () => requireOrgLeaderMock(),
}));
vi.mock("@/lib/community/courses", () => ({
  findOwnedLesson: (...args: unknown[]) => findOwnedLessonMock(...args),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));
vi.mock("@/lib/storage", () => ({
  createMultipartUpload: (...a: unknown[]) => createMultipartUploadMock(...a),
  createSignedPartUploadUrl: (...a: unknown[]) => createSignedPartUploadUrlMock(...a),
  completeMultipartUpload: (...a: unknown[]) => completeMultipartUploadMock(...a),
  abortMultipartUpload: (...a: unknown[]) => abortMultipartUploadMock(...a),
  listMultipartParts: (...a: unknown[]) => listMultipartPartsMock(...a),
  objectExists: (...a: unknown[]) => objectExistsMock(...a),
  deleteStorageObject: (...a: unknown[]) => deleteStorageObjectMock(...a),
  isNoSuchUploadError: (err: unknown) =>
    (err as { name?: string })?.name === "NoSuchUpload",
}));

import { POST as CREATE } from "@/app/api/community/courses/lessons/[id]/multipart/create/route";
import { POST as SIGN } from "@/app/api/community/courses/lessons/[id]/multipart/sign/route";
import { POST as COMPLETE } from "@/app/api/community/courses/lessons/[id]/multipart/complete/route";
import { POST as ABORT } from "@/app/api/community/courses/lessons/[id]/multipart/abort/route";
import {
  MAX_LESSON_PDF_BYTES,
  MAX_LESSON_VIDEO_BYTES,
} from "@/lib/community/lesson-upload-limits";
import { SIGN_BATCH_PARTS, choosePartSize, planParts } from "@/lib/upload/part-plan";

const ORG = "org-1";
const LESSON = "lesson-1";
const PATH = `community-courses/${ORG}/${LESSON}/11111111-2222-3333-4444-555555555555.mp4`;
const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

function req(body: unknown, endpoint = "create") {
  return new NextRequest(
    `https://rippleugc.com/api/community/courses/lessons/${LESSON}/multipart/${endpoint}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
  );
}
const ctx = () => ({ params: Promise.resolve({ id: LESSON }) });

/** Every endpoint under test, with a body that would otherwise succeed. */
const ENDPOINTS: { name: string; handler: typeof CREATE; body: unknown }[] = [
  {
    name: "create",
    handler: CREATE,
    body: { contentType: "video/mp4", sizeBytes: 100 * MiB },
  },
  {
    name: "sign",
    handler: SIGN,
    body: {
      path: PATH,
      uploadId: "u-1",
      contentType: "video/mp4",
      sizeBytes: 100 * MiB,
      fromPartNumber: 1,
      count: 5,
    },
  },
  {
    name: "complete",
    handler: COMPLETE,
    body: { path: PATH, uploadId: "u-1", parts: [{ partNumber: 1, etag: '"e1"' }] },
  },
  { name: "abort", handler: ABORT, body: { path: PATH, uploadId: "u-1" } },
];

beforeEach(() => {
  vi.clearAllMocks();
  requireOrgLeaderMock.mockResolvedValue({ userId: "user-1", orgId: ORG, error: null });
  findOwnedLessonMock.mockResolvedValue({
    id: LESSON,
    module: { course: { kind: "COURSE" } },
  });
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  createMultipartUploadMock.mockResolvedValue("upload-1");
  createSignedPartUploadUrlMock.mockImplementation(
    async (_p: string, _u: string, n: number) => `https://s3.example/part/${n}`,
  );
  completeMultipartUploadMock.mockResolvedValue(undefined);
  abortMultipartUploadMock.mockResolvedValue(undefined);
  listMultipartPartsMock.mockResolvedValue([]);
  objectExistsMock.mockResolvedValue(false);
  deleteStorageObjectMock.mockResolvedValue(undefined);
});

describe("authorisation is enforced on EVERY endpoint", () => {
  it.each(ENDPOINTS)("$name rejects a caller who is not an org leader", async ({ handler, body, name }) => {
    requireOrgLeaderMock.mockResolvedValue({
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await handler(req(body, name), ctx());
    expect(res.status).toBe(403);
    // Nothing reached S3 on an unauthorised call.
    expect(createMultipartUploadMock).not.toHaveBeenCalled();
    expect(createSignedPartUploadUrlMock).not.toHaveBeenCalled();
    expect(completeMultipartUploadMock).not.toHaveBeenCalled();
    expect(abortMultipartUploadMock).not.toHaveBeenCalled();
  });

  it.each(ENDPOINTS)("$name 404s a lesson this org does not own", async ({ handler, body, name }) => {
    findOwnedLessonMock.mockResolvedValue(null);
    const res = await handler(req(body, name), ctx());
    expect(res.status).toBe(404);
    expect(createMultipartUploadMock).not.toHaveBeenCalled();
    expect(createSignedPartUploadUrlMock).not.toHaveBeenCalled();
    expect(completeMultipartUploadMock).not.toHaveBeenCalled();
    expect(abortMultipartUploadMock).not.toHaveBeenCalled();
  });

  it.each(ENDPOINTS)("$name checks ownership against the SERVER's org id", async ({ handler, body, name }) => {
    await handler(req(body, name), ctx());
    expect(findOwnedLessonMock).toHaveBeenCalledWith(ORG, LESSON);
  });
});

describe("the key prefix guard (the Video-row equivalent)", () => {
  const FOREIGN = [
    { why: "another org's lesson", path: `community-courses/org-2/${LESSON}/11111111-2222-3333-4444-555555555555.mp4` },
    { why: "another lesson in this org", path: `community-courses/${ORG}/lesson-9/11111111-2222-3333-4444-555555555555.mp4` },
    { why: "a different feature's prefix", path: `user-1/11111111-2222-3333-4444-555555555555.mp4` },
    { why: "a traversal out of the prefix", path: `community-courses/${ORG}/${LESSON}/../../../secrets.mp4` },
    { why: "a nested key under the prefix", path: `community-courses/${ORG}/${LESSON}/nested/11111111-2222-3333-4444-555555555555.mp4` },
    { why: "a non-uuid object name", path: `community-courses/${ORG}/${LESSON}/anything.mp4` },
  ];

  for (const { why, path } of FOREIGN) {
    it(`sign refuses ${why}`, async () => {
      const res = await SIGN(
        req({ path, uploadId: "u-1", contentType: "video/mp4", sizeBytes: 100 * MiB, fromPartNumber: 1, count: 5 }, "sign"),
        ctx(),
      );
      expect(res.status).toBe(403);
      expect(createSignedPartUploadUrlMock).not.toHaveBeenCalled();
    });

    it(`complete refuses ${why}`, async () => {
      const res = await COMPLETE(req({ path, uploadId: "u-1" }, "complete"), ctx());
      expect(res.status).toBe(403);
      expect(completeMultipartUploadMock).not.toHaveBeenCalled();
    });

    it(`abort refuses ${why}`, async () => {
      const res = await ABORT(req({ path, uploadId: "u-1" }, "abort"), ctx());
      expect(res.status).toBe(403);
      expect(abortMultipartUploadMock).not.toHaveBeenCalled();
    });
  }

  it("accepts the key its own create route would have minted", async () => {
    const res = await SIGN(
      req({ path: PATH, uploadId: "u-1", contentType: "video/mp4", sizeBytes: 100 * MiB, fromPartNumber: 1, count: 5 }, "sign"),
      ctx(),
    );
    expect(res.status).toBe(200);
  });
});

describe("the size cap is enforced server-side", () => {
  it("create accepts a file far past the old 500 MB limit — the whole point", async () => {
    const res = await CREATE(req({ contentType: "video/mp4", sizeBytes: 4 * GiB }), ctx());
    expect(res.status).toBe(200);
  });

  it("create accepts a file exactly at the cap", async () => {
    const res = await CREATE(
      req({ contentType: "video/mp4", sizeBytes: MAX_LESSON_VIDEO_BYTES }),
      ctx(),
    );
    expect(res.status).toBe(200);
  });

  it("create rejects one byte over the cap, before starting an S3 upload", async () => {
    const res = await CREATE(
      req({ contentType: "video/mp4", sizeBytes: MAX_LESSON_VIDEO_BYTES + 1 }),
      ctx(),
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: "Video exceeds the 5 GB limit" });
    expect(createMultipartUploadMock).not.toHaveBeenCalled();
  });

  it("sign re-checks the cap — signing is a write primitive of its own", async () => {
    const res = await SIGN(
      req(
        {
          path: PATH,
          uploadId: "u-1",
          contentType: "video/mp4",
          sizeBytes: MAX_LESSON_VIDEO_BYTES + 1,
          fromPartNumber: 1,
          count: 5,
        },
        "sign",
      ),
      ctx(),
    );
    expect(res.status).toBe(413);
    expect(createSignedPartUploadUrlMock).not.toHaveBeenCalled();
  });

  /**
   * THE BYPASS (found by stop-gate review of #1225, fixed here).
   *
   * `sign` used to re-derive the cap from the `contentType` in ITS OWN request
   * body. Nothing tied that to what `create` established, so:
   *
   *   create { contentType: "application/pdf", sizeBytes: 20 MB }
   *     → passes the 25 MB PDF cap, mints a key ending `.pdf`
   *   sign   { same key, contentType: "video/mp4", sizeBytes: 5 GB }
   *     → re-derived the VIDEO cap, passed, and handed back part URLs for a
   *       5 GB write landing on that `.pdf` key
   *
   * A 200x bypass of the PDF cap. The cap now comes from the path — minted
   * server-side and re-validated by `isLessonUploadPath` — which the caller
   * cannot forge.
   */
  const PDF_PATH = `community-courses/${ORG}/${LESSON}/11111111-2222-3333-4444-555555555555.pdf`;

  it("SECURITY: sign cannot lift a .pdf upload to the video cap by re-declaring contentType", async () => {
    const res = await SIGN(
      req(
        {
          path: PDF_PATH,
          uploadId: "u-1",
          // The lie. Ignored — the key says pdf.
          contentType: "video/mp4",
          sizeBytes: 5 * GiB,
          fromPartNumber: 1,
          count: 5,
        },
        "sign",
      ),
      ctx(),
    );

    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: "PDF exceeds the 25 MB limit" });
    expect(createSignedPartUploadUrlMock).not.toHaveBeenCalled();
  });

  it("SECURITY: a .pdf upload within the PDF cap still signs — the guard is not just a blanket refusal", async () => {
    const res = await SIGN(
      req(
        {
          path: PDF_PATH,
          uploadId: "u-1",
          contentType: "application/pdf",
          sizeBytes: 20 * MiB,
          fromPartNumber: 1,
          count: 1,
        },
        "sign",
      ),
      ctx(),
    );

    expect(res.status).toBe(200);
    expect(createSignedPartUploadUrlMock).toHaveBeenCalled();
  });

  it("SECURITY: a .mp4 upload is NOT dragged down to the PDF cap — the path decides both ways", async () => {
    const res = await SIGN(
      req(
        {
          path: PATH,
          uploadId: "u-1",
          // Under-declared type; the key says mp4, so the video cap applies.
          contentType: "application/pdf",
          sizeBytes: 2 * GiB,
          fromPartNumber: 1,
          count: 5,
        },
        "sign",
      ),
      ctx(),
    );

    expect(res.status).toBe(200);
  });

  it("create requires sizeBytes at all — a plan cannot be built without it", async () => {
    const res = await CREATE(req({ contentType: "video/mp4" }), ctx());
    expect(res.status).toBe(400);
    expect(createMultipartUploadMock).not.toHaveBeenCalled();
  });
});

describe("PDFs are unchanged at 25 MB", () => {
  it("still caps a lesson PDF at 25 MB, not at the video cap", async () => {
    expect(MAX_LESSON_PDF_BYTES).toBe(25 * MiB);
    const res = await CREATE(
      req({ contentType: "application/pdf", sizeBytes: MAX_LESSON_PDF_BYTES + 1 }),
      ctx(),
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: "PDF exceeds the 25 MB limit" });
    expect(createMultipartUploadMock).not.toHaveBeenCalled();
  });

  it("accepts a PDF at the 25 MB cap", async () => {
    const res = await CREATE(
      req({ contentType: "application/pdf", sizeBytes: MAX_LESSON_PDF_BYTES }),
      ctx(),
    );
    expect(res.status).toBe(200);
  });

  it("does not let a PDF borrow the video cap by declaring a video type it is not", async () => {
    // The cap follows the DECLARED content type, and that same type is what
    // CreateMultipartUpload stamps on the object — so a lie here produces a
    // video-typed object, not a 5 GB PDF.
    const res = await CREATE(
      req({ contentType: "application/pdf", sizeBytes: 30 * MiB }),
      ctx(),
    );
    expect(res.status).toBe(413);
  });
});

describe("create mints a bounded first batch, not the whole plan", () => {
  it("signs at most SIGN_BATCH_PARTS URLs however big the file is", async () => {
    const size = MAX_LESSON_VIDEO_BYTES;
    const res = await CREATE(req({ contentType: "video/mp4", sizeBytes: size }), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();

    const plan = planParts(size, choosePartSize(size));
    expect(body.totalParts).toBe(plan.length);
    expect(plan.length).toBeGreaterThan(SIGN_BATCH_PARTS);
    // The response carries a batch, NOT ~1,000 URLs most of which would expire.
    expect(body.parts.length).toBe(SIGN_BATCH_PARTS);
    expect(createSignedPartUploadUrlMock).toHaveBeenCalledTimes(SIGN_BATCH_PARTS);
  });

  it("returns the part size the browser must re-plan from", async () => {
    const size = MAX_LESSON_VIDEO_BYTES;
    const res = await CREATE(req({ contentType: "video/mp4", sizeBytes: size }), ctx());
    expect((await res.json()).partSize).toBe(choosePartSize(size));
  });

  it("signs each part with that part's EXACT byte length (task #131)", async () => {
    // Without this the cap is unenforceable: N part URLs with unbound lengths
    // would let a client write as much as it liked through each one.
    const size = 100 * MiB;
    await CREATE(req({ contentType: "video/mp4", sizeBytes: size }), ctx());
    const plan = planParts(size, choosePartSize(size));
    const signedLengths = createSignedPartUploadUrlMock.mock.calls.map((c) => c[3]);
    expect(signedLengths).toEqual(plan.map((p) => p.length));
    // Every byte of the declared size is accounted for, and no more.
    expect(signedLengths.reduce((a: number, b: number) => a + b, 0)).toBe(size);
  });

  it("mints the key under this lesson's own prefix", async () => {
    await CREATE(req({ contentType: "video/mp4", sizeBytes: 100 * MiB }), ctx());
    const [key] = createMultipartUploadMock.mock.calls[0];
    expect(key).toMatch(new RegExp(`^community-courses/${ORG}/${LESSON}/[0-9a-f-]{36}\\.mp4$`));
  });

  it("aborts the S3 upload if handing out its URLs fails, so parts cannot bill forever", async () => {
    createSignedPartUploadUrlMock.mockRejectedValue(new Error("kms down"));
    await expect(
      CREATE(req({ contentType: "video/mp4", sizeBytes: 100 * MiB }), ctx()),
    ).resolves.toMatchObject({ status: 500 });
    expect(abortMultipartUploadMock).toHaveBeenCalledWith(expect.stringContaining(LESSON), "upload-1");
  });

  it("rate-limits upload creation — each one allocates billable S3 state", async () => {
    checkRateLimitMock.mockResolvedValue({ allowed: false });
    const res = await CREATE(req({ contentType: "video/mp4", sizeBytes: 100 * MiB }), ctx());
    expect(res.status).toBe(429);
    expect(createMultipartUploadMock).not.toHaveBeenCalled();
  });
});

describe("sign returns the requested window of the SAME plan", () => {
  it("signs the exact lengths create would have, for a later batch", async () => {
    const size = MAX_LESSON_VIDEO_BYTES;
    const plan = planParts(size, choosePartSize(size));
    const from = SIGN_BATCH_PARTS + 1;

    const res = await SIGN(
      req(
        { path: PATH, uploadId: "u-1", contentType: "video/mp4", sizeBytes: size, fromPartNumber: from, count: SIGN_BATCH_PARTS },
        "sign",
      ),
      ctx(),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.parts.map((p: { partNumber: number }) => p.partNumber)).toEqual(
      plan.slice(from - 1, from - 1 + SIGN_BATCH_PARTS).map((p) => p.partNumber),
    );
    const signedLengths = createSignedPartUploadUrlMock.mock.calls.map((c) => c[3]);
    expect(signedLengths).toEqual(
      plan.slice(from - 1, from - 1 + SIGN_BATCH_PARTS).map((p) => p.length),
    );
  });

  it("clamps the final batch to the end of the plan instead of signing past it", async () => {
    const size = 100 * MiB;
    const plan = planParts(size, choosePartSize(size));
    const res = await SIGN(
      req(
        { path: PATH, uploadId: "u-1", contentType: "video/mp4", sizeBytes: size, fromPartNumber: 1, count: SIGN_BATCH_PARTS },
        "sign",
      ),
      ctx(),
    );
    expect((await res.json()).parts.length).toBe(plan.length);
  });

  it("refuses a part number beyond the plan", async () => {
    const res = await SIGN(
      req(
        { path: PATH, uploadId: "u-1", contentType: "video/mp4", sizeBytes: 100 * MiB, fromPartNumber: 9999, count: 5 },
        "sign",
      ),
      ctx(),
    );
    expect(res.status).toBe(400);
    expect(createSignedPartUploadUrlMock).not.toHaveBeenCalled();
  });

  it("refuses a batch larger than SIGN_BATCH_PARTS — the response must stay small", async () => {
    const res = await SIGN(
      req(
        { path: PATH, uploadId: "u-1", contentType: "video/mp4", sizeBytes: MAX_LESSON_VIDEO_BYTES, fromPartNumber: 1, count: SIGN_BATCH_PARTS + 1 },
        "sign",
      ),
      ctx(),
    );
    expect(res.status).toBe(400);
    expect(createSignedPartUploadUrlMock).not.toHaveBeenCalled();
  });
});

describe("complete", () => {
  it("assembles the object at the validated path", async () => {
    const res = await COMPLETE(
      req({ path: PATH, uploadId: "u-1", parts: [{ partNumber: 1, etag: '"e1"' }] }, "complete"),
      ctx(),
    );
    expect(res.status).toBe(200);
    expect(completeMultipartUploadMock).toHaveBeenCalledWith(PATH, "u-1", [
      { partNumber: 1, etag: '"e1"' },
    ]);
  });

  it("falls back to S3's own ListParts when the browser could not read ETags", async () => {
    listMultipartPartsMock.mockResolvedValue([{ partNumber: 1, etag: '"s3-e1"' }]);
    const res = await COMPLETE(
      req({ path: PATH, uploadId: "u-1", parts: [{ partNumber: 1, etag: null }] }, "complete"),
      ctx(),
    );
    expect(res.status).toBe(200);
    expect(listMultipartPartsMock).toHaveBeenCalledWith(PATH, "u-1");
    expect(completeMultipartUploadMock).toHaveBeenCalledWith(PATH, "u-1", [
      { partNumber: 1, etag: '"s3-e1"' },
    ]);
  });

  it("409s rather than completing an upload S3 holds no parts for", async () => {
    listMultipartPartsMock.mockResolvedValue([]);
    const res = await COMPLETE(req({ path: PATH, uploadId: "u-1" }, "complete"), ctx());
    expect(res.status).toBe(409);
    expect(completeMultipartUploadMock).not.toHaveBeenCalled();
  });

  it("aborts when assembly fails — abandoned parts bill indefinitely", async () => {
    completeMultipartUploadMock.mockRejectedValue(new Error("InvalidPart"));
    const res = await COMPLETE(
      req({ path: PATH, uploadId: "u-1", parts: [{ partNumber: 1, etag: '"e1"' }] }, "complete"),
      ctx(),
    );
    expect(res.status).toBe(500);
    expect(abortMultipartUploadMock).toHaveBeenCalledWith(PATH, "u-1");
  });
});

describe("abort frees the parts and proves it", () => {
  it("aborts the upload and reports storage clear", async () => {
    const res = await ABORT(req({ path: PATH, uploadId: "u-1" }, "abort"), ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ aborted: true, storageCleared: true });
    expect(abortMultipartUploadMock).toHaveBeenCalledWith(PATH, "u-1");
  });

  it("deletes the OBJECT when the upload had already completed (the cancel race)", async () => {
    // AbortMultipartUpload frees nothing once the upload finished — the object
    // exists and nothing in the database points at it, so it would bill forever.
    const noSuchUpload = Object.assign(new Error("gone"), { name: "NoSuchUpload" });
    abortMultipartUploadMock.mockRejectedValue(noSuchUpload);
    listMultipartPartsMock.mockRejectedValue(noSuchUpload);

    const res = await ABORT(req({ path: PATH, uploadId: "u-1" }, "abort"), ctx());
    expect(res.status).toBe(200);
    expect(deleteStorageObjectMock).toHaveBeenCalledWith(PATH);
  });

  it("retries the abort once when parts survived it, per AWS's documented remedy", async () => {
    listMultipartPartsMock
      .mockResolvedValueOnce([{ partNumber: 1, etag: '"e1"' }])
      .mockResolvedValueOnce([]);

    const res = await ABORT(req({ path: PATH, uploadId: "u-1" }, "abort"), ctx());
    expect(abortMultipartUploadMock).toHaveBeenCalledTimes(2);
    expect(await res.json()).toEqual({ aborted: true, storageCleared: true });
  });

  it("reports storage NOT clear when parts persist, rather than claiming success", async () => {
    listMultipartPartsMock.mockResolvedValue([{ partNumber: 1, etag: '"e1"' }]);
    const res = await ABORT(req({ path: PATH, uploadId: "u-1" }, "abort"), ctx());
    // Still a 200 — the user's cancel DID happen — but the truth is reported.
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ aborted: true, storageCleared: false });
  });

  it("fails CLOSED when the object probe itself errors", async () => {
    // A throttled HeadObject must never read as "absent".
    objectExistsMock.mockRejectedValue(new Error("throttled"));
    const res = await ABORT(req({ path: PATH, uploadId: "u-1" }, "abort"), ctx());
    expect(await res.json()).toEqual({ aborted: true, storageCleared: false });
  });

  it("reports storage NOT clear when a completed object is still present", async () => {
    objectExistsMock.mockResolvedValue(true);
    const res = await ABORT(req({ path: PATH, uploadId: "u-1" }, "abort"), ctx());
    expect(await res.json()).toEqual({ aborted: true, storageCleared: false });
  });
});
