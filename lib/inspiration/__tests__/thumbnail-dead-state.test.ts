/**
 * Tests for lib/inspiration/thumbnail-dead-state.ts — the dead-thumbnail
 * marking logic (Unit 2, 2026-07-24): a row must be marked permanently dead
 * ONLY after THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED SEPARATE, independent
 * recovery attempts each get a REAL negative answer from the provider —
 * never from a single failure, a budget denial, or a network hiccup.
 *
 *   - `decideDeadStateUpdate` is pure (no I/O) — exercised directly with
 *     every RecoveryAttemptOutcome kind, including the exact "dead once,
 *     transient another time" sequence a cache-bypassing backfill probe
 *     found for 2 of 9 sampled TrendingFormatExampleVideo rows this session,
 *     which must NEVER become markable.
 *   - `recordRecoveryAttempt` is the best-effort DB read/write wrapper,
 *     exercised against a mocked prisma per source model.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const trendFindUnique = vi.hoisted(() => vi.fn());
const trendUpdate = vi.hoisted(() => vi.fn(async () => ({})));
const pcvFindUnique = vi.hoisted(() => vi.fn());
const pcvUpdate = vi.hoisted(() => vi.fn(async () => ({})));
const tfevFindUnique = vi.hoisted(() => vi.fn());
const tfevUpdate = vi.hoisted(() => vi.fn(async () => ({})));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    trendVideo: { findUnique: trendFindUnique, update: trendUpdate },
    publicCreatorVideo: { findUnique: pcvFindUnique, update: pcvUpdate },
    trendingFormatExampleVideo: {
      findUnique: tfevFindUnique,
      update: tfevUpdate,
    },
  },
}));

import {
  decideDeadStateUpdate,
  recordRecoveryAttempt,
  THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED,
  THUMBNAIL_DEAD_MIN_ATTEMPT_SPACING_MS,
  type DeadStateSnapshot,
} from "@/lib/inspiration/thumbnail-dead-state";
import type { RecoveryAttemptOutcome } from "@/lib/inspiration/heal-thumbnail";

beforeEach(() => {
  vi.clearAllMocks();
});

const ALIVE: DeadStateSnapshot = {
  thumbnailDeadAt: null,
  thumbnailDeadReason: null,
  thumbnailDeadConfirmedCount: 0,
  thumbnailDeadLastAttemptAt: null,
};

const CONFIRMED_GONE: RecoveryAttemptOutcome = {
  kind: "confirmed-gone",
  reason: "instagram-status-false",
};
const HEALED: RecoveryAttemptOutcome = { kind: "healed", url: "https://x/y.jpg" };
const INDETERMINATE: RecoveryAttemptOutcome = { kind: "indeterminate" };
const SKIPPED: RecoveryAttemptOutcome = { kind: "skipped" };

describe("THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED", () => {
  it("requires more than one confirmation — a single failure must never be enough", () => {
    expect(THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED).toBeGreaterThan(1);
  });
});

describe("decideDeadStateUpdate — pure decision logic", () => {
  it("a single confirmed-gone signal alone never marks the row dead", () => {
    const update = decideDeadStateUpdate(ALIVE, CONFIRMED_GONE);
    expect(update.thumbnailDeadAt).toBeNull();
    expect(update.thumbnailDeadConfirmedCount).toBe(1);
  });

  it(`exactly ${THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED} CONSECUTIVE confirmed-gone signals, properly SPACED in time, marks the row dead`, () => {
    let snapshot: DeadStateSnapshot = ALIVE;
    let now = new Date("2026-07-24T12:00:00.000Z");
    // Each attempt lands just past the spacing guard so it actually counts —
    // this is the "3 SEPARATE occasions" happy path.
    const STEP_MS = THUMBNAIL_DEAD_MIN_ATTEMPT_SPACING_MS + 60_000;
    for (let i = 1; i < THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED; i++) {
      const update = decideDeadStateUpdate(snapshot, CONFIRMED_GONE, now);
      expect(update.thumbnailDeadAt).toBeNull(); // not yet at threshold
      snapshot = update;
      now = new Date(now.getTime() + STEP_MS);
    }
    const final = decideDeadStateUpdate(snapshot, CONFIRMED_GONE, now);
    expect(final.thumbnailDeadAt).toEqual(now);
    expect(final.thumbnailDeadReason).toBe("instagram-status-false");
    expect(final.thumbnailDeadConfirmedCount).toBe(THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED);
  });

  describe("time-separation guard — THUMBNAIL_DEAD_MIN_ATTEMPT_SPACING_MS", () => {
    it("a second confirmed-gone signal arriving BEFORE the spacing window elapses does not advance the streak", () => {
      const t0 = new Date("2026-07-24T12:00:00.000Z");
      const afterFirst = decideDeadStateUpdate(ALIVE, CONFIRMED_GONE, t0);
      expect(afterFirst.thumbnailDeadConfirmedCount).toBe(1);
      expect(afterFirst.thumbnailDeadLastAttemptAt).toEqual(t0);

      // One millisecond short of the guard — must NOT count.
      const tooSoon = new Date(
        t0.getTime() + THUMBNAIL_DEAD_MIN_ATTEMPT_SPACING_MS - 1,
      );
      const afterSecond = decideDeadStateUpdate(afterFirst, CONFIRMED_GONE, tooSoon);

      expect(afterSecond.thumbnailDeadConfirmedCount).toBe(1); // unchanged
      expect(afterSecond.thumbnailDeadLastAttemptAt).toEqual(t0); // unchanged
      expect(afterSecond.thumbnailDeadAt).toBeNull();
      expect(afterSecond.changed).toBe(false);
    });

    it("a confirmed-gone signal arriving EXACTLY at the spacing boundary DOES advance the streak (not off-by-one)", () => {
      const t0 = new Date("2026-07-24T12:00:00.000Z");
      const afterFirst = decideDeadStateUpdate(ALIVE, CONFIRMED_GONE, t0);

      const atBoundary = new Date(
        t0.getTime() + THUMBNAIL_DEAD_MIN_ATTEMPT_SPACING_MS,
      );
      const afterSecond = decideDeadStateUpdate(afterFirst, CONFIRMED_GONE, atBoundary);

      expect(afterSecond.thumbnailDeadConfirmedCount).toBe(2);
      expect(afterSecond.thumbnailDeadLastAttemptAt).toEqual(atBoundary);
      expect(afterSecond.changed).toBe(true);
    });

    it("repeated confirmed-gone signals inside the SAME instant (a cron misfiring, or a manual re-run in a tight loop) NEVER reach the threshold no matter how many times it runs", () => {
      let snapshot: DeadStateSnapshot = ALIVE;
      const now = new Date("2026-07-24T12:00:00.000Z");
      // Simulate 50 rapid-fire "separate invocations" that are NOT separated
      // in real time — e.g. a misconfigured cron with no gate, or someone
      // running the backfill script in a shell loop.
      for (let i = 0; i < 50; i++) {
        snapshot = decideDeadStateUpdate(snapshot, CONFIRMED_GONE, now);
      }
      expect(snapshot.thumbnailDeadConfirmedCount).toBe(1); // only the FIRST ever counted
      expect(snapshot.thumbnailDeadAt).toBeNull();
    });

    it("the guard does not block the FIRST confirmed-gone signal of a fresh streak (thumbnailDeadLastAttemptAt null)", () => {
      expect(ALIVE.thumbnailDeadLastAttemptAt).toBeNull();
      const update = decideDeadStateUpdate(ALIVE, CONFIRMED_GONE, new Date());
      expect(update.thumbnailDeadConfirmedCount).toBe(1);
      expect(update.changed).toBe(true);
    });

    it("a healed signal resets thumbnailDeadLastAttemptAt, so the NEXT streak's first confirmation is not blocked by an old timestamp", () => {
      const t0 = new Date("2026-07-24T12:00:00.000Z");
      const afterFirst = decideDeadStateUpdate(ALIVE, CONFIRMED_GONE, t0);
      const afterHeal = decideDeadStateUpdate(afterFirst, HEALED, t0);
      expect(afterHeal.thumbnailDeadLastAttemptAt).toBeNull();

      // One millisecond later — would have been "too soon" against t0, but
      // the streak reset means there is no "last attempt" to compare against.
      const justAfter = new Date(t0.getTime() + 1);
      const freshStreak = decideDeadStateUpdate(afterHeal, CONFIRMED_GONE, justAfter);
      expect(freshStreak.thumbnailDeadConfirmedCount).toBe(1);
      expect(freshStreak.changed).toBe(true);
    });
  });

  it("an indeterminate (transient) result resets the confirmation streak to 0 without marking anything", () => {
    const afterOneConfirm = decideDeadStateUpdate(ALIVE, CONFIRMED_GONE);
    expect(afterOneConfirm.thumbnailDeadConfirmedCount).toBe(1);

    const afterTransient = decideDeadStateUpdate(afterOneConfirm, INDETERMINATE);
    expect(afterTransient.thumbnailDeadConfirmedCount).toBe(0);
    expect(afterTransient.thumbnailDeadAt).toBeNull();
  });

  it(
    "reproduces the exact 'dead once, transient another time' sequence found for " +
      "2 of 9 sampled rows this session — must NEVER become markable no matter how " +
      "many times the pattern repeats",
    () => {
      let snapshot: DeadStateSnapshot = ALIVE;
      for (let round = 0; round < 10; round++) {
        snapshot = decideDeadStateUpdate(snapshot, CONFIRMED_GONE);
        expect(snapshot.thumbnailDeadAt).toBeNull(); // never 2 in a row
        snapshot = decideDeadStateUpdate(snapshot, INDETERMINATE);
        expect(snapshot.thumbnailDeadConfirmedCount).toBe(0);
      }
      expect(snapshot.thumbnailDeadAt).toBeNull();
    },
  );

  it("a 'skipped' (cache-suppressed) result is a total no-op — no I/O, no state change, no streak break", () => {
    const afterOneConfirm = decideDeadStateUpdate(ALIVE, CONFIRMED_GONE);
    expect(afterOneConfirm.thumbnailDeadConfirmedCount).toBe(1);

    const afterSkip = decideDeadStateUpdate(afterOneConfirm, SKIPPED);

    // The in-progress streak survives a skip untouched — a skip means no
    // fresh attempt happened at all, so it must not erase real progress.
    expect(afterSkip.thumbnailDeadConfirmedCount).toBe(1);
    expect(afterSkip.changed).toBe(false);
  });

  it("a healed thumbnail CLEARS an existing dead marker and resets the confirmed count", () => {
    const dead: DeadStateSnapshot = {
      thumbnailDeadAt: new Date("2026-06-01T00:00:00.000Z"),
      thumbnailDeadReason: "instagram-status-false",
      thumbnailDeadConfirmedCount: THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED,
      thumbnailDeadLastAttemptAt: new Date("2026-06-01T00:00:00.000Z"),
    };

    const update = decideDeadStateUpdate(dead, HEALED);

    expect(update.thumbnailDeadAt).toBeNull();
    expect(update.thumbnailDeadReason).toBeNull();
    expect(update.thumbnailDeadConfirmedCount).toBe(0);
    expect(update.thumbnailDeadLastAttemptAt).toBeNull();
    expect(update.changed).toBe(true);
  });

  it("an indeterminate result does NOT clear an already-dead row — only a genuine heal does", () => {
    const dead: DeadStateSnapshot = {
      thumbnailDeadAt: new Date("2026-06-01T00:00:00.000Z"),
      thumbnailDeadReason: "instagram-status-false",
      thumbnailDeadConfirmedCount: THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED,
      thumbnailDeadLastAttemptAt: new Date("2026-06-01T00:00:00.000Z"),
    };

    const update = decideDeadStateUpdate(dead, INDETERMINATE);

    expect(update.thumbnailDeadAt).toEqual(dead.thumbnailDeadAt);
    expect(update.thumbnailDeadConfirmedCount).toBe(0); // streak still resets
    expect(update.thumbnailDeadLastAttemptAt).toBeNull(); // guard timer resets too
  });

  it("an already-dead row keeps its ORIGINAL thumbnailDeadAt timestamp on further confirmations (but refreshes the reason)", () => {
    const dead: DeadStateSnapshot = {
      thumbnailDeadAt: new Date("2026-06-01T00:00:00.000Z"),
      thumbnailDeadReason: "old-reason",
      thumbnailDeadConfirmedCount: THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED,
      // Far enough in the past that the spacing guard doesn't interfere with
      // this test's own concern (the timestamp/reason-refresh behavior).
      thumbnailDeadLastAttemptAt: new Date("2026-01-01T00:00:00.000Z"),
    };
    const laterConfirmation: RecoveryAttemptOutcome = {
      kind: "confirmed-gone",
      reason: "fresh-reason",
    };

    const update = decideDeadStateUpdate(
      dead,
      laterConfirmation,
      new Date("2026-07-24T00:00:00.000Z"),
    );

    expect(update.thumbnailDeadAt).toEqual(dead.thumbnailDeadAt); // unchanged
    expect(update.thumbnailDeadReason).toBe("fresh-reason"); // refreshed
  });

  it("reports changed: false when nothing about the state actually differs", () => {
    const update = decideDeadStateUpdate(ALIVE, INDETERMINATE);
    expect(update.changed).toBe(false);
  });
});

describe("recordRecoveryAttempt — best-effort DB wiring", () => {
  it("routes TREND_VIDEO through prisma.trendVideo", async () => {
    trendFindUnique.mockResolvedValueOnce({
      thumbnailDeadAt: null,
      thumbnailDeadReason: null,
      thumbnailDeadConfirmedCount: THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED - 1,
      // Far enough in the past that the spacing guard doesn't block this
      // confirmation — this test is about the threshold crossing, not the guard.
      thumbnailDeadLastAttemptAt: new Date("2026-01-01T00:00:00.000Z"),
    });

    await recordRecoveryAttempt("tv1", "TREND_VIDEO", CONFIRMED_GONE);

    expect(trendFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "tv1" } }),
    );
    expect(trendUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tv1" },
        data: expect.objectContaining({
          thumbnailDeadAt: expect.any(Date),
          thumbnailDeadConfirmedCount: THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED,
        }),
      }),
    );
    expect(pcvFindUnique).not.toHaveBeenCalled();
    expect(tfevFindUnique).not.toHaveBeenCalled();
  });

  it("routes PUBLIC_CREATOR_VIDEO through prisma.publicCreatorVideo", async () => {
    pcvFindUnique.mockResolvedValueOnce({
      thumbnailDeadAt: null,
      thumbnailDeadReason: null,
      thumbnailDeadConfirmedCount: 0,
      thumbnailDeadLastAttemptAt: null,
    });

    await recordRecoveryAttempt("pcv1", "PUBLIC_CREATOR_VIDEO", CONFIRMED_GONE);

    expect(pcvFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "pcv1" } }),
    );
    expect(pcvUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pcv1" },
        data: expect.objectContaining({ thumbnailDeadConfirmedCount: 1 }),
      }),
    );
  });

  it("routes TRENDING_FORMAT_EXAMPLE through prisma.trendingFormatExampleVideo", async () => {
    tfevFindUnique.mockResolvedValueOnce({
      thumbnailDeadAt: null,
      thumbnailDeadReason: null,
      thumbnailDeadConfirmedCount: 0,
      thumbnailDeadLastAttemptAt: null,
    });

    await recordRecoveryAttempt("ev1", "TRENDING_FORMAT_EXAMPLE", CONFIRMED_GONE);

    expect(tfevFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "ev1" } }),
    );
    expect(tfevUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "ev1" },
        data: expect.objectContaining({ thumbnailDeadConfirmedCount: 1 }),
      }),
    );
  });

  it("PLATFORM_POST is out of scope for this tracker — no DB call at all", async () => {
    await recordRecoveryAttempt("pp1", "PLATFORM_POST", CONFIRMED_GONE);

    expect(trendFindUnique).not.toHaveBeenCalled();
    expect(pcvFindUnique).not.toHaveBeenCalled();
    expect(tfevFindUnique).not.toHaveBeenCalled();
  });

  it("a 'skipped' outcome makes NO database call at all", async () => {
    await recordRecoveryAttempt("tv1", "TREND_VIDEO", SKIPPED);

    expect(trendFindUnique).not.toHaveBeenCalled();
    expect(trendUpdate).not.toHaveBeenCalled();
  });

  it("skips the write when the decision reports no change", async () => {
    trendFindUnique.mockResolvedValueOnce({
      thumbnailDeadAt: null,
      thumbnailDeadReason: null,
      thumbnailDeadConfirmedCount: 0,
      thumbnailDeadLastAttemptAt: null,
    });

    await recordRecoveryAttempt("tv1", "TREND_VIDEO", INDETERMINATE);

    expect(trendFindUnique).toHaveBeenCalled();
    expect(trendUpdate).not.toHaveBeenCalled();
  });

  it("never throws when the row can't be read (best-effort)", async () => {
    trendFindUnique.mockRejectedValueOnce(new Error("db down"));

    await expect(
      recordRecoveryAttempt("tv1", "TREND_VIDEO", CONFIRMED_GONE),
    ).resolves.toBeUndefined();
    expect(trendUpdate).not.toHaveBeenCalled();
  });

  it("never throws when the row is not found (findUnique resolves null)", async () => {
    trendFindUnique.mockResolvedValueOnce(null);

    await expect(
      recordRecoveryAttempt("missing", "TREND_VIDEO", CONFIRMED_GONE),
    ).resolves.toBeUndefined();
    expect(trendUpdate).not.toHaveBeenCalled();
  });

  it("a healed outcome clears an existing dead marker in the database", async () => {
    trendFindUnique.mockResolvedValueOnce({
      thumbnailDeadAt: new Date("2026-06-01T00:00:00.000Z"),
      thumbnailDeadReason: "instagram-status-false",
      thumbnailDeadConfirmedCount: THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED,
      thumbnailDeadLastAttemptAt: new Date("2026-06-01T00:00:00.000Z"),
    });

    await recordRecoveryAttempt("tv1", "TREND_VIDEO", HEALED);

    expect(trendUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tv1" },
        data: {
          thumbnailDeadAt: null,
          thumbnailDeadReason: null,
          thumbnailDeadConfirmedCount: 0,
          thumbnailDeadLastAttemptAt: null,
        },
      }),
    );
  });
});
