/**
 * Replay / staleness protection for verifyMetaSignedRequest (LOW hardening).
 *
 * HMAC alone proves the request was once-issued by Meta, not that it's fresh.
 * A captured-but-valid signed_request could otherwise be POSTed repeatedly to
 * the deauth (zeroes the token) / delete (hard-deletes rows) callbacks. These
 * tests pin: (1) `expires` in the past is rejected whenever present, (2) the
 * opt-in `maxAgeSec` bound rejects a stale `issued_at`, (3) the check is lenient
 * — payloads that omit both timestamps still pass.
 */
import { describe, it, expect } from "vitest";
import crypto from "crypto";
import { verifyMetaSignedRequest } from "../meta-signed-request";

function base64UrlEncode(buf: Buffer): string {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function makeSignedRequest(
  payload: Record<string, unknown>,
  secret: string,
): string {
  const encodedPayload = base64UrlEncode(Buffer.from(JSON.stringify(payload)));
  const sig = crypto
    .createHmac("sha256", secret)
    .update(encodedPayload)
    .digest();
  return `${base64UrlEncode(sig)}.${encodedPayload}`;
}

describe("verifyMetaSignedRequest — replay / staleness protection", () => {
  const SECRET = "test-app-secret";
  const NOW_MS = 1_700_000_000_000; // fixed clock
  const NOW_SEC = Math.floor(NOW_MS / 1000);

  it("rejects a valid signature whose `expires` is in the past", () => {
    const signed = makeSignedRequest(
      { user_id: "123", algorithm: "HMAC-SHA256", expires: NOW_SEC - 10 },
      SECRET,
    );
    expect(verifyMetaSignedRequest(signed, SECRET, { now: NOW_MS })).toBeNull();
  });

  it("accepts a valid signature whose `expires` is in the future", () => {
    const signed = makeSignedRequest(
      { user_id: "123", algorithm: "HMAC-SHA256", expires: NOW_SEC + 600 },
      SECRET,
    );
    const result = verifyMetaSignedRequest(signed, SECRET, { now: NOW_MS });
    expect(result?.user_id).toBe("123");
  });

  it("rejects a stale `issued_at` when maxAgeSec is supplied (defeats replay)", () => {
    const signed = makeSignedRequest(
      { user_id: "123", algorithm: "HMAC-SHA256", issued_at: NOW_SEC - 3600 },
      SECRET,
    );
    expect(
      verifyMetaSignedRequest(signed, SECRET, { now: NOW_MS, maxAgeSec: 300 }),
    ).toBeNull();
  });

  it("accepts a fresh `issued_at` within maxAgeSec", () => {
    const signed = makeSignedRequest(
      { user_id: "123", algorithm: "HMAC-SHA256", issued_at: NOW_SEC - 30 },
      SECRET,
    );
    const result = verifyMetaSignedRequest(signed, SECRET, {
      now: NOW_MS,
      maxAgeSec: 300,
    });
    expect(result?.user_id).toBe("123");
  });

  it("is lenient: omitting both timestamps still verifies (data-deletion case)", () => {
    const signed = makeSignedRequest(
      { user_id: "123", algorithm: "HMAC-SHA256" },
      SECRET,
    );
    const result = verifyMetaSignedRequest(signed, SECRET, {
      now: NOW_MS,
      maxAgeSec: 300,
    });
    expect(result?.user_id).toBe("123");
  });

  it("default (no options) does NOT bound issued_at — preserves prior behavior", () => {
    // Mirrors the existing test that passes a very old issued_at with no opts.
    const signed = makeSignedRequest(
      { user_id: "123", algorithm: "HMAC-SHA256", issued_at: 1_500_000_000 },
      SECRET,
    );
    const result = verifyMetaSignedRequest(signed, SECRET);
    expect(result?.user_id).toBe("123");
  });
});
