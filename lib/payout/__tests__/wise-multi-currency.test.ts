/**
 * Multi-currency Wise payouts — uncapping the rail beyond USD→USD.
 *
 * Everything is mocked (`global.fetch`, prisma, encrypt); the real Wise API is
 * NEVER called. The assertions deliberately pin the literal JSON request bodies
 * rather than a shape, because the single most important property here is that
 * the pre-existing USD→USD send is byte-identical after the change.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  paymentIntegration: { findFirst: vi.fn() },
}));
const mockDecrypt = vi.hoisted(() => vi.fn((v: string) => v));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/encrypt", () => ({
  decrypt: mockDecrypt,
  encrypt: vi.fn((v: string) => v),
}));

import { sendWisePayout } from "@/lib/payout/wise-payouts";
import { getWiseBaseUrl } from "@/lib/payout/wise-client";

// ── Fetch harness ──────────────────────────────────────────────────────────

interface FetchCallOutcome {
  ok: boolean;
  status: number;
  body: unknown;
}

function jsonResponse(o: FetchCallOutcome): Response {
  return {
    ok: o.ok,
    status: o.status,
    json: async () => o.body,
  } as unknown as Response;
}

function queueFetchResponses(outcomes: FetchCallOutcome[]): void {
  const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
  for (const o of outcomes) fetchMock.mockResolvedValueOnce(jsonResponse(o));
}

const okOutcome = (body: unknown): FetchCallOutcome => ({
  ok: true,
  status: 200,
  body,
});
const errOutcome = (status: number, body: unknown): FetchCallOutcome => ({
  ok: false,
  status,
  body,
});

function fetchMock(): ReturnType<typeof vi.fn> {
  return global.fetch as unknown as ReturnType<typeof vi.fn>;
}

/** The raw JSON string sent on call `i` — the byte-level request body. */
function rawBody(i: number): string {
  return (fetchMock().mock.calls[i][1] as { body: string }).body;
}

function parsedBody(i: number): Record<string, unknown> {
  return JSON.parse(rawBody(i)) as Record<string, unknown>;
}

function calledUrl(i: number): string {
  return fetchMock().mock.calls[i][0] as string;
}

/** A requirements payload that offers the email recipient type. */
const EMAIL_SUPPORTED = [
  { type: "email", title: "Email", fields: [] },
  { type: "iban", title: "IBAN", fields: [] },
];

/** A requirements payload for a corridor that needs real bank details. */
const EMAIL_UNSUPPORTED = [
  { type: "iban", title: "IBAN", fields: [] },
  { type: "sort_code", title: "Sort code", fields: [] },
];

const BRAND_ID = "brand-abc";
const PAYMENT_ID = "payment-xyz-0001";
const PROFILE_ID = 123456;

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
    wiseProfileId: PROFILE_ID,
    wiseLive: live,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = vi.fn();
  process.env.PAYMENT_MODE = "sandbox";
});

afterEach(() => {
  delete process.env.PAYMENT_MODE;
});

// ── R4: the USD path must not move ─────────────────────────────────────────

