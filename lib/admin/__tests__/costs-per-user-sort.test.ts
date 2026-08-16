/**
 * lib/admin/costs-per-user-sort.ts — the shared ordering for the admin
 * per-user costs table.
 *
 * The NULLS-LAST block below is a REGRESSION guard, not decoration: ordering
 * bugs that floated null/unknown rows above real ones have shipped in this
 * repo repeatedly. Every nullable axis is asserted in BOTH directions.
 */
import { describe, it, expect } from "vitest";
import {
  sortCostRows,
  filterCostRows,
  collectOrgNames,
  isSortKey,
  isSortDir,
  defaultDirFor,
  SORT_KEYS,
  DEFAULT_SORT_KEY,
  DEFAULT_SORT_DIR,
  type SortableCostRow,
  type SortKey,
} from "@/lib/admin/costs-per-user-sort";

function row(overrides: Partial<SortableCostRow> & { userId: string }): SortableCostRow {
  return {
    name: `Name ${overrides.userId}`,
    email: `${overrides.userId}@example.com`,
    currentTier: "PRO",
    communities: [],
    brands: [],
    posts: { qty: 0 },
    storage: { bytes: "0", quality: "snapshot-estimate" },
    usageCostCents: 0,
    estCostCents: 0,
    currentMrrCents: 0,
    marginCents: 0,
    lastActiveAt: null,
    ...overrides,
  };
}

const ids = (rows: readonly SortableCostRow[]) => rows.map((r) => r.userId);

// ─── allow-list guards ──────────────────────────────────────────────────────

describe("sort key / direction allow-list", () => {
  it("accepts every advertised key and rejects anything else", () => {
    for (const key of SORT_KEYS) expect(isSortKey(key)).toBe(true);
    expect(isSortKey("estCostCents")).toBe(false); // an old client's key
    expect(isSortKey("cost; DROP TABLE users")).toBe(false);
    expect(isSortKey("")).toBe(false);
    expect(isSortKey(null)).toBe(false);
    expect(isSortKey(undefined)).toBe(false);
    expect(isSortKey(7)).toBe(false);
    expect(isSortKey({ toString: () => "cost" })).toBe(false);
  });

  it("accepts only asc/desc as a direction", () => {
    expect(isSortDir("asc")).toBe(true);
    expect(isSortDir("desc")).toBe(true);
    expect(isSortDir("DESC")).toBe(false);
    expect(isSortDir("descending")).toBe(false);
    expect(isSortDir(null)).toBe(false);
  });

  it("the defaults preserve the table's historical ordering (most expensive first)", () => {
    expect(DEFAULT_SORT_KEY).toBe("cost");
    expect(DEFAULT_SORT_DIR).toBe("desc");
  });

  it("text columns open ascending (A→Z); every quantity opens descending (biggest first)", () => {
    expect(defaultDirFor("user")).toBe("asc");
    expect(defaultDirFor("community")).toBe("asc");
    expect(defaultDirFor("brand")).toBe("asc");
    for (const key of SORT_KEYS) {
      if (key === "user" || key === "community" || key === "brand") continue;
      expect(defaultDirFor(key)).toBe("desc");
    }
  });
});

// ─── per-key ordering ───────────────────────────────────────────────────────

