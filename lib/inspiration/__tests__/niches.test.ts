/**
 * Tests for `listNiches` — focused on the Inspiration-page pill-count
 * semantics that drive the niche filter UI plus the admin "usage" count.
 *
 * Prisma is fully mocked. The mock emulates the exact `findMany` call shape
 * used by `listNiches`: it honors `include._count.popularCreators` and
 * `include.trendingFormatNiches.select` so the production code path is
 * exercised end-to-end (filter for `kind === "CURRENT"`, dedupe via Set).
 */
import { describe, it, expect, vi } from "vitest";

type TFNicheKind = "CURRENT" | "EXPERIMENTAL";

interface NicheRow {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  sortOrder: number;
  popularCreatorCount: number;
  // formatId × kind tag rows for the published TrendingFormats only. The
  // service-level `where: { format: { isPublished: true } }` is assumed to have
  // already filtered these — the test only stores already-published rows.
  publishedFormatTags: Array<{ formatId: string; kind: TFNicheKind }>;
}

const store = vi.hoisted(() => ({
  niches: [] as Array<{
    id: string;
    name: string;
    slug: string;
    description: string | null;
    sortOrder: number;
    popularCreatorCount: number;
    publishedFormatTags: Array<{ formatId: string; kind: TFNicheKind }>;
  }>,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    niche: {
      findMany: vi.fn(async (args: { include?: Record<string, unknown> }) => {
        // Sort by sortOrder asc, then name asc — match the production query.
        const sorted = [...store.niches].sort((a, b) => {
          if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
          return a.name.localeCompare(b.name);
        });

        const include = args.include ?? {};
        const wantCount = "_count" in include;
        const wantTags = "trendingFormatNiches" in include;

        return sorted.map((n) => {
          const row: Record<string, unknown> = {
            id: n.id,
            name: n.name,
            slug: n.slug,
            description: n.description,
            sortOrder: n.sortOrder,
          };
          if (wantCount) {
            row._count = { popularCreators: n.popularCreatorCount };
          }
          if (wantTags) {
            // The production query also `select`s `{ formatId, kind }`.
            row.trendingFormatNiches = n.publishedFormatTags.map((t) => ({
              formatId: t.formatId,
              kind: t.kind,
            }));
          }
          return row;
        });
      }),
    },
  },
}));

import { listNiches } from "../niches";

function seed(rows: NicheRow[]): void {
  store.niches.splice(0, store.niches.length, ...rows);
}

