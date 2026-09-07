import { afterEach, beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ creators: vi.fn(), sync: vi.fn() }));
vi.mock("../client", () => ({ SwelloClient: class { creators = f.creators; } }));
vi.mock("../account-mapping", () => ({ syncVerifiedSwelloAccounts: f.sync }));
import { runSwelloAccountSync } from "../account-sync";
beforeEach(() => { vi.clearAllMocks(); vi.stubEnv("SWELLO_ACCOUNT_SYNC_ENABLED", "true"); vi.stubEnv("SWELLO_API_KEY", "fixture"); });
afterEach(() => vi.unstubAllEnvs());
it("does no HTTP or DB work when disabled or unconfigured", async () => {
  vi.stubEnv("SWELLO_ACCOUNT_SYNC_ENABLED", "false"); expect(await runSwelloAccountSync()).toEqual({ skipped: "disabled" });
  vi.stubEnv("SWELLO_ACCOUNT_SYNC_ENABLED", "true"); vi.stubEnv("SWELLO_API_KEY", ""); expect(await runSwelloAccountSync()).toEqual({ skipped: "missing_configuration" });
  expect(f.creators).not.toHaveBeenCalled(); expect(f.sync).not.toHaveBeenCalled();
});
it("imports only the validated creator snapshot and propagates provider failure", async () => {
  const snapshot = { data: { creators: [], unassigned_accounts: [] } };
  f.creators.mockResolvedValue(snapshot); f.sync.mockResolvedValue({ counts: {}, capped: false });
  expect(await runSwelloAccountSync()).toEqual({ counts: {}, capped: false }); expect(f.sync).toHaveBeenCalledWith(snapshot);
  f.creators.mockRejectedValue(new Error("unavailable")); await expect(runSwelloAccountSync()).rejects.toThrow("unavailable"); expect(f.sync).toHaveBeenCalledOnce();
});
