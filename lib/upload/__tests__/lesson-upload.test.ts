/**
 * The lesson attachment uploader, and through it the shared multipart engine's
 * two properties that videos never exercise:
 *
 *  - BATCHED, JUST-IN-TIME SIGNING. Lessons are capped four orders of magnitude
 *    above videos, so their create route signs only the first batch and the
 *    uploader asks for the rest as it advances.
 *  - URL REFRESH. Presigned part URLs expire in an hour and a large upload runs
 *    much longer, so a failed part must be RE-SIGNED rather than retried
 *    against the same dead URL. That is the single most likely thing to be got
 *    wrong in a very-large-file uploader, and it is asserted here directly.
 *
 * Cancel-aborts-the-upload is asserted too, for the same reason it is asserted
 * for videos: parts pushed to an incomplete multipart upload are BILLED by S3
 * indefinitely, so "the user's cancel worked" is not enough — the abort call is
 * what stops the charge.
 *
 * Network primitives are injected, so none of this touches XHR or S3.
 */
import { describe, it, expect, vi } from "vitest";
import { uploadLessonFile } from "@/lib/upload/lesson-upload";
import {
  UploadCancelledError,
  UploadError,
  isUploadCancelled,
  type PutWithProgress,
  type UploadableFile,
} from "@/lib/upload/multipart-upload";
import {
  MULTIPART_THRESHOLD_BYTES,
  SIGN_BATCH_PARTS,
  choosePartSize,
  planParts,
} from "@/lib/upload/part-plan";

const MiB = 1024 * 1024;
const LESSON = "lesson-abc";
const BASE = `/api/community/courses/lessons/${LESSON}/multipart`;
const PATH = "community-courses/org-1/lesson-abc/11111111-2222-3333-4444-555555555555.mp4";

function fakeFile(size: number, name = "module-3.mp4", type = "video/mp4"): UploadableFile {
  return {
    name,
    type,
    size,
    // The real `Blob` content is irrelevant — only the byte RANGE matters,
    // which is what the presigned part signature binds.
    slice: (start: number, end: number) => ({ start, end, size: end - start }) as unknown as Blob,
  };
}

/** Part number AND signing generation encoded in the URL, so tests can see re-signs. */
function partUrl(n: number, generation = 1) {
  return `https://s3.example/part?partNumber=${n}&gen=${generation}`;
}
function partNumberOf(url: string) {
  return Number(new URL(url).searchParams.get("partNumber"));
}
function generationOf(url: string) {
  return Number(new URL(url).searchParams.get("gen"));
}

type FetchCall = { url: string; body: Record<string, unknown> };

function makeFetch(opts: { size: number; completeOk?: boolean; createOk?: boolean }) {
  const calls: FetchCall[] = [];
  const partSize = choosePartSize(opts.size);
  const plan = planParts(opts.size, partSize);
  /** Bumped every time a part is signed again, so a refresh is observable. */
  const signCount = new Map<number, number>();

  const signBatch = (from: number, count: number) =>
    plan.slice(from - 1, from - 1 + count).map((p) => {
      const gen = (signCount.get(p.partNumber) ?? 0) + 1;
      signCount.set(p.partNumber, gen);
      return { partNumber: p.partNumber, url: partUrl(p.partNumber, gen) };
    });

  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    calls.push({ url: href, body: JSON.parse(String(init?.body ?? "{}")) });
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });

    if (href === `/api/community/courses/lessons/${LESSON}/upload-url`) {
      return json({ uploadUrl: "https://s3.example/single-put", path: PATH });
    }
    if (href === `${BASE}/create`) {
      if (opts.createOk === false) return json({ error: "Video exceeds the 5 GB limit" }, 413);
      // Only the FIRST batch, exactly as the real route does.
      return json({
        path: PATH,
        uploadId: "upload-1",
        partSize,
        totalParts: plan.length,
        parts: signBatch(1, Math.min(SIGN_BATCH_PARTS, plan.length)),
      });
    }
    if (href === `${BASE}/sign`) {
      const b = calls[calls.length - 1].body as { fromPartNumber: number; count: number };
      return json({ parts: signBatch(b.fromPartNumber, b.count) });
    }
    if (href === `${BASE}/complete`) {
      return opts.completeOk === false
        ? json({ error: "assemble failed" }, 500)
        : json({ path: PATH, videoPath: PATH });
    }
    if (href === `${BASE}/abort`) return json({ aborted: true, storageCleared: true });
    throw new Error(`unexpected fetch: ${href}`);
  }) as unknown as typeof fetch;

  const urlsHit = () => calls.map((c) => c.url);
  const bodiesFor = (u: string) => calls.filter((c) => c.url === u).map((c) => c.body);
  return { fetch: fetchMock, calls, urlsHit, bodiesFor, plan, partSize };
}

