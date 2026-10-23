/**
 * POST /api/posts/[id]/edit-assets — THE WRITE ITSELF.
 *
 * Why this file exists: `PostEditAsset` was found EMPTY on production
 * (ticket 0b21053a) and the first question could not be answered from the test
 * suite, because the creator side of the hand-off had no route test at all.
 * Only the editor's READ (`app/api/editor/posts/__tests__/edit-assets-route.test.ts`)
 * was pinned, so a write that silently stopped inserting rows would have left
 * every existing test green and every job card reading "0 clips".
 *
 * The investigation's answer was "reachable, simply unused" — no row was ever
 * written because no post has entered editing since the feature shipped. That
 * makes this a REGRESSION guard rather than a bug fix: it pins the two facts a
 * silent write failure would break.
 *
 *   1. `presign` INSERTS the row. The row is minted at presign, not at confirm,
 *      which is also why an abandoned upload would still leave a trace and why
 *      "zero rows" means "never attempted", not "confirm is broken".
 *   2. `confirm` stamps `uploadedAt`, which is the only thing that makes the
 *      row visible to the creator's list and to the editor's tray.
 *
 * And one negative: a refused file writes NOTHING, so the count a job card
 * shows can never include a file the editor cannot download.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: { findFirst: vi.fn() },
  postEditAsset: {
    aggregate: vi.fn(),
    create: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
  },
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockSignedUpload = vi.hoisted(() => vi.fn());
const mockHeadObject = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({
  createSignedUploadUrl: (...a: unknown[]) => mockSignedUpload(...a),
  headObject: (...a: unknown[]) => mockHeadObject(...a),
  createMultipartUpload: vi.fn(),
  createSignedPartUploadUrl: vi.fn(),
  completeMultipartUpload: vi.fn(),
  abortMultipartUpload: vi.fn(),
  deleteStorageObject: vi.fn(),
  listMultipartParts: vi.fn(),
  isNoSuchUploadError: () => false,
}));

import { POST } from "@/app/api/posts/[id]/edit-assets/route";

const params = { params: Promise.resolve({ id: "post-1" }) };

function post(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/posts/post-1/edit-assets", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "creator-a", error: null });
  mockPrisma.scheduledPost.findFirst.mockResolvedValue({ id: "post-1" });
  mockPrisma.postEditAsset.aggregate.mockResolvedValue({
    _count: { _all: 0 },
    _sum: { sizeBytes: null },
    _max: { sortOrder: null },
  });
  mockPrisma.postEditAsset.create.mockResolvedValue({});
  // Presign re-reads ownership and status after taking the post row lock.
  mockPrisma.$queryRaw.mockResolvedValue([{ status: "SCHEDULED" }]);
  // The route runs its admission under a row lock; the transaction just runs
  // the callback with the same client here.
  mockPrisma.$transaction.mockImplementation(
    (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
  );
  mockSignedUpload.mockResolvedValue("https://s3.example/put");
});

describe("presign is what actually creates a PostEditAsset row", () => {
  it("inserts the row and hands back a single-PUT URL", async () => {
    const res = await POST(
      post({
        op: "presign",
        filename: "beach take 3.mov",
        contentType: "video/quicktime",
        sizeBytes: 4_000_000,
      }),
      params,
    );

    expect(res.status).toBe(200);
    expect(mockPrisma.$queryRaw).toHaveBeenCalledOnce();
    expect(mockPrisma.postEditAsset.create).toHaveBeenCalledTimes(1);

    const row = mockPrisma.postEditAsset.create.mock.calls[0][0].data;
    expect(row.scheduledPostId).toBe("post-1");
    expect(row.kind).toBe("VIDEO");
    expect(row.sizeBytes).toBe(4_000_000);
    // The storage key is server-derived and namespaced by the creator.
    expect(row.storagePath).toMatch(/^creator-a\/edit-assets\/.+\.mov$/);
    // The client's filename is sanitised before it is stored or keyed.
    expect(row.filename).toBe("beach-take-3.mov");

    const body = await res.json();
    expect(body.mode).toBe("single");
    expect(body.uploadUrl).toBe("https://s3.example/put");
    expect(body.assetId).toBe(row.id);
  });

  it("writes NOTHING when the type is refused", async () => {
    const res = await POST(
      post({
        op: "presign",
        filename: "payload.svg",
        contentType: "image/svg+xml",
        sizeBytes: 1_000,
      }),
      params,
    );

    expect(res.status).toBe(415);
    expect(mockPrisma.postEditAsset.create).not.toHaveBeenCalled();
    expect(mockSignedUpload).not.toHaveBeenCalled();
  });

  it("refuses a post that is not the caller's, before any write", async () => {
    mockPrisma.scheduledPost.findFirst.mockResolvedValue(null);
    const res = await POST(
      post({
        op: "presign",
        filename: "a.mp4",
        contentType: "video/mp4",
        sizeBytes: 1_000,
      }),
      params,
    );
    expect(res.status).toBe(404);
    expect(mockPrisma.postEditAsset.create).not.toHaveBeenCalled();
  });

  it("refuses an upload when the post was cancelled while presign waited for its lock", async () => {
    mockPrisma.$queryRaw.mockResolvedValueOnce([{ status: "CANCELLED" }]);
    const res = await POST(
      post({ op: "presign", filename: "a.mp4", contentType: "video/mp4", sizeBytes: 1_000 }),
      params,
    );
    expect(res.status).toBe(409);
    expect((await res.json()).reason).toBe("POST_CANCELLED");
    expect(mockPrisma.postEditAsset.create).not.toHaveBeenCalled();
    expect(mockSignedUpload).not.toHaveBeenCalled();
  });

  it("rechecks ownership after the lock before inserting an asset", async () => {
    mockPrisma.$queryRaw.mockResolvedValueOnce([]);
    const res = await POST(
      post({ op: "presign", filename: "a.mp4", contentType: "video/mp4", sizeBytes: 1_000 }),
      params,
    );
    expect(res.status).toBe(404);
    expect(mockPrisma.postEditAsset.create).not.toHaveBeenCalled();
  });
});

describe("confirm is what makes the row visible to anyone", () => {
  beforeEach(() => {
    mockPrisma.postEditAsset.findFirst.mockResolvedValue({
      id: "asset-1",
      storagePath: "creator-a/edit-assets/asset-1.mov",
      contentType: "video/quicktime",
      sizeBytes: 4_000_000,
    });
  });

  it("stamps uploadedAt and stores the object's REAL size", async () => {
    mockHeadObject.mockResolvedValue({ contentLength: 4_100_000 });
    mockPrisma.postEditAsset.update.mockResolvedValue({
      id: "asset-1",
      kind: "VIDEO",
      filename: "beach-take-3.mov",
      contentType: "video/quicktime",
      sizeBytes: 4_100_000,
      sortOrder: 0,
      uploadedAt: new Date("2026-08-24T00:00:00.000Z"),
    });

    const res = await POST(post({ op: "confirm", assetId: "asset-1" }), params);

    expect(res.status).toBe(200);
    const data = mockPrisma.postEditAsset.update.mock.calls[0][0].data;
    expect(data.uploadedAt).toBeInstanceOf(Date);
    expect(data.sizeBytes).toBe(4_100_000);
    expect((await res.json()).asset.uploadedAt).toBe(
      "2026-08-24T00:00:00.000Z",
    );
  });

  it("refuses to stamp a row whose object is not in storage", async () => {
    mockHeadObject.mockResolvedValue(null);
    const res = await POST(post({ op: "confirm", assetId: "asset-1" }), params);
    expect(res.status).toBe(409);
    expect(mockPrisma.postEditAsset.update).not.toHaveBeenCalled();
  });
});
