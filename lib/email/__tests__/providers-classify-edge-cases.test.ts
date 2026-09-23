/**
 * Adversarial tests for the error CLASSIFICATION in lib/email/providers.ts.
 *
 * The whole anti-double-send design rests on classifying every provider
 * outcome into sent / definite-failure / ambiguous / retryable. A misclass is
 * a real incident: "ambiguous" wrongly downgraded to "definite-failure" lets
 * the outbox fall through to SES and double-send; a real 4xx wrongly upgraded
 * to "ambiguous" strands a permanently-undeliverable row as UNKNOWN forever.
 *
 * We exercise ResendProvider.send (which routes every error through the private
 * classifyThrownError) with a mocked Resend SDK — no network. SESProvider's
 * happy/no-config paths are already covered in providers.test.ts; here we pin
 * the classification boundaries that matter most.
 *
 * The contract (from EmailProviderSendResult):
 *   - rate-limit / 429 / throttle / 408 / 425 → retryable (rejected pre-send)
 *   - timeout / ECONNRESET / socket hang up    → ambiguous (may have landed)
 *   - 4xx (not 408/425)                         → definite-failure
 *   - 5xx                                       → ambiguous
 *   - unknown error text                        → ambiguous (safe default)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { sendMock } = vi.hoisted(() => ({ sendMock: vi.fn() }));

vi.mock("resend", () => ({
  Resend: class MockResend {
    emails = { send: sendMock };
  },
}));

// Resend must be "configured" so getResend() returns the mock instead of null.
process.env.RESEND_API_KEY = "re_test_123";

import { ResendProvider } from "../providers";

const provider = new ResendProvider();

async function send() {
  return provider.send({
    to: "creator@example.com",
    subject: "s",
    html: "<p>h</p>",
    messageKey: "post-success:post-1",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ResendProvider — success path", () => {
  it("removes subject line breaks and controls before sending, preserving Unicode and the idempotency key", async () => {
    sendMock.mockResolvedValueOnce({ data: { id: "resend-abc" }, error: null });
    await provider.send({ to: "creator@example.com", subject: "New edit job: “Brooo😭😭…\n❤️”\r\t", html: "<p>h</p>", messageKey: "job:1" });
    expect(sendMock.mock.calls[0][0]).toMatchObject({ subject: "New edit job: “Brooo😭😭… ❤️”" });
    expect(sendMock.mock.calls[0][0]).not.toHaveProperty("headers");
    expect(sendMock.mock.calls[0][1]).toEqual({ idempotencyKey: "job:1" });
  });
  it("returns sent with the provider message id on { data.id }", async () => {
    sendMock.mockResolvedValueOnce({ data: { id: "resend-abc" }, error: null });
    expect(await send()).toEqual({ status: "sent", providerMessageId: "resend-abc" });
  });

  it("passes the messageKey as the SDK request idempotency key", async () => {
    sendMock.mockResolvedValueOnce({ data: { id: "x" }, error: null });
    await send();
    expect(sendMock.mock.calls[0][0]).not.toHaveProperty("headers");
    expect(sendMock.mock.calls[0][1]).toEqual({ idempotencyKey: "post-success:post-1" });
  });

  it("AMBIGUOUS when Resend returns neither error NOR an id (cannot prove acceptance)", async () => {
    // No error + no data.id is the trap: we can't prove it was rejected OR
    // accepted, so falling back to SES would risk a double-send.
    sendMock.mockResolvedValueOnce({ data: null, error: null });
    const r = await send();
    expect(r.status).toBe("ambiguous");
  });
});

describe("ResendProvider — error-field classification (rejected pre-send)", () => {
  it("a rate-limit error in res.error is RETRYABLE, not definite-failure", async () => {
    sendMock.mockResolvedValueOnce({
      data: null,
      error: { name: "rate_limit_exceeded", message: "Too many requests" },
    });
    expect((await send()).status).toBe("retryable");
  });

  it("a 422 validation error in res.error is DEFINITE-FAILURE (safe to fall back)", async () => {
    sendMock.mockResolvedValueOnce({
      data: null,
      error: { statusCode: 422, message: "invalid_from_address" },
    });
    expect((await send()).status).toBe("definite-failure");
  });
});

describe("ResendProvider — thrown-error classification", () => {
  it("a thrown 429 is RETRYABLE (capacity returns; do NOT terminally drop)", async () => {
    sendMock.mockRejectedValueOnce(new Error("Request failed with status 429"));
    expect((await send()).status).toBe("retryable");
  });

  it("'rate_limit_exceeded' text → retryable even without a status code", async () => {
    sendMock.mockRejectedValueOnce(new Error("rate_limit_exceeded for this account"));
    expect((await send()).status).toBe("retryable");
  });

  it("a bare 408 status (no 'Timeout' word) → retryable (the intended path)", async () => {
    sendMock.mockRejectedValueOnce(new Error("Request failed with status 408"));
    expect((await send()).status).toBe("retryable");
  });

  it("the canonical '408 Request Timeout' reason phrase → retryable (408 resolved before the timeout regex)", async () => {
    // classifyThrownError now extracts the HTTP code and resolves 408/425 BEFORE
    // the network-timeout regex. Previously the word "Timeout" in the canonical
    // 408 reason phrase tripped the regex first and mis-classified it as
    // `ambiguous`, stranding the row as UNKNOWN instead of auto-retrying. The
    // 408 branch's intent (retryable — request not processed) now holds for the
    // common phrasing too.
    sendMock.mockRejectedValueOnce(new Error("408 Request Timeout"));
    expect((await send()).status).toBe("retryable");
  });

  it("425 Too Early → retryable (no timeout keyword, so the 425 branch is reached)", async () => {
    sendMock.mockRejectedValueOnce(new Error("425 Too Early"));
    expect((await send()).status).toBe("retryable");
  });

  it("ETIMEDOUT → ambiguous (may have been accepted upstream)", async () => {
    sendMock.mockRejectedValueOnce(new Error("connect ETIMEDOUT 1.2.3.4:443"));
    expect((await send()).status).toBe("ambiguous");
  });

  it("ECONNRESET → ambiguous", async () => {
    sendMock.mockRejectedValueOnce(new Error("socket hang up ECONNRESET"));
    expect((await send()).status).toBe("ambiguous");
  });

  it("a 4xx (not 408/425) → definite-failure", async () => {
    sendMock.mockRejectedValueOnce(new Error("Request failed with status 403 Forbidden"));
    expect((await send()).status).toBe("definite-failure");
  });

  it("a 5xx → ambiguous (could have been accepted before the 5xx)", async () => {
    sendMock.mockRejectedValueOnce(new Error("Request failed with status 503 Service Unavailable"));
    expect((await send()).status).toBe("ambiguous");
  });

  it("an unrecognised error → ambiguous (the safe default that never double-sends)", async () => {
    sendMock.mockRejectedValueOnce(new Error("something unexpected happened"));
    expect((await send()).status).toBe("ambiguous");
  });

  it("rate-limit takes precedence over a co-occurring 429-in-text (retryable wins)", async () => {
    // The classifier checks rate-limit FIRST, so a 429 message resolves to
    // retryable rather than the generic 4xx → definite-failure branch. This
    // ordering is load-bearing: a 429 mis-classified as definite-failure would
    // fall through to (dead) SES and terminally drop the email.
    sendMock.mockRejectedValueOnce(new Error("429 too many requests, slow down"));
    expect((await send()).status).toBe("retryable");
  });
});

// ─── failureKind: systemic (config/auth, all sends) vs recipient (one address)
// (post-mortem #14 — drives EMAIL_PROVIDER_DOWN vs EMAIL_RECIPIENT_REJECTED) ──

describe("ResendProvider — failureKind classification on definite-failure", () => {
  it("not configured (no RESEND_API_KEY) → definite-failure + systemic", async () => {
    const prev = process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_KEY;
    vi.resetModules();
    const { ResendProvider: FreshResend } = await import("../providers");
    const r = await new FreshResend().send({
      to: "x@example.com",
      subject: "s",
      html: "<p>h</p>",
      messageKey: "k",
    });
    expect(r.status).toBe("definite-failure");
    expect(r.failureKind).toBe("systemic");
    // restore for the rest of the suite
    if (prev === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = prev;
    vi.resetModules();
  });

  it("'domain is not verified' 403 → SYSTEMIC (production domain unverified — affects every send)", async () => {
    sendMock.mockResolvedValueOnce({
      data: null,
      error: { statusCode: 403, message: "The rippleugc.com domain is not verified." },
    });
    const r = await send();
    expect(r.status).toBe("definite-failure");
    expect(r.failureKind).toBe("systemic");
  });

  it("test-mode key 'can only send testing emails to your own email address' → SYSTEMIC", async () => {
    sendMock.mockResolvedValueOnce({
      data: null,
      error: {
        statusCode: 403,
        message: "You can only send testing emails to your own email address (you@acct.com).",
      },
    });
    expect((await send()).failureKind).toBe("systemic");
  });

  it("invalid `from` field 422 → SYSTEMIC (sender misconfigured)", async () => {
    sendMock.mockResolvedValueOnce({
      data: null,
      error: { statusCode: 422, message: "Invalid `from` field." },
    });
    expect((await send()).failureKind).toBe("systemic");
  });

  it("invalid API key 401 → SYSTEMIC (auth — every send fails)", async () => {
    sendMock.mockRejectedValueOnce(new Error("Request failed with status 401: API key is invalid"));
    const r = await send();
    expect(r.status).toBe("definite-failure");
    expect(r.failureKind).toBe("systemic");
  });

  it("a plain 422 'invalid recipient address' → RECIPIENT (one bad address, not an outage)", async () => {
    sendMock.mockResolvedValueOnce({
      data: null,
      error: { statusCode: 422, message: "invalid recipient address: not-an-email" },
    });
    const r = await send();
    expect(r.status).toBe("definite-failure");
    expect(r.failureKind).toBe("recipient");
  });

  it("a bare 400 with no config text → RECIPIENT (default for generic 4xx)", async () => {
    sendMock.mockRejectedValueOnce(new Error("Request failed with status 400 Bad Request"));
    expect((await send()).failureKind).toBe("recipient");
  });
});
