import { afterEach, beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ creators: vi.fn(), sync: vi.fn(), reconcile: vi.fn(), autoLink: vi.fn(), unknown: vi.fn() }));
vi.mock("../unknown-schedule-reconciliation", () => ({ reconcileUnknownSwelloSchedules: f.unknown }));
vi.mock("../auto-link", () => ({ runSwelloAutoLink: f.autoLink }));
vi.mock("../receipt-reconciliation", () => ({ reconcileObservedSwelloReceipts: f.reconcile }));
vi.mock("../client", () => ({ SwelloClient: class { creators = f.creators; } }));
vi.mock("../account-mapping", () => ({ syncVerifiedSwelloAccounts: f.sync, completeCreatorSnapshot: (s: unknown) => s }));
import { runSwelloAccountSync } from "../account-sync";
beforeEach(() => { vi.clearAllMocks(); vi.stubEnv("SWELLO_ACCOUNT_SYNC_ENABLED", "true"); vi.stubEnv("SWELLO_API_KEY", "fixture"); vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "false"); });
afterEach(() => vi.unstubAllEnvs());
it("does no HTTP or DB work when disabled or unconfigured", async () => {
  vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "true");
  vi.stubEnv("SWELLO_ACCOUNT_SYNC_ENABLED", "false"); expect(await runSwelloAccountSync()).toEqual({ skipped: "disabled" });
  vi.stubEnv("SWELLO_ACCOUNT_SYNC_ENABLED", "true"); vi.stubEnv("SWELLO_API_KEY", ""); expect(await runSwelloAccountSync()).toEqual({ skipped: "missing_configuration" });
  expect(f.creators).not.toHaveBeenCalled(); expect(f.sync).not.toHaveBeenCalled(); expect(f.reconcile).not.toHaveBeenCalled();
});
it("imports only the validated creator snapshot and propagates provider failure", async () => {
  const snapshot = { data: { creators: [], unassigned_accounts: [] } };
  f.creators.mockResolvedValue(snapshot); f.sync.mockResolvedValue({ counts: {}, capped: false });
  expect(await runSwelloAccountSync()).toEqual({ counts: {}, capped: false }); expect(f.sync).toHaveBeenCalledWith(snapshot);
  f.creators.mockRejectedValue(new Error("unavailable")); await expect(runSwelloAccountSync()).rejects.toThrow("unavailable"); expect(f.sync).toHaveBeenCalledOnce();
});

it("reconciles only when explicitly enabled after account import; never creates a transport mutation", async () => {
  const remote = { data: { creators: [], unassigned_accounts: [] } };
  f.creators.mockResolvedValue(remote); f.sync.mockResolvedValue({ counts: {}, capped: false });
  await runSwelloAccountSync(); expect(f.reconcile).not.toHaveBeenCalled();
  vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "true"); f.reconcile.mockResolvedValue({ confirmed: 1 });
  f.unknown.mockResolvedValue({ notReceived: 1 });
  expect(await runSwelloAccountSync()).toMatchObject({ receipts: { confirmed: 1 }, unknownSchedules: { notReceived: 1 } });
  expect(f.reconcile.mock.invocationCallOrder[0]).toBeLessThan(f.unknown.mock.invocationCallOrder[0]);
  expect(f.unknown.mock.calls[0][1].shouldContinue).toBe(f.reconcile.mock.calls[0][2].shouldContinue);
  const continueScan = f.reconcile.mock.calls[0][2].shouldContinue;
  expect(continueScan()).toBe(true);
  vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "false"); expect(continueScan()).toBe(false);
  vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "true");
  expect(f.sync.mock.invocationCallOrder[1]).toBeLessThan(f.reconcile.mock.invocationCallOrder[0]);
  f.reconcile.mockRejectedValue(new Error("receipt lookup failed"));
  await expect(runSwelloAccountSync()).rejects.toThrow("receipt lookup failed");
});

it("auto-links Boosted deals from the same snapshot BEFORE importing; a link failure never blocks the import", async () => {
  const snapshot = { data: { creators: [], unassigned_accounts: [] } };
  f.creators.mockResolvedValue(snapshot); f.sync.mockResolvedValue({ counts: {}, capped: false }); f.autoLink.mockResolvedValue({ plans: [], refused: [], linked: [] });
  await runSwelloAccountSync();
  expect(f.autoLink).toHaveBeenCalledWith(snapshot);
  expect(f.autoLink.mock.invocationCallOrder[0]).toBeLessThan(f.sync.mock.invocationCallOrder[0]);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  f.autoLink.mockRejectedValueOnce(new Error("db down"));
  expect(await runSwelloAccountSync()).toEqual({ counts: {}, capped: false });
  expect(error).toHaveBeenCalled(); error.mockRestore();
});
it("never auto-links while account sync is disabled", async () => {
  vi.stubEnv("SWELLO_ACCOUNT_SYNC_ENABLED", "false");
  await runSwelloAccountSync();
  expect(f.autoLink).not.toHaveBeenCalled();
});
