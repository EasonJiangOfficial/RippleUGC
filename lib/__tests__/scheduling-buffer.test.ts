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
  BOOSTED_MIN_LEAD_MS,
  BOOSTED_MIN_LEAD_MINUTES,
  leadTimeRefusal,
  scheduleLeadTime,
} from "@/lib/scheduling/lead-time";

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

  it("⛔ approval does not shrink it either", () => {
    expect(scheduleLeadTime({ boosted: true, needsApproval: true }).ms).toBe(
      BOOSTED_MIN_LEAD_MS,
    );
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
    expect(msg).toContain("2026-08-31T15:00:00.000Z"); // now + 3h, to the instant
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
