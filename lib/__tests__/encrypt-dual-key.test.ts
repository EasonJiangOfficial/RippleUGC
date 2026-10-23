/**
 * ENCRYPTION_KEY rotation support in lib/encrypt.ts: ENCRYPTION_KEY_PREVIOUS is
 * a decrypt-only fallback. encrypt() always uses ENCRYPTION_KEY. Synthetic keys.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { encrypt, decrypt, parseKey } from "@/lib/encrypt";

const OLD = "0123456789abcdef".repeat(4);
const NEW = "fedcba9876543210".repeat(4);
const THIRD = "a".repeat(64);

/** Encrypt under one key, as the app did before the rotation. */
function encryptUnder(key: string, pt: string): string {
  vi.stubEnv("ENCRYPTION_KEY", key);
  vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", "");
  return encrypt(pt);
}

/** The error decrypt() throws, or null. */
function decryptError(ct: string): Error | null {
  try {
    decrypt(ct);
    return null;
  } catch (e) {
    return e as Error;
  }
}

afterEach(() => vi.unstubAllEnvs());

describe("dual-key decrypt", () => {
  it("the new key decrypts what it encrypts, with PREVIOUS set", () => {
    vi.stubEnv("ENCRYPTION_KEY", NEW);
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", OLD);
    expect(decrypt(encrypt("fresh-token"))).toBe("fresh-token");
  });

  it("old ciphertext decrypts through ENCRYPTION_KEY_PREVIOUS after the swap", () => {
    const ct = encryptUnder(OLD, "old-token");
    vi.stubEnv("ENCRYPTION_KEY", NEW);
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", OLD);
    expect(decrypt(ct)).toBe("old-token");
  });

  it("new ciphertext decrypts in step 1 (ENCRYPTION_KEY=OLD, PREVIOUS=NEW)", () => {
    const ct = encryptUnder(NEW, "written-by-an-already-swapped-host");
    vi.stubEnv("ENCRYPTION_KEY", OLD);
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", NEW);
    expect(decrypt(ct)).toBe("written-by-an-already-swapped-host");
  });

  it("encrypt() never uses PREVIOUS", () => {
    vi.stubEnv("ENCRYPTION_KEY", NEW);
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", OLD);
    const ct = encrypt("primary-only");
    vi.stubEnv("ENCRYPTION_KEY", OLD);
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", "");
    expect(decryptError(ct)).not.toBeNull();
  });

  it("neither key decrypts -> throws the same error as with no PREVIOUS", () => {
    const ct = encryptUnder(THIRD, "foreign");
    vi.stubEnv("ENCRYPTION_KEY", NEW);
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", "");
    const single = decryptError(ct);
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", OLD);
    const dual = decryptError(ct);
    expect(single).not.toBeNull();
    expect(dual).not.toBeNull();
    expect(dual!.constructor).toBe(single!.constructor);
    expect(dual!.message).toBe(single!.message);
  });

  it("PREVIOUS unset behaves exactly like today: own ciphertext round-trips, foreign throws", () => {
    vi.stubEnv("ENCRYPTION_KEY", NEW);
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", "");
    expect(decrypt(encrypt("same-as-before"))).toBe("same-as-before");
    const foreign = encryptUnder(OLD, "x");
    vi.stubEnv("ENCRYPTION_KEY", NEW);
    expect(decryptError(foreign)?.message).toMatch(/unable to authenticate|unsupported state/i);
  });

  it("a malformed GCM string still fails as a format error", () => {
    vi.stubEnv("ENCRYPTION_KEY", NEW);
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", OLD);
    expect(() => decrypt("gcm:abc")).toThrow(/Invalid GCM ciphertext format/);
  });
});

describe("parseKey", () => {
  it("returns null when unset or blank", () => {
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", "");
    expect(parseKey("ENCRYPTION_KEY_PREVIOUS")).toBeNull();
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", "   ");
    expect(parseKey("ENCRYPTION_KEY_PREVIOUS")).toBeNull();
    expect(parseKey("SOME_VAR_THAT_IS_NEVER_SET_9F2")).toBeNull();
  });

  it("returns the 32-byte key for 64 hex", () => {
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", OLD);
    expect(parseKey("ENCRYPTION_KEY_PREVIOUS")).toEqual(Buffer.from(OLD, "hex"));
  });

  it.each([
    ["too short", "abcd1234"],
    ["64 chars, not hex", "z".repeat(64)],
    ["trailing newline", `${OLD}\n`],
  ])("bad hex (%s) -> error names the var, never the value", (_label, bad) => {
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", bad);
    let err: Error | null = null;
    try {
      parseKey("ENCRYPTION_KEY_PREVIOUS");
    } catch (e) {
      err = e as Error;
    }
    expect(err).not.toBeNull();
    expect(err!.message).toContain("ENCRYPTION_KEY_PREVIOUS");
    expect(err!.message).not.toContain(bad.trim());
  });

  it("a bad ENCRYPTION_KEY fails encrypt() with the var named, not the value", () => {
    const bad = "q".repeat(64);
    vi.stubEnv("ENCRYPTION_KEY", bad);
    expect(() => encrypt("x")).toThrow(/ENCRYPTION_KEY/);
    try {
      encrypt("x");
    } catch (e) {
      expect((e as Error).message).not.toContain(bad);
    }
  });

  it("a bad PREVIOUS with a primary miss throws the primary's GCM error, not a config error", () => {
    const ct = encryptUnder(THIRD, "foreign");
    vi.stubEnv("ENCRYPTION_KEY", NEW);
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", "");
    const single = decryptError(ct);
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", "not-hex");
    const bad = decryptError(ct);
    expect(bad).not.toBeNull();
    expect(bad!.constructor).toBe(single!.constructor);
    expect(bad!.message).toBe(single!.message);
    expect(bad!.message).not.toContain("ENCRYPTION_KEY_PREVIOUS");
  });

  it("a bad PREVIOUS does not break rows the primary key reads", () => {
    vi.stubEnv("ENCRYPTION_KEY", NEW);
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", "");
    const ct = encrypt("primary-row");
    vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", "not-hex");
    expect(decrypt(ct)).toBe("primary-row");
  });
});

describe("a malformed ENCRYPTION_KEY_PREVIOUS is not silent", () => {
  /** A fresh lib/encrypt module, so its warn-once state starts empty. */
  async function freshEncrypt() {
    vi.resetModules();
    return import("@/lib/encrypt");
  }

  it("warns once, naming the var and never the value", async () => {
    const mod = await freshEncrypt();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const ct = encryptUnder(OLD, "old-token");
      vi.stubEnv("ENCRYPTION_KEY", NEW);
      vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", `${OLD}\n`); // a CLI paste with a trailing newline
      expect(() => mod.decrypt(ct)).toThrow();
      expect(() => mod.decrypt(ct)).toThrow();
      expect(warn).toHaveBeenCalledTimes(1);
      const msg = String(warn.mock.calls[0][0]);
      expect(msg).toContain("ENCRYPTION_KEY_PREVIOUS");
      expect(msg).not.toContain(OLD);
    } finally {
      warn.mockRestore();
    }
  });

  it("no warning when PREVIOUS is unset or valid", async () => {
    const mod = await freshEncrypt();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const ct = encryptUnder(OLD, "old-token");
      vi.stubEnv("ENCRYPTION_KEY", NEW);
      expect(() => mod.decrypt(ct)).toThrow();
      vi.stubEnv("ENCRYPTION_KEY_PREVIOUS", OLD);
      expect(mod.decrypt(ct)).toBe("old-token");
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
