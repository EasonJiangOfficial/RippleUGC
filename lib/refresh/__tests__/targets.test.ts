import { describe, it, expect, vi, beforeEach } from "vitest";

const upsertTarget = vi.hoisted(() => vi.fn());
const updateManyTarget = vi.hoisted(() => vi.fn());
const findUniqueTarget = vi.hoisted(() => vi.fn());
const upsertLink = vi.hoisted(() => vi.fn());
const findTarget = vi.hoisted(() => vi.fn());
const deleteMany = vi.hoisted(() => vi.fn());
const findUniquePc = vi.hoisted(() => vi.fn());
const findFirstPc = vi.hoisted(() => vi.fn());
const createPc = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    refreshTarget: {
      upsert: upsertTarget,
      updateMany: updateManyTarget,
      findUnique: findUniqueTarget,
      findFirst: findTarget,
    },
    publicCreator: {
      findUnique: findUniquePc,
      findFirst: findFirstPc,
      create: createPc,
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
  resolvePublicCreatorIdentity,
} from "@/lib/refresh/targets";

beforeEach(() => {
  vi.clearAllMocks();
  upsertTarget.mockResolvedValue({ id: "target-1", publicCreatorId: "pc-1" });
  updateManyTarget.mockResolvedValue({ count: 1 });
  findUniqueTarget.mockResolvedValue(null);
  upsertLink.mockResolvedValue({ id: "link-1" });
  findTarget.mockResolvedValue({ id: "target-1" });
  deleteMany.mockResolvedValue({ count: 1 });
  findUniquePc.mockResolvedValue(null);
  findFirstPc.mockResolvedValue(null);
  createPc.mockResolvedValue({ id: "pc-new", platform: "INSTAGRAM", username: "creator" });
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
    expect(updateManyTarget).not.toHaveBeenCalled();
  });

  it("repairs an ORPHANED target (null publicCreatorId) via a guarded CAS updateMany", async () => {
    upsertTarget.mockResolvedValueOnce({ id: "target-9", publicCreatorId: null });

    const targetId = await ensurePublicCreatorTarget("pc-1", "INSTAGRAM", "creator");

    expect(targetId).toBe("target-9");
    // Compare-and-set: the predicate carries `publicCreatorId: null` so only a
    // still-orphaned row is repaired — NOT a plain update (lost-update-shaped).
    expect(updateManyTarget).toHaveBeenCalledWith({
      where: { dedupKey: "pc:INSTAGRAM:creator", publicCreatorId: null },
      data: { publicCreatorId: "pc-1" },
    });
  });

  it("CAS repair matching 0 rows (concurrent repairer already set it) never repoints", async () => {
    // Two writers both saw a null pointer on their upsert read. The second to
    // run finds the row already repaired: the CAS predicate matches 0 rows.
    upsertTarget.mockResolvedValueOnce({ id: "target-9", publicCreatorId: null });
    updateManyTarget.mockResolvedValueOnce({ count: 0 });

    const targetId = await ensurePublicCreatorTarget("pc-late", "INSTAGRAM", "creator");

    // The repair still targets ONLY still-null rows — the count-0 result means
    // the concurrent writer's live pointer was left intact (no repoint).
    expect(targetId).toBe("target-9");
    expect(updateManyTarget).toHaveBeenCalledTimes(1);
    expect(updateManyTarget).toHaveBeenCalledWith({
      where: { dedupKey: "pc:INSTAGRAM:creator", publicCreatorId: null },
      data: { publicCreatorId: "pc-late" },
    });
  });
});

describe("resolvePublicCreatorIdentity (target-first identity adopt)", () => {
  it("(1) adopts the target's CURRENT PublicCreator row when a target exists", async () => {
    // A legacy mixed-case row already owns the handle via the shared dedupKey.
    findUniqueTarget.mockResolvedValueOnce({ publicCreatorId: "pc-mixed" });
    findUniquePc.mockResolvedValueOnce({
      id: "pc-mixed",
      platform: "INSTAGRAM",
      username: "Beschy_Phrasly",
    });

    const { creator, created } = await resolvePublicCreatorIdentity(
      "INSTAGRAM",
      "beschy_phrasly",
    );

    expect(created).toBe(false);
    expect(creator.id).toBe("pc-mixed");
    expect(creator.username).toBe("Beschy_Phrasly");
    // Target-first short-circuits: no fork, no create.
    expect(findFirstPc).not.toHaveBeenCalled();
    expect(createPc).not.toHaveBeenCalled();
  });

  it("(2) adopts an existing mixed-case row CASE-INSENSITIVELY when no target exists", async () => {
    findUniqueTarget.mockResolvedValueOnce(null);
    findFirstPc.mockResolvedValueOnce({
      id: "pc-mixed",
      platform: "INSTAGRAM",
      username: "Beschy_Phrasly",
    });

    const { creator, created } = await resolvePublicCreatorIdentity(
      "INSTAGRAM",
      "beschy_phrasly",
    );

    expect(created).toBe(false);
    expect(creator.id).toBe("pc-mixed");
    // The adopt lookup is case-insensitive (lower(username) index).
    expect(findFirstPc).toHaveBeenCalledWith({
      where: {
        platform: "INSTAGRAM",
        username: { equals: "beschy_phrasly", mode: "insensitive" },
      },
    });
    // No parallel lowercase row is forked.
    expect(createPc).not.toHaveBeenCalled();
  });

  it("(3) creates the exact-lowercase row only when nothing exists for the handle", async () => {
    findUniqueTarget.mockResolvedValueOnce(null);
    findFirstPc.mockResolvedValueOnce(null);
    createPc.mockResolvedValueOnce({
      id: "pc-new",
      platform: "INSTAGRAM",
      username: "brandnew",
    });

    const { creator, created } = await resolvePublicCreatorIdentity(
      "INSTAGRAM",
      "brandnew",
    );

    expect(created).toBe(true);
    expect(creator.id).toBe("pc-new");
    expect(createPc).toHaveBeenCalledWith({
      data: { platform: "INSTAGRAM", username: "brandnew" },
    });
  });

  it("falls through to the adopt path when a target row exists but its PublicCreator is gone", async () => {
    // Anomalous: dedupKey target present but its row was deleted. Must not
    // return null — fall through to the case-insensitive adopt / create.
    findUniqueTarget.mockResolvedValueOnce({ publicCreatorId: "pc-ghost" });
    findUniquePc.mockResolvedValueOnce(null);
    findFirstPc.mockResolvedValueOnce(null);
    createPc.mockResolvedValueOnce({
      id: "pc-new",
      platform: "TIKTOK",
      username: "handle",
    });

    const { creator, created } = await resolvePublicCreatorIdentity(
      "TIKTOK",
      "handle",
    );

    expect(created).toBe(true);
    expect(creator.id).toBe("pc-new");
    expect(findFirstPc).toHaveBeenCalled();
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
