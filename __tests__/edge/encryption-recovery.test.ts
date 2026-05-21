/**
 * Edge case — Encryption key rotated / missing / corrupt ciphertext.
 *
 * We exercise lib/encrypt.ts directly under key changes, plus simulate the
 * brand settings page loader and the creator payout info GET behavior when
 * one encrypted blob can't be decrypted. The business logic under test is:
 *
 *   - decrypt() with wrong key throws.
 *   - A UI/handler that reads multiple encrypted fields must treat decrypt
 *     errors as "redact one row" rather than crashing the page.
 *   - GET payout info returns method but an `error` flag (no details) when
 *     details blob is unparseable.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const VALID_KEY = "a".repeat(64);
const VALID_KEY_B = "b".repeat(64);

function setKey(hex: string | null | undefined): void {
  if (hex === null || hex === undefined) {
    delete process.env.ENCRYPTION_KEY;
  } else {
    process.env.ENCRYPTION_KEY = hex;
  }
}

// Always re-import encrypt fresh so getKey() picks up the env value — but
// the module pattern caches nothing, so re-import is not needed.
import { encrypt, decrypt } from "@/lib/encrypt";

beforeEach(() => {
  setKey(VALID_KEY);
});

describe("Encryption recovery — key rotation & corrupt blobs", () => {
  it("decrypt() with the wrong key throws (caller must handle gracefully)", () => {
    setKey(VALID_KEY);
    const cipher = encrypt("super-secret");
    setKey(VALID_KEY_B);
    expect(() => decrypt(cipher)).toThrow();
  });

  it("decrypt() on unparseable GCM blob throws", () => {
    expect(() => decrypt("gcm:deadbeef:cafebabe:1234")).toThrow();
  });

  it("decrypt() with missing ENCRYPTION_KEY throws a clear error", () => {
    setKey(undefined);
    expect(() => decrypt("gcm:00:00:00")).toThrow(/ENCRYPTION_KEY/);
  });

  it("brand settings page loader: one corrupt field does NOT crash the whole page", () => {
    // Simulate a page loader that pulls PaymentIntegration and decrypts
    // clientId + clientSecret. If one fails, we should surface a partial
    // view: status=ERROR, paypalConnected=false, rather than a thrown 500.
    const goodCipher = encrypt("client-id-123");
    const badCipher = "gcm:00:00:00";
    const integration = {
      paypalClientId: goodCipher,
      paypalClientSecret: badCipher,
      paypalLive: false,
      status: "CONNECTED",
    };

    // This is the exact pattern a safe loader should use.
    function safeLoad(row: typeof integration): {
      clientIdPreview?: string;
      error?: string;
      status: string;
    } {
      let clientIdPreview: string | undefined;
      try {
        const id = decrypt(row.paypalClientId);
        clientIdPreview = id.slice(0, 4) + "…";
      } catch {
        return { error: "Cannot decrypt PayPal clientId", status: "ERROR" };
      }
      try {
        decrypt(row.paypalClientSecret);
      } catch {
        return {
          clientIdPreview,
          error: "Cannot decrypt PayPal clientSecret — please reconnect",
          status: "ERROR",
        };
      }
      return { clientIdPreview, status: row.status };
    }

    const view = safeLoad(integration);
    expect(view.status).toBe("ERROR");
    expect(view.error).toBeTruthy();
    // Critically, this function did not throw.
  });

  it("creator payout info GET: returns method but NO decrypted details with an error flag", () => {
    // Simulate the handler pattern.
    const row = {
      method: "PAYPAL",
      details: "gcm:00:00:00", // corrupt
    };

    function safeGetPayoutInfo(
      r: typeof row,
    ):
      | { method: string; paypalEmail?: string; error?: string }
      | null {
      try {
        const raw = decrypt(r.details);
        const parsed = JSON.parse(raw) as { paypalEmail?: string };
        return { method: r.method, paypalEmail: parsed.paypalEmail };
      } catch {
        return { method: r.method, error: "Could not decrypt payout details" };
      }
    }

    const res = safeGetPayoutInfo(row);
    expect(res).not.toBeNull();
    expect(res?.method).toBe("PAYPAL");
    expect(res?.error).toBeTruthy();
    expect(res?.paypalEmail).toBeUndefined();
  });

  it("key rotation scenario — old blobs are unreadable, new ones roundtrip", () => {
    setKey(VALID_KEY);
    const oldCipher = encrypt("old-secret");

    setKey(VALID_KEY_B);
    expect(() => decrypt(oldCipher)).toThrow();

    // New encryptions under the new key work normally.
    const newCipher = encrypt("new-secret");
    expect(decrypt(newCipher)).toBe("new-secret");
  });

  /**
   * OPEN ISSUE (documented):
   * lib/encrypt.ts has no built-in key-rotation strategy (e.g. a keyring with
   * kid-prefixed ciphertexts). Rotating ENCRYPTION_KEY today invalidates every
   * stored PayPal/Wise credential and CreatorPayoutInfo row. A safer design is
   * a keyring supporting decrypt-with-any / encrypt-with-primary, and a
   * migration job to re-encrypt rows under the new key.
   */
});
