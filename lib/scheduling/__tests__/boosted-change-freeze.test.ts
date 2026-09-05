/**
 * ⛔ THE LAST THREE HOURS OF A BOOSTED POST BELONG TO A HUMAN.
 *
 * Owner, 2026-08-15: *"if a creator is posting with boosted they should be able
 * to change the posting time 3 hours before, after it's within 3 hours they
 * can't cancel or switch to normal posting or change the posting time"*.
 *
 * A boosted post is published BY HAND by partner staff, off the staff Sheet, on
 * a real device. Inside the window a person may already have the account warmed
 * up and the video open. A change then either never reaches them or reaches them
 * mid-post.
 *
 * ═══ THE DST CASES ARE THE POINT OF THIS FILE ══════════════════════════════
 * The window is a DURATION between two instants, so it is computed with
 * `Date.getTime()` and no timezone participates. These tests exist to prove that
 * choice is the DST-correct one rather than a gap in it: they place a real
 * 2h59m/3h01m gap ACROSS both America/New_York transitions, where the WALL-CLOCK
 * distance and the REAL distance differ by an hour, and assert the freeze
 * follows real time. Wall-clock arithmetic passes the flat cases and fails
 * exactly these — which is the failure that would unfreeze a post a human is
 * already holding.
 */
import { describe, it, expect } from "vitest";
import {
  BOOSTED_CHANGE_FREEZE_MS,
  BOOSTED_FREEZE_GRACE_MS,
  boostedChangeFrozenFrom,
} from "@/lib/scheduling/destination";
import { UNBOOST_FROZEN_POST_GRACE_MS } from "@/lib/plan/boosted-campaign-billing";
import { utcToEtCells } from "@/lib/sheets/handoff-writer";

const MIN = 60 * 1000;
const boosted = (scheduledAt: Date | null) => ({ premiumRail: true, scheduledAt });
const normal = (scheduledAt: Date | null) => ({ premiumRail: false, scheduledAt });

/** `now` such that the post is `ms` away from going live. */
function nowAt(scheduledAt: Date, ms: number): Date {
  return new Date(scheduledAt.getTime() - ms);
}

describe("the window is three hours, named once", () => {
  it("is exactly 3 hours", () => {
    expect(BOOSTED_CHANGE_FREEZE_MS).toBe(3 * 60 * 60 * 1000);
  });
});

describe("the boundary is exact at the constant", () => {
  const live = new Date("2026-08-02T18:00:00.000Z");

  it("OPEN at exactly T-3h — the creator may still change it 3 hours before", () => {
    expect(
      boostedChangeFrozenFrom(boosted(live), nowAt(live, BOOSTED_CHANGE_FREEZE_MS)),
    ).toBeNull();
  });

  it("OPEN one millisecond earlier still", () => {
    expect(
      boostedChangeFrozenFrom(
        boosted(live),
        nowAt(live, BOOSTED_CHANGE_FREEZE_MS + 1),
      ),
    ).toBeNull();
  });

  it("FROZEN one millisecond inside the window", () => {
    expect(
      boostedChangeFrozenFrom(
        boosted(live),
        nowAt(live, BOOSTED_CHANGE_FREEZE_MS - 1),
      ),
    ).not.toBeNull();
  });

  it("reports WHEN the freeze began — exactly one window before go-live", () => {
    const frozenFrom = boostedChangeFrozenFrom(boosted(live), nowAt(live, 60 * MIN));
    expect(frozenFrom?.toISOString()).toBe("2026-08-02T15:00:00.000Z");
    expect(live.getTime() - frozenFrom!.getTime()).toBe(BOOSTED_CHANGE_FREEZE_MS);
  });
});

