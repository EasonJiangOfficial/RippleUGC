import { describe, it, expect, vi, beforeEach } from "vitest";
import type { CampaignInspirationSourceDto } from "@/lib/refresh/inspiration-read";

const findManyLegacy = vi.hoisted(() => vi.fn());
const findManyLinks = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    inspirationSource: { findMany: findManyLegacy },
    campaignRefreshLink: { findMany: findManyLinks },
  },
}));

import {
  listCampaignInspirationSourcesLegacy,
  listCampaignInspirationSourcesFromTargets,
} from "@/lib/refresh/inspiration-read";

const CAMPAIGN_ID = "cmp-parity-1";
const postedAtOlder = new Date("2025-01-10T10:00:00.000Z");
const postedAtNewer = new Date("2025-01-15T12:00:00.000Z");
const lastScrapedAt = new Date("2025-06-01T08:00:00.000Z");

const publicCreatorManual = {
  id: "pc-manual",
  platform: "INSTAGRAM",
  username: "competitor_ig",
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
  lastScrapedAt: null,
  scrapeError: "Rate limited",
  videos: [],
};

/** Strip link/source ids — Phase 3 maps InspirationSource.id → CampaignRefreshLink.id. */
function parityPayload(
  rows: CampaignInspirationSourceDto[],
): Omit<CampaignInspirationSourceDto, "id">[] {
  return rows
    .map(({ id: _id, ...rest }) => rest)
    .sort((a, b) => a.publicCreatorId.localeCompare(b.publicCreatorId));
}

beforeEach(() => {
  vi.clearAllMocks();

  findManyLegacy.mockResolvedValue([
    {
      id: "legacy-src-manual",
      origin: "MANUAL",
      createdAt: new Date("2025-03-02T00:00:00.000Z"),
      publicCreator: publicCreatorManual,
    },
    {
      id: "legacy-src-campaign",
      origin: "CAMPAIGN",
      createdAt: new Date("2025-03-01T00:00:00.000Z"),
      publicCreator: publicCreatorCampaign,
    },
  ]);

  findManyLinks.mockResolvedValue([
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
  ]);
});

describe("inspiration read parity — legacy vs targets", () => {
  it("returns identical DTO payloads for the same underlying creators", async () => {
    const [legacy, targets] = await Promise.all([
      listCampaignInspirationSourcesLegacy(CAMPAIGN_ID),
      listCampaignInspirationSourcesFromTargets(CAMPAIGN_ID),
    ]);

    expect(parityPayload(legacy)).toEqual(parityPayload(targets));
  });

  it("preserves legacy ordering (createdAt desc) on both paths", async () => {
    const [legacy, targets] = await Promise.all([
      listCampaignInspirationSourcesLegacy(CAMPAIGN_ID),
      listCampaignInspirationSourcesFromTargets(CAMPAIGN_ID),
    ]);

    expect(legacy.map((r) => r.publicCreatorId)).toEqual([
      "pc-manual",
      "pc-campaign",
    ]);
    expect(targets.map((r) => r.publicCreatorId)).toEqual([
      "pc-manual",
      "pc-campaign",
    ]);
  });

  it("maps video fields identically including null transcript coalescing", async () => {
    const [legacy, targets] = await Promise.all([
      listCampaignInspirationSourcesLegacy(CAMPAIGN_ID),
      listCampaignInspirationSourcesFromTargets(CAMPAIGN_ID),
    ]);

    const manualLegacy = legacy.find((r) => r.publicCreatorId === "pc-manual")!;
    const manualTargets = targets.find((r) => r.publicCreatorId === "pc-manual")!;

    expect(manualLegacy.videos).toEqual(manualTargets.videos);
    expect(manualLegacy.videos[1]?.transcript).toBeNull();
    expect(manualLegacy.videos[0]?.transcript).toBe("spoken words");
  });

  it("queries the expected prisma models for each path", async () => {
    await listCampaignInspirationSourcesLegacy(CAMPAIGN_ID);
    await listCampaignInspirationSourcesFromTargets(CAMPAIGN_ID);

    expect(findManyLegacy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { campaignId: CAMPAIGN_ID, publicCreatorId: { not: null } },
      }),
    );
    expect(findManyLinks).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          campaignId: CAMPAIGN_ID,
          target: { kind: "PUBLIC_CREATOR", publicCreatorId: { not: null } },
        },
      }),
    );
  });

  it("both paths return empty arrays when nothing is linked", async () => {
    findManyLegacy.mockResolvedValue([]);
    findManyLinks.mockResolvedValue([]);

    const [legacy, targets] = await Promise.all([
      listCampaignInspirationSourcesLegacy(CAMPAIGN_ID),
      listCampaignInspirationSourcesFromTargets(CAMPAIGN_ID),
    ]);

    expect(legacy).toEqual([]);
    expect(targets).toEqual([]);
  });

  it("targets path skips links whose target has no publicCreator", async () => {
    findManyLinks.mockResolvedValue([
      {
        id: "link-orphan",
        origin: "MANUAL",
        createdAt: new Date(),
        target: { kind: "PUBLIC_CREATOR", publicCreator: null },
      },
      {
        id: "link-manual",
        origin: "MANUAL",
        createdAt: new Date(),
        target: {
          kind: "PUBLIC_CREATOR",
          publicCreator: publicCreatorManual,
        },
      },
    ]);

    const targets = await listCampaignInspirationSourcesFromTargets(CAMPAIGN_ID);
    expect(targets).toHaveLength(1);
    expect(targets[0]?.publicCreatorId).toBe("pc-manual");
  });
});
