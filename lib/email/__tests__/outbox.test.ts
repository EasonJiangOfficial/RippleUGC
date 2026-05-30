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
    prismaMock.user.findUnique.mockResolvedValueOnce(null); // no user row → not suppressed

    const resend = makeStubProvider("resend", {
      status: "sent",
      providerMessageId: "resend-msg-abc",
    });
    const ses = makeStubProvider("ses", {
      status: "sent",
      providerMessageId: "ses-msg-xyz",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    expect(result).toEqual({ sent: 1, failed: 0, unknown: 0, retried: 0 });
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
    prismaMock.user.findUnique.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "definite-failure",
      error: "Resend 422 invalid_from_address",
    });
    const ses = makeStubProvider("ses", {
      status: "sent",
      providerMessageId: "ses-msg-xyz",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    expect(result).toEqual({ sent: 1, failed: 0, unknown: 0, retried: 0 });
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
    prismaMock.user.findUnique.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "ambiguous",
      error: "ETIMEDOUT after 30s",
    });
    const ses = makeStubProvider("ses", {
      status: "sent",
      providerMessageId: "ses-msg-xyz",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    expect(result).toEqual({ sent: 0, failed: 0, unknown: 1, retried: 0 });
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
    prismaMock.user.findUnique.mockResolvedValueOnce({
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

    expect(result).toEqual({ sent: 0, failed: 1, unknown: 0, retried: 0 });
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

  it("lowercases the recipient before User suppression lookup (codex #13)", async () => {
    // Mixed-case input on the outbox row. The lookup MUST be against
    // the lowercased address because Postgres `=` is case-sensitive.
    const row = makeOutboxRow({ to: "Mixed.Case@Example.COM" });
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findUnique.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "sent",
      providerMessageId: "id",
    });

    await drainOutbox({ providers: [resend] });

    expect(prismaMock.user.findUnique).toHaveBeenCalledWith({
      where: { email: "mixed.case@example.com" },
      select: { emailDeliveryStatus: true },
    });
  });

  it("marks FAILED when both providers return definite-failure", async () => {
    const row = makeOutboxRow();
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findUnique.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "definite-failure",
      error: "Resend 422",
    });
    const ses = makeStubProvider("ses", {
      status: "definite-failure",
      error: "SES 400 InvalidParameter",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    expect(result).toEqual({ sent: 0, failed: 1, unknown: 0, retried: 0 });
    expect(prismaMock.emailOutbox.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });

  it("keeps the row PENDING (retryable) when Resend is rate-limited and SES is unavailable — no terminal drop", async () => {
    const row = makeOutboxRow();
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findUnique.mockResolvedValueOnce(null);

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
    expect(result).toEqual({ sent: 0, failed: 0, unknown: 0, retried: 1 });
    const updateData = prismaMock.emailOutbox.update.mock.calls[0]?.[0]?.data as
      | Record<string, unknown>
      | undefined;
    expect(updateData?.status).toBeUndefined(); // status stays PENDING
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
    prismaMock.user.findUnique.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", { status: "retryable", error: "429" });
    const ses = makeStubProvider("ses", {
      status: "definite-failure",
      error: "dead",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    expect(result).toEqual({ sent: 0, failed: 1, unknown: 0, retried: 0 });
    const updateData = prismaMock.emailOutbox.update.mock.calls[0]?.[0]?.data as
      | Record<string, unknown>
      | undefined;
    expect(updateData?.status).toBe("FAILED");
  });
});
