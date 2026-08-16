/**
 * Tests for GET /api/inspiration/niches.
 *
 * Covers:
 *   - 403 when the caller is not Pro / Admin / on an active trial.
 *   - 200 with `niches[]` shaped { id, name, slug, popularCreatorCount,
 *     trendingFormatCount }.
 *   - `trendingFormatCount` ≡ the CURRENT-only count (EXPERIMENTAL tags
 *     are intentionally excluded). The field name is legacy-stable for the
 *     client even though it now refers to the current-only count. This was
 *     the recent bugfix surfaced in the planner refactor — see
 *     scripts/check-eason-lifts.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const requireProUserMock = vi.fn();
const listNichesMock = vi.fn();

vi.mock("@/lib/plan", () => ({
  requireSoftwareFeatureUser: () => requireProUserMock(),
}));

vi.mock("@/lib/inspiration/niches", () => ({
  listNiches: () => listNichesMock(),
}));

import { GET } from "@/app/api/inspiration/niches/route";

beforeEach(() => {
  vi.clearAllMocks();
  requireProUserMock.mockResolvedValue({ userId: "user-1", error: null });
  listNichesMock.mockResolvedValue([
    {
      id: "n1",
      name: "Fitness",
      slug: "fitness",
      popularCreatorCount: 12,
      currentTrendingFormatCount: 5,
      // The lib also exposes an experimental count which MUST NOT leak
      // into the API response.
      experimentalTrendingFormatCount: 99,
    },
  ]);
});

describe("GET /api/inspiration/niches", () => {
  it("returns 403 when the user is not Pro / Admin / on an active trial", async () => {
    requireProUserMock.mockResolvedValueOnce({
      userId: null,
      error: NextResponse.json(
        { error: "This is a Pro feature. Upgrade to Pro." },
        { status: 403 },
      ),
    });

    const res = await GET();
    expect(res.status).toBe(403);
  });

  it("returns the niche list shape the client renders into filter chips", async () => {
    const res = await GET();
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.niches).toHaveLength(1);
    expect(body.niches[0]).toEqual({
      id: "n1",
      name: "Fitness",
      slug: "fitness",
      popularCreatorCount: 12,
      // currentTrendingFormatCount is mapped to the legacy field name.
      trendingFormatCount: 5,
    });
  });

  it("does NOT leak the experimentalTrendingFormatCount field to the client", async () => {
    const res = await GET();
    const body = await res.json();
    expect(body.niches[0]).not.toHaveProperty("experimentalTrendingFormatCount");
  });
});
