/**
 * Real-API smoke tests for lib/payout/paypal-client.ts.
 *
 * These tests hit the ACTUAL PayPal sandbox API to catch shape mismatches
 * between our client code and the real service. Never mocked.
 *
 * Gated on env vars — when credentials are missing (e.g. in CI without
 * secrets) the whole suite is skipped via `describe.skipIf`.
 *
 * Required env vars:
 *   PAYPAL_SANDBOX_CLIENT_ID      — PayPal sandbox app client ID
 *   PAYPAL_SANDBOX_CLIENT_SECRET  — PayPal sandbox app client secret
 *
 * Run locally:
 *   export PAYPAL_SANDBOX_CLIENT_ID=xxx
 *   export PAYPAL_SANDBOX_CLIENT_SECRET=yyy
 *   npm test -- sandbox-smoke
 *
 * Full payout flow (creating batches, polling status) requires seeded DB
 * records and a real sandbox personal account recipient email — see
 * scripts/smoke-paypal-payout.ts instead.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";

import {
  paypalGetAccessToken,
  paypalTestConnection,
} from "@/lib/payout/paypal-client";

const HAS_PAYPAL_CREDS =
  !!process.env.PAYPAL_SANDBOX_CLIENT_ID &&
  !!process.env.PAYPAL_SANDBOX_CLIENT_SECRET;

const SANDBOX_LIVE = false;
const ORIGINAL_PAYMENT_MODE = process.env.PAYMENT_MODE;

describe.skipIf(!HAS_PAYPAL_CREDS)(
  "PayPal sandbox smoke (real API)",
  () => {
    beforeAll(() => {
      // Force sandbox base URL regardless of host env.
      process.env.PAYMENT_MODE = "sandbox";
    });

    afterAll(() => {
      if (ORIGINAL_PAYMENT_MODE === undefined) {
        delete process.env.PAYMENT_MODE;
      } else {
        process.env.PAYMENT_MODE = ORIGINAL_PAYMENT_MODE;
      }
    });

    it("paypalGetAccessToken returns a non-empty token with valid sandbox creds", async () => {
      const clientId = process.env.PAYPAL_SANDBOX_CLIENT_ID as string;
      const clientSecret = process.env.PAYPAL_SANDBOX_CLIENT_SECRET as string;

      const token = await paypalGetAccessToken(
        clientId,
        clientSecret,
        SANDBOX_LIVE,
      );

      expect(typeof token).toBe("string");
      expect(token.length).toBeGreaterThan(20);
    }, 15_000);

    it("paypalGetAccessToken throws on invalid creds", async () => {
      await expect(
        paypalGetAccessToken(
          "invalid-client-id",
          "invalid-client-secret",
          SANDBOX_LIVE,
        ),
      ).rejects.toThrow();
    }, 15_000);

    it("paypalTestConnection returns ok:true with valid sandbox creds", async () => {
      const clientId = process.env.PAYPAL_SANDBOX_CLIENT_ID as string;
      const clientSecret = process.env.PAYPAL_SANDBOX_CLIENT_SECRET as string;

      const result = await paypalTestConnection(
        clientId,
        clientSecret,
        SANDBOX_LIVE,
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        // userinfo may or may not be reachable — both are acceptable.
        // We only require ok:true. accountEmail and accountId are bonus.
        if (result.accountEmail !== undefined) {
          expect(typeof result.accountEmail).toBe("string");
        }
        if (result.accountId !== undefined) {
          expect(typeof result.accountId).toBe("string");
        }
      }
    }, 15_000);

    it("paypalTestConnection returns ok:false with invalid creds", async () => {
      const result = await paypalTestConnection(
        "invalid-client-id",
        "invalid-client-secret",
        SANDBOX_LIVE,
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(typeof result.error).toBe("string");
        expect(result.error.length).toBeGreaterThan(0);
      }
    }, 15_000);
  },
);
