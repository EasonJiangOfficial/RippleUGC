/**
 * Verify and decode a Meta `signed_request` payload.
 *
 * Meta sends signed requests to deauthorize / data-deletion callbacks in the
 * format `<base64url-signature>.<base64url-payload>`. We verify the signature
 * with HMAC-SHA256 using INSTAGRAM_APP_SECRET, then return the decoded
 * payload as a JS object — or null if any step fails.
 *
 * Docs: https://developers.facebook.com/docs/games/gamesonfacebook/login#parsingsr
 */
import crypto from "crypto";

interface SignedRequestPayload {
  user_id?: string;
  algorithm?: string;
  issued_at?: number;
  expires?: number;
}

function base64UrlDecode(input: string): Buffer {
  // Convert base64url → base64 and pad
  const b64 = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "===".slice(0, (4 - (b64.length % 4)) % 4);
  return Buffer.from(padded, "base64");
}

export function verifyMetaSignedRequest(
  signedRequest: string,
  appSecret: string,
): SignedRequestPayload | null {
  if (typeof signedRequest !== "string" || !signedRequest.includes(".")) {
    return null;
  }

  const [encodedSig, encodedPayload] = signedRequest.split(".");
  if (!encodedSig || !encodedPayload) return null;

  let expectedSig: Buffer;
  try {
    expectedSig = base64UrlDecode(encodedSig);
  } catch {
    return null;
  }

  // Recompute HMAC-SHA256 over the RAW (still-encoded) payload string.
  const actualSig = crypto
    .createHmac("sha256", appSecret)
    .update(encodedPayload)
    .digest();

  if (
    expectedSig.length !== actualSig.length ||
    !crypto.timingSafeEqual(expectedSig, actualSig)
  ) {
    return null;
  }

  let payload: SignedRequestPayload;
  try {
    const json = base64UrlDecode(encodedPayload).toString("utf8");
    payload = JSON.parse(json) as SignedRequestPayload;
  } catch {
    return null;
  }

  if (payload.algorithm && payload.algorithm.toUpperCase() !== "HMAC-SHA256") {
    return null;
  }

  return payload;
}
