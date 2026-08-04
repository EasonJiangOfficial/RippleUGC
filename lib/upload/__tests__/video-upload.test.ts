/**
 * The shared client uploader: routing, concurrency, retry, ETag collection,
 * progress honesty, and — the reason this ticket exists — real cancellation.
 *
 * Two behaviours here are load-bearing beyond correctness:
 *
 *  - CANCEL MUST ABORT THE MULTIPART UPLOAD. Parts already pushed to an
 *    incomplete multipart upload are stored and billed by S3 indefinitely.
 *    "Cancel worked from the user's point of view" is not enough; the abort
 *    call is what stops the charge, so it is asserted on every failure path.
 *  - CANCEL IS NOT AN ERROR. It surfaces as `UploadCancelledError` so callers
 *    can avoid a toast that tells the user their own click failed.
 *
 * Network primitives are injected, so none of this touches XHR or S3.
 */
import { describe, it, expect, vi } from "vitest";
import {
  UploadCancelledError,
  isUploadCancelled,
  uploadVideoFile,
  type PutWithProgress,
  type UploadableFile,
} from "@/lib/upload/video-upload";
import { MULTIPART_THRESHOLD_BYTES, planParts } from "@/lib/upload/part-plan";

const MiB = 1024 * 1024;

function fakeFile(size: number, name = "0723.mov", type = "video/quicktime"): UploadableFile {
  return {
    name,
    type,
    size,
    // The real `Blob` content is irrelevant — only the byte RANGE matters,
    // which is what the presigned part signature binds.
    slice: (start: number, end: number) => ({ start, end, size: end - start }) as unknown as Blob,
  };
}

/** Part number encoded into the URL so the fake `put` knows which part it got. */
function partUrl(n: number) {
  return `https://s3.example/part?partNumber=${n}`;
}
function partNumberOf(url: string) {
  return Number(new URL(url).searchParams.get("partNumber"));
}

type FetchCall = { url: string; body: Record<string, unknown> };

/**
 * A fake `fetch` for the three upload routes. Records every call so the tests
 * can assert which routes were hit, in what order, with what payload.
 */
