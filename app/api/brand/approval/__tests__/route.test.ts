import { beforeEach, expect, it, vi } from "vitest";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { scheduledPost: { findMany } } }));
vi.mock("@/lib/brand-auth", () => ({ requireBrandSession: async () => ({ brandId: "b1", error: null }) }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: async () => "https://signed.example/x" }));

import { GET } from "../route";

beforeEach(() => findMany.mockReset());

// M2: the brand queue's approve price must count the Facebook crosspost unit
// the authorization debit charges, and the payload must not leak the extra
// rows it reads to compute it.
it("returns the billed Facebook crosspost count and strips the fields it read", async () => {
  findMany.mockResolvedValue([{
    id: "p1", description: null, scheduledAt: new Date(), rejectionReason: null, createdAt: new Date(), premiumRail: true,
    user: null, campaign: { id: "c1", name: "Krea", boostedFacebookCrosspost: true }, video: null,
    targets: [
      { id: "t1", igFacebookCrosspost: null, connectedAccount: { id: "a1", platform: "INSTAGRAM", username: "ig", provider: "PARTNER", swelloAccountMapping: { facebookLinked: true } } },
      { id: "t2", igFacebookCrosspost: null, connectedAccount: { id: "a2", platform: "SNAPCHAT", username: "sc", provider: "PARTNER", swelloAccountMapping: null } },
    ],
  }]);
  const [post] = await (await GET({} as never)).json();
  expect(post.facebookCrosspostUnits).toBe(1);
  expect(post.campaign).toEqual({ id: "c1", name: "Krea" });
  expect(post.targets[0]).toEqual({ id: "t1", connectedAccount: { id: "a1", platform: "INSTAGRAM", username: "ig" } });
});
