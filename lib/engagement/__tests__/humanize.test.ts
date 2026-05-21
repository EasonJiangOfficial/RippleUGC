/**
 * Tests for lib/engagement/humanize.ts
 *
 * We test the pure functions (pointInBox, ActionJitter) directly. The
 * Playwright-dependent helpers (humanMouseMove, humanClick, humanType,
 * humanScrollWheel, humanScrollKey) are tested with stubs that record calls
 * so we can assert on the emitted sequences without booting a browser.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Page } from "playwright";
import {
  ActionJitter,
  humanMouseMove,
  humanScrollWheel,
  humanScrollKey,
  humanType,
  pointInBox,
} from "../humanize";

// ─── pointInBox ──────────────────────────────────────────────────────────────

describe("pointInBox", () => {
  it("returns a point within the 30-70% inner region of the box", () => {
    const box = { x: 100, y: 200, width: 50, height: 20 };
    for (let i = 0; i < 100; i++) {
      const p = pointInBox(box);
      // Inner region: x in [100 + 15, 100 + 35], y in [200 + 6, 200 + 14]
      expect(p.x).toBeGreaterThanOrEqual(box.x + box.width * 0.3);
      expect(p.x).toBeLessThanOrEqual(box.x + box.width * 0.7);
      expect(p.y).toBeGreaterThanOrEqual(box.y + box.height * 0.3);
      expect(p.y).toBeLessThanOrEqual(box.y + box.height * 0.7);
    }
  });

  it("never returns exact element center (avoids telltale dead-center clicks)", () => {
    // Over many samples, the exact center (x+w/2, y+h/2) should essentially
    // never appear — the 0.3-0.7 range excludes 0.5 probabilistically.
    const box = { x: 0, y: 0, width: 100, height: 100 };
    let exactCenterCount = 0;
    for (let i = 0; i < 500; i++) {
      const p = pointInBox(box);
      if (p.x === 50 && p.y === 50) exactCenterCount++;
    }
    expect(exactCenterCount).toBeLessThan(5);
  });
});

// ─── ActionJitter ────────────────────────────────────────────────────────────

describe("ActionJitter", () => {
  let jitter: ActionJitter;

  beforeEach(() => {
    jitter = new ActionJitter();
  });

  it("does not wait on first call for a given action type", async () => {
    const start = Date.now();
    await jitter.waitFor("LIKE", { minGapMs: 1000, jitterMs: 0 });
    const elapsed = Date.now() - start;
    // First call with no prior record should be near-instant
    expect(elapsed).toBeLessThan(50);
  });

  it("waits the remaining time if called too soon after same action", async () => {
    jitter.record("LIKE");
    const start = Date.now();
    await jitter.waitFor("LIKE", { minGapMs: 200, jitterMs: 0 });
    const elapsed = Date.now() - start;
    // Should wait ~200ms since we just recorded
    expect(elapsed).toBeGreaterThanOrEqual(180);
    expect(elapsed).toBeLessThan(400);
  });

  it("does not wait if enough time has already passed", async () => {
    jitter.record("LIKE");
    // Simulate time passing via fake timers would be cleaner, but we can
    // just use a tiny minGap so "enough time" is trivially exceeded.
    await new Promise((r) => setTimeout(r, 30));
    const start = Date.now();
    await jitter.waitFor("LIKE", { minGapMs: 10, jitterMs: 0 });
    const elapsed = Date.now() - start;
    expect(elapsed).toBeLessThan(50);
  });

  it("tracks each action type independently", async () => {
    jitter.record("LIKE");
    // COMMENT has no record, so this should be immediate
    const start = Date.now();
    await jitter.waitFor("COMMENT", { minGapMs: 1000, jitterMs: 0 });
    const elapsed = Date.now() - start;
    expect(elapsed).toBeLessThan(50);
  });

  it("default gap (no opts) is > 1s", async () => {
    jitter.record("LIKE");
    const start = Date.now();
    await jitter.waitFor("LIKE"); // use defaults (4-7s total)
    const elapsed = Date.now() - start;
    // Default is 4000ms min + up to 3000ms jitter = 4-7s total
    expect(elapsed).toBeGreaterThan(1000);
  }, 10_000); // 10s timeout — default is 4-7s wait
});

// ─── humanMouseMove ──────────────────────────────────────────────────────────

describe("humanMouseMove", () => {
  it("emits multiple mouse.move calls along a path (not a teleport)", async () => {
    const moves: Array<{ x: number; y: number }> = [];
    const page = {
      mouse: {
        move: vi.fn(async (x: number, y: number) => {
          moves.push({ x, y });
        }),
      },
    } as unknown as Page;

    await humanMouseMove(page, { x: 500, y: 400 }, { x: 100, y: 100 });
    // Should be 15-25 steps per the impl
    expect(moves.length).toBeGreaterThanOrEqual(15);
    expect(moves.length).toBeLessThanOrEqual(25);
    // Last point should end at or very near the target (within a few px)
    const last = moves[moves.length - 1];
    expect(Math.abs(last.x - 500)).toBeLessThan(3);
    expect(Math.abs(last.y - 400)).toBeLessThan(3);
  });

  it("path is not a straight line (has curve)", async () => {
    const moves: Array<{ x: number; y: number }> = [];
    const page = {
      mouse: { move: vi.fn(async (x: number, y: number) => { moves.push({ x, y }); }) },
    } as unknown as Page;

    await humanMouseMove(page, { x: 500, y: 100 }, { x: 100, y: 100 });
    // If the path were a straight horizontal line, every Y would equal 100.
    // With a Bezier curve, at least one intermediate Y should deviate.
    const yValues = moves.map((m) => m.y);
    const uniqueYs = new Set(yValues.map((y) => Math.round(y)));
    // Expect more than just the start/end Y values
    expect(uniqueYs.size).toBeGreaterThan(2);
  });
});

// ─── humanScrollWheel ────────────────────────────────────────────────────────

describe("humanScrollWheel", () => {
  it("calls mouse.wheel at least once with a distance within ±20% of base", async () => {
    const wheels: Array<{ dx: number; dy: number }> = [];
    const page = {
      mouse: {
        move: vi.fn(async () => {}),
        wheel: vi.fn(async (dx: number, dy: number) => { wheels.push({ dx, dy }); }),
      },
    } as unknown as Page;

    // Stub Math.random to land deterministically inside the regular
    // (non-over-scroll) branch within ±20% of base. 0.5 keeps us in the
    // middle of randBetween(0.8, 1.2) → exactly 1.0 * base, and 0.5 > 0.12
    // avoids the over-scroll branch whose emitted distance can legitimately
    // exceed ±20%.
    const origRandom = Math.random;
    Math.random = vi.fn(() => 0.5);
    try {
      await humanScrollWheel(page, 900);
    } finally {
      Math.random = origRandom;
    }

    expect(wheels.length).toBeGreaterThanOrEqual(1);
    const first = wheels[0];
    expect(first.dy).toBeGreaterThanOrEqual(900 * 0.8);
    expect(first.dy).toBeLessThanOrEqual(900 * 1.2);
  });

  it("over-scroll case emits 2 wheel calls (forward, partial back)", async () => {
    // Force the 12% over-scroll branch
    const origRandom = Math.random;
    Math.random = vi.fn(() => 0.01); // always triggers the <0.12 branch
    try {
      const wheels: Array<{ dx: number; dy: number }> = [];
      const page = {
        mouse: {
          move: vi.fn(async () => {}),
          wheel: vi.fn(async (dx: number, dy: number) => { wheels.push({ dx, dy }); }),
        },
      } as unknown as Page;

      await humanScrollWheel(page, 900);
      expect(wheels.length).toBe(2);
      expect(wheels[0].dy).toBeGreaterThan(0); // forward
      expect(wheels[1].dy).toBeLessThan(0); // backward correction
    } finally {
      Math.random = origRandom;
    }
  });
});

// ─── humanScrollKey ──────────────────────────────────────────────────────────

describe("humanScrollKey", () => {
  it("presses ArrowDown at minimum once", async () => {
    const presses: string[] = [];
    const page = {
      keyboard: { press: vi.fn(async (key: string) => { presses.push(key); }) },
    } as unknown as Page;

    // Force single-tap path
    const origRandom = Math.random;
    Math.random = vi.fn(() => 0.9); // > 0.08 → no double-tap
    try {
      await humanScrollKey(page);
    } finally {
      Math.random = origRandom;
    }

    expect(presses).toEqual(["ArrowDown"]);
  });

  it("double-tap + correction path emits Down, Down, Up", async () => {
    const presses: string[] = [];
    const page = {
      keyboard: { press: vi.fn(async (key: string) => { presses.push(key); }) },
    } as unknown as Page;

    const origRandom = Math.random;
    Math.random = vi.fn(() => 0.01); // < 0.08 → double-tap
    try {
      await humanScrollKey(page);
    } finally {
      Math.random = origRandom;
    }

    expect(presses).toEqual(["ArrowDown", "ArrowDown", "ArrowUp"]);
  });
});

// ─── humanType ───────────────────────────────────────────────────────────────

describe("humanType", () => {
  it("types each character via keyboard.type", async () => {
    const typed: string[] = [];
    const page = {
      keyboard: { type: vi.fn(async (s: string) => { typed.push(s); }) },
    } as unknown as Page;

    await humanType(page, "hi", { avgDelayMs: 1 }); // tight delay for speed
    expect(typed).toEqual(["h", "i"]);
  });

  it("handles emoji and multi-byte characters one code-unit at a time", async () => {
    const typed: string[] = [];
    const page = {
      keyboard: { type: vi.fn(async (s: string) => { typed.push(s); }) },
    } as unknown as Page;

    await humanType(page, "ok🔥", { avgDelayMs: 1 });
    // String iteration yields ["o", "k", "🔥"] in ES6+ (the emoji counts as one)
    expect(typed).toEqual(["o", "k", "🔥"]);
  });
});
