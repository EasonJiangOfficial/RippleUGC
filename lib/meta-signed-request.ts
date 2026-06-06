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

export interface VerifyMetaSignedRequestOptions {
  /**
   * If set, reject a payload whose `issued_at` is older than this many seconds.
   * Replay protection: a captured-but-valid signed_request can otherwise be
   * POSTed repeatedly to deauth/delete callbacks. Applied LENIENTLY — only when
   * the payload actually carries `issued_at` (Meta's data-deletion
   * signed_request may omit it), so legitimate omitting callbacks still pass.
   */
  maxAgeSec?: number;
  /** Clock injection for deterministic tests (ms since epoch). */
  now?: number;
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
  options: VerifyMetaSignedRequestOptions = {},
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

  // ── Replay / staleness protection ──────────────────────────────────────────
  // HMAC alone proves the request was once-issued by Meta, not that it's fresh.
  // A captured valid signed_request can be POSTed repeatedly (deauth zeroes the
  // token for the platformUserId; delete hard-deletes the rows). Reject stale
  // ones when the payload carries a timestamp — leniently, since Meta's data-
  // deletion signed_request may omit both fields.
  const nowSec = Math.floor((options.now ?? Date.now()) / 1000);

  // `expires` is an absolute "valid until" epoch second. Honor it whenever
  // present and finite, regardless of opts.
  if (typeof payload.expires === "number" && Number.isFinite(payload.expires)) {
    if (payload.expires < nowSec) {
      console.warn("[meta-signed-request] rejected: payload expired");
      return null;
    }
  }

  // `issued_at` bound is opt-in (callers pass maxAgeSec). Only enforced when the
  // payload actually carries a finite issued_at.
  if (
    typeof options.maxAgeSec === "number" &&
    options.maxAgeSec > 0 &&
    typeof payload.issued_at === "number" &&
    Number.isFinite(payload.issued_at)
  ) {
    const ageSec = nowSec - payload.issued_at;
    if (ageSec > options.maxAgeSec) {
      console.warn("[meta-signed-request] rejected: issued_at too old", {
        ageSec,
        maxAgeSec: options.maxAgeSec,
      });
      return null;
    }
  }

  return payload;
}
