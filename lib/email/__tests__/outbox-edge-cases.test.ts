/**
 * Edge-case + adversarial tests for lib/email/outbox.ts.
 *
 * The existing outbox.test.ts pins the happy paths (sent / SES fallback /
 * ambiguous / suppression / atomic claim). This file hunts the corners:
 *   - enqueueEmail race path: create() throws on a unique-key violation, the
 *     row is re-looked-up and treated as deduped; a real failure re-throws.
 *   - drainOutbox ordering (createdAt asc) + default/override batch size.
 *   - drainOutbox over a MIXED batch (sent + suppressed + ambiguous + skipped)
 *     tallies every bucket and never lets one bad row abort the batch.
 *   - the per-row processing exception path (processOutboxRow itself throwing)
 *     is counted as failed and does not poison sibling rows.
 *   - empty-table drain is a clean zero result.
 *   - normaliseEmail trims + lowercases (including surrounding whitespace).
 *
 * Prisma + alerts are mocked; provider chains are injected so no network/DB.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { prismaMock, recordAlertMock } = vi.hoisted(() => ({
  prismaMock: {
    emailOutbox: {
      findUnique: vi.fn(),
      create: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    // Cost-dashboard metering (lib/usage/meter.ts) shares this mocked
    // @/lib/prisma module — present so a "sent" outcome's meterUsage call
    // resolves cleanly instead of noisily exercising real fail-open.
    usageMonthly: {
      upsert: vi.fn().mockResolvedValue({}),
    },
  },
  recordAlertMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: recordAlertMock,
  }),
);

import { enqueueEmail, drainOutbox, normaliseEmail } from "../outbox";
import type { EmailProvider, EmailProviderSendResult } from "../providers";

function stubProvider(
  name: "resend" | "ses",
  result: EmailProviderSendResult,
): EmailProvider {
  return { name, send: vi.fn().mockResolvedValue(result) };
}

function outboxRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "outbox-1",
    messageKey: "post-success:post-1",
    to: "user@example.com",
    subject: "subj",
    htmlBody: "<p>hi</p>",
    status: "PENDING",
    attempts: [],
    createdAt: new Date("2026-06-01T00:00:00.000Z"),
    sentAt: null,
    failedAt: null,
    provider: null,
    providerMessageId: null,
    lastError: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default: claim succeeds (this drainer wins each row).
  prismaMock.emailOutbox.updateMany.mockResolvedValue({ count: 1 });
});

// ─── normaliseEmail ──────────────────────────────────────────────────────────

describe("normaliseEmail", () => {
  it("trims surrounding whitespace AND lowercases", () => {
    expect(normaliseEmail("  Foo@Bar.COM  ")).toBe("foo@bar.com");
  });

  it("is idempotent on an already-normalised address", () => {
    expect(normaliseEmail("foo@bar.com")).toBe("foo@bar.com");
  });

  it("leaves the local-part casing collapsed (Postgres '=' is case-sensitive)", () => {
    // The whole point: a mixed-case stored row would never match a lowercased
    // lookup, so both sides must be lowercased.
    expect(normaliseEmail("MixEd.Case@Example.com")).toBe(
      "mixed.case@example.com",
    );
  });
});

// ─── enqueueEmail race / dedup paths ────────────────────────────────────────

describe("enqueueEmail — unique-key race handling", () => {
  it("treats a create() unique-violation as deduped by re-looking-up the row", async () => {
    // Read-then-write race: findUnique misses, but a parallel writer inserts
    // the row before our create(). create() throws; the catch re-reads and
    // returns the existing row as deduped instead of surfacing the error.
    prismaMock.emailOutbox.findUnique
      .mockResolvedValueOnce(null) // initial miss
      .mockResolvedValueOnce({ id: "raced-1" }); // post-throw re-read finds it
    prismaMock.emailOutbox.create.mockRejectedValueOnce(
      new Error("Unique constraint failed on the fields: (`messageKey`)"),
    );

    const r = await enqueueEmail({
      messageKey: "post-success:raced",
      to: "u@example.com",
      subject: "s",
      html: "<p>h</p>",
    });

    expect(r).toEqual({ outboxId: "raced-1", deduped: true });
  });

  it("re-throws when create() fails for a reason OTHER than a dup (no row appears on re-read)", async () => {
    prismaMock.emailOutbox.findUnique
      .mockResolvedValueOnce(null) // initial miss
      .mockResolvedValueOnce(null); // re-read STILL misses → not a dup
    prismaMock.emailOutbox.create.mockRejectedValueOnce(
      new Error("connection terminated unexpectedly"),
    );

    await expect(
      enqueueEmail({
        messageKey: "post-success:boom",
        to: "u@example.com",
        subject: "s",
        html: "<p>h</p>",
      }),
    ).rejects.toThrow(/connection terminated/);
  });

  it("never calls create() when the row already exists on the first read", async () => {
    prismaMock.emailOutbox.findUnique.mockResolvedValueOnce({ id: "exist-1" });
    const r = await enqueueEmail({
      messageKey: "post-success:exist",
      to: "u@example.com",
      subject: "s",
      html: "<p>h</p>",
    });
    expect(r).toEqual({ outboxId: "exist-1", deduped: true });
    expect(prismaMock.emailOutbox.create).not.toHaveBeenCalled();
  });
});

// ─── drainOutbox ordering + batch size ──────────────────────────────────────

describe("drainOutbox — query shape (ordering + batch size)", () => {
  it("selects PENDING (oldest-first) with the default batch size of 50", async () => {
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([]);
    await drainOutbox({ providers: [stubProvider("resend", { status: "sent", providerMessageId: "x" })] });

    const arg = prismaMock.emailOutbox.findMany.mock.calls[0][0];
    expect(arg.orderBy).toEqual({ createdAt: "asc" });
    expect(arg.take).toBe(50);
  });

  it("both arms of the batch query are index-readable (no scan of every sent email)", async () => {
    // 2026-11-16 audit, finding W3: `startsWith` alone made this OR a sequential
    // scan of the whole table once a minute. The stale-claim arm must carry the
    // range that says the same thing in a form the [status, createdAt] index
    // can use, and keep `startsWith` as the exact filter.
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([]);
    await drainOutbox({ providers: [stubProvider("resend", { status: "sent", providerMessageId: "x" })] });

    expect(prismaMock.emailOutbox.findMany).toHaveBeenCalledTimes(1);
    const { where } = prismaMock.emailOutbox.findMany.mock.calls[0][0];
    expect(where.OR).toHaveLength(2);
    expect(where.OR[0]).toEqual({ status: "PENDING" });
    expect(where.OR[1].status).toEqual({ gte: "SENDING", lt: "SENDINH", startsWith: "SENDING" });
    expect(where.OR[1].createdAt.lt).toBeInstanceOf(Date);
  });

  it("honours a caller-supplied batchSize override", async () => {
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([]);
    await drainOutbox({
      batchSize: 5,
      providers: [stubProvider("resend", { status: "sent", providerMessageId: "x" })],
    });
    expect(prismaMock.emailOutbox.findMany.mock.calls[0][0].take).toBe(5);
  });

  it("returns an all-zero result when the table is empty (no provider calls)", async () => {
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([]);
    const resend = stubProvider("resend", { status: "sent", providerMessageId: "x" });
    const result = await drainOutbox({ providers: [resend] });
    expect(result).toEqual({ sent: 0, failed: 0, unknown: 0, retried: 0, skipped: 0 });
    expect(resend.send).not.toHaveBeenCalled();
  });
});

// ─── drainOutbox mixed batch ────────────────────────────────────────────────

describe("drainOutbox — mixed batch tallies every bucket, one row can't abort the rest", () => {
  it("counts sent + suppressed(failed) + unknown + skipped independently in a single drain", async () => {
    const rowSent = outboxRow({ id: "r-sent", to: "sent@example.com", createdAt: new Date(1) });
    const rowSuppressed = outboxRow({ id: "r-supp", to: "bounce@example.com", createdAt: new Date(2) });
    const rowAmbiguous = outboxRow({ id: "r-amb", to: "amb@example.com", createdAt: new Date(3) });
    const rowSkipped = outboxRow({ id: "r-skip", to: "skip@example.com", createdAt: new Date(4) });

    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([
      rowSent,
      rowSuppressed,
      rowAmbiguous,
      rowSkipped,
    ]);

    // Claim: win the first three, LOSE the race on the fourth.
    prismaMock.emailOutbox.updateMany
      .mockResolvedValueOnce({ count: 1 }) // r-sent claimed
      .mockResolvedValueOnce({ count: 1 }) // r-supp claimed
      .mockResolvedValueOnce({ count: 1 }) // r-amb claimed
      .mockResolvedValueOnce({ count: 0 }); // r-skip lost

    // Suppression lookups, in claim order (skipped row never reaches lookup).
    prismaMock.user.findFirst
      .mockResolvedValueOnce(null) // sent → not suppressed
      .mockResolvedValueOnce({ emailDeliveryStatus: "bounced" }) // supp → suppressed
      .mockResolvedValueOnce(null); // amb → not suppressed

    const resend = stubProvider("resend", { status: "sent", providerMessageId: "ok" });
    // Override per-call: first claimed-non-suppressed row sends OK, the
    // ambiguous one times out.
    (resend.send as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ status: "sent", providerMessageId: "ok" })
      .mockResolvedValueOnce({ status: "ambiguous", error: "ETIMEDOUT" });

    const result = await drainOutbox({ providers: [resend] });

    expect(result).toEqual({ sent: 1, failed: 1, unknown: 1, retried: 0, skipped: 1 });
    // The skipped row never triggered a suppression lookup (claim lost first).
    expect(prismaMock.user.findFirst).toHaveBeenCalledTimes(3);
  });

  it("a row whose processing throws is counted failed + alerted, siblings still process", async () => {
    const rowBad = outboxRow({ id: "r-bad", createdAt: new Date(1) });
    const rowGood = outboxRow({ id: "r-good", to: "good@example.com", createdAt: new Date(2) });
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([rowBad, rowGood]);

    // First row's suppression lookup throws AFTER the claim — this escapes
    // processOutboxRow's provider loop because the lookup is before the
    // try/catch boundary the drain relies on; the drain's own catch records an
    // alert and counts it failed.
    prismaMock.user.findFirst
      .mockRejectedValueOnce(new Error("DB blip on row-bad"))
      .mockResolvedValueOnce(null); // good row not suppressed

    const resend = stubProvider("resend", { status: "sent", providerMessageId: "ok" });

    const result = await drainOutbox({ providers: [resend] });

    // Bad row failed, good row sent — the batch was NOT aborted by the throw.
    expect(result.failed).toBe(1);
    expect(result.sent).toBe(1);
    expect(recordAlertMock).toHaveBeenCalled();
  });
});

// ─── canDrainEmailOutbox gate (real-env path, no injected providers) ────────

describe("drainOutbox — primary-provider gate when providers are NOT injected", () => {
  const ORIGINAL = process.env.RESEND_API_KEY;
  beforeEach(() => {
    prismaMock.emailOutbox.count.mockResolvedValue(0);
  });
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = ORIGINAL;
  });

  it("skips the drain (leaves rows PENDING) when RESEND_API_KEY is absent — no findMany", async () => {
    delete process.env.RESEND_API_KEY;
    const result = await drainOutbox(); // no injected providers → real gate applies
    expect(result).toEqual({ sent: 0, failed: 0, unknown: 0, retried: 0, skipped: 0 });
    expect(prismaMock.emailOutbox.findMany).not.toHaveBeenCalled();
  });

  it("a whitespace-only RESEND_API_KEY does NOT pass the gate (trim guard)", async () => {
    process.env.RESEND_API_KEY = "   ";
    const result = await drainOutbox();
    expect(prismaMock.emailOutbox.findMany).not.toHaveBeenCalled();
    expect(result.sent).toBe(0);
  });
});
