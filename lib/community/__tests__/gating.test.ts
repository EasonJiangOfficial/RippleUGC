/**
 * Unit tests for lib/community/gating.ts — the backend metrics-only guards.
 *
 * COMMUNITY orgs are metrics-only: posting/payout/approval routes call
 * `assertCommunityAllowed` (alias `blockIfCommunityOrg`) and must 403 when the
 * acting user's `orgType === "COMMUNITY"`, else pass through (null). `orgType`
 * is read from the DB, never trusted from a token. Mirrors the vi.hoisted +
 * vi.mock(@/lib/prisma) pattern used across the suite.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Hoisted mocks ──────────────────────────────────────────────────────────
const mocks = vi.hoisted(() => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

// ── Imports (after mocks) ──────────────────────────────────────────────────
import {
  COMMUNITY_ORG_TYPE,
  COMMUNITY_HIDDEN_BRAND_NAV,
  isCommunityOrg,
  assertCommunityAllowed,
  blockIfCommunityOrg,
} from "@/lib/community/gating";

describe("lib/community/gating", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("constants", () => {
    it("COMMUNITY_ORG_TYPE is the discriminator literal", () => {
      expect(COMMUNITY_ORG_TYPE).toBe("COMMUNITY");
    });

    it("COMMUNITY_HIDDEN_BRAND_NAV hides the payments nav prefix", () => {
      expect(COMMUNITY_HIDDEN_BRAND_NAV.has("/brand/payments")).toBe(true);
    });

    it("does not hide unrelated brand nav prefixes", () => {
      expect(COMMUNITY_HIDDEN_BRAND_NAV.has("/brand/dashboard")).toBe(false);
      expect(COMMUNITY_HIDDEN_BRAND_NAV.has("/brand/creators")).toBe(false);
    });
  });

  describe("isCommunityOrg", () => {
    it("returns true when the user's orgType is COMMUNITY", async () => {
      mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });

      await expect(isCommunityOrg("user-1")).resolves.toBe(true);
      expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith({
        where: { id: "user-1" },
        select: { orgType: true },
      });
    });

    it("returns false when the user's orgType is BRAND", async () => {
      mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });

      await expect(isCommunityOrg("user-1")).resolves.toBe(false);
    });

    it("returns false when the user does not exist", async () => {
      mocks.prisma.user.findUnique.mockResolvedValue(null);

      await expect(isCommunityOrg("missing")).resolves.toBe(false);
    });

    it("returns false when orgType is null/undefined", async () => {
      mocks.prisma.user.findUnique.mockResolvedValue({ orgType: null });

      await expect(isCommunityOrg("user-1")).resolves.toBe(false);
    });
  });

  describe("assertCommunityAllowed", () => {
    it("returns a 403 NextResponse for a COMMUNITY org", async () => {
      mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });

      const res = await assertCommunityAllowed("comm-1");
      expect(res).not.toBeNull();
      expect(res?.status).toBe(403);
      const body = await res!.json();
      expect(body).toEqual({ error: "Not available for communities" });
    });

    it("returns null (pass-through) for a BRAND org", async () => {
      mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });

      await expect(assertCommunityAllowed("brand-1")).resolves.toBeNull();
    });

    it("returns null when the user does not exist", async () => {
      mocks.prisma.user.findUnique.mockResolvedValue(null);

      await expect(assertCommunityAllowed("ghost")).resolves.toBeNull();
    });
  });

  describe("blockIfCommunityOrg alias", () => {
    it("is the same function reference as assertCommunityAllowed", () => {
      expect(blockIfCommunityOrg).toBe(assertCommunityAllowed);
    });

    it("403s a COMMUNITY org through the alias", async () => {
      mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });

      const res = await blockIfCommunityOrg("comm-1");
      expect(res?.status).toBe(403);
    });
  });
});
