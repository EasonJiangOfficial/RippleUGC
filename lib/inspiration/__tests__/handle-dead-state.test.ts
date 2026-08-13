/**
 * Tests for lib/inspiration/handle-dead-state.ts — dead-creator-handle
 * terminal marking. Mirrors thumbnail-dead-state.test.ts: N consecutive
 * confirmations spaced in time; restricted profiles NEVER count as dead;
 * timeouts/network never count; reversible.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findUnique = vi.hoisted(() => vi.fn());
const update = vi.hoisted(() => vi.fn(async () => ({})));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: { findUnique, update },
  },
}));

import {
  classifyHandleScrapeSignal,
  decideHandleDeadStateUpdate,
  recordHandleScrapeAttempt,
  HANDLE_ALIVE_WHERE,
  HANDLE_DEAD_CONFIRMATIONS_REQUIRED,
  HANDLE_DEAD_MIN_ATTEMPT_SPACING_MS,
  type HandleDeadStateSnapshot,
  type HandleScrapeOutcome,
} from "@/lib/inspiration/handle-dead-state";

beforeEach(() => {
  vi.clearAllMocks();
});

const ALIVE: HandleDeadStateSnapshot = {
  handleDeadAt: null,
  handleDeadReason: null,
  handleDeadConfirmedCount: 0,
  handleDeadLastAttemptAt: null,
};

const CONFIRMED_GONE: HandleScrapeOutcome = {
  kind: "confirmed-gone",
  reason: "Looter2 /id returned status=false for @x: This account does not exist.",
};
const ALIVE_OUTCOME: HandleScrapeOutcome = { kind: "alive" };
const INDETERMINATE: HandleScrapeOutcome = { kind: "indeterminate" };
const SKIPPED: HandleScrapeOutcome = { kind: "skipped" };

describe("HANDLE_ALIVE_WHERE", () => {
  it("exports the exact filter every scrape-selection query must reuse", () => {
    expect(HANDLE_ALIVE_WHERE).toEqual({ handleDeadAt: null });
  });
});

describe("HANDLE_DEAD_CONFIRMATIONS_REQUIRED", () => {
  it("requires more than one confirmation — a single failure must never be enough", () => {
    expect(HANDLE_DEAD_CONFIRMATIONS_REQUIRED).toBeGreaterThan(1);
  });
});

describe("classifyHandleScrapeSignal", () => {
  it("maps 'This account does not exist' to confirmed-gone", () => {
    expect(
      classifyHandleScrapeSignal(
        "Looter2 /id returned status=false for @mcflath: This account does not exist.",
      ),
    ).toEqual({
      kind: "confirmed-gone",
      reason: expect.stringContaining("does not exist"),
    });
  });

  it("maps 'This account is a restricted profile' to alive — NEVER dead", () => {
    expect(
      classifyHandleScrapeSignal(
        "Looter2 /id returned status=false for @priya.shoots: This account is a restricted profile.",
      ),
    ).toEqual({ kind: "alive" });
  });

  it("maps ordinary private-account signals to alive", () => {
    expect(classifyHandleScrapeSignal("This account is private")).toEqual({
      kind: "alive",
    });
  });

  it("maps timeout / network signals to indeterminate", () => {
    expect(classifyHandleScrapeSignal("timeout of 15000ms exceeded")).toEqual({
      kind: "indeterminate",
    });
    expect(classifyHandleScrapeSignal("ECONNRESET")).toEqual({
      kind: "indeterminate",
    });
  });

  it("maps budget / billing to skipped so a streak is neither advanced nor reset", () => {
    expect(classifyHandleScrapeSignal("Looter2 budget exhausted")).toEqual({
      kind: "skipped",
    });
    expect(
      classifyHandleScrapeSignal("Looter2 /user-feeds failed (status=402)"),
    ).toEqual({ kind: "skipped" });
  });

  it("does not treat 'this post does not exist' as a dead HANDLE", () => {
    expect(
      classifyHandleScrapeSignal("Looter2 reports this post does not exist"),
    ).toEqual({ kind: "indeterminate" });
  });

  it("maps TikTok's 'Could not resolve secUid' (the api23 user-lookup-came-back-empty signal) to confirmed-gone", () => {
    expect(
      classifyHandleScrapeSignal(
        "Could not scrape @spc_zn5iuhjmvd6u. All strategies failed: api23: Could not resolve secUid for @spc_zn5iuhjmvd6u",
      ),
    ).toEqual({
      kind: "confirmed-gone",
      reason: expect.stringContaining("Could not resolve secUid"),
    });
  });

  it("a transient TikTok 'all strategies failed' summary (rate limited) stays indeterminate", () => {
    expect(
      classifyHandleScrapeSignal(
        "Could not scrape @realcreator. All strategies failed: api23: rate limited (429)",
      ),
    ).toEqual({ kind: "indeterminate" });
  });

  it("a TikTok 'all strategies failed' summary caused by 0 videos (account may just have no posts) stays indeterminate", () => {
    expect(
      classifyHandleScrapeSignal(
        "Could not scrape @realcreator. All strategies failed: api23: 0 videos",
      ),
    ).toEqual({ kind: "indeterminate" });
  });

  it("a TikTok 'all strategies failed' summary caused by our own budget exhaustion is skipped, not confirmed-gone (pre-existing budget/billing guard)", () => {
    expect(
      classifyHandleScrapeSignal(
        "Could not scrape @realcreator. All strategies failed: api23: budget exhausted",
      ),
    ).toEqual({ kind: "skipped" });
  });
});

describe("decideHandleDeadStateUpdate — pure decision logic", () => {
  it("a single confirmed-gone signal alone never marks the handle dead", () => {
    const update = decideHandleDeadStateUpdate(ALIVE, CONFIRMED_GONE);
    expect(update.handleDeadAt).toBeNull();
    expect(update.handleDeadConfirmedCount).toBe(1);
  });

  it(`exactly ${HANDLE_DEAD_CONFIRMATIONS_REQUIRED} CONSECUTIVE confirmed-gone signals, properly SPACED in time, marks the handle dead`, () => {
    let snapshot: HandleDeadStateSnapshot = ALIVE;
    let now = new Date("2026-07-27T12:00:00.000Z");
    const STEP_MS = HANDLE_DEAD_MIN_ATTEMPT_SPACING_MS + 60_000;
    for (let i = 1; i < HANDLE_DEAD_CONFIRMATIONS_REQUIRED; i++) {
      const update = decideHandleDeadStateUpdate(snapshot, CONFIRMED_GONE, now);
      expect(update.handleDeadAt).toBeNull();
      snapshot = update;
      now = new Date(now.getTime() + STEP_MS);
    }
    const final = decideHandleDeadStateUpdate(snapshot, CONFIRMED_GONE, now);
    expect(final.handleDeadAt).toEqual(now);
    expect(final.handleDeadConfirmedCount).toBe(HANDLE_DEAD_CONFIRMATIONS_REQUIRED);
  });

  describe("time-separation guard", () => {
    it("a second confirmed-gone arriving BEFORE the spacing window does not advance the streak", () => {
      const t0 = new Date("2026-07-27T12:00:00.000Z");
      const afterFirst = decideHandleDeadStateUpdate(ALIVE, CONFIRMED_GONE, t0);
      const tooSoon = new Date(
        t0.getTime() + HANDLE_DEAD_MIN_ATTEMPT_SPACING_MS - 1,
      );
      const afterSecond = decideHandleDeadStateUpdate(
        afterFirst,
        CONFIRMED_GONE,
        tooSoon,
      );
      expect(afterSecond.handleDeadConfirmedCount).toBe(1);
      expect(afterSecond.changed).toBe(false);
    });

    it("repeated confirmed-gone signals in the SAME instant NEVER reach the threshold", () => {
      let snapshot: HandleDeadStateSnapshot = ALIVE;
      const now = new Date("2026-07-27T12:00:00.000Z");
      for (let i = 0; i < 50; i++) {
        snapshot = decideHandleDeadStateUpdate(snapshot, CONFIRMED_GONE, now);
      }
      expect(snapshot.handleDeadConfirmedCount).toBe(1);
      expect(snapshot.handleDeadAt).toBeNull();
    });
  });

  it("an indeterminate (timeout) result resets the streak without marking anything", () => {
    const afterOne = decideHandleDeadStateUpdate(ALIVE, CONFIRMED_GONE);
    const afterTransient = decideHandleDeadStateUpdate(afterOne, INDETERMINATE);
    expect(afterTransient.handleDeadConfirmedCount).toBe(0);
    expect(afterTransient.handleDeadAt).toBeNull();
  });

  it("a restricted-profile (alive) signal CLEARS an existing dead marker", () => {
    const dead: HandleDeadStateSnapshot = {
      handleDeadAt: new Date("2026-06-01T00:00:00.000Z"),
      handleDeadReason: "does not exist",
      handleDeadConfirmedCount: HANDLE_DEAD_CONFIRMATIONS_REQUIRED,
      handleDeadLastAttemptAt: new Date("2026-06-01T00:00:00.000Z"),
    };
    const update = decideHandleDeadStateUpdate(dead, ALIVE_OUTCOME);
    expect(update.handleDeadAt).toBeNull();
    expect(update.handleDeadConfirmedCount).toBe(0);
    expect(update.changed).toBe(true);
  });

  it("an indeterminate result does NOT clear an already-dead row — only alive does", () => {
    const dead: HandleDeadStateSnapshot = {
      handleDeadAt: new Date("2026-06-01T00:00:00.000Z"),
      handleDeadReason: "does not exist",
      handleDeadConfirmedCount: HANDLE_DEAD_CONFIRMATIONS_REQUIRED,
      handleDeadLastAttemptAt: new Date("2026-06-01T00:00:00.000Z"),
    };
    const update = decideHandleDeadStateUpdate(dead, INDETERMINATE);
    expect(update.handleDeadAt).toEqual(dead.handleDeadAt);
    expect(update.handleDeadConfirmedCount).toBe(0);
  });

  it("a skipped outcome is a total no-op", () => {
    const afterOne = decideHandleDeadStateUpdate(ALIVE, CONFIRMED_GONE);
    const afterSkip = decideHandleDeadStateUpdate(afterOne, SKIPPED);
    expect(afterSkip.handleDeadConfirmedCount).toBe(1);
    expect(afterSkip.changed).toBe(false);
  });

  it("reproduces confirmed-gone then timeout forever — must NEVER become markable", () => {
    let snapshot: HandleDeadStateSnapshot = ALIVE;
    for (let round = 0; round < 10; round++) {
      snapshot = decideHandleDeadStateUpdate(snapshot, CONFIRMED_GONE);
      expect(snapshot.handleDeadAt).toBeNull();
      snapshot = decideHandleDeadStateUpdate(snapshot, INDETERMINATE);
      expect(snapshot.handleDeadConfirmedCount).toBe(0);
    }
    expect(snapshot.handleDeadAt).toBeNull();
  });
});

describe("recordHandleScrapeAttempt — best-effort DB wiring", () => {
  it("writes when a confirmation advances the streak", async () => {
    findUnique.mockResolvedValueOnce({
      handleDeadAt: null,
      handleDeadReason: null,
      handleDeadConfirmedCount: 0,
      handleDeadLastAttemptAt: null,
    });

    await recordHandleScrapeAttempt("c1", CONFIRMED_GONE);

    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "c1" } }),
    );
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "c1" },
        data: expect.objectContaining({ handleDeadConfirmedCount: 1 }),
      }),
    );
  });

  it("a skipped outcome makes NO database call", async () => {
    await recordHandleScrapeAttempt("c1", SKIPPED);
    expect(findUnique).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("never throws when the row can't be read", async () => {
    findUnique.mockRejectedValueOnce(new Error("db down"));
    await expect(
      recordHandleScrapeAttempt("c1", CONFIRMED_GONE),
    ).resolves.toBeUndefined();
  });

  it("clears an existing dead marker on alive", async () => {
    findUnique.mockResolvedValueOnce({
      handleDeadAt: new Date("2026-06-01T00:00:00.000Z"),
      handleDeadReason: "does not exist",
      handleDeadConfirmedCount: HANDLE_DEAD_CONFIRMATIONS_REQUIRED,
      handleDeadLastAttemptAt: new Date("2026-06-01T00:00:00.000Z"),
    });

    await recordHandleScrapeAttempt("c1", ALIVE_OUTCOME);

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          handleDeadAt: null,
          handleDeadReason: null,
          handleDeadConfirmedCount: 0,
          handleDeadLastAttemptAt: null,
        },
      }),
    );
  });
});
