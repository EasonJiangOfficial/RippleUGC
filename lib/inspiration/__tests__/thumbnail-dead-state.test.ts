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

  it(`exactly ${THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED} CONSECUTIVE confirmed-gone signals marks the row dead`, () => {
    let snapshot: DeadStateSnapshot = ALIVE;
    const now = new Date("2026-07-24T12:00:00.000Z");
    for (let i = 1; i < THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED; i++) {
      const update = decideDeadStateUpdate(snapshot, CONFIRMED_GONE, now);
      expect(update.thumbnailDeadAt).toBeNull(); // not yet at threshold
      snapshot = update;
    }
    const final = decideDeadStateUpdate(snapshot, CONFIRMED_GONE, now);
    expect(final.thumbnailDeadAt).toEqual(now);
    expect(final.thumbnailDeadReason).toBe("instagram-status-false");
    expect(final.thumbnailDeadConfirmedCount).toBe(THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED);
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
    };

    const update = decideDeadStateUpdate(dead, HEALED);

    expect(update.thumbnailDeadAt).toBeNull();
    expect(update.thumbnailDeadReason).toBeNull();
    expect(update.thumbnailDeadConfirmedCount).toBe(0);
    expect(update.changed).toBe(true);
  });

  it("an indeterminate result does NOT clear an already-dead row — only a genuine heal does", () => {
    const dead: DeadStateSnapshot = {
      thumbnailDeadAt: new Date("2026-06-01T00:00:00.000Z"),
      thumbnailDeadReason: "instagram-status-false",
      thumbnailDeadConfirmedCount: THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED,
    };

    const update = decideDeadStateUpdate(dead, INDETERMINATE);

    expect(update.thumbnailDeadAt).toEqual(dead.thumbnailDeadAt);
    expect(update.thumbnailDeadConfirmedCount).toBe(0); // streak still resets
  });

  it("an already-dead row keeps its ORIGINAL thumbnailDeadAt timestamp on further confirmations (but refreshes the reason)", () => {
    const dead: DeadStateSnapshot = {
      thumbnailDeadAt: new Date("2026-06-01T00:00:00.000Z"),
      thumbnailDeadReason: "old-reason",
      thumbnailDeadConfirmedCount: THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED,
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
    });

    await recordRecoveryAttempt("tv1", "TREND_VIDEO", HEALED);

    expect(trendUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tv1" },
        data: {
          thumbnailDeadAt: null,
          thumbnailDeadReason: null,
          thumbnailDeadConfirmedCount: 0,
        },
      }),
    );
  });
});
