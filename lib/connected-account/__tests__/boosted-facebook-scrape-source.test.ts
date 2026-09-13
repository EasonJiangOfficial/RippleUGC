import { beforeEach, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  campaign: { findUnique: vi.fn() },
  connectedAccount: { findFirst: vi.fn(), update: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: (fn: (tx: typeof db) => unknown) => fn(db) } }));

import {
  normalizeFacebookAccountUrl,
  saveBoostedFacebookScrapeSource,
} from "../boosted-facebook-scrape-source";

beforeEach(() => {
  vi.resetAllMocks();
  db.campaign.findUnique.mockResolvedValue({ userId: "creator-1", fulfilment: "BOOSTED", archivedAt: null, masterCampaignId: null });
  db.connectedAccount.findFirst.mockResolvedValue({ id: "ig-1" });
});

it.each([
  ["https://facebook.com/acme?utm_source=test#about", "https://www.facebook.com/acme"],
  ["http://www.facebook.com/acme/", "https://www.facebook.com/acme"],
  ["https://m.facebook.com/profile.php?id=123&utm_campaign=x", "https://www.facebook.com/profile.php?id=123"],
])("normalizes a public Facebook account URL %s", (input, expected) => {
  expect(normalizeFacebookAccountUrl(input)).toBe(expected);
});

it.each([
  "https://evil.example/acme",
  "https://facebook.com@evil.example/acme",
  "ftp://facebook.com/acme",
  "https://facebook.com/reel/123",
  "https://facebook.com/acme/posts/123",
  "https://facebook.com/",
  "https://facebook.com/profile.php?utm_source=x",
])("rejects non-account or unsafe URL %s", input => {
  expect(() => normalizeFacebookAccountUrl(input)).toThrow("Facebook Page or public-profile URL");
});

it.each(["PAGE", "PROFILE"] as const)("saves a %s analytics source on the scoped Boosted Instagram account", async facebookResourceKind => {
  await expect(saveBoostedFacebookScrapeSource({
    campaignId: "campaign-1",
    connectedAccountId: "ig-1",
    facebookScrapeUrl: "https://facebook.com/acme?utm_source=test",
    facebookResourceKind,
  })).resolves.toEqual({
    ok: true,
    connectedAccountId: "ig-1",
    facebookScrapeUrl: "https://www.facebook.com/acme",
    facebookResourceKind,
  });
  expect(db.connectedAccount.findFirst).toHaveBeenCalledWith({
    where: { id: "ig-1", userId: "creator-1", campaignId: "campaign-1", platform: "INSTAGRAM", provider: "PARTNER", disconnectedAt: null },
    select: { id: true },
  });
  expect(db.connectedAccount.update).toHaveBeenCalledWith({
    where: { id: "ig-1" },
    data: { boostedFacebookScrapeUrl: "https://www.facebook.com/acme", boostedFacebookSyncState: { v: 0, resourceKind: facebookResourceKind } },
  });
  expect(db.connectedAccount.update.mock.calls[0][0].data).not.toHaveProperty("boostedFacebookCrosspost");
});

it("requires public-profile type for profile.php URLs", async () => {
  await expect(saveBoostedFacebookScrapeSource({
    campaignId: "campaign-1", connectedAccountId: "ig-1",
    facebookScrapeUrl: "https://facebook.com/profile.php?id=123", facebookResourceKind: "PAGE",
  })).rejects.toMatchObject({ reason: "INVALID_URL" });
  expect(db.connectedAccount.update).not.toHaveBeenCalled();
});

it("clears the optional source without changing posting preferences", async () => {
  await saveBoostedFacebookScrapeSource({
    campaignId: "campaign-1", connectedAccountId: "ig-1", facebookScrapeUrl: null, facebookResourceKind: "PAGE",
  });
  expect(db.connectedAccount.update).toHaveBeenCalledWith({
    where: { id: "ig-1" }, data: { boostedFacebookScrapeUrl: null, boostedFacebookSyncState: Prisma.DbNull },
  });
  expect(db.connectedAccount.update.mock.calls[0][0].data).not.toHaveProperty("boostedFacebookCrosspost");
});

it("refuses normal deals and accounts outside the deal owner/platform/provider scope", async () => {
  db.campaign.findUnique.mockResolvedValue({ userId: "creator-1", fulfilment: "NORMAL", archivedAt: null, masterCampaignId: null });
  await expect(saveBoostedFacebookScrapeSource({ campaignId: "campaign-1", connectedAccountId: "ig-1", facebookScrapeUrl: null, facebookResourceKind: "PAGE" })).rejects.toMatchObject({ reason: "NOT_BOOSTED" });
  expect(db.connectedAccount.update).not.toHaveBeenCalled();

  db.campaign.findUnique.mockResolvedValue({ userId: "creator-1", fulfilment: "BOOSTED", archivedAt: null, masterCampaignId: null });
  db.connectedAccount.findFirst.mockResolvedValue(null);
  await expect(saveBoostedFacebookScrapeSource({ campaignId: "campaign-1", connectedAccountId: "foreign", facebookScrapeUrl: null, facebookResourceKind: "PAGE" })).rejects.toMatchObject({ reason: "ACCOUNT_NOT_AVAILABLE" });
  expect(db.connectedAccount.update).not.toHaveBeenCalled();
});
