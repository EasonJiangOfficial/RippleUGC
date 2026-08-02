/**
 * The reported bug, end to end: several uploads running at once.
 *
 * `part-budget.test.ts` proves the scheduler in isolation. This file proves the
 * ENGINE is actually wired to it — that `uploadVideoFile` called four times
 * concurrently really does share one ceiling — because a correct semaphore
 * nobody acquires is the exact failure mode this change is most likely to ship.
 *
 * Every number here is the pre-fix behaviour's opposite: before the change, two
 * concurrent uploads issued 10 simultaneous PUTs and four issued 20, of which
 * the browser ran ~6 and queued the rest in issue order — leaving the later
 * uploads reporting 0% because a queued XHR sends no progress events.
 */
import { describe, it, expect } from "vitest";
import { uploadVideoFile, type PutWithProgress, type UploadableFile } from "@/lib/upload/video-upload";
import { UploadCancelledError, isUploadCancelled } from "@/lib/upload/multipart-upload";
import { MAX_CONCURRENT_PARTS, planParts } from "@/lib/upload/part-plan";
import { PartBudget, partBudget } from "@/lib/upload/part-budget";

const MiB = 1024 * 1024;
/** 100 MiB — 7 parts at the 16 MiB target, comfortably more than the budget. */
const SIZE = 100 * MiB;
const PARTS_PER_UPLOAD = planParts(SIZE).length;

const settle = () => new Promise<void>((r) => setTimeout(r, 0));

function fakeFile(size: number): UploadableFile {
  return {
    name: "lesson.mov",
    type: "video/quicktime",
    size,
    slice: (start: number, end: number) => ({ start, end, size: end - start }) as unknown as Blob,
  };
}

/**
 * A `fetch` for the video multipart routes that tags every part URL with which
 * upload it belongs to, so the instrumented `put` can attribute in-flight
 * requests to an upload.
 */
