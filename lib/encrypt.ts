/**
 * AES-256-GCM encryption for storing third-party credentials.
 *
 * Uses a dedicated ENCRYPTION_KEY (32-byte hex) separate from NEXTAUTH_SECRET.
 * Falls back to NEXTAUTH_SECRET for backward compatibility with legacy CryptoJS ciphertexts.
 *
 * New encryptions use AES-256-GCM with a random 12-byte IV and 16-byte auth tag.
 * Format: "gcm:<iv-hex>:<authTag-hex>:<ciphertext-hex>"
 *
 * Legacy CryptoJS ciphertexts (base64 starting with "U2FsdGVk") are decrypted
 * using the old method for backward compatibility.
 *
 * Key rotation: ENCRYPTION_KEY_PREVIOUS (optional, 64 hex) is a decrypt-only
 * fallback. encrypt() always uses ENCRYPTION_KEY; decrypt() tries
 * ENCRYPTION_KEY first, then ENCRYPTION_KEY_PREVIOUS. The GCM auth tag makes a
 * wrong key throw, so the first success is the right plaintext. Unset, nothing
 * changes. Procedure: docs/security/SECRET-ROTATION-2026-07-22.md (header) and
 * scripts/rotate-encryption-key.ts.
 */
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "crypto";
import CryptoJS from "crypto-js";
import { requireNonEmptyString } from "@/lib/guards";

const GCM_PREFIX = "gcm:";

const KEY_HINT =
  "Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"";

/**
 * The 32-byte key held in env var `name`, or null when it is unset or blank.
 * Throws when it is set but not 64 hex chars. The error names the var and
 * never includes its value.
 */
export function parseKey(name: string): Buffer | null {
  const hex = process.env[name];
  if (hex === undefined || hex.trim() === "") return null;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error(`${name} must be a 64-character hex string (32 bytes). ${KEY_HINT}`);
  }
  return Buffer.from(hex, "hex");
}

const warnedMalformed = new Set<string>();

/**
 * parseKey for an optional key: a malformed value counts as unset, and logs one
 * warning per process that names the var (never its value). A trailing newline
 * from a CLI paste is the usual cause; without the warning, every row under that
 * key just fails with a generic GCM auth error.
 */
export function parseOptionalKey(name: string): Buffer | null {
  try {
    return parseKey(name);
  } catch {
    if (!warnedMalformed.has(name)) {
      warnedMalformed.add(name);
      console.warn(
        `[encrypt] ${name} is set but is not a 64-character hex key, so it is ignored. ` +
          "Check it for whitespace or a trailing newline.",
      );
    }
    return null;
  }
}

function getKey(): Buffer {
  const key = parseKey("ENCRYPTION_KEY");
  if (!key) {
    throw new Error(`ENCRYPTION_KEY must be set to a 64-character hex string (32 bytes). ${KEY_HINT}`);
  }
  return key;
}

function getLegacyKey(): string {
  const key = process.env.NEXTAUTH_SECRET;
  if (!key) throw new Error("NEXTAUTH_SECRET is not set (needed for legacy decrypt)");
  return key;
}

// ─── Encrypt (always uses AES-256-GCM) ─────────────────────────────────────

export function encrypt(plaintext: string): string {
  requireNonEmptyString(plaintext, 'encryption input');
  const key = getKey();
  const iv = randomBytes(12); // 96-bit IV for GCM
  const cipher = createCipheriv("aes-256-gcm", key, iv);

  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag(); // 16 bytes

  return `${GCM_PREFIX}${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

// ─── Decrypt (handles both GCM and legacy CryptoJS) ─────────────────────────

export function decrypt(ciphertext: string): string {
  requireNonEmptyString(ciphertext, 'decryption input');
  if (ciphertext.startsWith(GCM_PREFIX)) {
    return decryptGcm(ciphertext);
  }
  // Legacy CryptoJS format — base64 starting with "U2FsdGVk" (Salted__)
  return decryptLegacy(ciphertext);
}

function decryptGcm(ciphertext: string): string {
  const key = getKey();
  try {
    return decryptGcmWith(key, ciphertext);
  } catch (err) {
    // Parsed only on a miss, so a bad PREVIOUS cannot break rows the primary key reads.
    // A malformed PREVIOUS counts as unset (with one warning): the caller sees the primary error.
    const previous = parseOptionalKey("ENCRYPTION_KEY_PREVIOUS");
    if (!previous) throw err;
    try {
      return decryptGcmWith(previous, ciphertext);
    } catch {
      throw err; // the same error the primary key gave, as before PREVIOUS existed
    }
  }
}

function decryptGcmWith(key: Buffer, ciphertext: string): string {
  // Strip prefix and split: iv:authTag:encrypted
  const parts = ciphertext.slice(GCM_PREFIX.length).split(":");
  if (parts.length !== 3) throw new Error("Invalid GCM ciphertext format");

  const iv = Buffer.from(parts[0], "hex");
  const authTag = Buffer.from(parts[1], "hex");
  const encrypted = Buffer.from(parts[2], "hex");

  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);

  return Buffer.concat([
    decipher.update(encrypted),
    decipher.final(),
  ]).toString("utf8");
}

function decryptLegacy(ciphertext: string): string {
  const bytes = CryptoJS.AES.decrypt(ciphertext, getLegacyKey());
  const result = bytes.toString(CryptoJS.enc.Utf8);
  if (!result) throw new Error("Legacy decrypt failed — empty result");
  return result;
}
