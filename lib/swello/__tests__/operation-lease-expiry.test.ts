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
const attempting = { id: "op", action: "SCHEDULE", state: "ATTEMPTING", firstAttemptAt: new Date(+now - 60_000), leaseExpiresAt: new Date(+now - 30_000) };
beforeEach(() => {
  vi.clearAllMocks();
  f.findMany.mockResolvedValue([{ id: "op" }]); f.findUnique.mockResolvedValue(attempting);
  f.transaction.mockImplementation(fn => fn({ swelloOperation: { findUnique: f.findUnique, update: f.update }, $queryRaw: vi.fn() }));
});

/**
 * ⛳ MOVED TO THE NEW RULING (this commit). This case used to pin
 * `where: { state: "ATTEMPTING", ... }` with NO action filter — a SECOND expiry
 * rule that disagreed with the mutation protocol's own (`PATCH_ATTEMPTING →
 * PATCH_UNKNOWN`, `CANCEL_ATTEMPTING → CANCEL_UNKNOWN`, remote-cancellation.ts).
 * Under it, PATCH and CANCEL leases were never swept at all, and a PATCH row
 * that ever reached the literal state `ATTEMPTING` would have been resolved
 * into a state its own protocol does not use. The rule is now the row's own
 * (`LEASE_RULES`), so the scan selects each action WITH its attempting state.
 * What the old case actually guarded — bounded, ordered, id-only — is unchanged
 * and still asserted.
 */
it("scans each action's OWN attempting state when the lease is gone, bounded and ordered", async () => {
  expect(await expireSwelloOperationLeases(now, 5)).toEqual({ scanned: 1, expired: 1 });
  expect(f.findMany).toHaveBeenCalledWith({
    where: {
      OR: [
        { action: "SCHEDULE", state: "ATTEMPTING" },
        { action: "PATCH", state: "PATCH_ATTEMPTING" },
        { action: "CANCEL", state: "CANCEL_ATTEMPTING" },
        { action: "REPLACE", state: "REPLACE_AUTHORIZED" },
      ],
      AND: [{ OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] }],
    },
    select: { id: true }, orderBy: { id: "asc" }, take: 5,
  });
});

/** ⛳ ONE ROW, ONE RULE. Each action leaves its lease for the state its OWN
 * protocol resolves — never a foreign `UNKNOWN` that nothing downstream reads. */
it.each([
  { action: "SCHEDULE", state: "ATTEMPTING", expired: "UNKNOWN" },
  { action: "PATCH", state: "PATCH_ATTEMPTING", expired: "PATCH_UNKNOWN" },
  { action: "CANCEL", state: "CANCEL_ATTEMPTING", expired: "CANCEL_UNKNOWN" },
  { action: "REPLACE", state: "REPLACE_AUTHORIZED", expired: "REPLACE_EXPIRED" },
])("a dead $action lease becomes $expired", async ({ action, state, expired }) => {
  f.findUnique.mockResolvedValue({ ...attempting, action, state });
  expect(await expireSwelloOperationLeases(now)).toEqual({ scanned: 1, expired: 1 });
  expect(f.update).toHaveBeenCalledWith({ where: { id: "op" }, data: { state: expired, version: { increment: 1 } } });
});

/** A caller mid-request must never be resolved out from under itself. The old
 * liveness check ran through `swelloRecoveryPolicy`, which answers IN_FLIGHT
 * only for the literal state `ATTEMPTING` — so a LIVE `PATCH_ATTEMPTING` lease
 * would have been swept. */
it.each(["PATCH_ATTEMPTING", "CANCEL_ATTEMPTING", "REPLACE_AUTHORIZED"])("leaves a LIVE %s lease alone", async state => {
  const action = state === "REPLACE_AUTHORIZED" ? "REPLACE" : state.split("_")[0];
  f.findUnique.mockResolvedValue({ ...attempting, action, state, leaseExpiresAt: new Date(+now + 1) });
  expect(await expireSwelloOperationLeases(now)).toEqual({ scanned: 1, expired: 0 });
  expect(f.update).not.toHaveBeenCalled();
});

/** A row whose action and state do not name a lease at all is untouched, even
 * when it is selected by a scan that has since moved on. */
it.each([
  { action: "SCHEDULE", state: "PATCH_ATTEMPTING" },
  { action: "PATCH", state: "ATTEMPTING" },
  { action: "REPLACE", state: "REPLACE_CONSUMED" },
])("never rewrites a $action row in state $state", async row => {
  f.findUnique.mockResolvedValue({ ...attempting, ...row });
  expect(await expireSwelloOperationLeases(now)).toEqual({ scanned: 1, expired: 0 });
  expect(f.update).not.toHaveBeenCalled();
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

it.each(["INTENT", "UNKNOWN", "RECEIPT_PENDING", "RECEIPT_CONFIRMED", "REFUSED", "CONFIRMATION_REQUIRED", "PATCH_ATTEMPTING", "CANCEL_ATTEMPTING"])("never rewrites a SCHEDULE row that left ATTEMPTING as %s", async state => {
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
