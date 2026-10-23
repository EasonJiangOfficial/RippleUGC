import { beforeEach, expect, it, vi } from "vitest";
const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { swelloAccountMapping: { findMany } } }));
import { loadSwelloInstagramAvailability, loadSwelloTikTokDefaultsAvailability, loadSwelloYouTubeDefaultsAvailability } from "../account-capability";
beforeEach(() => findMany.mockReset());
it("never exposes Facebook availability without the Instagram capability from the same display snapshot", async () => {
  findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ connectedAccountId: "instagram", remoteAccountId: 9, creatorMapping: { campaignId: "campaign" }, connectedAccount: { campaignId: "campaign", providerAccountId: "9", platformUserId: "partner:swello:9" } }]).mockResolvedValueOnce([]);
  const result = await loadSwelloInstagramAvailability("owner", [{ id: "instagram", campaignId: "campaign" }]);
  expect(result).toEqual({ instagram: new Set(), facebook: new Set(), trialReel: new Set() });
  expect(findMany.mock.calls[1][0].where).toMatchObject({ platform: "INSTAGRAM", facebookLinked: true, schedulable: true });
});
it("keeps YouTube mapping and account proof platform-specific", async () => {
  findMany.mockResolvedValue([{ connectedAccountId: "youtube", remoteAccountId: 9, creatorMapping: { campaignId: "campaign" }, connectedAccount: { campaignId: "campaign", providerAccountId: "9", platformUserId: "partner:swello:9" } }]);
  expect(await loadSwelloYouTubeDefaultsAvailability("owner", [{ id: "youtube", campaignId: "campaign" }])).toEqual(new Set(["youtube"]));
  expect(findMany.mock.calls[0][0].where).toMatchObject({ platform: "YOUTUBE", schedulable: true, connectedAccount: { platform: "YOUTUBE", userId: "owner", provider: "PARTNER", accessToken: "", disconnectedAt: null }, creatorMapping: { revokedAt: null, creatorUserId: "owner" } });
  expect(await loadSwelloYouTubeDefaultsAvailability("owner", [{ id: "youtube", campaignId: "foreign" }])).toEqual(new Set());
});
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
it("names why a partner account cannot boosted-post: never linked vs not activated by the partner", async () => {
  const { loadSwelloLinkStates } = await import("../account-capability");
  findMany.mockResolvedValue([{ connectedAccountId: "waiting", schedulable: false }, { connectedAccountId: "ready", schedulable: true }]);
  const states = await loadSwelloLinkStates("owner", ["handle-only", "waiting", "ready"]);
  expect(states).toEqual(new Map([["handle-only", "not_linked"], ["waiting", "not_ready"]]));
  expect(findMany.mock.calls[0][0].where).toMatchObject({ connectedAccountId: { in: ["handle-only", "waiting", "ready"] }, connectedAccount: { userId: "owner" } });
  expect(await loadSwelloLinkStates("owner", [])).toEqual(new Map());
  expect(findMany).toHaveBeenCalledTimes(1);
});
it("admin link states use the SAME predicate without a creator scope, and a revoked creator link is not linked", async () => {
  const { loadSwelloLinkStatesForAdmin } = await import("../account-capability");
  findMany.mockResolvedValue([{ connectedAccountId: "adopted", schedulable: true }]);
  expect(await loadSwelloLinkStatesForAdmin(["adopted", "handle-only"])).toEqual(new Map([["handle-only", "not_linked"]]));
  const where = findMany.mock.calls[0][0].where;
  expect(where).toMatchObject({ connectedAccountId: { in: ["adopted", "handle-only"] }, creatorMapping: { revokedAt: null } });
  expect(where.connectedAccount).toBeUndefined();
});

it("trial reel availability needs Swello's trialReelEligible flag on top of the Instagram capability", async () => {
  const row = (id: string) => ({ connectedAccountId: id, remoteAccountId: 9, creatorMapping: { campaignId: "campaign" }, connectedAccount: { campaignId: "campaign", providerAccountId: "9", platformUserId: "partner:swello:9" } });
  // instagram, facebook, trialReel queries in that order.
  findMany.mockResolvedValueOnce([row("eligible")]).mockResolvedValueOnce([]).mockResolvedValueOnce([row("eligible"), row("not-instagram")]);
  const result = await loadSwelloInstagramAvailability("owner", [{ id: "eligible", campaignId: "campaign" }, { id: "not-instagram", campaignId: "campaign" }]);
  expect(result.trialReel).toEqual(new Set(["eligible"]));
  expect(findMany.mock.calls[2][0].where).toMatchObject({ platform: "INSTAGRAM", trialReelEligible: true, schedulable: true, connectedAccount: { platform: "INSTAGRAM" } });
  expect(findMany.mock.calls[2][0].where).not.toHaveProperty("facebookLinked");
  expect(findMany.mock.calls[1][0].where).not.toHaveProperty("trialReelEligible");
});
