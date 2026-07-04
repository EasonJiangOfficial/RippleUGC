/**
 * Unit tests for the inspiration-source niche inheritance helpers
 * (lib/campaign/niche-stamp.ts):
 *
 *   - stampInspirationCreatorNicheFromCampaign — the WRITE path that fills a
 *     PublicCreator's popularNicheId from the campaign it inspires. Must be
 *     FILL-IF-NULL (never overwrite a manual/admin-curated niche → the
 *     `popularNicheId: null` filter is load-bearing), must NO-OP when the
 *     campaign has no niche (never blanket-write a wrong/empty niche), must
 *     honour the master-campaign fallback, and must NEVER throw.
 *
 *   - deriveInspirationNichesForCreators — the READ/display path that suggests a
 *     niche for the admin dropdown. Multi-campaign tiebreak = MOST-RECENT source
 *     whose campaign actually resolves to a niche; a creator with only
 *     niche-less campaigns must be ABSENT from the result (never fabricate a
 *     niche); master fallback is batched; empty input issues no queries.
 *
 * These are the real failure modes: a naive implementation that (a) overwrites a
 * manual niche, (b) writes when the campaign has none, or (c) returns a niche
 * for a creator whose campaigns have none would silently mis-file creators on
 * the public Inspiration page. Each is asserted below.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  campaign: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
  },
  publicCreator: {
    updateMany: vi.fn(),
  },
  campaignRefreshLink: {
    findMany: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  stampInspirationCreatorNicheFromCampaign,
  deriveInspirationNichesForCreators,
} from "@/lib/campaign/niche-stamp";

beforeEach(() => {
  vi.clearAllMocks();
  // Default: no legacy same-name master.
  mockPrisma.campaign.findFirst.mockResolvedValue(null);
  mockPrisma.publicCreator.updateMany.mockResolvedValue({ count: 1 });
});

// ─── stampInspirationCreatorNicheFromCampaign (write, fill-if-null) ──────────

describe("stampInspirationCreatorNicheFromCampaign", () => {
  it("fills popularNicheId from the campaign's own niche, gated on null", async () => {
    mockPrisma.campaign.findUnique.mockResolvedValue({
      nicheId: "niche-x",
      masterCampaignId: null,
      brandId: null,
      userId: "u1",
      name: "Fitness",
    });

    await stampInspirationCreatorNicheFromCampaign("camp-1", "pc-1");

    expect(mockPrisma.publicCreator.updateMany).toHaveBeenCalledTimes(1);
    const arg = mockPrisma.publicCreator.updateMany.mock.calls[0][0];
    // The null filter is what makes this a non-destructive fill — a manually
    // set niche is excluded from the WHERE, so it can never be overwritten.
    expect(arg.where).toEqual({ id: "pc-1", popularNicheId: null });
    expect(arg.data).toEqual({ popularNicheId: "niche-x" });
  });

  it("NEVER overwrites a manual niche — the write matches 0 rows and does not throw", async () => {
    mockPrisma.campaign.findUnique.mockResolvedValue({
      nicheId: "niche-x",
      masterCampaignId: null,
      brandId: null,
      userId: "u1",
      name: "Fitness",
    });
    // Row already has a manual niche → the `popularNicheId: null` filter
    // matches nothing. Prisma returns count 0; the helper must tolerate it.
    mockPrisma.publicCreator.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      stampInspirationCreatorNicheFromCampaign("camp-1", "pc-1"),
    ).resolves.toBeUndefined();

    // Still guarded on null — proves the manual override is respected.
    expect(mockPrisma.publicCreator.updateMany.mock.calls[0][0].where).toEqual({
      id: "pc-1",
      popularNicheId: null,
    });
  });

  it("NO-OPs (no write) when the campaign has no niche and no master", async () => {
    mockPrisma.campaign.findUnique.mockResolvedValue({
      nicheId: null,
      masterCampaignId: null,
      brandId: null,
      userId: "u1",
      name: "Untagged",
    });

    await stampInspirationCreatorNicheFromCampaign("camp-1", "pc-1");

    // Critical: must not blanket-write a null/wrong niche.
    expect(mockPrisma.publicCreator.updateMany).not.toHaveBeenCalled();
  });

  it("falls back to the master campaign's niche when the replica has none", async () => {
    mockPrisma.campaign.findUnique.mockImplementation(
      async ({ where }: { where: { id: string } }) => {
        if (where.id === "replica-1") {
          return {
            nicheId: null,
            masterCampaignId: "master-1",
            brandId: null,
            userId: "u1",
            name: "Fitness",
          };
        }
        if (where.id === "master-1") return { nicheId: "niche-master" };
        return null;
      },
    );

    await stampInspirationCreatorNicheFromCampaign("replica-1", "pc-1");

    expect(mockPrisma.publicCreator.updateMany.mock.calls[0][0].data).toEqual({
      popularNicheId: "niche-master",
    });
  });

  it("never throws when the update rejects (best-effort)", async () => {
    mockPrisma.campaign.findUnique.mockResolvedValue({
      nicheId: "niche-x",
      masterCampaignId: null,
      brandId: null,
      userId: "u1",
      name: "Fitness",
    });
    mockPrisma.publicCreator.updateMany.mockRejectedValue(new Error("db down"));

    await expect(
      stampInspirationCreatorNicheFromCampaign("camp-1", "pc-1"),
    ).resolves.toBeUndefined();
  });
});

// ─── deriveInspirationNichesForCreators (read/display suggestion) ────────────

describe("deriveInspirationNichesForCreators", () => {
  it("returns an empty map and issues no queries for empty input", async () => {
    const map = await deriveInspirationNichesForCreators([]);
    expect(map.size).toBe(0);
    expect(mockPrisma.campaignRefreshLink.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
  });

  it("picks the most-recent source whose campaign resolves to a niche", async () => {
    // Returned newest-first (the query orders createdAt desc). pc-1's newest
    // campaign has NO niche; the next one does → that older niche must win
    // rather than yielding nothing.
    mockPrisma.campaignRefreshLink.findMany.mockResolvedValue([
      { target: { publicCreatorId: "pc-1" }, campaign: { nicheId: null, masterCampaignId: null } },
      { target: { publicCreatorId: "pc-1" }, campaign: { nicheId: "niche-old", masterCampaignId: null } },
      // pc-2's newest campaign has a niche → it wins over the older one.
      { target: { publicCreatorId: "pc-2" }, campaign: { nicheId: "niche-new", masterCampaignId: null } },
      { target: { publicCreatorId: "pc-2" }, campaign: { nicheId: "niche-stale", masterCampaignId: null } },
    ]);

    const map = await deriveInspirationNichesForCreators(["pc-1", "pc-2"]);

    expect(map.get("pc-1")).toBe("niche-old");
    expect(map.get("pc-2")).toBe("niche-new");
    // No master lookups were needed.
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
  });

  it("does NOT fabricate a niche for a creator whose campaigns all lack one", async () => {
    mockPrisma.campaignRefreshLink.findMany.mockResolvedValue([
      { target: { publicCreatorId: "pc-3" }, campaign: { nicheId: null, masterCampaignId: null } },
      { target: { publicCreatorId: "pc-3" }, campaign: { nicheId: null, masterCampaignId: null } },
    ]);

    const map = await deriveInspirationNichesForCreators(["pc-3"]);

    expect(map.has("pc-3")).toBe(false);
    expect(map.get("pc-3")).toBeUndefined();
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
  });

  it("resolves the master niche (batched) when the source's campaign is a niche-less replica", async () => {
    mockPrisma.campaignRefreshLink.findMany.mockResolvedValue([
      { target: { publicCreatorId: "pc-4" }, campaign: { nicheId: null, masterCampaignId: "master-9" } },
    ]);
    mockPrisma.campaign.findMany.mockResolvedValue([
      { id: "master-9", nicheId: "niche-master" },
    ]);

    const map = await deriveInspirationNichesForCreators(["pc-4"]);

    expect(map.get("pc-4")).toBe("niche-master");
    // Batched: exactly one master lookup for the whole set.
    expect(mockPrisma.campaign.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.campaign.findMany.mock.calls[0][0].where).toEqual({
      id: { in: ["master-9"] },
    });
  });

  it("only queries the creator ids it was given (dedup applied)", async () => {
    mockPrisma.campaignRefreshLink.findMany.mockResolvedValue([]);

    await deriveInspirationNichesForCreators(["pc-1", "pc-1", ""]);

    const whereArg = mockPrisma.campaignRefreshLink.findMany.mock.calls[0][0].where;
    expect(whereArg).toEqual({ target: { publicCreatorId: { in: ["pc-1"] } } });
  });

  it("returns an empty map (no throw) when the query fails", async () => {
    mockPrisma.campaignRefreshLink.findMany.mockRejectedValue(new Error("db down"));

    const map = await deriveInspirationNichesForCreators(["pc-1"]);

    expect(map.size).toBe(0);
  });
});
