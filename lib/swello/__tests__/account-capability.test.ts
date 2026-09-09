import { beforeEach, expect, it, vi } from "vitest";
const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { swelloAccountMapping: { findMany } } }));
import { loadSwelloTikTokDefaultsAvailability } from "../account-capability";
beforeEach(() => findMany.mockReset());
it("returns only matching account identity from one scoped batch without exposing provider IDs", async () => {
  findMany.mockResolvedValue([{ connectedAccountId: "account", remoteAccountId: 9, creatorMapping: { campaignId: "campaign" }, connectedAccount: { campaignId: "campaign", providerAccountId: "9", platformUserId: "partner:swello:9" } }]);
  expect(await loadSwelloTikTokDefaultsAvailability("owner", [{ id: "account", campaignId: "campaign" }])).toEqual(new Set(["account"]));
  expect(findMany).toHaveBeenCalledTimes(1);
  expect(findMany.mock.calls[0][0].where.creatorMapping).toMatchObject({ creatorUserId: "owner", revokedAt: null, campaign: { userId: "owner", archivedAt: null, fulfilment: "BOOSTED" } });
  expect(findMany.mock.calls[0][0].where.connectedAccount).toMatchObject({ userId: "owner", disconnectedAt: null, provider: "PARTNER", accessToken: "", platform: "TIKTOK" });
});
it.each([{ providerAccountId: "wrong", platformUserId: "partner:swello:9" }, { providerAccountId: "9", platformUserId: "native:9" }])("refuses mismatched connected identity", async connectedAccount => {
  findMany.mockResolvedValue([{ connectedAccountId: "account", remoteAccountId: 9, creatorMapping: { campaignId: "campaign" }, connectedAccount: { campaignId: "campaign", ...connectedAccount } }]);
  expect(await loadSwelloTikTokDefaultsAvailability("owner", [{ id: "account", campaignId: "campaign" }])).toEqual(new Set());
});
it("does not query with no visible accounts", async () => {
  expect(await loadSwelloTikTokDefaultsAvailability("owner", [])).toEqual(new Set()); expect(findMany).not.toHaveBeenCalled();
});
