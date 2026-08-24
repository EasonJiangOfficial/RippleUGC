/**
 * The "no view reading has ever landed" rule, named once in lib/format-views.ts.
 *
 * The defect this guards: `viewsSyncedAt IS NULL` alone was used as the proxy.
 * The column shipped 2026-07-11 with no backfill, so 6526 production rows hold a
 * REAL POSITIVE viewCount under a NULL stamp — a ~68% over-count. A row like
 * that has a reading and must never be counted as unread.
 */
import { describe, expect, it } from "vitest";
import { NO_VIEW_READING_WHERE, hasNoViewReading } from "@/lib/format-views";

describe("no-view-reading predicate", () => {
  it("does NOT count a positive viewCount with a NULL stamp as unread", () => {
    expect(hasNoViewReading({ viewsSyncedAt: null, viewCount: 12345 })).toBe(false);
  });

  it("counts only a zero viewCount with a NULL stamp as unread", () => {
    expect(hasNoViewReading({ viewsSyncedAt: null, viewCount: 0 })).toBe(true);
  });

  it("a stamped row is read, whatever the count", () => {
    const at = new Date("2026-08-01T00:00:00Z");
    expect(hasNoViewReading({ viewsSyncedAt: at, viewCount: 0 })).toBe(false);
    expect(hasNoViewReading({ viewsSyncedAt: at, viewCount: 9 })).toBe(false);
  });

  it("the Prisma fragment carries BOTH clauses, so no call site can drop one", () => {
    expect(NO_VIEW_READING_WHERE).toEqual({ viewsSyncedAt: null, viewCount: 0 });
  });
});
