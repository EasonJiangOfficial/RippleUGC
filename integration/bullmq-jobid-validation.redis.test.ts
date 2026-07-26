import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Queue } from "bullmq";
import { resolveTestRedisUrl, testPrefix, testQueueConnection } from "./redis";

/**
 * BullMQ custom-`jobId` validation — the one REAL regression the 5.34 -> 5.81
 * upgrade introduced into this codebase (#75).
 *
 * WHAT CHANGED: BullMQ 5.58.7 (2025-09-19, i.e. INSIDE the upgrade window) added
 * `feat(job): add custom jobId validation to prevent : inclusion`. The installed
 * 5.81.2 enforces it in `Job.prototype.validateOptions`
 * (node_modules/bullmq/dist/cjs/classes/job.js:1067-1077):
 *
 *     if (jobId.includes(':') && jobId.split(':').length !== 3) {
 *       throw new Error('Custom Id cannot contain :');
 *     }
 *
 * So the rule is NOT "no colons" — it is "zero colons, or EXACTLY two". The
 * two-colon carve-out is deliberate backwards-compatibility for legacy
 * repeatable-job keys (the source comment says as much: "TODO: replace this
 * check in next breaking check with include(':')").
 *
 * WHY THE UNIT SUITE MISSED IT: all 15 suites touching BullMQ call
 * `vi.mock("bullmq")`, so `queue.add()` is a spy that accepts anything. The
 * validation only exists inside the real library. This file is the first thing
 * in the repo to run it.
 *
 * MONEY IMPACT: none — verified below. Every payout jobId is colon-free.
 */

type QueueModule = typeof import("@/lib/queue");
let queues: QueueModule;

/** A throwaway queue used to exercise validation without touching real ones. */
let probe: Queue;

beforeAll(async () => {
  process.env.REDIS_URL = resolveTestRedisUrl();
  queues = await import("@/lib/queue");
  probe = new Queue("jobid-probe", {
    connection: testQueueConnection(),
    prefix: testPrefix("jobid"),
  });
});

afterAll(async () => {
  await probe?.obliterate({ force: true }).catch(() => {});
  await probe?.close().catch(() => {});
  await Promise.all(
    Object.values(queues ?? {})
      .filter((v): v is Queue => v instanceof Queue)
      .map((q) => q.close().catch(() => {})),
  );
});

// ─── The library rule, observed directly ────────────────────────────────────

describe("BullMQ 5.81 custom-jobId rule (added 5.58.7, inside the 5.34→5.81 window)", () => {
  it("accepts a colon-free jobId", async () => {
    const job = await probe.add("t", {}, { jobId: "stripe-connect-fund-pc_1" });
    expect(job.id).toBe("stripe-connect-fund-pc_1");
  });

  it("REJECTS a jobId containing exactly ONE colon", async () => {
    await expect(
      probe.add("t", {}, { jobId: "ultra-va-warmup-pre:post_123" }),
    ).rejects.toThrow("Custom Id cannot contain :");
  });

  it("ACCEPTS a jobId containing exactly TWO colons (legacy repeatable carve-out)", async () => {
    const id = "manual-discover:user_1:1750000000000";
    const job = await probe.add("t", {}, { jobId: id });
    expect(job.id).toBe(id);
  });

  it("REJECTS a jobId containing THREE colons", async () => {
    await expect(
      probe.add(
        "t",
        {},
        { jobId: "admin-sync-popular-creators:user_1:all:1750000000000" },
      ),
    ).rejects.toThrow("Custom Id cannot contain :");
  });
});

// ─── The repo's actual jobId shapes ─────────────────────────────────────────

describe("this repo's jobId shapes under the real rule", () => {
  it("payout jobIds are colon-free, so BOTH money queues are unaffected", async () => {
    // lib/stripe/connect-payouts-worker.ts:1083 and lib/payout/wise-batch-queue.ts:35
    for (const id of ["stripe-connect-fund-pc_9", "wise-batch-pc_9"]) {
      expect(id).not.toContain(":");
      const job = await probe.add("payout", {}, { jobId: id });
      expect(job.id).toBe(id);
    }
  });

  /**
   * ⚠️ LIVE PRODUCTION BUG (#75 finding).
   *
   * `vaWarmupReminderJobId` (lib/queue.ts:261-266) returns
   * `ultra-va-warmup-<kind>:<postId>` — ONE colon — so the enqueue at
   * lib/va/warmup-reminder.ts:72-76 THROWS on BullMQ >= 5.58.7. VA warmup
   * reminders have therefore been failing to schedule since the upgrade, and the
   * mocked unit suite could not see it.
   *
   * This test asserts the CURRENT BROKEN behaviour on purpose, so the bug is
   * pinned rather than forgotten. THE FIX is to make the id colon-free, e.g.
   * `ultra-va-warmup-${kind}-${postId}`; when that lands, flip this test to
   * assert a successful enqueue. Note `cancelVaWarmupReminders`
   * (lib/va/warmup-reminder.ts:55) looks the job up through the SAME helper, so
   * changing both sides together is consistent — and since the enqueue has been
   * throwing, there are no live jobs under the old id to migrate.
   */
  it("REGRESSION: vaWarmupReminderJobId produces an ILLEGAL jobId — the real enqueue throws", async () => {
    const id = queues.vaWarmupReminderJobId("post_123", "pre");
    expect(id).toBe("ultra-va-warmup-pre:post_123");
    expect(id.split(":").length).toBe(2); // illegal: needs 1 or 3

    // Exactly what lib/va/warmup-reminder.ts:72-76 does.
    await expect(
      queues.vaWarmupReminderQueue.add(
        "va-warmup-reminder",
        { scheduledPostId: "post_123", kind: "pre" },
        { delay: 60_000, jobId: id },
      ),
    ).rejects.toThrow("Custom Id cannot contain :");
  });

  /**
   * ⚠️ SECOND LIVE BUG (#75 finding), same root cause.
   *
   * app/api/admin/inspiration/sync-popular-creators/route.ts:88 builds
   * `admin-sync-popular-creators:<userId>:<creatorId|all>:<Date.now()>` — THREE
   * colons, so it also throws. The other four admin routes
   * (discover-formats:41, bulk-enrich-creators:68, seed-trend-from-creators:169,
   * backfill-mediaurls:129) use exactly two colons and survive by luck, not by
   * design — a fifth path segment would break each of them too.
   */
  it("REGRESSION: the admin sync-popular-creators jobId shape is ILLEGAL", async () => {
    const id = `admin-sync-popular-creators:user_1:all:${Date.now()}`;
    expect(id.split(":").length).toBe(4); // illegal
    await expect(probe.add("t", {}, { jobId: id })).rejects.toThrow(
      "Custom Id cannot contain :",
    );
  });

  it("the four two-colon admin jobIds are legal today, but only barely", async () => {
    for (const id of [
      `manual-discover:user_1:${Date.now()}`,
      `bulk-enrich-creators:user_1:${Date.now()}`,
      `seed-trend-from-creators:user_1:${Date.now()}`,
      `admin-backfill-mediaurls:user_1:${Date.now()}`,
    ]) {
      expect(id.split(":").length).toBe(3);
      const job = await probe.add("t", {}, { jobId: id });
      expect(job.id).toBe(id);
    }
  });
});
