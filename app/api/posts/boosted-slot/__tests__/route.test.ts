import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const findMany = vi.fn();
const checkBoostedSlot = vi.fn();
vi.mock("@/lib/session", () => ({ requireSession: vi.fn(async () => ({ userId: "user-1", error: null })) }));
vi.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findMany: (...a: unknown[]) => findMany(...a) } } }));
vi.mock("@/lib/swello/boosted-slot-guard", () => ({ checkBoostedSlot: (...a: unknown[]) => checkBoostedSlot(...a) }));
vi.mock("@/lib/swello/capabilities", async () => {
  const { LAST_KNOWN_BOOSTED_LIMITS } = await import("@/lib/scheduling/boosted-window");
  return { getBoostedLimits: async () => LAST_KNOWN_BOOSTED_LIMITS };
});

import { GET } from "../route";

const get = (query: string) => GET(new NextRequest(`http://localhost/api/posts/boosted-slot?${query}`));

beforeEach(() => {
  findMany.mockReset().mockResolvedValue([{ id: "mine" }]);
  checkBoostedSlot.mockReset().mockResolvedValue(null);
});

describe("GET /api/posts/boosted-slot", () => {
  it("returns the summary and checks only the session user's own accounts", async () => {
    const res = await get("at=2026-10-04T10:16:00Z&accountIds=mine,theirs&postId=p1");
    expect(await res.json()).toEqual({
      summary: "Boosted posting runs 8 AM to 2 AM Eastern, with at least 6 hours between boosted posts on the same account.",
      problem: null,
      source: "fallback",
    });
    expect(findMany).toHaveBeenCalledWith({ where: { id: { in: ["mine", "theirs"] }, userId: "user-1" }, select: { id: true } });
    expect(checkBoostedSlot).toHaveBeenCalledWith(expect.objectContaining({ connectedAccountIds: ["mine"], excludePostId: "p1", scheduledAt: new Date("2026-10-04T10:16:00Z") }));
  });

  it("without a time it only returns the rules", async () => {
    const body = await (await get("")).json();
    expect(body.problem).toBeNull();
    expect(checkBoostedSlot).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
  });
});
