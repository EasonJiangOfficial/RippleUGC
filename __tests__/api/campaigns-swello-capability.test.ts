import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const f = vi.hoisted(() => ({ capability: vi.fn().mockResolvedValue(new Set(["mapped"])), campaigns: vi.fn().mockResolvedValue([{ id: "campaign", userId: "owner", brandId: null, logo: null, paymentPerVideo: null, connectedAccounts: [{ id: "mapped", platform: "TIKTOK", provider: "PARTNER", username: "synthetic", needsReauthAt: null }, { id: "native", platform: "TIKTOK", provider: "POST_FOR_ME", username: "native", needsReauthAt: null }] }]) }));
const linkStates = vi.hoisted(() => vi.fn().mockResolvedValue(new Map()));
const instagramCapability = vi.hoisted(() => vi.fn().mockResolvedValue({ instagram: new Set(), facebook: new Set(), trialReel: new Set() }));
vi.mock("@/lib/prisma", () => ({ prisma: { campaign: { findMany: f.campaigns } } }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: async () => ({ actingUserId: "owner", impersonating: false }) }));
vi.mock("@/lib/swello/account-capability", () => ({ loadSwelloTikTokDefaultsAvailability: f.capability, loadSwelloYouTubeDefaultsAvailability: async () => new Set(["youtube"]), loadSwelloInstagramAvailability: instagramCapability, loadSwelloLinkStates: linkStates }));
vi.mock("@/lib/resolve-image", () => ({ resolveDisplayImage: async () => null }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/plan", () => ({ canCreateCampaign: vi.fn(), incrementCampaignUsage: vi.fn() }));
import { GET } from "@/app/api/campaigns/route";
it("adds YouTube availability without provider identifiers", async () => {
  f.campaigns.mockResolvedValueOnce([{ id: "campaign", userId: "owner", brandId: null, logo: null, paymentPerVideo: null, connectedAccounts: [{ id: "youtube", platform: "YOUTUBE", provider: "PARTNER", username: "synthetic", needsReauthAt: null }] }]);
  const body = await (await GET(new NextRequest("http://localhost/api/campaigns"))).json();
  expect(body[0].connectedAccounts[0]).toMatchObject({ swelloYouTubeDefaultsAvailable: true, swelloTikTokDefaultsAvailable: false });
  expect(JSON.stringify(body)).not.toMatch(/remoteAccountId|accessToken|needsReauthAt/);
});
it("serializes only the safe capability boolean for owned visible accounts", async () => {
  const response = await GET(new NextRequest("http://localhost/api/campaigns"));
  const body = await response.json();
  expect(body[0].connectedAccounts.map((a: { swelloTikTokDefaultsAvailable: boolean }) => a.swelloTikTokDefaultsAvailable)).toEqual([true, false]);
  expect(f.capability).toHaveBeenCalledWith("owner", [{ id: "mapped", campaignId: "campaign" }]);
  expect(JSON.stringify(body)).not.toMatch(/remoteAccountId|accessToken|needsReauthAt/);
});
it("exposes Instagram and linked Facebook booleans only for the scoped partner accounts", async () => {
  f.campaigns.mockResolvedValueOnce([{ id: "campaign", userId: "owner", brandId: null, logo: null, paymentPerVideo: null, connectedAccounts: [
    { id: "ig-linked", platform: "INSTAGRAM", provider: "PARTNER", username: "linked", needsReauthAt: null },
    { id: "ig-only", platform: "INSTAGRAM", provider: "PARTNER", username: "unlinked", needsReauthAt: null },
    { id: "ig-unavailable", platform: "INSTAGRAM", provider: "PARTNER", username: "unavailable", needsReauthAt: null },
    { id: "ig-native", platform: "INSTAGRAM", provider: "POST_FOR_ME", username: "native", needsReauthAt: null },
  ] }]);
  instagramCapability.mockResolvedValueOnce({ instagram: new Set(["ig-linked", "ig-only"]), facebook: new Set(["ig-linked"]), trialReel: new Set(["ig-only"]) });
  const body = await (await GET(new NextRequest("http://localhost/api/campaigns"))).json();
  expect(instagramCapability).toHaveBeenLastCalledWith("owner", [
    { id: "ig-linked", campaignId: "campaign" },
    { id: "ig-only", campaignId: "campaign" },
    { id: "ig-unavailable", campaignId: "campaign" },
  ]);
  expect(body[0].connectedAccounts.map((account: { swelloInstagramAvailable: boolean; swelloFacebookCrosspostAvailable: boolean }) => [account.swelloInstagramAvailable, account.swelloFacebookCrosspostAvailable])).toEqual([[true, true], [true, false], [false, false], [false, false]]);
  expect(body[0].connectedAccounts.map((account: { swelloTrialReelAvailable: boolean }) => account.swelloTrialReelAvailable)).toEqual([false, true, false, false]);
  expect(JSON.stringify(body)).not.toMatch(/remoteAccountId|accessToken|needsReauthAt/);
});
it("names why each partner account is unavailable, and only for partner accounts", async () => {
  linkStates.mockResolvedValueOnce(new Map([["mapped", "not_linked"]]));
  const body = await (await GET(new NextRequest("http://localhost/api/campaigns"))).json();
  expect(linkStates).toHaveBeenLastCalledWith("owner", ["mapped"]);
  expect(body[0].connectedAccounts.map((a: { swelloLinkState: unknown }) => a.swelloLinkState)).toEqual(["not_linked", null]);
});