describe("sortCostRows — each key orders by its own axis", () => {
  it("cost", () => {
    const rows = [
      row({ userId: "mid", estCostCents: 500 }),
      row({ userId: "high", estCostCents: 9000 }),
      row({ userId: "low", estCostCents: 10 }),
    ];
    expect(ids(sortCostRows(rows, "cost", "desc"))).toEqual(["high", "mid", "low"]);
    expect(ids(sortCostRows(rows, "cost", "asc"))).toEqual(["low", "mid", "high"]);
  });

  it("mrr", () => {
    const rows = [
      row({ userId: "pro", currentMrrCents: 6900 }),
      row({ userId: "free", currentMrrCents: 0 }),
      row({ userId: "max", currentMrrCents: 9900 }),
    ];
    expect(ids(sortCostRows(rows, "mrr", "desc"))).toEqual(["max", "pro", "free"]);
  });

  it("margin — a loss-making row sorts below every profitable one on desc", () => {
    const rows = [
      row({ userId: "loss", marginCents: -6120 }),
      row({ userId: "thin", marginCents: 120 }),
      row({ userId: "fat", marginCents: 8660 }),
    ];
    expect(ids(sortCostRows(rows, "margin", "desc"))).toEqual(["fat", "thin", "loss"]);
    expect(ids(sortCostRows(rows, "margin", "asc"))).toEqual(["loss", "thin", "fat"]);
  });

  it("posts", () => {
    const rows = [
      row({ userId: "few", posts: { qty: 3 } }),
      row({ userId: "many", posts: { qty: 74 } }),
      row({ userId: "some", posts: { qty: 21 } }),
    ];
    expect(ids(sortCostRows(rows, "posts", "desc"))).toEqual(["many", "some", "few"]);
  });

  it("usageCost — the API-usage axis is independent of total cost", () => {
    // The heaviest API user is NOT the most expensive user overall (their cost
    // is dominated by storage/PFM), which is exactly why these are two sorts.
    const rows = [
      row({ userId: "api-heavy", usageCostCents: 3410, estCostCents: 3500 }),
      row({ userId: "storage-heavy", usageCostCents: 12, estCostCents: 9000 }),
    ];
    expect(ids(sortCostRows(rows, "usageCost", "desc"))).toEqual(["api-heavy", "storage-heavy"]);
    expect(ids(sortCostRows(rows, "cost", "desc"))).toEqual(["storage-heavy", "api-heavy"]);
  });

  it("storage — compares the decimal-string byte counts numerically, not as text", () => {
    // Lexicographically "9000000" > "18400000000"; numerically it is not.
    const rows = [
      row({ userId: "small", storage: { bytes: "9000000", quality: "snapshot-estimate" } }),
      row({ userId: "big", storage: { bytes: "18400000000", quality: "snapshot-estimate" } }),
    ];
    expect(ids(sortCostRows(rows, "storage", "desc"))).toEqual(["big", "small"]);
  });

  it("tier — ranked by plan value (ADMIN→FREE), never alphabetically", () => {
    const rows = [
      row({ userId: "free", currentTier: "FREE" }),
      row({ userId: "lite", currentTier: "LITE" }),
      row({ userId: "pro", currentTier: "PRO" }),
      row({ userId: "admin", currentTier: "ADMIN" }),
      row({ userId: "max", currentTier: "MAX" }),
      row({ userId: "ultra", currentTier: "ULTRA" }),
    ];
    // ULTRA is a Postgres enum tombstone, not a live tier — unknown ranks
    // sort NULLS LAST in both directions.
    expect(ids(sortCostRows(rows, "tier", "desc"))).toEqual([
      "admin",
      "max",
      "pro",
      "lite",
      "free",
      "ultra",
    ]);
    expect(ids(sortCostRows(rows, "tier", "asc"))).toEqual([
      "free",
      "lite",
      "pro",
      "max",
      "admin",
      "ultra",
    ]);
  });

  it("user — by display name, case-insensitively, falling back to email when unnamed", () => {
    const rows = [
      row({ userId: "z", name: "zara" }),
      row({ userId: "a", name: "Amara" }),
      row({ userId: "anon", name: null, email: "bob@example.com" }),
    ];
    expect(ids(sortCostRows(rows, "user", "asc"))).toEqual(["a", "anon", "z"]);
  });

  it("community — GROUPS a roster together, then ranks the most expensive member of it first", () => {
    const rows = [
      row({ userId: "apex-cheap", communities: ["Apex Creators"], estCostCents: 100 }),
      row({ userId: "north", communities: ["Northside Studio"], estCostCents: 9000 }),
      row({ userId: "apex-dear", communities: ["Apex Creators"], estCostCents: 4000 }),
    ];
    expect(ids(sortCostRows(rows, "community", "asc"))).toEqual([
      "apex-dear",
      "apex-cheap",
      "north",
    ]);
  });

  it("brand — is its OWN axis, independent of community", () => {
    // Same community, different brands: the brand sort must reorder them, and
    // the community sort must not.
    const rows = [
      row({ userId: "z-brand", communities: ["Apex Creators"], brands: ["Zenith Apparel"] }),
      row({ userId: "a-brand", communities: ["Apex Creators"], brands: ["Aurora Foods"] }),
    ];
    expect(ids(sortCostRows(rows, "brand", "asc"))).toEqual(["a-brand", "z-brand"]);
    expect(ids(sortCostRows(rows, "brand", "desc"))).toEqual(["z-brand", "a-brand"]);
  });

  it("brand — GROUPS a brand's creators together, most expensive of that brand first", () => {
    const rows = [
      row({ userId: "lumen-cheap", brands: ["Lumen Skincare"], estCostCents: 100 }),
      row({ userId: "north", brands: ["Northside Studio"], estCostCents: 9000 }),
      row({ userId: "lumen-dear", brands: ["Lumen Skincare"], estCostCents: 4000 }),
    ];
    expect(ids(sortCostRows(rows, "brand", "asc"))).toEqual([
      "lumen-dear",
      "lumen-cheap",
      "north",
    ]);
  });

  it("community — a creator on several rosters sorts under their alphabetically-first one", () => {
    const rows = [
      row({ userId: "beta-only", communities: ["Beta Squad"] }),
      row({ userId: "multi", communities: ["Apex Creators", "Zenith Guild"] }),
    ];
    expect(ids(sortCostRows(rows, "community", "asc"))).toEqual(["multi", "beta-only"]);
  });

  it("lastActive — most recent first on desc", () => {
    const rows = [
      row({ userId: "stale", lastActiveAt: "2026-07-28T10:00:00.000Z" }),
      row({ userId: "fresh", lastActiveAt: "2026-08-15T07:02:00.000Z" }),
    ];
    expect(ids(sortCostRows(rows, "lastActive", "desc"))).toEqual(["fresh", "stale"]);
    expect(ids(sortCostRows(rows, "lastActive", "asc"))).toEqual(["stale", "fresh"]);
  });
});

