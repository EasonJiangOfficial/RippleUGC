import { describe, it, expect, vi, beforeEach } from "vitest";

const upsertTarget = vi.hoisted(() => vi.fn());
const updateTarget = vi.hoisted(() => vi.fn());
const upsertLink = vi.hoisted(() => vi.fn());
const findTarget = vi.hoisted(() => vi.fn());
const deleteMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    refreshTarget: {
      upsert: upsertTarget,
      update: updateTarget,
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
  ensurePublicCreatorTarget,
  linkTargetToCampaign,
  linkPublicCreatorToCampaign,
  unlinkPublicCreatorFromCampaign,
} from "@/lib/refresh/targets";

beforeEach(() => {
  vi.clearAllMocks();
  upsertTarget.mockResolvedValue({ id: "target-1", publicCreatorId: "pc-1" });
  updateTarget.mockResolvedValue({ id: "target-1" });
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

describe("ensurePublicCreatorTarget is non-repointing", () => {
  it("never writes publicCreatorId on the dedupKey conflict arm", async () => {
    // The shared (lowercased) dedupKey target currently serves a DIFFERENT
    // PublicCreator row (e.g. a legacy mixed-case one) with live links.
    upsertTarget.mockResolvedValueOnce({
      id: "target-1",
      publicCreatorId: "pc-mixed-case",
    });

    const targetId = await ensurePublicCreatorTarget(
      "pc-lowercase",
      "TIKTOK",
      "beschylifts",
    );

    expect(targetId).toBe("target-1");
    // Repointing (`update: { publicCreatorId }`) would silently move EVERY
    // campaign's links for this handle — manual ones included — onto the
    // caller's row. The conflict arm must write NOTHING.
    expect(upsertTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { dedupKey: "pc:TIKTOK:beschylifts" },
        create: {
          kind: "PUBLIC_CREATOR",
          dedupKey: "pc:TIKTOK:beschylifts",
          publicCreatorId: "pc-lowercase",
        },
        update: {},
      }),
    );
    // …and no repair write fires while the target still has a live row.
    expect(updateTarget).not.toHaveBeenCalled();
  });

  it("repairs an ORPHANED target (null publicCreatorId) with the caller's row", async () => {
    upsertTarget.mockResolvedValueOnce({ id: "target-9", publicCreatorId: null });

    const targetId = await ensurePublicCreatorTarget("pc-1", "INSTAGRAM", "creator");

    expect(targetId).toBe("target-9");
    expect(updateTarget).toHaveBeenCalledWith({
      where: { dedupKey: "pc:INSTAGRAM:creator" },
      data: { publicCreatorId: "pc-1" },
    });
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