describe("R4 — USD→USD is byte-identical after uncapping", () => {
  it("omitting targetCurrency sends the EXACT legacy recipient + quote bodies, in the legacy order, in exactly 4 calls", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: 777 }), // recipient
      okOutcome({ id: "quote-id-1" }), // quote
      okOutcome({ id: 5555 }), // transfer
      okOutcome({}), // fund
    ]);

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(true);

    // No account-requirements probe, no extra round-trip.
    expect(fetchMock()).toHaveBeenCalledTimes(4);

    // Legacy ORDER: recipient first, then quote.
    expect(calledUrl(0)).toContain("/v1/accounts");
    expect(calledUrl(1)).toContain(`/v3/profiles/${PROFILE_ID}/quotes`);
    expect(calledUrl(2)).toContain("/v1/transfers");
    expect(calledUrl(3)).toContain("/payments");

    // Byte-level bodies, key order included.
    expect(rawBody(0)).toBe(
      '{"currency":"USD","type":"email","profile":123456,' +
        '"accountHolderName":"Creator Person",' +
        '"details":{"email":"creator@example.com"}}',
    );
    expect(rawBody(1)).toBe(
      '{"sourceCurrency":"USD","targetCurrency":"USD","sourceAmount":100,' +
        '"payOut":"BALANCE","preferredPayIn":"BALANCE"}',
    );
    expect(rawBody(3)).toBe('{"type":"BALANCE"}');
  });

  it('an explicit targetCurrency of "USD" is treated as the legacy path, not as a cross-currency send', async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: 777 }),
      okOutcome({ id: "quote-id-1" }),
      okOutcome({ id: 5555 }),
      okOutcome({}),
    ]);

    const result = await sendWisePayout(BRAND_ID, {
      ...baseInput,
      targetCurrency: "USD",
    });

    expect(result.ok).toBe(true);
    expect(fetchMock()).toHaveBeenCalledTimes(4);
    expect(calledUrl(0)).toContain("/v1/accounts");
    // FX fields stay ABSENT so the USD result shape is unchanged.
    expect(result.targetCurrency).toBeUndefined();
    expect(result.exchangeRate).toBeUndefined();
    expect(result.targetAmount).toBeUndefined();
  });

  it("lowercase 'usd' normalizes to the legacy USD path", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: 777 }),
      okOutcome({ id: "quote-id-1" }),
      okOutcome({ id: 5555 }),
      okOutcome({}),
    ]);

    const result = await sendWisePayout(BRAND_ID, {
      ...baseInput,
      targetCurrency: "usd",
    });

    expect(result.ok).toBe(true);
    expect(fetchMock()).toHaveBeenCalledTimes(4);
    expect(calledUrl(0)).toContain("/v1/accounts");
  });
});

// ── R2: the cap is gone ────────────────────────────────────────────────────

describe("R2 — cross-currency sends", () => {
  it("EUR: quotes USD→EUR, probes account-requirements, creates a EUR email recipient, transfers and funds", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({
        id: "quote-eur-1",
        rate: 0.92,
        paymentOptions: [
          {
            payIn: "BALANCE",
            payOut: "BALANCE",
            disabled: false,
            targetAmount: { currency: "EUR", value: 92.0 },
          },
        ],
      }), // quote
      okOutcome(EMAIL_SUPPORTED), // account-requirements
      okOutcome({ id: 888 }), // recipient
      okOutcome({ id: 6666 }), // transfer
      okOutcome({ status: "COMPLETED" }), // fund
    ]);

    const result = await sendWisePayout(BRAND_ID, {
      ...baseInput,
      targetCurrency: "EUR",
    });

    expect(result.ok).toBe(true);
    expect(result.transferId).toBe(6666);
    expect(result.recipientId).toBe(888);
    expect(fetchMock()).toHaveBeenCalledTimes(5);

    // Quote FIRST — the requirements probe is keyed by quoteId.
    expect(calledUrl(0)).toContain(`/v3/profiles/${PROFILE_ID}/quotes`);
    expect(calledUrl(1)).toContain(
      "/v1/quotes/quote-eur-1/account-requirements",
    );
    expect(calledUrl(2)).toContain("/v1/accounts");
    expect(calledUrl(3)).toContain("/v1/transfers");

    // R2: source stays USD, target is EUR, and we quote by sourceAmount so the
    // USD debit is fixed and the FX lands on the creator's side.
    const quoteBody = parsedBody(0);
    expect(quoteBody.sourceCurrency).toBe("USD");
    expect(quoteBody.targetCurrency).toBe("EUR");
    expect(quoteBody.sourceAmount).toBe(100);
    expect(quoteBody.targetAmount).toBeUndefined();

    // The recipient is scoped to the DELIVERY currency.
    expect(parsedBody(2).currency).toBe("EUR");
    expect(parsedBody(2).type).toBe("email");

    // FX is reported for observability only.
    expect(result.targetCurrency).toBe("EUR");
    expect(result.exchangeRate).toBe(0.92);
    expect(result.targetAmount).toBe(92.0);
  });

  it("sends the documented Accept-Minor-Version header on the requirements probe", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: "quote-gbp-1" }),
      okOutcome(EMAIL_SUPPORTED),
      okOutcome({ id: 889 }),
      okOutcome({ id: 6667 }),
      okOutcome({}),
    ]);

    await sendWisePayout(BRAND_ID, { ...baseInput, targetCurrency: "GBP" });

    const init = fetchMock().mock.calls[1][1] as {
      method: string;
      headers: Record<string, string>;
    };
    expect(init.method).toBe("GET");
    expect(init.headers["Accept-Minor-Version"]).toBe("1");
  });

  it("parses a string-valued targetAmount (Wise returns money as a string on some routes)", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({
        id: "quote-php-1",
        rate: 58.4,
        paymentOptions: [
          {
            payIn: "BALANCE",
            payOut: "BALANCE",
            targetAmount: { currency: "PHP", value: "5840.00" },
          },
        ],
      }),
      okOutcome(EMAIL_SUPPORTED),
      okOutcome({ id: 890 }),
      okOutcome({ id: 6668 }),
      okOutcome({}),
    ]);

    const result = await sendWisePayout(BRAND_ID, {
      ...baseInput,
      targetCurrency: "PHP",
    });

    expect(result.ok).toBe(true);
    expect(result.targetAmount).toBe(5840);
    expect(result.exchangeRate).toBe(58.4);
  });
});

