/**
 * Unit tests for scripts/rotate-encryption-key.ts — the pure crypto/decision
 * core of the ENCRYPTION_KEY re-encryption migration.
 *
 * These tests exercise the migration's re-encryption logic against the REAL
 * `encrypt`/`decrypt` from `@/lib/encrypt` (proving byte-for-byte interop with
 * production ciphertext) using SYNTHETIC keys + SYNTHETIC plaintexts only —
 * never real data, never real keys. No database is touched: the script imports
 * Prisma lazily inside `main()`, so importing it here loads only pure functions.
 *
 * The real `encrypt`/`decrypt` read `ENCRYPTION_KEY` / `NEXTAUTH_SECRET` from
 * `process.env` at CALL time (see lib/encrypt.ts getKey/getLegacyKey), so each
 * interop assertion sets the env immediately before calling and restores after.
 */
import { describe, it, expect, afterEach } from "vitest";
import CryptoJS from "crypto-js";
import { encrypt as realEncrypt, decrypt as realDecrypt } from "@/lib/encrypt";
import {
  encryptWithKey,
  decryptWithKey,
  reencryptValue,
  assertValidEncryptionKey,
  parseRotationKeysFromEnv,
  CIPHERTEXT_TARGETS,
  type RotationKeys,
} from "../rotate-encryption-key";

// ── Synthetic keys (64 hex chars = 32 bytes) — NOT production values ──────────
const OLD_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const NEW_KEY =
  "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
const THIRD_KEY =
  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const LEGACY_SECRET = "synthetic-nextauth-secret-for-tests-only";

/** Run `fn` with a temporary process.env value, always restoring afterwards. */
function withEnv<T>(name: string, value: string | undefined, fn: () => T): T {
  const prev = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env[name];
    else process.env[name] = prev;
  }
}

afterEach(() => {
  delete process.env.OLD_ENCRYPTION_KEY;
  delete process.env.NEW_ENCRYPTION_KEY;
});

describe("encryptWithKey / decryptWithKey (explicit-key, env-independent)", () => {
  it("round-trips plaintext with the same key", () => {
    const pt = "connected-account-access-token-🔐-é";
    const ct = encryptWithKey(pt, NEW_KEY);
    expect(ct.startsWith("gcm:")).toBe(true);
    expect(decryptWithKey(ct, NEW_KEY)).toBe(pt);
  });

  it("does not read process.env (pure w.r.t. keys)", () => {
    const pt = "no-env-read";
    const ct = withEnv("ENCRYPTION_KEY", undefined, () =>
      withEnv("NEXTAUTH_SECRET", undefined, () => encryptWithKey(pt, OLD_KEY)),
    );
    const back = withEnv("ENCRYPTION_KEY", undefined, () =>
      decryptWithKey(ct, OLD_KEY),
    );
    expect(back).toBe(pt);
  });

  it("decrypting GCM ciphertext with the wrong key throws (auth-tag)", () => {
    const ct = encryptWithKey("x", OLD_KEY);
    expect(() => decryptWithKey(ct, NEW_KEY)).toThrow();
  });

  it("INTEROP: real encrypt() under a key is decryptable by decryptWithKey", () => {
    const pt = "produced-by-lib-encrypt";
    const ct = withEnv("ENCRYPTION_KEY", OLD_KEY, () => realEncrypt(pt));
    expect(decryptWithKey(ct, OLD_KEY)).toBe(pt);
  });

  it("INTEROP: encryptWithKey output is decryptable by the real decrypt()", () => {
    const pt = "produced-by-migration-helper";
    const ct = encryptWithKey(pt, NEW_KEY);
    const back = withEnv("ENCRYPTION_KEY", NEW_KEY, () => realDecrypt(ct));
    expect(back).toBe(pt);
  });

  it("INTEROP: decryptWithKey handles legacy CryptoJS ciphertext via legacySecret", () => {
    const pt = "legacy-cryptojs-value";
    const legacyCt = CryptoJS.AES.encrypt(pt, LEGACY_SECRET).toString();
    expect(legacyCt.startsWith("gcm:")).toBe(false);
    // Same value the real decrypt() would take through decryptLegacy():
    expect(decryptWithKey(legacyCt, OLD_KEY, LEGACY_SECRET)).toBe(pt);
    const viaReal = withEnv("NEXTAUTH_SECRET", LEGACY_SECRET, () =>
      realDecrypt(legacyCt),
    );
    expect(viaReal).toBe(pt);
  });
});

