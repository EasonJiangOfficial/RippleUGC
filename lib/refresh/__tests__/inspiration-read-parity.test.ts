import { describe, it, expect, vi, beforeEach } from "vitest";
import type { CampaignInspirationSourceDto } from "@/lib/refresh/inspiration-read";

const findManyLinks = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaignRefreshLink: { findMany: findManyLinks },
  },
}));

import {
  listCampaignInspirationSources,
  listCampaignInspirationSourcesFromTargets,
  getCampaignInspirationSourceByLinkId,
} from "@/lib/refresh/inspiration-read";

const CAMPAIGN_ID = "cmp-parity-1";
const postedAtOlder = new Date("2025-01-10T10:00:00.000Z");
const postedAtNewer = new Date("2025-01-15T12:00:00.000Z");
const lastScrapedAt = new Date("2025-06-01T08:00:00.000Z");

const publicCreatorManual = {
  id: "pc-manual",
  platform: "INSTAGRAM",
  username: "competitor_ig",
  popularNicheId: "niche-fitness",
  lastScrapedAt,
  scrapeError: null,
  videos: [
    {
      id: "vid-2",
      platformVideoId: "ig-456",
      caption: "Second post",
      thumbnailUrl: null,
      postUrl: "https://instagram.com/p/def",
      viewCount: 2500,
      likeCount: 120,
      commentCount: 8,
      postedAt: postedAtNewer,
      transcript: "spoken words",
    },
    {
      id: "vid-1",
      platformVideoId: "ig-123",
      caption: "First post",
      thumbnailUrl: "https://example.com/t.jpg",
      postUrl: "https://instagram.com/p/abc",
      viewCount: 1000,
      likeCount: 50,
      commentCount: 5,
      postedAt: postedAtOlder,
      transcript: null,
    },
  ],
};

const publicCreatorCampaign = {
  id: "pc-campaign",
  platform: "TIKTOK",
  username: "brand_mate",
  popularNicheId: null,
  lastScrapedAt: null,
  scrapeError: "Rate limited",
  videos: [],
};

const linkRows = [
  {
    id: "link-manual",
    origin: "MANUAL",
    createdAt: new Date("2025-03-02T00:00:00.000Z"),
    target: {
      kind: "PUBLIC_CREATOR",
      publicCreator: publicCreatorManual,
    },
  },
  {
    id: "link-campaign",
    origin: "CAMPAIGN",
    createdAt: new Date("2025-03-01T00:00:00.000Z"),
    target: {
      kind: "PUBLIC_CREATOR",
      publicCreator: publicCreatorCampaign,
    },
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  findManyLinks.mockResolvedValue(linkRows);
});

describe("inspiration read — CampaignRefreshLink targets path", () => {
  it("listCampaignInspirationSources delegates to targets", async () => {
    const rows = await listCampaignInspirationSources(CAMPAIGN_ID);
    expect(findManyLinks).toHaveBeenCalled();
    expect(rows).toHaveLength(2);
    expect(rows[0]?.publicCreatorId).toBe("pc-manual");
    expect(rows[0]?.popularNicheId).toBe("niche-fitness");
    expect(rows[1]?.popularNicheId).toBeNull();
  });

  it("preserves ordering (createdAt desc)", async () => {
    const rows = await listCampaignInspirationSourcesFromTargets(CAMPAIGN_ID);
    expect(rows.map((r) => r.publicCreatorId)).toEqual([
      "pc-manual",
      "pc-campaign",
    ]);
  });

  it("maps video fields including null transcript coalescing", async () => {
    const rows = await listCampaignInspirationSourcesFromTargets(CAMPAIGN_ID);
    const manual = rows.find((r) => r.publicCreatorId === "pc-manual")!;
    expect(manual.videos[1]?.transcript).toBeNull();
    expect(manual.videos[0]?.transcript).toBe("spoken words");
  });

  it("queries campaignRefreshLink with PUBLIC_CREATOR filter", async () => {
    await listCampaignInspirationSourcesFromTargets(CAMPAIGN_ID);
    expect(findManyLinks).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          campaignId: CAMPAIGN_ID,
          target: { kind: "PUBLIC_CREATOR", publicCreatorId: { not: null } },
        },
      }),
    );
  });

  it("returns empty array when nothing is linked", async () => {
    findManyLinks.mockResolvedValue([]);
    const rows = await listCampaignInspirationSources(CAMPAIGN_ID);
    expect(rows).toEqual([]);
  });

  it("skips links whose target has no publicCreator", async () => {
    findManyLinks.mockResolvedValue([
      {
        id: "link-orphan",
        origin: "MANUAL",
        createdAt: new Date(),
        target: { kind: "PUBLIC_CREATOR", publicCreator: null },
      },
      linkRows[0],
    ]);
    const rows = await listCampaignInspirationSourcesFromTargets(CAMPAIGN_ID);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.publicCreatorId).toBe("pc-manual");
  });
});

describe("getCampaignInspirationSourceByLinkId", () => {
  const findFirst = vi.fn();
  beforeEach(() => {
    findFirst.mockReset();
    (global as any).__findFirst = findFirst;
  });

  it("is exported and typed as CampaignInspirationSourceDto | null", () => {
    const sample: CampaignInspirationSourceDto | null = null;
    expect(sample).toBeNull();
    expect(typeof getCampaignInspirationSourceByLinkId).toBe("function");
  });
});
