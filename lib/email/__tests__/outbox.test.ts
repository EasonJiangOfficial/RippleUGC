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
    scheduledPost: { findUnique: vi.fn() },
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
    systemAlert: {
      updateMany: vi.fn(),
    },
    // Cost-dashboard metering (lib/usage/meter.ts) shares this same mocked
    // @/lib/prisma module — present so a real "sent" outcome's meterUsage
    // call resolves through a mock instead of exercising fail-open against a
    // genuinely absent DB (which would work too, but would be noisy/slow).
    usageMonthly: {
      upsert: vi.fn(),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: prismaMock,
}));

const { recordAlertMock } = vi.hoisted(() => ({
  recordAlertMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: recordAlertMock,
    computeFingerprint: (
      source: string,
      code: string,
      entityType?: string | null,
      entityId?: string | null,
    ) =>
      entityType && entityId
        ? `${source}:${code}:${entityType}:${entityId}`
        : `${source}:${code}`,
  }),
);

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
  prismaMock.systemAlert.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.usageMonthly.upsert.mockResolvedValue({});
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

  it("persists costOwnerUserId when the producer sets it (cost-dashboard attribution)", async () => {
    prismaMock.emailOutbox.findUnique.mockResolvedValueOnce(null);
    prismaMock.emailOutbox.create.mockResolvedValueOnce({ id: "new-2" });

    await enqueueEmail({
      messageKey: "post-success:def",
      to: "u@example.com",
      subject: "hi",
      html: "<p>hi</p>",
      costOwnerUserId: "user-abc",
    });

    expect(prismaMock.emailOutbox.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ costOwnerUserId: "user-abc" }),
      }),
    );
  });

  it("persists null costOwnerUserId when the producer omits it", async () => {
    prismaMock.emailOutbox.findUnique.mockResolvedValueOnce(null);
    prismaMock.emailOutbox.create.mockResolvedValueOnce({ id: "new-3" });

    await enqueueEmail({
      messageKey: "post-success:ghi",
      to: "u@example.com",
      subject: "hi",
      html: "<p>hi</p>",
    });

    expect(prismaMock.emailOutbox.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ costOwnerUserId: null }),
      }),
    );
  });
});

