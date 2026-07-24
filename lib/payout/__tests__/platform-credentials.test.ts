/**
 * Unit tests for lib/payout/platform-credentials.ts — the env-backed
 * accessor for Ripple's OWN (platform) Wise/PayPal payout credentials.
 *
 * Covers:
 *   - configured/unconfigured detection for both providers (presence-only,
 *     never a value leak)
 *   - PLATFORM_PAYPAL_MODE default + normalization
 *   - live verify flows (mocked wise-client / paypal-client) — VERIFIED,
 *     profile mismatch, balance-read failure, network failure
 *   - ADVERSARIAL: no response/thrown-error from any function here ever
 *     contains the configured secret value
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const WISE_SANDBOX_BASE = "https://api.sandbox.transferwise.tech";
const WISE_LIVE_BASE = "https://api.wise.com";
const PAYPAL_SANDBOX_BASE = "https://api-m.sandbox.paypal.com";
const PAYPAL_LIVE_BASE = "https://api-m.paypal.com";

const wiseClientMock = vi.hoisted(() => ({
  wiseGetProfiles: vi.fn(),
  wiseGetBalances: vi.fn(),
  sumAvailableBalance: vi.fn(),
  getWiseBaseUrl: vi.fn(),
}));
vi.mock("@/lib/payout/wise-client", () => wiseClientMock);

const paypalClientMock = vi.hoisted(() => ({
  paypalTestConnection: vi.fn(),
  getPayPalBaseUrl: vi.fn(),
}));
vi.mock("@/lib/payout/paypal-client", () => paypalClientMock);

import {
  getPlatformWiseCredentials,
  isPlatformWiseConfigured,
  getPlatformPayPalMode,
  getPlatformPayPalCredentials,
  isPlatformPayPalConfigured,
  verifyPlatformWiseCredentials,
  verifyPlatformPayPalCredentials,
  getPlatformWiseEffectiveMode,
  getPlatformPayPalEffectiveMode,
} from "@/lib/payout/platform-credentials";

const SECRET_TOKEN = "wise-super-secret-token-xyz";
const SECRET_CLIENT_ID = "paypal-client-id-abc";
const SECRET_CLIENT_SECRET = "paypal-client-secret-def";

const ENV_KEYS = [
  "PLATFORM_WISE_API_TOKEN",
  "PLATFORM_WISE_PROFILE_ID",
  "PLATFORM_PAYPAL_CLIENT_ID",
  "PLATFORM_PAYPAL_CLIENT_SECRET",
  "PLATFORM_PAYPAL_MODE",
] as const;

const ORIGINAL_ENV: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) ORIGINAL_ENV[k] = process.env[k];

function clearEnv() {
  for (const k of ENV_KEYS) delete process.env[k];
}

beforeEach(() => {
  vi.clearAllMocks();
  clearEnv();
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (ORIGINAL_ENV[k] === undefined) delete process.env[k];
    else process.env[k] = ORIGINAL_ENV[k];
  }
});

// ─── getPlatformWiseCredentials / isPlatformWiseConfigured ───────────────────

describe("getPlatformWiseCredentials", () => {
  it("reports unconfigured when both env vars are unset", () => {
    expect(getPlatformWiseCredentials()).toEqual({ configured: false });
    expect(isPlatformWiseConfigured()).toBe(false);
  });

  it("reports unconfigured when only the token is set", () => {
    process.env.PLATFORM_WISE_API_TOKEN = SECRET_TOKEN;
    expect(getPlatformWiseCredentials()).toEqual({ configured: false });
  });

  it("reports unconfigured when only the profile id is set", () => {
    process.env.PLATFORM_WISE_PROFILE_ID = "12345";
    expect(getPlatformWiseCredentials()).toEqual({ configured: false });
  });

  it("reports unconfigured when the profile id doesn't parse as an integer", () => {
    process.env.PLATFORM_WISE_API_TOKEN = SECRET_TOKEN;
    process.env.PLATFORM_WISE_PROFILE_ID = "not-a-number";
    expect(getPlatformWiseCredentials()).toEqual({ configured: false });
  });

  it("reports configured with a parsed integer profile id when both are set", () => {
    process.env.PLATFORM_WISE_API_TOKEN = SECRET_TOKEN;
    process.env.PLATFORM_WISE_PROFILE_ID = "42";
    const result = getPlatformWiseCredentials();
    expect(result).toEqual({
      configured: true,
      value: { apiToken: SECRET_TOKEN, profileId: 42 },
    });
    expect(isPlatformWiseConfigured()).toBe(true);
  });

  it("trims whitespace on both env values", () => {
    process.env.PLATFORM_WISE_API_TOKEN = `  ${SECRET_TOKEN}  `;
    process.env.PLATFORM_WISE_PROFILE_ID = " 42 ";
    const result = getPlatformWiseCredentials();
    expect(result).toEqual({
      configured: true,
      value: { apiToken: SECRET_TOKEN, profileId: 42 },
    });
  });
});

// ─── getPlatformPayPalMode / getPlatformPayPalCredentials ────────────────────

describe("getPlatformPayPalMode", () => {
  it("defaults to sandbox when unset", () => {
    expect(getPlatformPayPalMode()).toBe("sandbox");
  });

  it("defaults to sandbox on an unrecognized value", () => {
    process.env.PLATFORM_PAYPAL_MODE = "bogus";
    expect(getPlatformPayPalMode()).toBe("sandbox");
  });

  it("returns live only for the exact value 'live' (case-insensitive)", () => {
    process.env.PLATFORM_PAYPAL_MODE = "live";
    expect(getPlatformPayPalMode()).toBe("live");
    process.env.PLATFORM_PAYPAL_MODE = "LIVE";
    expect(getPlatformPayPalMode()).toBe("live");
  });
});

describe("getPlatformPayPalCredentials", () => {
  it("reports unconfigured when both env vars are unset", () => {
    expect(getPlatformPayPalCredentials()).toEqual({ configured: false });
    expect(isPlatformPayPalConfigured()).toBe(false);
  });

  it("reports unconfigured when only clientId is set", () => {
    process.env.PLATFORM_PAYPAL_CLIENT_ID = SECRET_CLIENT_ID;
    expect(getPlatformPayPalCredentials()).toEqual({ configured: false });
  });

  it("reports configured (sandbox default mode) when both id + secret are set", () => {
    process.env.PLATFORM_PAYPAL_CLIENT_ID = SECRET_CLIENT_ID;
    process.env.PLATFORM_PAYPAL_CLIENT_SECRET = SECRET_CLIENT_SECRET;
    const result = getPlatformPayPalCredentials();
    expect(result).toEqual({
      configured: true,
      value: {
        clientId: SECRET_CLIENT_ID,
        clientSecret: SECRET_CLIENT_SECRET,
        mode: "sandbox",
      },
    });
    expect(isPlatformPayPalConfigured()).toBe(true);
  });

  it("reports configured with live mode when PLATFORM_PAYPAL_MODE=live", () => {
    process.env.PLATFORM_PAYPAL_CLIENT_ID = SECRET_CLIENT_ID;
    process.env.PLATFORM_PAYPAL_CLIENT_SECRET = SECRET_CLIENT_SECRET;
    process.env.PLATFORM_PAYPAL_MODE = "live";
    const result = getPlatformPayPalCredentials();
    expect(result).toEqual({
      configured: true,
      value: {
        clientId: SECRET_CLIENT_ID,
        clientSecret: SECRET_CLIENT_SECRET,
        mode: "live",
      },
    });
  });
});

// ─── getPlatform{Wise,PayPal}EffectiveMode (M19) ──────────────────────────────

describe("getPlatformWiseEffectiveMode", () => {
  it("reports effectiveMode sandbox + gated:true when the double gate resolves to sandbox", () => {
    wiseClientMock.getWiseBaseUrl.mockReturnValue(WISE_SANDBOX_BASE);
    const result = getPlatformWiseEffectiveMode();
    expect(result).toEqual({ requestedMode: "live", effectiveMode: "sandbox", gated: true });
    // Always requests live intent — Wise has no separate mode env; the gate
    // (PAYMENT_MODE) is what actually decides sandbox vs live.
    expect(wiseClientMock.getWiseBaseUrl).toHaveBeenCalledWith(true);
  });

  it("reports effectiveMode live + gated:false when the double gate resolves to live", () => {
    wiseClientMock.getWiseBaseUrl.mockReturnValue(WISE_LIVE_BASE);
    const result = getPlatformWiseEffectiveMode();
    expect(result).toEqual({ requestedMode: "live", effectiveMode: "live", gated: false });
  });
});

describe("getPlatformPayPalEffectiveMode", () => {
  it("requestedMode defaults to sandbox; effectiveMode sandbox -> not gated", () => {
    paypalClientMock.getPayPalBaseUrl.mockReturnValue(PAYPAL_SANDBOX_BASE);
    const result = getPlatformPayPalEffectiveMode();
    expect(result).toEqual({ requestedMode: "sandbox", effectiveMode: "sandbox", gated: false });
    expect(paypalClientMock.getPayPalBaseUrl).toHaveBeenCalledWith(false);
  });

  it("THE M19 SCENARIO: requestedMode live but the app-wide PAYMENT_MODE gate downgrades to sandbox -> gated:true", () => {
    process.env.PLATFORM_PAYPAL_MODE = "live";
    // Simulates getPayPalBaseUrl's internal PAYMENT_MODE double-gate landing
    // on sandbox even though live was requested.
    paypalClientMock.getPayPalBaseUrl.mockReturnValue(PAYPAL_SANDBOX_BASE);
    const result = getPlatformPayPalEffectiveMode();
    expect(result).toEqual({ requestedMode: "live", effectiveMode: "sandbox", gated: true });
    expect(paypalClientMock.getPayPalBaseUrl).toHaveBeenCalledWith(true);
  });

  it("requestedMode live + effectiveMode live (gate confirmed live too) -> not gated", () => {
    process.env.PLATFORM_PAYPAL_MODE = "live";
    paypalClientMock.getPayPalBaseUrl.mockReturnValue(PAYPAL_LIVE_BASE);
    const result = getPlatformPayPalEffectiveMode();
    expect(result).toEqual({ requestedMode: "live", effectiveMode: "live", gated: false });
  });
});

// ─── verifyPlatformWiseCredentials ────────────────────────────────────────────

describe("verifyPlatformWiseCredentials", () => {
  it("returns { configured: false } without any network call when unset", async () => {
    const result = await verifyPlatformWiseCredentials();
    expect(result).toEqual({ configured: false });
    expect(wiseClientMock.wiseGetProfiles).not.toHaveBeenCalled();
    expect(wiseClientMock.wiseGetBalances).not.toHaveBeenCalled();
  });

  it("VERIFIED: profile found + balance readable → returns balance", async () => {
    process.env.PLATFORM_WISE_API_TOKEN = SECRET_TOKEN;
    process.env.PLATFORM_WISE_PROFILE_ID = "42";
    wiseClientMock.wiseGetProfiles.mockResolvedValueOnce([
      { id: 42, type: "BUSINESS", details: { businessName: "Ripple" } },
    ]);
    wiseClientMock.wiseGetBalances.mockResolvedValueOnce([
      { currency: "USD", amount: { value: 1234.56, currency: "USD" } },
    ]);
    wiseClientMock.sumAvailableBalance.mockReturnValueOnce(1234.56);

    const result = await verifyPlatformWiseCredentials();
    expect(result).toEqual({
      configured: true,
      status: "VERIFIED",
      balance: { currency: "USD", availableUsd: 1234.56 },
    });
    // Called with live=true (mode follows the app-wide PAYMENT_MODE gate).
    expect(wiseClientMock.wiseGetProfiles).toHaveBeenCalledWith(SECRET_TOKEN, true);
    expect(wiseClientMock.wiseGetBalances).toHaveBeenCalledWith(SECRET_TOKEN, true, 42);
  });

  it("FAILED: configured profile id is not among the token's profiles", async () => {
    process.env.PLATFORM_WISE_API_TOKEN = SECRET_TOKEN;
    process.env.PLATFORM_WISE_PROFILE_ID = "999";
    wiseClientMock.wiseGetProfiles.mockResolvedValueOnce([
      { id: 42, type: "BUSINESS", details: {} },
    ]);

    const result = await verifyPlatformWiseCredentials();
    expect(result.configured).toBe(true);
    if (result.configured) {
      expect(result.status).toBe("FAILED");
      if (result.status === "FAILED") {
        expect(result.error).toMatch(/999/);
        expect(result.error).not.toContain(SECRET_TOKEN);
      }
    }
    // Never reaches the balance call once profile match fails.
    expect(wiseClientMock.wiseGetBalances).not.toHaveBeenCalled();
  });

  it("FAILED: profile listing throws → sanitized error, no token leak", async () => {
    process.env.PLATFORM_WISE_API_TOKEN = SECRET_TOKEN;
    process.env.PLATFORM_WISE_PROFILE_ID = "42";
    wiseClientMock.wiseGetProfiles.mockRejectedValueOnce(
      new Error("Wise API token is invalid or unauthorized"),
    );

    const result = await verifyPlatformWiseCredentials();
    expect(result).toEqual({
      configured: true,
      status: "FAILED",
      error: "Wise API token is invalid or unauthorized",
    });
    expect(JSON.stringify(result)).not.toContain(SECRET_TOKEN);
  });

  it("FAILED: balance read returns null (fail closed)", async () => {
    process.env.PLATFORM_WISE_API_TOKEN = SECRET_TOKEN;
    process.env.PLATFORM_WISE_PROFILE_ID = "42";
    wiseClientMock.wiseGetProfiles.mockResolvedValueOnce([{ id: 42, type: "BUSINESS", details: {} }]);
    wiseClientMock.wiseGetBalances.mockResolvedValueOnce(null);

    const result = await verifyPlatformWiseCredentials();
    expect(result.configured).toBe(true);
    if (result.configured) {
      expect(result.status).toBe("FAILED");
    }
  });
});

// ─── verifyPlatformPayPalCredentials ──────────────────────────────────────────

describe("verifyPlatformPayPalCredentials", () => {
  it("returns { configured: false } without any network call when unset", async () => {
    const result = await verifyPlatformPayPalCredentials();
    expect(result).toEqual({ configured: false });
    expect(paypalClientMock.paypalTestConnection).not.toHaveBeenCalled();
  });

  it("VERIFIED: token fetch succeeds → no balance reported (by design)", async () => {
    process.env.PLATFORM_PAYPAL_CLIENT_ID = SECRET_CLIENT_ID;
    process.env.PLATFORM_PAYPAL_CLIENT_SECRET = SECRET_CLIENT_SECRET;
    paypalClientMock.paypalTestConnection.mockResolvedValueOnce({ ok: true });

    const result = await verifyPlatformPayPalCredentials();
    expect(result).toEqual({ configured: true, status: "VERIFIED" });
    expect(paypalClientMock.paypalTestConnection).toHaveBeenCalledWith(
      SECRET_CLIENT_ID,
      SECRET_CLIENT_SECRET,
      false, // mode defaults to sandbox → live=false
    );
  });

  it("passes live=true when PLATFORM_PAYPAL_MODE=live", async () => {
    process.env.PLATFORM_PAYPAL_CLIENT_ID = SECRET_CLIENT_ID;
    process.env.PLATFORM_PAYPAL_CLIENT_SECRET = SECRET_CLIENT_SECRET;
    process.env.PLATFORM_PAYPAL_MODE = "live";
    paypalClientMock.paypalTestConnection.mockResolvedValueOnce({ ok: true });

    await verifyPlatformPayPalCredentials();
    expect(paypalClientMock.paypalTestConnection).toHaveBeenCalledWith(
      SECRET_CLIENT_ID,
      SECRET_CLIENT_SECRET,
      true,
    );
  });

  it("FAILED: token fetch fails → sanitized error, no secret leak", async () => {
    process.env.PLATFORM_PAYPAL_CLIENT_ID = SECRET_CLIENT_ID;
    process.env.PLATFORM_PAYPAL_CLIENT_SECRET = SECRET_CLIENT_SECRET;
    paypalClientMock.paypalTestConnection.mockResolvedValueOnce({
      ok: false,
      error: "Client Authentication failed",
    });

    const result = await verifyPlatformPayPalCredentials();
    expect(result).toEqual({
      configured: true,
      status: "FAILED",
      error: "Client Authentication failed",
    });
    expect(JSON.stringify(result)).not.toContain(SECRET_CLIENT_SECRET);
    expect(JSON.stringify(result)).not.toContain(SECRET_CLIENT_ID);
  });
});
