/**
 * Tests for the scheduling buffer enforced by POST /api/posts and
 * PATCH /api/posts/[id].
 *
 * The brand-approval system was removed, so there is no longer a 5-minute
 * "reviewer" buffer. The remaining rules:
 *   - POST create: 5 min only when pre-post warmup will run, else 30 sec
 *     (or 10 sec with Post Now). The warmup-driven buffer is covered in
 *     warmup-buffer.test.ts; this file pins the simple PATCH + near-instant
 *     behaviour.
 *   - PATCH: 30 sec normally, 10 sec when `postNow` is set. No status-based
 *     5-minute buffer anymore.
 */
import { describe, it, expect } from "vitest";

import {
  APPROVAL_DEADLINE_LEAD_MS,
  BOOSTED_HELD_MIN_LEAD_CODE,
  BOOSTED_MIN_LEAD_MS,
  BOOSTED_MIN_LEAD_MINUTES,
  HELD_BOOSTED_MIN_LEAD_MINUTES,
  HELD_BOOSTED_MIN_LEAD_MS,
  HELD_BOOSTED_SAFETY_MARGIN_MS,
  SWELLO_MAX_JITTER_MS,
  heldBoostedLeadRefusal,
  leadTimeRefusal,
  scheduleLeadTime,
} from "@/lib/scheduling/lead-time";
import { swelloApprovalDeadline } from "@/lib/swello/approval-deadline";

/**
 * ⚠️ NO LONGER A MIRROR (2026-08-31). This file used to RE-IMPLEMENT the
 * routes' buffer ladder, which meant it agreed with itself and could not catch
 * the routes drifting away from it. Both routes now call
 * {@link scheduleLeadTime}, and so does this — a change to the ladder is a
 * change to the thing under test.
 */
function getPatchBufferMs(postNow: boolean): number {
  return scheduleLeadTime({ boosted: false, postNow }).ms;
}

function isScheduleAllowed(
  scheduledAtMs: number,
  bufferMs: number,
  nowMs: number = Date.now(),
): boolean {
  return scheduledAtMs - nowMs >= bufferMs;
}

describe("PATCH /api/posts/[id] — buffer (approval removed)", () => {
  it("default reschedule requires a 30-second buffer", () => {
    expect(getPatchBufferMs(false)).toBe(30 * 1000);
  });

  it("Post Now drops the buffer to 10 seconds", () => {
    expect(getPatchBufferMs(true)).toBe(10 * 1000);
  });

  it("accepts 1-min-ahead reschedule (default buffer)", () => {
    const now = Date.now();
    expect(isScheduleAllowed(now + 60_000, getPatchBufferMs(false), now)).toBe(
      true,
    );
  });

  it("accepts 30-sec-ahead reschedule (default buffer)", () => {
    const now = Date.now();
    expect(isScheduleAllowed(now + 30_000, getPatchBufferMs(false), now)).toBe(
      true,
    );
  });

  it("rejects 29-sec-ahead reschedule (default buffer)", () => {
    const now = Date.now();
    expect(isScheduleAllowed(now + 29_000, getPatchBufferMs(false), now)).toBe(
      false,
    );
  });

  it("accepts 10-sec-ahead reschedule with Post Now", () => {
    const now = Date.now();
    expect(isScheduleAllowed(now + 10_000, getPatchBufferMs(true), now)).toBe(
      true,
    );
  });

  it("rejects scheduling exactly now regardless of Post Now", () => {
    const now = Date.now();
    expect(isScheduleAllowed(now, getPatchBufferMs(false), now)).toBe(false);
    expect(isScheduleAllowed(now, getPatchBufferMs(true), now)).toBe(false);
  });

  it("rejects scheduling in the past regardless of Post Now", () => {
    const now = Date.now();
    const past = now - 60_000;
    expect(isScheduleAllowed(past, getPatchBufferMs(false), now)).toBe(false);
    expect(isScheduleAllowed(past, getPatchBufferMs(true), now)).toBe(false);
  });
});

describe("Buffer error message format", () => {
  function getBufferLabel(bufferMs: number): string {
    return bufferMs <= 10 * 1000 ? "10 seconds" : "30 seconds";
  }

  it("returns '30 seconds' for the default buffer", () => {
    expect(getBufferLabel(getPatchBufferMs(false))).toBe("30 seconds");
  });

  it("returns '10 seconds' for the Post Now buffer", () => {
    expect(getBufferLabel(getPatchBufferMs(true))).toBe("10 seconds");
  });
});

/**
 * ═══ THE BOOSTED RAIL'S 3-HOUR MINIMUM (owner ruling, 2026-08-31) ══════════
 * *"for boosted posting the scheduled posting time has to be 3 hours ahead of
 * current time"* … *"minimum"*.
 *
 * A boosted post is not published by Ripple. It is written to the partner's
 * Google Sheet and a HUMAN posts it, so a post scheduled ten minutes out
 * cannot be serviced. These pin the rule at the one place the number lives.
 */