describe("drainOutbox — provider routing (codex revision)", () => {
  it("blocks already queued Boosted warmup mail before any provider send", async () => {
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([makeOutboxRow({ messageKey: "warmup-reminder:post-123" })]);
    prismaMock.scheduledPost.findUnique.mockResolvedValueOnce({ id: "post-123", premiumRail: true, status: "SCHEDULED", targets: [] });
    const provider = makeStubProvider("resend", { status: "sent", providerMessageId: "unused" });
    const result = await drainOutbox({ providers: [provider] });
    expect(provider.send).not.toHaveBeenCalled();
    expect(result.failed).toBe(1);
    expect(prismaMock.emailOutbox.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ lastError: "warmup-ineligible", status: "FAILED" }) }));
  });

  it("rebuilds old mixed warmup HTML with only current native accounts", async () => {
    const native = { platform: "INSTAGRAM", username: "native-current", provider: "POST_FOR_ME", userId: "u", campaignId: "c", disconnectedAt: null };
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([makeOutboxRow({ messageKey: "warmup-reminder:post-123", htmlBody: "OLD PARTNER HANDLE" })]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);
    prismaMock.scheduledPost.findUnique.mockResolvedValueOnce({ id: "post-123", userId: "u", campaignId: "c", premiumRail: false, publishTransport: null, publishHandoff: null, status: "SCHEDULED", user: { email: "user@example.com", name: "Creator", emailOnPostReminder: true }, campaign: { name: "Boosted campaign" }, targets: [native, { ...native, provider: "PARTNER", username: "partner-hidden" }].map(connectedAccount => ({ connectedAccount })) });
    const provider = makeStubProvider("resend", { status: "sent", providerMessageId: "m1" });
    await drainOutbox({ providers: [provider] });
    expect(provider.send).toHaveBeenCalledOnce();
    const html = vi.mocked(provider.send).mock.calls[0][0].html;
    expect(html).toContain("native-current");
    expect(html).not.toContain("partner-hidden");
    expect(html).not.toContain("OLD PARTNER HANDLE");
  });

  it.each([null, { email: "other@example.com", emailOnPostReminder: true }, { email: "user@example.com", emailOnPostReminder: false }])("suppresses deleted posts or changed owner preferences %j", async user => {
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([makeOutboxRow({ messageKey: "warmup-reminder:post-123" })]);
    prismaMock.scheduledPost.findUnique.mockResolvedValueOnce(user ? { id: "post-123", userId: "u", campaignId: "c", status: "SCHEDULED", premiumRail: false, publishTransport: null, publishHandoff: null, user, targets: [{ connectedAccount: { platform: "INSTAGRAM", username: "native", provider: "POST_FOR_ME", userId: "u", campaignId: "c", disconnectedAt: null } }] } : null);
    const provider = makeStubProvider("resend", { status: "sent", providerMessageId: "unused" });
    await drainOutbox({ providers: [provider] });
    expect(provider.send).not.toHaveBeenCalled();
  });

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
    expect(prismaMock.systemAlert.updateMany).toHaveBeenCalledWith({
      where: {
        fingerprint: "internal/notifications:EMAIL_PROVIDER_DOWN",
        resolvedAt: null,
      },
      data: {
        resolvedAt: expect.any(Date),
        resolvedBy: "system:email-outbox",
      },
    });
    // Cost-dashboard metering: a real "sent" outcome books ONE email/send
    // unit. This row has no costOwnerUserId (makeOutboxRow default), so it
    // falls back to system:email-unattributed rather than guessing a user
    // from the recipient address.
    expect(prismaMock.usageMonthly.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          attributionKey_month_provider_operation_model_unit: expect.objectContaining({
            attributionKey: "system:email-unattributed",
            provider: "email",
            operation: "send",
            unit: "send",
          }),
        }),
        create: expect.objectContaining({
          attributionKey: "system:email-unattributed",
          userId: null,
          quantity: BigInt(1),
        }),
      }),
    );
  });

  it("cost-dashboard: meters against the row's costOwnerUserId when set at enqueue", async () => {
    const row = makeOutboxRow({ costOwnerUserId: "user-owner-1" });
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", { status: "sent", providerMessageId: "m1" });
    await drainOutbox({ providers: [resend] });

    expect(prismaMock.usageMonthly.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          attributionKey: "user:user-owner-1",
          userId: "user-owner-1",
        }),
      }),
    );
  });

  it("cost-dashboard: a definite-failure/UNKNOWN/suppressed outcome never meters a send", async () => {
    const row = makeOutboxRow();
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "definite-failure",
      error: "bad address",
      failureKind: "recipient",
    });
    await drainOutbox({ providers: [resend] });

    expect(prismaMock.usageMonthly.upsert).not.toHaveBeenCalled();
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

    // The claim must target this row's id, COMPARE-AND-SWAP on the exact
    // status it read, and flip it to a fresh `SENDING:<claimedAt>:<nonce>` —
    // and it must happen BEFORE the provider is invoked. (The claim used to
    // re-state `{PENDING} OR {SENDING ∧ createdAt < stale}`, a predicate a
    // claim never moves, so on an aged row both drainers won it — see the
    // aged-row test below.)
    const claimArg = prismaMock.emailOutbox.updateMany.mock.calls[0]?.[0] as {
      where?: Record<string, unknown>;
      data?: { status?: string };
    };
    expect(claimArg?.where).toEqual({ id: row.id, status: "PENDING" });
    expect(claimArg?.data?.status).toMatch(/^SENDING:\d+:/);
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
      orBranches.some(
        (b) =>
          typeof b.status === "object" &&
          (b.status as { startsWith?: string } | null)?.startsWith === "SENDING",
      ),
    ).toBe(true);
    expect(resend.send).toHaveBeenCalledOnce();
  });

  it("refuses a row another drainer claimed SECONDS ago, however old the row is", async () => {
    // THE MONEY BUG (QA discord-notifications #1/#2). A 20-minute-old backlog
    // row — the shape a replica without RESEND_API_KEY leaves behind — that a
    // live drainer claimed one second ago. The old re-claim keyed on
    // `createdAt`, which a claim never moves, so this row read as a crash
    // orphan and the second drainer sent it again. On the SES fallback (no
    // idempotency key at all) that is a real second "you were paid" e-mail.
    const liveClaim = makeOutboxRow({
      status: `SENDING:${Date.now() - 1_000}:abcd1234`,
      createdAt: new Date(Date.now() - 20 * 60 * 1000),
    });
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([liveClaim]);

    const resend = makeStubProvider("resend", {
      status: "sent",
      providerMessageId: "id",
    });

    const result = await drainOutbox({ providers: [resend] });

    expect(result).toEqual({
      sent: 0,
      failed: 0,
      unknown: 0,
      retried: 0,
      skipped: 1,
    });
    // Refused BEFORE the CAS — no claim attempt, no provider call.
    expect(prismaMock.emailOutbox.updateMany).not.toHaveBeenCalled();
    expect(resend.send).not.toHaveBeenCalled();
  });

  it("re-claims a row whose CLAIM (not its createdAt) has gone stale", async () => {
    // The other half of the same rule: a drainer really did die mid-send, so
    // the claim is an hour old and the row must come back.
    const orphan = makeOutboxRow({
      status: `SENDING:${Date.now() - 60 * 60 * 1000}:deadbeef`,
      createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    });
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([orphan]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "sent",
      providerMessageId: "id",
    });

    const result = await drainOutbox({ providers: [resend] });

    expect(result.sent).toBe(1);
    // The CAS compares against the stale claim it read, so a concurrent
    // drainer holding the same value loses the race instead of tying.
    const claimArg = prismaMock.emailOutbox.updateMany.mock.calls[0]?.[0] as {
      where?: Record<string, unknown>;
    };
    expect(claimArg?.where).toEqual({ id: orphan.id, status: orphan.status });
  });
});

