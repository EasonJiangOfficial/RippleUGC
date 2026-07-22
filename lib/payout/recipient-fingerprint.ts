/**
 * Recipient binding — deterministic HMAC fingerprint of a creator's payout
 * destination, plus a preview mask (WISE-DESIGN-SPEC §3.5, §6 invariant 5).
 *
 * The fingerprint lets a payout be *bound* to the exact recipient that a brand
 * previewed: preview returns the masked recipient + `payoutInfoVersion` + this
 * HMAC; the POST echoes them; the server recomputes the fingerprint and rejects
 * with 409 if the destination drifted before the provider claim. The value is
 * then persisted on `PaymentTransaction.recipientFingerprint` so the confirmed
 * recipient is provable after the fact.
 *
 * Security:
 *  - Keyed HMAC-SHA256, so the digest is unguessable without ENCRYPTION_KEY —
 *    a leaked fingerprint cannot be reversed into (or brute-forced against) the
 *    raw destination the way a bare SHA-256 could.
 *  - Fail-closed: a missing/malformed ENCRYPTION_KEY THROWS. We never emit an
 *    unkeyed or default-keyed digest that would let drift detection be bypassed.
 *  - App-safe: this module NEVER logs, returns, or embeds a raw destination.
 *    The only string it returns is the opaque hex digest. Raw destinations are
 *    exposed for display exclusively through `maskRecipientEmail`.
 *
 * Determinism is load-bearing: an unchanged destination must always fingerprint
 * to the same value, or every preview→POST round-trip would false-positive 409.
 * We therefore canonicalize before hashing — method uppercased, each destination
 * field trimmed + lowercased, emitted in a FIXED field order under an explicit
 * label so object key-order, whitespace, and letter-case never change the digest
 * and no field's value can collide into another's slot.
 */
import { createHmac } from "crypto";

/**
 * Canonical-format version. Bump only on a breaking change to the normalization
 * so historical fingerprints stay comparable within a version.
 */
const CANONICAL_VERSION = "v1";

/**
 * Domain-separation label for the derived HMAC subkey. Binds this HMAC to the
 * recipient-fingerprint context so it never shares key material with any other
 * ENCRYPTION_KEY consumer (e.g. AES-256-GCM in lib/encrypt.ts) under the same
 * master key.
 */
const KEY_DERIVATION_LABEL = "payout-recipient-fingerprint:v1";

/**
 * The destination fields, in the FIXED order they are folded into the canonical
 * string. Order + explicit labels guarantee that the same value bound to a
 * different field (e.g. `wiseEmail` vs `paypalEmail`) fingerprints differently.
 */
const DESTINATION_FIELDS = [
  "wiseEmail",
  "paypalEmail",
  "wisePaymentLink",
] as const;

export interface RecipientDetails {
  method: string;
  wiseEmail?: string;
  paypalEmail?: string;
  wisePaymentLink?: string;
}

/**
 * Load ENCRYPTION_KEY the same way lib/encrypt.ts does (64-char hex = 32 bytes)
 * and derive a context-separated subkey from it. Throws fail-closed when the key
 * is absent or malformed so a caller can never obtain an unkeyed fingerprint.
 */
function fingerprintKey(): Buffer {
  const hex = process.env.ENCRYPTION_KEY;
  if (!hex || hex.length !== 64) {
    throw new Error(
      "ENCRYPTION_KEY must be set to a 64-character hex string (32 bytes) to " +
        "fingerprint payout recipients. " +
        "Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"",
    );
  }
  const master = Buffer.from(hex, "hex"); // 32 bytes
  // Derive a distinct subkey so recipient fingerprints and AES ciphertext never
  // reuse the same key material under one master ENCRYPTION_KEY.
  return createHmac("sha256", master).update(KEY_DERIVATION_LABEL).digest();
}

/**
 * Normalize a single destination field: strings are trimmed then lowercased;
 * anything else (undefined) becomes the empty string. This makes an omitted
 * field indistinguishable from a blank one.
 */
function normalizeField(value: string | undefined): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/**
 * Build the canonical, injection-resistant representation of a payout
 * destination. Each component lives on its own labeled line, so a value can
 * never bleed across the delimiter into an adjacent field's slot.
 */
function canonicalize(details: RecipientDetails): string {
  const method = (details.method ?? "").trim().toUpperCase();
  const lines = [CANONICAL_VERSION, `method=${method}`];
  for (const field of DESTINATION_FIELDS) {
    lines.push(`${field}=${normalizeField(details[field])}`);
  }
  return lines.join("\n");
}

/**
 * Deterministic keyed fingerprint (HMAC-SHA256, hex) of a payout destination.
 * Same destination → same digest; any change to method or a destination field →
 * a different digest. Never returns or logs the raw destination.
 *
 * @throws if ENCRYPTION_KEY is absent or malformed (fail-closed).
 */
export function recipientFingerprint(details: RecipientDetails): string {
  return createHmac("sha256", fingerprintKey())
    .update(canonicalize(details))
    .digest("hex");
}

/** Fixed-length bullet run — masks length so it can't be inferred from output. */
const BULLETS = "•••";

/**
 * Mask an email for preview display in the `a•••@d•••.com` shape: the first
 * character of the local part and of the domain label are shown, everything
 * else is replaced by a fixed bullet run, and the TLD (final dotted segment) is
 * preserved so the recipient is recognizable without leaking the address or its
 * length. Deterministic and case/whitespace-insensitive; a non-email input
 * degrades to a fully-masked token.
 */
export function maskRecipientEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  const at = normalized.indexOf("@");
  // Reject anything without exactly one usable local@domain split.
  if (at <= 0 || at !== normalized.lastIndexOf("@") || at === normalized.length - 1) {
    return BULLETS;
  }
  const local = normalized.slice(0, at);
  const domain = normalized.slice(at + 1);

  const maskedLocal = `${local.slice(0, 1)}${BULLETS}`;

  const lastDot = domain.lastIndexOf(".");
  const maskedDomain =
    lastDot > 0
      ? `${domain.slice(0, 1)}${BULLETS}${domain.slice(lastDot)}`
      : `${domain.slice(0, 1)}${BULLETS}`;

  return `${maskedLocal}@${maskedDomain}`;
}
