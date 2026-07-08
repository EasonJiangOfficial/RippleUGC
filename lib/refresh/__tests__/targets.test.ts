import { describe, it, expect, vi, beforeEach } from "vitest";

const upsertTarget = vi.hoisted(() => vi.fn());
const upsertLink = vi.hoisted(() => vi.fn());
const findTarget = vi.hoisted(() => vi.fn());
const deleteMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    refreshTarget: {
      upsert: upsertTarget,
      findFirst: findTarget,
    },
    campaignRefreshLink: {
      upsert: upsertLink,
      deleteMany: deleteMany,
    },
  },
}));

import {
  publicCreatorDedupKey,
  connectedAccountDedupKey,
  tagNameForOrigin,
  linkTargetToCampaign,
  linkPublicCreatorToCampaign,
  unlinkPublicCreatorFromCampaign,
} from "@/lib/refresh/targets";

beforeEach(() => {
  vi.clearAllMocks();
  upsertTarget.mockResolvedValue({ id: "target-1" });
  upsertLink.mockResolvedValue({ id: "link-1" });
  findTarget.mockResolvedValue({ id: "target-1" });
  deleteMany.mockResolvedValue({ count: 1 });
});

describe("publicCreatorDedupKey", () => {
  it("normalizes username to lowercase", () => {
    expect(publicCreatorDedupKey("INSTAGRAM", "FooBar")).toBe(
      "pc:INSTAGRAM:foobar",
    );
  });
});

describe("linkPublicCreatorToCampaign", () => {
  it("upserts target and campaign link", async () => {
    const linkId = await linkPublicCreatorToCampaign({
      campaignId: "camp-1",
      publicCreatorId: "pc-1",
      platform: "TIKTOK",
      username: "creator",
      origin: "MANUAL",
    });

    expect(linkId).toBe("link-1");
    expect(upsertTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { dedupKey: "pc:TIKTOK:creator" },
      }),
    );
    expect(upsertLink).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { campaignId_targetId: { campaignId: "camp-1", targetId: "target-1" } },
        create: expect.objectContaining({ origin: "MANUAL" }),
      }),
    );
  });
});

describe("linkTargetToCampaign origin is create-only for the sync path", () => {
  it("CAMPAIGN (sync) links leave origin untouched on conflict — no MANUAL→CAMPAIGN flip", async () => {
    await linkTargetToCampaign("camp-1", "target-1", "CAMPAIGN");

    // The conflict/update arm must NOT contain `origin` — otherwise a MANUAL
    // row that raced the sync would silently become sync-managed (deletable).
    expect(upsertLink).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { campaignId_targetId: { campaignId: "camp-1", targetId: "target-1" } },
        create: { campaignId: "camp-1", targetId: "target-1", origin: "CAMPAIGN" },
        update: {},
      }),
    );
  });

  it("MANUAL (manual-add) links DO write origin on conflict — protective upgrade", async () => {
    await linkTargetToCampaign("camp-1", "target-1", "MANUAL");

    expect(upsertLink).toHaveBeenCalledWith(
      expect.objectContaining({
        create: { campaignId: "camp-1", targetId: "target-1", origin: "MANUAL" },
        update: { origin: "MANUAL" },
      }),
    );
  });
});

describe("unlinkPublicCreatorFromCampaign", () => {
  it("deletes the campaign refresh link when target exists", async () => {
    await unlinkPublicCreatorFromCampaign("camp-1", "pc-1");
    expect(deleteMany).toHaveBeenCalledWith({
      where: { campaignId: "camp-1", targetId: "target-1" },
    });
  });

  it("no-ops when no target row exists", async () => {
    findTarget.mockResolvedValueOnce(null);
    await unlinkPublicCreatorFromCampaign("camp-1", "pc-missing");
    expect(deleteMany).not.toHaveBeenCalled();
  });
});

describe("connectedAccountDedupKey", () => {
  it("prefixes connected account id", () => {
    expect(connectedAccountDedupKey("ca-abc")).toBe("ca:ca-abc");
  });
});

describe("tagNameForOrigin", () => {
  it("maps MANUAL to Competitors", () => {
    expect(tagNameForOrigin("MANUAL")).toBe("Competitors");
  });
  it("maps CAMPAIGN to Brand creators", () => {
    expect(tagNameForOrigin("CAMPAIGN")).toBe("Brand creators");
  });
});
