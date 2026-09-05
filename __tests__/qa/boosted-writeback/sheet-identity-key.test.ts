/**
 * boosted-writeback-01 / -02 — THE SHEET ROW IDENTITY IS NOT A ROUND TRIP.
 *
 * `handoffSheetRowKey(postId, scheduledAt)` hashes the RAW `Date` on the write
 * side (lib/sheets/handoff-writer.ts:490-496) but the sweeps rebuild the key
 * from the sheet's MINUTE-granular ET cells (`readRowIdentity` :538-550 via
 * `utcToEtCells` :357 / `etCellsToUtc` :387). Two consequences, both reproduced
 * against the lane (scratchpad/qa-hunt/boosted-writeback/02-seconds.mts):
 *
 *   -01  any `scheduledAt` with non-zero seconds (POST /api/posts accepts a full
 *        ISO string and stores it unrounded — app/api/posts/route.ts:121, :325)
 *        produces a row whose key the writeback can never re-derive: the post is
 *        `missingFromSheet` forever, staff's post_link is never read, nothing is
 *        minted, the creator is never told.
 *   -02  the America/New_York fall-back hour maps two instants onto one ET wall
 *        minute; `etCellsToUtc` resolves it to the EARLIER one, so the later
 *        post can never settle.
 *
 * The control case (whole-minute, unambiguous) passes, which shows the harness
 * is sound and the two red cases are the defect.
 */
import { describe, expect, it } from "vitest";
import {
  HANDOFF_SHEET_HEADER_ROW,
  etCellsToUtc,
  handoffSheetRowKey,
  readHandoffRowIdentity,
  utcToEtCells,
} from "@/lib/sheets/handoff-writer";

/**
 * What the sweeps rebuild from a row THE WRITER PRODUCED — the whole row, read
 * back through the one function both sweeps go through, not a local copy of
 * two of its cells.
 */
function keyAsTheSweepsRebuildIt(postId: string, scheduledAt: Date): string | null {
  const { postDate, postTimeEt } = utcToEtCells(scheduledAt);
  const values: Record<string, string> = {
    post_id: postId,
    post_date: postDate,
    post_time_et: postTimeEt,
    slot_utc: scheduledAt.toISOString(),
  };
  const row = HANDOFF_SHEET_HEADER_ROW.map((name) => values[name] ?? "");
  const identity = readHandoffRowIdentity(row);
  return identity ? handoffSheetRowKey(identity.postId, identity.scheduledAt) : null;
}

/** The pre-2026-09-05 row: the ET pair and nothing else. */
function keyOfLegacyRow(postId: string, scheduledAt: Date): string | null {
  const { postDate, postTimeEt } = utcToEtCells(scheduledAt);
  const instant = etCellsToUtc(postDate, postTimeEt);
  return instant ? handoffSheetRowKey(postId, instant.toISOString()) : null;
}

describe("boosted-writeback: the (post_id, scheduled-for) identity round trip", () => {
  it("control — a whole-minute EDT instant survives the round trip", () => {
    const at = new Date("2026-09-05T15:37:00.000Z");
    expect(keyAsTheSweepsRebuildIt("post-ctl", at)).toBe(handoffSheetRowKey("post-ctl", at));
  });

  it("boosted-writeback-01 — a scheduledAt with seconds produces a key the sweeps can never rebuild", () => {
    // Exactly the row created in the lane by POST /api/posts with
    // scheduledAt "2026-09-05T15:37:30Z" (post cmtob5tnh0007s5wly7x1ts1t).
    const at = new Date("2026-09-05T15:37:30.000Z");
    const written = handoffSheetRowKey("post-30s", at);
    const readBack = keyAsTheSweepsRebuildIt("post-30s", at);
    // INVARIANT: the key written is the key read. It is not — the seconds are
    // lost in the sheet, so the writeback reports missingFromSheet forever.
    expect(readBack).toBe(written);
    // …and a LEGACY row, which has only the minute-granular ET pair, matches
    // too: the key is truncated to the minute on BOTH sides, so the rows
    // already in the owner's sheet heal without a backfill.
    expect(keyOfLegacyRow("post-30s", at)).toBe(written);
  });

  /**
   * ═══ MOVED 2026-09-05 ════════════════════════════════════════════════════
   * The original assertion asked the two ET cells to distinguish two instants
   * they are DEFINED to render identically — the first two lines of this test
   * pin that sameness, so demanding injectivity from a function of those two
   * strings alone was self-contradictory. The RULING it moves to is what the
   * fix ships: the identity is `post_id` + `slot_utc` (column AD, the exact
   * UTC instant), the ET pair is display, and each of the two 01:30s therefore
   * has its own row identity and settles against its own row.
   */
  it("boosted-writeback-02 — DST fall-back: the two 01:30s are two row identities", () => {
    const first = new Date("2026-11-01T05:30:00.000Z"); // 01:30 EDT
    const second = new Date("2026-11-01T06:30:00.000Z"); // 01:30 EST, one hour later
    // Unchanged, and the reason the old demand was impossible: staff see the
    // same two characters for both.
    expect(utcToEtCells(first)).toEqual({ postDate: "2026-11-01", postTimeEt: "01:30" });
    expect(utcToEtCells(second)).toEqual({ postDate: "2026-11-01", postTimeEt: "01:30" });
    const k1 = keyAsTheSweepsRebuildIt("post-a", first);
    const k2 = keyAsTheSweepsRebuildIt("post-a", second);
    // INVARIANT: two distinct instants for one post are two distinct rows, and
    // each rebuilds to ITS OWN written key.
    expect(k1).toBe(handoffSheetRowKey("post-a", first));
    expect(k2).toBe(handoffSheetRowKey("post-a", second));
    expect(k2).not.toBe(k1);
    // The pre-fix rows are the ones that still cannot be told apart — recorded
    // here so the limit of the fix is written down rather than assumed away.
    // Such a row is superseded and re-appended WITH a slot cell by the next
    // sweep, which is how the sheet heals itself.
    expect(keyOfLegacyRow("post-a", second)).toBe(keyOfLegacyRow("post-a", first));
  });
});