// ─── NULLS LAST (the regression this repo keeps re-introducing) ─────────────

describe("NULLS LAST", () => {
  it("DESC: an unaffiliated creator never outranks one with a community", () => {
    const rows = [
      row({ userId: "none", communities: [] }),
      row({ userId: "apex", communities: ["Apex Creators"] }),
      row({ userId: "zen", communities: ["Zenith Guild"] }),
    ];
    expect(ids(sortCostRows(rows, "community", "desc"))).toEqual(["zen", "apex", "none"]);
  });

  it("ASC: the same unaffiliated creator STILL sorts last (nulls never lead either way)", () => {
    const rows = [
      row({ userId: "none", communities: [] }),
      row({ userId: "apex", communities: ["Apex Creators"] }),
      row({ userId: "zen", communities: ["Zenith Guild"] }),
    ];
    expect(ids(sortCostRows(rows, "community", "asc"))).toEqual(["apex", "zen", "none"]);
  });

  it("DESC/ASC: a creator with no BRAND never outranks one with a brand", () => {
    const rows = [
      row({ userId: "none", brands: [] }),
      row({ userId: "aurora", brands: ["Aurora Foods"] }),
      row({ userId: "zenith", brands: ["Zenith Apparel"] }),
    ];
    expect(ids(sortCostRows(rows, "brand", "desc"))).toEqual(["zenith", "aurora", "none"]);
    expect(ids(sortCostRows(rows, "brand", "asc"))).toEqual(["aurora", "zenith", "none"]);
  });

  it("a community member with NO brand sinks on the brand sort but still ranks on the community sort", () => {
    // The two axes must not contaminate each other.
    const rows = [
      row({ userId: "community-only", communities: ["Apex Creators"], brands: [] }),
      row({ userId: "brand-only", communities: [], brands: ["Aurora Foods"] }),
    ];
    expect(ids(sortCostRows(rows, "community", "asc"))).toEqual([
      "community-only",
      "brand-only",
    ]);
    expect(ids(sortCostRows(rows, "brand", "asc"))).toEqual(["brand-only", "community-only"]);
  });

  it("DESC: a never-active user never outranks a user with a real last-active date", () => {
    const rows = [
      row({ userId: "never", lastActiveAt: null }),
      row({ userId: "old", lastActiveAt: "2026-01-02T00:00:00.000Z" }),
      row({ userId: "recent", lastActiveAt: "2026-08-15T00:00:00.000Z" }),
    ];
    expect(ids(sortCostRows(rows, "lastActive", "desc"))).toEqual(["recent", "old", "never"]);
    expect(ids(sortCostRows(rows, "lastActive", "asc"))).toEqual(["old", "recent", "never"]);
  });

  it("DESC: an UNAVAILABLE storage snapshot is unknown, NOT zero — it sorts below a genuine 0 B", () => {
    const rows = [
      row({ userId: "unknown", storage: { bytes: "0", quality: "unavailable" } }),
      row({ userId: "empty", storage: { bytes: "0", quality: "snapshot-estimate" } }),
      row({ userId: "full", storage: { bytes: "51900000000", quality: "snapshot-estimate" } }),
    ];
    expect(ids(sortCostRows(rows, "storage", "desc"))).toEqual(["full", "empty", "unknown"]);
    expect(ids(sortCostRows(rows, "storage", "asc"))).toEqual(["empty", "full", "unknown"]);
  });

  it("DESC: an unparseable byte count degrades to 'unknown' and sinks, never NaN-poisoning the order", () => {
    const rows = [
      row({ userId: "junk", storage: { bytes: "not-a-number", quality: "snapshot-estimate" } }),
      row({ userId: "real", storage: { bytes: "1000", quality: "snapshot-estimate" } }),
    ];
    expect(ids(sortCostRows(rows, "storage", "desc"))).toEqual(["real", "junk"]);
  });

  it("DESC: an unrecognised plan tier sinks rather than outranking ADMIN", () => {
    const rows = [
      row({ userId: "weird", currentTier: "LEGACY_GOLD" }),
      row({ userId: "free", currentTier: "FREE" }),
      row({ userId: "admin", currentTier: "ADMIN" }),
    ];
    expect(ids(sortCostRows(rows, "tier", "desc"))).toEqual(["admin", "free", "weird"]);
  });

  it("every key that CAN be null keeps its nulls last on BOTH directions (matrix)", () => {
    const nullable: Array<{ key: SortKey; nulled: Partial<SortableCostRow>; real: Partial<SortableCostRow> }> = [
      { key: "community", nulled: { communities: [] }, real: { communities: ["Apex"] } },
      { key: "brand", nulled: { brands: [] }, real: { brands: ["Aurora"] } },
      { key: "lastActive", nulled: { lastActiveAt: null }, real: { lastActiveAt: "2026-08-01T00:00:00.000Z" } },
      {
        key: "storage",
        nulled: { storage: { bytes: "0", quality: "unavailable" } },
        real: { storage: { bytes: "5", quality: "snapshot-estimate" } },
      },
      { key: "tier", nulled: { currentTier: "???" }, real: { currentTier: "FREE" } },
    ];
    for (const { key, nulled, real } of nullable) {
      for (const dir of ["asc", "desc"] as const) {
        const rows = [row({ userId: "null-row", ...nulled }), row({ userId: "real-row", ...real })];
        expect(ids(sortCostRows(rows, key, dir)).at(-1), `${key}/${dir}`).toBe("null-row");
      }
    }
  });
});