const okPut =
  (etagFor: (n: number) => string | null = (n) => `"etag-${n}"`): PutWithProgress =>
  async ({ url, body, onProgress }) => {
    const n = url.includes("partNumber") ? partNumberOf(url) : 1;
    onProgress?.((body as unknown as { size: number }).size);
    return { status: 200, etag: etagFor(n) };
  };

/** A size that needs more than one signing batch. */
const MULTI_BATCH = (SIGN_BATCH_PARTS + 10) * 16 * MiB;

describe("routing by size", () => {
  it("keeps a small file on the single presigned PUT and never starts a multipart upload", async () => {
    const f = makeFetch({ size: 4 * MiB });
    const res = await uploadLessonFile(LESSON, fakeFile(4 * MiB), "video", {}, {
      fetch: f.fetch,
      put: okPut(),
    });

    expect(res.path).toBe(PATH);
    expect(f.urlsHit()).toEqual([`/api/community/courses/lessons/${LESSON}/upload-url`]);
    expect(f.urlsHit()).not.toContain(`${BASE}/create`);
  });

  it("binds the declared content type on the single PUT (the #131 signature covers it)", async () => {
    const f = makeFetch({ size: 4 * MiB });
    const put = vi.fn(okPut());
    await uploadLessonFile(LESSON, fakeFile(4 * MiB), "video", {}, { fetch: f.fetch, put });
    expect(put.mock.calls[0][0].contentType).toBe("video/mp4");
  });

  it("sends a large file through create -> parts -> complete", async () => {
    const size = MULTIPART_THRESHOLD_BYTES + 1;
    const f = makeFetch({ size });
    const res = await uploadLessonFile(LESSON, fakeFile(size), "video", {}, {
      fetch: f.fetch,
      put: okPut(),
    });

    expect(res.path).toBe(PATH);
    expect(f.urlsHit()).toEqual([`${BASE}/create`, `${BASE}/complete`]);
  });

  it("declares the real type and size to the create route", async () => {
    const size = MULTIPART_THRESHOLD_BYTES + 1;
    const f = makeFetch({ size });
    await uploadLessonFile(LESSON, fakeFile(size), "video", {}, { fetch: f.fetch, put: okPut() });
    expect(f.bodiesFor(`${BASE}/create`)[0]).toMatchObject({
      contentType: "video/mp4",
      ext: "mp4",
      sizeBytes: size,
    });
  });

  it("omits an extension the route's schema would reject rather than failing the upload", async () => {
    const size = MULTIPART_THRESHOLD_BYTES + 1;
    const f = makeFetch({ size });
    await uploadLessonFile(LESSON, fakeFile(size, "lecture.part-1"), "video", {}, {
      fetch: f.fetch,
      put: okPut(),
    });
    expect(f.bodiesFor(`${BASE}/create`)[0].ext).toBeUndefined();
  });

  it("slices exactly the byte ranges the shared planner produced", async () => {
    const size = 100 * MiB;
    const f = makeFetch({ size });
    const seen: { start: number; end: number }[] = [];
    const put: PutWithProgress = async ({ url, body, onProgress }) => {
      seen.push(body as unknown as { start: number; end: number });
      onProgress?.((body as unknown as { size: number }).size);
      return { status: 200, etag: `"e${partNumberOf(url)}"` };
    };
    await uploadLessonFile(LESSON, fakeFile(size), "video", {}, { fetch: f.fetch, put });

    const expected = f.plan.map((p) => ({ start: p.start, end: p.end, size: p.length }));
    expect([...seen].sort((a, b) => a.start - b.start)).toEqual(expected);
  });
});

