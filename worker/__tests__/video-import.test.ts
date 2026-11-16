import { describe, expect, it, vi } from "vitest";
import { UnrecoverableError } from "bullmq";
import { SafeFetchError, type SafeFetchResult } from "@/lib/net/safe-fetch";
import {
  createVideoAndCountWith, DRIVE_MAX_REDIRECTS, driveConfirmUrl, dispositionFilename, runVideoImport, sniffVideoMime, toJobError, URL_MAX_REDIRECTS,
  VideoImportError, type FetchOptions, type VideoImportDeps,
} from "../video-import-job";

const mp4 = () => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(64, 1)]);
const mov = () => Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from("ftypqt  "), Buffer.alloc(64, 1)]);
// EBML header (size 0x9f) whose DocType element (0x4282, size 4) is "webm".
const ebml = (docType: string) => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80 | (3 + docType.length), 0x42, 0x82, 0x80 | docType.length]), Buffer.from(docType), Buffer.alloc(32)]);
const webm = () => ebml("webm");
const pdf = () => Buffer.from("%PDF-1.7\n%âãÏÓ\n1 0 obj\n<<>>\nendobj\n");
const ok = (url: string, body: Buffer, headers: Record<string, string> = {}): SafeFetchResult => ({ status: 200, headers, head: body, size: body.length, url });

const JOB = "imp123imp123imp123imp1";
function deps(responses: Record<string, SafeFetchResult | Error>, extra: Partial<VideoImportDeps> = {}) {
  let files = 0;
  const d = {
    fetch: vi.fn(async (url: string, _options: FetchOptions) => {
      const r = responses[url];
      if (!r) throw new Error(`unexpected fetch ${url}`);
      if (r instanceof Error) throw r;
      return r;
    }),
    findVideo: vi.fn(async (_id: string): Promise<{ userId: string } | null> => null),
    canUpload: vi.fn(async (_userId: string): Promise<{ allowed: true } | { allowed: false; reason: string }> => ({ allowed: true })),
    upload: vi.fn(async (_path: string, _localPath: string, _type: string) => {}),
    deleteObject: vi.fn(async (_path: string) => {}),
    createVideoAndCount: vi.fn(async (_data: unknown) => {}),
    tempFile: vi.fn(() => `/tmp/video-import-test-${files++}`),
    removeFile: vi.fn(async (_path: string) => {}),
    ...extra,
  };
  return d;
}
const URL_JOB = { userId: "user-1", source: { kind: "url" as const, url: "https://files.example.com/clip" } };
const DRIVE_ID = "1AbCdEfGhIjKlMnOp";
const DRIVE_JOB = { userId: "user-1", source: { kind: "drive" as const, url: `https://drive.google.com/file/d/${DRIVE_ID}/view?usp=sharing` } };
const UC = `https://drive.google.com/uc?export=download&id=${DRIVE_ID}`;

