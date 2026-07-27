/**
 * The creator's stored payout currency, end to end into the Wise request bodies.
 *
 * #1040 uncapped `sendWisePayout` but no caller ever passed `targetCurrency`, so
 * every send still resolved to USD — the capability was dead code. These tests
 * exercise the seam that woke it up: an encrypted `CreatorPayoutInfo.details`
 * blob → `parseWisePayoutCurrency` → `sendWisePayout` → the literal HTTP bodies.
 *
 * The assertions pin RAW JSON strings rather than shapes on purpose. The single
 * most important property of this change is negative: a creator who never chose
 * a currency — i.e. every creator alive today — must produce byte-for-byte the
 * same requests, in the same order, in the same number of round-trips, as before
 * any of this existed. A shape assertion would not catch a reordered key or an
 * extra field; a string comparison does.
 *
 * The real Wise API is never called: `global.fetch`, prisma and encrypt are all
 * mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  paymentIntegration: { findFirst: vi.fn() },
}));
// Identity "encryption" so a details blob in a test is just its JSON.
const mockDecrypt = vi.hoisted(() => vi.fn((v: string) => v));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/encrypt", () => ({
  decrypt: mockDecrypt,
  encrypt: vi.fn((v: string) => v),
}));

import { sendWisePayout } from "@/lib/payout/wise-payouts";
import { parseWisePayoutCurrency } from "@/lib/payout/wise-eligibility";

// ── Fetch harness ──────────────────────────────────────────────────────────

interface FetchCallOutcome {
  ok: boolean;
  status: number;
  body: unknown;
}

function jsonResponse(o: FetchCallOutcome): Response {
  return { ok: o.ok, status: o.status, json: async () => o.body } as unknown as Response;
}

function queueFetchResponses(outcomes: FetchCallOutcome[]): void {
  const m = global.fetch as unknown as ReturnType<typeof vi.fn>;
  for (const o of outcomes) m.mockResolvedValueOnce(jsonResponse(o));
}

const okOutcome = (body: unknown): FetchCallOutcome => ({ ok: true, status: 200, body });

function fetchMock(): ReturnType<typeof vi.fn> {
  return global.fetch as unknown as ReturnType<typeof vi.fn>;
}

/** The raw JSON string sent on call `i` — the byte-level request body. */
function rawBody(i: number): string {
  return (fetchMock().mock.calls[i][1] as { body: string }).body;
}

function calledUrl(i: number): string {
  return fetchMock().mock.calls[i][0] as string;
}

function allUrls(): string[] {
  return fetchMock().mock.calls.map((c) => c[0] as string);
}

/** A requirements payload that offers the email recipient type. */
const EMAIL_SUPPORTED = [
  { type: "email", title: "Email", fields: [] },
  { type: "iban", title: "IBAN", fields: [] },
];

/** A corridor that only accepts real bank details — no "email" group. */
const EMAIL_UNSUPPORTED = [
  { type: "iban", title: "IBAN", fields: [] },
  { type: "sort_code", title: "Sort code", fields: [] },
];

const BRAND_ID = "brand-abc";
const PAYMENT_ID = "payment-xyz-0001";
const PROFILE_ID = 123456;
const CREATOR_EMAIL = "creator@example.com";

/**
 * The details blob of a creator who set up Wise BEFORE payout currencies
 * existed. This is the shape sitting in production for every creator today.
 */
const LEGACY_BLOB = JSON.stringify({ wiseEmail: CREATOR_EMAIL });

/** The same creator, after opting into a non-USD delivery currency. */
const PHP_BLOB = JSON.stringify({
  wiseEmail: CREATOR_EMAIL,
  wisePayoutCurrency: "PHP",
});

/**
 * The EXACT bodies the pre-multi-currency code sent. Written as literals, not
 * derived from the implementation, so a change in either the fields or their
 * order fails here instead of silently redefining "unchanged".
 */
const LEGACY_RECIPIENT_BODY =
  '{"currency":"USD","type":"email","profile":123456,' +
  '"accountHolderName":"Creator Person","details":{"email":"creator@example.com"}}';