describe("batched just-in-time signing", () => {
  it("uses only the first batch from create, then asks for the rest as it advances", async () => {
    const f = makeFetch({ size: MULTI_BATCH });
    await uploadLessonFile(LESSON, fakeFile(MULTI_BATCH), "video", {}, {
      fetch: f.fetch,
      put: okPut(),
    });

    // Create signed 50; the plan needs 60; so exactly one more batch is asked for.
    const signBodies = f.bodiesFor(`${BASE}/sign`);
    expect(f.plan.length).toBe(SIGN_BATCH_PARTS + 10);
    expect(signBodies.length).toBeGreaterThanOrEqual(1);
    expect(signBodies[0]).toMatchObject({
      path: PATH,
      uploadId: "upload-1",
      sizeBytes: MULTI_BATCH,
      fromPartNumber: SIGN_BATCH_PARTS + 1,
    });
    // Never asks for more than a batch at a time — the response stays small.
    for (const b of signBodies) {
      expect(b.count as number).toBeLessThanOrEqual(SIGN_BATCH_PARTS);
    }
  });

  it("collapses concurrent workers needing the same batch onto ONE signing request", async () => {
    // Five workers cross the batch boundary at once; aligned batching must not
    // fan that out into five overlapping sign calls.
    const f = makeFetch({ size: MULTI_BATCH });
    await uploadLessonFile(LESSON, fakeFile(MULTI_BATCH), "video", {}, {
      fetch: f.fetch,
      put: okPut(),
    });
    const signCalls = f.bodiesFor(`${BASE}/sign`);
    expect(signCalls.length).toBe(1);
  });

  it("never asks for a part beyond the end of the plan", async () => {
    const f = makeFetch({ size: MULTI_BATCH });
    await uploadLessonFile(LESSON, fakeFile(MULTI_BATCH), "video", {}, {
      fetch: f.fetch,
      put: okPut(),
    });
    for (const b of f.bodiesFor(`${BASE}/sign`)) {
      const from = b.fromPartNumber as number;
      const count = b.count as number;
      expect(from + count - 1).toBeLessThanOrEqual(f.plan.length);
    }
  });

  it("uploads every part exactly once across both batches", async () => {
    const f = makeFetch({ size: MULTI_BATCH });
    const uploaded: number[] = [];
    const put: PutWithProgress = async ({ url, body, onProgress }) => {
      uploaded.push(partNumberOf(url));
      onProgress?.((body as unknown as { size: number }).size);
      return { status: 200, etag: `"e${partNumberOf(url)}"` };
    };
    await uploadLessonFile(LESSON, fakeFile(MULTI_BATCH), "video", {}, { fetch: f.fetch, put });

    expect([...uploaded].sort((a, b) => a - b)).toEqual(f.plan.map((p) => p.partNumber));
  });
});

describe("presigned URL expiry", () => {
  it("re-signs a part after a failed attempt instead of retrying the dead URL", async () => {
    // THE expiry scenario: a URL aged out mid-transfer and S3 answers 403. If
    // the retry reused the same URL it would fail all three attempts and take
    // the whole upload down; it must come back for a fresh one.
    const f = makeFetch({ size: 100 * MiB });
    const attempts: string[] = [];
    let failedOnce = false;
    const put: PutWithProgress = async ({ url, body, onProgress }) => {
      attempts.push(url);
      if (partNumberOf(url) === 2 && !failedOnce) {
        failedOnce = true;
        throw new Error("Upload failed (403)");
      }
      onProgress?.((body as unknown as { size: number }).size);
      return { status: 200, etag: `"e${partNumberOf(url)}"` };
    };

    await uploadLessonFile(LESSON, fakeFile(100 * MiB), "video", {}, { fetch: f.fetch, put });

    const part2 = attempts.filter((u) => partNumberOf(u) === 2);
    expect(part2.length).toBe(2);
    // Second attempt used a NEWER signature than the first — that is the refresh.
    expect(generationOf(part2[1])).toBeGreaterThan(generationOf(part2[0]));
    // And it came from a real signing round-trip.
    expect(f.bodiesFor(`${BASE}/sign`).length).toBeGreaterThanOrEqual(1);
  });

  it("still finishes the upload after a mid-flight re-sign", async () => {
    const f = makeFetch({ size: 100 * MiB });
    let failed = false;
    const put: PutWithProgress = async ({ url, body, onProgress }) => {
      if (partNumberOf(url) === 3 && !failed) {
        failed = true;
        throw new Error("Upload failed (403)");
      }
      onProgress?.((body as unknown as { size: number }).size);
      return { status: 200, etag: `"e${partNumberOf(url)}"` };
    };

    const res = await uploadLessonFile(LESSON, fakeFile(100 * MiB), "video", {}, {
      fetch: f.fetch,
      put,
    });
    expect(res.path).toBe(PATH);
    expect(f.urlsHit()).toContain(`${BASE}/complete`);
    expect(f.urlsHit()).not.toContain(`${BASE}/abort`);
  });

  it("gives up after 3 attempts and aborts so the parts stop billing", async () => {
    const f = makeFetch({ size: 100 * MiB });
    const put: PutWithProgress = async ({ url }) => {
      if (partNumberOf(url) === 2) throw new Error("Upload failed (403)");
      return { status: 200, etag: `"e${partNumberOf(url)}"` };
    };

    await expect(
      uploadLessonFile(LESSON, fakeFile(100 * MiB), "video", {}, { fetch: f.fetch, put }),
    ).rejects.toThrow(/403/);

    expect(f.urlsHit()).toContain(`${BASE}/abort`);
    expect(f.urlsHit()).not.toContain(`${BASE}/complete`);
  });
});

