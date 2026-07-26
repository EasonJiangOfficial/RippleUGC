/**
 * Unit tests for the PayPal platform balance read in lib/payout/paypal-client.ts
 * — `paypalGetBalances` (Transaction Search `GET /v1/reporting/balances`),
 * `decimalStringToCents`, and `selectAvailableBalanceCents`.
 *
 * The HTTP layer is the global `fetch`, stubbed here. NOTHING in this file ever
 * contacts PayPal, live or sandbox.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import {
  paypalGetBalances,
  decimalStringToCents,
  selectAvailableBalanceCents,
  type PayPalBalance,
} from "@/lib/payout/paypal-client";

const SANDBOX = "https://api-m.sandbox.paypal.com";
const LIVE = "https://api-m.paypal.com";

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function tokenOk(): Response {
  return jsonResponse(200, { access_token: "tok-abc" });
}

/** Reproduces what `AbortSignal.timeout` rejects `fetch` with. */
function timeoutError(): Error {
  const err = new Error("The operation was aborted due to timeout");
  err.name = "TimeoutError";
  return err;
}

function usdRow(value: string): PayPalBalance {
  return {
    currency: "USD",
    primary: true,
    total_balance: { currency_code: "USD", value: "999999.99" },
    available_balance: { currency_code: "USD", value },
    withheld_balance: { currency_code: "USD", value: "0.00" },
  };
}

// ─── decimalStringToCents ────────────────────────────────────────────────────

describe("decimalStringToCents", () => {
  it("converts two-decimal amounts exactly (the float traps)", () => {
    // 1234.56 * 100 === 123455.99999999999 in IEEE-754 — a naive Math.trunc
    // conversion loses a cent here.
    expect(decimalStringToCents("1234.56")).toBe(123_456);
    expect(decimalStringToCents("0.29")).toBe(29);
    expect(decimalStringToCents("0.07")).toBe(7);
    expect(decimalStringToCents("8.11")).toBe(811);
    expect(decimalStringToCents("70.07")).toBe(7_007);
  });

  it("pads a single fractional digit to cents (0.1 is ten cents, not one)", () => {
    expect(decimalStringToCents("0.1")).toBe(10);
    expect(decimalStringToCents("0.2")).toBe(20);
    expect(decimalStringToCents("12.5")).toBe(1_250);
  });

  it("handles whole amounts, zeros and trailing-zero decimals", () => {
    expect(decimalStringToCents("0")).toBe(0);
    expect(decimalStringToCents("0.00")).toBe(0);
    expect(decimalStringToCents("0.0")).toBe(0);
    expect(decimalStringToCents("100")).toBe(10_000);
    expect(decimalStringToCents("100.00")).toBe(10_000);
    expect(decimalStringToCents("0.10")).toBe(10);
  });

  it("keeps the sign on a negative balance", () => {
    expect(decimalStringToCents("-5.25")).toBe(-525);
    expect(decimalStringToCents("-0.01")).toBe(-1);
  });

  it("tolerates surrounding whitespace", () => {
    expect(decimalStringToCents("  12.34  ")).toBe(1_234);
  });

  it("rejects anything it cannot represent exactly rather than guessing", () => {
    expect(decimalStringToCents("1.234")).toBeNull(); // 3+ decimals: no rounding decision is safe
    expect(decimalStringToCents("1e3")).toBeNull();
    expect(decimalStringToCents("1,234.56")).toBeNull();
    expect(decimalStringToCents("abc")).toBeNull();
    expect(decimalStringToCents("")).toBeNull();
    expect(decimalStringToCents(".5")).toBeNull();
    expect(decimalStringToCents("12.")).toBeNull();
    expect(decimalStringToCents("+12.34")).toBeNull();
    expect(decimalStringToCents("NaN")).toBeNull();
    expect(decimalStringToCents("Infinity")).toBeNull();
  });

  it("rejects non-string inputs (a JSON number is NOT the documented shape)", () => {
    expect(decimalStringToCents(1234.56)).toBeNull();
    expect(decimalStringToCents(null)).toBeNull();
    expect(decimalStringToCents(undefined)).toBeNull();
    expect(decimalStringToCents({ value: "1.00" })).toBeNull();
  });

  it("rejects magnitudes beyond exact integer-cent representation", () => {
    expect(decimalStringToCents("999999999999999999.99")).toBeNull();
  });
});

// ─── selectAvailableBalanceCents ─────────────────────────────────────────────

