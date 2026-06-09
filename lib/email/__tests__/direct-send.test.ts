/**
 * Tests for lib/email/direct-send.ts — the hot-path provider-chain sender
 * behind verification / password-reset / 2FA code emails.
 *
 * Uses injected fake providers (the same EmailProvider seam the outbox tests
 * use) to pin down the chain semantics:
 *   - first `sent` wins, later providers untouched
 *   - `retryable` (rate limit) → ONE delayed same-provider retry
 *   - `definite-failure` → immediate fall-through to the next provider
 *   - `ambiguous` → falls through too (DIVERGES from the outbox on purpose:
 *     the payload is an idempotent code; double-send beats no-send)
 *   - a provider that THROWS doesn't kill the chain
 *   - chain exhausted → DirectEmailSendError listing every attempt
 */
import { describe, it, expect, vi } from "vitest";
import {
  sendEmailNow,
  DirectEmailSendError,
} from "@/lib/email/direct-send";
import type {
  EmailProvider,
  EmailProviderSendArgs,
  EmailProviderSendResult,
} from "@/lib/email/providers";

const ARGS: EmailProviderSendArgs = {
  to: "user@example.com",
  subject: "Your code",
  html: "<b>123456</b>",
  messageKey: "verify-code-user@example.com-123456",
};

/** Fake provider returning queued results in order (or throwing). */
function fakeProvider(
  name: "resend" | "ses",
  outcomes: Array<EmailProviderSendResult | Error>,
): { provider: EmailProvider; send: ReturnType<typeof vi.fn> } {
  let i = 0;
  const send = vi.fn(async (): Promise<EmailProviderSendResult> => {
    const outcome = outcomes[Math.min(i++, outcomes.length - 1)];
    if (outcome instanceof Error) throw outcome;
    return outcome;
  });
  return { provider: { name, send }, send };
}

const sent = (): EmailProviderSendResult => ({
  status: "sent",
  providerMessageId: "msg_1",
});
const retryable = (): EmailProviderSendResult => ({
  status: "retryable",
  error: "429 rate_limit_exceeded",
});
const definiteFailure = (): EmailProviderSendResult => ({
  status: "definite-failure",
  error: "422 invalid recipient",
  failureKind: "recipient",
});
const ambiguous = (): EmailProviderSendResult => ({
  status: "ambiguous",
  error: "socket hang up",
});

describe("sendEmailNow", () => {
  it("resolves on the first provider's `sent` without touching the fallback", async () => {
    const primary = fakeProvider("resend", [sent()]);
    const fallback = fakeProvider("ses", [sent()]);
    await sendEmailNow(ARGS, {
      providers: [primary.provider, fallback.provider],
      retryDelayMs: 0,
    });
    expect(primary.send).toHaveBeenCalledTimes(1);
    expect(primary.send).toHaveBeenCalledWith(ARGS);
    expect(fallback.send).not.toHaveBeenCalled();
  });

  it("retries the SAME provider once on `retryable`, then succeeds", async () => {
    const primary = fakeProvider("resend", [retryable(), sent()]);
    const fallback = fakeProvider("ses", [sent()]);
    await sendEmailNow(ARGS, {
      providers: [primary.provider, fallback.provider],
      retryDelayMs: 0,
    });
    expect(primary.send).toHaveBeenCalledTimes(2);
    expect(fallback.send).not.toHaveBeenCalled();
  });

  it("falls to the next provider after a still-retryable retry (max 2 attempts per provider)", async () => {
    const primary = fakeProvider("resend", [retryable(), retryable()]);
    const fallback = fakeProvider("ses", [sent()]);
    await sendEmailNow(ARGS, {
      providers: [primary.provider, fallback.provider],
      retryDelayMs: 0,
    });
    expect(primary.send).toHaveBeenCalledTimes(2);
    expect(fallback.send).toHaveBeenCalledTimes(1);
  });

  it("falls to the next provider immediately on `definite-failure` (no same-provider retry)", async () => {
    const primary = fakeProvider("resend", [definiteFailure()]);
    const fallback = fakeProvider("ses", [sent()]);
    await sendEmailNow(ARGS, {
      providers: [primary.provider, fallback.provider],
      retryDelayMs: 0,
    });
    expect(primary.send).toHaveBeenCalledTimes(1);
    expect(fallback.send).toHaveBeenCalledTimes(1);
  });

  it("falls through on `ambiguous` — idempotent codes tolerate a double-send", async () => {
    const primary = fakeProvider("resend", [ambiguous()]);
    const fallback = fakeProvider("ses", [sent()]);
    await sendEmailNow(ARGS, {
      providers: [primary.provider, fallback.provider],
      retryDelayMs: 0,
    });
    expect(fallback.send).toHaveBeenCalledTimes(1);
  });

  it("survives a provider that throws and continues down the chain", async () => {
    const primary = fakeProvider("resend", [new Error("SDK exploded")]);
    const fallback = fakeProvider("ses", [sent()]);
    await sendEmailNow(ARGS, {
      providers: [primary.provider, fallback.provider],
      retryDelayMs: 0,
    });
    expect(fallback.send).toHaveBeenCalledTimes(1);
  });

  it("throws DirectEmailSendError listing every attempt when the chain is exhausted", async () => {
    const primary = fakeProvider("resend", [retryable(), retryable()]);
    const fallback = fakeProvider("ses", [definiteFailure()]);
    const err = await sendEmailNow(ARGS, {
      providers: [primary.provider, fallback.provider],
      retryDelayMs: 0,
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(DirectEmailSendError);
    const dse = err as DirectEmailSendError;
    expect(dse.attempts).toHaveLength(3); // resend ×2, ses ×1
    expect(dse.attempts[0]).toMatch(/resend#1: retryable/);
    expect(dse.attempts[1]).toMatch(/resend#2: retryable/);
    expect(dse.attempts[2]).toMatch(/ses#1: definite-failure/);
    expect(dse.message).toMatch(/3 attempt\(s\)/);
  });

  it("throws (not silently resolves) with an empty provider chain", async () => {
    await expect(
      sendEmailNow(ARGS, { providers: [], retryDelayMs: 0 }),
    ).rejects.toBeInstanceOf(DirectEmailSendError);
  });
});
