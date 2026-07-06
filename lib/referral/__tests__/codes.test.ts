/**
 * Tests for creator referral code helpers.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  creatorReferralCode: { findUnique: vi.fn(), create: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/email/app-url", () => ({
  appUrl: () => "https://app.test.com",
}));

import {
  deriveReferralCodeBase,
  normalizeReferralCode,
  buildReferralLink,
  generateReferralCode,
  resolveReferralCode,
} from "@/lib/referral/codes";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.creatorReferralCode.findUnique.mockResolvedValue(null);
});

describe("deriveReferralCodeBase", () => {
  it("prefers marketplaceSlug", () => {
    expect(
      deriveReferralCodeBase({
        marketplaceSlug: "katie",
        name: "Katie Smith",
        email: "k@x.com",
      }),
    ).toBe("katie");
  });

  it("falls back to slugified name", () => {
    expect(
      deriveReferralCodeBase({
        marketplaceSlug: null,
        name: "Jane Doe",
        email: "j@x.com",
      }),
    ).toBe("jane-doe");
  });

  it("falls back to email local-part", () => {
    expect(
      deriveReferralCodeBase({
        marketplaceSlug: null,
        name: null,
        email: "creator@example.com",
      }),
    ).toBe("creator");
  });
});

describe("normalizeReferralCode", () => {
  it("lowercases and trims", () => {
    expect(normalizeReferralCode("  KATIE  ")).toBe("katie");
  });
});

describe("buildReferralLink", () => {
  it("builds landing URL with ref query param", () => {
    expect(buildReferralLink("Katie")).toBe(
      "https://app.test.com/?ref=katie",
    );
  });

  it("accepts custom base URL", () => {
    expect(buildReferralLink("abc", "https://preview.example.com/")).toBe(
      "https://preview.example.com/?ref=abc",
    );
  });
});

describe("generateReferralCode", () => {
  it("returns root when free", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      marketplaceSlug: "jane-doe",
      name: "Jane",
      email: "j@x.com",
    });
    expect(await generateReferralCode("u1")).toBe("jane-doe");
  });

  it("appends -2 when the root is taken", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      marketplaceSlug: null,
      name: "Jane Doe",
      email: "j@x.com",
    });
    mockPrisma.creatorReferralCode.findUnique.mockImplementation(
      ({ where }: { where: { code: string } }) =>
        Promise.resolve(where.code === "jane-doe" ? { userId: "other" } : null),
    );
    expect(await generateReferralCode("u1")).toBe("jane-doe-2");
  });

  it("throws when user is missing", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    await expect(generateReferralCode("missing")).rejects.toThrow(
      "User not found",
    );
  });
});

describe("resolveReferralCode", () => {
  it("normalizes code before lookup", async () => {
    mockPrisma.creatorReferralCode.findUnique.mockResolvedValue({
      id: "rc1",
      userId: "u1",
      code: "katie",
    });
    const row = await resolveReferralCode("  KATIE ");
    expect(row?.userId).toBe("u1");
    expect(mockPrisma.creatorReferralCode.findUnique).toHaveBeenCalledWith({
      where: { code: "katie" },
      select: { id: true, userId: true, code: true },
    });
  });

  it("returns null for empty input", async () => {
    expect(await resolveReferralCode("   ")).toBeNull();
    expect(mockPrisma.creatorReferralCode.findUnique).not.toHaveBeenCalled();
  });
});
