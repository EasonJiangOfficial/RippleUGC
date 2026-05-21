/**
 * Real-API smoke tests for lib/payout/paypal-partner.ts.
 *
 * These tests hit the ACTUAL PayPal sandbox Partner API to catch shape
 * mismatches between our Partner-flow client and the real service. Never
 * mocked. Gated on env vars so CI without secrets just skips the suite.
 *
 * Required env vars:
 *   PAYPAL_PARTNER_SANDBOX_CLIENT_ID
 *   PAYPAL_PARTNER_SANDBOX_CLIENT_SECRET
 *   PAYPAL_PARTNER_SANDBOX_BN_CODE   (optional — falls back to RIPPLE_PPCP)
 *   PAYPAL_PARTNER_SANDBOX_ID        (partner account ID)
 *
 * We can't auto-complete merchant onboarding here (requires human in the
 * browser), so we stop after creating the Partner Referral and verifying
 * that PayPal returns an action_url and a referral ID.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";

const HAS_PARTNER_CREDS =
  !!process.env.PAYPAL_PARTNER_SANDBOX_CLIENT_ID &&
  !!process.env.PAYPAL_PARTNER_SANDBOX_CLIENT_SECRET &&
  !!process.env.PAYPAL_PARTNER_SANDBOX_ID;

const ORIGINAL_ENV = { ...process.env };

describe.skipIf(!HAS_PARTNER_CREDS)(
  "PayPal Partner sandbox smoke (real API)",
  () => {
    beforeAll(() => {
      process.env.PAYMENT_MODE = "sandbox";
      process.env.PAYPAL_PARTNER_CLIENT_ID =
        process.env.PAYPAL_PARTNER_SANDBOX_CLIENT_ID;
      process.env.PAYPAL_PARTNER_CLIENT_SECRET =
        process.env.PAYPAL_PARTNER_SANDBOX_CLIENT_SECRET;
      process.env.PAYPAL_PARTNER_BN_CODE =
        process.env.PAYPAL_PARTNER_SANDBOX_BN_CODE ?? "RIPPLE_PPCP";
      process.env.PAYPAL_PARTNER_ID = process.env.PAYPAL_PARTNER_SANDBOX_ID;
    });

    afterAll(() => {
      process.env = { ...ORIGINAL_ENV };
    });

    it("getPartnerAccessToken returns a non-empty token", async () => {
      const { getPartnerAccessToken, resetPartnerTokenCache } = await import(
        "@/lib/payout/paypal-partner"
      );
      resetPartnerTokenCache();
      const token = await getPartnerAccessToken();
      expect(typeof token).toBe("string");
      expect(token.length).toBeGreaterThan(20);
    }, 15_000);

    it("createPartnerReferral returns an actionUrl pointing at PayPal", async () => {
      const { createPartnerReferral, resetPartnerTokenCache } = await import(
        "@/lib/payout/paypal-partner"
      );
      resetPartnerTokenCache();

      const result = await createPartnerReferral({
        brandId: `smoke-brand-${Date.now()}`,
        brandEmail: `smoke+${Date.now()}@rippleugc.com`,
        returnUrl: "https://example.com/paypal-return",
      });

      expect(typeof result.actionUrl).toBe("string");
      expect(result.actionUrl).toMatch(/paypal\.com/i);
      expect(typeof result.partnerReferralId).toBe("string");
      expect(result.partnerReferralId.length).toBeGreaterThan(0);
    }, 30_000);

    it("buildAuthAssertion produces a 3-segment JWT", async () => {
      const { buildAuthAssertion } = await import(
        "@/lib/payout/paypal-partner"
      );
      const jwt = buildAuthAssertion("MERCH-SMOKE");
      expect(jwt.split(".")).toHaveLength(3);
    });
  },
);