const LEGACY_QUOTE_BODY =
  '{"sourceCurrency":"USD","targetCurrency":"USD","sourceAmount":100,' +
  '"payOut":"BALANCE","preferredPayIn":"BALANCE"}';

/** Build the send input exactly as the dispatch paths do, from a stored blob. */
function inputFromBlob(encryptedDetails: string) {
  return {
    paymentId: PAYMENT_ID,
    recipientEmail: CREATOR_EMAIL,
    recipientName: "Creator Person",
    amount: 100,
    currency: "USD" as const,
    targetCurrency: parseWisePayoutCurrency(encryptedDetails),
  };
}

function setConnectedIntegration(): void {
  mockPrisma.paymentIntegration.findFirst.mockResolvedValue({
    wiseApiToken: "encrypted-token",
    wiseProfileId: PROFILE_ID,
    wiseLive: false,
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

// ── The regression that matters most ───────────────────────────────────────

describe("a creator with NO stored currency is completely unaffected", () => {
  it("extracts no currency from a legacy blob", () => {
    expect(parseWisePayoutCurrency(LEGACY_BLOB)).toBeUndefined();
  });

  it("sends the EXACT legacy recipient + quote bodies, in the legacy order, in exactly 4 calls", async () => {
    setConnectedIntegration();
    queueFetchResponses([
      okOutcome({ id: 777 }), // recipient
      okOutcome({ id: "quote-id-1" }), // quote
      okOutcome({ id: 5555 }), // transfer
      okOutcome({}), // fund
    ]);

    const result = await sendWisePayout(BRAND_ID, inputFromBlob(LEGACY_BLOB));

    expect(result.ok).toBe(true);

    // No account-requirements probe: the USD path costs no extra round-trip.
    expect(fetchMock()).toHaveBeenCalledTimes(4);
    expect(calledUrl(0)).toContain("/v1/accounts");
    expect(calledUrl(1)).toContain(`/v3/profiles/${PROFILE_ID}/quotes`);
    expect(calledUrl(2)).toContain("/v1/transfers");
    expect(calledUrl(3)).toContain("/payments");
    expect(allUrls().some((u) => u.includes("account-requirements"))).toBe(false);

    // Byte-for-byte identical request bodies.
    expect(rawBody(0)).toBe(LEGACY_RECIPIENT_BODY);
    expect(rawBody(1)).toBe(LEGACY_QUOTE_BODY);
  });

  it("returns the legacy result shape — no targetCurrency/FX keys appear", async () => {
    setConnectedIntegration();
    queueFetchResponses([
      okOutcome({ id: 777 }),
      okOutcome({ id: "quote-id-1", rate: 1 }),
      okOutcome({ id: 5555 }),
      okOutcome({}),
    ]);

    const result = await sendWisePayout(BRAND_ID, inputFromBlob(LEGACY_BLOB));

    expect(result.ok).toBe(true);
    // An existing caller reading this object must see nothing new.
    expect(result).not.toHaveProperty("targetCurrency");
    expect(result).not.toHaveProperty("exchangeRate");
    expect(result).not.toHaveProperty("targetAmount");
  });

  it("a blob that is corrupt or undecryptable degrades to the USD path, never to an error", async () => {
    // Fail-safe direction check: a bad blob must not invent a currency.
    mockDecrypt.mockImplementationOnce(() => {
      throw new Error("bad ciphertext");
    });
    expect(parseWisePayoutCurrency("garbage")).toBeUndefined();
    expect(parseWisePayoutCurrency(JSON.stringify({ wiseEmail: CREATOR_EMAIL }))).toBeUndefined();
  });
});

// ── The uncap actually reaching a creator ──────────────────────────────────

describe("a creator with a stored non-USD currency gets a cross-currency send", () => {
  it("extracts the currency from the blob", () => {
    expect(parseWisePayoutCurrency(PHP_BLOB)).toBe("PHP");
  });

  it("quotes PHP first, probes the corridor, then binds the recipient to PHP", async () => {
    setConnectedIntegration();
    queueFetchResponses([
      okOutcome({ id: "quote-php", rate: 58.25 }), // quote FIRST (requirements are quote-keyed)
      okOutcome(EMAIL_SUPPORTED), // account-requirements probe
      okOutcome({ id: 888 }), // recipient
      okOutcome({ id: 6666 }), // transfer
      okOutcome({}), // fund
    ]);

    const result = await sendWisePayout(BRAND_ID, inputFromBlob(PHP_BLOB));

    expect(result.ok).toBe(true);
    expect(fetchMock()).toHaveBeenCalledTimes(5);

    // Quote must precede the probe — there is no way to ask Wise about a
    // corridor without a quote id.
    expect(calledUrl(0)).toContain(`/v3/profiles/${PROFILE_ID}/quotes`);
    expect(calledUrl(1)).toContain("/v1/quotes/quote-php/account-requirements");
    expect(calledUrl(2)).toContain("/v1/accounts");

    // The quote asks Wise to convert INTO PHP...
    expect(JSON.parse(rawBody(0))).toMatchObject({
      sourceCurrency: "USD",
      targetCurrency: "PHP",
    });
    // ...and the recipient is scoped to PHP, because Wise needs a separate email
    // recipient resource per currency.
    expect(JSON.parse(rawBody(2))).toMatchObject({
      currency: "PHP",
      type: "email",
      details: { email: CREATOR_EMAIL },
    });

    expect(result.targetCurrency).toBe("PHP");
    expect(result.exchangeRate).toBe(58.25);
  });

  it("keeps the USD amount as the obligation — quotes by sourceAmount, never targetAmount", async () => {
    setConnectedIntegration();
    queueFetchResponses([
      okOutcome({ id: "quote-php", rate: 58.25 }),
      okOutcome(EMAIL_SUPPORTED),
      okOutcome({ id: 888 }),
      okOutcome({ id: 6666 }),
      okOutcome({}),
    ]);

    await sendWisePayout(BRAND_ID, inputFromBlob(PHP_BLOB));

    const quote = JSON.parse(rawBody(0)) as Record<string, unknown>;
    // Ripple carries no FX risk: we pin the USD we debit and let Wise convert.
    expect(quote.sourceAmount).toBe(100);
    expect(quote).not.toHaveProperty("targetAmount");
  });
});

// ── Refusing honestly ──────────────────────────────────────────────────────

describe("an unsupported currency refuses cleanly", () => {
  it("creates NO recipient and NO transfer when the corridor has no email group", async () => {
    setConnectedIntegration();
    queueFetchResponses([
      okOutcome({ id: "quote-eur" }), // quote
      okOutcome(EMAIL_UNSUPPORTED), // probe says: IBAN / sort code only
    ]);

    const result = await sendWisePayout(
      BRAND_ID,
      inputFromBlob(JSON.stringify({ wiseEmail: CREATOR_EMAIL, wisePayoutCurrency: "EUR" })),
    );

    expect(result.ok).toBe(false);
    // Stops dead after the probe — money cannot move and nothing needs reconciling.
    expect(fetchMock()).toHaveBeenCalledTimes(2);
    expect(allUrls().some((u) => u.includes("/v1/accounts"))).toBe(false);
    expect(allUrls().some((u) => u.includes("/v1/transfers"))).toBe(false);
    expect(result.transferId).toBeUndefined();
    expect(result.recipientId).toBeUndefined();

    // The message must be actionable, not just "failed".
    expect(result.error).toContain("EUR");
    expect(result.error).toContain("bank details");
    expect(result.error).toMatch(/iban|sort_code/i);
  });

  it("refuses a malformed stored currency before any provider call at all", async () => {
    setConnectedIntegration();

    const result = await sendWisePayout(
      BRAND_ID,
      inputFromBlob(JSON.stringify({ wiseEmail: CREATOR_EMAIL, wisePayoutCurrency: "EUROS" })),
    );

    expect(result.ok).toBe(false);
    expect(fetchMock()).toHaveBeenCalledTimes(0);
    // Critically: it must NOT silently degrade into a USD send.
    expect(result.error).toContain("EUROS");
  });
});