// ── R5: fail closed ────────────────────────────────────────────────────────

describe("R5 — refuse cleanly what we cannot support", () => {
  it("a currency Wise will NOT deliver to an email recipient is refused BEFORE any recipient or transfer is created", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: "quote-inr-1" }), // quote
      okOutcome(EMAIL_UNSUPPORTED), // requirements: no email group
    ]);

    const result = await sendWisePayout(BRAND_ID, {
      ...baseInput,
      targetCurrency: "INR",
    });

    expect(result.ok).toBe(false);
    // Nothing was created and nothing was funded — exactly 2 calls.
    expect(fetchMock()).toHaveBeenCalledTimes(2);
    expect(result.transferId).toBeUndefined();
    expect(result.recipientId).toBeUndefined();

    // The error must be actionable: name the currency and what Wise wants.
    expect(result.error).toContain("INR");
    expect(result.error).toMatch(/bank details/i);
    expect(result.error).toContain("iban");
    expect(result.error).toContain("sort_code");
  });

  it("fails CLOSED when the requirements probe itself errors — an unprovable corridor never sends", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: "quote-xyz-1" }),
      errOutcome(500, { message: "upstream unavailable" }),
    ]);

    const result = await sendWisePayout(BRAND_ID, {
      ...baseInput,
      targetCurrency: "SEK",
    });

    expect(result.ok).toBe(false);
    expect(fetchMock()).toHaveBeenCalledTimes(2);
    expect(result.error).toMatch(/could not confirm/i);
    expect(result.error).toContain("SEK");
  });

  it("fails CLOSED when the requirements body is not the documented array", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: "quote-xyz-2" }),
      okOutcome({ unexpected: "object" }),
    ]);

    const result = await sendWisePayout(BRAND_ID, {
      ...baseInput,
      targetCurrency: "NOK",
    });

    expect(result.ok).toBe(false);
    expect(fetchMock()).toHaveBeenCalledTimes(2);
    expect(result.error).toMatch(/unreadable/i);
  });

  it("a malformed currency code is refused before ANY provider call", async () => {
    setConnectedIntegration(false);

    const result = await sendWisePayout(BRAND_ID, {
      ...baseInput,
      targetCurrency: "EURO",
    });

    expect(result.ok).toBe(false);
    expect(fetchMock()).toHaveBeenCalledTimes(0);
    expect(result.error).toMatch(/3-letter ISO currency code/);
  });

  it("a non-USD SOURCE currency is still rejected before any provider call", async () => {
    setConnectedIntegration(false);

    const result = await sendWisePayout(BRAND_ID, {
      ...baseInput,
      currency: "JPY" as unknown as "USD",
    });

    expect(result.ok).toBe(false);
    expect(fetchMock()).toHaveBeenCalledTimes(0);
    expect(result.error).toMatch(/SOURCE currency/);
  });
});

