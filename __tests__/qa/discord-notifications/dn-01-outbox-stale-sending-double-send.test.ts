/**
 * discord-notifications-01 — the outbox's "atomic claim" is not atomic against
 * an aged row: two drainers both claim it and BOTH call a provider.
 *
 * `drainOutbox` selects `PENDING` rows OR `SENDING` rows whose **createdAt** is
 * older than `SENDING_STALE_MS` (lib/email/outbox.ts:243-253) and re-uses the
 * SAME predicate for the per-row claim (:267-281). The docblock at :239-242
 * calls that claim "the migration-free equivalent of SELECT … FOR UPDATE SKIP
 * LOCKED" and says "only the claim winner proceeds".
 *
 * It is not, because the predicate is time-invariant with respect to the CLAIM.
 * `EmailOutbox` has no `updatedAt`/`claimedAt` column (the comment at :189-192
 * says so), so "stale" is measured from `createdAt` — a value the claim does
 * not move. For any row older than 10 minutes:
 *
 *   drainer A: findMany → row; claim (PENDING → SENDING) count=1; provider call…
 *   drainer B: findMany → the SAME row (status SENDING, createdAt still old);
 *              claim (SENDING∧stale → SENDING) count=1; provider call.
 *
 * Both count===1. Nothing skips. The row is sent twice.
 *
 * That is not a hypothetical second replica: `worker/email-outbox.ts:53-54` sets
 * `stalledInterval` 5 min / `maxStalledCount` 2, so BullMQ re-runs a tick whose
 * first run is still alive and inside a slow provider call — the exact shape.
 *
 * Resend's `Idempotency-Key` (= messageKey) hides it. The SES fallback has no
 * idempotency at all, so the moment Resend is systemically down and the chain
 * rides SES — the documented degraded mode, lib/email/outbox.ts:29-34 — the
 * duplicate is a real second delivery. This test drives exactly that: the
 * primary answers a systemic definite-failure, the fallback records its calls.
 *
 * Money-adjacency: the withdrawal-request and withdrawal-settled mails go
 * through this outbox (lib/editor/withdrawal-notify.ts:292, :418), so the
 * duplicate is a second "you were paid" / "money was requested" mail.
 *
 * Repro (lane discord_notifications, db ripplev2_qa_discord_notifications,
 * WORKER_ROLES=housekeeping, no stub knobs needed):
 *   export QA_LANE=discord_notifications QA_PORT=3101 QA_STUB_PORT=4101
 *   scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts \
 *     __tests__/qa/discord-notifications/dn-01-outbox-stale-sending-double-send.test.ts
 *
 * Invariant broken: "only the claim winner proceeds — no provider call, no
 * double-send" (lib/email/outbox.ts:261-266).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { drainOutbox } from "@/lib/email/outbox";
import type {
  EmailProvider,
  EmailProviderSendArgs,
  EmailProviderSendResult,
} from "@/lib/email/providers";

const KEY = "qa-dn01:double-send";
const TO = "dn01-editor@qa.local";

async function wipe() {
  await prisma.emailOutbox.deleteMany({ where: { messageKey: KEY } });
  await prisma.user.deleteMany({ where: { email: TO } });
  // ⛔ AND EVERY FOREIGN NON-TERMINAL ROW. `drainOutbox()` is a GLOBAL sweep —
  // it takes every PENDING (and crash-orphaned SENDING) row in the table and
  // reports one set of counters for all of them. There is no per-caller filter
  // to pass, so a test that asserts "my one event was delivered once" is really
  // asserting over the whole table, and any row a sibling hunt file left behind
  // is delivered and counted here. Measured on this tree, three different runs,
  // three different squatters: `f6-…:fresh:*`, `post-success:bw-*`, and
  // `notify-<cuid>` (lib/notification-service.ts:894) — each producing a red
  // that names THIS file and has nothing to do with the defect it pins.
  // The hunt suite is serial (`fileParallelism: false`, vitest.qa.config.ts), so
  // no sibling can insert while this file runs: owning the table for the
  // duration is deterministic, and it weakens nothing — the assertions below
  // still demand exactly one send of exactly this key.
  await prisma.emailOutbox.deleteMany({
    where: { OR: [{ status: "PENDING" }, { status: { startsWith: "SENDING" } }] },
  });
}

beforeAll(wipe);
afterAll(wipe);

describe("discord-notifications-01 — stale-SENDING reclaim double-sends", () => {
  it("two overlapping drains both claim one aged row and BOTH send", async () => {
    // A row that has been around longer than SENDING_STALE_MS (10 min).
    // A real backlog looks exactly like this: enqueued 20 minutes ago while a
    // replica without RESEND_API_KEY was skipping the drain (outbox.ts:223-237).
    await prisma.emailOutbox.create({
      data: {
        messageKey: KEY,
        to: TO,
        subject: "Your withdrawal was paid",
        htmlBody: "<p>$120.00 was sent to your PayPal.</p>",
        status: "PENDING",
        attempts: [],
        createdAt: new Date(Date.now() - 20 * 60 * 1000),
      },
    });

    // Resend systemically down — the documented degraded mode that puts every
    // send on the fallback, where there is no idempotency key at all.
    const resend: EmailProvider = {
      name: "resend",
      async send(): Promise<EmailProviderSendResult> {
        return {
          status: "definite-failure",
          error: "QA: resend systemically down",
          failureKind: "systemic",
        };
      },
    };

    const sesCalls: EmailProviderSendArgs[] = [];
    let firstSesCallStarted: () => void;
    const sesEntered = new Promise<void>((r) => {
      firstSesCallStarted = r;
    });
    const ses: EmailProvider = {
      name: "ses",
      async send(args): Promise<EmailProviderSendResult> {
        sesCalls.push(args);
        if (sesCalls.length === 1) {
          firstSesCallStarted();
          // A slow provider call. Nothing about the bug needs it to be slow in
          // production — BullMQ's stall re-run gives the second drainer the
          // same window — but holding it open makes the race deterministic here.
          await new Promise((r) => setTimeout(r, 400));
        }
        return { status: "sent", providerMessageId: `ses-${sesCalls.length}` };
      },
    };

    const providers = [resend, ses] as const;

    // Drainer A starts and gets as far as the provider call.
    const a = drainOutbox({ providers: providers as unknown as EmailProvider[] });
    await sesEntered;

    // Drainer B is the BullMQ stall re-run (or the second replica). Its own
    // findMany + claim run while A is still inside the provider call.
    const b = drainOutbox({ providers: providers as unknown as EmailProvider[] });

    await Promise.all([a, b]);

    // What the recipient gets. One business event, one messageKey, one row.
    expect(sesCalls.map((c) => c.messageKey)).toEqual([KEY]);
    expect(sesCalls).toHaveLength(1);
  });
});
