/**
 * GET /api/dashboard/posting-consistency — `?days=` window widening.
 *
 * The heatmap grows its week-COLUMN count (never cell size — see
 * `components/dashboard/ConsistencyHeatmap.tsx`'s header) to fill wide
 * cards, which needs more than the default 365 days of history so the
 * extra columns show real data instead of empty zero-state cells. Pinned
 * here:
 *   - Omitting `?days=` (or calling `GET()` with no request at all, like
 *     `__tests__/impersonation-scope.test.ts` does) stays byte-identical to
 *     the pre-widening 365-day response.
 *   - `?days=N` inside [365, 730] widens the query window to exactly N.
 *   - Out-of-range / non-numeric `days` values fall back to the 365-day
 *     default rather than erroring (never a 500 from a malformed/hostile
 *     query param).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    platformPost: { findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET } from "@/app/api/dashboard/posting-consistency/route";

function req(qs = ""): NextRequest {
  return new NextRequest(
    `http://localhost/api/dashboard/posting-consistency${qs}`,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.platformPost.findMany.mockResolvedValue([]);
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: "user-1",
    sessionUserId: "user-1",
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
});

describe("GET /api/dashboard/posting-consistency — days param", () => {
  it("defaults to a 365-day window when `days` is omitted", async () => {
    const res = await GET(req());
    const body = await res.json();
    expect(body.windowDays).toBe(365);
    expect(body.days).toHaveLength(365);
  });

  it("a bare GET() with no request (existing callers) stays 365 days", async () => {
    const res = await GET();
    const body = await res.json();
    expect(body.windowDays).toBe(365);
    expect(body.days).toHaveLength(365);
  });

  it("widens to exactly N days for a valid `?days=N` in range", async () => {
    const res = await GET(req("?days=550"));
    const body = await res.json();
    expect(body.windowDays).toBe(550);
    expect(body.days).toHaveLength(550);
  });

  it("caps out-of-range days at the 365-day fallback (never 500s)", async () => {
    const tooSmall = await GET(req("?days=10"));
    expect(tooSmall.status).toBe(200);
    expect((await tooSmall.json()).windowDays).toBe(365);

    const tooLarge = await GET(req("?days=999999"));
    expect(tooLarge.status).toBe(200);
    expect((await tooLarge.json()).windowDays).toBe(365);

    const garbage = await GET(req("?days=not-a-number"));
    expect(garbage.status).toBe(200);
    expect((await garbage.json()).windowDays).toBe(365);
  });

  it("widening still queries PlatformPost with the wider `since` boundary", async () => {
    await GET(req("?days=730"));
    const call = mocks.prisma.platformPost.findMany.mock.calls[0]![0];
    const since: Date = call.where.postedAt.gte;
    const now = new Date();
    const daysBack = Math.round(
      (now.getTime() - since.getTime()) / (24 * 60 * 60 * 1000),
    );
    // ~730 days back (allow a day of slack for the test's own wall-clock read).
    expect(daysBack).toBeGreaterThanOrEqual(728);
    expect(daysBack).toBeLessThanOrEqual(730);
  });
});
