import { describe, expect, it, vi } from "vitest";
import { UnrecoverableError } from "bullmq";
import { SafeFetchError, type SafeFetchResult } from "@/lib/net/safe-fetch";
import { driveConfirmUrl, dispositionFilename, runVideoImport, sniffVideoMime, toJobError, VideoImportError, type VideoImportDeps } from "../video-import-job";

const mp4 = () => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(64, 1)]);
const mov = () => Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from("ftypqt  "), Buffer.alloc(64, 1)]);
const webm = () => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84]), Buffer.from("webm"), Buffer.alloc(32)]);
const pdf = () => Buffer.from("%PDF-1.7\n%âãÏÓ\n1 0 obj\n<<>>\nendobj\n");
const ok = (url: string, body: Buffer, headers: Record<string, string> = {}): SafeFetchResult => ({ status: 200, headers, body, url });

function deps(responses: Record<string, SafeFetchResult | Error>, extra: Partial<VideoImportDeps> = {}) {
  const d = {
    fetch: vi.fn(async (url: string) => {
      const r = responses[url];
      if (!r) throw new Error(`unexpected fetch ${url}`);
      if (r instanceof Error) throw r;
      return r;
    }),
    canUpload: vi.fn(async () => ({ allowed: true as const })),
    upload: vi.fn(async () => {}),
    createVideo: vi.fn(async () => {}),
    incrementUploadCount: vi.fn(async () => {}),
    newId: () => "vid123",
    ...extra,
  };
  return d;
}
const URL_JOB = { userId: "user-1", source: { kind: "url" as const, url: "https://files.example.com/clip" } };
const DRIVE_ID = "1AbCdEfGhIjKlMnOp";
const DRIVE_JOB = { userId: "user-1", source: { kind: "drive" as const, url: `https://drive.google.com/file/d/${DRIVE_ID}/view?usp=sharing` } };
const UC = `https://drive.google.com/uc?export=download&id=${DRIVE_ID}`;