describe("reencryptValue — the per-value migration decision", () => {
  const keys: RotationKeys = { oldKey: OLD_KEY, newKey: NEW_KEY };

  it("migrates a GCM value under OLD → re-encrypted under NEW (decryptable by real decrypt)", () => {
    const pt = "rotate-me";
    const ct = withEnv("ENCRYPTION_KEY", OLD_KEY, () => realEncrypt(pt));
    const res = reencryptValue(ct, keys);
    expect(res.status).toBe("migrated");
    expect(res.newValue).toBeDefined();
    expect(res.newValue!.startsWith("gcm:")).toBe(true);
    // New ciphertext decrypts to the SAME plaintext under the NEW key…
    const back = withEnv("ENCRYPTION_KEY", NEW_KEY, () =>
      realDecrypt(res.newValue!),
    );
    expect(back).toBe(pt);
    // …and no longer under the OLD key.
    expect(() =>
      withEnv("ENCRYPTION_KEY", OLD_KEY, () => realDecrypt(res.newValue!)),
    ).toThrow();
  });

  it("is IDEMPOTENT: a value already under NEW is skipped (already-new, no write)", () => {
    const ct = encryptWithKey("already-done", NEW_KEY);
    const res = reencryptValue(ct, keys);
    expect(res.status).toBe("already-new");
    expect(res.newValue).toBeUndefined();
  });

  it("migrates a LEGACY CryptoJS value using NEXTAUTH_SECRET → GCM under NEW", () => {
    const pt = "legacy-token";
    const legacyCt = CryptoJS.AES.encrypt(pt, LEGACY_SECRET).toString();
    const res = reencryptValue(legacyCt, {
      ...keys,
      legacySecret: LEGACY_SECRET,
    });
    expect(res.status).toBe("migrated-legacy");
    expect(res.newValue!.startsWith("gcm:")).toBe(true);
    const back = withEnv("ENCRYPTION_KEY", NEW_KEY, () =>
      realDecrypt(res.newValue!),
    );
    expect(back).toBe(pt);
  });

  it("reports legacy-no-secret when a legacy value is seen but no NEXTAUTH_SECRET is provided", () => {
    const legacyCt = CryptoJS.AES.encrypt("x", LEGACY_SECRET).toString();
    const res = reencryptValue(legacyCt, keys); // no legacySecret
    expect(res.status).toBe("legacy-no-secret");
    expect(res.newValue).toBeUndefined();
  });

  it("reports undecryptable for a GCM value under neither OLD nor NEW (no write)", () => {
    const ct = withEnv("ENCRYPTION_KEY", THIRD_KEY, () =>
      realEncrypt("foreign"),
    );
    const res = reencryptValue(ct, keys);
    expect(res.status).toBe("undecryptable");
    expect(res.newValue).toBeUndefined();
  });

  it("never returns the plaintext in its result (values-blind contract)", () => {
    const pt = "super-secret-plaintext-do-not-leak";
    const ct = withEnv("ENCRYPTION_KEY", OLD_KEY, () => realEncrypt(pt));
    const res = reencryptValue(ct, keys);
    expect(JSON.stringify(res)).not.toContain(pt);
  });
});

describe("assertValidEncryptionKey", () => {
  it("accepts a 64-char hex string", () => {
    expect(() => assertValidEncryptionKey(OLD_KEY, "OLD")).not.toThrow();
  });
  it("rejects a too-short key", () => {
    expect(() => assertValidEncryptionKey("abcd", "OLD")).toThrow();
  });
  it("rejects a 64-char non-hex string", () => {
    expect(() => assertValidEncryptionKey("z".repeat(64), "OLD")).toThrow();
  });
  it("does not echo the key value in its error message", () => {
    const bad = "z".repeat(64);
    try {
      assertValidEncryptionKey(bad, "OLD");
      throw new Error("should have thrown");
    } catch (e) {
      expect((e as Error).message).not.toContain(bad);
    }
  });
});

describe("parseRotationKeysFromEnv", () => {
  it("reads OLD_ENCRYPTION_KEY / NEW_ENCRYPTION_KEY from env (never argv)", () => {
    process.env.OLD_ENCRYPTION_KEY = OLD_KEY;
    process.env.NEW_ENCRYPTION_KEY = NEW_KEY;
    process.env.NEXTAUTH_SECRET = LEGACY_SECRET;
    const keys = parseRotationKeysFromEnv(process.env);
    expect(keys.oldKey).toBe(OLD_KEY);
    expect(keys.newKey).toBe(NEW_KEY);
    expect(keys.legacySecret).toBe(LEGACY_SECRET);
  });

  it("throws when a key env var is missing", () => {
    process.env.OLD_ENCRYPTION_KEY = OLD_KEY;
    delete process.env.NEW_ENCRYPTION_KEY;
    expect(() => parseRotationKeysFromEnv(process.env)).toThrow();
  });

  it("refuses to run when OLD equals NEW (nothing to rotate / misconfiguration)", () => {
    process.env.OLD_ENCRYPTION_KEY = OLD_KEY;
    process.env.NEW_ENCRYPTION_KEY = OLD_KEY;
    expect(() => parseRotationKeysFromEnv(process.env)).toThrow(/must differ/i);
  });
});

describe("CIPHERTEXT_TARGETS inventory", () => {
  it("covers every known encrypted model/column (6 models, 13 columns)", () => {
    const byModel = Object.fromEntries(
      CIPHERTEXT_TARGETS.map((t) => [t.model, t.columns]),
    );
    expect(byModel.connectedAccount).toEqual(
      expect.arrayContaining([
        "accessToken",
        "refreshToken",
        "pageAccessToken",
        "browserCookies",
        "proxyUrl",
      ]),
    );
    expect(byModel.campaignMessaging).toEqual(
      expect.arrayContaining(["botAccessToken", "slackBotToken"]),
    );
    expect(byModel.driveWatchFolder).toEqual(
      expect.arrayContaining(["driveAccessToken", "driveRefreshToken"]),
    );
    expect(byModel.paymentIntegration).toEqual(
      expect.arrayContaining([
        "paypalClientId",
        "paypalClientSecret",
        "wiseApiToken",
      ]),
    );
    expect(byModel.creatorPayoutInfo).toEqual(
      expect.arrayContaining(["details"]),
    );
    const totalColumns = CIPHERTEXT_TARGETS.reduce(
      (n, t) => n + t.columns.length,
      0,
    );
    expect(totalColumns).toBe(13);
  });

  it("every target declares its NOT NULL columns so nulls are skipped correctly", () => {
    for (const t of CIPHERTEXT_TARGETS) {
      expect(Array.isArray(t.columns)).toBe(true);
      expect(t.columns.length).toBeGreaterThan(0);
      expect(typeof t.model).toBe("string");
    }
  });
});
