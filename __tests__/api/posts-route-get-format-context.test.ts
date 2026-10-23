/**
 * GET /api/posts — Ultra viral-script P3 format-context join.
 *
 * Covers:
 *   - a row WITH trendingFormatId gets `trendingFormat: { name, description }`
 *     attached;
 *   - a row with NO trendingFormatId gets `trendingFormat: null` and is
 *     otherwise byte-identical to today (no other field added/removed);
 *   - a stamped trendingFormatId whose TrendingFormat has since been deleted/
 *     unpublished resolves to `trendingFormat: null` (not a crash);
 *   - the join is ONE batched query for the whole page — never a per-row
 *     query — asserted via the mocked prisma call count, and via distinct-id
 *     dedup when two rows share the same format.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { plannerLegs } from "@/__tests__/helpers/planner-legs";

const findManyMock = vi.fn();
const trendingFormatFindManyMock = vi.fn();

vi.mock("@/lib/community", () => ({
  resolveActingUserId: vi.fn(async () => ({ actingUserId: "creator-1", error: null })),
}));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (p: string) => `https://pub/${p}` }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: vi.fn() }, enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/plan", () => ({
  canCreatePost: vi.fn(),
  incrementPostUsage: vi.fn(),
  EFFECTIVE_PLAN_SELECT: {},
}));
vi.mock("@/lib/ultra/snap-schedule", () => ({
  createManagedUltraPost: vi.fn(),
  isVaGridManaged: vi.fn(),
}));
vi.mock("@/lib/ultra/dispatch-effects", () => ({ mintWarmupTasks: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: vi.fn() }));
vi.mock("@/lib/youtube/categories", () => ({ isValidYouTubeCategoryId: vi.fn() }));
vi.mock("@/lib/money", () => ({ toNumOrNull: (v: unknown) => v }));
vi.mock("@/lib/posts/warmup-gate", () => ({ shouldScheduleWarmupAtCreation: vi.fn() }));
vi.mock("@/lib/va/warmup-reminder", () => ({ scheduleVaWarmupRemindersForUltraPost: vi.fn() }));
vi.mock("@/lib/approval/gate", () => ({ postNeedsApproval: vi.fn() }));
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn() }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: { findMany: (args: unknown) => findManyMock(args) },
    trendingFormat: { findMany: (args: unknown) => trendingFormatFindManyMock(args) },
  },
}));

import { GET } from "@/app/api/posts/route";

/**
 * GET /api/posts issues TWO phase legs (active rows first, terminal rows with
 * the leftover budget) since 2026-08-02, so a flat `mockResolvedValue` would
 * hand the same fixture to both legs and every row would appear twice.
 */
function setPlannerRows<T>(rows: T[]) {
  findManyMock.mockImplementation(plannerLegs(rows));
}


function req(): NextRequest {
  return new NextRequest("http://localhost/api/posts");
}

beforeEach(() => {
  findManyMock.mockReset();
  trendingFormatFindManyMock.mockReset();
});

describe("GET /api/posts — format-context join", () => {
  it("attaches trendingFormat for a row with trendingFormatId, and null for a row without", async () => {
    setPlannerRows([
      {
        id: "post-with-format",
        trendingFormatId: "fmt-1",
        video: null,
        targets: [], plannedEditRequests: [],
      },
      {
        id: "post-without-format",
        trendingFormatId: null,
        video: null,
        targets: [], plannedEditRequests: [],
      },
    ]);
    trendingFormatFindManyMock.mockResolvedValue([
      { id: "fmt-1", name: "POV Hook", description: "Grabs attention fast." },
    ]);

    const res = await GET(req());
    const body = await res.json();

    expect(body).toHaveLength(2);
    const withFormat = body.find((p: any) => p.id === "post-with-format");
    const withoutFormat = body.find((p: any) => p.id === "post-without-format");

    expect(withFormat.trendingFormat).toEqual({
      name: "POV Hook",
      description: "Grabs attention fast.",
    });
    // No-format row: trendingFormat is null, and every OTHER field is
    // untouched (byte-identical to today aside from the new null field).
    expect(withoutFormat.trendingFormat).toBeNull();
    expect(withoutFormat.id).toBe("post-without-format");
    expect(withoutFormat.trendingFormatId).toBeNull();

    // Only fmt-1 was ever requested — the no-format row contributed nothing
    // to the query.
    expect(trendingFormatFindManyMock).toHaveBeenCalledTimes(1);
    expect(trendingFormatFindManyMock.mock.calls[0][0].where.id.in).toEqual(["fmt-1"]);
  });

  it("resolves trendingFormat: null (not a crash) when the stamped format no longer exists", async () => {
    setPlannerRows([
      { id: "post-orphan-format", trendingFormatId: "fmt-deleted", video: null, targets: [], plannedEditRequests: [] },
    ]);
    trendingFormatFindManyMock.mockResolvedValue([]); // deleted/unpublished — findMany returns nothing

    const res = await GET(req());
    const body = await res.json();

    expect(body[0].trendingFormat).toBeNull();
  });

  it("issues ZERO trendingFormat queries when no row in the page carries a format", async () => {
    setPlannerRows([
      { id: "p1", trendingFormatId: null, video: null, targets: [], plannedEditRequests: [] },
      { id: "p2", trendingFormatId: null, video: null, targets: [], plannedEditRequests: [] },
    ]);

    const res = await GET(req());
    const body = await res.json();

    expect(body.every((p: any) => p.trendingFormat === null)).toBe(true);
    expect(trendingFormatFindManyMock).not.toHaveBeenCalled();
  });

  it("dedupes distinct format ids into ONE query even when many rows share a format (no N+1)", async () => {
    setPlannerRows([
      { id: "p1", trendingFormatId: "fmt-shared", video: null, targets: [], plannedEditRequests: [] },
      { id: "p2", trendingFormatId: "fmt-shared", video: null, targets: [], plannedEditRequests: [] },
      { id: "p3", trendingFormatId: "fmt-shared", video: null, targets: [], plannedEditRequests: [] },
    ]);
    trendingFormatFindManyMock.mockResolvedValue([
      { id: "fmt-shared", name: "Shared Format", description: "Why it works." },
    ]);

    const res = await GET(req());
    const body = await res.json();

    expect(trendingFormatFindManyMock).toHaveBeenCalledTimes(1);
    expect(trendingFormatFindManyMock.mock.calls[0][0].where.id.in).toEqual(["fmt-shared"]);
    for (const p of body) {
      expect(p.trendingFormat).toEqual({ name: "Shared Format", description: "Why it works." });
    }
  });
});