describe("progress", () => {
  it("reports a monotonic 0-100 that ends at exactly 100", async () => {
    const f = makeFetch({ size: MULTI_BATCH });
    const seen: number[] = [];
    await uploadLessonFile(
      LESSON,
      fakeFile(MULTI_BATCH),
      "video",
      { onProgress: (p) => seen.push(p) },
      { fetch: f.fetch, put: okPut() },
    );

    expect(seen[seen.length - 1]).toBe(100);
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...seen)).toBeLessThanOrEqual(100);
  });

  it("reports real bytes on the single-PUT path too (it previously had none)", async () => {
    const f = makeFetch({ size: 4 * MiB });
    const seen: number[] = [];
    await uploadLessonFile(
      LESSON,
      fakeFile(4 * MiB),
      "pdf",
      { onProgress: (p) => seen.push(p) },
      { fetch: f.fetch, put: okPut() },
    );
    expect(seen).toContain(100);
  });
});

describe("cancellation", () => {
  it("aborts the multipart upload on the server when the leader cancels mid-transfer", async () => {
    const f = makeFetch({ size: MULTI_BATCH });
    const controller = new AbortController();
    const put: PutWithProgress = async ({ url, body, onProgress, signal }) => {
      if (partNumberOf(url) === 2) {
        controller.abort();
        throw new UploadCancelledError();
      }
      if (signal?.aborted) throw new UploadCancelledError();
      onProgress?.((body as unknown as { size: number }).size);
      return { status: 200, etag: `"e${partNumberOf(url)}"` };
    };

    const err = await uploadLessonFile(
      LESSON,
      fakeFile(MULTI_BATCH),
      "video",
      { signal: controller.signal },
      { fetch: f.fetch, put },
    ).catch((e) => e);

    expect(isUploadCancelled(err)).toBe(true);
    expect(f.urlsHit()).toContain(`${BASE}/abort`);
    expect(f.urlsHit()).not.toContain(`${BASE}/complete`);
  });

  it("sends the abort with the upload's own path and uploadId so S3 can free the parts", async () => {
    const f = makeFetch({ size: MULTI_BATCH });
    const controller = new AbortController();
    const put: PutWithProgress = async ({ url }) => {
      if (partNumberOf(url) === 2) {
        controller.abort();
        throw new UploadCancelledError();
      }
      return { status: 200, etag: `"e${partNumberOf(url)}"` };
    };

    await uploadLessonFile(
      LESSON,
      fakeFile(MULTI_BATCH),
      "video",
      { signal: controller.signal },
      { fetch: f.fetch, put },
    ).catch(() => {});

    expect(f.bodiesFor(`${BASE}/abort`)[0]).toEqual({ path: PATH, uploadId: "upload-1" });
  });

  it("passes the abort request WITHOUT the caller's signal, so cleanup survives the cancel", async () => {
    const f = makeFetch({ size: MULTI_BATCH });
    const controller = new AbortController();
    const seenSignals: (AbortSignal | undefined | null)[] = [];
    const recordingFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === `${BASE}/abort`) seenSignals.push(init?.signal);
      return (f.fetch as unknown as typeof fetch)(url, init);
    }) as unknown as typeof fetch;

    const put: PutWithProgress = async ({ url }) => {
      if (partNumberOf(url) === 2) {
        controller.abort();
        throw new UploadCancelledError();
      }
      return { status: 200, etag: `"e${partNumberOf(url)}"` };
    };

    await uploadLessonFile(
      LESSON,
      fakeFile(MULTI_BATCH),
      "video",
      { signal: controller.signal },
      { fetch: recordingFetch, put },
    ).catch(() => {});

    expect(seenSignals.length).toBeGreaterThan(0);
    for (const s of seenSignals) expect(s == null).toBe(true);
  });

  it("reports cancellation as cancelled, not as a failure the caller should toast", async () => {
    const f = makeFetch({ size: MULTI_BATCH });
    const controller = new AbortController();
    controller.abort();

    const err = await uploadLessonFile(
      LESSON,
      fakeFile(MULTI_BATCH),
      "video",
      { signal: controller.signal },
      { fetch: f.fetch, put: okPut() },
    ).catch((e) => e);

    expect(isUploadCancelled(err)).toBe(true);
  });

  it("cancels a small single-PUT upload too", async () => {
    const f = makeFetch({ size: 4 * MiB });
    const controller = new AbortController();
    controller.abort();

    const err = await uploadLessonFile(
      LESSON,
      fakeFile(4 * MiB),
      "pdf",
      { signal: controller.signal },
      { fetch: f.fetch, put: okPut() },
    ).catch((e) => e);

    expect(isUploadCancelled(err)).toBe(true);
    expect(f.urlsHit()).toEqual([]);
  });
});

