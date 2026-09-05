/**
 * boosted-rail-08 / -09 — the sheet row identity (post_id + scheduled-for) is written from the RAW Date but read
 * back from minute-granular ET cells, so it is not an identity for (a) any scheduledAt with non-zero seconds and
 * (b) the fall-back hour (06:30Z on 2026-11-01 reads back as 05:30Z). Black-box repro (c-section.sh): a
 * timeout-after-write append + recovery → the real row is marked SUPERSEDED and a duplicate is appended; the
 * writeback then counts the post missingFromSheet forever (never settles, never PUBLISHED, frozen forever).
 */
import { describe, it, expect } from "vitest";
import { handoffSheetRowKey, utcToEtCells, etCellsToUtc } from "@/lib/sheets/handoff-writer";

function roundTrip(at: Date): string | null {
  const cells = utcToEtCells(at);
  const back = etCellsToUtc(cells.postDate, cells.postTimeEt);
  return back ? handoffSheetRowKey("post-1", back) : null;
}

describe("boosted-rail-08: the identity key must survive the ET wall-clock round trip", () => {
  it("a scheduledAt with seconds still matches its own sheet row", () => {
    const at = new Date("2026-09-05T19:55:15.762Z");
    expect(roundTrip(at)).toBe(handoffSheetRowKey("post-1", at));
  });
  it("a whole-minute scheduledAt matches (control)", () => {
    const at = new Date("2026-09-06T01:57:00.000Z");
    expect(roundTrip(at)).toBe(handoffSheetRowKey("post-1", at));
  });
});

describe("boosted-rail-09: the fall-back hour must not collapse two posts onto one identity", () => {
  it("01:30 EST (06:30Z) round-trips to itself, not to 01:30 EDT (05:30Z)", () => {
    const edt = new Date("2026-11-01T05:30:00.000Z");
    const est = new Date("2026-11-01T06:30:00.000Z");
    expect(roundTrip(edt)).toBe(handoffSheetRowKey("post-1", edt));
    expect(roundTrip(est)).toBe(handoffSheetRowKey("post-1", est));
    expect(roundTrip(edt)).not.toBe(roundTrip(est));
  });
});
