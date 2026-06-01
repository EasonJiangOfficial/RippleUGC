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

/** Mirror of PATCH /api/posts/[id] buffer logic (post-approval-removal). */
function getPatchBufferMs(postNow: boolean): number {
  return postNow ? 10 * 1000 : 30 * 1000;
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