describe("⛔ NORMAL POSTS ARE NEVER FROZEN", () => {
  const live = new Date("2026-08-02T18:00:00.000Z");

  it("is open one minute before go-live — nobody is standing by", () => {
    expect(boostedChangeFrozenFrom(normal(live), nowAt(live, MIN))).toBeNull();
  });

  it("is open even after its time has passed", () => {
    expect(boostedChangeFrozenFrom(normal(live), nowAt(live, -60 * MIN))).toBeNull();
  });
});

describe("the edges that must not crash or silently allow", () => {
  const live = new Date("2026-08-02T18:00:00.000Z");

  it("a post ALREADY inside the window when this ships is frozen — no grandfathering", () => {
    // Same rule, no migration: the predicate reads the row, not a flag written
    // at some cut-over.
    expect(boostedChangeFrozenFrom(boosted(live), nowAt(live, 90 * MIN))).not.toBeNull();
  });

  it("a post whose time has PASSED but has not published is FROZEN, not open", () => {
    // Staff are overdue on that row and may be posting it right now. Negative
    // remaining time is inside the window by arithmetic — no special case.
    const frozenFrom = boostedChangeFrozenFrom(boosted(live), nowAt(live, -6 * 60 * MIN));
    expect(frozenFrom).not.toBeNull();
    expect(frozenFrom?.toISOString()).toBe("2026-08-02T15:00:00.000Z");
  });

  /**
   * ⛔ boosted-rail-03 / boosted-writeback-06 — AND THE WINDOW HAS A FLOOR.
   *
   * Owner, 2026-09-05: *"If the staff doesn't post, then unfreeze the thing and
   * allow them to reschedule. Obviously for 3 hours ahead of the relative time,
   * at least. That's the minimum. Any time after that works."*
   *
   * Before this, "negative remaining time is inside the window" had no lower
   * bound, so a SHEET_WRITTEN post staff never touched was frozen FOREVER: on
   * the QA lane a post 30 days past its slot answered 409 to cancel, reschedule,
   * un-boost and delete alike — copy naming a go-live time a month gone — while
   * its 0.5xN credits stayed charged with no path back. The freeze protects a
   * human mid-post; nobody is mid-post a day later.
   */
  it("a post a DAY past its slot is no longer frozen — the creator gets it back", () => {
    expect(
      boostedChangeFrozenFrom(boosted(live), nowAt(live, -25 * 60 * MIN)),
    ).toBeNull();
  });

  it("a post 30 DAYS past its slot is not frozen either", () => {
    expect(
      boostedChangeFrozenFrom(boosted(live), nowAt(live, -30 * 24 * 60 * MIN)),
    ).toBeNull();
  });

  it("the floor is exact: at the grace it is still frozen, one ms past it is not", () => {
    // Strictly GREATER, so `now == scheduledAt + grace` is still frozen — which
    // is what makes it agree with `findFrozenBoostedPost`'s prefilter, whose
    // `scheduledAt >= now - grace` INCLUDES that same instant.
    expect(
      boostedChangeFrozenFrom(boosted(live), nowAt(live, -BOOSTED_FREEZE_GRACE_MS)),
    ).not.toBeNull();
    expect(
      boostedChangeFrozenFrom(boosted(live), nowAt(live, -BOOSTED_FREEZE_GRACE_MS - 1)),
    ).toBeNull();
  });

  it("and it is ONE constant, not two: the un-boost grace IS this floor", () => {
    // The two rules answer the same question, and while they were two literals
    // they gave two answers: an admin could un-boost a campaign 25h past a slot
    // that its own creator still could not cancel, move or delete.
    expect(UNBOOST_FROZEN_POST_GRACE_MS).toBe(BOOSTED_FREEZE_GRACE_MS);
    expect(BOOSTED_FREEZE_GRACE_MS).toBe(24 * 60 * 60 * 1000);
  });

  it("a post with NO scheduled time is not frozen, and does not throw", () => {
    expect(boostedChangeFrozenFrom(boosted(null), new Date())).toBeNull();
    expect(boostedChangeFrozenFrom(normal(null), new Date())).toBeNull();
  });
});

