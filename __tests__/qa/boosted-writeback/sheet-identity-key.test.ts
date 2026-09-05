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
  etCellsToUtc,
  handoffSheetRowKey,
  utcToEtCells,
} from "@/lib/sheets/handoff-writer";

/** What `readRowIdentity` does to a row the writer just produced. */
function keyAsTheSweepsRebuildIt(postId: string, scheduledAt: Date): string | null {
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
  });

  it("boosted-writeback-02 — DST fall-back: 05:30Z and 06:30Z on 2026-11-01 collapse to one key", () => {
    const first = new Date("2026-11-01T05:30:00.000Z"); // 01:30 EDT
    const second = new Date("2026-11-01T06:30:00.000Z"); // 01:30 EST, one hour later
    expect(utcToEtCells(first)).toEqual({ postDate: "2026-11-01", postTimeEt: "01:30" });
    expect(utcToEtCells(second)).toEqual({ postDate: "2026-11-01", postTimeEt: "01:30" });
    const k1 = keyAsTheSweepsRebuildIt("post-a", first);
    const k2 = keyAsTheSweepsRebuildIt("post-a", second);
    // INVARIANT: two distinct instants for one post are two distinct rows. They
    // are not — both rebuild to the EDT instant, so the 06:30Z post's own key
    // (`handoffSheetRowKey("post-a", second)`) is never found in the sheet.
    expect(k2).not.toBe(k1);
    expect(k2).toBe(handoffSheetRowKey("post-a", second));
  });
});
