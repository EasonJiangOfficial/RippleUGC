import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ read: vi.fn(), update: vi.fn(), lock: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: async (fn: (tx: unknown) => unknown) => fn({ $queryRaw: mocks.lock, swelloOperation: { findUniqueOrThrow: mocks.read, update: mocks.update } }) } }));
import { canonicalSwelloRequest, recordSwelloAttempt } from "../operation-journal";
import { normalizeConfirmationWarningCodes } from "../confirmation-warning-codes";
const body = { caption: "private caption", video_url: "https://private.invalid/video" };
const hash = createHash("sha256").update(canonicalSwelloRequest(body)).digest("hex");
const current = () => ({ id: "op", action: "SCHEDULE", state: "ATTEMPTING", attemptToken: "attempt", version: 1, requestHash: hash, requestBody: body, firstAttemptAt: new Date(), remoteContentId: null, remotePostId: null, remoteScheduledFor: null, receiptObservedAt: null, receiptConfirmedAt: null, confirmationWarningEvidence: null });
const input = () => ({ operationId: "op", attemptToken: "attempt", outcome: "CONFIRMATION_REQUIRED" as const, warningCodes: ["duplicate_video", "posts_too_close", "duplicate_video"], expectedRequestHash: hash, expectedVersion: 1 });
beforeEach(() => { vi.clearAllMocks(); mocks.read.mockResolvedValue(current()); mocks.update.mockImplementation(async args => args.data); });
it("persists only deduped codes bound to the locked request, attempt and new row version", async () => {
  const result = await recordSwelloAttempt(input());
  expect(result.confirmationWarningEvidence).toEqual({ codes: ["duplicate_video", "posts_too_close"], requestHash: hash, attemptToken: "attempt", version: 2 });
  expect(JSON.stringify(result)).not.toMatch(/private caption|https:|video_url|message/);
  expect(mocks.update.mock.calls[0][0].data).not.toHaveProperty("requestBody");
  expect(mocks.update.mock.calls[0][0].data).not.toHaveProperty("requestHash");
  expect(mocks.lock).toHaveBeenCalledOnce();
});
it.each(["RECEIPT_PENDING", "RECEIPT_CONFIRMED", "CONFIRMATION_REQUIRED"])("late warning never rewrites %s or backfills historical evidence", async state => {
  const row = { ...current(), state, version: 4 };
  mocks.read.mockResolvedValue(row);
  expect(await recordSwelloAttempt(input())).toEqual(row);
  expect(mocks.update).not.toHaveBeenCalled();
});
it.each([{ attemptToken: "other" }, { version: 2 }, { requestHash: "other" }, { requestBody: { caption: "changed" } }])("refuses locked attempt/request race %j", async change => {
  mocks.read.mockResolvedValue({ ...current(), ...change });
  await expect(recordSwelloAttempt(input())).rejects.toMatchObject({ reason: "STALE_ATTEMPT" });
  expect(mocks.update).not.toHaveBeenCalled();
});
it.each([[], ["unknown"], Array(33).fill("duplicate_video"), [{ code: "duplicate_video", message: "private" }]])("rejects invalid code evidence %j", async warningCodes => {
  await expect(recordSwelloAttempt({ ...input(), warningCodes } as never)).rejects.toMatchObject({ reason: "INVALID_INPUT" });
  expect(mocks.update).not.toHaveBeenCalled();
});
it.each(["UNKNOWN", "REFUSED", "RECEIPT_PENDING"])("never creates evidence for %s", async outcome => {
  await expect(recordSwelloAttempt({ ...input(), outcome } as never)).rejects.toMatchObject({ reason: "INVALID_INPUT" });
  expect(mocks.update).not.toHaveBeenCalled();
});
it("preserves omitted evidence for historical callers", async () => {
  await recordSwelloAttempt({ operationId: "op", attemptToken: "attempt", outcome: "CONFIRMATION_REQUIRED" });
  expect(mocks.update.mock.calls[0][0].data).not.toHaveProperty("confirmationWarningEvidence");
});
it("normalization accepts no raw warning objects", () => {
  expect(normalizeConfirmationWarningCodes(["drive_url", "drive_url"])).toEqual(["drive_url"]);
  expect(normalizeConfirmationWarningCodes([{ code: "drive_url", message: "private" }])).toBeNull();
});