/**
 * ═══ DST — WHERE WALL-CLOCK ARITHMETIC WOULD UNFREEZE A HELD POST ══════════
 *
 * America/New_York springs forward 2026-03-08 (EST → EDT, the wall clock jumps
 * 02:00 → 03:00) and falls back 2026-11-01 (EDT → EST, 02:00 → 01:00). Each
 * case below is a REAL 2h59m or 3h01m gap that straddles the transition, so its
 * WALL-CLOCK width is an hour off its real width. The freeze must follow the
 * real one.
 */
describe("DST — the window is real time, not wall-clock time", () => {
  it("SPRING FORWARD: a real 2h59m gap is FROZEN even though the clock says 3h59m", () => {
    // The transition instant is 07:00Z (02:00 EST becomes 03:00 EDT), so `now`
    // sits an hour BEFORE it and `live` an hour after.
    const live = new Date("2026-03-08T08:59:00.000Z");
    const now = new Date("2026-03-08T06:00:00.000Z");
    expect(live.getTime() - now.getTime()).toBe(3 * 60 * 60 * 1000 - MIN);

    // The WALL clock across this pair spans an extra hour...
    expect(utcToEtCells(now).postTimeEt).toBe("01:00");
    expect(utcToEtCells(live).postTimeEt).toBe("04:59");
    // ...so subtracting wall times gives 3h59m and would call this OPEN.
    // Real time says 2h59m, so it is FROZEN — and that is the answer that
    // protects the person holding the phone.
    expect(boostedChangeFrozenFrom(boosted(live), now)).not.toBeNull();
  });

  it("SPRING FORWARD: a real 3h01m gap is still OPEN", () => {
    const live = new Date("2026-03-08T09:01:00.000Z");
    const now = new Date("2026-03-08T06:00:00.000Z");
    expect(live.getTime() - now.getTime()).toBe(3 * 60 * 60 * 1000 + MIN);
    expect(boostedChangeFrozenFrom(boosted(live), now)).toBeNull();
  });

  it("FALL BACK: a real 3h01m gap is OPEN even though the clock says 2h01m", () => {
    // 05:00Z = 01:00 EDT; the clock then repeats 01:00 as EST.
    const live = new Date("2026-11-01T08:01:00.000Z");
    const now = new Date("2026-11-01T05:00:00.000Z");
    expect(live.getTime() - now.getTime()).toBe(3 * 60 * 60 * 1000 + MIN);

    // The WALL clock across this pair spans an hour LESS...
    expect(utcToEtCells(now).postTimeEt).toBe("01:00");
    expect(utcToEtCells(live).postTimeEt).toBe("03:01");
    // ...so subtracting wall times gives 2h01m and would freeze a post the
    // creator is still entitled to move. Real time says 3h01m: OPEN.
    expect(boostedChangeFrozenFrom(boosted(live), now)).toBeNull();
  });

  it("FALL BACK: a real 2h59m gap is FROZEN", () => {
    const live = new Date("2026-11-01T07:59:00.000Z");
    const now = new Date("2026-11-01T05:00:00.000Z");
    expect(live.getTime() - now.getTime()).toBe(3 * 60 * 60 * 1000 - MIN);
    expect(boostedChangeFrozenFrom(boosted(live), now)).not.toBeNull();
  });

  it("the window is the SAME NUMBER OF MILLISECONDS on both transition days", () => {
    // The property in one line: whatever the calendar does, the freeze opens
    // exactly one constant before go-live.
    for (const iso of [
      "2026-03-08T08:59:00.000Z",
      "2026-11-01T07:59:00.000Z",
      "2026-08-02T18:00:00.000Z",
    ]) {
      const live = new Date(iso);
      const frozenFrom = boostedChangeFrozenFrom(boosted(live), nowAt(live, MIN));
      expect(live.getTime() - frozenFrom!.getTime()).toBe(BOOSTED_CHANGE_FREEZE_MS);
    }
  });
});
