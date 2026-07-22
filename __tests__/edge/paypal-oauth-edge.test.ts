/**
 * Edge-case tests — PayPal OAuth / Platform Partner flow.
 *
 * Each test uses an in-memory Prisma mock + a fetch mock so we never hit
 * the real PayPal API. Covers missing env vars, malformed callbacks,
 * partial scope grants, auth-assertion JWT correctness, disconnect
 * retention semantics, and error propagation from sendPartnerPayout.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { NextRequest } from "next/server";
import crypto from "node:crypto";

/**
 * Build a signed state token that matches the HMAC signing used in the
 * start route. Required for callback happy-paths after CSRF hardening.
 */
function validState(brandId: string): string {
  const secret =
    process.env.NEXTAUTH_SECRET ?? "test-secret-for-oauth-state-signing";
  const payload = `${brandId}.${Date.now()}`;
  const sig = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

// ─── Mock brand-auth (default = OWNER for brand-1) ──────────────────────────
const mockRequireBrandSession = vi.hoisted(() =>
  vi.fn(async () => ({
    userId: "brand-1",
    brandId: "brand-1",
    teamRole: "OWNER" as const,
    error: null,
  })),
);
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
  requireBrandOwner: () => mockRequireBrandSession(),
}));

// ─── PayPal launch gate + impersonation guard ───────────────────────────────
// Production keeps PayPal UNCONDITIONALLY launch-blocked (non-negotiable 12):
// the start/callback routes now call guardAdminImpersonation + a fail-closed
// assertPayoutLaunchAllowed(brandId, "PAYPAL") ABOVE the OAuth logic. This suite's
// purpose is that OAuth logic (env validation, callback param handling, scope
// grants), so we mock the gate OPEN and the impersonation guard to "not
// impersonating" — the gate-blocked 403 assertions live in the routes' own unit
// tests. vi.clearAllMocks() (below) preserves these implementations.
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: vi.fn(async () => null),
}));
vi.mock("@/lib/payout/launch-gate", async (importActual) => {
  const actual =
    await importActual<typeof import("@/lib/payout/launch-gate")>();
  return {
    ...actual,
    assertPayoutLaunchAllowed: vi.fn(async () => undefined),
  };
});

// ─── Mock Prisma with in-memory store ──────────────────────────────────────
const store = vi.hoisted(() => ({
  integrations: new Map<string, any>(),
  users: new Map<string, any>(),
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    user: {
      findUnique: vi.fn(async ({ where }: any) => {
        return store.users.get(where.id) ?? null;
      }),
    },
    paymentIntegration: {
      findUnique: vi.fn(async ({ where }: any) => {
        const key = `${where.brandId_provider.brandId}:${where.brandId_provider.provider}`;
        return store.integrations.get(key) ?? null;
      }),
      upsert: vi.fn(async ({ where, update, create }: any) => {
        const key = `${where.brandId_provider.brandId}:${where.brandId_provider.provider}`;
        const existing = store.integrations.get(key);
        if (existing) {
          const next = { ...existing, ...update };
          store.integrations.set(key, next);
          return next;
        }
        const rec = { ...create, id: `int-${store.integrations.size + 1}` };
        store.integrations.set(key, rec);
        return rec;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const key = `${where.brandId_provider.brandId}:${where.brandId_provider.provider}`;
        const existing = store.integrations.get(key);
        if (!existing) throw new Error("Record not found");
        const next = { ...existing, ...data };
        store.integrations.set(key, next);
        return next;
      }),
    },
  };
  return { prisma };
});

// ─── Mock encrypt ──────────────────────────────────────────────────────────
vi.mock("@/lib/encrypt", () => ({
  decrypt: (v: string) => v,
  encrypt: (v: string) => v,
}));

// ─── Mock notification-service ─────────────────────────────────────────────
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ id: "notif" })),
}));

