/**
 * Tests for the logic in GET /api/dashboard/views-by-campaign (route.ts).
 *
 * The route:
 *   1. Validates the `range` query param (accepts 7 | 30 | 90, defaults to 30).
 *   2. Fetches PlatformPost rows from Prisma (mocked here).
 *   3. Aggregates viewCount per "date|campaignId" bucket.
 *   4. Builds a dense date series (no gaps) for the full range, filling 0
 *      for days with no posts.
 *   5. Returns { campaigns: […], data: […] }.
 *
 * No real database or HTTP server is needed. All logic is extracted as pure
 * functions and tested directly, matching the pattern of the existing test suite.
 */
import { describe, it, expect } from "vitest";

// ─── Types (mirrors route.ts) ────────────────────────────────────────────────

interface RawPost {
  viewCount: number;
  postedAt: Date;
  connectedAccount: {
    campaign: { id: string; name: string; color: string } | null;
  };
}

interface CampaignMeta {
  id: string;
  name: string;
  color: string;
}

interface DataRow {
  date: string;
  [campaignId: string]: string | number;
}

const VALID_RANGES = new Set([7, 30, 90]);
const UNCATEGORIZED_ID = "uncategorized";
const UNCATEGORIZED_CAMPAIGN: CampaignMeta = {
  id: UNCATEGORIZED_ID,
  name: "Uncategorized",
  color: "#6b7280",
};

// ─── Extracted logic (mirrors app/api/dashboard/views-by-campaign/route.ts) ──

/**
 * Resolves the `range` query param to a valid integer.
 * Accepts 7, 30, or 90. Falls back to 30 for anything else.
 */
function resolveRange(param: string | null): number {
  const n = Number(param ?? "30");
  return VALID_RANGES.has(n) ? n : 30;
}

/**
 * Aggregates raw PlatformPost rows into:
 *   - campaignMap: id → CampaignMeta
 *   - viewsAgg:    "YYYY-MM-DD|campaignId" → total viewCount
 */
function aggregatePosts(posts: RawPost[]): {
  campaignMap: Map<string, CampaignMeta>;
  viewsAgg: Map<string, number>;
} {
  const campaignMap = new Map<string, CampaignMeta>();
  const viewsAgg = new Map<string, number>();

  for (const post of posts) {
    const campaign = post.connectedAccount.campaign;
    const campaignId = campaign?.id ?? UNCATEGORIZED_ID;

    if (!campaignMap.has(campaignId)) {
      campaignMap.set(campaignId, campaign ?? { ...UNCATEGORIZED_CAMPAIGN });
    }

    // Format date as UTC YYYY-MM-DD (mirrors dayjs.utc(post.postedAt).format)
    const d = post.postedAt;
    const dateKey = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    const aggKey = `${dateKey}|${campaignId}`;
    viewsAgg.set(aggKey, (viewsAgg.get(aggKey) ?? 0) + post.viewCount);
  }

  return { campaignMap, viewsAgg };
}

/**
 * Builds the dense date series for the response.
 * Mirrors the loop in the route that fills zeros for missing days.
 */
