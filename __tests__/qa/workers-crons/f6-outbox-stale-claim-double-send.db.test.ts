/**
 * workers-crons F6 — lib/email/outbox.ts drainOutbox: the crash-orphan re-claim
 * keys on `createdAt < now - SENDING_STALE_MS` (10 min), NOT on when the row was
 * claimed. A row older than 10 minutes that drainer A just flipped PENDING→SENDING
 * is therefore claimable by drainer B in the same instant — B's updateMany
 * matches `{status: SENDING, createdAt < stale}` with count 1 — and both send.
 *
 * Lane DB + an injected provider (no network). Expected: RED (duplicate sends
 * for the aged backlog; the fresh-row control stays single-send).
 * Run: scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/f6-outbox-stale-claim-double-send.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { drainOutbox } from "@/lib/email/outbox";
import type { EmailProvider } from "@/lib/email/providers";

const RUN = `f6-${Date.now().toString(36)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function slowProvider(sends: Map<string, number>, delayMs: number): EmailProvider {
  return {
    name: "qa-slow-resend",
    // `input` is annotated because the object literal is cast to EmailProvider
    // only AFTER it is built, so it gets no contextual type and `input` would be
    // an implicit `any` (TS7006). `messageKey` is the only field this fake reads.
    send: async (input: { messageKey: string }) => {
      sends.set(input.messageKey, (sends.get(input.messageKey) ?? 0) + 1);
      await sleep(delayMs);
      return { status: "sent", providerMessageId: `qa-${input.messageKey}` };
    },
  } as unknown as EmailProvider;
}

async function seedRows(tag: string, n: number, ageMs: number) {
  const createdAt = new Date(Date.now() - ageMs);
  for (let i = 0; i < n; i++) {
    await prisma.emailOutbox.create({
      data: {
        messageKey: `${RUN}:${tag}:${i}`,
        to: `${RUN}-${tag}-${i}@qa.invalid`,
        subject: `qa ${tag} ${i}`,
        htmlBody: "<p>qa</p>",
        attempts: [],
        status: "PENDING",
        createdAt,
      },
    });
  }
}

beforeAll(async () => {
  await prisma.emailOutbox.deleteMany({ where: { messageKey: { startsWith: "f6-" } } });
});
afterAll(async () => {
  await prisma.emailOutbox.deleteMany({ where: { messageKey: { startsWith: RUN } } });
  await prisma.$disconnect();
});

describe("F6 two overlapping drains", () => {
  it("control: FRESH rows are single-send (the per-row CAS holds)", async () => {
    await seedRows("fresh", 20, 0);
    const sends = new Map<string, number>();
    const providers = [slowProvider(sends, 120)];
    await Promise.all([
      drainOutbox({ batchSize: 50, providers }),
      drainOutbox({ batchSize: 50, providers }),
    ]);
    const dup = [...sends.entries()].filter(([k, v]) => k.includes(":fresh:") && v > 1);
    expect(dup).toEqual([]);
    const rows = await prisma.emailOutbox.findMany({ where: { messageKey: { startsWith: `${RUN}:fresh:` } }, select: { status: true } });
    expect(rows.every((r) => r.status === "SENT")).toBe(true);
  }, 60_000);

  it("AGED backlog (createdAt 11 min ago): drainer B re-claims A's in-flight rows -> DOUBLE SEND", async () => {
    await seedRows("aged", 20, 11 * 60_000);
    const sends = new Map<string, number>();
    const providers = [slowProvider(sends, 120)];
    await Promise.all([
      drainOutbox({ batchSize: 50, providers }),
      drainOutbox({ batchSize: 50, providers }),
    ]);
    const perRow = [...sends.entries()].filter(([k]) => k.includes(":aged:")).map(([, v]) => v);
    // Every aged row must reach the provider exactly once.
    expect(perRow.filter((v) => v > 1)).toEqual([]);
  }, 60_000);
});
