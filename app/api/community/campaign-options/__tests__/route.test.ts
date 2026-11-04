import { describe, it, expect, vi, beforeEach } from "vitest";

const findMany = vi.fn();
vi.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findMany: (...a: unknown[]) => findMany(...a) } } }));
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: vi.fn(async () => ({ communityId: "community-1", error: null })),
}));
vi.mock("@/app/api/community/dashboard/aggregate", () => ({
  getCommunityMemberIds: vi.fn(async () => ["creator-a"]),
}));

import { GET } from "../route";

describe("GET /api/community/campaign-options", () => {
  beforeEach(() => findMany.mockReset());

  it("never offers an archived deal, even with an account still bound to it", async () => {
    findMany.mockResolvedValueOnce([{ campaign: { id: "d1", name: "Live" } }]);
    const body = await (await GET()).json();
    expect(body).toEqual([{ id: "d1", name: "Live" }]);
    expect(findMany.mock.calls[0][0].where).toMatchObject({
      userId: { in: ["creator-a"] },
      disconnectedAt: null,
      campaign: { archivedAt: null },
    });
  });
});
