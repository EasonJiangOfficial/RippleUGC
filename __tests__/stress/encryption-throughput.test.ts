/**
 * Stress tests — Encryption throughput.
 *
 * On the brand Payments tab, we decrypt 1 CreatorPayoutInfo per creator
 * to render the masked details. With 500 creators, that's 500 decrypts
 * on a single page load. We need to be confident that encryption is fast
 * enough not to add noticeable latency.
 *
 * Uses REAL encrypt/decrypt (node:crypto AES-256-GCM) — NOT mocked — because
 * the whole point of this test is to measure the real throughput of the
 * cryptographic primitives.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";

const TEST_KEY_HEX =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

describe("Stress: encryption throughput", () => {
  let encrypt: (plaintext: string) => string;
  let decrypt: (ciphertext: string) => string;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = TEST_KEY_HEX;
    const mod = await import("@/lib/encrypt");
    encrypt = mod.encrypt;
    decrypt = mod.decrypt;
  });

  afterAll(() => {
    delete process.env.ENCRYPTION_KEY;
  });

  it("1000 encrypt/decrypt round-trips complete in <2s", () => {
    const plaintext = JSON.stringify({
      paypalEmail: "creator-12345@example.com",
    });

    const t0 = Date.now();
    for (let i = 0; i < 1000; i += 1) {
      const ct = encrypt(plaintext);
      const pt = decrypt(ct);
      if (pt !== plaintext) {
        throw new Error("round-trip failed");
      }
    }
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeLessThan(2000);
  });

  it("500 decrypts (simulating one payments page render) completes in <500ms", () => {
    const plaintext = JSON.stringify({
      paypalEmail: "creator@example.com",
    });
    // Pre-encrypt 500 payloads (as they would live in the DB)
    const ciphertexts = Array.from({ length: 500 }, () => encrypt(plaintext));

    const t0 = Date.now();
    for (const ct of ciphertexts) {
      const pt = decrypt(ct);
      if (pt !== plaintext) throw new Error("decrypt failed");
    }
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeLessThan(500);
  });

  it("10 KB payload still round-trips correctly", () => {
    const large = "A".repeat(10 * 1024); // 10 KB
    const ct = encrypt(large);
    const pt = decrypt(ct);
    expect(pt).toBe(large);
    expect(pt.length).toBe(10 * 1024);
  });

  it("100 round-trips of 10 KB payloads complete in <2s", () => {
    const large = "A".repeat(10 * 1024);

    const t0 = Date.now();
    for (let i = 0; i < 100; i += 1) {
      const ct = encrypt(large);
      const pt = decrypt(ct);
      if (pt !== large) throw new Error("round-trip failed");
    }
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeLessThan(2000);
  });

  it("two concurrent encrypt batches do not corrupt each other (IV randomness)", async () => {
    const plaintextA = "payload-A-distinct";
    const plaintextB = "payload-B-distinct";

    const runBatch = (pt: string, n: number) =>
      Promise.resolve().then(() => {
        const out: string[] = [];
        for (let i = 0; i < n; i += 1) out.push(encrypt(pt));
        return out;
      });

    const [ctsA, ctsB] = await Promise.all([
      runBatch(plaintextA, 200),
      runBatch(plaintextB, 200),
    ]);

    // Every ciphertext must be unique (IV randomness)
    const all = new Set([...ctsA, ...ctsB]);
    expect(all.size).toBe(400);

    // All decrypt to the correct plaintext (no cross-talk)
    for (const ct of ctsA) expect(decrypt(ct)).toBe(plaintextA);
    for (const ct of ctsB) expect(decrypt(ct)).toBe(plaintextB);
  });
});