// ─── Env helpers ────────────────────────────────────────────────────────────
const ORIGINAL_ENV = { ...process.env };
const PARTNER_ENV = {
  PAYPAL_PARTNER_CLIENT_ID: "partner-client-id",
  PAYPAL_PARTNER_CLIENT_SECRET: "partner-client-secret",
  PAYPAL_PARTNER_BN_CODE: "RIPPLE_PPCP",
  PAYPAL_PARTNER_ID: "PARTNER-1",
};

function setPartnerEnv(): void {
  for (const [k, v] of Object.entries(PARTNER_ENV)) process.env[k] = v;
}
function clearPartnerEnv(): void {
  for (const k of Object.keys(PARTNER_ENV)) delete process.env[k];
}

// ─── Fetch mock helpers ────────────────────────────────────────────────────
interface FetchCall {
  url: string;
  init?: RequestInit;
}
function installFetchSpy(
  handler: (url: string, init?: RequestInit) => Promise<Response>,
): FetchCall[] {
  const calls: FetchCall[] = [];
  const spy = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return handler(url, init);
  });
  globalThis.fetch = spy as unknown as typeof fetch;
  return calls;
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function startReq() {
  return new NextRequest(
    "http://localhost:3000/api/brand/integrations/paypal/oauth/start",
    { method: "POST" },
  );
}

function callbackReq(params: Record<string, string>) {
  const url = new URL(
    "http://localhost:3000/api/brand/integrations/paypal/oauth/callback",
  );
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return new NextRequest(url, { method: "GET" });
}

// ─── Setup ────────────────────────────────────────────────────────────────
beforeEach(() => {
  vi.clearAllMocks();
  store.integrations.clear();
  store.users.clear();
  setPartnerEnv();
  process.env.PAYMENT_MODE = "sandbox";
  process.env.NEXTAUTH_URL = "http://localhost:3000";
  process.env.NEXTAUTH_SECRET = "test-secret-for-oauth-state-signing";
  store.users.set("brand-1", { id: "brand-1", email: "brand@acme.com" });
});

afterAll(() => {
  process.env = { ...ORIGINAL_ENV };
});

// ─── Imports AFTER mocks ────────────────────────────────────────────────────
const startRoute = await import(
  "@/app/api/brand/integrations/paypal/oauth/start/route"
);
const callbackRoute = await import(
  "@/app/api/brand/integrations/paypal/oauth/callback/route"
);
const partnerModule = await import("@/lib/payout/paypal-partner");
const payoutsModule = await import("@/lib/payout/paypal-payouts");

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("Edge: POST /oauth/start — env var validation", () => {
  it("returns 503 with clear error when PAYPAL_PARTNER_CLIENT_ID is unset", async () => {
    delete process.env.PAYPAL_PARTNER_CLIENT_ID;

    const res = await startRoute.POST(startReq());
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(typeof body.error).toBe("string");
    expect(body.error).toMatch(/not enabled|not configured|partner/i);
  });

  it("returns 503 when any single partner env var is missing", async () => {
    for (const k of Object.keys(PARTNER_ENV)) {
      // Reset + clear just this one key
      setPartnerEnv();
      delete process.env[k];
      const res = await startRoute.POST(startReq());
      expect(res.status).toBe(503);
    }
  });
});