describe("failure handling", () => {
  it("aborts when the complete call itself fails", async () => {
    const f = makeFetch({ size: 100 * MiB, completeOk: false });
    await expect(
      uploadLessonFile(LESSON, fakeFile(100 * MiB), "video", {}, { fetch: f.fetch, put: okPut() }),
    ).rejects.toThrow(/assemble failed/);
    expect(f.urlsHit()).toContain(`${BASE}/abort`);
  });

  it("surfaces the server's cap rejection and never starts uploading parts", async () => {
    const f = makeFetch({ size: 100 * MiB, createOk: false });
    const put = vi.fn(okPut());
    await expect(
      uploadLessonFile(LESSON, fakeFile(100 * MiB), "video", {}, { fetch: f.fetch, put }),
    ).rejects.toThrow(/5 GB/);
    expect(put).not.toHaveBeenCalled();
    expect(f.urlsHit()).not.toContain(`${BASE}/abort`);
  });

  it("still completes when the browser cannot read ETag (bucket CORS without ExposeHeaders)", async () => {
    const f = makeFetch({ size: 100 * MiB });
    const res = await uploadLessonFile(LESSON, fakeFile(100 * MiB), "video", {}, {
      fetch: f.fetch,
      put: okPut(() => null),
    });
    expect(res.path).toBe(PATH);
    const body = f.bodiesFor(`${BASE}/complete`)[0] as { parts: { etag: string | null }[] };
    expect(body.parts.every((p) => p.etag === null)).toBe(true);
  });
});

/**
 * Owner report 2026-08-14: a lesson upload showed a bare red box reading
 * exactly "Upload failed" — no status, no reason, no next step. The fix isn't
 * to guess what happened that day (the report says so explicitly); it's that
 * every way THIS uploader can fail must now say what actually happened. One
 * pinned test per class, asserting the real message content (not just that
 * SOMETHING rejected).
 */