// ── R6: the idempotency key is currency-blind ──────────────────────────────

describe("R6 — deterministic idempotency key", () => {
  it("customerTransactionId is identical for a USD send and a EUR send of the SAME payment", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: 777 }),
      okOutcome({ id: "quote-id-1" }),
      okOutcome({ id: 5555 }),
      okOutcome({}),
    ]);
    await sendWisePayout(BRAND_ID, baseInput);
    // USD path: transfer is call index 2.
    const usdKey = parsedBody(2).customerTransactionId as string;

    vi.clearAllMocks();
    global.fetch = vi.fn();
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: "quote-eur-9" }),
      okOutcome(EMAIL_SUPPORTED),
      okOutcome({ id: 888 }),
      okOutcome({ id: 6666 }),
      okOutcome({}),
    ]);
    await sendWisePayout(BRAND_ID, { ...baseInput, targetCurrency: "EUR" });
    // Cross-currency path: transfer is call index 3.
    const eurKey = parsedBody(3).customerTransactionId as string;

    expect(eurKey).toBe(usdKey);
    expect(usdKey).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("a DIFFERENT paymentId still yields a different key (the key tracks the payment, nothing else)", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: 777 }),
      okOutcome({ id: "q1" }),
      okOutcome({ id: 5555 }),
      okOutcome({}),
    ]);
    await sendWisePayout(BRAND_ID, baseInput);
    const keyA = parsedBody(2).customerTransactionId as string;

    vi.clearAllMocks();
    global.fetch = vi.fn();
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: 777 }),
      okOutcome({ id: "q1" }),
      okOutcome({ id: 5555 }),
      okOutcome({}),
    ]);
    await sendWisePayout(BRAND_ID, { ...baseInput, paymentId: "payment-other" });
    const keyB = parsedBody(2).customerTransactionId as string;

    expect(keyB).not.toBe(keyA);
  });
});

// ── Quote expiry still works on both routes ────────────────────────────────

describe("quote expiry", () => {
  it("cross-currency: an expired quote is re-quoted ONCE on the same corridor, without re-probing requirements", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: "quote-eur-1", rate: 0.9 }), // quote
      okOutcome(EMAIL_SUPPORTED), // requirements
      okOutcome({ id: 888 }), // recipient
      errOutcome(422, { errors: [{ message: "Quote has expired" }] }), // transfer #1
      okOutcome({ id: "quote-eur-2", rate: 0.91 }), // re-quote
      okOutcome({ id: 6666 }), // transfer #2
      okOutcome({}), // fund
    ]);

    const result = await sendWisePayout(BRAND_ID, {
      ...baseInput,
      targetCurrency: "EUR",
    });

    expect(result.ok).toBe(true);
    expect(result.quoteId).toBe("quote-eur-2");
    expect(fetchMock()).toHaveBeenCalledTimes(7);

    // The re-quote is the SAME corridor...
    const requoteBody = parsedBody(4);
    expect(requoteBody.sourceCurrency).toBe("USD");
    expect(requoteBody.targetCurrency).toBe("EUR");
    // ...and no second requirements probe was issued.
    const requirementProbes = fetchMock().mock.calls.filter((c) =>
      String(c[0]).includes("account-requirements"),
    );
    expect(requirementProbes).toHaveLength(1);

    // The FX reported is the one actually used (the RE-quote).
    expect(result.exchangeRate).toBe(0.91);
  });

  it("USD: an expired quote still retries exactly as before", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: 777 }), // recipient
      okOutcome({ id: "quote-1" }), // quote
      errOutcome(422, { errors: [{ message: "Quote is expired" }] }), // transfer #1
      okOutcome({ id: "quote-2" }), // re-quote
      okOutcome({ id: 5555 }), // transfer #2
      okOutcome({}), // fund
    ]);

    const result = await sendWisePayout(BRAND_ID, baseInput);

    expect(result.ok).toBe(true);
    expect(result.quoteId).toBe("quote-2");
    expect(fetchMock()).toHaveBeenCalledTimes(6);
  });
});

