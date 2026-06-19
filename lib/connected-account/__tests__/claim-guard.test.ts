/**
 * Tests for the cross-account claim guard: a social account (platform +
 * platformUserId) may be connected to only ONE RippleUGC user at a time.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: { connectedAccount: { findFirst: vi.fn() } },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { findConflictingClaim } from "../claim-guard";

beforeEach(() => {
  prismaMock.connectedAccount.findFirst.mockReset();
});

describe("findConflictingClaim", () => {
  it("returns the conflict when the account is live on a DIFFERENT user", async () => {
    prismaMock.connectedAccount.findFirst.mockResolvedValue({
      id: "ca-other",
      username: "@taken",
    });
    const res = await findConflictingClaim({
      platform: "TIKTOK",
      platformUserId: "open-123",
      userId: "me",
    });
    expect(res).toEqual({ id: "ca-other", username: "@taken" });
    // The query must exclude the current user + require a LIVE row.
    const where = prismaMock.connectedAccount.findFirst.mock.calls[0][0].where;
    expect(where).toMatchObject({
      platform: "TIKTOK",
      platformUserId: "open-123",
      disconnectedAt: null,
      userId: { not: "me" },
    });
  });

  it("returns null when no other user has it (incl. when only the same user does)", async () => {
    prismaMock.connectedAccount.findFirst.mockResolvedValue(null);
    const res = await findConflictingClaim({
      platform: "INSTAGRAM",
      platformUserId: "ig-1",
      userId: "me",
    });
    expect(res).toBeNull();
  });

  it("short-circuits (no DB call) when platformUserId is empty", async () => {
    const res = await findConflictingClaim({
      platform: "YOUTUBE",
      platformUserId: "",
      userId: "me",
    });
    expect(res).toBeNull();
    expect(prismaMock.connectedAccount.findFirst).not.toHaveBeenCalled();
  });
});
