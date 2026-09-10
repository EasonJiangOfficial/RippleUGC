import { beforeEach, expect, it, vi } from "vitest";
/**
 * ⛳ A DEAD LEASE IS NOT AN OUTCOME. `claimSwelloOperationInTx` already turns an
 * abandoned ATTEMPTING row into UNKNOWN — but only when a claimer arrives, and
 * nobody ever arrives for an operation whose caller died. These cases pin the
 * clock-driven half of that same rule: the row leaves ATTEMPTING so reconciliation
 * can see it, it does so ONLY when the lease is genuinely gone, and it keeps
 * firstAttemptAt (clearing it would mint a fresh attempt out of a lost one).
 */
const f = vi.hoisted(() => ({ findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), transaction: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { swelloOperation: { findMany: f.findMany }, $transaction: f.transaction } }));
import { expireSwelloOperationLeases } from "../operation-journal";
const now = new Date("2026-09-10T12:00:00Z");
const attempting = { id: "op", state: "ATTEMPTING", firstAttemptAt: new Date(+now - 60_000), leaseExpiresAt: new Date(+now - 30_000) };
beforeEach(() => {
  vi.clearAllMocks();
  f.findMany.mockResolvedValue([{ id: "op" }]); f.findUnique.mockResolvedValue(attempting);
  f.transaction.mockImplementation(fn => fn({ swelloOperation: { findUnique: f.findUnique, update: f.update }, $queryRaw: vi.fn() }));
});

it("scans only ATTEMPTING rows whose lease is gone, bounded and ordered", async () => {
  expect(await expireSwelloOperationLeases(now, 5)).toEqual({ scanned: 1, expired: 1 });
  expect(f.findMany).toHaveBeenCalledWith({ where: { state: "ATTEMPTING", OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] }, select: { id: true }, orderBy: { id: "asc" }, take: 5 });
});

it("moves the row to UNKNOWN without clearing its attempt history", async () => {
  await expireSwelloOperationLeases(now);
  expect(f.update).toHaveBeenCalledWith({ where: { id: "op" }, data: { state: "UNKNOWN", version: { increment: 1 } } });
  const [[call]] = f.update.mock.calls;
  expect(Object.keys(call.data)).toEqual(["state", "version"]);
});

it("leaves a lease that is still alive alone", async () => {
  f.findUnique.mockResolvedValue({ ...attempting, leaseExpiresAt: new Date(+now + 1) });
  expect(await expireSwelloOperationLeases(now)).toEqual({ scanned: 1, expired: 0 });
  expect(f.update).not.toHaveBeenCalled();
});

it.each(["INTENT", "UNKNOWN", "RECEIPT_PENDING", "RECEIPT_CONFIRMED", "REFUSED", "CONFIRMATION_REQUIRED", "PATCH_ATTEMPTING", "CANCEL_ATTEMPTING"])("never rewrites a row that left ATTEMPTING as %s", async state => {
  f.findUnique.mockResolvedValue({ ...attempting, state });
  expect(await expireSwelloOperationLeases(now)).toEqual({ scanned: 1, expired: 0 });
  expect(f.update).not.toHaveBeenCalled();
});

it("tolerates a row deleted between the scan and the lock", async () => {
  f.findUnique.mockResolvedValue(null);
  expect(await expireSwelloOperationLeases(now)).toEqual({ scanned: 1, expired: 0 });
  expect(f.update).not.toHaveBeenCalled();
});

it.each([0, -1, 101, 1.5])("refuses an unbounded limit %s", async limit => {
  await expect(expireSwelloOperationLeases(now, limit)).rejects.toThrow("INVALID_INPUT");
  expect(f.findMany).not.toHaveBeenCalled();
});

it("refuses an invalid clock", async () => {
  await expect(expireSwelloOperationLeases(new Date("nope"))).rejects.toThrow("INVALID_INPUT");
  expect(f.findMany).not.toHaveBeenCalled();
});
