/**
 * Tests for the brand export API route (CSV generation).
 * Focuses on CSV escaping, headers, and content type.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock brand auth (team-aware) ──────────────────────────────────────────
const mockRequireBrandSession = vi.hoisted(() => vi.fn());

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

// ── Mock Prisma ────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  payCycle: { findUnique: vi.fn() },
  campaign: { findUnique: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

import { GET } from "@/app/api/brand/export/route";
import { NextRequest } from "next/server";

function makeRequest(params: Record<string, string>): NextRequest {
  const url = new URL("http://localhost/api/brand/export");
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }
  return new NextRequest(url);
}

describe("GET /api/brand/export", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireBrandSession.mockResolvedValue({
      userId: "brand-1",
      brandId: "brand-1",
      teamRole: "OWNER",
      error: null,
    });
    mockPrisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
  });

  describe("CSV generation — pay-cycle export", () => {
    it("returns correct CSV headers for pay-cycle export", async () => {
      mockPrisma.payCycle.findUnique.mockResolvedValue({
        id: "pc-1",
        brandId: "brand-1",
        periodStart: new Date("2026-01-01"),
        campaign: { name: "TestCamp" },
        entries: [],
      });

      const res = await GET(makeRequest({ type: "pay-cycle", id: "pc-1" }));
      const text = await res.text();
      const headerLine = text.split("\n")[0];

      expect(headerLine).toBe(
        "Creator,Email,Videos,Views,Base Pay,Bonus,Total"
      );
    });

    it("returns Content-Type text/csv", async () => {
      mockPrisma.payCycle.findUnique.mockResolvedValue({
        id: "pc-1",
        brandId: "brand-1",
        periodStart: new Date("2026-01-01"),
        campaign: { name: "TestCamp" },
        entries: [],
      });

      const res = await GET(makeRequest({ type: "pay-cycle", id: "pc-1" }));

      expect(res.headers.get("Content-Type")).toBe("text/csv");
      expect(res.headers.get("Content-Disposition")).toContain("attachment");
    });

    it("escapes special characters in CSV (commas, quotes)", async () => {
      mockPrisma.payCycle.findUnique.mockResolvedValue({
        id: "pc-1",
        brandId: "brand-1",
        periodStart: new Date("2026-01-01"),
        campaign: { name: "TestCamp" },
        entries: [
          {
            creator: { name: 'O"Brien, Jane', email: "jane@test.com" },
            videoCount: 3,
            totalViews: 5000,
            basePay: 75,
            bonusPay: 50,
            totalPay: 125,
          },
        ],
      });

      const res = await GET(makeRequest({ type: "pay-cycle", id: "pc-1" }));
      const text = await res.text();
      const dataLine = text.split("\n")[1];

      // Name with comma and quote should be escaped: "O""Brien, Jane"
      expect(dataLine).toContain('"O""Brien, Jane"');
    });

    it("neutralises a formula-leading creator name (CSV formula injection guard)", async () => {
      mockPrisma.payCycle.findUnique.mockResolvedValue({
        id: "pc-1",
        brandId: "brand-1",
        periodStart: new Date("2026-01-01"),
        campaign: { name: "TestCamp" },
        entries: [
          {
            creator: { name: '=HYPERLINK("http://evil.example")', email: "jane@test.com" },
            videoCount: 1,
            totalViews: 100,
            basePay: 25,
            bonusPay: 0,
            totalPay: 25,
          },
        ],
      });

      const res = await GET(makeRequest({ type: "pay-cycle", id: "pc-1" }));
      const text = await res.text();
      const dataLine = text.split("\n")[1];

      // Guarded with a leading single quote so Excel/Sheets render it as
      // literal text instead of executing it as a formula — the leading
      // '=' is no longer the first character in the quoted cell.
      expect(dataLine).toContain("'=HYPERLINK");
      expect(dataLine.startsWith("=")).toBe(false);
    });

    it("handles null creator name gracefully", async () => {
      mockPrisma.payCycle.findUnique.mockResolvedValue({
        id: "pc-1",
        brandId: "brand-1",
        periodStart: new Date("2026-01-01"),
        campaign: { name: "TestCamp" },
        entries: [
          {
            creator: { name: null, email: null },
            videoCount: 1,
            totalViews: 100,
            basePay: 25,
            bonusPay: 0,
            totalPay: 25,
          },
        ],
      });

      const res = await GET(makeRequest({ type: "pay-cycle", id: "pc-1" }));
      const text = await res.text();
      const dataLine = text.split("\n")[1];

      expect(dataLine).toContain("Unknown");
    });
  });

  describe("CSV generation — performance export", () => {
    it("returns correct CSV headers for performance export", async () => {
      mockPrisma.campaign.findUnique.mockResolvedValue({
        brandId: "brand-1",
        name: "TestCamp",
      });
      mockPrisma.scheduledPost.findMany.mockResolvedValue([]);

      const res = await GET(
        makeRequest({ type: "performance", campaignId: "camp-1" })
      );
      const text = await res.text();
      const headerLine = text.split("\n")[0];

      expect(headerLine).toBe("Creator,Email,Videos,Views");
    });
  });

  describe("team-member access", () => {
    it("a team MANAGER can export, scoped to the BRAND's id (not their own userId)", async () => {
      mockRequireBrandSession.mockResolvedValue({
        userId: "coach-1",
        brandId: "brand-1",
        teamRole: "MANAGER",
        error: null,
      });
      mockPrisma.payCycle.findUnique.mockResolvedValue({
        id: "pc-1",
        brandId: "brand-1", // owned by the BRAND — matches the resolved brandId
        periodStart: new Date("2026-01-01"),
        campaign: { name: "TestCamp" },
        entries: [],
      });

      const res = await GET(makeRequest({ type: "pay-cycle", id: "pc-1" }));
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/csv");
    });

    it("a team MANAGER cannot export another brand's pay cycle (404)", async () => {
      mockRequireBrandSession.mockResolvedValue({
        userId: "coach-1",
        brandId: "brand-1",
        teamRole: "MANAGER",
        error: null,
      });
      mockPrisma.payCycle.findUnique.mockResolvedValue({
        id: "pc-x",
        brandId: "other-brand",
        periodStart: new Date("2026-01-01"),
        campaign: { name: "Foreign" },
        entries: [],
      });

      const res = await GET(makeRequest({ type: "pay-cycle", id: "pc-x" }));
      expect(res.status).toBe(404);
    });
  });

  describe("error cases", () => {
    it("returns 403 for non-brand user (no org membership)", async () => {
      const { NextResponse } = await import("next/server");
      mockRequireBrandSession.mockResolvedValue({
        userId: null,
        brandId: null,
        teamRole: null,
        error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
      });

      const res = await GET(makeRequest({ type: "pay-cycle", id: "pc-1" }));
      expect(res.status).toBe(403);
    });

    it("returns 400 for invalid export type", async () => {
      const res = await GET(makeRequest({ type: "invalid" }));
      expect(res.status).toBe(400);
    });

    it("returns 400 when pay-cycle type missing id", async () => {
      const res = await GET(makeRequest({ type: "pay-cycle" }));
      expect(res.status).toBe(400);
    });

    it("returns 404 when pay cycle not found", async () => {
      mockPrisma.payCycle.findUnique.mockResolvedValue(null);

      const res = await GET(makeRequest({ type: "pay-cycle", id: "nope" }));
      expect(res.status).toBe(404);
    });
  });
});