describe("drainOutbox — alert routing on all-providers-definite-failure (post-mortem #14)", () => {
  it("does not call a rejected subject plus SES IAM denial a recipient rejection", async () => {
    const row = makeOutboxRow({ subject: "New edit job: “Brooo\n❤️”" });
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);
    const resend = makeStubProvider("resend", { status: "definite-failure", failureKind: "recipient", error: "Invalid message subject" });
    const ses = makeStubProvider("ses", { status: "definite-failure", failureKind: "systemic", error: "User arn:aws:iam::123:user/auto-ugc is not authorized to perform ses:SendEmail on identity/x@example.com" });
    await drainOutbox({ providers: [resend, ses] });
    const codes = recordAlertMock.mock.calls.map((c) => c[0]?.code);
    expect(codes).toContain("EMAIL_DELIVERY_FAILED");
    expect(codes).not.toContain("EMAIL_RECIPIENT_REJECTED");
    const alert = recordAlertMock.mock.calls.find((c) => c[0]?.code === "EMAIL_DELIVERY_FAILED")?.[0];
    expect(alert?.message).toContain("Invalid message subject");
    expect(alert?.message).not.toContain("not authorized");
  });
  // The incident: a single bad/suppressed recipient hard-failing fired the loud
  // EMAIL_PROVIDER_DOWN ×135 as if all email was down. The fix splits the
  // terminal definite-failure branch: SYSTEMIC (provider unconfigured / auth)
  // → loud ERROR EMAIL_PROVIDER_DOWN; per-RECIPIENT (one bad address) → quiet,
  // entity-scoped WARN EMAIL_RECIPIENT_REJECTED.

  it("PER-RECIPIENT: a recipient-rejection from both providers → WARN EMAIL_RECIPIENT_REJECTED, NOT the loud EMAIL_PROVIDER_DOWN", async () => {
    const row = makeOutboxRow({ to: "Bad.Addr@Example.com" });
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "definite-failure",
      failureKind: "recipient",
      error: "422 invalid recipient address",
    });
    const ses = makeStubProvider("ses", {
      status: "definite-failure",
      failureKind: "recipient",
      error: "400 InvalidParameterValue: bad destination",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    expect(result).toEqual({ sent: 0, failed: 1, unknown: 0, retried: 0, skipped: 0 });
    // Row is FAILED (terminal — no re-enqueue).
    expect(prismaMock.emailOutbox.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }),
    );
    // The alert is the QUIET, entity-scoped recipient one — never the loud one.
    expect(recordAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "WARN",
        code: "EMAIL_RECIPIENT_REJECTED",
        entityType: "email",
        // entity-scoped + normalised so it dedupes per address and the digest
        // (ERROR+ only) never notifies — no ×135 spam.
        entityId: "bad.addr@example.com",
      }),
    );
    const codes = recordAlertMock.mock.calls.map((c) => c[0]?.code);
    expect(codes).not.toContain("EMAIL_PROVIDER_DOWN");
  });

  it("SYSTEMIC: both providers unconfigured/auth-failed → loud ERROR EMAIL_PROVIDER_DOWN naming the providers", async () => {
    const row = makeOutboxRow();
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "definite-failure",
      failureKind: "systemic",
      error: "The rippleugc.com domain is not verified.",
    });
    const ses = makeStubProvider("ses", {
      status: "definite-failure",
      failureKind: "systemic",
      error: "SES not configured",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    expect(result.failed).toBe(1);
    expect(recordAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "ERROR",
        code: "EMAIL_PROVIDER_DOWN",
        message: expect.stringContaining("systemic"),
      }),
    );
    // The message must name both providers so "fallback is unconfigured" is obvious.
    const downCall = recordAlertMock.mock.calls.find(
      (c) => c[0]?.code === "EMAIL_PROVIDER_DOWN",
    );
    expect(downCall?.[0]?.message).toContain("resend");
    expect(downCall?.[0]?.message).toContain("ses");
    expect(downCall?.[0]?.message).toContain("not verified");
  });

  it("MIXED: Resend rejects this recipient, SES is unconfigured (systemic) → NOT all-systemic → quiet recipient alert", async () => {
    // The real-world shape: Resend 422 for a bad recipient, SES systemically
    // dead (unconfigured). Because Resend WOULD have sent for a valid address,
    // the chain failed because of THIS recipient — so it stays quiet, not loud.
    const row = makeOutboxRow({ to: "nope@example.com" });
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "definite-failure",
      failureKind: "recipient",
      error: "422 invalid recipient",
    });
    const ses = makeStubProvider("ses", {
      status: "definite-failure",
      failureKind: "systemic",
      error: "SES not configured",
    });

    await drainOutbox({ providers: [resend, ses] });

    const codes = recordAlertMock.mock.calls.map((c) => c[0]?.code);
    expect(codes).toContain("EMAIL_RECIPIENT_REJECTED");
    expect(codes).not.toContain("EMAIL_PROVIDER_DOWN");
  });

  it("a definite-failure marks FAILED and is NOT re-enqueued (no retry storm)", async () => {
    const row = makeOutboxRow();
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([row]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "definite-failure",
      failureKind: "recipient",
      error: "422",
    });
    const ses = makeStubProvider("ses", {
      status: "definite-failure",
      failureKind: "recipient",
      error: "400",
    });

    await drainOutbox({ providers: [resend, ses] });

    // The terminal update sets status FAILED + failedAt and never resets to
    // PENDING — so the next drain's findMany (PENDING / stale-SENDING only)
    // can never re-pick it.
    const updateData = prismaMock.emailOutbox.update.mock.calls[0]?.[0]?.data as
      | Record<string, unknown>
      | undefined;
    expect(updateData?.status).toBe("FAILED");
    expect(updateData?.failedAt).toBeInstanceOf(Date);
  });
});