describe("runVideoImport", () => {
  it("streams the file to storage, creates the row with the real MIME and counts once", async () => {
    const d = deps({ [URL_JOB.source.url]: ok(URL_JOB.source.url, mov(), { "content-disposition": 'attachment; filename="My Clip.mov"' }) });
    await expect(runVideoImport(URL_JOB, JOB, d)).resolves.toEqual({ videoId: JOB });
    expect(d.fetch).toHaveBeenCalledWith(URL_JOB.source.url, { file: "/tmp/video-import-test-0", maxRedirects: URL_MAX_REDIRECTS });
    expect(d.upload).toHaveBeenCalledWith(`user-1/${JOB}.mov`, "/tmp/video-import-test-0", "video/quicktime");
    expect(d.createVideoAndCount).toHaveBeenCalledExactlyOnceWith({ id: JOB, userId: "user-1", filename: "My Clip.mov", storagePath: `user-1/${JOB}.mov`, sizeBytes: BigInt(mov().length), mimeType: "video/quicktime" });
    expect(d.removeFile).toHaveBeenCalledWith("/tmp/video-import-test-0");
  });

  it("is idempotent: a Video already made by an earlier attempt is returned with no download, upload or count", async () => {
    const d = deps({}, { findVideo: vi.fn(async () => ({ userId: "user-1" })) });
    await expect(runVideoImport(URL_JOB, JOB, d)).resolves.toEqual({ videoId: JOB });
    expect(d.findVideo).toHaveBeenCalledWith(JOB);
    expect(d.fetch).not.toHaveBeenCalled();
    expect(d.upload).not.toHaveBeenCalled();
    expect(d.createVideoAndCount).not.toHaveBeenCalled();
  });

  it("uses the same videoId and storage key on every attempt", async () => {
    const paths: string[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const d = deps({ [URL_JOB.source.url]: ok(URL_JOB.source.url, mp4()) });
      await runVideoImport(URL_JOB, JOB, d);
      paths.push(vi.mocked(d.upload).mock.calls[0][0]);
    }
    expect(paths).toEqual([`user-1/${JOB}.mp4`, `user-1/${JOB}.mp4`]);
  });

  it("deletes the uploaded object when the row cannot be created, and still deletes the temp file", async () => {
    const d = deps({ [URL_JOB.source.url]: ok(URL_JOB.source.url, mp4()) }, { createVideoAndCount: vi.fn(async () => { throw new Error("db down"); }) });
    await expect(runVideoImport(URL_JOB, JOB, d)).rejects.toThrow("db down");
    expect(d.deleteObject).toHaveBeenCalledWith(`user-1/${JOB}.mp4`);
    expect(d.removeFile).toHaveBeenCalled();
  });

  it("refuses a job id that is not a safe video id", async () => {
    await expect(runVideoImport(URL_JOB, "1", deps({}))).rejects.toMatchObject({ retryable: false });
  });

  it("stores webm as video/webm and falls back to imported-video.mp4", async () => {
    const d = deps({ [URL_JOB.source.url]: ok(URL_JOB.source.url, webm()) });
    await runVideoImport(URL_JOB, JOB, d);
    expect(d.createVideoAndCount).toHaveBeenCalledWith(expect.objectContaining({ filename: "imported-video.mp4", mimeType: "video/webm", storagePath: `user-1/${JOB}.webm` }));
  });

  it.each([
    ["HTML", Buffer.from("<!doctype html><html><body>Sign in</body></html>")],
    ["JSON", Buffer.from('{"error":"nope"}')],
    ["PDF bytes", pdf()],
    ["a HEIC picture", Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic"), Buffer.alloc(16)])],
    ["an empty body", Buffer.alloc(0)],
  ])("refuses %s as not a video and stores nothing", async (_label, body) => {
    const d = deps({ [URL_JOB.source.url]: ok(URL_JOB.source.url, body, { "content-type": "video/mp4" }) });
    await expect(runVideoImport(URL_JOB, JOB, d)).rejects.toMatchObject({ message: "That link is not a video", retryable: false });
    expect(d.upload).not.toHaveBeenCalled();
    expect(d.createVideoAndCount).not.toHaveBeenCalled();
    expect(d.removeFile).toHaveBeenCalled();
  });

  it("refuses over the upload cap with the plan message, before any download", async () => {
    const d = deps({}, { canUpload: vi.fn(async () => ({ allowed: false as const, reason: "Daily limit reached" })) });
    await expect(runVideoImport(URL_JOB, JOB, d)).rejects.toMatchObject({ message: "You have reached today's upload limit. Upgrade or try again tomorrow.", retryable: false });
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it.each([
    [new SafeFetchError("blocked", "x"), "That address is not allowed", false],
    [new SafeFetchError("not_found", "x"), "That link's address doesn't exist.", false],
    [new SafeFetchError("too_large", "x"), "Over 500 MB", false],
    [new SafeFetchError("timeout", "x"), "Download timed out", true],
    [new SafeFetchError("network", "x"), "Could not download that link", true],
  ])("maps fetch failure %s", async (error, message, retryable) => {
    await expect(runVideoImport(URL_JOB, JOB, deps({ [URL_JOB.source.url]: error }))).rejects.toMatchObject({ message, retryable });
  });

  it("does not retry a 404 but retries a 503", async () => {
    await expect(runVideoImport(URL_JOB, JOB, deps({ [URL_JOB.source.url]: { ...ok(URL_JOB.source.url, Buffer.alloc(0)), status: 404 } }))).rejects.toMatchObject({ retryable: false });
    await expect(runVideoImport(URL_JOB, JOB, deps({ [URL_JOB.source.url]: { ...ok(URL_JOB.source.url, Buffer.alloc(0)), status: 503 } }))).rejects.toMatchObject({ retryable: true });
  });
});

describe("Drive", () => {
  it("downloads a small shared file directly, allowing Drive's longer redirect chain", async () => {
    const d = deps({ [UC]: ok("https://drive.usercontent.google.com/download?id=x", mp4(), { "content-disposition": "attachment; filename*=UTF-8''take%201.mp4" }) });
    await runVideoImport(DRIVE_JOB, JOB, d);
    expect(d.fetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(d.fetch).mock.calls[0][1].maxRedirects).toBe(DRIVE_MAX_REDIRECTS);
    expect(DRIVE_MAX_REDIRECTS).toBe(5);
    expect(d.createVideoAndCount).toHaveBeenCalledWith(expect.objectContaining({ filename: "take 1.mp4", mimeType: "video/mp4" }));
  });

  it("follows the virus-scan confirm form once, into a second temp file, and removes both", async () => {
    const page = `<!DOCTYPE html><html><body><span class="uc-name-size"><a href="/open?id=${DRIVE_ID}">Big &amp; Long.mp4</a> (612M)</span>
      <form id="download-form" action="https://drive.usercontent.google.com/download" method="get">
      <input type="submit" value="Download anyway"/><input type="hidden" name="id" value="${DRIVE_ID}">
      <input type="hidden" name="export" value="download"><input type="hidden" name="confirm" value="t"><input type="hidden" name="uuid" value="abc-123"></form></body></html>`;
    const confirmed = `https://drive.usercontent.google.com/download?id=${DRIVE_ID}&export=download&confirm=t&uuid=abc-123`;
    const d = deps({
      [UC]: ok(`https://drive.usercontent.google.com/download?id=${DRIVE_ID}&export=download`, Buffer.from(page), { "content-type": "text/html" }),
      [confirmed]: ok(confirmed, mp4()),
    });
    await expect(runVideoImport(DRIVE_JOB, JOB, d)).resolves.toEqual({ videoId: JOB });
    expect(vi.mocked(d.fetch).mock.calls.map(c => c[0])).toEqual([UC, confirmed]);
    expect(d.upload).toHaveBeenCalledWith(`user-1/${JOB}.mp4`, "/tmp/video-import-test-1", "video/mp4");
    expect(d.createVideoAndCount).toHaveBeenCalledWith(expect.objectContaining({ filename: "Big & Long.mp4" }));
    expect(vi.mocked(d.removeFile).mock.calls.map(c => c[0]).sort()).toEqual(["/tmp/video-import-test-0", "/tmp/video-import-test-1"]);
  });

  it("follows the older confirm-token page by adding &confirm=", () => {
    const page = `<html><a id="uc-download-link" href="/uc?export=download&amp;confirm=AbC_9&amp;id=${DRIVE_ID}">Download anyway</a></html>`;
    expect(driveConfirmUrl(page, UC)).toBe(`${UC}&confirm=AbC_9`);
  });

  it("does not follow a second confirm page", async () => {
    const page = Buffer.from('<form id="download-form" action="https://drive.usercontent.google.com/download"><input type="hidden" name="confirm" value="t"></form>');
    const next = "https://drive.usercontent.google.com/download?confirm=t";
    const d = deps({ [UC]: ok(UC, page), [next]: ok(next, page) });
    await expect(runVideoImport(DRIVE_JOB, JOB, d)).rejects.toMatchObject({ message: "That link is not a video" });
    expect(d.fetch).toHaveBeenCalledTimes(2);
  });

  it("refuses a confirm form that points off Google", () => {
    expect(driveConfirmUrl('<form id="download-form" action="https://evil.example/x"></form>', UC)).toBeNull();
  });

  it("says the file is not shared when Drive ends on the sign-in page or a 403", async () => {
    const signIn = deps({ [UC]: ok("https://accounts.google.com/v3/signin/identifier?continue=x", Buffer.from("<html>Sign in</html>")) });
    await expect(runVideoImport(DRIVE_JOB, JOB, signIn)).rejects.toMatchObject({ message: "That Drive file is not shared as 'Anyone with the link'" });
    const forbidden = deps({ [UC]: { ...ok(UC, Buffer.from("<html></html>")), status: 403 } });
    await expect(runVideoImport(DRIVE_JOB, JOB, forbidden)).rejects.toMatchObject({ message: "That Drive file is not shared as 'Anyone with the link'", retryable: false });
  });
});

describe("helpers", () => {
  it("sniffs the containers", () => {
    expect(sniffVideoMime(mp4())).toBe("video/mp4");
    expect(sniffVideoMime(mov())).toBe("video/quicktime");
    expect(sniffVideoMime(webm())).toBe("video/webm");
    expect(sniffVideoMime(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("AVI LIST")]))).toBe("video/x-msvideo");
    expect(sniffVideoMime(pdf())).toBeNull();
  });
  it.each(["moov", "mdat", "wide", "free", "skip"])("accepts classic QuickTime starting with %s", atom => {
    expect(sniffVideoMime(Buffer.concat([Buffer.from([0, 0, 0, 8]), Buffer.from(atom), Buffer.alloc(16)]))).toBe("video/quicktime");
  });
  it.each(["M4A ", "heic", "avif"])("still refuses the %s ftyp brand", brand => {
    expect(sniffVideoMime(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from(`ftyp${brand}`), Buffer.alloc(16)]))).toBeNull();
  });
  it("reads the EBML DocType element, not the word webm anywhere", () => {
    expect(sniffVideoMime(ebml("matroska"))).toBeNull();
    const mkvMentioningWebm = Buffer.concat([ebml("matroska"), Buffer.from("webm")]);
    expect(sniffVideoMime(mkvMentioningWebm)).toBeNull();
  });
  it("cleans Content-Disposition names", () => {
    expect(dispositionFilename('attachment; filename="../../etc/passwd"')).toBe("passwd");
    expect(dispositionFilename(undefined)).toBeNull();
  });
  it("only network-class failures are retried by BullMQ", () => {
    expect(toJobError(new VideoImportError("That link is not a video"))).toBeInstanceOf(UnrecoverableError);
    const retry = toJobError(new VideoImportError("Download timed out", true));
    expect(retry).not.toBeInstanceOf(UnrecoverableError);
    expect(retry.message).toBe("Download timed out");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(toJobError(new Error("S3 secret detail")).message).toBe("The import failed. Try again.");
  });
});