function buildDataSeries(
  range: number,
  campaignMap: Map<string, CampaignMeta>,
  viewsAgg: Map<string, number>,
  nowOverride?: Date
): DataRow[] {
  const now = nowOverride ?? new Date();
  const campaignIds = [...campaignMap.keys()];
  const data: DataRow[] = [];

  for (let i = range; i >= 0; i--) {
    const day = new Date(now);
    day.setUTCDate(day.getUTCDate() - i);

    const dateKey = `${day.getUTCFullYear()}-${String(day.getUTCMonth() + 1).padStart(2, "0")}-${String(day.getUTCDate()).padStart(2, "0")}`;
    // Label mirrors dayjs format("MMM D")
    const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    const label = `${MONTHS[day.getUTCMonth()]} ${day.getUTCDate()}`;

    const row: DataRow = { date: label };
    for (const cid of campaignIds) {
      row[cid] = viewsAgg.get(`${dateKey}|${cid}`) ?? 0;
    }
    data.push(row);
  }

  return data;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makePost(overrides: Partial<RawPost> = {}): RawPost {
  return {
    viewCount: 100,
    postedAt: new Date("2025-06-15T00:00:00.000Z"),
    connectedAccount: {
      campaign: { id: "camp-1", name: "Campaign One", color: "#3b82f6" },
    },
    ...overrides,
  };
}

// ─── resolveRange ────────────────────────────────────────────────────────────

describe("resolveRange()", () => {
  it("accepts 7", () => {
    expect(resolveRange("7")).toBe(7);
  });

  it("accepts 30", () => {
    expect(resolveRange("30")).toBe(30);
  });

  it("accepts 90", () => {
    expect(resolveRange("90")).toBe(90);
  });

  it("defaults to 30 when param is null", () => {
    expect(resolveRange(null)).toBe(30);
  });

  it("defaults to 30 for an invalid value", () => {
    expect(resolveRange("14")).toBe(30);
  });

  it("defaults to 30 for a non-numeric string", () => {
    expect(resolveRange("abc")).toBe(30);
  });

  it("defaults to 30 for an empty string", () => {
    expect(resolveRange("")).toBe(30);
  });

  it("defaults to 30 for a decimal value not in the set", () => {
    expect(resolveRange("7.5")).toBe(30);
  });

  it("does not accept 0", () => {
    expect(resolveRange("0")).toBe(30);
  });

  it("does not accept 365", () => {
    expect(resolveRange("365")).toBe(30);
  });
});

// ─── aggregatePosts ──────────────────────────────────────────────────────────

describe("aggregatePosts()", () => {
  it("returns empty maps for an empty posts array", () => {
    const { campaignMap, viewsAgg } = aggregatePosts([]);
    expect(campaignMap.size).toBe(0);
    expect(viewsAgg.size).toBe(0);
  });

  it("adds a campaign to campaignMap for a post with a campaign", () => {
    const { campaignMap } = aggregatePosts([makePost()]);
    expect(campaignMap.has("camp-1")).toBe(true);
    expect(campaignMap.get("camp-1")?.name).toBe("Campaign One");
  });

  it("uses 'uncategorized' id for posts without a campaign", () => {
    const post = makePost({
      connectedAccount: { campaign: null },
    });
    const { campaignMap } = aggregatePosts([post]);
    expect(campaignMap.has(UNCATEGORIZED_ID)).toBe(true);
    expect(campaignMap.get(UNCATEGORIZED_ID)?.name).toBe("Uncategorized");
  });

  it("aggregates view counts for the same day + campaign", () => {
    const day = new Date("2025-06-15T00:00:00.000Z");
    const p1 = makePost({ viewCount: 100, postedAt: day });
    const p2 = makePost({ viewCount: 250, postedAt: day });
    const { viewsAgg } = aggregatePosts([p1, p2]);
    expect(viewsAgg.get("2025-06-15|camp-1")).toBe(350);
  });

  it("keeps separate buckets for different campaigns on the same day", () => {
    const day = new Date("2025-06-15T00:00:00.000Z");
    const p1 = makePost({
      viewCount: 100,
      postedAt: day,
      connectedAccount: { campaign: { id: "c1", name: "C1", color: "#111" } },
    });
    const p2 = makePost({
      viewCount: 200,
      postedAt: day,
      connectedAccount: { campaign: { id: "c2", name: "C2", color: "#222" } },
    });
    const { viewsAgg } = aggregatePosts([p1, p2]);
    expect(viewsAgg.get("2025-06-15|c1")).toBe(100);
    expect(viewsAgg.get("2025-06-15|c2")).toBe(200);
  });

  it("keeps separate buckets for the same campaign on different days", () => {
    const p1 = makePost({
      viewCount: 50,
      postedAt: new Date("2025-06-14T00:00:00.000Z"),
    });
    const p2 = makePost({
      viewCount: 75,
      postedAt: new Date("2025-06-15T00:00:00.000Z"),
    });
    const { viewsAgg } = aggregatePosts([p1, p2]);
    expect(viewsAgg.get("2025-06-14|camp-1")).toBe(50);
    expect(viewsAgg.get("2025-06-15|camp-1")).toBe(75);
  });

  it("does not duplicate campaigns in campaignMap from multiple posts", () => {
    const p1 = makePost({ viewCount: 100 });
    const p2 = makePost({ viewCount: 200 });
    const { campaignMap } = aggregatePosts([p1, p2]);
    expect(campaignMap.size).toBe(1);
  });

  it("handles posts with 0 views", () => {
    const post = makePost({ viewCount: 0 });
    const { viewsAgg } = aggregatePosts([post]);
    expect(viewsAgg.get("2025-06-15|camp-1")).toBe(0);
  });
});

// ─── buildDataSeries ─────────────────────────────────────────────────────────

describe("buildDataSeries()", () => {
  const now = new Date("2025-06-15T12:00:00.000Z");

  it("returns range + 1 rows (inclusive of today)", () => {
    const rows = buildDataSeries(7, new Map(), new Map(), now);
    expect(rows).toHaveLength(8); // days 7..0 inclusive = 8 entries
  });

  it("returns 31 rows for range=30", () => {
    const rows = buildDataSeries(30, new Map(), new Map(), now);
    expect(rows).toHaveLength(31);
  });

  it("returns 91 rows for range=90", () => {
    const rows = buildDataSeries(90, new Map(), new Map(), now);
    expect(rows).toHaveLength(91);
  });

  it("every row has a 'date' field", () => {
    const rows = buildDataSeries(7, new Map(), new Map(), now);
    for (const row of rows) {
      expect(typeof row.date).toBe("string");
      expect(row.date.length).toBeGreaterThan(0);
    }
  });

  it("last row date matches today's label (Jun 15)", () => {
    const rows = buildDataSeries(7, new Map(), new Map(), now);
    const lastRow = rows[rows.length - 1];
    expect(lastRow.date).toBe("Jun 15");
  });

  it("first row date is 'range' days before today", () => {
    const rows = buildDataSeries(7, new Map(), new Map(), now);
    // 7 days before June 15 = June 8
    expect(rows[0].date).toBe("Jun 8");
  });

  it("fills the correct view count for a known date+campaign", () => {
    const campaignMap = new Map([
      ["camp-1", { id: "camp-1", name: "Campaign One", color: "#111" }],
    ]);
    const viewsAgg = new Map([["2025-06-15|camp-1", 1234]]);
    const rows = buildDataSeries(7, campaignMap, viewsAgg, now);
    const todayRow = rows.find((r) => r.date === "Jun 15");
    expect(todayRow?.["camp-1"]).toBe(1234);
  });

  it("fills 0 for days with no data for a campaign", () => {
    const campaignMap = new Map([
      ["camp-1", { id: "camp-1", name: "Campaign One", color: "#111" }],
    ]);
    const viewsAgg = new Map<string, number>(); // no data
    const rows = buildDataSeries(7, campaignMap, viewsAgg, now);
    for (const row of rows) {
      expect(row["camp-1"]).toBe(0);
    }
  });

  it("includes all campaign ids as keys in each data row", () => {
    const campaignMap = new Map<string, CampaignMeta>([
      ["c1", { id: "c1", name: "C1", color: "#111" }],
      ["c2", { id: "c2", name: "C2", color: "#222" }],
    ]);
    const rows = buildDataSeries(7, campaignMap, new Map(), now);
    for (const row of rows) {
      expect("c1" in row).toBe(true);
      expect("c2" in row).toBe(true);
    }
  });
});

// ─── Response shape ──────────────────────────────────────────────────────────

describe("Response shape { campaigns, data }", () => {
  it("campaigns array has the correct shape (id, name, color)", () => {
    const posts = [makePost()];
    const { campaignMap, viewsAgg } = aggregatePosts(posts);
    const data = buildDataSeries(7, campaignMap, viewsAgg);
    const campaigns = [...campaignMap.values()];

    expect(campaigns).toHaveLength(1);
    expect(campaigns[0]).toMatchObject({
      id: "camp-1",
      name: "Campaign One",
      color: "#3b82f6",
    });
    expect(data.length).toBeGreaterThan(0);
  });

  it("uncategorized campaign appears in campaigns array when posts lack a campaign", () => {
    const post = makePost({ connectedAccount: { campaign: null } });
    const { campaignMap } = aggregatePosts([post]);
    const campaigns = [...campaignMap.values()];
    const unc = campaigns.find((c) => c.id === UNCATEGORIZED_ID);
    expect(unc).toBeDefined();
    expect(unc?.name).toBe("Uncategorized");
  });

  it("data rows each have a 'date' label string", () => {
    const posts = [makePost()];
    const { campaignMap, viewsAgg } = aggregatePosts(posts);
    const data = buildDataSeries(7, campaignMap, viewsAgg);
    for (const row of data) {
      expect(typeof row.date).toBe("string");
    }
  });

  it("no data is returned for an empty post list", () => {
    const { campaignMap, viewsAgg } = aggregatePosts([]);
    const campaigns = [...campaignMap.values()];
    // No campaigns, data rows have only 'date' key
    const data = buildDataSeries(7, campaignMap, viewsAgg);
    expect(campaigns).toHaveLength(0);
    for (const row of data) {
      expect(Object.keys(row)).toEqual(["date"]);
    }
  });
});