describe("failure classes report what actually happened, not a generic message", () => {
  it("a 403 from any API call (e.g. the admin-platform-scope refusal) reports an access problem, not a generic failure", async () => {
    const f = makeFetch({ size: 4 * MiB });
    const forbiddenFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === `/api/community/courses/lessons/${LESSON}/upload-url`) {
        return new Response(JSON.stringify({ error: "Forbidden" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        });
      }
      return (f.fetch as unknown as typeof fetch)(url, init);
    }) as unknown as typeof fetch;

    const err: unknown = await uploadLessonFile(
      LESSON,
      fakeFile(4 * MiB),
      "video",
      {},
      { fetch: forbiddenFetch, put: okPut() },
    ).catch((e) => e);

    expect(err).toBeInstanceOf(UploadError);
    expect((err as UploadError).phase).toBe("auth");
    expect((err as UploadError).status).toBe(403);
    expect((err as Error).message).toContain("403");
    expect((err as Error).message).toMatch(/access/i);
    expect((err as Error).message).toContain("Forbidden");
  });

  it("a 401 from the presign call is also reported as an access problem, distinctly from a 403", async () => {
    const f = makeFetch({ size: 4 * MiB });
    const unauthedFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === `/api/community/courses/lessons/${LESSON}/upload-url`) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      return (f.fetch as unknown as typeof fetch)(url, init);
    }) as unknown as typeof fetch;

    const err: unknown = await uploadLessonFile(
      LESSON,
      fakeFile(4 * MiB),
      "video",
      {},
      { fetch: unauthedFetch, put: okPut() },
    ).catch((e) => e);

    expect((err as UploadError).phase).toBe("auth");
    expect((err as UploadError).status).toBe(401);
    expect((err as Error).message).toContain("401");
  });

  it("the multipart create/presign call failing reports the server's OWN status and message, not a generic one", async () => {
    const f = makeFetch({ size: 100 * MiB });
    const brokenFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === `${BASE}/create`) {
        return new Response(JSON.stringify({ error: "S3 credentials missing or empty" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }
      return (f.fetch as unknown as typeof fetch)(url, init);
    }) as unknown as typeof fetch;

    const err: unknown = await uploadLessonFile(
      LESSON,
      fakeFile(100 * MiB),
      "video",
      {},
      { fetch: brokenFetch, put: okPut() },
    ).catch((e) => e);

    expect((err as UploadError).phase).toBe("presign");
    expect((err as UploadError).status).toBe(503);
    expect((err as Error).message).toContain("503");
    expect((err as Error).message).toContain("S3 credentials missing or empty");
  });

  it("a complete-phase failure after every part uploaded is reported AS a complete-phase failure — the worst case, bytes billed, lesson not updated", async () => {
    const f = makeFetch({ size: 100 * MiB, completeOk: false });
    const err: unknown = await uploadLessonFile(
      LESSON,
      fakeFile(100 * MiB),
      "video",
      {},
      { fetch: f.fetch, put: okPut() },
    ).catch((e) => e);

    expect(err).toBeInstanceOf(UploadError);
    expect((err as UploadError).phase).toBe("complete");
    // Distinct from a presign/create failure: it says every byte already
    // reached storage and that a retry is safe, not a generic "failed".
    expect((err as Error).message).toMatch(/every byte was sent/i);
    expect((err as Error).message).toMatch(/safe to retry/i);
    expect(f.urlsHit()).toContain(`${BASE}/abort`);
  });

  it("a network drop reaching our own API (not S3) is reported as a network problem, never a generic server failure", async () => {
    const networkDeadFetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url) === `/api/community/courses/lessons/${LESSON}/upload-url`) {
        // What `fetch` itself throws for a genuine network failure.
        throw new TypeError("Failed to fetch");
      }
      throw new Error(`unexpected fetch: ${String(url)}`);
    }) as unknown as typeof fetch;

    const err: unknown = await uploadLessonFile(
      LESSON,
      fakeFile(4 * MiB),
      "video",
      {},
      { fetch: networkDeadFetch, put: okPut() },
    ).catch((e) => e);

    expect(err).toBeInstanceOf(UploadError);
    expect((err as UploadError).phase).toBe("network");
    expect(isUploadCancelled(err)).toBe(false);
    expect((err as Error).message).toMatch(/reach the server/i);
  });

  it("cancelling mid-upload never surfaces as any of the above — no message, no UploadError", async () => {
    const f = makeFetch({ size: MULTI_BATCH });
    const controller = new AbortController();
    const put: PutWithProgress = async ({ url, onProgress, body }) => {
      if (partNumberOf(url) === 2) {
        controller.abort();
        throw new UploadCancelledError();
      }
      onProgress?.((body as unknown as { size: number }).size);
      return { status: 200, etag: `"e${partNumberOf(url)}"` };
    };

    const err: unknown = await uploadLessonFile(
      LESSON,
      fakeFile(MULTI_BATCH),
      "video",
      { signal: controller.signal },
      { fetch: f.fetch, put },
    ).catch((e) => e);

    expect(isUploadCancelled(err)).toBe(true);
    expect(err).not.toBeInstanceOf(UploadError);
  });
});

/**
 * Codex review of `f6c7ffbc` (the honest-errors round): "cancelling during
 * multipart creation can orphan a billable S3 upload." Real, and reproduced
 * before this fix existed — `create` is one request that either fails
 * outright or SUCCEEDS AND ALLOCATES A LIVE UPLOAD ON S3, and the previous
 * round attached the caller's `signal` to that fetch to make cancel feel
 * instant. That meant a cancel landing while `create` was still in flight
 * discarded the response — including the upload id inside it — the instant
 * it aborted, even if the server had ALREADY finished
 * `CreateMultipartUpload` by then. Nothing was ever left holding that id, so
 * nothing could ever call `/abort` on it: invisible in a normal bucket
 * listing, billed by S3 indefinitely, one leaked upload per mistimed cancel.
 *
 * Fixed the same shape as this file's own history fixed the analogous
 * complete-phase race (405220e7): `create` no longer carries the signal, so
 * it always runs to completion and the upload id is always captured: what
 * changed is the caller now WAITS for the id rather than discarding it, and
 * `runMultipartUpload`'s own signal check (already there, already tested
 * above for "cancel after create, before parts") does the actual abort.
 */
