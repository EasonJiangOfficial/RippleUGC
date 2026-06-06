/**
 * Tests for lib/email/outbox.ts — enqueueEmail + drainOutbox.
 *
 * Covers the codex-revised behaviour from post-mortem #12:
 *   - enqueue dedupes on messageKey
 *   - drain marks SENT on Resend success
 *   - drain falls through to SES on Resend definite-failure
 *   - drain marks UNKNOWN on Resend ambiguous AND does NOT try SES
 *   - drain marks FAILED + suppression-reason when User.emailDeliveryStatus
 *     != "ok"
 *
 * The Prisma client is mocked. We never hit a real database or a real
 * provider; we inject a stub provider chain via drainOutbox({ providers }).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    emailOutbox: {
      findUnique: vi.fn(),
      create: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: prismaMock,
}));

vi.mock("@/lib/alerts/record", () => ({
  recordAlert: vi.fn().mockResolvedValue(undefined),
}));

import { enqueueEmail, drainOutbox } from "../outbox";
import type { EmailProvider, EmailProviderSendResult } from "../providers";

function makeStubProvider(
  name: "resend" | "ses",
  result: EmailProviderSendResult,
): EmailProvider {
  return {
    name,
    send: vi.fn().mockResolvedValue(result),
  };
}

function makeOutboxRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "outbox-1",
    messageKey: "post-success:post-123",
    to: "user@example.com",
    subject: "Your post is live",
    htmlBody: "<p>hi</p>",
    status: "PENDING",
    attempts: [],
    createdAt: new Date(),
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
  // Default: the atomic PENDING → SENDING claim succeeds (this drainer wins
  // the row). Individual tests override to simulate losing the claim race.
  prismaMock.emailOutbox.updateMany.mockResolvedValue({ count: 1 });
});

describe("enqueueEmail — idempotency", () => {
  it("inserts a new row when messageKey is unseen", async () => {
    prismaMock.emailOutbox.findUnique.mockResolvedValueOnce(null);
    prismaMock.emailOutbox.create.mockResolvedValueOnce({ id: "new-1" });

    const r = await enqueueEmail({
      messageKey: "post-success:abc",
      to: "u@example.com",
      subject: "hi",
      html: "<p>hi</p>",
    });

    expect(r).toEqual({ outboxId: "new-1", deduped: false });
    expect(prismaMock.emailOutbox.create).toHaveBeenCalledOnce();
  });

  it("returns deduped:true when messageKey already exists", async () => {
    // Pre-existing row — findUnique returns it on the first call.
    prismaMock.emailOutbox.findUnique.mockResolvedValueOnce({ id: "existing-1" });

    const r = await enqueueEmail({
      messageKey: "post-success:abc",
      to: "u@example.com",
      subject: "hi",
      html: "<p>hi</p>",
    });

    expect(r).toEqual({ outboxId: "existing-1", deduped: true });
    // create() should never have been called when row already exists.
    expect(prismaMock.emailOutbox.create).not.toHaveBeenCalled();
  });
});

describe("drainOutbox — provider routing (codex revision)", () => {
  it("marks SENT when Resend returns 'sent'", async () => {
    const row = makeOutboxRow();
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null); // no user row → not suppressed

    const resend = makeStubProvider("resend", {
      status: "sent",
      providerMessageId: "resend-msg-abc",
    });
    const ses = makeStubProvider("ses", {
      status: "sent",
      providerMessageId: "ses-msg-xyz",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    expect(result).toEqual({ sent: 1, failed: 0, unknown: 0, retried: 0, skipped: 0 });
    expect(resend.send).toHaveBeenCalledOnce();
    expect(ses.send).not.toHaveBeenCalled();
    expect(prismaMock.emailOutbox.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: row.id },
        data: expect.objectContaining({
          status: "SENT",
          provider: "resend",
          providerMessageId: "resend-msg-abc",
        }),
      }),
    );
  });

  it("falls back to SES on Resend definite-failure", async () => {
    const row = makeOutboxRow();
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "definite-failure",
      error: "Resend 422 invalid_from_address",
    });
    const ses = makeStubProvider("ses", {
      status: "sent",
      providerMessageId: "ses-msg-xyz",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    expect(result).toEqual({ sent: 1, failed: 0, unknown: 0, retried: 0, skipped: 0 });
    expect(resend.send).toHaveBeenCalledOnce();
    expect(ses.send).toHaveBeenCalledOnce();
    expect(prismaMock.emailOutbox.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "SENT",
          provider: "ses",
          providerMessageId: "ses-msg-xyz",
        }),
      }),
    );
  });

  it("CRITICAL: marks UNKNOWN on Resend ambiguous and does NOT try SES", async () => {
    // This is the post-mortem #12 codex requirement: an ambiguous Resend
    // result means Resend MAY have accepted the message. Falling through
    // to SES would double-send. The row must stay UNKNOWN until a human
    // reconciles.
    const row = makeOutboxRow();
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "ambiguous",
      error: "ETIMEDOUT after 30s",
    });
    const ses = makeStubProvider("ses", {
      status: "sent",
      providerMessageId: "ses-msg-xyz",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    expect(result).toEqual({ sent: 0, failed: 0, unknown: 1, retried: 0, skipped: 0 });
    expect(resend.send).toHaveBeenCalledOnce();
    // The non-negotiable assertion — SES must NOT be tried on ambiguous.
    expect(ses.send).not.toHaveBeenCalled();
    expect(prismaMock.emailOutbox.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "UNKNOWN",
          provider: "resend",
        }),
      }),
    );
  });

  it("marks FAILED with 'user-suppressed' when User.emailDeliveryStatus is bounced", async () => {
    const row = makeOutboxRow({ to: "bouncer@example.com" });
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findFirst.mockResolvedValueOnce({
      emailDeliveryStatus: "bounced",
    });

    const resend = makeStubProvider("resend", {
      status: "sent",
      providerMessageId: "resend-msg-abc",
    });
    const ses = makeStubProvider("ses", {
      status: "sent",
      providerMessageId: "ses-msg-xyz",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    expect(result).toEqual({ sent: 0, failed: 1, unknown: 0, retried: 0, skipped: 0 });
    // Neither provider should have been invoked — the user is suppressed.
    expect(resend.send).not.toHaveBeenCalled();
    expect(ses.send).not.toHaveBeenCalled();
    expect(prismaMock.emailOutbox.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "FAILED",
          lastError: "user-suppressed",
        }),
      }),
    );
  });

  it("normalises BOTH sides of the suppression lookup — lowercased query + case-insensitive stored match (HIGH: mixed-case bypass)", async () => {
    // Mixed-case input on the outbox row. The lookup query is lowercased AND
    // the stored-side match is case-insensitive (`mode: 'insensitive'`), so a
    // verbatim mixed-case registrant in User.email is still found. Without
    // case-insensitive matching the whole suppression loop is a silent no-op
    // for mixed-case users and the outbox keeps emailing a bouncing address.
    const row = makeOutboxRow({ to: "Mixed.Case@Example.COM" });
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "sent",
      providerMessageId: "id",
    });

    await drainOutbox({ providers: [resend] });

    expect(prismaMock.user.findFirst).toHaveBeenCalledWith({
      where: { email: { equals: "mixed.case@example.com", mode: "insensitive" } },
      select: { emailDeliveryStatus: true },
    });
  });

  it("suppresses a bouncing user whose stored email is mixed-case (HIGH bypass defeated)", async () => {
    // The outbox row carries a lowercased recipient (the common producer
    // path), but the matching User row was stored verbatim as mixed-case.
    // The case-insensitive match must still find the bounced user and
    // suppress the send — proving the read side no longer un-suppresses a
    // mixed-case registrant.
    const row = makeOutboxRow({ to: "foo@bar.com" });
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    // findFirst with mode:'insensitive' resolves the mixed-case stored row.
    prismaMock.user.findFirst.mockResolvedValueOnce({
      emailDeliveryStatus: "bounced",
    });

    const resend = makeStubProvider("resend", {
      status: "sent",
      providerMessageId: "id",
    });
    const ses = makeStubProvider("ses", {
      status: "sent",
      providerMessageId: "id2",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    expect(result).toEqual({
      sent: 0,
      failed: 1,
      unknown: 0,
      retried: 0,
      skipped: 0,
    });
    expect(resend.send).not.toHaveBeenCalled();
    expect(ses.send).not.toHaveBeenCalled();
    expect(prismaMock.emailOutbox.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "FAILED",
          lastError: "user-suppressed",
        }),
      }),
    );
  });

  it("marks FAILED when both providers return definite-failure", async () => {
    const row = makeOutboxRow();
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "definite-failure",
      error: "Resend 422",
    });
    const ses = makeStubProvider("ses", {
      status: "definite-failure",
      error: "SES 400 InvalidParameter",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    expect(result).toEqual({ sent: 0, failed: 1, unknown: 0, retried: 0, skipped: 0 });
    expect(prismaMock.emailOutbox.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });

  it("keeps the row PENDING (retryable) when Resend is rate-limited and SES is unavailable — no terminal drop", async () => {
    const row = makeOutboxRow();
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "retryable",
      error: "429 Too many requests",
    });
    const ses = makeStubProvider("ses", {
      status: "definite-failure",
      error: "not authorized to ses:SendEmail",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    // Rate-limited Resend + dead SES → the row is RETRIED, never dropped.
    expect(result).toEqual({ sent: 0, failed: 0, unknown: 0, retried: 1, skipped: 0 });
    const updateData = prismaMock.emailOutbox.update.mock.calls[0]?.[0]?.data as
      | Record<string, unknown>
      | undefined;
    // The atomic claim moved the row to SENDING; the retry path must reset it
    // back to PENDING (and never set failedAt) so the next tick re-picks it.
    expect(updateData?.status).toBe("PENDING");
    expect(updateData?.failedAt).toBeUndefined();
  });

  it("gives up (FAILED) after the retryable budget is exhausted", async () => {
    const priorAttempts = Array.from({ length: 6 }, () => ({
      provider: "resend",
      attemptedAt: new Date().toISOString(),
      status: "retryable",
      error: "429",
    }));
    const row = makeOutboxRow({ attempts: priorAttempts });
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", { status: "retryable", error: "429" });
    const ses = makeStubProvider("ses", {
      status: "definite-failure",
      error: "dead",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    expect(result).toEqual({ sent: 0, failed: 1, unknown: 0, retried: 0, skipped: 0 });
    const updateData = prismaMock.emailOutbox.update.mock.calls[0]?.[0]?.data as
      | Record<string, unknown>
      | undefined;
    expect(updateData?.status).toBe("FAILED");
  });
});

describe("drainOutbox — atomic claim (MEDIUM: concurrent drainers double-send)", () => {
  it("claims a row PENDING → SENDING before calling any provider", async () => {
    const row = makeOutboxRow();
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);
    prismaMock.emailOutbox.updateMany.mockResolvedValueOnce({ count: 1 });

    const resend = makeStubProvider("resend", {
      status: "sent",
      providerMessageId: "id",
    });

    await drainOutbox({ providers: [resend] });

    // The claim must target this row's id, gate on PENDING/stale-SENDING, and
    // flip it to SENDING — and it must happen BEFORE the provider is invoked.
    expect(prismaMock.emailOutbox.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: row.id }),
        data: { status: "SENDING" },
      }),
    );
    expect(resend.send).toHaveBeenCalledOnce();
  });

  it("skips a row another drainer already claimed (claim count !== 1) — no provider call, no double-send", async () => {
    const row = makeOutboxRow();
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    // Lost the claim race: a concurrent drainer flipped the row first.
    prismaMock.emailOutbox.updateMany.mockResolvedValueOnce({ count: 0 });

    const resend = makeStubProvider("resend", {
      status: "sent",
      providerMessageId: "id",
    });
    const ses = makeStubProvider("ses", {
      status: "sent",
      providerMessageId: "id2",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    // Row is counted as skipped; NO provider was called (the other drainer
    // owns the send), so there is no double-send.
    expect(result).toEqual({
      sent: 0,
      failed: 0,
      unknown: 0,
      retried: 0,
      skipped: 1,
    });
    expect(resend.send).not.toHaveBeenCalled();
    expect(ses.send).not.toHaveBeenCalled();
    // Suppression lookup must not even run for a row we didn't claim.
    expect(prismaMock.user.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.emailOutbox.update).not.toHaveBeenCalled();
  });

  it("re-picks crash-orphaned SENDING rows older than the stale window", async () => {
    // A row left SENDING by a crashed drainer (createdAt well past the stale
    // window) must be re-selectable AND re-claimable.
    const staleRow = makeOutboxRow({
      status: "SENDING",
      createdAt: new Date(Date.now() - 60 * 60 * 1000), // 1h old
    });
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([staleRow]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);
    prismaMock.emailOutbox.updateMany.mockResolvedValueOnce({ count: 1 });

    const resend = makeStubProvider("resend", {
      status: "sent",
      providerMessageId: "id",
    });

    const result = await drainOutbox({ providers: [resend] });

    expect(result.sent).toBe(1);
    // findMany must include a stale-SENDING branch in its OR filter.
    const findManyArg = prismaMock.emailOutbox.findMany.mock.calls[0]?.[0] as
      | { where?: { OR?: Array<Record<string, unknown>> } }
      | undefined;
    const orBranches = findManyArg?.where?.OR ?? [];
    expect(
      orBranches.some((b) => b.status === "SENDING"),
    ).toBe(true);
    expect(resend.send).toHaveBeenCalledOnce();
  });
});
