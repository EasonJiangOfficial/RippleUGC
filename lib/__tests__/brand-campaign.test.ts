/**
 * Tests for getOrCreateBrandCampaign in lib/brand-campaign.ts.
 * Covers lookup of an existing campaign and creation flow for new brands.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    campaign: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
    },
  },
  createId: vi.fn(() => "abcdefghijklmno"),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@paralleldrive/cuid2", () => ({ createId: mocks.createId }));

import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";

describe("getOrCreateBrandCampaign", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createId.mockReturnValue("abcdefghijklmno");
  });

  it("returns existing campaign when one exists for the brand (owner + brand match)", async () => {
    const existing = {
      id: "camp-1",
      brandId: "brand-1",
      userId: "brand-1",
      name: "Existing UGC Program",
    };
    mocks.prisma.campaign.findFirst.mockResolvedValueOnce(existing);

    const result = await getOrCreateBrandCampaign("brand-1");

    expect(result).toBe(existing);
    expect(mocks.prisma.campaign.create).not.toHaveBeenCalled();
    expect(mocks.prisma.campaign.findFirst).toHaveBeenCalledTimes(1);
  });

  it("returns brand-linked campaign when owner/brand differ but brandId matches", async () => {
    const brandLinked = { id: "camp-2", brandId: "brand-1", userId: "other" };
    // First findFirst (owner+brand) returns null → fallback findFirst (brand only) returns the record.
    mocks.prisma.campaign.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(brandLinked);

    const result = await getOrCreateBrandCampaign("brand-1");

    expect(result).toBe(brandLinked);
    expect(mocks.prisma.campaign.create).not.toHaveBeenCalled();
  });

  it("creates new campaign with brand primary color and uppercased 8-char inviteCode", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(null);
    mocks.prisma.user.findUnique.mockResolvedValue({
      brandName: "Acme",
      brandColors: { primary: "#FF0055" },
      name: null,
    });
    const created = { id: "new-camp" };
    mocks.prisma.campaign.create.mockResolvedValue(created);

    const result = await getOrCreateBrandCampaign("brand-1");

    expect(result).toBe(created);
    expect(mocks.prisma.campaign.create).toHaveBeenCalledTimes(1);
    const arg = mocks.prisma.campaign.create.mock.calls[0][0];
    expect(arg.data.brandId).toBe("brand-1");
    expect(arg.data.userId).toBe("brand-1");
    expect(arg.data.name).toBe("Acme UGC Program");
    expect(arg.data.color).toBe("#FF0055");
    expect(arg.data.inviteCode).toHaveLength(8);
    expect(arg.data.inviteCode).toBe(arg.data.inviteCode.toUpperCase());
    expect(arg.data.inviteCode).toBe("ABCDEFGH");
  });

  it("uses default color #3B82F6 when brand has no brandColors set", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(null);
    mocks.prisma.user.findUnique.mockResolvedValue({
      brandName: "NoColorBrand",
      brandColors: null,
      name: null,
    });
    mocks.prisma.campaign.create.mockResolvedValue({ id: "c" });

    await getOrCreateBrandCampaign("brand-1");

    const arg = mocks.prisma.campaign.create.mock.calls[0][0];
    expect(arg.data.color).toBe("#3B82F6");
  });

  it("uses 'Brand' as fallback when brand has no brandName or name", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(null);
    mocks.prisma.user.findUnique.mockResolvedValue({
      brandName: null,
      brandColors: null,
      name: null,
    });
    mocks.prisma.campaign.create.mockResolvedValue({ id: "c" });

    await getOrCreateBrandCampaign("brand-1");

    const arg = mocks.prisma.campaign.create.mock.calls[0][0];
    expect(arg.data.name).toBe("Brand UGC Program");
  });

  it("falls back to user.name when brandName is missing", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(null);
    mocks.prisma.user.findUnique.mockResolvedValue({
      brandName: null,
      brandColors: null,
      name: "Jane's Co",
    });
    mocks.prisma.campaign.create.mockResolvedValue({ id: "c" });

    await getOrCreateBrandCampaign("brand-1");

    const arg = mocks.prisma.campaign.create.mock.calls[0][0];
    expect(arg.data.name).toBe("Jane's Co UGC Program");
  });

  it("returns same campaign on subsequent calls (no duplicates created)", async () => {
    const existing = { id: "camp-1", brandId: "brand-1", userId: "brand-1" };
    mocks.prisma.campaign.findFirst.mockResolvedValue(existing);

    const a = await getOrCreateBrandCampaign("brand-1");
    const b = await getOrCreateBrandCampaign("brand-1");
    const c = await getOrCreateBrandCampaign("brand-1");

    expect(a).toBe(existing);
    expect(b).toBe(existing);
    expect(c).toBe(existing);
    expect(mocks.prisma.campaign.create).not.toHaveBeenCalled();
  });
});
