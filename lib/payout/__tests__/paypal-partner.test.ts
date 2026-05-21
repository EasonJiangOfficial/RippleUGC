/**
 * Unit tests for lib/payout/paypal-partner.ts.
 *
 * Validates:
 *  - createPartnerReferral POSTs to /v2/customer/partner-referrals with the
 *    correct payload + BN header
 *  - getMerchantStatus GETs the correct partner/merchant-integrations URL
 *  - sendPartnerPayout sets PayPal-Auth-Assertion as a base64url JWT whose
 *    payload encodes iss=clientId + payer_id=merchantId (empty signature)
 *  - env-var gating: unset PAYPAL_PARTNER_CLIENT_ID → createPartnerReferral
 *    throws a clear error (never leaks the other creds)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Stub env BEFORE the module loads so the cached token/env helpers see them.
// Individual tests override via vi.stubEnv as needed.
const PARTNER_ENV_FIXTURE = {
  PAYPAL_PARTNER_CLIENT_ID: "partner-client-id",
  PAYPAL_PARTNER_CLIENT_SECRET: "partner-client-secret",
  PAYPAL_PARTNER_BN_CODE: "RIPPLEUGC_BN",
  PAYPAL_PARTNER_ID: "PARTNER_ID_1",
  PAYMENT_MODE: "sandbox",
};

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

function decodeBase64UrlJson<T = Record<string, unknown>>(segment: string): T {
  // base64url → base64
  const padded =
    segment.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (segment.length % 4)) % 4);
  const json = Buffer.from(padded, "base64").toString("utf8");
  return JSON.parse(json) as T;
}

describe("paypal-partner", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    for (const [k, v] of Object.entries(PARTNER_ENV_FIXTURE)) {
      vi.stubEnv(k, v);
    }
    fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    // Reset the module-level token cache between tests.
    const mod = await import("@/lib/payout/paypal-partner");
    mod.resetPartnerTokenCache();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // ─── createPartnerReferral ────────────────────────────────────────────────

  describe("createPartnerReferral", () => {
    it("POSTs to /v2/customer/partner-referrals with tracking_id + return_url + action_url returned", async () => {
      // 1st call: OAuth token, 2nd call: partner referral
      fetchSpy
        .mockResolvedValueOnce(
          jsonResponse(200, { access_token: "platform-token" }),
        )
        .mockResolvedValueOnce(
          jsonResponse(201, {
            partner_referral_id: "REF_123",
            links: [
              {
                rel: "action_url",
                href: "https://paypal.com/bizsignup/partner/entry?token=xyz",
              },
              {
                rel: "self",
                href: "https://api.sandbox.paypal.com/v2/customer/partner-referrals/REF_123",
              },
            ],
          }),
        );

      const { createPartnerReferral } = await import(
        "@/lib/payout/paypal-partner"
      );

      const result = await createPartnerReferral({
        brandId: "brand-abc",
        brandEmail: "owner@brand.co",
        returnUrl: "https://app.test/api/brand/integrations/paypal/oauth/callback",
      });

      expect(result).toEqual({
        actionUrl: "https://paypal.com/bizsignup/partner/entry?token=xyz",
        partnerReferralId: "REF_123",
      });

      // Token exchange
      const [tokenUrl, tokenInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(tokenUrl).toContain("sandbox.paypal.com/v1/oauth2/token");
      expect(tokenInit.method).toBe("POST");

      // Partner referral
      const [referralUrl, referralInit] = fetchSpy.mock.calls[1] as [
        string,
        RequestInit,
      ];
      expect(referralUrl).toBe(
        "https://api-m.sandbox.paypal.com/v2/customer/partner-referrals",
      );
      expect(referralInit.method).toBe("POST");

      const headers = referralInit.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer platform-token");
      expect(headers["PayPal-Partner-Attribution-Id"]).toBe("RIPPLEUGC_BN");
      expect(headers["Content-Type"]).toBe("application/json");
      expect(headers["PayPal-Request-Id"]).toMatch(/.+/); // random UUID

      const body = JSON.parse(referralInit.body as string);
      expect(body.tracking_id).toBe("brand-abc");
      expect(body.partner_config_override.return_url).toBe(
        "https://app.test/api/brand/integrations/paypal/oauth/callback",
      );
      expect(body.operations[0].operation).toBe("API_INTEGRATION");
      expect(
        body.operations[0].api_integration_preference.rest_api_integration
          .third_party_details.features,
      ).toContain("PAYOUT");
    });

    it("throws a clear error if PAYPAL_PARTNER_CLIENT_ID is unset", async () => {
      vi.stubEnv("PAYPAL_PARTNER_CLIENT_ID", "");

      const { createPartnerReferral } = await import(
        "@/lib/payout/paypal-partner"
      );

      await expect(
        createPartnerReferral({
          brandId: "b1",
          brandEmail: "x@y.z",
          returnUrl: "https://app.test/cb",
        }),
      ).rejects.toThrow(/partner credentials not configured/i);

      // No HTTP call should have been made
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("throws when PayPal returns no action_url link", async () => {
      fetchSpy
        .mockResolvedValueOnce(
          jsonResponse(200, { access_token: "tok" }),
        )
        .mockResolvedValueOnce(
          jsonResponse(201, {
            partner_referral_id: "REF_X",
            links: [{ rel: "self", href: "..." }],
          }),
        );

      const { createPartnerReferral } = await import(
        "@/lib/payout/paypal-partner"
      );

      await expect(
        createPartnerReferral({
          brandId: "b",
          brandEmail: "x@y.z",
          returnUrl: "https://app.test/cb",
        }),
      ).rejects.toThrow(/action url/i);
    });
  });

  // ─── getMerchantStatus ────────────────────────────────────────────────────

  describe("getMerchantStatus", () => {
    it("GETs /v1/customer/partners/{partnerId}/merchant-integrations/{merchantId} and parses scopes", async () => {
      fetchSpy
        .mockResolvedValueOnce(
          jsonResponse(200, { access_token: "platform-tok" }),
        )
        .mockResolvedValueOnce(
          jsonResponse(200, {
            merchant_id: "MERCHANT_XYZ",
            payments_receivable: true,
            primary_email_confirmed: true,
            oauth_integrations: [
              {
                integration_type: "OAUTH_THIRD_PARTY",
                oauth_third_party: [
                  {
                    scopes: [
                      "https://uri.paypal.com/services/payments/payouts",
                      "https://uri.paypal.com/services/payments/refund",
                    ],
                  },
                ],
              },
            ],
          }),
        );

      const { getMerchantStatus } = await import(
        "@/lib/payout/paypal-partner"
      );
      const status = await getMerchantStatus("MERCHANT_XYZ");

      expect(status.merchantId).toBe("MERCHANT_XYZ");
      expect(status.payments_receivable).toBe(true);
      expect(status.primary_email_confirmed).toBe(true);
      expect(status.oauth_integrations[0]?.scopes).toContain(
        "https://uri.paypal.com/services/payments/payouts",
      );

      const [url, init] = fetchSpy.mock.calls[1] as [string, RequestInit];
      expect(url).toBe(
        "https://api-m.sandbox.paypal.com/v1/customer/partners/PARTNER_ID_1/merchant-integrations/MERCHANT_XYZ",
      );
      expect(init.method).toBe("GET");
      const headers = init.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer platform-tok");
      expect(headers["PayPal-Partner-Attribution-Id"]).toBe("RIPPLEUGC_BN");
    });

    it("throws with sanitized message on non-2xx response", async () => {
      fetchSpy
        .mockResolvedValueOnce(
          jsonResponse(200, { access_token: "tok" }),
        )
        .mockResolvedValueOnce(
          jsonResponse(404, {
            name: "RESOURCE_NOT_FOUND",
            message: "Merchant not found",
          }),
        );

      const { getMerchantStatus } = await import(
        "@/lib/payout/paypal-partner"
      );

      await expect(getMerchantStatus("NONE")).rejects.toThrow(
        /merchant not found/i,
      );
    });
  });

  // ─── sendPartnerPayout (PayPal-Auth-Assertion header check) ───────────────

  describe("sendPartnerPayout", () => {
    it("sets PayPal-Auth-Assertion JWT with iss=clientId + payer_id=merchantId", async () => {
      fetchSpy
        .mockResolvedValueOnce(
          jsonResponse(200, { access_token: "plat-token" }),
        )
        .mockResolvedValueOnce(
          jsonResponse(201, {
            batch_header: {
              payout_batch_id: "BATCH_42",
              batch_status: "PENDING",
            },
          }),
        );

      const { sendPartnerPayout } = await import(
        "@/lib/payout/paypal-partner"
      );

      const result = await sendPartnerPayout({
        merchantId: "MERCHANT_PAYER_ABC",
        paymentId: "pmt_001",
        recipientEmail: "creator@example.com",
        amount: 12.34,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return; // narrow for TS
      expect(result.payoutBatchId).toBe("BATCH_42");

      const [payoutUrl, payoutInit] = fetchSpy.mock.calls[1] as [
        string,
        RequestInit,
      ];
      expect(payoutUrl).toBe(
        "https://api-m.sandbox.paypal.com/v1/payments/payouts",
      );
      expect(payoutInit.method).toBe("POST");

      const headers = payoutInit.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer plat-token");
      expect(headers["PayPal-Partner-Attribution-Id"]).toBe("RIPPLEUGC_BN");

      // Auth-Assertion JWT shape: <header>.<payload>.
      const assertion = headers["PayPal-Auth-Assertion"];
      expect(assertion).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.$/);
      const [headerSeg, payloadSeg] = assertion!.split(".");
      const headerJson = decodeBase64UrlJson<{ alg: string }>(headerSeg!);
      const payloadJson = decodeBase64UrlJson<{
        iss: string;
        payer_id: string;
      }>(payloadSeg!);
      expect(headerJson.alg).toBe("none");
      expect(payloadJson.iss).toBe("partner-client-id");
      expect(payloadJson.payer_id).toBe("MERCHANT_PAYER_ABC");

      // Recipient must be redacted in the returned requestPayload
      const items = (result.requestPayload?.items ?? []) as Array<{
        receiver: string;
      }>;
      expect(items[0]?.receiver).toBe("***redacted***");
    });

    it("returns ok=false when partner env is missing (does not throw)", async () => {
      vi.stubEnv("PAYPAL_PARTNER_CLIENT_SECRET", "");

      const { sendPartnerPayout } = await import(
        "@/lib/payout/paypal-partner"
      );
      const result = await sendPartnerPayout({
        merchantId: "M",
        paymentId: "p",
        recipientEmail: "r@x.co",
        amount: 1,
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toMatch(/not configured/i);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("surfaces PayPal error detail when the payouts call fails", async () => {
      fetchSpy
        .mockResolvedValueOnce(
          jsonResponse(200, { access_function: true, access_token: "tok" }),
        )
        .mockResolvedValueOnce(
          jsonResponse(403, {
            name: "PERMISSION_DENIED",
            message: "Missing payout scope",
            details: [{ issue: "PAYOUT_SCOPE_MISSING" }],
          }),
        );

      const { sendPartnerPayout } = await import(
        "@/lib/payout/paypal-partner"
      );
      const result = await sendPartnerPayout({
        merchantId: "M",
        paymentId: "p",
        recipientEmail: "r@x.co",
        amount: 5,
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toMatch(/payout|permission|scope/i);
    });
  });
});
