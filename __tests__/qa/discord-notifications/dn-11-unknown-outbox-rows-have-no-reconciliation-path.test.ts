/**
 * discord-notifications-11 — an e-mail parked in UNKNOWN is stranded for good:
 * the design's stated recovery path ("a human resolves UNKNOWN rows via the
 * admin reconciliation path") does not exist anywhere in the app.
 *
 * The `ambiguous` branch is deliberate and correct: the provider may have
 * accepted before the timeout, so falling through to SES would double-send
 * (lib/email/outbox.ts:26-28, :535-538). The row is written UNKNOWN and a WARN
 * fires: "Outbox row left UNKNOWN after ambiguous <provider> result — manual
 * reconciliation required" (:553).
 *
 * From there, nothing:
 *   - `drainOutbox` selects only PENDING and stale-SENDING (:244-253), so an
 *     UNKNOWN row is never re-picked. It is as terminal as FAILED.
 *   - NOTHING under `app/` reads `EmailOutbox` except the Resend bounce webhook
 *     (app/api/resend/webhook/route.ts:249, :277), which writes delivery status
 *     and never lists anything. There is no admin route, no admin page, and no
 *     script that enumerates UNKNOWN rows, shows the recipient and subject, or
 *     lets anyone mark one resolved or re-send it.
 *
 * The alert's `context` carries `outboxId` and `messageKey`, so an admin can
 * learn that ONE row exists and what its id is — and then has no way to see who
 * it was for, what it said, or to do anything about it.
 *
 * WHAT THE USER IS TOLD: the recipient is told nothing, ever — they either got
 * the mail or they did not, and Ripple cannot tell which. The admin is told
 * "manual reconciliation required" and is given no place to do it. If the row
 * is `editor-withdrawal-request:<id>:<to>` or `editor-withdrawal-settled:…`,
 * the un-reconcilable message is about money.
 *
 * Repro (lane discord_notifications, db ripplev2_qa_discord_notifications,
 * WORKER_ROLES=housekeeping, no stub knobs — the ambiguous result is injected
 * through `drainOutbox`'s own `providers` option, the seam the module provides):
 *   export QA_LANE=discord_notifications QA_PORT=3101 QA_STUB_PORT=4101
 *   scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts \
 *     __tests__/qa/discord-notifications/dn-11-unknown-outbox-rows-have-no-reconciliation-path.test.ts
 *
 * Invariant broken: "NEVER FALL THROUGH ON `ambiguous`… UNKNOWN rows are
 * reconciled by a human" (lib/email/outbox.ts:460, :535-538) — the first half
 * holds, the second half has no implementation.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { drainOutbox } from "@/lib/email/outbox";
import type { EmailProvider, EmailProviderSendResult } from "@/lib/email/providers";

const KEY = "editor-withdrawal-settled:qa-dn11-request:dn11@qa.local";

async function wipe() {
  await prisma.emailOutbox.deleteMany({ where: { messageKey: KEY } });
  // Foreign non-terminal rows too — `drainOutbox()` is a global sweep and
  // `first.unknown` counts the WHOLE table, so a row a sibling hunt file left
  // PENDING is drained here and counted as this test's (measured: `expected 5
  // to be 1`, then `expected 2 to be 1`, from `f6-*` and `notify-<cuid>` rows).
  // Safe because the hunt suite is serial — see the note in dn-01.
  await prisma.emailOutbox.deleteMany({
    where: { OR: [{ status: "PENDING" }, { status: { startsWith: "SENDING" } }] },
  });
}

beforeAll(wipe);
afterAll(wipe);

const ambiguousResend: EmailProvider = {
  name: "resend",
  async send(): Promise<EmailProviderSendResult> {
    // A timeout after the request left: the provider may or may not have it.
    return { status: "ambiguous", error: "QA: request timed out after send" };
  },
};
const ses: EmailProvider = {
  name: "ses",
  async send(): Promise<EmailProviderSendResult> {
    throw new Error("the chain must never reach SES on an ambiguous result");
  },
};

describe("discord-notifications-11 — UNKNOWN outbox rows", () => {
  it("can be found and resolved by a human", async () => {
    await prisma.emailOutbox.create({
      data: {
        messageKey: KEY,
        to: "dn11@qa.local",
        subject: "Your withdrawal was paid",
        htmlBody: "<p>$50.00 was sent to your PayPal.</p>",
        status: "PENDING",
        attempts: [],
      },
    });

    const first = await drainOutbox({ providers: [ambiguousResend, ses] });
    expect(first.unknown).toBe(1);

    const row = await prisma.emailOutbox.findUniqueOrThrow({
      where: { messageKey: KEY },
      select: { status: true, lastError: true },
    });
    expect(row.status).toBe("UNKNOWN");

    // It is never re-picked, so a later tick cannot resolve it either.
    const second = await drainOutbox({ providers: [ambiguousResend, ses] });
    expect(second).toMatchObject({ sent: 0, unknown: 0, retried: 0 });

    // So a human must. Find the surface that lets them: any route or page under
    // `app/` that READS the outbox (the bounce webhook only writes).
    const readers: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "__tests__" || entry.name === "node_modules") continue;
          walk(full);
        } else if (/\.tsx?$/.test(entry.name)) {
          const text = readFileSync(full, "utf8");
          if (/emailOutbox\.(findMany|findFirst|findUnique|count|groupBy)/.test(text)) {
            readers.push(path.relative(process.cwd(), full));
          }
        }
      }
    };
    walk(path.join(process.cwd(), "app"));

    expect(readers).not.toEqual([]);
  });
});
