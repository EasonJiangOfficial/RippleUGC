import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ config: vi.fn(), sample: vi.fn(), fresh: vi.fn(), send: vi.fn(), destroy: vi.fn(), construct: vi.fn() }));
vi.mock("@/lib/storage", () => ({ buildS3ClientConfig: mocks.config }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: async (fn: (tx: unknown) => unknown) => fn({ video: { findFirst: mocks.sample, findUnique: mocks.fresh } }) } }));
vi.mock("@aws-sdk/client-s3", () => ({
  HeadObjectCommand: class { constructor(public input: unknown) {} },
  S3Client: class { constructor(config: unknown) { mocks.construct(config); } send = mocks.send; destroy = mocks.destroy; },
}));
import { probeStorageRead } from "../storage-probe";
beforeEach(() => {
  vi.resetAllMocks(); vi.stubEnv("S3_BUCKET_NAME", "test-bucket");
  mocks.config.mockReturnValue({ region: "local", credentials: { accessKeyId: "fixture", secretAccessKey: "fixture" } });
  mocks.sample.mockResolvedValue({ id: "fixture", storagePath: "fixture/video.mp4", sizeBytes: BigInt(123) });
  mocks.fresh.mockResolvedValue({ storagePath: "fixture/video.mp4", clipsDeletedAt: null, scheduledPosts: [{ id: "post" }], deliveredForPosts: [], unifiedVideos: [] });
  mocks.send.mockResolvedValue({ ContentLength: 123 });
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
it("HEADs exactly one existing object with no retries and no response key disclosure", async () => {
  expect(await probeStorageRead()).toEqual({ status: "ok", reason: "readable" });
  expect(mocks.send).toHaveBeenCalledTimes(1);
  expect(mocks.construct).toHaveBeenCalledWith(expect.objectContaining({ maxAttempts: 1 }));
  expect(mocks.destroy).toHaveBeenCalledTimes(1);
});
it("samples only a video committed to a post or unified video", async () => {
  await probeStorageRead();
  expect(mocks.sample).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({
      OR: [
        { scheduledPosts: { some: {} } },
        { deliveredForPosts: { some: {} } },
        { unifiedVideos: { some: {} } },
      ],
    }),
  }));
});
it("missing config and an empty database never trigger provider requests or fake success", async () => {
  mocks.config.mockImplementationOnce(() => { throw new Error("secret fixture never returned"); });
  expect(await probeStorageRead()).toEqual({ status: "error", reason: "configuration" });
  mocks.sample.mockResolvedValueOnce(null);
  expect(await probeStorageRead()).toEqual({ status: "unknown", reason: "no-sample" });
  expect(mocks.send).not.toHaveBeenCalled();
});
it("a successful HTTP response with wrong object size is not healthy", async () => {
  mocks.send.mockResolvedValue({ ContentLength: 0 });
  expect(await probeStorageRead()).toEqual({ status: "error", reason: "metadata-mismatch" });
});
it("reports denied credentials without copying provider messages", async () => {
  mocks.send.mockRejectedValue({ $metadata: { httpStatusCode: 403 }, message: "private destination" });
  expect(await probeStorageRead()).toEqual({ status: "error", reason: "access-denied" });
});
it("rechecks a 404 and distinguishes retention from a still-missing live object", async () => {
  mocks.send.mockRejectedValue({ $metadata: { httpStatusCode: 404 } });
  mocks.fresh.mockResolvedValueOnce({ storagePath: "fixture/video.mp4", clipsDeletedAt: new Date(), scheduledPosts: [{ id: "post" }], deliveredForPosts: [], unifiedVideos: [] });
  expect(await probeStorageRead()).toEqual({ status: "unknown", reason: "sample-changed" });
  expect(await probeStorageRead()).toEqual({ status: "error", reason: "missing-object" });
});
it("does not report a missing committed object if its last attachment was removed during HEAD", async () => {
  mocks.send.mockRejectedValue({ $metadata: { httpStatusCode: 404 } });
  mocks.fresh.mockResolvedValueOnce({ storagePath: "fixture/video.mp4", clipsDeletedAt: null, scheduledPosts: [], deliveredForPosts: [], unifiedVideos: [] });
  expect(await probeStorageRead()).toEqual({ status: "unknown", reason: "sample-changed" });
});
it("aborts a stalled HEAD after five seconds and destroys its client", async () => {
  vi.useFakeTimers();
  mocks.send.mockImplementation((_command, options) => new Promise((_resolve, reject) => options.abortSignal.addEventListener("abort", () => reject(new Error("aborted")))));
  const result = probeStorageRead();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await result).toEqual({ status: "error", reason: "timeout" });
  expect(mocks.destroy).toHaveBeenCalledTimes(1);
});
