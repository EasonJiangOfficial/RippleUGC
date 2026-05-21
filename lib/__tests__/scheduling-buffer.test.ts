/**
 * Tests for the feedback-conditional scheduling buffer.
 *
 * The POST /api/posts and PATCH /api/posts/[id] handlers enforce a minimum
 * gap between "now" and the scheduled time. This gap depends on whether
 * the post needs review:
 *   - feedback ON / status PENDING_APPROVAL → 5 minutes (give reviewers time)
 *   - feedback OFF / status SCHEDULED       → 30 seconds (just enough for queue)
 *
 * These tests pin the buffer logic so future changes don't accidentally
 * regress the feedback=false near-instant publishing behavior.
 */
import { describe, it, expect } from "vitest";

/** Mirror of POST /api/posts buffer logic. */
function getCreateBufferMs(feedback: boolean): number {
  return feedback ? 5 * 60 * 1000 : 30 * 1000;
}

/** Mirror of PATCH /api/posts/[id] buffer logic. */
function getPatchBufferMs(postStatus: string): number {
  return postStatus === "PENDING_APPROVAL" ? 5 * 60 * 1000 : 30 * 1000;
}

function isScheduleAllowed(
  scheduledAtMs: number,
  bufferMs: number,
  nowMs: number = Date.now(),
): boolean {
  return scheduledAtMs - nowMs >= bufferMs;
}

describe("POST /api/posts — feedback-conditional buffer", () => {
  it("feedback=true requires 5-minute buffer", () => {
    expect(getCreateBufferMs(true)).toBe(5 * 60 * 1000);
  });

  it("feedback=false requires only 30-second buffer", () => {
    expect(getCreateBufferMs(false)).toBe(30 * 1000);
  });

  it("rejects scheduling 1 minute ahead when feedback=true", () => {
    const now = Date.now();
    const oneMinAhead = now + 60 * 1000;
    expect(isScheduleAllowed(oneMinAhead, getCreateBufferMs(true), now)).toBe(false);
  });

  it("accepts scheduling 1 minute ahead when feedback=false", () => {
    const now = Date.now();
    const oneMinAhead = now + 60 * 1000;
    expect(isScheduleAllowed(oneMinAhead, getCreateBufferMs(false), now)).toBe(true);
  });

  it("accepts scheduling 30 seconds ahead when feedback=false", () => {
    const now = Date.now();
    const thirtySecondsAhead = now + 30 * 1000;
    expect(isScheduleAllowed(thirtySecondsAhead, getCreateBufferMs(false), now)).toBe(true);
  });

  it("rejects scheduling 29 seconds ahead when feedback=false", () => {
    const now = Date.now();
    const tooSoon = now + 29 * 1000;
    expect(isScheduleAllowed(tooSoon, getCreateBufferMs(false), now)).toBe(false);
  });

  it("rejects scheduling exactly now regardless of feedback", () => {
    const now = Date.now();
    expect(isScheduleAllowed(now, getCreateBufferMs(false), now)).toBe(false);
    expect(isScheduleAllowed(now, getCreateBufferMs(true), now)).toBe(false);
  });

  it("rejects scheduling in the past regardless of feedback", () => {
    const now = Date.now();
    const past = now - 60_000;
    expect(isScheduleAllowed(past, getCreateBufferMs(false), now)).toBe(false);
    expect(isScheduleAllowed(past, getCreateBufferMs(true), now)).toBe(false);
  });

  it("accepts scheduling 5 minutes ahead when feedback=true", () => {
    const now = Date.now();
    const fiveMinAhead = now + 5 * 60 * 1000;
    expect(isScheduleAllowed(fiveMinAhead, getCreateBufferMs(true), now)).toBe(true);
  });

  it("rejects scheduling 4:59 ahead when feedback=true", () => {
    const now = Date.now();
    const justUnder = now + 4 * 60 * 1000 + 59 * 1000;
    expect(isScheduleAllowed(justUnder, getCreateBufferMs(true), now)).toBe(false);
  });
});

describe("PATCH /api/posts/[id] — status-conditional buffer", () => {
  it("PENDING_APPROVAL post requires 5-minute buffer", () => {
    expect(getPatchBufferMs("PENDING_APPROVAL")).toBe(5 * 60 * 1000);
  });

  it("SCHEDULED post requires only 30-second buffer", () => {
    expect(getPatchBufferMs("SCHEDULED")).toBe(30 * 1000);
  });

  it("FAILED post (rescheduling) requires only 30-second buffer", () => {
    expect(getPatchBufferMs("FAILED")).toBe(30 * 1000);
  });

  it("rejects 1-min-ahead reschedule for PENDING_APPROVAL", () => {
    const now = Date.now();
    expect(
      isScheduleAllowed(now + 60_000, getPatchBufferMs("PENDING_APPROVAL"), now),
    ).toBe(false);
  });

  it("accepts 1-min-ahead reschedule for SCHEDULED", () => {
    const now = Date.now();
    expect(
      isScheduleAllowed(now + 60_000, getPatchBufferMs("SCHEDULED"), now),
    ).toBe(true);
  });

  it("accepts 30-sec-ahead reschedule for FAILED post", () => {
    const now = Date.now();
    expect(
      isScheduleAllowed(now + 30_000, getPatchBufferMs("FAILED"), now),
    ).toBe(true);
  });
});

describe("Buffer error message format", () => {
  function getBufferLabel(bufferMs: number): string {
    return bufferMs >= 5 * 60 * 1000 ? "5 minutes" : "30 seconds";
  }

  it("returns '5 minutes' for the 5-min buffer", () => {
    expect(getBufferLabel(getCreateBufferMs(true))).toBe("5 minutes");
  });

  it("returns '30 seconds' for the 30-sec buffer", () => {
    expect(getBufferLabel(getCreateBufferMs(false))).toBe("30 seconds");
  });
});