describe("boosted rail — 3-hour minimum lead time", () => {
  it("the constant is three hours, in both units", () => {
    expect(BOOSTED_MIN_LEAD_MS).toBe(3 * 60 * 60 * 1000);
    expect(BOOSTED_MIN_LEAD_MINUTES).toBe(180);
  });

  it("boosted asks for 3 hours where normal asks for 30 seconds", () => {
    expect(scheduleLeadTime({ boosted: true }).ms).toBe(BOOSTED_MIN_LEAD_MS);
    expect(scheduleLeadTime({ boosted: true }).label).toBe("3 hours");
    expect(scheduleLeadTime({ boosted: false }).ms).toBe(30 * 1000);
  });

  // "Post Now" on the boosted rail is not a fast path, it is a request nobody
  // can fulfil: there is no queue to pick it up, only a person who has not
  // been told yet. So boosted must beat postNow, not the other way round.
  it("⛔ Post Now does NOT shrink the boosted floor", () => {
    expect(scheduleLeadTime({ boosted: true, postNow: true }).ms).toBe(
      BOOSTED_MIN_LEAD_MS,
    );
  });

  // Approval GROWS it: a held Boosted post needs 4 hours (see below).
  it("⛔ approval does not shrink it either", () => {
    expect(scheduleLeadTime({ boosted: true, needsApproval: true }).ms).toBe(
      HELD_BOOSTED_MIN_LEAD_MS,
    );
    expect(HELD_BOOSTED_MIN_LEAD_MS).toBeGreaterThan(BOOSTED_MIN_LEAD_MS);
  });

  it("accepts exactly 3 hours out, refuses one minute inside it", () => {
    const now = Date.now();
    const lead = scheduleLeadTime({ boosted: true });
    expect(isScheduleAllowed(now + BOOSTED_MIN_LEAD_MS, lead.ms, now)).toBe(true);
    expect(
      isScheduleAllowed(now + BOOSTED_MIN_LEAD_MS - 60_000, lead.ms, now),
    ).toBe(false);
    // The time a creator would plausibly pick on the normal rail.
    expect(isScheduleAllowed(now + 30 * 60_000, lead.ms, now)).toBe(false);
  });

  // ⚠️ THE TOGGLE-FLIP CASE. A creator picks a time 30 minutes out while the
  // rail says NORMAL, then flips the toggle to BOOSTED. The same instant must
  // stop being acceptable — the rule is re-evaluated against the NEW rail, not
  // carried over from the rail the post is leaving.
  it("a time that passes on NORMAL fails once the rail flips to BOOSTED", () => {
    const now = Date.now();
    const picked = now + 30 * 60_000; // 30 minutes out
    expect(
      isScheduleAllowed(picked, scheduleLeadTime({ boosted: false }).ms, now),
    ).toBe(true);
    expect(
      isScheduleAllowed(picked, scheduleLeadTime({ boosted: true }).ms, now),
    ).toBe(false);
  });

  it("a time 4 hours out survives the flip in both directions", () => {
    const now = Date.now();
    const picked = now + 4 * 60 * 60 * 1000;
    expect(
      isScheduleAllowed(picked, scheduleLeadTime({ boosted: false }).ms, now),
    ).toBe(true);
    expect(
      isScheduleAllowed(picked, scheduleLeadTime({ boosted: true }).ms, now),
    ).toBe(true);
  });

  // The refusal has to say what to DO. A creator who is only told "no" has to
  // guess, and 3 hours is not a number anyone guesses.
  it("the refusal names the earliest valid time, not just the rule", () => {
    const now = Date.UTC(2026, 7, 31, 12, 0, 0);
    const msg = leadTimeRefusal(scheduleLeadTime({ boosted: true }), now);
    expect(msg).toContain("3 hours");
    // now + 3h, as Eastern wall time: the server has no zone, and creators
    // read this sentence, so never the raw UTC ISO instant (K20).
    expect(msg).toContain("Pick Aug 31, 11:00 AM ET or later.");
    expect(msg).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  // ⚠️ INSTANTS, NOT WALL-CLOCK STRINGS. The window is three real hours for a
  // creator in any zone, and across a DST boundary. Sydney's 2026 DST start
  // (2026-10-04 02:00 local → 03:00) moves the wall clock by an hour without
  // moving the instant; the floor must be unmoved by it.
  it("is three real hours across a DST jump, not three wall-clock hours", () => {
    const beforeDst = Date.UTC(2026, 9, 3, 15, 0, 0); // 2026-10-04 02:00 Sydney
    const lead = scheduleLeadTime({ boosted: true });
    expect(isScheduleAllowed(beforeDst + BOOSTED_MIN_LEAD_MS, lead.ms, beforeDst)).toBe(
      true,
    );
    // The wall clock reads 6 hours later in Sydney; the instant is 3, so it is
    // the instant that decides, and it decides YES either way.
    expect(
      isScheduleAllowed(beforeDst + BOOSTED_MIN_LEAD_MS - 1, lead.ms, beforeDst),
    ).toBe(false);
  });
});

/**
 * ⛳ A HELD BOOSTED POST NEEDS 4 HOURS (ruling 2026-10-17). Approval closes 3h
 * before the earliest posting time, and Swello may post up to 60 min early,
 * so a held save under 4h had its cutoff already passed: it was sent, charged,
 * then cancelled and refunded minutes later. The doors refuse it up front.
 */
describe("held Boosted post: 4-hour minimum lead time", () => {
  const now = Date.UTC(2026, 9, 17, 12, 0, 0);

  it("is the approval cutoff plus the jitter plus a 10-minute margin, in both units", () => {
    expect(HELD_BOOSTED_SAFETY_MARGIN_MS).toBe(10 * 60_000);
    expect(HELD_BOOSTED_MIN_LEAD_MS).toBe(APPROVAL_DEADLINE_LEAD_MS + SWELLO_MAX_JITTER_MS + HELD_BOOSTED_SAFETY_MARGIN_MS);
    expect(HELD_BOOSTED_MIN_LEAD_MS).toBe(4 * 60 * 60 * 1000 + 10 * 60_000);
    expect(HELD_BOOSTED_MIN_LEAD_MINUTES).toBe(250);
  });

  it("only a held Boosted post gets it: unheld Boosted keeps 3h, held normal keeps 5 min", () => {
    expect(scheduleLeadTime({ boosted: true, needsApproval: true })).toEqual({ ms: HELD_BOOSTED_MIN_LEAD_MS, label: "4 hours", heldBoosted: true });
    expect(scheduleLeadTime({ boosted: true, needsApproval: false }).ms).toBe(BOOSTED_MIN_LEAD_MS);
    expect(scheduleLeadTime({ boosted: false, needsApproval: true }).ms).toBe(5 * 60 * 1000);
    expect(scheduleLeadTime({ boosted: true, needsApproval: true, postNow: true }).ms).toBe(HELD_BOOSTED_MIN_LEAD_MS);
  });

  it("exact boundary: 4h10 accepted, 4h10 minus 1 ms refused, with an injected now", () => {
    expect(heldBoostedLeadRefusal(now + HELD_BOOSTED_MIN_LEAD_MS, now)).toBeNull();
    expect(heldBoostedLeadRefusal(now + HELD_BOOSTED_MIN_LEAD_MS + 1, now)).toBeNull();
    const refused = heldBoostedLeadRefusal(now + HELD_BOOSTED_MIN_LEAD_MS - 1, now);
    expect(refused).toEqual({
      // 16:10 UTC on 2026-10-17 is 12:10 PM EDT: the server names it in ET.
      // SPEC CHANGE 2026-10-22 (review UI-5): the plain sentence, never Boosted.
      error: "Posts must be scheduled at least 4 hours in the future. Pick Oct 17, 12:10 PM ET or later.",
      code: BOOSTED_HELD_MIN_LEAD_CODE,
      earliestAt: "2026-10-17T16:10:00.000Z",
    });
    // The cases the QA lane drives: 3h05 refused, 4h10 accepted, past refused.
    expect(heldBoostedLeadRefusal(now + 3 * 3_600_000 + 5 * 60_000, now)).not.toBeNull();
    // Exactly 4h (the old floor) is refused: full -60 jitter would put the cutoff at the save instant.
    expect(heldBoostedLeadRefusal(now + 4 * 3_600_000, now)).not.toBeNull();
    expect(heldBoostedLeadRefusal(now + 4 * 3_600_000 + 5 * 60_000, now)).not.toBeNull();
    expect(heldBoostedLeadRefusal(now + 4 * 3_600_000 + 10 * 60_000, now)).toBeNull();
    expect(heldBoostedLeadRefusal(now - 1, now)).not.toBeNull();
  });

  // SPEC CHANGE 2026-10-22 (owner 2026-10-21: "boosted posting no longer
  // exists"; review UI-5): the refusal is the one plain sentence, never Boosted.
  it("the copy names the rule and the earliest time, never Boosted or the posting partner", () => {
    const msg = leadTimeRefusal(scheduleLeadTime({ boosted: true, needsApproval: true }), now, () => "Sat 4:00 PM");
    expect(msg).toBe("Posts must be scheduled at least 4 hours in the future. Pick Sat 4:00 PM or later.");
    expect(msg).not.toMatch(/swello|boosted|partner/i);
  });

  it("at the floor the approval deadline of a never-sent post is still 10 minutes away", () => {
    // The door and the deadline agree, with margin: anything the door accepts
    // can still be approved for at least HELD_BOOSTED_SAFETY_MARGIN_MS.
    const atFloor = { scheduledAt: new Date(now + HELD_BOOSTED_MIN_LEAD_MS) };
    expect(swelloApprovalDeadline(atFloor, [])!.getTime()).toBe(now + HELD_BOOSTED_SAFETY_MARGIN_MS);
    const at4h = { scheduledAt: new Date(now + 4 * 3_600_000) };
    expect(swelloApprovalDeadline(at4h, [])!.getTime()).toBe(now);
  });
});