describe("selectAvailableBalanceCents", () => {
  it("selects USD out of a multi-currency response", () => {
    const balances: PayPalBalance[] = [
      {
        currency: "EUR",
        available_balance: { currency_code: "EUR", value: "5000.00" },
      },
      usdRow("123.45"),
      {
        currency: "GBP",
        available_balance: { currency_code: "GBP", value: "9999.99" },
      },
    ];
    expect(selectAvailableBalanceCents(balances, "USD")).toEqual({
      ok: true,
      availableCents: 12_345,
      found: true,
    });
  });

  it("does NOT pick the first row when USD is not first", () => {
    const balances: PayPalBalance[] = [
      {
        currency: "JPY",
        available_balance: { currency_code: "JPY", value: "80000" },
      },
      usdRow("1.00"),
    ];
    const result = selectAvailableBalanceCents(balances, "USD");
    expect(result).toEqual({ ok: true, availableCents: 100, found: true });
  });

  it("reads AVAILABLE, never total (withheld funds are not spendable)", () => {
    const balances: PayPalBalance[] = [
      {
        currency: "USD",
        total_balance: { currency_code: "USD", value: "1000.00" },
        available_balance: { currency_code: "USD", value: "250.00" },
        withheld_balance: { currency_code: "USD", value: "750.00" },
      },
    ];
    expect(selectAvailableBalanceCents(balances, "USD")).toEqual({
      ok: true,
      availableCents: 25_000,
      found: true,
    });
  });

  it("reports found:false with 0 cents when the account holds no USD at all", () => {
    const balances: PayPalBalance[] = [
      {
        currency: "EUR",
        available_balance: { currency_code: "EUR", value: "5000.00" },
      },
    ];
    expect(selectAvailableBalanceCents(balances, "USD")).toEqual({
      ok: true,
      availableCents: 0,
      found: false,
    });
  });

  it("reports found:false with 0 cents for an entirely empty balances array", () => {
    expect(selectAvailableBalanceCents([], "USD")).toEqual({
      ok: true,
      availableCents: 0,
      found: false,
    });
  });

  it("matches currency case-insensitively", () => {
    const balances: PayPalBalance[] = [
      { currency: "usd", available_balance: { currency_code: "usd", value: "7.00" } },
    ];
    expect(selectAvailableBalanceCents(balances, "USD")).toEqual({
      ok: true,
      availableCents: 700,
      found: true,
    });
  });

  it("falls back to available_balance.currency_code when the row has no `currency`", () => {
    const balances: PayPalBalance[] = [
      { available_balance: { currency_code: "USD", value: "42.42" } },
    ];
    expect(selectAvailableBalanceCents(balances, "USD")).toEqual({
      ok: true,
      availableCents: 4_242,
      found: true,
    });
  });

  it("sums multiple USD rows", () => {
    const balances: PayPalBalance[] = [usdRow("10.01"), usdRow("0.99")];
    expect(selectAvailableBalanceCents(balances, "USD")).toEqual({
      ok: true,
      availableCents: 1_100,
      found: true,
    });
  });

  it("FAILS (never zeroes) when a matching USD row has an unparseable amount", () => {
    const balances: PayPalBalance[] = [
      { currency: "USD", available_balance: { currency_code: "USD", value: "not-a-number" } },
    ];
    const result = selectAvailableBalanceCents(balances, "USD");
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toContain("USD");
  });

  it("FAILS when a matching USD row is missing available_balance entirely", () => {
    const balances: PayPalBalance[] = [
      { currency: "USD", total_balance: { currency_code: "USD", value: "500.00" } },
    ];
    expect(selectAvailableBalanceCents(balances, "USD").ok).toBe(false);
  });

  it("FAILS when the USD amount arrives as a JSON number instead of a string", () => {
    const balances = [
      { currency: "USD", available_balance: { currency_code: "USD", value: 123.45 } },
    ] as unknown as PayPalBalance[];
    expect(selectAvailableBalanceCents(balances, "USD").ok).toBe(false);
  });

  it("FAILS if ANY matching row is unreadable, even when another parses", () => {
    const balances: PayPalBalance[] = [
      usdRow("10.00"),
      { currency: "USD", available_balance: { currency_code: "USD", value: "???" } },
    ];
    expect(selectAvailableBalanceCents(balances, "USD").ok).toBe(false);
  });

  it("skips null/garbage rows without crashing", () => {
    const balances = [
      null,
      undefined,
      { currency: 42 },
      usdRow("3.00"),
    ] as unknown as PayPalBalance[];
    expect(selectAvailableBalanceCents(balances, "USD")).toEqual({
      ok: true,
      availableCents: 300,
      found: true,
    });
  });
});

// ─── paypalGetBalances ───────────────────────────────────────────────────────

