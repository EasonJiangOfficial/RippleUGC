/**
 * CANONICAL RANKING — the TIE cases.
 *
 * The cross-surface parity suite ranks creators with UNIQUE view counts, so it
 * can never exercise a tie: every row is separated by the first comparison.
 * That is exactly where the "shared" ranking was NOT shared. `compareCanonicalRank`
 * used to end at the join date, and the community roster payload carried no
 * `joinedAt` at all, so two members with equal views and equal videos fell back
 * to `Array.prototype.sort`'s stability — i.e. to the CALLER'S INPUT ORDER. The
 * two callers do not agree on that order:
 *   - the brand roster reads its memberships `orderBy: { joinedAt: "desc" }`
 *   - the community roster reads its member fan-out `orderBy: { creatorId: "asc" }`
 * so identical data could hand the same creator different medals depending on
 * which page you were looking at.
 *
 * Both payloads now carry `joinedAt` (lib/org/roster-row.ts), and the ranking
 * ends on the member id — an always-available, surface-independent tie-break.
 * Every case below is DELIBERATELY TIED on the preceding keys.
 */
import { describe, it, expect } from "vitest";
import {
  compareCanonicalRank,
  rankByCanonicalOrder,
} from "@/lib/org/creator-sort";

/** A row tied with every other one on views + videos unless told otherwise. */
function tied(
  id: string,
  over: { totalViews?: number; videoCount?: number; joinedAt?: string | null } = {},
) {
  return {
    id,
    totalViews: over.totalViews ?? 500,
    videoCount: over.videoCount ?? 4,
    joinedAt: over.joinedAt === undefined ? "2024-01-01T00:00:00.000Z" : over.joinedAt,
  };
}

/** The brand roster's input order: memberships, newest join first. */
const BRAND_INPUT_ORDER = ["cy", "bo", "ada"];
/** The community roster's input order: member fan-out, creatorId ascending. */
const COMMUNITY_INPUT_ORDER = ["ada", "bo", "cy"];

describe("canonical ranking · rows tied on views AND videos AND join date", () => {
  it("orders them by member id, not by the caller's input order", () => {
    const ranked = rankByCanonicalOrder(BRAND_INPUT_ORDER.map((id) => tied(id)));
    expect(ranked.map((r) => r.id)).toEqual(["ada", "bo", "cy"]);
    expect(ranked.map((r) => r.rank)).toEqual([1, 2, 3]);
  });

  it("hands BOTH surfaces the same medals from the same data (the real defect)", () => {
    const brandRanks = new Map(
      rankByCanonicalOrder(BRAND_INPUT_ORDER.map((id) => tied(id))).map((r) => [
        r.id,
        r.rank,
      ]),
    );
    const communityRanks = new Map(
      rankByCanonicalOrder(COMMUNITY_INPUT_ORDER.map((id) => tied(id))).map(
        (r) => [r.id, r.rank],
      ),
    );

    expect([...brandRanks.entries()].sort()).toEqual(
      [...communityRanks.entries()].sort(),
    );
    // …and concretely, nobody is #1 on one surface and #3 on the other.
    for (const id of BRAND_INPUT_ORDER) {
      expect(brandRanks.get(id)).toBe(communityRanks.get(id));
    }
  });

  it("is a total order: comparing a tied pair both ways gives opposite signs", () => {
    const a = tied("ada");
    const c = tied("cy");
    expect(compareCanonicalRank(a, c)).toBeLessThan(0);
    expect(compareCanonicalRank(c, a)).toBeGreaterThan(0);
    expect(compareCanonicalRank(a, tied("ada"))).toBe(0);
  });
});

describe("canonical ranking · the tie-break precedence is unchanged above the id", () => {
  it("views still beat everything (a later-joining, id-later creator can lead)", () => {
    const ranked = rankByCanonicalOrder([
      tied("ada", { totalViews: 10 }),
      tied("zed", { totalViews: 99 }),
    ]);
    expect(ranked.map((r) => r.id)).toEqual(["zed", "ada"]);
  });

  it("videos break a views tie before the join date or the id do", () => {
    const ranked = rankByCanonicalOrder([
      tied("ada", { videoCount: 1 }),
      tied("zed", { videoCount: 9 }),
    ]);
    expect(ranked.map((r) => r.id)).toEqual(["zed", "ada"]);
  });

  it("the EARLIER join date breaks a views+videos tie before the id does", () => {
    const ranked = rankByCanonicalOrder([
      tied("ada", { joinedAt: "2025-06-01T00:00:00.000Z" }),
      tied("zed", { joinedAt: "2024-01-01T00:00:00.000Z" }),
    ]);
    expect(ranked.map((r) => r.id)).toEqual(["zed", "ada"]);
  });

  it("a row with no join date still ranks (id decides) instead of throwing", () => {
    const ranked = rankByCanonicalOrder([
      tied("cy", { joinedAt: null }),
      tied("ada", { joinedAt: null }),
    ]);
    expect(ranked.map((r) => r.id)).toEqual(["ada", "cy"]);
  });

  it("an UNPARSEABLE join date degrades to the id tie-break rather than NaN-ordering", () => {
    const ranked = rankByCanonicalOrder([
      tied("cy", { joinedAt: "not-a-date" }),
      tied("ada", { joinedAt: "not-a-date" }),
    ]);
    expect(ranked.map((r) => r.id)).toEqual(["ada", "cy"]);
  });

  it("rows with no id at all still rank (stable input order) — the helper stays optional-safe", () => {
    const ranked = rankByCanonicalOrder([
      { totalViews: 5, videoCount: 1 },
      { totalViews: 5, videoCount: 1 },
      { totalViews: 9, videoCount: 1 },
    ]);
    expect(ranked.map((r) => r.rank)).toEqual([1, 2, 3]);
    expect(ranked[0].totalViews).toBe(9);
  });

  it("does not mutate the caller's array", () => {
    const rows = BRAND_INPUT_ORDER.map((id) => tied(id));
    rankByCanonicalOrder(rows);
    expect(rows.map((r) => r.id)).toEqual(BRAND_INPUT_ORDER);
  });
});