describe("multipart upload ids are never orphaned by a mistimed cancel", () => {
  it("cancelling exactly when create's response lands (after it, before the first part) issues an abort for that upload id", async () => {
    const f = makeFetch({ size: 100 * MiB });
    const controller = new AbortController();
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === `${BASE}/create`) {
        // The cancel lands the instant the server's response is in hand —
        // the earliest possible moment after an upload id exists.
        controller.abort();
      }
      return (f.fetch as unknown as typeof fetch)(url, init);
    }) as unknown as typeof fetch;

    const err: unknown = await uploadLessonFile(
      LESSON,
      fakeFile(100 * MiB),
      "video",
      { signal: controller.signal },
      { fetch: fetchMock, put: okPut() },
    ).catch((e) => e);

    expect(isUploadCancelled(err)).toBe(true);
    expect(f.bodiesFor(`${BASE}/abort`)[0]).toEqual({ path: PATH, uploadId: "upload-1" });
    // Cancelled before any bytes moved.
    expect(f.urlsHit()).not.toContain(`${BASE}/complete`);
  });

  it("cancelling WHILE create is still in flight still aborts once the upload id arrives, rather than discarding it (the reproduced leak)", async () => {
    const controller = new AbortController();
    const calls: { url: string; body: unknown }[] = [];
    // A mutable box, not a bare `let` re-assigned from inside the Promise
    // executor below — TS narrows a closure-captured `let` in a way that
    // makes a later optional call on it type-error, even though this is
    // exactly the pattern used to resolve `create` "server-side" later.
    const createResolver: { current: (() => void) | null } = { current: null };

    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const href = String(url);
      calls.push({ url: href, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (href === `${BASE}/create`) {
        // The server keeps working (and already created the upload on S3)
        // after the client has stopped listening — this promise resolves
        // LATER, simulating exactly that.
        return new Promise<Response>((resolve) => {
          createResolver.current = () =>
            resolve(
              new Response(
                JSON.stringify({
                  path: "orphan.mp4",
                  uploadId: "upload-orphan-1",
                  partSize: 5 * MiB,
                  totalParts: 1,
                  parts: [],
                }),
                { status: 200, headers: { "Content-Type": "application/json" } },
              ),
            );
        });
      }
      if (href === `${BASE}/abort`) {
        return new Response(JSON.stringify({ aborted: true, storageCleared: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch: ${href}`);
    }) as unknown as typeof fetch;

    const uploadPromise = uploadLessonFile(
      LESSON,
      fakeFile(100 * MiB),
      "video",
      { signal: controller.signal },
      { fetch: fetchMock, put: okPut() },
    );

    // Cancel while `create` is still pending. If this fetch still carried
    // the signal (the regression), the promise below would already be
    // settled by the time we resolve `create` — proving the leak.
    controller.abort();
    await new Promise((r) => setTimeout(r, 5));
    createResolver.current?.();

    const err: unknown = await uploadPromise.catch((e) => e);
    expect(isUploadCancelled(err)).toBe(true);
    const abortCall = calls.find((c) => c.url === `${BASE}/abort`);
    expect(abortCall?.body).toEqual({ path: "orphan.mp4", uploadId: "upload-orphan-1" });
  });

  it("a genuine (non-cancel) throw right after create still aborts — the id is never known without a cleanup path armed", async () => {
    // MULTI_BATCH forces a second /sign call; failing it is the first thing
    // that can go wrong after create succeeds, before any part uploads.
    const f = makeFetch({ size: MULTI_BATCH });
    const brokenSignMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === `${BASE}/sign`) {
        return new Response(JSON.stringify({ error: "signing unavailable" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }
      return (f.fetch as unknown as typeof fetch)(url, init);
    });
    const brokenSign = brokenSignMock as unknown as typeof fetch;

    await expect(
      uploadLessonFile(LESSON, fakeFile(MULTI_BATCH), "video", {}, { fetch: brokenSign, put: okPut() }),
    ).rejects.toThrow(/signing unavailable/);

    expect(brokenSignMock.mock.calls.some((call) => String(call[0]) === `${BASE}/abort`)).toBe(true);
  });

  it("a failed abort is logged, never surfaced to the user — a cancel already succeeded from their point of view", async () => {
    const f = makeFetch({ size: MULTI_BATCH });
    const controller = new AbortController();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const put: PutWithProgress = async ({ url }) => {
      if (partNumberOf(url) === 2) {
        controller.abort();
        throw new UploadCancelledError();
      }
      return { status: 200, etag: `"e${partNumberOf(url)}"` };
    };
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === `${BASE}/abort`) {
        return new Response(JSON.stringify({ error: "S3 unavailable" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }
      return (f.fetch as unknown as typeof fetch)(url, init);
    }) as unknown as typeof fetch;

    const err: unknown = await uploadLessonFile(
      LESSON,
      fakeFile(MULTI_BATCH),
      "video",
      { signal: controller.signal },
      { fetch: fetchMock, put },
    ).catch((e) => e);

    // Still reads as a plain cancel to the caller — no UploadError, no
    // message to show. This settles BEFORE the fire-and-forget abort call
    // below is even guaranteed to have finished — that is the point.
    expect(isUploadCancelled(err)).toBe(true);
    expect(err).not.toBeInstanceOf(UploadError);

    // But it is NOT silent — a human can find the leak from the console,
    // once the detached abort call (not awaited by the promise above) has
    // had a moment to finish.
    for (let i = 0; i < 20 && !errorSpy.mock.calls.some((c) => String(c[0]).includes("abort refused")); i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(
      errorSpy.mock.calls.some((c) => String(c[0]).includes("abort refused")),
    ).toBe(true);
    errorSpy.mockRestore();
  });

  it("cancelling resolves without waiting on the abort call — cleanup is fire-and-forget, not a blocker", async () => {
    const f = makeFetch({ size: MULTI_BATCH });
    const controller = new AbortController();
    const put: PutWithProgress = async ({ url }) => {
      if (partNumberOf(url) === 2) {
        controller.abort();
        throw new UploadCancelledError();
      }
      return { status: 200, etag: `"e${partNumberOf(url)}"` };
    };
    // The abort request never resolves — if the uploader waited on it, this
    // test would time out instead of finishing quickly.
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === `${BASE}/abort`) return new Promise<Response>(() => {});
      return (f.fetch as unknown as typeof fetch)(url, init);
    }) as unknown as typeof fetch;

    const err: unknown = await uploadLessonFile(
      LESSON,
      fakeFile(MULTI_BATCH),
      "video",
      { signal: controller.signal },
      { fetch: fetchMock, put },
    ).catch((e) => e);

    expect(isUploadCancelled(err)).toBe(true);
  });
});

describe("finalization is visible — the 'stuck at 100%' report", () => {
  /**
   * Byte progress reaches 100 when the last part leaves the browser, but the
   * upload is NOT done: CompleteMultipartUpload still assembles every part
   * server-side, which on a multi-GB file takes real time. With only
   * `onProgress`, a caller can show nothing but "100%" through that window, so
   * a slow finalize and a dead one look identical — exactly how a 2 GB upload
   * was reported as stuck.
   *
   * `onFinalizing` must fire AFTER the last byte and BEFORE complete resolves.
   */
  it("fires onFinalizing after the last part and before complete finishes", async () => {
    const size = 40 * MiB;
    const f = makeFetch({ size });
    const order: string[] = [];

    const fetchSpy = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/multipart/complete")) order.push("complete");
      return (f.fetch as unknown as typeof fetch)(url, init);
    }) as unknown as typeof fetch;

    await uploadLessonFile(LESSON, fakeFile(size), "video", {
      onFinalizing: () => order.push("finalizing"),
    }, { fetch: fetchSpy, put: okPut() });

    expect(order).toEqual(["finalizing", "complete"]);
  });

  it("does not fire onFinalizing when the upload is cancelled before the last part", async () => {
    const size = 40 * MiB;
    const controller = new AbortController();
    const f = makeFetch({ size });
    const onFinalizing = vi.fn();

    await expect(
      uploadLessonFile(LESSON, fakeFile(size), "video", {
        signal: controller.signal,
        onFinalizing,
      }, {
        fetch: f.fetch,
        put: async () => {
          controller.abort();
          throw new UploadCancelledError();
        },
      }),
    ).rejects.toSatisfy(isUploadCancelled);

    expect(onFinalizing).not.toHaveBeenCalled();
  });
});
