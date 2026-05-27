/**
 * Tests for the enrich workers' `unEnrichable: false` filter (post-mortem #2).
 *
 * Why a dedicated suite: the existing popular-creator-enrich.test.ts mocks
 * Prisma and exercises an in-test driver loop — it doesn't read the actual
 * WHERE clause that the worker uses to pick the next batch. A future
 * refactor could silently drop the `unEnrichable: false` filter and the
 * existing tests would still pass. These tests pin the WHERE clause shape
 * directly by reading the source.
 *
 * We assert against the source text rather than importing the workers
 * (which register BullMQ workers + repeatable schedulers at module load —
 * too noisy for a unit test).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const REPO_ROOT = resolve(__dirname, "..", "..");

function readWorkerSource(filename: string): string {
  return readFileSync(resolve(REPO_ROOT, "worker", filename), "utf8");
}

describe("popular-creator-enrich worker — WHERE clause", () => {
  const src = readWorkerSource("popular-creator-enrich.ts");

  it("filters the default findMany on `unEnrichable: false`", () => {
    // Look for the batch-claim where-clause object. Tolerant to formatting:
    // we just check the relevant key appears in the file.
    expect(src).toMatch(/unEnrichable:\s*false/);
  });

  it("retains the `enrichedAt: null` filter (we add, not replace)", () => {
    expect(src).toMatch(/enrichedAt:\s*null/);
  });

  it("retains the `creator.isPopular = true` scoping", () => {
    expect(src).toMatch(/isPopular:\s*true/);
  });

  it("applies the unEnrichable filter to the videoIds-targeted backfill branch too", () => {
    // The two WHERE objects (videoIds branch vs creator-popularity branch)
    // must BOTH include unEnrichable: false — otherwise an admin-triggered
    // backfill of specific video IDs would silently process dead rows.
    const matches = src.match(/unEnrichable:\s*false/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });
});

describe("trend-enrich worker — WHERE clause", () => {
  const src = readWorkerSource("trend-enrich.ts");

  it("filters findMany on `unEnrichable: false`", () => {
    expect(src).toMatch(/unEnrichable:\s*false/);
  });

  it("retains the `enrichedAt: null` filter", () => {
    expect(src).toMatch(/enrichedAt:\s*null/);
  });
});
