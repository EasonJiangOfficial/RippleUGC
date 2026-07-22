/**
 * Unit tests for lib/payout/wise-client.ts.
 * Validates wiseGetProfiles (Bearer auth) and wiseTestConnection
 * (profile selection, BUSINESS preference, failure handling).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import {
  wiseGetProfiles,
  wiseTestConnection,
  wiseResolveProfileSelection,
  wiseGetBalances,
  sumAvailableBalance,
  getWiseBaseUrl,
  type WiseBalance,
} from "@/lib/payout/wise-client";

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

const ORIGINAL_PAYMENT_MODE = process.env.PAYMENT_MODE;

describe("wiseGetProfiles", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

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

  it("GETs /v2/profiles with Bearer auth and returns profile array", async () => {
    const profiles = [
      { id: 1, type: "PERSONAL", details: { firstName: "Ada" } },
      { id: 2, type: "BUSINESS", details: { businessName: "Acme" } },
    ];
    fetchSpy.mockResolvedValueOnce(jsonResponse(200, profiles));

    const result = await wiseGetProfiles("my-token", false);
    expect(result).toEqual(profiles);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("sandbox.transferwise.tech/v2/profiles");
    expect(init.method).toBe("GET");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer my-token",
    );
  });

  it("throws 'invalid or unauthorized' on 401", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(401, { error: "unauthorized" }));

    await expect(wiseGetProfiles("bad", false)).rejects.toThrow(
      /invalid or unauthorized/i,
    );
  });

  it("throws 'invalid or unauthorized' on 403", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(403, {}));

    await expect(wiseGetProfiles("bad", false)).rejects.toThrow(
      /invalid or unauthorized/i,
    );
  });

  it("throws with status for non-401/403 failures", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(500, {}));

    await expect(wiseGetProfiles("t", false)).rejects.toThrow(/status 500/);
  });

  it("throws 'Unable to reach Wise' on network error", async () => {
    fetchSpy.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    await expect(wiseGetProfiles("t", false)).rejects.toThrow(
      /unable to reach wise/i,
    );
  });

  it("throws 'Wise request timed out' on TimeoutError", async () => {
    const err = new Error("timeout");
    err.name = "TimeoutError";
    fetchSpy.mockRejectedValueOnce(err);

    await expect(wiseGetProfiles("t", false)).rejects.toThrow(/timed out/i);
  });

  it("throws when response payload is not an array", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(200, { not: "array" }));

    await expect(wiseGetProfiles("t", false)).rejects.toThrow(
      /unexpected profile/i,
    );
  });

  it("filters out malformed profile entries (missing id/type)", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(200, [
        { id: 1, type: "BUSINESS", details: {} },
        { id: "not-number", type: "BUSINESS", details: {} },
        { type: "BUSINESS", details: {} },
      ]),
    );

    const result = await wiseGetProfiles("t", false);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe(1);
  });
});

describe("wiseTestConnection", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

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

  it("picks the first BUSINESS profile when both types exist", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(200, [
        { id: 10, type: "PERSONAL", details: { firstName: "Ada" } },
        {
          id: 20,
          type: "BUSINESS",
          details: { businessName: "Acme Ltd" },
        },
        {
          id: 30,
          type: "BUSINESS",
          details: { businessName: "Second Co" },
        },
      ]),
    );

    const result = await wiseTestConnection("tok", false);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.profileId).toBe(20);
      expect(result.profileName).toBe("Acme Ltd");
      expect(result.profileType).toBe("BUSINESS");
    }
  });

  it("falls back to the first profile if no BUSINESS profile exists", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(200, [
        {
          id: 77,
          type: "PERSONAL",
          details: { firstName: "Grace", lastName: "Hopper" },
        },
      ]),
    );

    const result = await wiseTestConnection("tok", false);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.profileId).toBe(77);
      expect(result.profileName).toBe("Grace Hopper");
      expect(result.profileType).toBe("PERSONAL");
    }
  });

  it("returns { ok: false } when profile list is empty", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(200, []));

    const result = await wiseTestConnection("tok", false);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/no wise profiles/i);
    }
  });

  it("returns { ok: false, error } when API errors out", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(401, {}));

    const result = await wiseTestConnection("bad-tok", false);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/invalid or unauthorized/i);
    }
  });

  it("returns { ok: false, error } when network throws", async () => {
    fetchSpy.mockRejectedValueOnce(new Error("network down"));

    const result = await wiseTestConnection("tok", false);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/unable to reach wise/i);
    }
  });
});

describe("wiseResolveProfileSelection (explicit profile selection, G13)", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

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

  it("single business profile + no requested id → auto-selects it", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(200, [
        { id: 10, type: "PERSONAL", details: { firstName: "Ada" } },
        { id: 20, type: "BUSINESS", details: { businessName: "Acme Ltd" } },
      ]),
    );

    const result = await wiseResolveProfileSelection("tok", false);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.profileId).toBe(20);
      expect(result.profileName).toBe("Acme Ltd");
      expect(result.profileType).toBe("BUSINESS");
    }
  });

  it("multiple business profiles + no requested id → needsSelection with candidate list", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(200, [
        { id: 20, type: "BUSINESS", details: { businessName: "Acme Ltd" } },
        { id: 30, type: "BUSINESS", details: { businessName: "Second Co" } },
      ]),
    );

    const result = await wiseResolveProfileSelection("tok", false);
    expect(result.ok).toBe(false);
    if (!result.ok && result.needsSelection) {
      expect(result.needsSelection).toBe(true);
      expect(result.profiles).toEqual([
        { id: 20, name: "Acme Ltd", type: "BUSINESS" },
        { id: 30, name: "Second Co", type: "BUSINESS" },
      ]);
      expect(result.error).toMatch(/multiple/i);
    } else {
      throw new Error("expected needsSelection");
    }
  });

  it("multiple business profiles + valid requested id → selects that profile", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(200, [
        { id: 20, type: "BUSINESS", details: { businessName: "Acme Ltd" } },
        { id: 30, type: "BUSINESS", details: { businessName: "Second Co" } },
      ]),
    );

    const result = await wiseResolveProfileSelection("tok", false, 30);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.profileId).toBe(30);
      expect(result.profileName).toBe("Second Co");
      expect(result.profileType).toBe("BUSINESS");
    }
  });

  it("requested id that is not a business profile → needsSelection re-prompt", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(200, [
        { id: 10, type: "PERSONAL", details: { firstName: "Ada" } },
        { id: 20, type: "BUSINESS", details: { businessName: "Acme Ltd" } },
      ]),
    );

    // 10 is a PERSONAL profile — must not be selectable.
    const result = await wiseResolveProfileSelection("tok", false, 10);
    expect(result.ok).toBe(false);
    if (!result.ok && result.needsSelection) {
      expect(result.profiles).toEqual([
        { id: 20, name: "Acme Ltd", type: "BUSINESS" },
      ]);
    } else {
      throw new Error("expected needsSelection");
    }
  });

  it("PERSONAL-only token → explicit rejection (business required by default)", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(200, [
        { id: 77, type: "PERSONAL", details: { firstName: "Grace", lastName: "Hopper" } },
      ]),
    );

    const result = await wiseResolveProfileSelection("tok", false);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/business profile/i);
      // Not a selection prompt — there is nothing selectable.
      expect("needsSelection" in result && result.needsSelection).toBeFalsy();
    }
  });

  it("case-insensitive business type match (lowercase 'business')", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(200, [
        { id: 42, type: "business", details: { businessName: "Lower Co" } },
      ]),
    );

    const result = await wiseResolveProfileSelection("tok", false);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.profileId).toBe(42);
      expect(result.profileType).toBe("business");
    }
  });

  it("empty profile list → ok:false, no selection", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(200, []));

    const result = await wiseResolveProfileSelection("tok", false);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/no wise profiles/i);
    }
  });

  it("unreachable / invalid token → ok:false with sanitized error (token never returned)", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(401, {}));

    const result = await wiseResolveProfileSelection("super-secret-token", false);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/invalid or unauthorized/i);
      expect(JSON.stringify(result)).not.toContain("super-secret-token");
    }
  });

  it("empty/whitespace token → rejected without any fetch", async () => {
    const result = await wiseResolveProfileSelection("   ", false);
    expect(result.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("trims the token before sending it as the Bearer credential", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(200, [
        { id: 20, type: "BUSINESS", details: { businessName: "Acme Ltd" } },
      ]),
    );

    await wiseResolveProfileSelection("  padded-token  ", false);
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer padded-token",
    );
  });
});

describe("wiseGetBalances", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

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

  it("hits the v4 STANDARD balances endpoint for the profile and returns well-formed rows", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(200, [
        { currency: "USD", amount: { value: 100.5, currency: "USD" } },
      ]),
    );

    const result = await wiseGetBalances("tok", false, 4242);
    expect(result).toEqual([
      { currency: "USD", amount: { value: 100.5, currency: "USD" } },
    ]);
    const [url] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/v4/profiles/4242/balances?types=STANDARD");
  });

  it("returns null on non-ok response (fail closed)", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(500, {}));
    expect(await wiseGetBalances("tok", false, 1)).toBeNull();
  });

  it("returns null on network error (fail closed)", async () => {
    fetchSpy.mockRejectedValueOnce(new Error("ECONNRESET"));
    expect(await wiseGetBalances("tok", false, 1)).toBeNull();
  });

  it("returns null when the payload is not an array", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(200, { not: "array" }));
    expect(await wiseGetBalances("tok", false, 1)).toBeNull();
  });

  it("filters out malformed and non-finite rows (NaN/Infinity dropped)", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(200, [
        { currency: "USD", amount: { value: 10, currency: "USD" } },
        null,
        { currency: 123, amount: { value: 5 } }, // non-string currency
        { currency: "USD" }, // missing amount
        { currency: "USD", amount: { value: Number.NaN } },
        { currency: "USD", amount: { value: Number.POSITIVE_INFINITY } },
      ]),
    );

    const result = await wiseGetBalances("tok", false, 1);
    expect(result).toEqual([
      { currency: "USD", amount: { value: 10, currency: "USD" } },
    ]);
  });

  it("returns an empty array for an empty balances payload", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(200, []));
    expect(await wiseGetBalances("tok", false, 1)).toEqual([]);
  });
});

describe("sumAvailableBalance", () => {
  const bal = (currency: string, value: number): WiseBalance => ({
    currency,
    amount: { value, currency },
  });

  it("sums a single matching-currency balance", () => {
    expect(sumAvailableBalance([bal("USD", 42.5)], "USD")).toBe(42.5);
  });

  it("sums MULTIPLE / duplicate USD balances together", () => {
    const total = sumAvailableBalance(
      [bal("USD", 10.01), bal("USD", 20.02), bal("EUR", 99)],
      "USD",
    );
    expect(total).toBeCloseTo(30.03, 10);
  });

  it("matches currency case-insensitively", () => {
    expect(sumAvailableBalance([bal("usd", 5), bal("Usd", 7)], "USD")).toBe(12);
  });

  it("returns 0 when no balance matches the currency", () => {
    expect(sumAvailableBalance([bal("EUR", 100)], "USD")).toBe(0);
  });

  it("returns 0 for an empty balance list", () => {
    expect(sumAvailableBalance([], "USD")).toBe(0);
  });

  it("keeps negative balances (real spendable-reducing figure)", () => {
    expect(sumAvailableBalance([bal("USD", 50), bal("USD", -20)], "USD")).toBe(30);
  });

  it("skips NaN so a corrupt row cannot poison the sum", () => {
    expect(
      sumAvailableBalance([bal("USD", 40), bal("USD", Number.NaN)], "USD"),
    ).toBe(40);
  });

  it("skips ±Infinity so a corrupt row cannot inflate available funds", () => {
    expect(
      sumAvailableBalance(
        [bal("USD", 40), bal("USD", Number.POSITIVE_INFINITY)],
        "USD",
      ),
    ).toBe(40);
    expect(
      sumAvailableBalance(
        [bal("USD", 40), bal("USD", Number.NEGATIVE_INFINITY)],
        "USD",
      ),
    ).toBe(40);
  });

  it("tolerates malformed rows (null entry, missing amount, non-string currency)", () => {
    const balances = [
      bal("USD", 15),
      null as unknown as WiseBalance,
      { currency: "USD" } as unknown as WiseBalance,
      { currency: 5, amount: { value: 100 } } as unknown as WiseBalance,
    ];
    expect(sumAvailableBalance(balances, "USD")).toBe(15);
  });

  it("handles cent-boundary precision (one cent over a dollar)", () => {
    expect(sumAvailableBalance([bal("USD", 1.01)], "USD")).toBeCloseTo(1.01, 10);
  });
});

describe("getWiseBaseUrl", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    process.env.PAYMENT_MODE = ORIGINAL_PAYMENT_MODE;
  });

  it("returns sandbox base when live=false regardless of env", () => {
    vi.stubEnv("PAYMENT_MODE", "live");
    expect(getWiseBaseUrl(false)).toContain("sandbox.transferwise.tech");
  });

  it("returns sandbox base when env != live even if live=true", () => {
    vi.stubEnv("PAYMENT_MODE", "sandbox");
    expect(getWiseBaseUrl(true)).toContain("sandbox.transferwise.tech");
  });

  it("returns live base when live=true AND PAYMENT_MODE=live", () => {
    vi.stubEnv("PAYMENT_MODE", "live");
    const url = getWiseBaseUrl(true);
    expect(url).toBe("https://api.wise.com");
    expect(url).not.toContain("sandbox");
  });
});