function makeTaggedFetch(tag: string, size: number) {
  const hits: string[] = [];
  const parts = planParts(size).map((p) => ({
    partNumber: p.partNumber,
    start: p.start,
    end: p.end,
    url: `https://s3.example/part?upload=${tag}&partNumber=${p.partNumber}`,
  }));

  const fetchMock = (async (url: string | URL | Request) => {
    const href = String(url);
    hits.push(href);
    if (href === "/api/videos/multipart/create") {
      return new Response(
        JSON.stringify({ videoId: `vid_${tag}`, uploadId: `up_${tag}`, partSize: 16 * MiB, parts }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;

  return { fetch: fetchMock, hits };
}

const tagOf = (url: string) => new URL(url).searchParams.get("upload")!;

/** Watches every PUT: global peak concurrency, plus per-upload starts and finishes. */
function makeWatcher(runPut: (url: string) => Promise<void>) {
  let live = 0;
  let peak = 0;
  const started = new Map<string, number>();
  const finished = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);

  const put: PutWithProgress = async ({ url, body, onProgress }) => {
    const tag = tagOf(url);
    live++;
    peak = Math.max(peak, live);
    bump(started, tag);
    try {
      await runPut(url);
      onProgress?.((body as unknown as { size: number }).size);
      bump(finished, tag);
      return { status: 200, etag: `"e"` };
    } finally {
      live--;
    }
  };

  return {
    put,
    get peak() {
      return peak;
    },
    get live() {
      return live;
    },
    started,
    finished,
  };
}

describe("the global budget binds across uploads", () => {
  it("keeps TWO simultaneous uploads inside one shared ceiling — on the DEFAULT budget, no injection", async () => {
    // Deliberately does NOT pass `budget`, so this exercises the singleton the
    // browser actually gets. If the wiring regressed, peak would be 10.
    const w = makeWatcher(() => settle());
    const a = makeTaggedFetch("a", SIZE);
    const b = makeTaggedFetch("b", SIZE);

    await Promise.all([
      uploadVideoFile(fakeFile(SIZE), {}, { fetch: a.fetch, put: w.put }),
      uploadVideoFile(fakeFile(SIZE), {}, { fetch: b.fetch, put: w.put }),
    ]);

    expect(w.peak).toBe(MAX_CONCURRENT_PARTS);
    expect(w.started.get("a")).toBe(PARTS_PER_UPLOAD);
    expect(w.started.get("b")).toBe(PARTS_PER_UPLOAD);
    // Nothing stranded: the singleton is usable by the next upload in the tab.
    expect(partBudget.inFlight).toBe(0);
    expect(partBudget.queued).toBe(0);
  });

  it("still gives a LONE upload the whole budget — the single-file case is not slowed down", async () => {
    const w = makeWatcher(() => settle());
    const a = makeTaggedFetch("solo", SIZE);
    await uploadVideoFile(fakeFile(SIZE), {}, { fetch: a.fetch, put: w.put });
    expect(w.peak).toBe(MAX_CONCURRENT_PARTS);
  });

  it("holds FOUR simultaneous uploads to the same ceiling and starves none of them", async () => {
    const budget = new PartBudget(MAX_CONCURRENT_PARTS);
    const w = makeWatcher(() => settle());
    const tags = ["v1", "v2", "v3", "v4"];
    /** Per-upload finished counts at the instant the first upload completes. */
    let atFirstFinish: Record<string, number> | null = null;

    const uploads = tags.map((tag) => {
      const f = makeTaggedFetch(tag, SIZE);
      return uploadVideoFile(fakeFile(SIZE), {}, { fetch: f.fetch, put: w.put, budget }).then(() => {
        if (atFirstFinish === null) atFirstFinish = Object.fromEntries(w.finished);
      });
    });
    await Promise.all(uploads);

    // Four files no longer ask for 4 x 5 = 20 simultaneous PUTs.
    expect(w.peak).toBe(MAX_CONCURRENT_PARTS);
    expect(w.peak).toBeLessThan(tags.length * MAX_CONCURRENT_PARTS);

    // THE REPORTED SYMPTOM, asserted away: when the first video finishes, the
    // other three are NOT sitting on zero transferred parts. Pre-fix, the
    // browser's FIFO socket queue is what produced 1% / 0% / 0% / 0%.
    for (const tag of tags) {
      expect(atFirstFinish![tag] ?? 0).toBeGreaterThan(0);
    }
    for (const tag of tags) expect(w.finished.get(tag)).toBe(PARTS_PER_UPLOAD);
    expect(budget.inFlight).toBe(0);
  });
});

describe("cancelling an upload whose parts are all queued", () => {
  it("aborts immediately and releases its place, without waiting on the busy upload's in-flight parts", async () => {
    const budget = new PartBudget(MAX_CONCURRENT_PARTS);

    // Upload "hog" holds every slot with parts that never land, like a real
    // in-flight XHR on a slow uplink.
    let releaseHog = () => {};
    const hogGate = new Promise<void>((r) => {
      releaseHog = r;
    });
    const hogPut: PutWithProgress = async ({ body, onProgress, signal }) => {
      await new Promise<void>((resolve, reject) => {
        void hogGate.then(resolve);
        signal?.addEventListener("abort", () => reject(new UploadCancelledError()));
      });
      onProgress?.((body as unknown as { size: number }).size);
      return { status: 200, etag: `"e"` };
    };

    const hogFetch = makeTaggedFetch("hog", SIZE);
    const hog = uploadVideoFile(fakeFile(SIZE), {}, {
      fetch: hogFetch.fetch,
      put: hogPut,
      budget,
    });

    // Let "hog" claim the budget before the second upload starts.
    await settle();
    expect(budget.inFlight).toBe(MAX_CONCURRENT_PARTS);

    // Upload "late" starts. Every one of its workers queues; not one of its
    // parts has been handed to `put`.
    let latePuts = 0;
    const latePut: PutWithProgress = async () => {
      latePuts++;
      return { status: 200, etag: null };
    };
    const lateFetch = makeTaggedFetch("late", SIZE);
    const controller = new AbortController();
    const late = uploadVideoFile(fakeFile(SIZE), { signal: controller.signal }, {
      fetch: lateFetch.fetch,
      put: latePut,
      budget,
    });
    await settle();
    expect(latePuts).toBe(0);
    expect(budget.queued).toBeGreaterThan(0);

    // The user hits X on the queued upload.
    controller.abort();
    const err = await late.catch((e) => e);

    // It came back cancelled while "hog" still holds all five slots — the abort
    // was not gated on another upload's in-flight part.
    expect(isUploadCancelled(err)).toBe(true);
    expect(budget.inFlight).toBe(MAX_CONCURRENT_PARTS);
    expect(latePuts).toBe(0);
    // And it told S3 to discard the upload, so the created parts stop billing.
    expect(lateFetch.hits).toContain("/api/videos/multipart/abort");
    expect(lateFetch.hits).not.toContain("/api/videos/multipart/complete");
    // The cancelled waiters left nothing behind for the surviving upload.
    expect(budget.queued).toBe(0);

    releaseHog();
    await hog;
    expect(budget.inFlight).toBe(0);
  });
});
