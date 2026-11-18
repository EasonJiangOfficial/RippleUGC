/**
 * drainOutbox on REAL Postgres, after the 2026-11-16 audit made its batch query
 * index-readable (finding W3, lib/email/outbox.ts).
 *
 * The query now bounds the stale-claim arm with `status >= 'SENDING' AND status
 * < 'SENDINH'`. That range is only right if the database's collation sorts every
 * claim inside it. A mock cannot answer that; a wrong answer would strand a
 * crash-orphaned email forever. So this drives the real query against the lane
 * database (collation en_US.utf8, as production) and checks which rows a drain
 * sends: the same rows as before the change.
 *
 * Lane DB + an injected provider (no network). Expected: GREEN.
 * Run: scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/perf/outbox-drain-index.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { drainOutbox } from "@/lib/email/outbox";
import type { EmailProvider } from "@/lib/email/providers";

const RUN = `obx-${Date.now().toString(36)}`;
const MIN = 60_000;

const sent: string[] = [];
const provider = {
  name: "qa-resend",
  send: async (input: { messageKey: string }) => {
    sent.push(input.messageKey);
    return { status: "sent", providerMessageId: `qa-${input.messageKey}` };
  },
} as unknown as EmailProvider;

/** Rows are 12 minutes old, so the `createdAt` pre-filter admits every one. */
async function seed(tag: string, status: string) {
  await prisma.emailOutbox.create({
    data: {
      messageKey: `${RUN}:${tag}`,
      to: `${RUN}-${tag}@qa.invalid`,
      subject: `qa ${tag}`,
      htmlBody: "<p>qa</p>",
      attempts: [],
      status,
      createdAt: new Date(Date.now() - 12 * MIN),
    },
  });
}

const statusOf = async (tag: string) =>
  (await prisma.emailOutbox.findUniqueOrThrow({ where: { messageKey: `${RUN}:${tag}` } })).status;

beforeAll(async () => {
  // Only rows a crashed earlier run left behind (over an hour old). A run in
  // flight right now seeds rows 12 minutes old, and deleting them would fail it.
  // The drain below still claims any PENDING row in the lane DB: assertions
  // are on this run's rows only.
  await prisma.emailOutbox.deleteMany({
    where: { messageKey: { startsWith: "obx-" }, createdAt: { lt: new Date(Date.now() - 60 * MIN) } },
  });
  await seed("pending", "PENDING");
  // A drainer claimed this 11 minutes ago and died: a crash orphan.
  await seed("orphan", `SENDING:${Date.now() - 11 * MIN}:k3x9q2aa`);
  // The claim format before the timestamp and nonce existed.
  await seed("legacy", "SENDING");
  // A drainer claimed this just now and is inside the provider call.
  await seed("live", `SENDING:${Date.now()}:zz81hd0p`);
  await seed("sent", "SENT");
  await seed("failed", "FAILED");
  await seed("unknown", "UNKNOWN");
});
afterAll(async () => {
  await prisma.emailOutbox.deleteMany({ where: { messageKey: { startsWith: RUN } } });
  await prisma.$disconnect();
});

describe("drainOutbox batch query on real Postgres", () => {
  it("the collation sorts every claim inside [SENDING, SENDINH) and every other status outside", async () => {
    const [row] = await prisma.$queryRaw<Array<Record<string, boolean>>>`
      SELECT ${`SENDING:${Date.now()}:ab12cd34`} >= 'SENDING' AND ${`SENDING:${Date.now()}:ab12cd34`} < 'SENDINH' AS claim,
             'SENDING' >= 'SENDING' AND 'SENDING' < 'SENDINH' AS legacy,
             'SENDING:0:0' < 'SENDINH' AND 'SENDING:9999999999999:zzzzzzzz' < 'SENDINH' AS extremes,
             ('PENDING' >= 'SENDING' AND 'PENDING' < 'SENDINH') OR ('SENT' >= 'SENDING' AND 'SENT' < 'SENDINH')
               OR ('FAILED' >= 'SENDING' AND 'FAILED' < 'SENDINH') OR ('UNKNOWN' >= 'SENDING' AND 'UNKNOWN' < 'SENDINH') AS others`;
    expect(row).toEqual({ claim: true, legacy: true, extremes: true, others: false });
  });

  it("sends PENDING, the crash orphan and the legacy claim; leaves the live claim and settled rows alone", async () => {
    const result = await drainOutbox({ batchSize: 500, providers: [provider] });

    const mine = sent.filter((k) => k.startsWith(RUN)).sort();
    expect(mine).toEqual([`${RUN}:legacy`, `${RUN}:orphan`, `${RUN}:pending`]);
    expect(result.sent).toBeGreaterThanOrEqual(3);

    expect(await statusOf("pending")).toBe("SENT");
    expect(await statusOf("orphan")).toBe("SENT");
    expect(await statusOf("legacy")).toBe("SENT");
    // In flight with another drainer: read by the query, refused before the claim.
    expect(await statusOf("live")).toMatch(/^SENDING:\d+:zz81hd0p$/);
    expect(await statusOf("sent")).toBe("SENT");
    expect(await statusOf("failed")).toBe("FAILED");
    expect(await statusOf("unknown")).toBe("UNKNOWN");
  });
});
