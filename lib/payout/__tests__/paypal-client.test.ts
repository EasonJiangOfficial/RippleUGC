/**
 * Unit tests for lib/payout/paypal-client.ts.
 * Validates paypalGetAccessToken (OAuth2 client_credentials) and
 * paypalTestConnection (token + userinfo) against the global `fetch`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import {
  paypalGetAccessToken,
  paypalTestConnection,
  getPayPalBaseUrl,
} from "@/lib/payout/paypal-client";

function jsonResponse(
  status: number,
  body: Record<string, unknown>,
): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

const ORIGINAL_PAYMENT_MODE = process.env.PAYMENT_MODE;

describe("paypalGetAccessToken", () => {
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

  it("POSTs to /v1/oauth2/token with Basic auth + grant_type=client_credentials", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(200, { access_token: "abc123" }),
    );

    const token = await paypalGetAccessToken("client", "secret", false);
    expect(token).toBe("abc123");

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("sandbox.paypal.com/v1/oauth2/token");
    expect(init.method).toBe("POST");
    expect(init.body).toBe("grant_type=client_credentials");

    const expectedBasic = Buffer.from("client:secret").toString("base64");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Basic ${expectedBasic}`,
    );
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe(
      "application/x-www-form-urlencoded",
    );
  });

  it("throws with sanitized message on 401 (invalid_client)", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(401, {
        error: "invalid_client",
        error_description: "Client Authentication failed",
      }),
    );

    await expect(
      paypalGetAccessToken("bad", "bad", false),
    ).rejects.toThrow(/Client Authentication failed/);
  });

  it("throws with default message when error payload is empty", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(500, {}));

    await expect(
      paypalGetAccessToken("c", "s", false),
    ).rejects.toThrow(/authentication failed|status 500/i);
  });

  it("throws 'Unable to reach PayPal' on network error", async () => {
    fetchSpy.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    await expect(
      paypalGetAccessToken("c", "s", false),
    ).rejects.toThrow(/unable to reach paypal/i);
  });

  it("throws 'PayPal request timed out' on TimeoutError", async () => {
    const timeoutErr = new Error("Timed out");
    timeoutErr.name = "TimeoutError";
    fetchSpy.mockRejectedValueOnce(timeoutErr);

    await expect(
      paypalGetAccessToken("c", "s", false),
    ).rejects.toThrow(/timed out/i);
  });
});

describe("paypalTestConnection", () => {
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

  it("returns { ok: true, accountEmail } when token + userinfo both succeed", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse(200, { access_token: "tok-abc" }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          email: "merchant@example.com",
          user_id: "USR-1",
        }),
      );

    const result = await paypalTestConnection("c", "s", false);
    expect(result).toEqual({
      ok: true,
      accountEmail: "merchant@example.com",
      accountId: "USR-1",
    });

    // Userinfo was called with Bearer tok-abc
    const [userinfoUrl, userinfoInit] = fetchSpy.mock.calls[1] as [
      string,
      RequestInit,
    ];
    expect(userinfoUrl).toContain("/v1/identity/oauth2/userinfo");
    expect((userinfoInit.headers as Record<string, string>).Authorization).toBe(
      "Bearer tok-abc",
    );
  });

  it("returns { ok: true } even if userinfo fails (non-fatal)", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse(200, { access_token: "tok-only" }),
      )
      .mockResolvedValueOnce(jsonResponse(500, { error: "server" }));

    const result = await paypalTestConnection("c", "s", false);
    expect(result).toEqual({ ok: true });
  });

  it("returns { ok: true } even if userinfo network-throws", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse(200, { access_token: "tok-net" }),
      )
      .mockRejectedValueOnce(new Error("network down"));

    const result = await paypalTestConnection("c", "s", false);
    expect(result).toEqual({ ok: true });
  });

  it("returns { ok: false, error } when token fetch fails with 401", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(401, {
        error: "invalid_client",
        error_description: "Client Authentication failed",
      }),
    );

    const result = await paypalTestConnection("bad", "bad", false);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/client authentication failed/i);
    }
    // Userinfo must not have been called
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("returns { ok: false, error } when token fetch throws", async () => {
    fetchSpy.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    const result = await paypalTestConnection("c", "s", false);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/unable to reach paypal/i);
    }
  });
});

describe("getPayPalBaseUrl", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    process.env.PAYMENT_MODE = ORIGINAL_PAYMENT_MODE;
  });

  it("returns sandbox base when live=false regardless of env", () => {
    vi.stubEnv("PAYMENT_MODE", "live");
    expect(getPayPalBaseUrl(false)).toContain("sandbox.paypal.com");
  });

  it("returns sandbox base when env != live even if live=true", () => {
    vi.stubEnv("PAYMENT_MODE", "sandbox");
    expect(getPayPalBaseUrl(true)).toContain("sandbox.paypal.com");
  });

  it("returns live base when live=true AND PAYMENT_MODE=live", () => {
    vi.stubEnv("PAYMENT_MODE", "live");
    const url = getPayPalBaseUrl(true);
    expect(url).toBe("https://api-m.paypal.com");
    expect(url).not.toContain("sandbox");
  });
});
