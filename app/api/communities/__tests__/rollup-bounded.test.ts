/**
 * THE COMMUNITY ROLLUP IS BOUNDED — AND ITS TOTALS ARE STILL TRUE.
 *
 * It used to be a `scheduledPost.findMany` with a NESTED `targets` select and
 * no `take` on either level, summed in JavaScript. 200 members × 500 published
 * posts × their targets is one unbounded result set in one handler; it gets
 * worse with every signup and it fails as a TIMEOUT — a blank page, not an
 * error anyone can read.
 *
 * ⚠️ A `take` WOULD HAVE BEEN THE WRONG FIX. The caller renders `totalVideos`
 * and `totalViews` as headline totals for the whole community, so bounding the
 * rows would have turned them into "the total of the first N" — a confidently
 * wrong number, which is worse than a slow page. The bound therefore has to be
 * that the rows are never loaded at all: ONE ROW PER MEMBER out of Postgres,
 * whatever the post count.
 *
 * So this file asserts both halves: the query is a per-member aggregate (no
 * post rows crossing the boundary), and the numbers it produces are the same
 * ones the old row-loading code produced — including the two easy-to-lose
 * details, the window predicate and the zero-target post.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  campaignFindMany: vi.fn(async () => []),
  scheduledPostFindMany: vi.fn(async () => {
    throw new Error("the rollup must NOT load ScheduledPost rows");
  }),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: db.queryRaw,
    campaign: { findMany: db.campaignFindMany },
    scheduledPost: { findMany: db.scheduledPostFindMany },
    brandMembership: { findMany: vi.fn(async () => []) },
  },
}));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: vi.fn(async (v: string | null) => v),
}));

import { aggregateMembers, buildLeaderboard } from "@/app/api/communities/aggregate";

const SEEDS = [
  { creatorId: "u_a", name: "A", image: null },
  { creatorId: "u_b", name: "B", image: null },
  { creatorId: "u_quiet", name: "Quiet", image: null },
];

/**
 * The full SQL the aggregate issued: the outer template plus every nested
 * `Prisma.sql` fragment interpolated into it, flattened to one string. The
 * fragments are where the window predicate and the count variant live, so a
 * check that only read the outer template would miss both.
 */
function lastSql(): string {
  const [strings, ...params] = db.queryRaw.mock.calls.at(-1) as [
    TemplateStringsArray,
    ...unknown[],
  ];
  return strings
    .map((chunk, i) => {
      const p = params[i] as { strings?: readonly string[] } | undefined;
      return chunk + (p && Array.isArray(p.strings) ? p.strings.join(" ") : "");
    })
    .join("");
}

describe("aggregateMembers", () => {
  beforeEach(() => {
    db.queryRaw.mockReset();
    db.campaignFindMany.mockClear();
    db.scheduledPostFindMany.mockClear();
  });

  it("aggregates in the database — one row per member, no post rows loaded", async () => {
    db.queryRaw.mockResolvedValue([
      { userId: "u_a", videoCount: BigInt(500), totalViews: BigInt(1_234_567) },
      { userId: "u_b", videoCount: BigInt(3), totalViews: BigInt(90) },
    ]);

    const rows = await aggregateMembers(SEEDS, "org_c", "all");

    expect(db.scheduledPostFindMany).not.toHaveBeenCalled();
    expect(db.queryRaw).toHaveBeenCalledTimes(1);
    expect(lastSql()).toMatch(/GROUP BY sp\."userId"/);

    // bigint → number, and a member with no aggregate row is a real zero rather
    // than a missing row (so `totalMembers` and the table never disagree).
    expect(rows.map((r) => [r.creatorId, r.videoCount, r.totalViews])).toEqual([
      ["u_a", 500, 1_234_567],
      ["u_b", 3, 90],
      ["u_quiet", 0, 0],
    ]);
  });

  it("keeps the headline totals true — they are sums over EVERY member, not a page", async () => {
    db.queryRaw.mockResolvedValue([
      { userId: "u_a", videoCount: BigInt(500), totalViews: BigInt(1_000) },
      { userId: "u_b", videoCount: BigInt(500), totalViews: BigInt(2_000) },
      { userId: "u_quiet", videoCount: BigInt(1), totalViews: BigInt(3) },
    ]);

    const rows = await aggregateMembers(SEEDS, "org_c", "all");

    // This is exactly what app/api/communities/[id]/route.ts reduces.
    expect(rows.reduce((s, r) => s + r.videoCount, 0)).toBe(1001);
    expect(rows.reduce((s, r) => s + r.totalViews, 0)).toBe(3003);
  });

  it("honours a 7d window — the target predicate moves into the JOIN, and the count is filtered", async () => {
    db.queryRaw.mockResolvedValue([{ userId: "u_a", videoCount: BigInt(2), totalViews: BigInt(10) }]);

    await aggregateMembers(SEEDS, "org_c", "7d");

    const sql = lastSql();

    // The window is a JOIN condition, never a WHERE — otherwise an all-time
    // count would drop posts that published no target.
    expect(sql).toMatch(/publishedAt/);
    // A windowed count is the FILTERed one: a post counts only if it published
    // a target inside the window. This is the old
    // `if (start && post.targets.length === 0) continue`.
    expect(sql).toMatch(/FILTER \(WHERE pt\."id" IS NOT NULL\)/);
  });

  it("an all-time rollup does NOT filter the count, so a post with no published target still counts", async () => {
    db.queryRaw.mockResolvedValue([]);

    await aggregateMembers(SEEDS, "org_c", "all");

    expect(lastSql()).not.toMatch(/FILTER/);
  });

  it("is a no-op with no members — no query at all", async () => {
    const rows = await aggregateMembers([], "org_c", "all");
    expect(rows).toEqual([]);
    expect(db.queryRaw).not.toHaveBeenCalled();
  });
});

describe("buildLeaderboard", () => {
  it("ranks by the aggregated views, descending", () => {
    const ranked = buildLeaderboard([
      { creatorId: "u_b", name: "B", image: null, totalViews: 90, videoCount: 3 },
      { creatorId: "u_a", name: "A", image: null, totalViews: 1_234_567, videoCount: 500 },
    ] as never);
    expect(ranked.map((r) => [r.rank, r.creatorId])).toEqual([
      [1, "u_a"],
      [2, "u_b"],
    ]);
  });
});
