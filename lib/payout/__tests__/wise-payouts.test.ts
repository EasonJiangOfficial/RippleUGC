/**
 * Integration tests for the 4-step Wise Business payout flow in
 * `lib/payout/wise-payouts.ts`.
 *
 * Prisma, `global.fetch`, and `@/lib/encrypt` are mocked via `vi.hoisted()`
 * + `vi.mock()` so the module-under-test imports the test doubles. No real
 * network requests or database calls happen.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Hoisted mocks ──────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  paymentIntegration: {
    findFirst: vi.fn(),
  },
}));

const mockDecrypt = vi.hoisted(() => vi.fn((v: string) => v));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

vi.mock("@/lib/encrypt", () => ({
  decrypt: mockDecrypt,
  encrypt: vi.fn((v: string) => v),
}));

// ── Fetch helpers ──────────────────────────────────────────────────────────

interface FetchCallOutcome {
  ok: boolean;
  status: number;
  body: unknown;
}

function jsonResponse(outcome: FetchCallOutcome): Response {
  return {
    ok: outcome.ok,
    status: outcome.status,
    json: async () => outcome.body,
  } as unknown as Response;
}

function queueFetchResponses(outcomes: FetchCallOutcome[]): void {
  const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
  for (const outcome of outcomes) {
    fetchMock.mockResolvedValueOnce(jsonResponse(outcome));
  }
}

function okOutcome(body: unknown): FetchCallOutcome {
  return { ok: true, status: 200, body };
}

function errOutcome(status: number, body: unknown): FetchCallOutcome {
  return { ok: false, status, body };
}

// ── Import under test (after mocks) ────────────────────────────────────────
import {
  sendWisePayout,
  getWiseTransferStatus,
} from "@/lib/payout/wise-payouts";

// ── Shared fixtures ────────────────────────────────────────────────────────

const BRAND_ID = "brand-abc";
const PAYMENT_ID = "payment-xyz-0001";

const baseInput = {
  paymentId: PAYMENT_ID,
  recipientEmail: "creator@example.com",
  recipientName: "Creator Person",
  amount: 100,
  currency: "USD" as const,
};

function setConnectedIntegration(live = false): void {
  mockPrisma.paymentIntegration.findFirst.mockResolvedValue({
    wiseApiToken: "encrypted-token",
    wiseProfileId: 123456,
    wiseLive: live,
  });
}

function queueHappyPath(): void {
  queueFetchResponses([
    okOutcome({ id: 777 }), // createRecipient
    okOutcome({ id: "quote-id-1" }), // createQuote
    okOutcome({ id: 5555 }), // createTransfer
    okOutcome({}), // fundTransfer
  ]);
}

describe("sendWisePayout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    process.env.PAYMENT_MODE = "sandbox";
  });

  afterEach(() => {
    delete process.env.PAYMENT_MODE;
  });

  it("happy path: returns ok with transferId/quoteId after 4 sequential calls", async () => {
    setConnectedIntegration(false);
    queueHappyPath();

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(true);
    expect(result.transferId).toBe(5555);
    expect(result.quoteId).toBe("quote-id-1");
    expect(result.recipientId).toBe(777);

    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("F12: the quote request pins BOTH payOut AND preferredPayIn to BALANCE (so the headline option is the real balance-funded one)", async () => {
    setConnectedIntegration(false);
    queueHappyPath();

    await sendWisePayout(BRAND_ID, baseInput);

    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    // Call order: 0 recipient, 1 quote, 2 transfer, 3 fund.
    const quoteBody = JSON.parse(
      (fetchMock.mock.calls[1][1] as { body: string }).body,
    );
    expect(quoteBody.payOut).toBe("BALANCE");
    expect(quoteBody.preferredPayIn).toBe("BALANCE");
  });

  it("F12: a DISABLED BALANCE→BALANCE payment option fails the payout CLEANLY at quote time — never creates a transfer or funds", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: 777 }), // createRecipient
      okOutcome({
        id: "quote-id-1",
        paymentOptions: [
          {
            payIn: "BALANCE",
            payOut: "BALANCE",
            disabled: true,
            disabledReason: { code: "balance.frozen", message: "balance frozen" },
          },
        ],
      }), // createQuote — BALANCE pay-in disabled
    ]);

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/balance/i);
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    // Stopped after the quote: NO transfer create, NO fund call.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("Codex F3(a): onTransferCreated fires with the transferId BEFORE funding", async () => {
    setConnectedIntegration(false);
    queueHappyPath();
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;

    let transferIdAtHook: number | undefined;
    let fetchCallsAtHook = -1;
    const onTransferCreated = vi.fn(async (transferId: number) => {
      transferIdAtHook = transferId;
      fetchCallsAtHook = fetchMock.mock.calls.length;
    });

    const result = await sendWisePayout(BRAND_ID, baseInput, { onTransferCreated });

    expect(result.ok).toBe(true);
    expect(onTransferCreated).toHaveBeenCalledTimes(1);
    expect(transferIdAtHook).toBe(5555);
    // Recipient(1) + quote(2) + transfer(3) had run; fund(4) had NOT yet — the hook
    // sits strictly between transfer-create and fund.
    expect(fetchCallsAtHook).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("Codex F3(a): a throwing onTransferCreated SKIPS funding and returns the transferId (ok:false)", async () => {
    setConnectedIntegration(false);
    queueHappyPath();
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;

    const result = await sendWisePayout(BRAND_ID, baseInput, {
      onTransferCreated: async () => {
        throw new Error("db write failed");
      },
    });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/db write failed/);
    // The transferId is still surfaced so the caller can persist it (recoverable).
    expect(result.transferId).toBe(5555);
    // Funding (4th fetch) was NEVER attempted — only 3 calls happened.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("returns { ok: false, error: /connected/i } when no PaymentIntegration", async () => {
    mockPrisma.paymentIntegration.findFirst.mockResolvedValue(null);

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/connected/i);
  });

  it("returns { ok: false } when integration is not CONNECTED", async () => {
    // The implementation queries for status: CONNECTED directly — if it's not
    // connected, findFirst returns null, so the result is the same "not
    // connected" branch.
    mockPrisma.paymentIntegration.findFirst.mockResolvedValue(null);

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(false);
  });

  it("surfaces recipient creation error message from Wise (400 with errors[0].message)", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      errOutcome(400, {
        errors: [{ code: "RECIPIENT_INVALID", message: "Invalid email supplied" }],
      }),
    ]);

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(false);
    expect(result.error).toBe("Invalid email supplied");
  });

  it("re-quotes once when transfer creation reports an expired quote (422)", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: 777 }), // createRecipient
      okOutcome({ id: "quote-id-1" }), // createQuote
      errOutcome(422, { errors: [{ message: "Quote has expired" }] }), // createTransfer #1
      okOutcome({ id: "quote-id-2" }), // createQuote (re-quote)
      okOutcome({ id: 5556 }), // createTransfer #2
      okOutcome({}), // fundTransfer
    ]);

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(true);
    expect(result.transferId).toBe(5556);
    expect(result.quoteId).toBe("quote-id-2");

    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("returns ok:false when transfer creation fails (non-quote-expired)", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: 777 }),
      okOutcome({ id: "quote-id-1" }),
      errOutcome(400, { errors: [{ message: "Invalid transfer" }] }),
    ]);

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(false);
    expect(result.error).toBe("Invalid transfer");
  });

  it("returns ok:false with Wise error when fund transfer fails (insufficient balance)", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: 777 }),
      okOutcome({ id: "quote-id-1" }),
      okOutcome({ id: 5555 }),
      errOutcome(422, {
        errors: [{ code: "BALANCE_INSUFFICIENT", message: "Insufficient balance" }],
      }),
    ]);

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(false);
    expect(result.error).toBe("Insufficient balance");
  });

  it("always hits sandbox when PAYMENT_MODE !== 'live', even if integration.wiseLive=true", async () => {
    process.env.PAYMENT_MODE = "sandbox";
    setConnectedIntegration(true);
    queueHappyPath();

    await sendWisePayout(BRAND_ID, baseInput);

    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    const firstCallUrl = fetchMock.mock.calls[0][0] as string;
    expect(firstCallUrl).toContain("api.sandbox.transferwise.tech");
    expect(firstCallUrl).not.toContain("api.wise.com");
  });

  it("produces a deterministic customerTransactionId for the same paymentId (idempotency)", async () => {
    // Run twice, capture the body passed to createTransfer (call #3), and
    // assert the customerTransactionId is stable.
    setConnectedIntegration(false);
    queueHappyPath();

    await sendWisePayout(BRAND_ID, baseInput);

    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    const transferCall1 = fetchMock.mock.calls[2];
    const body1 = JSON.parse((transferCall1[1] as { body: string }).body);

    fetchMock.mockReset();
    queueHappyPath();

    await sendWisePayout(BRAND_ID, baseInput);
    const transferCall2 = fetchMock.mock.calls[2];
    const body2 = JSON.parse((transferCall2[1] as { body: string }).body);

    expect(body1.customerTransactionId).toBeTruthy();
    expect(body1.customerTransactionId).toBe(body2.customerTransactionId);
    // Ensure it looks like a UUID (8-4-4-4-12)
    expect(body1.customerTransactionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("returns { ok: false, error: /timed out/i } when fetch times out", async () => {
    setConnectedIntegration(false);
    const timeoutError = new Error("The operation was aborted.");
    timeoutError.name = "TimeoutError";
    (global.fetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      timeoutError,
    );

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/timed out/i);
  });
});

// Codex G3(a)(F4): the fund step must PARSE the response body — Wise returns HTTP
// 200/201 EVEN on a rejected funding, with the real outcome in body.status. The old
// "any 2xx is success" marked an insufficient-balance rejection SENT.
describe("sendWisePayout — funding outcome parsing (G3/F4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    process.env.PAYMENT_MODE = "sandbox";
  });
  afterEach(() => {
    delete process.env.PAYMENT_MODE;
  });

  function queueThroughTransfer(): void {
    queueFetchResponses([
      okOutcome({ id: 777 }), // recipient
      okOutcome({ id: "quote-id-1" }), // quote
      okOutcome({ id: 5555 }), // transfer
    ]);
  }

  it("fund body REJECTED on HTTP 201 → ok:false, fundingOutcome REJECTED, errorCode + transferId surfaced (NOT success)", async () => {
    setConnectedIntegration(false);
    queueThroughTransfer();
    queueFetchResponses([
      {
        ok: true,
        status: 201,
        body: {
          type: "BALANCE",
          status: "REJECTED",
          errorCode: "transfer.insufficient_funds",
        },
      },
    ]);

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(false);
    expect(result.fundingOutcome).toBe("REJECTED");
    expect(result.errorCode).toBe("transfer.insufficient_funds");
    // The transfer WAS created — the id is surfaced so the caller can persist it.
    expect(result.transferId).toBe(5555);
  });

  it("fund body COMPLETED → ok:true, fundingOutcome COMPLETED (happy path unchanged)", async () => {
    setConnectedIntegration(false);
    queueThroughTransfer();
    queueFetchResponses([
      { ok: true, status: 201, body: { type: "BALANCE", status: "COMPLETED" } },
    ]);

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(true);
    expect(result.fundingOutcome).toBe("COMPLETED");
    expect(result.transferId).toBe(5555);
  });

  it("back-compat: a clean 2xx with an EMPTY body ({}) is still treated as COMPLETED success", async () => {
    setConnectedIntegration(false);
    queueThroughTransfer();
    queueFetchResponses([okOutcome({})]); // 200, {} — Wise void funding response

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(true);
    expect(result.fundingOutcome).toBe("COMPLETED");
  });

  it("network timeout on the FUND call (transfer already created) → ok:false, fundingOutcome AMBIGUOUS, transferId set", async () => {
    setConnectedIntegration(false);
    queueThroughTransfer();
    const timeoutError = new Error("The operation was aborted.");
    timeoutError.name = "TimeoutError";
    (global.fetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      timeoutError,
    );

    const result = await sendWisePayout(BRAND_ID, baseInput);

    // AMBIGUOUS is distinct from a definitive REJECTED — the caller must NOT mark
    // FAILED (the money may have moved); it leaves the row SENT for reconciliation.
    expect(result.ok).toBe(false);
    expect(result.fundingOutcome).toBe("AMBIGUOUS");
    expect(result.transferId).toBe(5555);
  });

  it("transfer CREATE failure (no transfer created) → ok:false, NO fundingOutcome, NO transferId (legit retryable)", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: 777 }), // recipient
      okOutcome({ id: "quote-id-1" }), // quote
      errOutcome(400, { errors: [{ message: "Invalid transfer" }] }), // create fails
    ]);

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(false);
    expect(result.fundingOutcome).toBeUndefined();
    expect(result.transferId).toBeUndefined();
  });
});

// Spec 3.1/3.5/S3/S4: the launch-hardening additions — the actual environment stamped on
// the result, the USD-only guard, and the FINAL emergency-stop gate re-checked before fund.
describe("sendWisePayout — launch hardening (env, USD-only, beforeFund)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    process.env.PAYMENT_MODE = "sandbox";
  });
  afterEach(() => {
    delete process.env.PAYMENT_MODE;
  });

  function queueThroughTransfer(): void {
    queueFetchResponses([
      okOutcome({ id: 777 }), // recipient
      okOutcome({ id: "quote-id-1" }), // quote
      okOutcome({ id: 5555 }), // transfer
    ]);
  }

  it("stamps providerEnvironment SANDBOX on a happy path when PAYMENT_MODE is not live", async () => {
    setConnectedIntegration(false);
    queueHappyPath();

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(true);
    expect(result.providerEnvironment).toBe("SANDBOX");
  });

  it("stamps providerEnvironment LIVE only when the integration is live AND PAYMENT_MODE=live", async () => {
    process.env.PAYMENT_MODE = "live";
    setConnectedIntegration(true);
    queueHappyPath();

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.providerEnvironment).toBe("LIVE");
    const firstCallUrl = (global.fetch as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0][0] as string;
    expect(firstCallUrl).toContain("api.wise.com");
  });

  it("stamps providerEnvironment SANDBOX in live mode when the integration is NOT live (sandbox wins)", async () => {
    process.env.PAYMENT_MODE = "live";
    setConnectedIntegration(false);
    queueHappyPath();

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.providerEnvironment).toBe("SANDBOX");
    const firstCallUrl = (global.fetch as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0][0] as string;
    expect(firstCallUrl).toContain("api.sandbox.transferwise.tech");
  });

  it("S3: rejects a non-USD currency BEFORE any provider call (no fetch at all)", async () => {
    setConnectedIntegration(false);
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;

    const result = await sendWisePayout(BRAND_ID, {
      ...baseInput,
      // A runtime caller bypassing the "USD" literal type (the S3 currency spoof).
      currency: "JPY" as unknown as "USD",
    });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/USD/);
    expect(fetchMock).not.toHaveBeenCalled();
    // Not even the integration was loaded — the guard is the very first thing.
    expect(mockPrisma.paymentIntegration.findFirst).not.toHaveBeenCalled();
  });

  it("passes the environment as the SECOND arg of onTransferCreated (create-time env stamp)", async () => {
    setConnectedIntegration(false);
    queueHappyPath();
    let envAtHook: string | undefined;
    const onTransferCreated = vi.fn(async (_id: number, env: string) => {
      envAtHook = env;
    });

    await sendWisePayout(BRAND_ID, baseInput, { onTransferCreated });

    expect(onTransferCreated).toHaveBeenCalledWith(5555, "SANDBOX");
    expect(envAtHook).toBe("SANDBOX");
  });

  it("beforeFund returning FALSE skips funding: ok:false, haltedBeforeFund, transferId surfaced, only 3 fetches", async () => {
    setConnectedIntegration(false);
    queueThroughTransfer();
    queueFetchResponses([okOutcome({})]); // a fund response is queued but must NOT be consumed
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;

    const result = await sendWisePayout(BRAND_ID, baseInput, {
      beforeFund: async () => false,
    });

    expect(result.ok).toBe(false);
    expect(result.haltedBeforeFund).toBe(true);
    expect(result.transferId).toBe(5555);
    expect(result.fundingOutcome).toBeUndefined();
    // recipient(1) + quote(2) + transfer(3); fund (4) NEVER fired.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("a THROWING beforeFund fails CLOSED — funding is skipped (a broken kill switch must not fund)", async () => {
    setConnectedIntegration(false);
    queueThroughTransfer();
    queueFetchResponses([okOutcome({})]);
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;

    const result = await sendWisePayout(BRAND_ID, baseInput, {
      beforeFund: async () => {
        throw new Error("settings read failed");
      },
    });

    expect(result.ok).toBe(false);
    expect(result.haltedBeforeFund).toBe(true);
    expect(result.transferId).toBe(5555);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("beforeFund returning TRUE lets funding proceed (happy path unchanged)", async () => {
    setConnectedIntegration(false);
    queueHappyPath();
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;

    const result = await sendWisePayout(BRAND_ID, baseInput, {
      beforeFund: async () => true,
    });

    expect(result.ok).toBe(true);
    expect(result.haltedBeforeFund).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("a 5xx on the FUND call (transfer already created) is AMBIGUOUS, never a false success", async () => {
    setConnectedIntegration(false);
    queueThroughTransfer();
    queueFetchResponses([errOutcome(503, { message: "Service Unavailable" })]);

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(false);
    expect(result.fundingOutcome).toBe("AMBIGUOUS");
    expect(result.transferId).toBe(5555);
  });
});

describe("getWiseTransferStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    process.env.PAYMENT_MODE = "sandbox";
  });

  afterEach(() => {
    delete process.env.PAYMENT_MODE;
  });

  it("returns { status } when Wise returns the transfer", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([okOutcome({ id: 9, status: "outgoing_payment_sent" })]);

    const status = await getWiseTransferStatus(BRAND_ID, 9);

    expect(status).toEqual({ status: "outgoing_payment_sent" });
  });

  it("returns null when Wise returns 404", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([errOutcome(404, { errors: [{ message: "Not found" }] })]);

    const status = await getWiseTransferStatus(BRAND_ID, 9);

    expect(status).toBeNull();
  });

  // Codex G7(F13): READ-ONLY status polling must survive a soft-disconnect — the
  // integration query includes DISCONNECTED (creds retained) so the reconciler + the
  // 6h stuck alert keep working. SEND paths still require CONNECTED.
  it("polls a DISCONNECTED-but-credentialed integration (status filter includes DISCONNECTED)", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([okOutcome({ id: 9, status: "processing" })]);

    await getWiseTransferStatus(BRAND_ID, 9);

    const where = mockPrisma.paymentIntegration.findFirst.mock.calls[0][0].where;
    expect(where.status).toEqual({ in: ["CONNECTED", "DISCONNECTED"] });
  });

  it("returns null when NO integration (creds absent) → not polled", async () => {
    mockPrisma.paymentIntegration.findFirst.mockResolvedValue(null);

    const status = await getWiseTransferStatus(BRAND_ID, 9);

    expect(status).toBeNull();
  });

  it("SEND path (sendWisePayout) still REQUIRES status CONNECTED (never DISCONNECTED)", async () => {
    setConnectedIntegration(false);
    queueHappyPath();

    await sendWisePayout(BRAND_ID, baseInput);

    const where = mockPrisma.paymentIntegration.findFirst.mock.calls[0][0].where;
    expect(where.status).toBe("CONNECTED");
  });
});