// ─── determinism ────────────────────────────────────────────────────────────

describe("sortCostRows — determinism and purity", () => {
  it("ties break on cost desc, then userId — so paging can never drop or duplicate a row", () => {
    const rows = [
      row({ userId: "c", posts: { qty: 5 }, estCostCents: 100 }),
      row({ userId: "a", posts: { qty: 5 }, estCostCents: 900 }),
      row({ userId: "b", posts: { qty: 5 }, estCostCents: 100 }),
    ];
    expect(ids(sortCostRows(rows, "posts", "desc"))).toEqual(["a", "b", "c"]);
    // Same input in a different insertion order yields the SAME output.
    expect(ids(sortCostRows([rows[2], rows[0], rows[1]], "posts", "desc"))).toEqual(["a", "b", "c"]);
  });

  it("returns a new array and never mutates the caller's", () => {
    const rows = [row({ userId: "a", estCostCents: 1 }), row({ userId: "b", estCostCents: 2 })];
    const out = sortCostRows(rows, "cost", "desc");
    expect(out).not.toBe(rows);
    expect(ids(rows)).toEqual(["a", "b"]);
    expect(ids(out)).toEqual(["b", "a"]);
  });

  it("handles empty and single-row sets on every key without throwing", () => {
    for (const key of SORT_KEYS) {
      expect(sortCostRows([], key, "desc")).toEqual([]);
      expect(ids(sortCostRows([row({ userId: "solo" })], key, "asc"))).toEqual(["solo"]);
    }
  });
});