describe("createVideoAndCountWith", () => {
  const row = { id: JOB, userId: "user-1", filename: "a.mp4", storagePath: `user-1/${JOB}.mp4`, sizeBytes: BigInt(1), mimeType: "video/mp4" };
  it("creates the row and counts inside one transaction", async () => {
    const order: string[] = [];
    const tx = { video: { create: vi.fn(async () => { order.push("create"); }) } };
    const db = { $transaction: vi.fn(async (fn: (t: unknown) => Promise<void>) => fn(tx)) };
    const count = vi.fn(async (_userId: string, t: unknown) => { order.push(t === tx ? "count-in-tx" : "count-outside"); });
    await createVideoAndCountWith(db as never, count)(row);
    expect(tx.video.create).toHaveBeenCalledWith({ data: row });
    expect(order).toEqual(["create", "count-in-tx"]);
  });
  it("treats a duplicate id (a second run of the same job) as done, without counting again", async () => {
    const { Prisma } = await import("@prisma/client");
    const dup = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" });
    const db = { $transaction: vi.fn(async () => { throw dup; }) };
    const count = vi.fn();
    await expect(createVideoAndCountWith(db as never, count)(row)).resolves.toBeUndefined();
    expect(count).not.toHaveBeenCalled();
  });
  it("rethrows any other failure", async () => {
    const db = { $transaction: vi.fn(async () => { throw new Error("db down"); }) };
    await expect(createVideoAndCountWith(db as never, vi.fn())(row)).rejects.toThrow("db down");
  });
});
