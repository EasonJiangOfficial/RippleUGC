import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const f = vi.hoisted(() => ({ capability: vi.fn().mockResolvedValue(new Set(["mapped"])), campaigns: vi.fn().mockResolvedValue([{ id: "campaign", userId: "owner", brandId: null, logo: null, paymentPerVideo: null, connectedAccounts: [{ id: "mapped", platform: "TIKTOK", provider: "PARTNER", username: "synthetic", needsReauthAt: null }, { id: "native", platform: "TIKTOK", provider: "POST_FOR_ME", username: "native", needsReauthAt: null }] }]) }));
vi.mock("@/lib/prisma", () => ({ prisma: { campaign: { findMany: f.campaigns } } }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: async () => ({ actingUserId: "owner", impersonating: false }) }));
vi.mock("@/lib/swello/account-capability", () => ({ loadSwelloTikTokDefaultsAvailability: f.capability, loadSwelloYouTubeDefaultsAvailability: async () => new Set(["youtube"]) }));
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
