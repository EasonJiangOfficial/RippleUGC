/**
 * Tests for verifyMetaSignedRequest — verifies HMAC-SHA256 signed_request
 * payloads from Meta's deauthorize / data-deletion callbacks.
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

describe("verifyMetaSignedRequest", () => {
  const SECRET = "test-app-secret";

  it("returns the payload when the signature is valid", () => {
    const payload = {
      user_id: "17841405822304914",
      algorithm: "HMAC-SHA256",
      issued_at: 1700000000,
    };
    const signed = makeSignedRequest(payload, SECRET);
    const result = verifyMetaSignedRequest(signed, SECRET);
    expect(result).not.toBeNull();
    expect(result?.user_id).toBe("17841405822304914");
  });

  it("returns null when the signature is wrong (forged)", () => {
    const payload = { user_id: "17841405822304914", algorithm: "HMAC-SHA256" };
    const signed = makeSignedRequest(payload, "wrong-secret");
    expect(verifyMetaSignedRequest(signed, SECRET)).toBeNull();
  });

  it("returns null when the payload is tampered (signature was for a different payload)", () => {
    const payload = { user_id: "17841405822304914", algorithm: "HMAC-SHA256" };
    const signed = makeSignedRequest(payload, SECRET);
    // Replace the payload portion with a forged one
    const [sig] = signed.split(".");
    const tampered = `${sig}.${base64UrlEncode(
      Buffer.from(JSON.stringify({ user_id: "12345", algorithm: "HMAC-SHA256" })),
    )}`;
    expect(verifyMetaSignedRequest(tampered, SECRET)).toBeNull();
  });

  it("returns null when input has no '.' separator", () => {
    expect(verifyMetaSignedRequest("not-a-signed-request", SECRET)).toBeNull();
  });

  it("returns null when input is empty string", () => {
    expect(verifyMetaSignedRequest("", SECRET)).toBeNull();
  });

  it("returns null when algorithm is not HMAC-SHA256", () => {
    const payload = { user_id: "1234", algorithm: "MD5" };
    const signed = makeSignedRequest(payload, SECRET);
    expect(verifyMetaSignedRequest(signed, SECRET)).toBeNull();
  });

  it("preserves IG user_id precision (17-digit number as string)", () => {
    const payload = {
      user_id: "17841405822304914", // exceeds MAX_SAFE_INTEGER
      algorithm: "HMAC-SHA256",
    };
    const signed = makeSignedRequest(payload, SECRET);
    const result = verifyMetaSignedRequest(signed, SECRET);
    expect(result?.user_id).toBe("17841405822304914");
  });
});