function makeFetch(opts: { size: number; completeOk?: boolean; createOk?: boolean } ) {
  const calls: FetchCall[] = [];
  const parts = planParts(opts.size).map((p) => ({
    partNumber: p.partNumber,
    start: p.start,
    end: p.end,
    url: partUrl(p.partNumber),
  }));

  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    calls.push({ url: href, body: JSON.parse(String(init?.body ?? "{}")) });

    if (href === "/api/videos/presign") {
      return new Response(
        JSON.stringify({ videoId: "vid_single", uploadUrl: "https://s3.example/single-put" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (href === "/api/videos/multipart/create") {
      if (opts.createOk === false) {
        return new Response(JSON.stringify({ error: "Daily upload limit reached" }), {
          status: 429,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ videoId: "vid_mp", uploadId: "upload-1", partSize: 16 * MiB, parts }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (href === "/api/videos/multipart/complete") {
      return opts.completeOk === false
        ? new Response(JSON.stringify({ error: "assemble failed" }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
          })
        : new Response(JSON.stringify({ videoId: "vid_mp" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
    }
    if (href === "/api/videos/multipart/abort") {
      return new Response(JSON.stringify({ aborted: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`unexpected fetch: ${href}`);
  }) as unknown as typeof fetch;

  const urlsHit = () => calls.map((c) => c.url);
  return { fetch: fetchMock, calls, urlsHit, parts };
}

/** A `put` that succeeds, reporting full byte progress for each part. */
const okPut =
  (etagFor: (n: number) => string | null = (n) => `"etag-${n}"`): PutWithProgress =>
  async ({ url, body, onProgress }) => {
    const n = url.includes("partNumber") ? partNumberOf(url) : 1;
    onProgress?.((body as unknown as { size: number }).size);
    return { status: 200, etag: etagFor(n) };
  };

describe("routing by size", () => {
  it("keeps a small file on the single presigned PUT and never starts a multipart upload", async () => {
    const f = makeFetch({ size: 4 * MiB });
    const res = await uploadVideoFile(fakeFile(4 * MiB), {}, { fetch: f.fetch, put: okPut() });

    expect(res.videoId).toBe("vid_single");
    expect(f.urlsHit()).toEqual(["/api/videos/presign"]);
    expect(f.urlsHit()).not.toContain("/api/videos/multipart/create");
  });

  it("binds the declared content type on the single PUT (the #131 signature covers it)", async () => {
    const put = vi.fn(okPut());
    const f = makeFetch({ size: 4 * MiB });
    await uploadVideoFile(fakeFile(4 * MiB), {}, { fetch: f.fetch, put });
    expect(put.mock.calls[0][0].contentType).toBe("video/quicktime");
  });

  it("sends a large file through multipart create -> parts -> complete", async () => {
    const size = 100 * MiB;
    const f = makeFetch({ size });
    const put = vi.fn(okPut());
    const res = await uploadVideoFile(fakeFile(size), {}, { fetch: f.fetch, put });

    expect(res.videoId).toBe("vid_mp");
    expect(put).toHaveBeenCalledTimes(7); // 6 x 16 MiB + 4 MiB remainder
    expect(f.urlsHit()).toEqual([
      "/api/videos/multipart/create",
      "/api/videos/multipart/complete",
    ]);
  });

  it("declares the real filename, type and size to the create route", async () => {
    const size = 222 * MiB;
    const f = makeFetch({ size });
    await uploadVideoFile(fakeFile(size), {}, { fetch: f.fetch, put: okPut() });
    expect(f.calls[0].body).toEqual({
      filename: "0723.mov",
      contentType: "video/quicktime",
      sizeBytes: size,
    });
  });

  it("slices exactly the byte ranges the server signed", async () => {
    const size = 100 * MiB;
    const f = makeFetch({ size });
    const put = vi.fn(okPut());
    await uploadVideoFile(fakeFile(size), {}, { fetch: f.fetch, put });

    const sent = put.mock.calls
      .map((c) => c[0].body as unknown as { start: number; end: number })
      .sort((a, b) => a.start - b.start);
    expect(sent[0]).toMatchObject({ start: 0, end: 16 * MiB });
    expect(sent[sent.length - 1].end).toBe(size);
    // Contiguous, no gaps — a one-byte drift fails every part signature.
    for (let i = 1; i < sent.length; i++) expect(sent[i].start).toBe(sent[i - 1].end);
  });
});

describe("ETag collection", () => {
  it("sends ETags in ascending part order even when parts finish out of order", async () => {
    const size = 100 * MiB;
    const f = makeFetch({ size });
    // Make LOW part numbers slow so completion order is the reverse of part
    // order — the realistic case, since parts upload concurrently.
    const put: PutWithProgress = async ({ url, body, onProgress }) => {
      const n = partNumberOf(url);
      await new Promise((r) => setTimeout(r, (8 - n) * 5));
      onProgress?.((body as unknown as { size: number }).size);
      return { status: 200, etag: `"etag-${n}"` };
    };

    await uploadVideoFile(fakeFile(size), {}, { fetch: f.fetch, put });

    const completeBody = f.calls.find((c) => c.url.endsWith("/complete"))!.body as {
      parts: { partNumber: number; etag: string }[];
    };
    expect(completeBody.parts.map((p) => p.partNumber)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(completeBody.parts.map((p) => p.etag)).toEqual([
      '"etag-1"', '"etag-2"', '"etag-3"', '"etag-4"', '"etag-5"', '"etag-6"', '"etag-7"',
    ]);
  });

  it("still completes when the browser cannot read ETag (bucket CORS without ExposeHeaders)", async () => {
    // A cross-origin XHR returns null for ETag unless the bucket exposes it.
    // The client must NOT treat that as fatal — the complete route falls back
    // to S3's own ListParts.
    const size = 100 * MiB;
    const f = makeFetch({ size });
    const res = await uploadVideoFile(
      fakeFile(size),
      {},
      { fetch: f.fetch, put: okPut(() => null) },
    );

    expect(res.videoId).toBe("vid_mp");
    const completeBody = f.calls.find((c) => c.url.endsWith("/complete"))!.body as {
      parts: { partNumber: number; etag: string | null }[];
    };
    expect(completeBody.parts).toHaveLength(7);
    expect(completeBody.parts.every((p) => p.etag === null)).toBe(true);
  });

  it("sends the uploadId the create route issued", async () => {
    const size = 100 * MiB;
    const f = makeFetch({ size });
    await uploadVideoFile(fakeFile(size), {}, { fetch: f.fetch, put: okPut() });
    const completeBody = f.calls.find((c) => c.url.endsWith("/complete"))!.body;
    expect(completeBody).toMatchObject({ videoId: "vid_mp", uploadId: "upload-1" });
  });
});

describe("progress aggregation", () => {
  it("reports a monotonic 0-100 that ends at exactly 100", async () => {
    const size = 100 * MiB;
    const f = makeFetch({ size });
    const seen: number[] = [];
    await uploadVideoFile(
      fakeFile(size),
      { onProgress: (p) => seen.push(p) },
      { fetch: f.fetch, put: okPut() },
    );

    expect(seen.length).toBeGreaterThan(1);
    expect(seen[seen.length - 1]).toBe(100);
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...seen)).toBeLessThanOrEqual(100);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
  });

  it("reports real bytes on the single-PUT path too (it previously had none)", async () => {
    const f = makeFetch({ size: 4 * MiB });
    const seen: number[] = [];
    await uploadVideoFile(
      fakeFile(4 * MiB),
      { onProgress: (p) => seen.push(p) },
      { fetch: f.fetch, put: okPut() },
    );
    expect(seen).toContain(100);
  });

  it("does not double-count a retried part's bytes", async () => {
    const size = 100 * MiB;
    const f = makeFetch({ size });
    let failedOnce = false;
    const put: PutWithProgress = async ({ url, body, onProgress }) => {
      const n = partNumberOf(url);
      const bytes = (body as unknown as { size: number }).size;
      if (n === 3 && !failedOnce) {
        failedOnce = true;
        // Report half the bytes, THEN fail — the retry re-sends from zero, so
        // those bytes must not remain in the aggregate.
        onProgress?.(bytes / 2);
        throw new Error("connection reset");
      }
      onProgress?.(bytes);
      return { status: 200, etag: `"etag-${n}"` };
    };

    const seen: number[] = [];
    await uploadVideoFile(
      fakeFile(size),
      { onProgress: (p) => seen.push(p) },
      { fetch: f.fetch, put },
    );

    expect(Math.max(...seen)).toBe(100);
    expect(seen[seen.length - 1]).toBe(100);
  });
});

describe("per-part retry", () => {
  it("retries a failing part and still finishes the upload", async () => {
    const size = 100 * MiB;
    const f = makeFetch({ size });
    const attempts = new Map<number, number>();
    const put: PutWithProgress = async ({ url, body, onProgress }) => {
      const n = partNumberOf(url);
      const tries = (attempts.get(n) ?? 0) + 1;
      attempts.set(n, tries);
      if (n === 2 && tries < 3) throw new Error("connection reset");
      onProgress?.((body as unknown as { size: number }).size);
      return { status: 200, etag: `"etag-${n}"` };
    };

    const res = await uploadVideoFile(fakeFile(size), {}, { fetch: f.fetch, put });

    expect(res.videoId).toBe("vid_mp");
    expect(attempts.get(2)).toBe(3); // failed twice, succeeded on the third
    expect(f.urlsHit()).toContain("/api/videos/multipart/complete");
    expect(f.urlsHit()).not.toContain("/api/videos/multipart/abort");
  });

  it("gives up after 3 attempts, fails the upload, AND aborts so the parts stop billing", async () => {
    const size = 100 * MiB;
    const f = makeFetch({ size });
    const attempts = new Map<number, number>();
    const put: PutWithProgress = async ({ url, body, onProgress }) => {
      const n = partNumberOf(url);
      attempts.set(n, (attempts.get(n) ?? 0) + 1);
      if (n === 2) throw new Error("connection reset");
      onProgress?.((body as unknown as { size: number }).size);
      return { status: 200, etag: `"etag-${n}"` };
    };

    await expect(
      uploadVideoFile(fakeFile(size), {}, { fetch: f.fetch, put }),
    ).rejects.toThrow(/connection reset/);

    expect(attempts.get(2)).toBe(3); // not 4 — MAX_PART_ATTEMPTS is total tries
    expect(f.urlsHit()).toContain("/api/videos/multipart/abort");
    expect(f.urlsHit()).not.toContain("/api/videos/multipart/complete");
    const abortBody = f.calls.find((c) => c.url.endsWith("/abort"))!.body;
    expect(abortBody).toEqual({ videoId: "vid_mp", uploadId: "upload-1" });
  });

  it("aborts when the complete call itself fails", async () => {
    const size = 100 * MiB;
    const f = makeFetch({ size, completeOk: false });
    await expect(
      uploadVideoFile(fakeFile(size), {}, { fetch: f.fetch, put: okPut() }),
    ).rejects.toThrow(/assemble failed/);
    expect(f.urlsHit()).toContain("/api/videos/multipart/abort");
  });
});

describe("cancellation", () => {
  it("aborts the multipart upload on the server when the user cancels mid-transfer", async () => {
    const size = 222 * MiB;
    const f = makeFetch({ size });
    const controller = new AbortController();

    // A `put` that hangs until the signal fires, like a real in-flight XHR.
    const put: PutWithProgress = ({ signal }) =>
      new Promise((_resolve, reject) => {
        if (signal?.aborted) return reject(new UploadCancelledError());
        signal?.addEventListener("abort", () => reject(new UploadCancelledError()));
      });

    const promise = uploadVideoFile(fakeFile(size), { signal: controller.signal }, {
      fetch: f.fetch,
      put,
    });
    // Let create resolve and the part workers start before cancelling.
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();

    await expect(promise).rejects.toBeInstanceOf(UploadCancelledError);

    // THE POINT OF THE TEST: without this call the already-uploaded parts are
    // stored and billed by S3 forever.
    expect(f.urlsHit()).toContain("/api/videos/multipart/abort");
    expect(f.calls.find((c) => c.url.endsWith("/abort"))!.body).toEqual({
      videoId: "vid_mp",
      uploadId: "upload-1",
    });
    expect(f.urlsHit()).not.toContain("/api/videos/multipart/complete");
  });

  it("does not retry a cancelled part — a cancel is final, not a transient failure", async () => {
    const size = 100 * MiB;
    const f = makeFetch({ size });
    const controller = new AbortController();
    const attempts = new Map<number, number>();

    const put: PutWithProgress = ({ url, signal }) =>
      new Promise((_resolve, reject) => {
        const n = partNumberOf(url);
        attempts.set(n, (attempts.get(n) ?? 0) + 1);
        signal?.addEventListener("abort", () => reject(new UploadCancelledError()));
      });

    const promise = uploadVideoFile(fakeFile(size), { signal: controller.signal }, {
      fetch: f.fetch,
      put,
    });
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    await expect(promise).rejects.toBeInstanceOf(UploadCancelledError);

    for (const tries of attempts.values()) expect(tries).toBe(1);
  });

  it("reports cancellation as cancelled, not as a failure the caller should toast", async () => {
    const size = 100 * MiB;
    const f = makeFetch({ size });
    const controller = new AbortController();
    controller.abort();

    const err = await uploadVideoFile(fakeFile(size), { signal: controller.signal }, {
      fetch: f.fetch,
      put: okPut(),
    }).catch((e) => e);

    expect(isUploadCancelled(err)).toBe(true);
    expect(err).toBeInstanceOf(UploadCancelledError);
  });

  it("cancels a small single-PUT upload too", async () => {
    const f = makeFetch({ size: 4 * MiB });
    const controller = new AbortController();
    const put: PutWithProgress = ({ signal }) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new UploadCancelledError()));
      });

    const promise = uploadVideoFile(fakeFile(4 * MiB), { signal: controller.signal }, {
      fetch: f.fetch,
      put,
    });
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    await expect(promise).rejects.toBeInstanceOf(UploadCancelledError);
  });

  it("passes the abort request WITHOUT the caller's signal, so cleanup survives the cancel", async () => {
    const size = 100 * MiB;
    const controller = new AbortController();
    const f = makeFetch({ size });
    const seenInits: (RequestInit | undefined)[] = [];
    const wrapped = ((url: string, init?: RequestInit) => {
      seenInits.push(init);
      return (f.fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
    }) as unknown as typeof fetch;

    const put: PutWithProgress = ({ signal }) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new UploadCancelledError()));
      });

    const promise = uploadVideoFile(fakeFile(size), { signal: controller.signal }, {
      fetch: wrapped,
      put,
    });
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    await promise.catch(() => {});

    const abortIndex = f.calls.findIndex((c) => c.url.endsWith("/abort"));
    expect(abortIndex).toBeGreaterThanOrEqual(0);
    expect(seenInits[abortIndex]?.signal).toBeUndefined();
  });
});

describe("create-route failures", () => {
  it("surfaces the server's error message and never starts uploading parts", async () => {
    const size = 100 * MiB;
    const f = makeFetch({ size, createOk: false });
    const put = vi.fn(okPut());

    await expect(
      uploadVideoFile(fakeFile(size), {}, { fetch: f.fetch, put }),
    ).rejects.toThrow(/Daily upload limit reached/);

    expect(put).not.toHaveBeenCalled();
    // Nothing was started, so there is nothing to abort.
    expect(f.urlsHit()).not.toContain("/api/videos/multipart/abort");
  });
});

describe("cancel racing finalization (Codex stop-gate finding)", () => {
  /**
   * The window this closes: every part has landed, the pre-complete
   * `signal.aborted` check has already passed, and the user clicks X while
   * `CompleteMultipartUpload` is in flight.
   *
   * Before the fix the complete `fetch` never received the signal, so the
   * upload finalized anyway and `uploadVideoFile` RESOLVED — reporting success
   * for an upload the user cancelled. Worse, the object now exists, so
   * `AbortMultipartUpload` answers `NoSuchUpload` and frees nothing, while the
   * abort route deletes the Video row — leaving a full object billing forever
   * with nothing in the system pointing at it. The bucket's
   * incomplete-multipart lifecycle rule does not reap a COMPLETED object.
   */
  it("aborts and reports cancellation when the cancel lands during complete", async () => {
    const size = 40 * MiB;
    const controller = new AbortController();
    const f = makeFetch({ size });

    // Fire the cancel exactly when finalization starts — the previously
    // unreachable window.
    const fetchWithRace = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === "/api/videos/multipart/complete") controller.abort();
      return (f.fetch as unknown as typeof fetch)(url, init);
    }) as unknown as typeof fetch;

    await expect(
      uploadVideoFile(
        fakeFile(size),
        { signal: controller.signal },
        { fetch: fetchWithRace, put: okPut() },
      ),
    ).rejects.toSatisfy(isUploadCancelled);

    // The object may now exist, so cleanup is mandatory — this is the call
    // that drives the abort route's delete-the-object fallback.
    expect(
      (fetchWithRace as unknown as { mock: { calls: [string][] } }).mock.calls.map((c) => String(c[0])),
    ).toContain("/api/videos/multipart/abort");
  });

  it("passes the caller's signal to the complete request so a cancel can interrupt it", async () => {
    const size = 40 * MiB;
    const controller = new AbortController();
    const f = makeFetch({ size });
    let completeInit: RequestInit | undefined;

    const spyFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === "/api/videos/multipart/complete") completeInit = init;
      return (f.fetch as unknown as typeof fetch)(url, init);
    }) as unknown as typeof fetch;

    await uploadVideoFile(
      fakeFile(size),
      { signal: controller.signal },
      { fetch: spyFetch, put: okPut() },
    );

    expect(completeInit?.signal).toBe(controller.signal);
  });

  it("still does NOT send the signal on the abort request — cancel must not cancel its own cleanup", async () => {
    const size = 40 * MiB;
    const controller = new AbortController();
    const f = makeFetch({ size, completeOk: false });
    let abortInit: RequestInit | undefined;

    const spyFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === "/api/videos/multipart/abort") abortInit = init;
      return (f.fetch as unknown as typeof fetch)(url, init);
    }) as unknown as typeof fetch;

    await expect(
      uploadVideoFile(
        fakeFile(size),
        { signal: controller.signal },
        { fetch: spyFetch, put: okPut() },
      ),
    ).rejects.toThrow();

    expect(abortInit?.signal).toBeUndefined();
  });
});
