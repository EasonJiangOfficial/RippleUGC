import { beforeEach, expect, it, vi } from "vitest";

const tx = vi.hoisted(() => ({
  connectedAccount: { findFirst: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
  postTarget: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  engagementSession: { updateMany: vi.fn() },
  platformPost: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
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

it("merges a stale OAuth account and its history while leaving the same-handle partner and PFM rows intact", async () => {
  const accounts = [
    { id: "canonical", provider: "META_DIRECT" },
    { id: "stale", provider: "META_DIRECT" },
    { id: "partner", provider: "PARTNER" },
    { id: "pfm", provider: "POST_FOR_ME" },
  ];
  const history = accounts.slice(1).map(a => ({
    id: `${a.id}-post`, connectedAccountId: a.id, platformPostId: "post-1",
  }));
  tx.connectedAccount.findFirst.mockResolvedValue(accounts[0]);
  tx.connectedAccount.findMany.mockImplementation(async ({ where }) =>
    accounts.filter(a => a.id !== where.id.not && (!where.provider || a.provider === where.provider)),
  );
  tx.postTarget.findMany.mockResolvedValue([]);
  tx.engagementSession.updateMany.mockResolvedValue({ count: 0 });
  tx.platformPost.findMany.mockImplementation(async ({ where }) =>
    history.filter(p => where.connectedAccountId.in.includes(p.connectedAccountId)),
  );
  tx.platformPost.findUnique.mockResolvedValue(null);
  tx.platformPost.update.mockImplementation(async ({ where, data }) => {
    Object.assign(history.find(p => p.id === where.id)!, data);
  });
  tx.connectedAccount.deleteMany.mockImplementation(async ({ where }) => {
    for (let i = accounts.length - 1; i >= 0; i--) {
      if (where.id.in.includes(accounts[i].id)) accounts.splice(i, 1);
    }
  });
  const result = await dedupeConnectedAccounts("owner", "INSTAGRAM", "canonical", "samehandle");
  expect(result).toMatchObject({ removedAccountIds: ["stale"], rePointed: { platformPosts: 1 } });
  expect(accounts.map(a => a.id)).toEqual(["canonical", "partner", "pfm"]);
  expect(history.map(p => p.connectedAccountId)).toEqual(["canonical", "partner", "pfm"]);
});