describe("Edge: GET /oauth/callback — missing or bad params", () => {
  it("redirects with error=true when merchantIdInPayPal is missing", async () => {
    installFetchSpy(async () => jsonResponse(200, {}));

    const res = await callbackRoute.GET(
      callbackReq({
        state: validState("brand-1"),
        permissionsGranted: "true",
        consentStatus: "true",
      }),
    );
    expect([302, 307, 308]).toContain(res.status);
    const location = res.headers.get("location") ?? "";
    expect(location).toContain("error=true");
    expect(location.toLowerCase()).toContain("merchant");
    // No integration row should be saved when we couldn't identify the merchant.
    expect(store.integrations.size).toBe(0);
  });

  it("saves record but flags incomplete when permissionsGranted=false", async () => {
    installFetchSpy(async () => jsonResponse(200, {}));

    const res = await callbackRoute.GET(
      callbackReq({
        merchantIdInPayPal: "MERCH-NOPERM",
        state: validState("brand-1"),
        permissionsGranted: "false",
        consentStatus: "true",
      }),
    );
    expect([302, 307, 308]).toContain(res.status);

    const row = store.integrations.get("brand-1:PAYPAL");
    expect(row).toBeDefined();
    expect(row.paypalMerchantId).toBe("MERCH-NOPERM");
    expect(row.paypalPermissionsGranted).toBe(false);
    expect(row.paypalOnboardingComplete).toBe(false);
    expect(row.status).toBe("ERROR");
  });

  it("saves record but flags incomplete when consentStatus=false", async () => {
    installFetchSpy(async () => jsonResponse(200, {}));

    await callbackRoute.GET(
      callbackReq({
        merchantIdInPayPal: "MERCH-NOCONSENT",
        state: validState("brand-1"),
        permissionsGranted: "true",
        consentStatus: "false",
      }),
    );

    const row = store.integrations.get("brand-1:PAYPAL");
    expect(row).toBeDefined();
    expect(row.paypalOnboardingComplete).toBe(false);
    expect(row.status).toBe("ERROR");
  });
});

describe("Edge: partial scope grant (missing PAYOUTS)", () => {
  it("saves record, permissionsGranted=true, but onboardingComplete=false when PAYOUT scope is missing", async () => {
    installFetchSpy(async (url: string) => {
      if (url.includes("/v1/oauth2/token")) {
        return jsonResponse(200, { access_token: "tok-partial" });
      }
      if (url.includes("/merchant-integrations/")) {
        // Return status WITHOUT payout scope.
        return jsonResponse(200, {
          merchant_id: "MERCH-PART",
          payments_receivable: true,
          primary_email_confirmed: true,
          oauth_integrations: [
            {
              integration_type: "OAUTH_THIRD_PARTY",
              oauth_third_party: [{ scopes: ["REFUND"] }],
            },
          ],
        });
      }
      return jsonResponse(404, {});
    });
    partnerModule.resetPartnerTokenCache();

    await callbackRoute.GET(
      callbackReq({
        merchantIdInPayPal: "MERCH-PART",
        state: validState("brand-1"),
        permissionsGranted: "true",
        consentStatus: "true",
      }),
    );

    const row = store.integrations.get("brand-1:PAYPAL");
    expect(row).toBeDefined();
    expect(row.paypalPermissionsGranted).toBe(true);
    expect(row.paypalOnboardingComplete).toBe(false);
    expect(row.status).toBe("ERROR");
    expect(row.lastError).toMatch(/scope/i);
  });

  it("saves record and marks complete when PAYOUT + REFUND scopes present", async () => {
    installFetchSpy(async (url: string) => {
      if (url.includes("/v1/oauth2/token")) {
        return jsonResponse(200, { access_token: "tok-full" });
      }
      if (url.includes("/merchant-integrations/")) {
        return jsonResponse(200, {
          merchant_id: "MERCH-FULL",
          payments_receivable: true,
          primary_email_confirmed: true,
          oauth_integrations: [
            {
              integration_type: "OAUTH_THIRD_PARTY",
              oauth_third_party: [{ scopes: ["PAYOUT", "REFUND"] }],
            },
          ],
        });
      }
      return jsonResponse(404, {});
    });
    partnerModule.resetPartnerTokenCache();

    await callbackRoute.GET(
      callbackReq({
        merchantIdInPayPal: "MERCH-FULL",
        state: validState("brand-1"),
        permissionsGranted: "true",
        consentStatus: "true",
      }),
    );

    const row = store.integrations.get("brand-1:PAYPAL");
    expect(row.paypalOnboardingComplete).toBe(true);
    expect(row.status).toBe("CONNECTED");
    expect(row.lastError).toBeNull();
  });

  it("saves record as ERROR when payments_receivable is false", async () => {
    installFetchSpy(async (url: string) => {
      if (url.includes("/v1/oauth2/token")) {
        return jsonResponse(200, { access_token: "tok-unreceivable" });
      }
      if (url.includes("/merchant-integrations/")) {
        return jsonResponse(200, {
          merchant_id: "MERCH-URCV",
          payments_receivable: false,
          primary_email_confirmed: true,
          oauth_integrations: [
            {
              integration_type: "OAUTH_THIRD_PARTY",
              oauth_third_party: [{ scopes: ["PAYOUT"] }],
            },
          ],
        });
      }
      return jsonResponse(404, {});
    });
    partnerModule.resetPartnerTokenCache();

    await callbackRoute.GET(
      callbackReq({
        merchantIdInPayPal: "MERCH-URCV",
        state: validState("brand-1"),
        permissionsGranted: "true",
        consentStatus: "true",
      }),
    );

    const row = store.integrations.get("brand-1:PAYPAL");
    expect(row.paypalOnboardingComplete).toBe(false);
    expect(row.status).toBe("ERROR");
  });
});

