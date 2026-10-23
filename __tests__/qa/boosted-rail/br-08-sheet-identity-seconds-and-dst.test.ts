/**
 * boosted-rail-08 / -09 — the sheet row identity (post_id + scheduled-for) is written from the RAW Date but read
 * back from minute-granular ET cells, so it is not an identity for (a) any scheduledAt with non-zero seconds and
 * (b) the fall-back hour (06:30Z on 2026-11-01 reads back as 05:30Z). Black-box repro (c-section.sh): a
 * timeout-after-write append + recovery → the real row is marked SUPERSEDED and a duplicate is appended; the
 * writeback then counts the post missingFromSheet forever (never settles, never PUBLISHED, frozen forever).
 */
import { describe, it, expect } from "vitest";
import {
  HANDOFF_SHEET_HEADER_ROW,
  handoffSheetRowKey,
  readHandoffRowIdentity,
  utcToEtCells,
  etCellsToUtc,
} from "@/lib/sheets/handoff-writer";

function roundTrip(at: Date): string | null {
  const cells = utcToEtCells(at);
  const back = etCellsToUtc(cells.postDate, cells.postTimeEt);
  return back ? handoffSheetRowKey("post-1", back) : null;
}

/**
 * A sheet row exactly as `buildAppendValues` writes one — `post_date` /
 * `post_time_et` for the human, `slot_utc` for the code — so a test reads the
 * identity back through the SAME function the sweeps do.
 */
function sheetRow(postId: string, at: Date, opts: { legacy?: boolean } = {}): string[] {
  const { postDate, postTimeEt } = utcToEtCells(at);
  const values: Record<string, string> = {
    post_id: postId,
    post_date: postDate,
    post_time_et: postTimeEt,
    // A row appended before 2026-09-05 has no slot cell at all.
    slot_utc: opts.legacy ? "" : at.toISOString(),
  };
  return HANDOFF_SHEET_HEADER_ROW.map((name) => values[name] ?? "");
}

/** The key a sweep rebuilds from a row it reads back out of the sheet. */
function keyOfRow(row: readonly string[]): string | null {
  const id = readHandoffRowIdentity(row);
  return id ? handoffSheetRowKey(id.postId, id.scheduledAt) : null;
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

/**
 * ═══ MOVED 2026-09-05, AND WHY ═════════════════════════════════════════════
 * This block used to assert that `utcToEtCells` -> `etCellsToUtc` was
 * injective across the fall-back hour. It is NOT, it CANNOT BE, and asking for
 * it was asking for the impossible: `utcToEtCells(05:30Z)` and
 * `utcToEtCells(06:30Z)` on 2026-11-01 both produce EXACTLY `2026-11-01` /
 * `01:30` — two characters that occur twice a year and carry no offset — so no
 * reader of those two cells can ever tell the two instants apart. (The
 * companion assertion in `sheet-identity-key.test.ts` pins that sameness
 * directly, which is what makes the old demand self-contradictory.)
 *
 * THE RULING IT MOVES TO is the one the fix implements: THE ET CELLS ARE NOT
 * THE IDENTITY. They are what a human reads. The identity is `post_id` +
 * `slot_utc` (column AD), an exact UTC instant Ripple writes and only Ripple
 * reads — so two posts an hour apart inside the fall-back hour are two rows
 * with two identities, and each settles against its own.
 *
 * The first `it` below is the original finding, restated against the row
 * instead of against two cells that cannot answer it. The second keeps the
 * ORIGINAL, impossible round trip as a live demonstration of exactly why the
 * column had to exist.
 */
describe("boosted-rail-09: the fall-back hour must not collapse two posts onto one identity", () => {
  const edt = new Date("2026-11-01T05:30:00.000Z"); // 01:30 EDT
  const est = new Date("2026-11-01T06:30:00.000Z"); // 01:30 EST, one hour later

  it("each of the two 01:30s round-trips through its OWN row, and they differ", () => {
    // Written and read exactly as the sweeps do it.
    expect(keyOfRow(sheetRow("post-1", edt))).toBe(handoffSheetRowKey("post-1", edt));
    expect(keyOfRow(sheetRow("post-1", est))).toBe(handoffSheetRowKey("post-1", est));
    expect(keyOfRow(sheetRow("post-1", edt))).not.toBe(keyOfRow(sheetRow("post-1", est)));
  });

  it("and the ET cells alone still cannot tell them apart — which is why AD exists", () => {
    expect(utcToEtCells(edt)).toEqual(utcToEtCells(est));
    expect(roundTrip(edt)).toBe(roundTrip(est));
  });

  it("a LEGACY row (no slot_utc) still round-trips at the minute, seconds included", () => {
    // The pre-fix rows already in the owner's sheet have only the ET pair.
    // They must keep matching for everything except the fall-back hour, or the
    // fix would strand exactly the rows it set out to rescue.
    const withSeconds = new Date("2026-09-05T19:55:15.762Z");
    expect(keyOfRow(sheetRow("post-1", withSeconds, { legacy: true }))).toBe(
      handoffSheetRowKey("post-1", withSeconds),
    );
  });
});
