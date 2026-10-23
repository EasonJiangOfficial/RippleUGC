import { afterEach, beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ creators: vi.fn(), sync: vi.fn(), reconcile: vi.fn(), autoLink: vi.fn(), unknown: vi.fn() }));
vi.mock("../unknown-schedule-reconciliation", () => ({ reconcileUnknownSwelloSchedules: f.unknown }));
vi.mock("../auto-link", () => ({ runSwelloAutoLink: f.autoLink }));
vi.mock("../receipt-reconciliation", () => ({ reconcileObservedSwelloReceipts: f.reconcile }));
vi.mock("../client", () => ({ SwelloClient: class { creators = f.creators; } }));
vi.mock("../account-mapping", () => ({ syncVerifiedSwelloAccounts: f.sync, completeCreatorSnapshot: (s: unknown) => s }));
import { runSwelloAccountSync } from "../account-sync";
beforeEach(() => { vi.clearAllMocks(); vi.stubEnv("SWELLO_ACCOUNT_SYNC_ENABLED", "true"); vi.stubEnv("SWELLO_API_KEY", "fixture"); vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "true"); });
afterEach(() => vi.unstubAllEnvs());
it("does no HTTP or DB work when disabled or unconfigured", async () => {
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

it("B4: receipt and uncertain-send reconciliation are no longer behind the creators import (they have their own cron)", async () => {
  f.creators.mockResolvedValue({ data: { creators: [], unassigned_accounts: [] } }); f.sync.mockResolvedValue({ counts: {}, capped: false });
  expect(await runSwelloAccountSync()).toEqual({ counts: {}, capped: false });
  expect(f.reconcile).not.toHaveBeenCalled(); expect(f.unknown).not.toHaveBeenCalled();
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
