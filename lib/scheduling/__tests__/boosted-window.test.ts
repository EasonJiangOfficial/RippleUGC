import { describe, expect, it } from "vitest";
import {
  LAST_KNOWN_BOOSTED_LIMITS as L,
  findBoostedSlotProblem,
  inBoostedPostingWindow,
  nextBoostedSlot,
  nextBoostedWindowOpen,
} from "../boosted-window";

const at = (iso: string) => Date.parse(iso);
const H = 60 * 60 * 1000;

describe("posting window in America/New_York", () => {
  it("open edge is inclusive, close edge exclusive (EDT, UTC-4)", () => {
    expect(inBoostedPostingWindow(at("2026-10-05T11:59:00Z"), L)).toBe(false); // 07:59 ET
    expect(inBoostedPostingWindow(at("2026-10-05T12:00:00Z"), L)).toBe(true); // 08:00 ET
    expect(inBoostedPostingWindow(at("2026-10-06T05:59:00Z"), L)).toBe(true); // 01:59 ET
    expect(inBoostedPostingWindow(at("2026-10-06T06:00:00Z"), L)).toBe(false); // 02:00 ET
  });

  it("wraps past midnight: 23:30 and 00:30 ET are inside", () => {
    expect(inBoostedPostingWindow(at("2026-10-06T03:30:00Z"), L)).toBe(true); // 23:30 ET
    expect(inBoostedPostingWindow(at("2026-10-06T04:30:00Z"), L)).toBe(true); // 00:30 ET next day
  });

  it("the incident slot (10:16Z = 06:16 EDT) is outside, next open is 08:00 ET the same day", () => {
    const ms = at("2026-10-04T10:16:00Z");
    expect(inBoostedPostingWindow(ms, L)).toBe(false);
    expect(new Date(nextBoostedWindowOpen(ms, L)).toISOString()).toBe("2026-10-04T12:00:00.000Z");
  });

  it("EST (winter, UTC-5) edges", () => {
    expect(inBoostedPostingWindow(at("2026-01-15T12:59:00Z"), L)).toBe(false); // 07:59 EST
    expect(inBoostedPostingWindow(at("2026-01-15T13:00:00Z"), L)).toBe(true); // 08:00 EST
    expect(inBoostedPostingWindow(at("2026-01-16T06:59:00Z"), L)).toBe(true); // 01:59 EST
    expect(inBoostedPostingWindow(at("2026-01-16T07:00:00Z"), L)).toBe(false); // 02:00 EST
    expect(new Date(nextBoostedWindowOpen(at("2026-01-16T07:00:00Z"), L)).toISOString()).toBe("2026-01-16T13:00:00.000Z");
  });

  it("spring forward (2026-03-08): 01:59 EST is in, the next minute is 03:00 EDT and out; opens 08:00 EDT", () => {
    expect(inBoostedPostingWindow(at("2026-03-08T06:59:00Z"), L)).toBe(true); // 01:59 EST
    expect(inBoostedPostingWindow(at("2026-03-08T07:00:00Z"), L)).toBe(false); // 03:00 EDT
    expect(new Date(nextBoostedWindowOpen(at("2026-03-08T07:00:00Z"), L)).toISOString()).toBe("2026-03-08T12:00:00.000Z");
  });

  it("fall back (2026-11-01): both 01:30s are in, 02:00 EST is out; opens 08:00 EST", () => {
    expect(inBoostedPostingWindow(at("2026-11-01T05:30:00Z"), L)).toBe(true); // 01:30 EDT
    expect(inBoostedPostingWindow(at("2026-11-01T06:30:00Z"), L)).toBe(true); // 01:30 EST
    expect(inBoostedPostingWindow(at("2026-11-01T07:00:00Z"), L)).toBe(false); // 02:00 EST
    expect(new Date(nextBoostedWindowOpen(at("2026-11-01T07:00:00Z"), L)).toISOString()).toBe("2026-11-01T13:00:00.000Z");
  });

  it("a window that does not wrap moves to tomorrow after close", () => {
    const day = { ...L, windowOpen: "09:00", windowClose: "21:00" };
    expect(new Date(nextBoostedWindowOpen(at("2026-10-06T02:00:00Z"), day)).toISOString()).toBe("2026-10-06T13:00:00.000Z"); // 22:00 ET -> 09:00 ET
  });
});

describe("spacing and the next free slot", () => {
  const now = at("2026-10-03T12:00:00Z");
  const earliestMs = now + 3 * H;
  const sibling = { at: at("2026-10-04T16:16:00Z"), handle: "ripple.creator" }; // 12:16 ET

  it("refuses a slot 2 h from a sibling and names the handle and the next free slot", () => {
    const problem = findBoostedSlotProblem({ at: at("2026-10-04T14:16:00Z"), now, earliestMs, limits: L, siblings: [sibling] });
    expect(problem?.code).toBe("BOOSTED_POSTS_TOO_CLOSE");
    expect(problem?.message).toBe("Boosted posts on @ripple.creator need 6 hours between them. The next free slot is Sun, Oct 4, 6:16 PM ET.");
    expect(problem?.nextAllowedAt).toBe("2026-10-04T22:16:00.000Z");
  });

  it("accepts exactly 6 h apart", () => {
    expect(findBoostedSlotProblem({ at: sibling.at + 6 * H, now, earliestMs, limits: L, siblings: [sibling] })).toBeNull();
    const evening = { at: sibling.at + 6 * H, handle: "ripple.creator" }; // 18:16 ET
    expect(findBoostedSlotProblem({ at: evening.at - 6 * H, now, earliestMs, limits: L, siblings: [evening] })).toBeNull();
    expect(findBoostedSlotProblem({ at: evening.at - 6 * H + 60_000, now, earliestMs, limits: L, siblings: [evening] })?.code).toBe("BOOSTED_POSTS_TOO_CLOSE");
  });

  it("the incident: outside the window wins and the suggestion clears the sibling too", () => {
    const problem = findBoostedSlotProblem({ at: at("2026-10-04T10:16:00Z"), now, earliestMs, limits: L, siblings: [sibling] });
    expect(problem?.code).toBe("BOOSTED_OUTSIDE_POSTING_WINDOW");
    expect(problem?.message).toMatch(/^Boosted posts go out between 8 AM and 2 AM Eastern\. The earliest slot is /);
    // 08:00 ET clashes with 12:16 ET; 18:16 ET is clear.
    expect(problem?.nextAllowedAt).toBe("2026-10-04T22:16:00.000Z");
  });

  it("a suggestion pushed past close rolls to the next window opening", () => {
    const late = { at: at("2026-10-05T03:00:00Z"), handle: "x" }; // 23:00 ET
    const next = nextBoostedSlot(at("2026-10-05T02:00:00Z"), L, [late]); // 22:00 ET clashes
    expect(new Date(next).toISOString()).toBe("2026-10-05T12:00:00.000Z"); // 05:00 ET out -> 08:00 ET
  });

  it("refuses beyond max_days_out", () => {
    const problem = findBoostedSlotProblem({ at: now + 121 * 24 * H, now, earliestMs, limits: L, siblings: [] });
    expect(problem?.code).toBe("BOOSTED_TOO_FAR_OUT");
  });

  it("no siblings and inside the window is clear", () => {
    expect(findBoostedSlotProblem({ at: at("2026-10-04T16:16:00Z"), now, earliestMs, limits: L, siblings: [] })).toBeNull();
  });
});
