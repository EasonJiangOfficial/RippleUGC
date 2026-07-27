/**
 * Integration tests for GET /api/marketplace/saved/slugs — the directory's
 * Save-toggle hydration endpoint.
 *
 * DISABLED (owner directive 2026-07-17): this endpoint hydrated the /marketplace
 * directory, which has been taken down; it now returns 404. The active suite
 * below pins that NEW behavior. The ORIGINAL suite (brand → real slugs;
 * logged-out/non-brand → 200 empty set) is preserved via `describe.skip` with
 * this note — restore by removing `.skip` alongside the route handler.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

import { GET as DISABLED_GET } from "@/app/api/marketplace/saved/slugs/route";

describe("GET /api/marketplace/saved/slugs · DISABLED", () => {
  it("returns 404 (directory taken down)", () => {
    expect(DISABLED_GET().status).toBe(404);
  });
});

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

const mockGetSavedCreatorSlugs = vi.hoisted(() => vi.fn());
vi.mock("@/lib/marketplace/saved", () => ({
  getSavedCreatorSlugs: (brandId: string) => mockGetSavedCreatorSlugs(brandId),
}));

import { GET } from "@/app/api/marketplace/saved/slugs/route";

const BRAND_OK = { userId: "brand-1", brandId: "brand-1", teamRole: "OWNER", error: null };

function authError(status: 401 | 403) {
  return {
    userId: null,
    brandId: null,
    teamRole: null,
    error: NextResponse.json({ error: "no" }, { status }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandSession.mockResolvedValue(BRAND_OK);
  mockGetSavedCreatorSlugs.mockResolvedValue(["katie", "max"]);
});

describe.skip("GET /api/marketplace/saved/slugs (ORIGINAL — restore by removing .skip)", () => {
  it("returns the brand's saved slugs", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ slugs: ["katie", "max"] });
    expect(mockGetSavedCreatorSlugs).toHaveBeenCalledWith("brand-1");
  });

  it("returns 200 with an empty set for a logged-out viewer (never 401)", async () => {
    mockRequireBrandSession.mockResolvedValue(authError(401));
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ slugs: [] });
    expect(mockGetSavedCreatorSlugs).not.toHaveBeenCalled();
  });

  it("returns 200 with an empty set for a non-brand role (403 → empty)", async () => {
    mockRequireBrandSession.mockResolvedValue(authError(403));
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ slugs: [] });
    expect(mockGetSavedCreatorSlugs).not.toHaveBeenCalled();
  });
});