describe("Edge: sendPartnerPayout error propagation", () => {
  it("returns structured error when PayPal responds with INSUFFICIENT_FUNDS", async () => {
    installFetchSpy(async (url: string) => {
      if (url.includes("/v1/oauth2/token")) {
        return jsonResponse(200, { access_token: "tok-funds" });
      }
      if (url.includes("/v1/payments/payouts")) {
        return jsonResponse(400, {
          name: "VALIDATION_ERROR",
          message: "Insufficient funds in sender account",
          details: [
            {
              issue: "INSUFFICIENT_FUNDS",
              description:
                "Insufficient funds in the merchant account to cover this payout",
            },
          ],
        });
      }
      return jsonResponse(404, {});
    });
    partnerModule.resetPartnerTokenCache();

    const result = await partnerModule.sendPartnerPayout({
      merchantId: "MERCH-1",
      paymentId: "pay-broke",
      recipientEmail: "creator@example.com",
      amount: 100,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/insufficient funds/i);
      // Request payload is redacted
      const items = (
        result.requestPayload as { items: Array<{ receiver: string }> }
      ).items;
      expect(items[0].receiver).toBe("***redacted***");
    }
  });

  it("returns structured error when platform token fetch fails", async () => {
    installFetchSpy(async () =>
      jsonResponse(401, { error: "invalid_client" }),
    );
    partnerModule.resetPartnerTokenCache();

    const result = await partnerModule.sendPartnerPayout({
      merchantId: "MERCH-X",
      paymentId: "pay-X",
      recipientEmail: "c@example.com",
      amount: 5,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(typeof result.error).toBe("string");
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("returns error when PayPal returns 200 but no payout_batch_id", async () => {
    installFetchSpy(async (url: string) => {
      if (url.includes("/v1/oauth2/token")) {
        return jsonResponse(200, { access_token: "tok-nopid" });
      }
      if (url.includes("/v1/payments/payouts")) {
        return jsonResponse(201, { batch_header: {} });
      }
      return jsonResponse(404, {});
    });
    partnerModule.resetPartnerTokenCache();

    const result = await partnerModule.sendPartnerPayout({
      merchantId: "MERCH-NOID",
      paymentId: "pay-NOID",
      recipientEmail: "c@example.com",
      amount: 5,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/batch id/i);
    }
  });

  it("returns clean error when partner env vars missing", async () => {
    clearPartnerEnv();

    const result = await partnerModule.sendPartnerPayout({
      merchantId: "MERCH-X",
      paymentId: "pay-X",
      recipientEmail: "c@example.com",
      amount: 5,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/not configured/i);
    }
  });
});

describe("Edge: PayPal-Auth-Assertion JWT correctness", () => {
  function decodeBase64Url(s: string): string {
    const padded =
      s.replace(/-/g, "+").replace(/_/g, "/") +
      "===".slice((s.length + 3) % 4);
    return Buffer.from(padded, "base64").toString("utf8");
  }

  it("builds a 3-segment JWT with alg=none and correct iss/payer_id", () => {
    const jwt = partnerModule.buildAuthAssertion("MERCH-ABC");
    const parts = jwt.split(".");
    expect(parts).toHaveLength(3);

    // Empty signature (per PayPal docs)
    expect(parts[2]).toBe("");

    const header = JSON.parse(decodeBase64Url(parts[0]));
    const payload = JSON.parse(decodeBase64Url(parts[1]));

    expect(header.alg).toBe("none");
    expect(payload.iss).toBe("partner-client-id");
    expect(payload.payer_id).toBe("MERCH-ABC");
  });

  it("is base64url-safe (no '+' '/' '=' characters)", () => {
    const jwt = partnerModule.buildAuthAssertion("MERCH-XYZ");
    const [h, p] = jwt.split(".");
    for (const seg of [h, p]) {
      expect(seg).not.toMatch(/[+/=]/);
    }
  });

  it("throws when partner env is not configured", () => {
    clearPartnerEnv();
    expect(() => partnerModule.buildAuthAssertion("M")).toThrow(
      /not configured/i,
    );
  });

  it("is used as PayPal-Auth-Assertion header when sending a payout", async () => {
    const calls = installFetchSpy(async (url: string) => {
      if (url.includes("/v1/oauth2/token")) {
        return jsonResponse(200, { access_token: "tok-assert" });
      }
      if (url.includes("/v1/payments/payouts")) {
        return jsonResponse(201, {
          batch_header: { payout_batch_id: "BATCH-ASSERT" },
        });
      }
      return jsonResponse(404, {});
    });
    partnerModule.resetPartnerTokenCache();

    const result = await partnerModule.sendPartnerPayout({
      merchantId: "MERCH-HEADER",
      paymentId: "pay-H",
      recipientEmail: "c@example.com",
      amount: 1,
    });

    expect(result.ok).toBe(true);

    const payoutCall = calls.find((c) =>
      c.url.includes("/v1/payments/payouts"),
    );
    expect(payoutCall).toBeDefined();
    const headers = (payoutCall?.init?.headers ?? {}) as Record<string, string>;
    const assertion = headers["PayPal-Auth-Assertion"];
    expect(typeof assertion).toBe("string");
    expect(assertion!.split(".")).toHaveLength(3);
    const payload = JSON.parse(
      Buffer.from(
        assertion!
          .split(".")[1]!
          .replace(/-/g, "+")
          .replace(/_/g, "/"),
        "base64",
      ).toString("utf8"),
    );
    expect(payload.payer_id).toBe("MERCH-HEADER");
  });
});

describe("Edge: disconnect retention — OAuth brand keeps merchantId after disconnect", () => {
  it("sendPayPalPayout refuses when integration.status=DISCONNECTED, but row is preserved for webhooks", async () => {
    // Seed an OAuth integration that has been disconnected.
    store.integrations.set("brand-1:PAYPAL", {
      id: "int-disc",
      brandId: "brand-1",
      provider: "PAYPAL",
      paypalFlow: "OAUTH",
      paypalMerchantId: "MERCH-DISCONNECTED",
      paypalPermissionsGranted: true,
      paypalOnboardingComplete: true,
      paypalLive: false,
      status: "DISCONNECTED",
      lastError: null,
    });

    const result = await payoutsModule.sendPayPalPayout("brand-1", {
      paymentId: "pay-disc",
      recipientEmail: "creator@example.com",
      amount: 10,
      currency: "USD",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/connected|disconnect/i);
    }

    // MerchantId retained so delayed PayPal webhooks can still be correlated.
    const row = store.integrations.get("brand-1:PAYPAL");
    expect(row.paypalMerchantId).toBe("MERCH-DISCONNECTED");
    expect(row.status).toBe("DISCONNECTED");
  });

  it("sendPayPalPayout for OAuth integration without onboardingComplete is refused", async () => {
    store.integrations.set("brand-1:PAYPAL", {
      id: "int-incomplete",
      brandId: "brand-1",
      provider: "PAYPAL",
      paypalFlow: "OAUTH",
      paypalMerchantId: "MERCH-INCOMP",
      paypalPermissionsGranted: true,
      paypalOnboardingComplete: false,
      paypalLive: false,
      status: "CONNECTED",
    });

    const result = await payoutsModule.sendPayPalPayout("brand-1", {
      paymentId: "pay-incomp",
      recipientEmail: "creator@example.com",
      amount: 10,
      currency: "USD",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/onboarding|incomplete/i);
    }
  });

  it("sendPayPalPayout routes OAuth integration through sendPartnerPayout (not brand creds)", async () => {
    store.integrations.set("brand-1:PAYPAL", {
      id: "int-routed",
      brandId: "brand-1",
      provider: "PAYPAL",
      paypalFlow: "OAUTH",
      paypalMerchantId: "MERCH-OK",
      paypalPermissionsGranted: true,
      paypalOnboardingComplete: true,
      paypalLive: false,
      // Legacy manual creds present — should be IGNORED on OAuth flow.
      paypalClientId: "enc-legacy-client-id",
      paypalClientSecret: "enc-legacy-client-secret",
      status: "CONNECTED",
    });

    const calls = installFetchSpy(async (url: string, init?: RequestInit) => {
      if (url.includes("/v1/oauth2/token")) {
        // Partner auth uses PLATFORM credentials (not legacy brand creds).
        // The Authorization header Basic-encodes the platform creds.
        const authHeader = (init?.headers as Record<string, string>)
          ?.Authorization;
        if (typeof authHeader === "string" && authHeader.startsWith("Basic ")) {
          const decoded = Buffer.from(
            authHeader.replace("Basic ", ""),
            "base64",
          ).toString("utf8");
          expect(decoded).toBe("partner-client-id:partner-client-secret");
          expect(decoded).not.toContain("enc-legacy");
        }
        return jsonResponse(200, { access_token: "platform-tok" });
      }
      if (url.includes("/v1/payments/payouts")) {
        return jsonResponse(201, {
          batch_header: { payout_batch_id: "BATCH-ROUTED" },
        });
      }
      return jsonResponse(404, {});
    });
    partnerModule.resetPartnerTokenCache();

    const result = await payoutsModule.sendPayPalPayout("brand-1", {
      paymentId: "pay-routed",
      recipientEmail: "creator@example.com",
      amount: 10,
      currency: "USD",
    });

    expect(result.ok).toBe(true);

    // Request includes the PayPal-Auth-Assertion header — the hallmark of
    // the partner flow.
    const payoutCall = calls.find((c) =>
      c.url.includes("/v1/payments/payouts"),
    );
    const headers = (payoutCall?.init?.headers ?? {}) as Record<string, string>;
    expect(headers["PayPal-Auth-Assertion"]).toBeDefined();
    expect(headers["PayPal-Partner-Attribution-Id"]).toBe("RIPPLE_PPCP");
  });
});

describe("Edge: auth / role gating", () => {
  it("start returns 403 when role is MANAGER (not OWNER)", async () => {
    mockRequireBrandSession.mockResolvedValueOnce({
      userId: "user-m",
      brandId: "brand-1",
      teamRole: "MANAGER" as unknown as "OWNER",
      error: null,
    });
    const res = await startRoute.POST(startReq());
    expect(res.status).toBe(403);
  });

  it("start returns 400 when brand has no email on record", async () => {
    installFetchSpy(async () => jsonResponse(200, {}));
    store.users.clear(); // no user row
    const res = await startRoute.POST(startReq());
    expect(res.status).toBe(400);
  });
});
