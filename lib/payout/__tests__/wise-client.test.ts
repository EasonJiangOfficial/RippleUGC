/**
 * Unit tests for lib/payout/wise-client.ts.
 * Validates wiseGetProfiles (Bearer auth) and wiseTestConnection
 * (profile selection, BUSINESS preference, failure handling).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import {
  wiseGetProfiles,
  wiseTestConnection,
  getWiseBaseUrl,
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
