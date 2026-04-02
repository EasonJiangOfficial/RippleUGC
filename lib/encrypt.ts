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
 */
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "crypto";
import CryptoJS from "crypto-js";
import { requireNonEmptyString } from "@/lib/guards";

const GCM_PREFIX = "gcm:";

function getKey(): Buffer {
  const hex = process.env.ENCRYPTION_KEY;
  if (hex && hex.length === 64) {
    return Buffer.from(hex, "hex"); // 32 bytes
  }
  // Derive 32 bytes from NEXTAUTH_SECRET via SHA-256 as fallback
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error("Neither ENCRYPTION_KEY nor NEXTAUTH_SECRET is set");
  const { createHash } = require("crypto") as typeof import("crypto");
  return createHash("sha256").update(secret).digest();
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