// ── The environment double gate is untouched ───────────────────────────────

describe("PAYMENT_MODE double gate", () => {
  it("getWiseBaseUrl requires BOTH the brand integration AND the app to be live", () => {
    process.env.PAYMENT_MODE = "live";
    expect(getWiseBaseUrl(true)).toBe("https://api.wise.com");
    expect(getWiseBaseUrl(false)).toBe("https://api.sandbox.transferwise.tech");

    process.env.PAYMENT_MODE = "sandbox";
    expect(getWiseBaseUrl(true)).toBe("https://api.sandbox.transferwise.tech");
    expect(getWiseBaseUrl(false)).toBe("https://api.sandbox.transferwise.tech");
  });

  it("a cross-currency send in sandbox mode still hits the SANDBOX host, even for a live brand", async () => {
    setConnectedIntegration(true); // brand is live...
    process.env.PAYMENT_MODE = "sandbox"; // ...but the app is not
    queueFetchResponses([
      okOutcome({ id: "quote-eur-1" }),
      okOutcome(EMAIL_SUPPORTED),
      okOutcome({ id: 888 }),
      okOutcome({ id: 6666 }),
      okOutcome({}),
    ]);

    const result = await sendWisePayout(BRAND_ID, {
      ...baseInput,
      targetCurrency: "EUR",
    });

    expect(result.providerEnvironment).toBe("SANDBOX");
    for (const call of fetchMock().mock.calls) {
      expect(String(call[0])).toContain("api.sandbox.transferwise.tech");
    }
  });
});

// ── R7: the pre-fund persist hook survives the new route ───────────────────

describe("R7 — onTransferCreated pre-fund hook", () => {
  it("fires with the transferId BEFORE funding on a cross-currency send", async () => {
    setConnectedIntegration(false);
    const seen: Array<[number, string]> = [];
    queueFetchResponses([
      okOutcome({ id: "quote-eur-1" }),
      okOutcome(EMAIL_SUPPORTED),
      okOutcome({ id: 888 }),
      okOutcome({ id: 6666 }),
      okOutcome({}),
    ]);

    const result = await sendWisePayout(
      BRAND_ID,
      { ...baseInput, targetCurrency: "EUR" },
      {
        onTransferCreated: async (id, env) => {
          seen.push([id, env]);
          // Funding must not have happened yet: 4 calls so far, not 5.
          expect(fetchMock()).toHaveBeenCalledTimes(4);
        },
      },
    );

    expect(result.ok).toBe(true);
    expect(seen).toEqual([[6666, "SANDBOX"]]);
  });

  it("a throwing hook skips funding but still surfaces the transferId on a cross-currency send", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: "quote-eur-1" }),
      okOutcome(EMAIL_SUPPORTED),
      okOutcome({ id: 888 }),
      okOutcome({ id: 6666 }),
    ]);

    const result = await sendWisePayout(
      BRAND_ID,
      { ...baseInput, targetCurrency: "EUR" },
      {
        onTransferCreated: async () => {
          throw new Error("db down");
        },
      },
    );

    expect(result.ok).toBe(false);
    expect(result.transferId).toBe(6666);
    expect(result.error).toBe("db down");
    // Funding was NOT attempted.
    expect(fetchMock()).toHaveBeenCalledTimes(4);
  });

  it("beforeFund returning false halts a cross-currency send after create, before fund", async () => {
    setConnectedIntegration(false);
    queueFetchResponses([
      okOutcome({ id: "quote-eur-1" }),
      okOutcome(EMAIL_SUPPORTED),
      okOutcome({ id: 888 }),
      okOutcome({ id: 6666 }),
    ]);

    const result = await sendWisePayout(
      BRAND_ID,
      { ...baseInput, targetCurrency: "EUR" },
      { beforeFund: async () => false },
    );

    expect(result.ok).toBe(false);
    expect(result.haltedBeforeFund).toBe(true);
    expect(result.transferId).toBe(6666);
    expect(fetchMock()).toHaveBeenCalledTimes(4);
  });
});