const legacyEligible = vi.hoisted(() => vi.fn());
vi.mock("../legacy-paid-migration", () => ({ legacyResubscribeStillEligible: legacyEligible }));
describe("migration resubscribe delivery recheck", () => {
  it("suppresses a queued notice after resubscription", async () => {
    legacyEligible.mockResolvedValue(false);
    prismaMock.emailOutbox.findMany.mockResolvedValue([makeOutboxRow({ messageKey: "legacy-resubscribe:u:sub_old:2000" })]);
    const provider = makeStubProvider("resend", { status: "sent", providerMessageId: "mail1" });
    const result = await drainOutbox({ providers: [provider] });
    expect(result.failed).toBe(1);
    expect(provider.send).not.toHaveBeenCalled();
    expect(prismaMock.emailOutbox.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ lastError: "legacy-resubscribe-ineligible" }) }));
  });
  it("retries eligibility read failure rather than sending stale mail or losing the claim", async () => {
    legacyEligible.mockRejectedValue(new Error("read failure"));
    prismaMock.emailOutbox.findMany.mockResolvedValue([makeOutboxRow({ messageKey: "legacy-resubscribe:u:sub_old:2000" })]);
    const provider = makeStubProvider("resend", { status: "sent", providerMessageId: "mail1" });
    const result = await drainOutbox({ providers: [provider] });
    expect(result.retried).toBe(1);
    expect(provider.send).not.toHaveBeenCalled();
    expect(prismaMock.emailOutbox.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "PENDING", lastError: "legacy-resubscribe-recheck" }) }));
  });
});
