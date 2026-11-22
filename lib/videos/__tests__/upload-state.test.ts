import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findFirst: vi.fn(), head: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { video: { findFirst: mocks.findFirst } } }));
vi.mock("@/lib/storage", () => ({ headObject: mocks.head }));
import { uploadNotFinished } from "../upload-state";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.findFirst.mockResolvedValue({ storagePath: "u/v.mp4", sizeBytes: BigInt(1024) });
  mocks.head.mockResolvedValue({ contentLength: 1024, contentType: "video/mp4" });
});

it("reads the owner's row and HEADs its object", async () => {
  expect(await uploadNotFinished("v", "u")).toBe(false);
  expect(mocks.findFirst).toHaveBeenCalledWith({ where: { id: "v", userId: "u" }, select: { storagePath: true, sizeBytes: true } });
  expect(mocks.head).toHaveBeenCalledWith("u/v.mp4");
});
it("is not finished when the object is missing or its size differs from the declared size", async () => {
  mocks.head.mockResolvedValueOnce(null);
  expect(await uploadNotFinished("v", "u")).toBe(true);
  mocks.head.mockResolvedValueOnce({ contentLength: 512, contentType: "video/mp4" });
  expect(await uploadNotFinished("v", "u")).toBe(true);
});
it("does not refuse when it cannot tell: no row, an unknown size, an unknown length, or a storage error", async () => {
  mocks.findFirst.mockResolvedValueOnce(null);
  expect(await uploadNotFinished("v", "u")).toBe(false);
  mocks.findFirst.mockResolvedValueOnce({ storagePath: "u/v.mp4", sizeBytes: BigInt(0) });
  mocks.head.mockResolvedValueOnce({ contentLength: 9, contentType: null });
  expect(await uploadNotFinished("v", "u")).toBe(false);
  mocks.head.mockResolvedValueOnce({ contentLength: null, contentType: null });
  expect(await uploadNotFinished("v", "u")).toBe(false);
  mocks.head.mockRejectedValueOnce(new Error("S3 down"));
  expect(await uploadNotFinished("v", "u")).toBe(false);
});
