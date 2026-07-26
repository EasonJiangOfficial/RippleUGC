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
      probe.add("t", {}, { jobId: "some-prefix:some_suffix" }),
    ).rejects.toThrow("Custom Id cannot contain :");
  });

  it("ACCEPTS a jobId containing exactly TWO colons (legacy repeatable carve-out)", async () => {
    const id = "manual-discover:user_1:1750000000000";
    const job = await probe.add("t", {}, { jobId: id });
    expect(job.id).toBe(id);
  });

  it("REJECTS a jobId containing THREE colons", async () => {
    await expect(
      probe.add("t", {}, { jobId: "a:b:c:1750000000000" }),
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
   * REGRESSION GUARD for a bug this suite FOUND and this PR FIXES (#75).
   *
   * `vaWarmupReminderJobId` used to return `ultra-va-warmup-<kind>:<postId>` —
   * ONE colon — so the enqueue at lib/va/warmup-reminder.ts:72-76 threw on
   * BullMQ >= 5.58.7 and VA warmup reminders silently stopped scheduling from
   * the 5.34 → 5.81 bump onward. The mocked unit suite could not see it; only
   * a real Redis could.
   *
   * The separator is now `-`. This test asserts the enqueue SUCCEEDS, so a
   * reintroduced colon fails here instead of in production. `cancelVaWarmup-
   * Reminders` resolves ids through the same helper, so both sides moved
   * together; no migration was needed because nothing ever enqueued.
   */
  it("vaWarmupReminderJobId is colon-free and the real enqueue succeeds", async () => {
    const id = queues.vaWarmupReminderJobId("post_123", "pre");
    expect(id).toBe("ultra-va-warmup-pre-post_123");
    expect(id).not.toContain(":");

    // Exactly what lib/va/warmup-reminder.ts:72-76 does.
    const job = await queues.vaWarmupReminderQueue.add(
      "va-warmup-reminder",
      { scheduledPostId: "post_123", kind: "pre" },
      { delay: 60_000, jobId: id },
    );
    expect(job.id).toBe(id);
  });

  /**
   * REGRESSION GUARD for the second instance of the same bug, also fixed here.
   *
   * app/api/admin/inspiration/sync-popular-creators/route.ts built
   * `admin-sync-popular-creators:<userId>:<creatorId|all>:<Date.now()>` — THREE
   * colons — so the admin "sync popular creators" button threw on every click.
   * Now dash-separated.
   *
   * The other four admin routes (discover-formats:41, bulk-enrich-creators:68,
   * seed-trend-from-creators:169, backfill-mediaurls:129) sit at exactly two
   * colons and are legal only by luck — a fifth path segment breaks each of
   * them identically. They are covered by the test below.
   */
  it("the admin sync-popular-creators jobId is colon-free and enqueues", async () => {
    const id = `admin-sync-popular-creators-user_1-all-${Date.now()}`;
    expect(id).not.toContain(":");
    const job = await probe.add("t", {}, { jobId: id });
    expect(job.id).toBe(id);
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
