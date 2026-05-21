/**
 * Real-API smoke tests for lib/payout/wise-client.ts.
 *
 * These tests hit the ACTUAL Wise sandbox API to catch shape mismatches
 * between our client code and the real service. Never mocked.
 *
 * Gated on env vars — when credentials are missing (e.g. in CI without
 * secrets) the whole suite is skipped via `describe.skipIf`.
 *
 * Required env vars:
 *   WISE_SANDBOX_API_TOKEN  — Wise sandbox API token
 *                             (get one from https://sandbox.transferwise.tech)
 *
 * Run locally:
 *   export WISE_SANDBOX_API_TOKEN=zzz
 *   npm test -- sandbox-smoke
 *
 * Full 4-step transfer flow (recipient → quote → transfer → fund) requires
 * seeded DB records and can move sandbox money — see
 * scripts/smoke-wise-payout.ts instead.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";

import {
  wiseGetProfiles,
  wiseTestConnection,
} from "@/lib/payout/wise-client";

const HAS_WISE_CREDS = !!process.env.WISE_SANDBOX_API_TOKEN;

const SANDBOX_LIVE = false;
const ORIGINAL_PAYMENT_MODE = process.env.PAYMENT_MODE;

describe.skipIf(!HAS_WISE_CREDS)(
  "Wise sandbox smoke (real API)",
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

    it("wiseGetProfiles returns at least one profile with valid token", async () => {
      const token = process.env.WISE_SANDBOX_API_TOKEN as string;
      const profiles = await wiseGetProfiles(token, SANDBOX_LIVE);

      expect(Array.isArray(profiles)).toBe(true);
      expect(profiles.length).toBeGreaterThan(0);

      // Verify shape of first profile.
      const [first] = profiles;
      expect(typeof first.id).toBe("number");
      expect(typeof first.type).toBe("string");
      expect(["PERSONAL", "BUSINESS"]).toContain(first.type);
    }, 15_000);

    it("wiseGetProfiles throws on invalid token", async () => {
      await expect(
        wiseGetProfiles("invalid-token-123", SANDBOX_LIVE),
      ).rejects.toThrow();
    }, 15_000);

    it("wiseTestConnection returns ok:true with valid token", async () => {
      const token = process.env.WISE_SANDBOX_API_TOKEN as string;
      const result = await wiseTestConnection(token, SANDBOX_LIVE);

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(typeof result.profileId).toBe("number");
        expect(typeof result.profileName).toBe("string");
        expect(result.profileName.length).toBeGreaterThan(0);
        expect(["PERSONAL", "BUSINESS"]).toContain(result.profileType);
      }
    }, 15_000);

    it("wiseTestConnection returns ok:false with invalid token", async () => {
      const result = await wiseTestConnection(
        "invalid-token-123",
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
