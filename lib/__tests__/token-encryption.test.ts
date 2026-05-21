/**
 * Tests for lib/encrypt.ts — AES-256-GCM encryption/decryption.
 *
 * The module reads ENCRYPTION_KEY (64-char hex = 32 bytes) from env,
 * falling back to SHA-256 of NEXTAUTH_SECRET.
 *
 * Ciphertext format: "gcm:<iv-hex>:<authTag-hex>:<ciphertext-hex>"
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// We set the env var BEFORE importing so `getKey()` picks it up.
const TEST_KEY_HEX = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"; // 64 hex chars = 32 bytes
const WRONG_KEY_HEX = "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";

describe("Token encryption (AES-256-GCM)", () => {
  let encrypt: (plaintext: string) => string;
  let decrypt: (ciphertext: string) => string;

  beforeAll(async () => {
    // Set ENCRYPTION_KEY so the module does not throw on import
    process.env.ENCRYPTION_KEY = TEST_KEY_HEX;
    // Dynamically import so the module picks up the env var
    const mod = await import("@/lib/encrypt");
    encrypt = mod.encrypt;
    decrypt = mod.decrypt;
  });

  afterAll(() => {
    delete process.env.ENCRYPTION_KEY;
  });

  it("encrypt then decrypt returns the original plaintext", () => {
    const plaintext = "my-super-secret-access-token-12345";
    const ciphertext = encrypt(plaintext);
    expect(decrypt(ciphertext)).toBe(plaintext);
  });

  it("ciphertext starts with 'gcm:' prefix", () => {
    const ciphertext = encrypt("test");
    expect(ciphertext.startsWith("gcm:")).toBe(true);
  });

  it("ciphertext has exactly 4 colon-separated parts (prefix:iv:tag:data)", () => {
    const ciphertext = encrypt("test");
    // Format: "gcm:<iv>:<tag>:<data>" — split on ":" gives ["gcm", iv, tag, data]
    const parts = ciphertext.split(":");
    expect(parts.length).toBe(4);
  });

  it("two encryptions of the same plaintext produce different ciphertexts (random IV)", () => {
    const plaintext = "same-input";
    const c1 = encrypt(plaintext);
    const c2 = encrypt(plaintext);
    expect(c1).not.toBe(c2);
    // But both decrypt to the same value
    expect(decrypt(c1)).toBe(plaintext);
    expect(decrypt(c2)).toBe(plaintext);
  });

  it("rejects empty string encryption (precondition guard)", () => {
    expect(() => encrypt("")).toThrow("Precondition failed");
  });

  it("handles very long token (10 KB)", () => {
    const longToken = "A".repeat(10_000);
    const ciphertext = encrypt(longToken);
    expect(decrypt(ciphertext)).toBe(longToken);
  });

  it("handles unicode characters", () => {
    const unicode = "token-with-emoji-\u{1F680}-and-\u00E9";
    const ciphertext = encrypt(unicode);
    expect(decrypt(ciphertext)).toBe(unicode);
  });

  it("decrypt with tampered auth tag throws", () => {
    const ciphertext = encrypt("secret");
    const parts = ciphertext.split(":");
    // Tamper with the auth tag (index 2)
    parts[2] = "00".repeat(16);
    const tampered = parts.join(":");
    expect(() => decrypt(tampered)).toThrow();
  });

  it("decrypt with tampered ciphertext throws", () => {
    const ciphertext = encrypt("secret");
    const parts = ciphertext.split(":");
    // Flip a byte in the encrypted data (index 3)
    const flipped =
      parts[3].charAt(0) === "a"
        ? "b" + parts[3].slice(1)
        : "a" + parts[3].slice(1);
    parts[3] = flipped;
    const tampered = parts.join(":");
    expect(() => decrypt(tampered)).toThrow();
  });

  it("decrypt with wrong key fails", async () => {
    const ciphertext = encrypt("secret");

    // Re-import with a different key
    vi.resetModules();
    process.env.ENCRYPTION_KEY = WRONG_KEY_HEX;
    const mod2 = await import("@/lib/encrypt");

    expect(() => mod2.decrypt(ciphertext)).toThrow();

    // Restore correct key
    process.env.ENCRYPTION_KEY = TEST_KEY_HEX;
    vi.resetModules();
  });

  it("decrypt rejects malformed GCM ciphertext (missing parts)", () => {
    expect(() => decrypt("gcm:onlyonepart")).toThrow();
  });
});
