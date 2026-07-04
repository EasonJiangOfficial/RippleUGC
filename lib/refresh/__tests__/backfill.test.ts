import { describe, it, expect, vi, beforeEach } from "vitest";

const findManyAccounts = vi.hoisted(() => vi.fn());
const ensureCa = vi.hoisted(() => vi.fn());
const ensureTag = vi.hoisted(() => vi.fn());
const assignTag = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findMany: findManyAccounts },
  },
}));

vi.mock("@/lib/refresh/targets", () => ({
  ensureConnectedAccountTarget: ensureCa,
  ensureRefreshTag: ensureTag,
  assignTagToTarget: assignTag,
  DEFAULT_REFRESH_TAG_NAMES: { MY_ACCOUNTS: "My accounts" },
}));

import { backfillRefreshTargets } from "@/lib/refresh/backfill";

beforeEach(() => {
  vi.clearAllMocks();
  findManyAccounts.mockResolvedValue([
    { id: "ca-1", userId: "user-1" },
  ]);
  ensureCa.mockResolvedValue("target-1");
  ensureTag.mockResolvedValue("tag-1");
});

describe("backfillRefreshTargets", () => {
  it("returns zero inspiration sources processed (legacy table dropped)", async () => {
    const result = await backfillRefreshTargets({ dryRun: true });
    expect(result.inspirationSourcesProcessed).toBe(0);
  });

  it("dry-run counts connected accounts without writing", async () => {
    const result = await backfillRefreshTargets({
      dryRun: true,
      includeConnectedAccounts: true,
    });
    expect(result.connectedAccountsProcessed).toBe(1);
    expect(ensureCa).not.toHaveBeenCalled();
  });

  it("live run upserts connected-account targets and tags", async () => {
    const result = await backfillRefreshTargets({
      dryRun: false,
      includeConnectedAccounts: true,
    });
    expect(result.connectedAccountsProcessed).toBe(1);
    expect(ensureCa).toHaveBeenCalledWith("ca-1");
    expect(assignTag).toHaveBeenCalledWith("tag-1", "target-1");
  });
});
