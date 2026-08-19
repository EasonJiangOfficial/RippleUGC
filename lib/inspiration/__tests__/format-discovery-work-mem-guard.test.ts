import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * THE CLIFF GUARD.
 *
 * `discoverFormatCandidates` runs its neighbour search as a self-join over a
 * MATERIALIZED CTE (`v`) holding one 1536-dim embedding per selected row. The
 * nested loop rescans that CTE once per outer row, so the tuplestore either
 * fits in `work_mem` (rescans are free) or it does not (every overflow byte is
 * re-read n times).
 *
 * Measured against production, read-only:
 *
 *   n=1,200 @ work_mem 8MB  ->  7.5 MB spilled ->  8,948 MB temp READ (x1,193)
 *   n=2,400 @ work_mem 16MB -> 14.9 MB spilled -> 35,787 MB temp READ (x2,402)
 *   n=5,000 @ work_mem 64MB ->    0   spilled ->      0 MB temp READ
 *
 * The amplification factor is exactly n. That is why this is a guard and not a
 * comment: the previous sizing was off by 2x (it assumed ~6.2 KB/row, the bare
 * `pg_column_size` of the vector, and missed that a CTE consumed by two CTE
 * Scan nodes costs ~2x that), which put the 5,000-row default at ~64.5 MB
 * against a 64 MB budget — 0.8% over — and cost production 91 GB of temp reads
 * across 23 calls.
 *
 * These assertions are FLOORS on headroom, not exact values. Raising work_mem
 * or lowering the row ceiling later is fine; losing the headroom is not.
 */
describe("format-discovery neighbour-search work_mem sizing", () => {
  const source = readFileSync(
    path.join(__dirname, "..", "format-discovery.ts"),
    "utf8",
  );

  const num = (name: string): number => {
    const m = source.match(new RegExp(`const ${name} = ([0-9_]+)`));
    if (!m) throw new Error(`constant ${name} not found in format-discovery.ts`);
    return Number(m[1].replace(/_/g, ""));
  };

  const workMemBytes = (): number => {
    const m = source.match(/const NEIGHBOUR_SEARCH_WORK_MEM = "(\d+)MB"/);
    if (!m) throw new Error("NEIGHBOUR_SEARCH_WORK_MEM not found (or no longer expressed in MB)");
    return Number(m[1]) * 1024 * 1024;
  };

  it("keeps the measured per-row tuplestore cost documented", () => {
    // If someone re-measures and this moves, the assertions below re-derive
    // from the new number — that is the point. It must not silently vanish.
    expect(num("NEIGHBOUR_ROW_TUPLESTORE_BYTES")).toBeGreaterThanOrEqual(12_000);
  });

  it("holds the DEFAULT corpus with at least 50% headroom", () => {
    const needed = num("DEFAULT_DISCOVER_ROWS") * num("NEIGHBOUR_ROW_TUPLESTORE_BYTES");
    expect(workMemBytes()).toBeGreaterThanOrEqual(needed * 1.5);
  });

  it("holds the CEILING corpus — a caller must not be able to force a spill", () => {
    // This is the assertion the old code failed: the ceiling was 10,000 rows
    // (~129 MB) against a 64 MB work_mem, so any caller passing maxRows above
    // ~5,000 fell off the cliff by construction.
    const needed = num("MAX_DISCOVER_ROWS_CEILING") * num("NEIGHBOUR_ROW_TUPLESTORE_BYTES");
    expect(workMemBytes()).toBeGreaterThanOrEqual(needed * 1.2);
  });

  it("keeps work_mem modest enough for a small production instance", () => {
    // Production runs 224 MB shared_buffers. This is SET LOCAL for one
    // transaction that runs ~2x/day, but it is still real RAM on a small box.
    expect(workMemBytes()).toBeLessThanOrEqual(256 * 1024 * 1024);
  });
});
