/**
 * The MRR tile's legacy disclosure line. Pure function, tested directly —
 * AdminStatsTab itself is recharts-heavy and is source-grepped elsewhere in the
 * suite rather than mounted.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { mrrLegacyNote } from "@/app/admin/components/mrr-legacy-note";

describe("mrrLegacyNote", () => {
  it("discloses the legacy share of the MRR headline", () => {
    expect(mrrLegacyNote({ mrrLegacySubscribers: 151, mrrLegacyAmount: 7399 })).toBe(
      "Includes 151 legacy subscribers at $7399",
    );
  });

  it("says 'subscriber' for one", () => {
    expect(mrrLegacyNote({ mrrLegacySubscribers: 1, mrrLegacyAmount: 49 })).toBe(
      "Includes 1 legacy subscriber at $49",
    );
  });

  it("renders NO line when there is nothing to disclose", () => {
    // An all-exact MRR must look exactly as it did before this landed.
    expect(mrrLegacyNote({ mrrLegacySubscribers: 0, mrrLegacyAmount: 0 })).toBeUndefined();
  });

  it("degrades quietly on an older/cached response that predates the fields", () => {
    // NOT "Includes 0 legacy subscribers at $0" — absence of data is not a
    // measurement of zero.
    expect(mrrLegacyNote({})).toBeUndefined();
  });
});

describe("the MRR tile actually renders it", () => {
  it("passes mrrLegacyNote to the MRR StatCard", () => {
    // Source-level, matching the repo's existing convention for this component
    // (see components/inspiration/__tests__/creators-hub-consolidation.test.ts):
    // a full mount of AdminStatsTab tests everything except the line that
    // matters. Comments stripped first.
    const source = readFileSync(
      path.join(process.cwd(), "app", "admin", "components", "AdminStatsTab.tsx"),
      "utf8",
    )
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(source).toContain("sub={mrrLegacyNote(stats.revenue)}");
    expect(source).toContain('from "./mrr-legacy-note"');
  });
});
