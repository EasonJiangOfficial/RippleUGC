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

  it("filters the default batch claim on `unEnrichable = false` (codex #8 raw SQL)", () => {
    // Codex finding #8 — the worker now uses SELECT ... FOR UPDATE SKIP
    // LOCKED inside a transaction (raw SQL) so the legacy `unEnrichable:
    // false` Prisma key is replaced by the SQL equivalent. Both forms are
    // accepted here so the test guards against drift in either shape.
    expect(src).toMatch(/"unEnrichable"\s*=\s*false|unEnrichable:\s*false/);
  });

  it("retains the `enrichedAt IS NULL` filter (we add, not replace)", () => {
    expect(src).toMatch(/"enrichedAt"\s+IS\s+NULL|enrichedAt:\s*null/);
  });

  it("retains the `isPopular = true` scoping", () => {
    expect(src).toMatch(/"isPopular"\s*=\s*true|isPopular:\s*true/);
  });

  it("applies the unEnrichable filter to the videoIds-targeted backfill branch too", () => {
    // The two WHERE branches (videoIds backfill vs creator-popularity scan)
    // must BOTH include unEnrichable = false — otherwise an admin-triggered
    // backfill of specific video IDs would silently process dead rows.
    const sqlForm = (src.match(/"unEnrichable"\s*=\s*false/g) ?? []).length;
    const objForm = (src.match(/unEnrichable:\s*false/g) ?? []).length;
    expect(sqlForm + objForm).toBeGreaterThanOrEqual(2);
  });

  it("uses SELECT ... FOR UPDATE SKIP LOCKED for atomic claiming (codex #8)", () => {
    expect(src).toMatch(/FOR UPDATE.*SKIP LOCKED/i);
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
