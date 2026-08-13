/**
 * The multipart create route is a SECOND way to get bytes into the videos
 * bucket, alongside `POST /api/videos/presign`. It is equally reachable by any
 * authenticated client, so every guard presign has must hold here too — an
 * alternate upload route that skipped the plan gate or the size cap would be a
 * real abuse hole, not a cosmetic inconsistency.
 *
 * What these tests pin:
 *  - the 500 MB cap and the MIME allow-list, shared with presign via
 *    `lib/videos/upload-limits` so the two cannot drift;
 *  - the per-plan daily gate (`canUploadVideo` / `incrementUploadCount`);
 *  - the shared rate-limit bucket (same key as presign, so a client cannot
 *    double its budget by alternating routes);
 *  - task #131: every part URL is signed against that part's EXACT byte length;
 *  - no multipart upload is ever left started-but-unowned, because abandoned
 *    parts are billed by S3 indefinitely.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const checkRateLimitMock = vi.fn();
const canUploadVideoMock = vi.fn();
const incrementUploadCountMock = vi.fn();
const createMultipartUploadMock = vi.fn();
const createSignedPartUploadUrlMock = vi.fn();
const abortMultipartUploadMock = vi.fn();
const videoCreateMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));
vi.mock("@/lib/plan", () => ({
  canUploadVideo: (...args: unknown[]) => canUploadVideoMock(...args),
  incrementUploadCount: (...args: unknown[]) => incrementUploadCountMock(...args),
}));
vi.mock("@/lib/storage", () => ({
  createMultipartUpload: (...args: unknown[]) => createMultipartUploadMock(...args),
  createSignedPartUploadUrl: (...args: unknown[]) => createSignedPartUploadUrlMock(...args),
  abortMultipartUpload: (...args: unknown[]) => abortMultipartUploadMock(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { video: { create: (...args: unknown[]) => videoCreateMock(...args) } },
}));

import { POST } from "@/app/api/videos/multipart/create/route";

const MiB = 1024 * 1024;

function req(body: unknown) {
  return new NextRequest("https://rippleugc.com/api/videos/multipart/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const validBody = (over: Record<string, unknown> = {}) => ({
  filename: "0723.mov",
  contentType: "video/quicktime",
  sizeBytes: 100 * MiB,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "u1", error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  canUploadVideoMock.mockResolvedValue({ allowed: true });
  incrementUploadCountMock.mockResolvedValue(undefined);
  videoCreateMock.mockResolvedValue({});
  createMultipartUploadMock.mockResolvedValue("upload-1");
  createSignedPartUploadUrlMock.mockImplementation(
    async (_p: string, _u: string, n: number) => `https://s3.example/part-${n}`,
  );
});

describe("size cap", () => {
  it("rejects a declared size over 500 MB BEFORE starting anything", async () => {
    const res = await POST(req(validBody({ sizeBytes: 600 * MiB })));
    expect(res.status).toBe(413);
    expect(createMultipartUploadMock).not.toHaveBeenCalled();
    expect(videoCreateMock).not.toHaveBeenCalled();
    expect(incrementUploadCountMock).not.toHaveBeenCalled();
  });

  it("uses the SAME cap as presign, from the shared constant", async () => {
    const { MAX_VIDEO_SIZE_BYTES } = await import("@/lib/videos/upload-limits");
    expect(MAX_VIDEO_SIZE_BYTES).toBe(500 * 1024 * 1024);
    const ok = await POST(req(validBody({ sizeBytes: MAX_VIDEO_SIZE_BYTES })));
    expect(ok.status).toBe(200);
    vi.clearAllMocks();
    requireSessionMock.mockResolvedValue({ userId: "u1", error: null });
    checkRateLimitMock.mockResolvedValue({ allowed: true });
    canUploadVideoMock.mockResolvedValue({ allowed: true });
    const bad = await POST(req(validBody({ sizeBytes: MAX_VIDEO_SIZE_BYTES + 1 })));
    expect(bad.status).toBe(413);
  });
});

describe("MIME allow-list", () => {
  it("rejects a format outside the allow-list", async () => {
    const res = await POST(req(validBody({ contentType: "application/zip" })));
    expect(res.status).toBe(415);
    expect(createMultipartUploadMock).not.toHaveBeenCalled();
  });

  it("accepts each allowed video type", async () => {
    for (const contentType of ["video/mp4", "video/quicktime", "video/x-msvideo", "video/webm"]) {
      const res = await POST(req(validBody({ contentType })));
      expect(res.status, contentType).toBe(200);
    }
  });
});

describe("plan gate", () => {
  it("refuses when the daily upload limit is reached, and starts NO upload", async () => {
    canUploadVideoMock.mockResolvedValue({
      allowed: false,
      reason: "Daily upload limit reached",
    });
    const res = await POST(req(validBody()));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "Daily upload limit reached" });
    expect(createMultipartUploadMock).not.toHaveBeenCalled();
    expect(videoCreateMock).not.toHaveBeenCalled();
    expect(incrementUploadCountMock).not.toHaveBeenCalled();
  });

  it("counts the upload against the daily limit on success", async () => {
    const res = await POST(req(validBody()));
    expect(res.status).toBe(200);
    expect(canUploadVideoMock).toHaveBeenCalledWith("u1");
    expect(incrementUploadCountMock).toHaveBeenCalledWith("u1");
  });
});

describe("rate limit", () => {
  it("429s when the shared upload bucket is exhausted", async () => {
    checkRateLimitMock.mockResolvedValue({ allowed: false });
    const res = await POST(req(validBody()));
    expect(res.status).toBe(429);
    expect(createMultipartUploadMock).not.toHaveBeenCalled();
  });

  it("shares presign's rate-limit key so the two routes cannot be alternated for double budget", async () => {
    await POST(req(validBody()));
    expect(checkRateLimitMock).toHaveBeenCalledWith("presign:u1", {
      maxRequests: 20,
      windowSec: 60,
    });
  });
});

describe("auth", () => {
  it("propagates the session error and touches nothing", async () => {
    requireSessionMock.mockResolvedValue({
      userId: null,
      error: new Response("unauthorized", { status: 401 }),
    });
    const res = await POST(req(validBody()));
    expect(res.status).toBe(401);
    expect(checkRateLimitMock).not.toHaveBeenCalled();
    expect(createMultipartUploadMock).not.toHaveBeenCalled();
  });
});

describe("part URLs bind their exact length (task #131, per part)", () => {
  it("signs every part against the byte count it will actually carry", async () => {
    const size = 100 * MiB;
    const res = await POST(req(validBody({ sizeBytes: size })));
    expect(res.status).toBe(200);

    const lengths = createSignedPartUploadUrlMock.mock.calls.map((c) => c[3]);
    expect(lengths).toHaveLength(7); // 6 x 16 MiB + a 4 MiB remainder
    expect(lengths.slice(0, 6).every((l) => l === 16 * MiB)).toBe(true);
    expect(lengths[6]).toBe(4 * MiB);
    // The signed lengths must sum to the declared size — that identity is what
    // stops a client declaring 1 byte and pushing 500 MB through 32 part URLs.
    expect(lengths.reduce((a, b) => a + b, 0)).toBe(size);
  });

  it("signs each part under the same key and uploadId, with 1-based part numbers", async () => {
    await POST(req(validBody({ sizeBytes: 40 * MiB })));
    const calls = createSignedPartUploadUrlMock.mock.calls;
    expect(calls.map((c) => c[2])).toEqual([1, 2, 3]);
    expect(calls.every((c) => c[1] === "upload-1")).toBe(true);
    expect(calls.every((c) => c[0] === calls[0][0])).toBe(true);
  });

  it("returns the byte ranges so the client slices exactly what was signed", async () => {
    const res = await POST(req(validBody({ sizeBytes: 40 * MiB })));
    const body = (await res.json()) as {
      uploadId: string;
      parts: { partNumber: number; start: number; end: number; url: string }[];
    };
    expect(body.uploadId).toBe("upload-1");
    expect(body.parts).toEqual([
      { partNumber: 1, start: 0, end: 16 * MiB, url: "https://s3.example/part-1" },
      { partNumber: 2, start: 16 * MiB, end: 32 * MiB, url: "https://s3.example/part-2" },
      { partNumber: 3, start: 32 * MiB, end: 40 * MiB, url: "https://s3.example/part-3" },
    ]);
  });
});

describe("no multipart upload is left dangling", () => {
  it("aborts the upload if minting the part URLs fails, so the parts stop billing", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    createSignedPartUploadUrlMock.mockRejectedValue(new Error("signing blew up"));

    // `withJsonErrorBoundary` converts an escaping throw into a 500.
    const res = await POST(req(validBody()));
    expect(res.status).toBe(500);

    expect(abortMultipartUploadMock).toHaveBeenCalledTimes(1);
    expect(abortMultipartUploadMock.mock.calls[0][1]).toBe("upload-1");
    // The upload never became usable, so it must not consume the daily quota.
    expect(incrementUploadCountMock).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it("lets the ORIGINAL error through even when the abort itself fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    createSignedPartUploadUrlMock.mockRejectedValue(new Error("signing blew up"));
    abortMultipartUploadMock.mockRejectedValue(new Error("abort also failed"));

    const res = await POST(req(validBody()));
    expect(res.status).toBe(500);

    // The error the boundary saw — and therefore the one that reaches the logs
    // an operator will read — must be the REAL cause, not the abort's failure.
    const seen = logged.mock.calls.map((c) => String(c[1] ?? "")).join(" | ");
    expect(seen).toMatch(/signing blew up/);
    expect(seen).not.toMatch(/abort also failed/);
    logged.mockRestore();
  });
});

describe("the pre-created Video row", () => {
  it("records the declared filename, size and type under the session user", async () => {
    await POST(req(validBody({ sizeBytes: 40 * MiB })));
    const arg = videoCreateMock.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(arg.data).toMatchObject({
      userId: "u1",
      filename: "0723.mov",
      mimeType: "video/quicktime",
      sizeBytes: BigInt(40 * MiB),
    });
    // Key is namespaced under the user id — one user cannot land bytes in
    // another user's prefix.
    expect(String(arg.data.storagePath)).toMatch(/^u1\//);
    expect(String(arg.data.storagePath)).toMatch(/\.mov$/);
  });
});