describe("runVideoImport", () => {
  it("stores the video, creates the row with the real MIME and counts the upload", async () => {
    const d = deps({ [URL_JOB.source.url]: ok(URL_JOB.source.url, mov(), { "content-disposition": 'attachment; filename="My Clip.mov"' }) });
    await expect(runVideoImport(URL_JOB, d)).resolves.toEqual({ videoId: "vid123" });
    expect(d.upload).toHaveBeenCalledWith("user-1/vid123.mov", expect.any(Buffer), "video/quicktime");
    expect(d.createVideo).toHaveBeenCalledWith({ id: "vid123", userId: "user-1", filename: "My Clip.mov", storagePath: "user-1/vid123.mov", sizeBytes: BigInt(mov().length), mimeType: "video/quicktime" });
    expect(d.incrementUploadCount).toHaveBeenCalledWith("user-1");
  });

  it("stores webm as video/webm and falls back to imported-video.mp4", async () => {
    const d = deps({ [URL_JOB.source.url]: ok(URL_JOB.source.url, webm()) });
    await runVideoImport(URL_JOB, d);
    expect(d.createVideo).toHaveBeenCalledWith(expect.objectContaining({ filename: "imported-video.mp4", mimeType: "video/webm", storagePath: "user-1/vid123.webm" }));
  });

  it.each([
    ["HTML", Buffer.from("<!doctype html><html><body>Sign in</body></html>")],
    ["JSON", Buffer.from('{"error":"nope"}')],
    ["PDF bytes", pdf()],
    ["a HEIC picture", Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic"), Buffer.alloc(16)])],
  ])("refuses %s as not a video and stores nothing", async (_label, body) => {
    const d = deps({ [URL_JOB.source.url]: ok(URL_JOB.source.url, body, { "content-type": "video/mp4" }) });
    await expect(runVideoImport(URL_JOB, d)).rejects.toMatchObject({ message: "That link is not a video", retryable: false });
    expect(d.upload).not.toHaveBeenCalled();
    expect(d.createVideo).not.toHaveBeenCalled();
    expect(d.incrementUploadCount).not.toHaveBeenCalled();
  });

  it("refuses when the user is over the upload cap, before any download", async () => {
    const d = deps({}, { canUpload: vi.fn(async () => ({ allowed: false as const, reason: "Daily limit reached" })) });
    await expect(runVideoImport(URL_JOB, d)).rejects.toMatchObject({ message: "Daily limit reached" });
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it.each([
    [new SafeFetchError("blocked", "x"), "That address is not allowed", false],
    [new SafeFetchError("too_large", "x"), "Over 500 MB", false],
    [new SafeFetchError("timeout", "x"), "Download timed out", true],
    [new SafeFetchError("network", "x"), "Could not download that link", true],
  ])("maps fetch failure %s", async (error, message, retryable) => {
    await expect(runVideoImport(URL_JOB, deps({ [URL_JOB.source.url]: error }))).rejects.toMatchObject({ message, retryable });
  });

  it("does not retry a 404 but retries a 503", async () => {
    await expect(runVideoImport(URL_JOB, deps({ [URL_JOB.source.url]: { ...ok(URL_JOB.source.url, Buffer.alloc(0)), status: 404 } }))).rejects.toMatchObject({ retryable: false });
    await expect(runVideoImport(URL_JOB, deps({ [URL_JOB.source.url]: { ...ok(URL_JOB.source.url, Buffer.alloc(0)), status: 503 } }))).rejects.toMatchObject({ retryable: true });
  });
});

describe("Drive", () => {
  it("downloads a small shared file directly", async () => {
    const d = deps({ [UC]: ok("https://drive.usercontent.google.com/download?id=x", mp4(), { "content-disposition": "attachment; filename*=UTF-8''take%201.mp4" }) });
    await runVideoImport(DRIVE_JOB, d);
    expect(d.fetch).toHaveBeenCalledTimes(1);
    expect(d.createVideo).toHaveBeenCalledWith(expect.objectContaining({ filename: "take 1.mp4", mimeType: "video/mp4" }));
  });

  it("follows the virus-scan confirm form once", async () => {
    const page = `<!DOCTYPE html><html><body><span class="uc-name-size"><a href="/open?id=${DRIVE_ID}">Big &amp; Long.mp4</a> (612M)</span>
      <form id="download-form" action="https://drive.usercontent.google.com/download" method="get">
      <input type="submit" value="Download anyway"/><input type="hidden" name="id" value="${DRIVE_ID}">
      <input type="hidden" name="export" value="download"><input type="hidden" name="confirm" value="t"><input type="hidden" name="uuid" value="abc-123"></form></body></html>`;
    const confirmed = `https://drive.usercontent.google.com/download?id=${DRIVE_ID}&export=download&confirm=t&uuid=abc-123`;
    const d = deps({
      [UC]: ok(`https://drive.usercontent.google.com/download?id=${DRIVE_ID}&export=download`, Buffer.from(page), { "content-type": "text/html" }),
      [confirmed]: ok(confirmed, mp4()),
    });
    await expect(runVideoImport(DRIVE_JOB, d)).resolves.toEqual({ videoId: "vid123" });
    expect(vi.mocked(d.fetch).mock.calls.map(c => c[0])).toEqual([UC, confirmed]);
    expect(d.createVideo).toHaveBeenCalledWith(expect.objectContaining({ filename: "Big & Long.mp4" }));
  });

  it("follows the older confirm-token page by adding &confirm=", async () => {
    const page = `<html><a id="uc-download-link" href="/uc?export=download&amp;confirm=AbC_9&amp;id=${DRIVE_ID}">Download anyway</a></html>`;
    expect(driveConfirmUrl(page, UC)).toBe(`${UC}&confirm=AbC_9`);
  });

  it("does not follow a second confirm page", async () => {
    const page = Buffer.from('<form id="download-form" action="https://drive.usercontent.google.com/download"><input type="hidden" name="confirm" value="t"></form>');
    const next = "https://drive.usercontent.google.com/download?confirm=t";
    const d = deps({ [UC]: ok(UC, page), [next]: ok(next, page) });
    await expect(runVideoImport(DRIVE_JOB, d)).rejects.toMatchObject({ message: "That link is not a video" });
    expect(d.fetch).toHaveBeenCalledTimes(2);
  });

  it("refuses a confirm form that points off Google", () => {
    expect(driveConfirmUrl('<form id="download-form" action="https://evil.example/x"></form>', UC)).toBeNull();
  });

  it("says the file is not shared when Drive sends the sign-in page or a 403", async () => {
    const signIn = deps({ [UC]: ok("https://accounts.google.com/ServiceLogin?continue=x", Buffer.from("<html>Sign in</html>")) });
    await expect(runVideoImport(DRIVE_JOB, signIn)).rejects.toMatchObject({ message: "That Drive file is not shared as 'Anyone with the link'" });
    const forbidden = deps({ [UC]: { ...ok(UC, Buffer.from("<html></html>")), status: 403 } });
    await expect(runVideoImport(DRIVE_JOB, forbidden)).rejects.toMatchObject({ message: "That Drive file is not shared as 'Anyone with the link'", retryable: false });
  });
});

describe("helpers", () => {
  it("sniffs the four containers", () => {
    expect(sniffVideoMime(mp4())).toBe("video/mp4");
    expect(sniffVideoMime(mov())).toBe("video/quicktime");
    expect(sniffVideoMime(webm())).toBe("video/webm");
    expect(sniffVideoMime(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("AVI LIST")]))).toBe("video/x-msvideo");
    expect(sniffVideoMime(pdf())).toBeNull();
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