describe("paypalGetBalances", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  const ORIGINAL_PAYMENT_MODE = process.env.PAYMENT_MODE;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("PAYMENT_MODE", "sandbox");
    fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    process.env.PAYMENT_MODE = ORIGINAL_PAYMENT_MODE;
  });

  it("GETs /v1/reporting/balances with the bearer token and returns the rows", async () => {
    fetchSpy
      .mockResolvedValueOnce(tokenOk())
      .mockResolvedValueOnce(jsonResponse(200, { balances: [usdRow("100.50")] }));

    const result = await paypalGetBalances("client", "secret", false);

    expect(result).toEqual({ ok: true, balances: [usdRow("100.50")] });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const [url, init] = fetchSpy.mock.calls[1] as [string, RequestInit];
    expect(url).toBe(`${SANDBOX}/v1/reporting/balances`);
    expect(init.method).toBe("GET");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok-abc");
    expect(init.signal).toBeDefined();
  });

  it("does NOT narrow the request with a currency_code filter", async () => {
    fetchSpy
      .mockResolvedValueOnce(tokenOk())
      .mockResolvedValueOnce(jsonResponse(200, { balances: [] }));

    await paypalGetBalances("client", "secret", false);

    expect(fetchSpy.mock.calls[1][0]).not.toContain("currency_code");
  });

  it("accepts an empty balances array as a successful read", async () => {
    fetchSpy
      .mockResolvedValueOnce(tokenOk())
      .mockResolvedValueOnce(jsonResponse(200, { balances: [] }));

    expect(await paypalGetBalances("client", "secret", false)).toEqual({
      ok: true,
      balances: [],
    });
  });

  it("never retries — exactly one token call and one balance call", async () => {
    fetchSpy
      .mockResolvedValueOnce(tokenOk())
      .mockResolvedValueOnce(jsonResponse(500, { name: "INTERNAL_SERVER_ERROR" }));

    await paypalGetBalances("client", "secret", false);

    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  // ── environment gating (R3: never hardcode a host) ──

  it("uses the SANDBOX host when live=true but PAYMENT_MODE is sandbox", async () => {
    vi.stubEnv("PAYMENT_MODE", "sandbox");
    fetchSpy
      .mockResolvedValueOnce(tokenOk())
      .mockResolvedValueOnce(jsonResponse(200, { balances: [] }));

    await paypalGetBalances("client", "secret", true);

    expect(fetchSpy.mock.calls[0][0]).toBe(`${SANDBOX}/v1/oauth2/token`);
    expect(fetchSpy.mock.calls[1][0]).toBe(`${SANDBOX}/v1/reporting/balances`);
  });

  it("uses the SANDBOX host when PAYMENT_MODE is live but live=false", async () => {
    vi.stubEnv("PAYMENT_MODE", "live");
    fetchSpy
      .mockResolvedValueOnce(tokenOk())
      .mockResolvedValueOnce(jsonResponse(200, { balances: [] }));

    await paypalGetBalances("client", "secret", false);

    expect(fetchSpy.mock.calls[1][0]).toBe(`${SANDBOX}/v1/reporting/balances`);
  });

  it("uses the LIVE host ONLY when live=true AND PAYMENT_MODE=live", async () => {
    vi.stubEnv("PAYMENT_MODE", "live");
    fetchSpy
      .mockResolvedValueOnce(tokenOk())
      .mockResolvedValueOnce(jsonResponse(200, { balances: [] }));

    await paypalGetBalances("client", "secret", true);

    expect(fetchSpy.mock.calls[1][0]).toBe(`${LIVE}/v1/reporting/balances`);
  });

  // ── failure taxonomy ──

  it("PERMISSION on 403 NOT_AUTHORIZED, naming the Transaction Search feature", async () => {
    fetchSpy.mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(
      jsonResponse(403, {
        name: "NOT_AUTHORIZED",
        message: "Authorization failed due to insufficient permissions.",
        details: [{ issue: "PERMISSION_DENIED" }],
      }),
    );

    const result = await paypalGetBalances("client", "secret", false);

    expect(result.ok).toBe(false);
    expect((result as { kind: string }).kind).toBe("PERMISSION");
    expect((result as { error: string }).error).toContain("Transaction Search");
    expect((result as { error: string }).error).toContain("NOT_AUTHORIZED");
  });

  it("PERMISSION when the body says NOT_AUTHORIZED under a non-403 status", async () => {
    fetchSpy
      .mockResolvedValueOnce(tokenOk())
      .mockResolvedValueOnce(jsonResponse(400, { name: "NOT_AUTHORIZED" }));

    const result = await paypalGetBalances("client", "secret", false);
    expect((result as { kind: string }).kind).toBe("PERMISSION");
  });

  it("AUTH on a 401 from the balance call", async () => {
    fetchSpy
      .mockResolvedValueOnce(tokenOk())
      .mockResolvedValueOnce(jsonResponse(401, { name: "AUTHENTICATION_FAILURE" }));

    const result = await paypalGetBalances("client", "secret", false);

    expect(result.ok).toBe(false);
    expect((result as { kind: string }).kind).toBe("AUTH");
  });

  it("AUTH when the OAuth token exchange itself is rejected", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(401, {
        error: "invalid_client",
        error_description: "Client Authentication failed",
      }),
    );

    const result = await paypalGetBalances("bad", "creds", false);

    expect(result.ok).toBe(false);
    expect((result as { kind: string }).kind).toBe("AUTH");
    expect(fetchSpy).toHaveBeenCalledTimes(1); // never reaches the balance call
  });

  it("NETWORK when PayPal is unreachable during the token exchange", async () => {
    fetchSpy.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    const result = await paypalGetBalances("client", "secret", false);

    expect(result.ok).toBe(false);
    expect((result as { kind: string }).kind).toBe("NETWORK");
  });

  it("NETWORK when the token exchange times out", async () => {
    fetchSpy.mockRejectedValueOnce(timeoutError());

    const result = await paypalGetBalances("client", "secret", false);

    expect((result as { kind: string }).kind).toBe("NETWORK");
    expect((result as { error: string }).error).toContain("timed out");
  });

  it("NETWORK when the BALANCE call times out (bounded, never hangs the tick)", async () => {
    fetchSpy.mockResolvedValueOnce(tokenOk()).mockRejectedValueOnce(timeoutError());

    const result = await paypalGetBalances("client", "secret", false);

    expect(result.ok).toBe(false);
    expect((result as { kind: string }).kind).toBe("NETWORK");
    expect((result as { error: string }).error).toContain("timed out");
  });

  it("NETWORK when the balance call throws a non-timeout transport error", async () => {
    fetchSpy.mockResolvedValueOnce(tokenOk()).mockRejectedValueOnce(new Error("socket hang up"));

    const result = await paypalGetBalances("client", "secret", false);

    expect((result as { kind: string }).kind).toBe("NETWORK");
    expect((result as { error: string }).error).toBe("Unable to reach PayPal");
  });

  it("HTTP on a 500 from PayPal", async () => {
    fetchSpy
      .mockResolvedValueOnce(tokenOk())
      .mockResolvedValueOnce(jsonResponse(503, { name: "SERVICE_UNAVAILABLE" }));

    const result = await paypalGetBalances("client", "secret", false);

    expect(result.ok).toBe(false);
    expect((result as { kind: string }).kind).toBe("HTTP");
  });

  it("HTTP on a 429 rate limit (retryable later, never here)", async () => {
    fetchSpy
      .mockResolvedValueOnce(tokenOk())
      .mockResolvedValueOnce(jsonResponse(429, { name: "RATE_LIMIT_REACHED" }));

    expect((await paypalGetBalances("client", "secret", false)) as { kind: string }).toMatchObject({
      ok: false,
      kind: "HTTP",
    });
  });

  it("classifies a non-JSON error body by status alone", async () => {
    fetchSpy.mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce({
      ok: false,
      status: 502,
      json: async () => {
        throw new Error("Unexpected token < in JSON");
      },
    } as unknown as Response);

    const result = await paypalGetBalances("client", "secret", false);

    expect((result as { kind: string }).kind).toBe("HTTP");
    expect((result as { error: string }).error).toContain("502");
  });

  it("MALFORMED when a 200 body is not valid JSON", async () => {
    fetchSpy.mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error("Unexpected end of JSON input");
      },
    } as unknown as Response);

    const result = await paypalGetBalances("client", "secret", false);

    expect(result.ok).toBe(false);
    expect((result as { kind: string }).kind).toBe("MALFORMED");
  });

  it("MALFORMED when a 200 body has no `balances` array", async () => {
    fetchSpy
      .mockResolvedValueOnce(tokenOk())
      .mockResolvedValueOnce(jsonResponse(200, { account_id: "ACC", as_of_time: "now" }));

    const result = await paypalGetBalances("client", "secret", false);

    expect((result as { kind: string }).kind).toBe("MALFORMED");
  });

  it("MALFORMED when `balances` is present but not an array", async () => {
    fetchSpy
      .mockResolvedValueOnce(tokenOk())
      .mockResolvedValueOnce(jsonResponse(200, { balances: { currency: "USD" } }));

    expect((await paypalGetBalances("client", "secret", false)) as { kind: string }).toMatchObject({
      ok: false,
      kind: "MALFORMED",
    });
  });

  it("MALFORMED when the 200 body is null", async () => {
    fetchSpy
      .mockResolvedValueOnce(tokenOk())
      .mockResolvedValueOnce(jsonResponse(200, null));

    expect((await paypalGetBalances("client", "secret", false)) as { kind: string }).toMatchObject({
      ok: false,
      kind: "MALFORMED",
    });
  });

  it("never leaks the client secret into an error message", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(401, { error_description: "Client Authentication failed" }),
    );

    const result = await paypalGetBalances("client-id-xyz", "super-secret-value", false);

    expect(JSON.stringify(result)).not.toContain("super-secret-value");
  });
});
