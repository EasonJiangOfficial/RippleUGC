/**
 * Tests for creator referral code helpers.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  creatorReferralCode: { findUnique: vi.fn(), create: vi.fn() },
}));
const ensurePromotionCode = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/referral/stripe-promotion-code", () => ({ ensureReferrerStripePromotionCode: ensurePromotionCode }));

vi.mock("@/lib/email/app-url", () => ({
  appUrl: () => "https://app.test.com",
}));

import {
  deriveReferralCodeBase,
  normalizeReferralCode,
  buildReferralLink,
  generateReferralCode,
  resolveReferralCode,
  ensureOrCreateReferralCode,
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

// ⚠️ REWRITTEN 2026-09-03. These two cases previously asserted
// `https://app.test.com/?ref=katie` — the marketing homepage. They pinned a
// BROKEN link: nothing on `/` reads `ref`, there is no middleware rule for it,
// and `setReferralCookie` has exactly one caller (the track route). So the
// program attributed nobody while its own unit test stayed green. Owner
// 2026-09-03: "make sure the referal system works with the new plans and works
// in general". The assertions are kept (same shape, same custom-base case) and
// re-pointed at the endpoint that actually sets the cookie.
describe("buildReferralLink", () => {
  it("points at the track endpoint that sets the attribution cookie", () => {
    expect(buildReferralLink("Katie")).toBe(
      "https://app.test.com/api/referral/track?ref=katie",
    );
  });

  it("accepts custom base URL", () => {
    expect(buildReferralLink("abc", "https://preview.example.com/")).toBe(
      "https://preview.example.com/api/referral/track?ref=abc",
    );
  });

  it("resolves to a path served by the referral track route", () => {
    const url = new URL(buildReferralLink("katie"));
    // The route file that owns this path — if it moves, this link goes dead
    // silently, which is exactly the failure this test exists to catch.
    expect(
      existsSync(
        join(process.cwd(), "app", url.pathname.slice(1), "route.ts"),
      ),
    ).toBe(true);
    expect(url.searchParams.get("ref")).toBe("katie");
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

describe("ensureOrCreateReferralCode", () => {
  it("preserves a legacy promo id without provisioning or using it", async () => {
    const existing = { id: "rc1", userId: "u1", code: "katie", stripePromotionCodeId: "promo_legacy", createdAt: new Date() };
    mockPrisma.creatorReferralCode.findUnique.mockResolvedValue(existing);
    await expect(ensureOrCreateReferralCode("u1")).resolves.toBe(existing);
    expect(ensurePromotionCode).not.toHaveBeenCalled();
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
