/**
 * worker/__tests__/raw-footage-late-mint.test.ts — the LATE-MINT re-stamp
 * sweep wiring inside pollRawFolderForFootage (worker/index.ts).
 *
 * Bug (F1, PR #785 verifier finding): a script row dropped AFTER footage
 * arrived never got the footage-ready signal. Once the RAW cursor advances
 * past every file in the folder, filterNewRawFiles returns [] on every
 * subsequent poll, so the pre-existing newFiles-gated signalRawFootageArrived
 * call never fires again — a task minted afterwards by the periodic 5-min
 * sweep (footageReadyAt=null) stayed null PERMANENTLY even though footage
 * physically sits in RAW.
 *
 * Fix: pollRawFolderForFootage now calls restampFootageReadyForCreator on
 * EVERY tick whose RAW listing is non-empty, independent of newFiles/cursor.
 *
 * worker/index.ts has top-level side effects (it registers BullMQ Workers on
 * import), so — same pattern as drive-watch-archived-skip.test.ts and
 * drive-watch-targets.test.ts — this file mirrors the pure DECISION logic of
 * pollRawFolderForFootage rather than importing the module. The mirror uses
 * the REAL (imported) filterNewRawFiles so the cursor semantics can never
 * silently drift from production; the actual stamp/notify SIDE EFFECTS of
 * restampFootageReadyForCreator are covered directly, against real production
 * code, in lib/editor/__tests__/raw-footage-signal.test.ts.
 */
import { describe, it, expect } from "vitest";
import { filterNewRawFiles, type RawDriveFileMeta } from "@/lib/editor/raw-footage-signal";

interface PollDecision {
  /** Did the tick reach the "restamp unstamped live tasks" call? */
  ranRestampSweep: boolean;
  /** Did the tick reach the original mint/stamp/notify/orphan signal call? */
  ranFirstArrivalSignal: boolean;
  /** Did the tick advance DriveWatchFolder.rawCursorAt? */
  cursorAdvanced: boolean;
}

interface PollArgs {
  /** null models "not Ultra, or RAW unset/aliases main/READY" (resolveRawPollFolderId). */
  rawFolderId: string | null;
  rawFiles: RawDriveFileMeta[];
  cursor: Date | null;
}

/**
 * Pure mirror of the guard sequence inside pollRawFolderForFootage
 * (worker/index.ts, ~:3697-3792) AFTER the Drive listing has been collected:
 *
 *   1. !rawFolderId (non-Ultra / RAW unset/aliased) → skip everything.
 *   2. rawFiles.length === 0 (empty inbox) → skip everything.
 *   3. Otherwise: ALWAYS run the re-stamp sweep (the F1 fix — ground truth is
 *      the current listing, not the cursor).
 *   4. filterNewRawFiles(rawFiles, cursor).length === 0 (all already seen) →
 *      stop here; no first-arrival signal, no cursor advance.
 *   5. Otherwise: run the original first-arrival signal AND advance the cursor
 *      (unchanged from pre-fix behavior).
 */
function decidePollActions(args: PollArgs): PollDecision {
  if (!args.rawFolderId) {
    return { ranRestampSweep: false, ranFirstArrivalSignal: false, cursorAdvanced: false };
  }
  if (args.rawFiles.length === 0) {
    return { ranRestampSweep: false, ranFirstArrivalSignal: false, cursorAdvanced: false };
  }

  const newFiles = filterNewRawFiles(args.rawFiles, args.cursor);
  if (newFiles.length === 0) {
    return { ranRestampSweep: true, ranFirstArrivalSignal: false, cursorAdvanced: false };
  }

  return { ranRestampSweep: true, ranFirstArrivalSignal: true, cursorAdvanced: true };
}

const FILE_A: RawDriveFileMeta = { id: "a", createdTime: "2026-07-01T00:00:00.000Z" };

describe("pollRawFolderForFootage — late-mint re-stamp sweep decision", () => {
  it("AC1: late-dropped row — cursor already past all files, listing NON-EMPTY → restamp sweep runs, first-arrival signal does NOT, cursor unchanged", () => {
    const cursor = new Date("2026-07-05T00:00:00.000Z"); // past FILE_A's createdTime
    const decision = decidePollActions({ rawFolderId: "raw-1", rawFiles: [FILE_A], cursor });

    expect(decision).toEqual({
      ranRestampSweep: true,
      ranFirstArrivalSignal: false,
      cursorAdvanced: false,
    });
  });

  it("AC3: EMPTY listing → restamp sweep does NOT run (no false badge on an emptied folder)", () => {
    const decision = decidePollActions({ rawFolderId: "raw-1", rawFiles: [], cursor: null });

    expect(decision).toEqual({
      ranRestampSweep: false,
      ranFirstArrivalSignal: false,
      cursorAdvanced: false,
    });
  });

  it("AC4: non-Ultra creator (rawFolderId resolves to null) → the new path never runs, regardless of a non-empty listing", () => {
    const decision = decidePollActions({ rawFolderId: null, rawFiles: [FILE_A], cursor: null });

    expect(decision).toEqual({
      ranRestampSweep: false,
      ranFirstArrivalSignal: false,
      cursorAdvanced: false,
    });
  });

  it("AC5: first-arrival tick (newFiles>0) — BOTH the restamp sweep and the original signal run, cursor advances (unchanged pre-fix behavior)", () => {
    const decision = decidePollActions({ rawFolderId: "raw-1", rawFiles: [FILE_A], cursor: null });

    expect(decision).toEqual({
      ranRestampSweep: true,
      ranFirstArrivalSignal: true,
      cursorAdvanced: true,
    });
  });

  it("a repeated tick with the SAME non-empty listing (cursor now caught up) → restamp sweep still runs every time, signal does not", () => {
    // First tick: cursor null → first-arrival fires, cursor would advance to
    // FILE_A's createdTime. Second tick: cursor now at that high-water mark.
    const cursorAfterFirstTick = new Date(FILE_A.createdTime!);
    const decision = decidePollActions({
      rawFolderId: "raw-1",
      rawFiles: [FILE_A],
      cursor: cursorAfterFirstTick,
    });

    expect(decision).toEqual({
      ranRestampSweep: true,
      ranFirstArrivalSignal: false,
      cursorAdvanced: false,
    });
  });
});
