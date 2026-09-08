import { beforeEach, expect, it, vi } from "vitest";

const tx = vi.hoisted(() => ({
  connectedAccount: { findFirst: vi.fn(), findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: (fn: any) => fn(tx) } }));
vi.mock("@/lib/posts/recompute-status", () => ({
  recomputeScheduledPostStatusAfterRecovery: vi.fn(), emitRecomputedPostStatus: vi.fn(),
}));
import { dedupeConnectedAccounts } from "../dedupe";

beforeEach(() => { vi.clearAllMocks(); tx.connectedAccount.findMany.mockResolvedValue([]); });

it("limits a reconnect merge to the canonical provider, preserving same-handle partner accounts", async () => {
  tx.connectedAccount.findFirst.mockResolvedValue({ provider: "META_DIRECT" });
  await dedupeConnectedAccounts("owner", "INSTAGRAM", "canonical", "samehandle");
  expect(tx.connectedAccount.findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where: { id: "canonical", userId: "owner", platform: "INSTAGRAM", username: { equals: "samehandle", mode: "insensitive" } },
  }));
  expect(tx.connectedAccount.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ provider: "META_DIRECT" }),
  }));
});

it.each([null, { provider: "PARTNER" }])("does not merge for an absent or partner canonical account: %j", async (canonical) => {
  tx.connectedAccount.findFirst.mockResolvedValue(canonical);
  const result = await dedupeConnectedAccounts("owner", "INSTAGRAM", "canonical", "samehandle");
  expect(result.removedAccountIds).toEqual([]);
  expect(tx.connectedAccount.findMany).not.toHaveBeenCalled();
});
