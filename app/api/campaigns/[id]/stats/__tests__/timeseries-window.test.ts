/**
 * GET /api/campaigns/[id]/stats — the chart and the KPI tiles must agree.
 *
 * THE DEFECT THIS PINS (production, 2026-08-02): the time-series was
 * `prisma.platformPost.findMany({ …, take: 1000 })` with NO orderBy, bucketed
 * in JS, while its Promise.all sibling was an UNCAPPED `aggregate` over the
 * SAME accounts. Past 1000 rows in the range the chart summed an arbitrary
 * 1000-row subset while the tiles beside it showed the true totals — and with
 * no order the dropped rows were not even an explainable slice, so two loads
 * of the same page could render two different charts. Nothing in the response
 * signalled truncation. Worst production campaign: 817 rows in the 90d range
 * (82% of the cap) with a second at 810.
 *
 * The fix buckets in SQL (`to_char(pp."postedAt",'YYYY-MM-DD')` + `SUM`),
 * which removes the cap entirely and returns ≤ 90 rows instead of 1000.
 *
 * SIM-VS-LIVE: Prisma is mocked, so this proves the route no longer pulls a
 * capped row set and that it buckets what SQL hands back. The SQL itself was
 * validated against production on 2026-08-02: over the heaviest campaign
 * (817 rows / 75 active days) the day buckets and per-day view sums matched
 * the old JS bucketing EXACTLY — 0 mismatches, identical totals — confirming
 * `to_char` on the tz-free `TIMESTAMP(3)` column reproduces
 * `postedAt.toISOString().slice(0,10)`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    platformPost: {
      aggregate: vi.fn(),
      count: vi.fn(),
      findMany: vi.fn(),
      groupBy: async (a: never) =>
        (await import("@/__tests__/helpers/synced-post-counts-mock")).syncedPostGroupBy(
          mocks.prisma.connectedAccount.findMany,
        )(a),
    },
    unifiedVideo: { count: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET } from "@/app/api/campaigns/[id]/stats/route";

const USER = "user-1";
const CAMPAIGN_ID = "camp-1";

function params() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}
function reqGet(range = "30") {
  return new NextRequest(
    `http://localhost/api/campaigns/${CAMPAIGN_ID}/stats?range=${range}`,
  );
}

/** UTC day key N days before today, matching buildDateBuckets. */
function dayKey(daysAgo: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

/**
 * 1400 PlatformPost rows spread over the last 20 days — past the old 1000-row
 * cap. 100 views each ⇒ 140_000 total, which is what the uncapped `aggregate`
 * tile reports.
 */
const ROW_COUNT = 1400;
const VIEWS_PER_ROW = 100;
const TOTAL_VIEWS = ROW_COUNT * VIEWS_PER_ROW;

const rawRows = Array.from({ length: ROW_COUNT }, (_, i) => ({
  postedAt: new Date(`${dayKey(i % 20)}T12:00:00.000Z`),
  viewCount: VIEWS_PER_ROW,
  likeCount: 0,
  commentCount: 0,
  shareCount: 0,
  savedCount: 0,
}));

/** What SQL day-bucketing returns for `rawRows` — bigints, like Postgres. */
function sqlBuckets() {
  const byDay = new Map<string, number>();
  for (const r of rawRows) {
    const k = r.postedAt.toISOString().slice(0, 10);
    byDay.set(k, (byDay.get(k) ?? 0) + r.viewCount);
  }
  // BigInt(...) rather than `0n` — tsconfig targets below ES2020, so BigInt
  // LITERALS don't compile, but the runtime value is what Prisma returns.
  return [...byDay].map(([day, views]) => ({
    day,
    views: BigInt(views),
    likes: BigInt(0),
    comments: BigInt(0),
    shares: BigInt(0),
    saved: BigInt(0),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: USER,
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN_ID,
    userId: USER,
    brandId: null,
    masterCampaignId: null,
  });
  mocks.prisma.platformPost.aggregate.mockResolvedValue({
    _sum: {
      viewCount: TOTAL_VIEWS,
      likeCount: 0,
      commentCount: 0,
      shareCount: 0,
      savedCount: 0,
    },
  });
  mocks.prisma.unifiedVideo.count.mockResolvedValue(ROW_COUNT);
  mocks.prisma.platformPost.count.mockResolvedValue(0);
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
  mocks.prisma.$queryRaw.mockResolvedValue(sqlBuckets());
  // HONOURS `take` — without that the old cap is invisible to the test and
  // reverting the fix would still pass.
  mocks.prisma.platformPost.findMany.mockImplementation(
    async (args: { take?: number }) =>
      typeof args?.take === "number" ? rawRows.slice(0, args.take) : rawRows,
  );
});

describe("GET /api/campaigns/[id]/stats — time-series vs KPI agreement", () => {
  it("charts every row the uncapped KPI tile counts (1400 rows > the old 1000 cap)", async () => {
    const res = await GET(reqGet("30"), params());
    expect(res.status).toBe(200);
    const body = await res.json();

    const charted = (body.timeseries as Array<{ views: number }>).reduce(
      (a, d) => a + d.views,
      0,
    );
    // THE REGRESSION: `take: 1000` charted 100_000 against a 140_000 tile.
    // (The tile is now the sum of this series in the deal performance card;
    // the separate all-time `viewCount` aggregate was dropped, review F7.)
    expect(charted).toBe(TOTAL_VIEWS);
  });

  it("never pulls a capped row set for the chart", async () => {
    await GET(reqGet("90"), params());
    // The chart is bucketed in SQL now; any surviving `take`-capped row pull
    // for the time-series is the defect returning.
    for (const call of mocks.prisma.platformPost.findMany.mock.calls) {
      const args = call[0] as { take?: number } | undefined;
      expect(args?.take).toBeUndefined();
    }
    expect(mocks.prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("normalises Postgres bigint sums so the response is JSON-serialisable", async () => {
    const res = await GET(reqGet("30"), params());
    const body = await res.json();
    for (const point of body.timeseries as Array<{ views: unknown }>) {
      expect(typeof point.views).toBe("number");
    }
  });

  it("keeps the zero-filled x-axis for days with no activity", async () => {
    mocks.prisma.$queryRaw.mockResolvedValue([]);
    const body = await (await GET(reqGet("7"), params())).json();
    expect(body.timeseries).toHaveLength(7);
    expect((body.timeseries as Array<{ views: number }>).every((d) => d.views === 0)).toBe(true);
  });
});
