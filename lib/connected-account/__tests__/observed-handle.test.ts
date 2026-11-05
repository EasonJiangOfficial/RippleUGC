/**
 * applyObservedHandle: a renamed creator's stored @handle follows what the
 * platform shows ("studywithbrent" -> "buildwith_brent"), only on a live login
 * row, as a compare-and-set, never to a provider id.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
const retire = vi.fn();
vi.mock("@/lib/connected-account/public-handle-upgrade", () => ({
  retireMatchingPublicHandleAfterConnect: (...args: unknown[]) => retire(...args),
}));

import { applyObservedHandle } from "../observed-handle";

const findUnique = vi.fn();
const updateMany = vi.fn();
const db = { connectedAccount: { findUnique, updateMany } } as never;

const LIVE_ROW = {
  userId: "user-1",
  platform: "TIKTOK",
  provider: "POST_FOR_ME",
  disconnectedAt: null,
  username: "spc_4j2KAi1mn7h7",
};

const input = (observed: string | null | undefined, platform: "TIKTOK" | "INSTAGRAM" = "TIKTOK") => ({
  accountId: "acc-1",
  userId: "user-1",
  platform,
  observed,
  source: "tiktok-permalink" as const,
});

beforeEach(() => {
  vi.clearAllMocks();
  findUnique.mockResolvedValue(LIVE_ROW);
  updateMany.mockResolvedValue({ count: 1 });
  retire.mockResolvedValue({ retiredAccountIds: [], movedCampaignId: null, failed: false });
});

describe("applyObservedHandle", () => {
  it("updates a provider-id username to the observed handle (Brent)", async () => {
    const res = await applyObservedHandle(input("@buildwith_brent"), db);
    expect(res).toEqual({ kind: "updated", from: "spc_4j2KAi1mn7h7", to: "buildwith_brent" });
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: "acc-1",
        username: "spc_4j2KAi1mn7h7",
        disconnectedAt: null,
        provider: { not: "PUBLIC_HANDLE" },
      },
      data: { username: "buildwith_brent" },
    });
    expect(retire).toHaveBeenCalledWith({
      userId: "user-1",
      platform: "TIKTOK",
      username: "buildwith_brent",
      loginAccountId: "acc-1",
    });
  });

  it("stores the handle as the platform shows it", async () => {
    const res = await applyObservedHandle(input("BuildWith_Brent"), db);
    expect(res).toMatchObject({ kind: "updated", to: "BuildWith_Brent" });
  });

  it("is unchanged (no write) when the stored handle already matches, ignoring case and @", async () => {
    findUnique.mockResolvedValue({ ...LIVE_ROW, username: "@BuildWith_Brent" });
    expect(await applyObservedHandle(input("buildwith_brent"), db)).toEqual({ kind: "unchanged" });
    expect(updateMany).not.toHaveBeenCalled();
    expect(retire).not.toHaveBeenCalled();
  });

  it.each([
    ["a provider id", "spc_AbCdEf123456"],
    ["an sa_ provider id", "@sa_Xy12Zw34Qr56"],
    ["empty", ""],
    ["only @", "@"],
    ["null", null],
    ["undefined", undefined],
    ["a bad charset", "build-with brent"],
    ["too long for TikTok", "a".repeat(25)],
  ])("rejects %s as invalid without reading the row", async (_label, observed) => {
    expect(await applyObservedHandle(input(observed), db)).toEqual({ kind: "invalid" });
    expect(findUnique).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
    expect(retire).not.toHaveBeenCalled();
  });

  it("validates Instagram with the Instagram rule (1-30, letters digits . _)", async () => {
    findUnique.mockResolvedValue({ ...LIVE_ROW, platform: "INSTAGRAM", username: "old.name" });
    expect(await applyObservedHandle(input("new.name_30", "INSTAGRAM"), db)).toMatchObject({ kind: "updated" });
    expect(await applyObservedHandle(input("bad-name", "INSTAGRAM"), db)).toEqual({ kind: "invalid" });
    expect(await applyObservedHandle(input("a".repeat(31), "INSTAGRAM"), db)).toEqual({ kind: "invalid" });
  });

  it.each([
    ["the row is gone", null],
    ["the row is tracking-only", { ...LIVE_ROW, provider: "PUBLIC_HANDLE" }],
    ["the row is disconnected", { ...LIVE_ROW, disconnectedAt: new Date() }],
    ["the row belongs to another user", { ...LIVE_ROW, userId: "user-2" }],
    ["the row is another platform", { ...LIVE_ROW, platform: "INSTAGRAM" }],
  ])("skips when %s", async (_label, row) => {
    findUnique.mockResolvedValue(row);
    expect(await applyObservedHandle(input("buildwith_brent"), db)).toEqual({ kind: "skipped" });
    expect(updateMany).not.toHaveBeenCalled();
    expect(retire).not.toHaveBeenCalled();
  });

  it("skips on a lost compare-and-set, and does not retire", async () => {
    updateMany.mockResolvedValue({ count: 0 });
    expect(await applyObservedHandle(input("buildwith_brent"), db)).toEqual({ kind: "skipped" });
    expect(retire).not.toHaveBeenCalled();
  });
});