describe("listNiches — pill-count semantics", () => {
  it("currentTrendingFormatCount counts CURRENT-kind tags only; trendingFormatCount counts both", async () => {
    // Mirrors the live DB shape that produced the user-reported bug:
    // "Ai tool" had 0 popular creators, 0 CURRENT-tagged formats, and 4
    // EXPERIMENTAL-tagged formats — and the public pill showed "4" instead
    // of "0" (because the public route used the combined count). After the
    // fix the public pill uses `currentTrendingFormatCount = 0` but the
    // admin's `trendingFormatCount = 4` still reflects total usage.
    seed([
      {
        id: "n1",
        name: "Ai tool",
        slug: "ai-tool",
        description: null,
        sortOrder: 0,
        popularCreatorCount: 0,
        publishedFormatTags: [
          { formatId: "f1", kind: "EXPERIMENTAL" },
          { formatId: "f2", kind: "EXPERIMENTAL" },
          { formatId: "f3", kind: "EXPERIMENTAL" },
          { formatId: "f4", kind: "EXPERIMENTAL" },
        ],
      },
      {
        id: "n2",
        name: "Dating",
        slug: "dating",
        description: null,
        sortOrder: 1,
        popularCreatorCount: 0,
        publishedFormatTags: [
          { formatId: "f5", kind: "CURRENT" },
          { formatId: "f6", kind: "CURRENT" },
          { formatId: "f7", kind: "EXPERIMENTAL" },
          { formatId: "f8", kind: "EXPERIMENTAL" },
          { formatId: "f9", kind: "EXPERIMENTAL" },
        ],
      },
    ]);

    const result = await listNiches();
    const byName = Object.fromEntries(result.map((r) => [r.name, r]));

    // "Ai tool" — all 4 tags are EXPERIMENTAL.
    expect(byName["Ai tool"].popularCreatorCount).toBe(0);
    expect(byName["Ai tool"].currentTrendingFormatCount).toBe(0); // public pill
    expect(byName["Ai tool"].trendingFormatCount).toBe(4); // admin usage

    // "Dating" — 2 CURRENT + 3 EXPERIMENTAL.
    expect(byName["Dating"].popularCreatorCount).toBe(0);
    expect(byName["Dating"].currentTrendingFormatCount).toBe(2);
    expect(byName["Dating"].trendingFormatCount).toBe(5);
  });

  it("dedupes formats tagged the same way for the same niche", async () => {
    // Defense-in-depth: the join's @@unique([formatId, nicheId, kind]) prevents
    // exact-duplicate rows, but `new Set(formatId)` is what guarantees the
    // count is "distinct formats" even if the data shifts.
    seed([
      {
        id: "n1",
        name: "Fitness",
        slug: "fitness",
        description: null,
        sortOrder: 0,
        popularCreatorCount: 0,
        publishedFormatTags: [
          { formatId: "fA", kind: "CURRENT" },
          // Hypothetical duplicate — schema prevents this, but we still
          // want the count to be robust against it.
          { formatId: "fA", kind: "CURRENT" },
          { formatId: "fB", kind: "CURRENT" },
        ],
      },
    ]);

    const result = await listNiches();
    expect(result[0].currentTrendingFormatCount).toBe(2);
    expect(result[0].trendingFormatCount).toBe(2);
  });

  it("dedupes a format tagged BOTH CURRENT and EXPERIMENTAL for the same niche", async () => {
    // The unique constraint allows at most one CURRENT row and one
    // EXPERIMENTAL row per (format, niche) — so a single format can appear
    // twice if tagged both ways. The combined `trendingFormatCount` must
    // count it once (it's still one format), and `currentTrendingFormatCount`
    // must also count it once.
    seed([
      {
        id: "n1",
        name: "Crossover",
        slug: "crossover",
        description: null,
        sortOrder: 0,
        popularCreatorCount: 0,
        publishedFormatTags: [
          { formatId: "fX", kind: "CURRENT" },
          { formatId: "fX", kind: "EXPERIMENTAL" },
          { formatId: "fY", kind: "EXPERIMENTAL" },
        ],
      },
    ]);

    const result = await listNiches();
    // fX (counted once) + fY = 2 distinct formats total.
    expect(result[0].trendingFormatCount).toBe(2);
    // Only fX has a CURRENT tag.
    expect(result[0].currentTrendingFormatCount).toBe(1);
  });

  it("excludes EXPERIMENTAL tags from currentTrendingFormatCount even when no CURRENT exists for the format", async () => {
    seed([
      {
        id: "n1",
        name: "Jobs",
        slug: "jobs",
        description: null,
        sortOrder: 0,
        popularCreatorCount: 0,
        publishedFormatTags: [
          { formatId: "fX", kind: "EXPERIMENTAL" },
          { formatId: "fY", kind: "EXPERIMENTAL" },
        ],
      },
    ]);

    const result = await listNiches();
    expect(result[0].currentTrendingFormatCount).toBe(0);
    // Admin should still see usage.
    expect(result[0].trendingFormatCount).toBe(2);
  });

  it("public pill total = popularCreatorCount + currentTrendingFormatCount", async () => {
    // The Inspiration page combines the two counts client-side (see
    // InspirationCreatorsPage.tsx:nicheChips). The public route maps
    // `currentTrendingFormatCount` → `trendingFormatCount` so the client
    // sum is automatically correct.
    seed([
      {
        id: "n1",
        name: "Study",
        slug: "study",
        description: null,
        sortOrder: 0,
        popularCreatorCount: 2,
        publishedFormatTags: [
          { formatId: "f1", kind: "CURRENT" },
          { formatId: "f2", kind: "CURRENT" },
          { formatId: "f3", kind: "CURRENT" },
          { formatId: "f4", kind: "EXPERIMENTAL" },
          { formatId: "f5", kind: "EXPERIMENTAL" },
        ],
      },
    ]);

    const result = await listNiches();
    const study = result[0];
    expect(study.popularCreatorCount).toBe(2);
    expect(study.currentTrendingFormatCount).toBe(3);
    expect(study.trendingFormatCount).toBe(5);

    // Simulate the public route's mapping + client-side sum.
    const publicTrendingFormatCount = study.currentTrendingFormatCount;
    const pillCount = study.popularCreatorCount + publicTrendingFormatCount;
    expect(pillCount).toBe(5);

    // Counterfactual: if the public route accidentally used the combined
    // count, the pill would over-report by the number of experimental tags.
    const wrongPillCount = study.popularCreatorCount + study.trendingFormatCount;
    expect(wrongPillCount).toBe(7);
    expect(wrongPillCount).not.toBe(pillCount);
  });

  it("returns niches in sortOrder then name order", async () => {
    seed([
      {
        id: "n1",
        name: "Beta",
        slug: "beta",
        description: null,
        sortOrder: 1,
        popularCreatorCount: 0,
        publishedFormatTags: [],
      },
      {
        id: "n2",
        name: "Alpha",
        slug: "alpha",
        description: null,
        sortOrder: 0,
        popularCreatorCount: 0,
        publishedFormatTags: [],
      },
      {
        id: "n3",
        name: "Gamma",
        slug: "gamma",
        description: null,
        sortOrder: 0,
        popularCreatorCount: 0,
        publishedFormatTags: [],
      },
    ]);

    const result = await listNiches();
    expect(result.map((r) => r.name)).toEqual(["Alpha", "Gamma", "Beta"]);
  });
});
