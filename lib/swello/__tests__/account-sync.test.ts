import { afterEach, beforeEach, expect, it, vi } from "vitest";
/**
 * ⛳ MOVED TO THE NEW RULING (2026-09-11). This file used to stub two env flags,
 * `SWELLO_ACCOUNT_SYNC_ENABLED` and `SWELLO_RECEIPT_RECONCILIATION_ENABLED`.
 * Both are gone: the owner asked for ONE kill switch on the admin dashboard
 * (`SiteSettings.swelloEnabled`), so the "import on, receipts off" state this
 * file used to pin is no longer expressible and the case that pinned it now
 * pins the replacement — reconciliation follows the SAME switch, and the
 * mid-scan `shouldContinue` predicate re-asks that switch rather than an env
 * var. Every other assertion in this file is unchanged.
 */
const sw = vi.hoisted(() => ({ enabled: true }));
const f = vi.hoisted(() => ({ creators: vi.fn(), sync: vi.fn(), reconcile: vi.fn() }));
vi.mock("@/lib/site-settings", () => ({ getSwelloEnabled: vi.fn(async () => sw.enabled) }));
vi.mock("../receipt-reconciliation", () => ({ reconcileObservedSwelloReceipts: f.reconcile }));
vi.mock("../client", () => ({ SwelloClient: class { creators = f.creators; } }));
vi.mock("../account-mapping", () => ({ syncVerifiedSwelloAccounts: f.sync }));
import { runSwelloAccountSync } from "../account-sync";
beforeEach(() => { vi.clearAllMocks(); sw.enabled = true; vi.stubEnv("SWELLO_API_KEY", "fixture"); });
afterEach(() => vi.unstubAllEnvs());
it("does no HTTP or DB work when disabled or unconfigured", async () => {
  sw.enabled = false; expect(await runSwelloAccountSync()).toEqual({ skipped: "disabled" });
  sw.enabled = true; vi.stubEnv("SWELLO_API_KEY", ""); expect(await runSwelloAccountSync()).toEqual({ skipped: "missing_configuration" });
  expect(f.creators).not.toHaveBeenCalled(); expect(f.sync).not.toHaveBeenCalled(); expect(f.reconcile).not.toHaveBeenCalled();
});
it("imports only the validated creator snapshot and propagates provider failure", async () => {
  const snapshot = { data: { creators: [], unassigned_accounts: [] } };
  f.creators.mockResolvedValue(snapshot); f.sync.mockResolvedValue({ counts: {}, capped: false });
  f.reconcile.mockResolvedValue({ confirmed: 0 });
  expect(await runSwelloAccountSync()).toMatchObject({ counts: {}, capped: false }); expect(f.sync).toHaveBeenCalledWith(snapshot);
  f.creators.mockRejectedValue(new Error("unavailable")); await expect(runSwelloAccountSync()).rejects.toThrow("unavailable"); expect(f.sync).toHaveBeenCalledOnce();
});

it("reconciles after account import under the SAME switch; never creates a transport mutation", async () => {
  const remote = { data: { creators: [], unassigned_accounts: [] } };
  f.creators.mockResolvedValue(remote); f.sync.mockResolvedValue({ counts: {}, capped: false });
  f.reconcile.mockResolvedValue({ confirmed: 1 });
  expect(await runSwelloAccountSync()).toMatchObject({ receipts: { confirmed: 1 } });
  // The scan's own abort check is the kill switch, re-asked, not a second flag.
  const continueScan = f.reconcile.mock.calls[0][2].shouldContinue;
  expect(await continueScan()).toBe(true);
  sw.enabled = false; expect(await continueScan()).toBe(false);
  sw.enabled = true;
  expect(f.sync.mock.invocationCallOrder[0]).toBeLessThan(f.reconcile.mock.invocationCallOrder[0]);
  f.reconcile.mockRejectedValue(new Error("receipt lookup failed"));
  await expect(runSwelloAccountSync()).rejects.toThrow("receipt lookup failed");
});