// ─── filtering ("what is this community/brand costing me") ──────────────────

describe("filterCostRows", () => {
  const roster = [
    row({ userId: "apex-a", communities: ["Apex Creators"], brands: ["Aurora Foods"], estCostCents: 400 }),
    row({ userId: "apex-b", communities: ["Apex Creators"], brands: [], estCostCents: 100 }),
    row({ userId: "collective", communities: ["Creator Collective"], brands: ["Aurora Foods"], estCostCents: 900 }),
    row({ userId: "loner", communities: [], brands: [], estCostCents: 50 }),
  ];

  it("no filter returns everything (a copy, not the original array)", () => {
    const out = filterCostRows(roster, {});
    expect(ids(out)).toEqual(["apex-a", "apex-b", "collective", "loner"]);
    expect(out).not.toBe(roster);
  });

  it("empty-string and null values mean 'no filter', never 'match the empty name'", () => {
    expect(filterCostRows(roster, { community: "", brand: "" })).toHaveLength(4);
    expect(filterCostRows(roster, { community: null, brand: null })).toHaveLength(4);
  });

  it("filters to one community", () => {
    expect(ids(filterCostRows(roster, { community: "Apex Creators" }))).toEqual([
      "apex-a",
      "apex-b",
    ]);
  });

  it("filters to one brand, across communities", () => {
    expect(ids(filterCostRows(roster, { brand: "Aurora Foods" }))).toEqual([
      "apex-a",
      "collective",
    ]);
  });

  it("community AND brand together intersect (both must match)", () => {
    expect(ids(filterCostRows(roster, { community: "Apex Creators", brand: "Aurora Foods" }))).toEqual([
      "apex-a",
    ]);
  });

  it("matches ANY of a creator's orgs, not just their primary one", () => {
    // "Zenith Guild" is this creator's SECOND community; filtering by it must
    // still find them.
    const multi = [row({ userId: "multi", communities: ["Apex Creators", "Zenith Guild"] })];
    expect(ids(filterCostRows(multi, { community: "Zenith Guild" }))).toEqual(["multi"]);
  });

  it("an unknown org name matches nothing rather than falling back to everything", () => {
    expect(filterCostRows(roster, { community: "Does Not Exist" })).toEqual([]);
    expect(filterCostRows(roster, { brand: "'; DROP TABLE users; --" })).toEqual([]);
  });

  it("the filtered subtotal is the org's REAL total, summed over every match", () => {
    const apex = filterCostRows(roster, { community: "Apex Creators" });
    expect(apex.reduce((sum, r) => sum + r.estCostCents, 0)).toBe(500);
  });
});

describe("collectOrgNames", () => {
  it("dedupes and alphabetises both lists, keeping communities and brands apart", () => {
    const rows = [
      row({ userId: "1", communities: ["Zenith Guild", "Apex Creators"], brands: ["Lumen"] }),
      row({ userId: "2", communities: ["Apex Creators"], brands: ["Aurora Foods", "Lumen"] }),
      row({ userId: "3", communities: [], brands: [] }),
    ];
    expect(collectOrgNames(rows)).toEqual({
      communities: ["Apex Creators", "Zenith Guild"],
      brands: ["Aurora Foods", "Lumen"],
    });
  });

  it("an entirely unaffiliated set yields empty menus, not undefined", () => {
    expect(collectOrgNames([row({ userId: "solo" })])).toEqual({ communities: [], brands: [] });
  });
});
