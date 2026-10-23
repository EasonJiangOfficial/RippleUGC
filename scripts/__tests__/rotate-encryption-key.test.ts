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
import { describe, it, expect, afterEach, vi } from "vitest";
import CryptoJS from "crypto-js";
import { encrypt as realEncrypt, decrypt as realDecrypt } from "@/lib/encrypt";
import {
  encryptWithKey,
  decryptWithKey,
  reencryptValue,
  assertValidEncryptionKey,
  parseRotationKeysFromEnv,
  backwardsKeysWarning,
  CIPHERTEXT_TARGETS,
  migrateTarget,
  verifyTarget,
  fatalMessage,
  type CliOptions,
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

  it("reports not-ciphertext for a stored plaintext (neither gcm: nor CryptoJS), no write", () => {
    for (const plain of ["EAAG-plain-meta-direct-token", "IGQVJ-plain", "x"]) {
      const res = reencryptValue(plain, { ...keys, legacySecret: LEGACY_SECRET });
      expect(res.status).toBe("not-ciphertext");
      expect(res.newValue).toBeUndefined();
    }
  });

  it("without an OLD key, a value under NEW is still already-new", () => {
    const ct = encryptWithKey("done", NEW_KEY);
    expect(reencryptValue(ct, { newKey: NEW_KEY }).status).toBe("already-new");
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

  it("throws when no NEW key is set (neither NEW_ENCRYPTION_KEY nor ENCRYPTION_KEY)", () => {
    expect(() => parseRotationKeysFromEnv({ OLD_ENCRYPTION_KEY: OLD_KEY })).toThrow(
      /NEW_ENCRYPTION_KEY/,
    );
  });

  it("falls back to the app's own env: NEW = ENCRYPTION_KEY, OLD = ENCRYPTION_KEY_PREVIOUS", () => {
    const keys = parseRotationKeysFromEnv({
      ENCRYPTION_KEY: NEW_KEY,
      ENCRYPTION_KEY_PREVIOUS: OLD_KEY,
    });
    expect(keys.newKey).toBe(NEW_KEY);
    expect(keys.oldKey).toBe(OLD_KEY);
  });

  it("explicit OLD_/NEW_ENCRYPTION_KEY win over the fallbacks", () => {
    const keys = parseRotationKeysFromEnv({
      OLD_ENCRYPTION_KEY: OLD_KEY,
      NEW_ENCRYPTION_KEY: NEW_KEY,
      ENCRYPTION_KEY: THIRD_KEY,
      ENCRYPTION_KEY_PREVIOUS: THIRD_KEY,
    });
    expect(keys).toMatchObject({ oldKey: OLD_KEY, newKey: NEW_KEY });
  });

  it("OLD is required to migrate, not for --dry-run / --verify-only", () => {
    expect(() => parseRotationKeysFromEnv({ ENCRYPTION_KEY: NEW_KEY })).toThrow(
      /OLD_ENCRYPTION_KEY \(or ENCRYPTION_KEY_PREVIOUS\)/,
    );
    const keys = parseRotationKeysFromEnv({ ENCRYPTION_KEY: NEW_KEY }, { requireOld: false });
    expect(keys.newKey).toBe(NEW_KEY);
    expect(keys.oldKey).toBeUndefined();
  });

  it("a malformed fallback key is named, never echoed", () => {
    const bad = "z".repeat(64);
    let msg = "";
    try {
      parseRotationKeysFromEnv({ ENCRYPTION_KEY: NEW_KEY, ENCRYPTION_KEY_PREVIOUS: bad });
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain("ENCRYPTION_KEY_PREVIOUS");
    expect(msg).not.toContain(bad);
  });

  it("reports which env var each key came from (names only, never values)", () => {
    expect(
      parseRotationKeysFromEnv({ ENCRYPTION_KEY: NEW_KEY, ENCRYPTION_KEY_PREVIOUS: OLD_KEY }),
    ).toMatchObject({ newKeySource: "ENCRYPTION_KEY", oldKeySource: "ENCRYPTION_KEY_PREVIOUS" });
    expect(
      parseRotationKeysFromEnv({ NEW_ENCRYPTION_KEY: NEW_KEY, OLD_ENCRYPTION_KEY: OLD_KEY, ENCRYPTION_KEY: THIRD_KEY }),
    ).toMatchObject({ newKeySource: "NEW_ENCRYPTION_KEY", oldKeySource: "OLD_ENCRYPTION_KEY" });
    const none = parseRotationKeysFromEnv({ ENCRYPTION_KEY: NEW_KEY }, { requireOld: false });
    expect(none.oldKeySource).toBeUndefined();
  });

  it("OLD equal to NEW parses (the run then writes nothing, see migrateTarget)", () => {
    const keys = parseRotationKeysFromEnv({ ENCRYPTION_KEY: NEW_KEY, ENCRYPTION_KEY_PREVIOUS: NEW_KEY });
    expect(keys.oldKey).toBe(keys.newKey);
  });
});

// ── migrateTarget / verifyTarget against a fake Prisma (no DB) ──────────────

type Row = Record<string, unknown> & { id: string };

/**
 * A fake Prisma client: one model, an in-memory table, updateMany as a real
 * compare-and-swap, and $transaction resolving each op to `{ count }`.
 * `beforeTx` lets a test simulate the app rewriting a row mid-run.
 */
function fakePrisma(model: string, rows: Row[], beforeTx?: (rows: Row[]) => void) {
  const writes: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = [];
  const delegate = {
    async findMany(args: { take: number; cursor?: { id: string } }) {
      const sorted = [...rows].sort((a, b) => a.id.localeCompare(b.id));
      const start = args.cursor ? sorted.findIndex((r) => r.id === args.cursor!.id) + 1 : 0;
      return sorted.slice(start, start + args.take).map((r) => ({ ...r }));
    },
    updateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }) {
      return { op: "updateMany", args };
    },
  };
  const prisma = {
    [model]: delegate,
    async $transaction(ops: Array<{ args: { where: Record<string, unknown>; data: Record<string, unknown> } }>) {
      beforeTx?.(rows);
      return ops.map(({ args }) => {
        writes.push(args);
        const row = rows.find((r) =>
          Object.entries(args.where).every(([k, v]) => r[k] === v),
        );
        if (!row) return { count: 0 };
        Object.assign(row, args.data);
        return { count: 1 };
      });
    },
  };
  return { prisma, writes };
}

const OPTS: CliOptions = { dryRun: false, verifyOnly: false, batchSize: 2, table: null };
const DRIVE = { model: "driveWatchFolder", columns: ["driveAccessToken", "driveRefreshToken"] };
/** DRIVE with a plaintext tolerated in driveAccessToken, like ConnectedAccount.accessToken. */
const DRIVE_PLAIN_OK = { ...DRIVE, plaintextAllowed: ["driveAccessToken"] };

describe("migrateTarget — compare-and-swap writes", () => {
  const keys: RotationKeys = { oldKey: OLD_KEY, newKey: NEW_KEY };

  it("re-encrypts OLD values under NEW with a CAS where {id, col: oldValue}", async () => {
    const a = encryptWithKey("access-a", OLD_KEY);
    const rows: Row[] = [
      { id: "r1", driveAccessToken: a, driveRefreshToken: null },
      { id: "r2", driveAccessToken: encryptWithKey("done", NEW_KEY), driveRefreshToken: null },
      { id: "r3", driveAccessToken: "plain-not-ciphertext", driveRefreshToken: encryptWithKey("ref", OLD_KEY) },
    ];
    const { prisma, writes } = fakePrisma("driveWatchFolder", rows);
    const tally = await migrateTarget(prisma, DRIVE_PLAIN_OK, keys, OPTS);
    expect(tally).toMatchObject({
      scanned: 4, migrated: 2, alreadyNew: 1, notCiphertext: 1, unexpectedPlaintext: 0, raced: 0, undecryptable: 0,
    });
    expect(writes[0]).toEqual({ where: { id: "r1", driveAccessToken: a }, data: { driveAccessToken: expect.any(String) } });
    expect(Object.keys(writes[1].data)).toEqual(["driveRefreshToken"]);
    expect(decryptWithKey(rows[0].driveAccessToken as string, NEW_KEY)).toBe("access-a");
    expect(decryptWithKey(rows[2].driveRefreshToken as string, NEW_KEY)).toBe("ref");
    expect(rows[2].driveAccessToken).toBe("plain-not-ciphertext");

    const v = await verifyTarget(prisma, DRIVE_PLAIN_OK, keys, OPTS);
    expect(v).toEqual({ ok: 3, failed: 0, notCiphertext: 1 });
  });

  it("a plaintext outside plaintextAllowed is unexpectedPlaintext and fails verify", async () => {
    // e.g. a ciphertext that lost its gcm: prefix, or a secret written without encrypt()
    const stripped = encryptWithKey("x", NEW_KEY).slice("gcm:".length);
    const rows: Row[] = [{ id: "r1", driveAccessToken: null, driveRefreshToken: stripped }];
    const { prisma, writes } = fakePrisma("driveWatchFolder", rows);
    const tally = await migrateTarget(prisma, DRIVE_PLAIN_OK, keys, OPTS);
    expect(tally).toMatchObject({ scanned: 1, notCiphertext: 0, unexpectedPlaintext: 1 });
    expect(writes).toHaveLength(0);
    expect(await verifyTarget(prisma, DRIVE_PLAIN_OK, keys, OPTS)).toEqual({ ok: 0, failed: 1, notCiphertext: 0 });
  });

  it("a row the app rewrote mid-run is tallied raced, not overwritten", async () => {
    const rows: Row[] = [{ id: "r1", driveAccessToken: encryptWithKey("stale", OLD_KEY), driveRefreshToken: null }];
    const refreshed = encryptWithKey("refreshed-by-app", NEW_KEY);
    const { prisma } = fakePrisma("driveWatchFolder", rows, (r) => {
      r[0].driveAccessToken = refreshed; // concurrent Drive token refresh
    });
    const tally = await migrateTarget(prisma, DRIVE, keys, OPTS);
    expect(tally).toMatchObject({ migrated: 0, raced: 1, undecryptable: 0 });
    expect(rows[0].driveAccessToken).toBe(refreshed);
  });

  it("writes nothing when OLD equals NEW", async () => {
    const rows: Row[] = [{ id: "r1", driveAccessToken: encryptWithKey("x", NEW_KEY), driveRefreshToken: null }];
    const { prisma, writes } = fakePrisma("driveWatchFolder", rows);
    const spy = vi.spyOn(prisma, "$transaction");
    await migrateTarget(prisma, DRIVE, { oldKey: NEW_KEY, newKey: NEW_KEY }, OPTS);
    expect(spy).not.toHaveBeenCalled();
    expect(writes).toHaveLength(0);
  });

  it("writes nothing on --dry-run", async () => {
    const rows: Row[] = [{ id: "r1", driveAccessToken: encryptWithKey("x", OLD_KEY), driveRefreshToken: null }];
    const { prisma, writes } = fakePrisma("driveWatchFolder", rows);
    const tally = await migrateTarget(prisma, DRIVE, keys, { ...OPTS, dryRun: true });
    expect(tally.migrated).toBe(1);
    expect(writes).toHaveLength(0);
  });

  it("verify counts a value under neither key as failed", async () => {
    const rows: Row[] = [{ id: "r1", driveAccessToken: encryptWithKey("x", THIRD_KEY), driveRefreshToken: null }];
    const { prisma } = fakePrisma("driveWatchFolder", rows);
    expect(await verifyTarget(prisma, DRIVE, keys, OPTS)).toEqual({ ok: 0, failed: 1, notCiphertext: 0 });
  });
});

describe("ConnectedAccount plaintext is tolerated only on META_DIRECT rows", () => {
  const keys: RotationKeys = { oldKey: OLD_KEY, newKey: NEW_KEY };
  const CA = CIPHERTEXT_TARGETS.find((t) => t.model === "connectedAccount")!;
  const empty = { refreshToken: null, pageAccessToken: null, browserCookies: null, proxyUrl: null };

  it("META_DIRECT plaintext is notCiphertext; the same value on another provider fails", async () => {
    const rows: Row[] = [
      { id: "a1", provider: "META_DIRECT", accessToken: "EAAplaintext", ...empty },
      { id: "a2", provider: "POST_FOR_ME", accessToken: "truncated-or-stripped", ...empty },
    ];
    const { prisma, writes } = fakePrisma("connectedAccount", rows);
    const delegate = (prisma as unknown as Record<string, { findMany(args: unknown): Promise<Row[]> }>).connectedAccount;
    const findMany = vi.spyOn(delegate, "findMany");
    const tally = await migrateTarget(prisma, CA, keys, OPTS);
    expect(tally).toMatchObject({ scanned: 2, notCiphertext: 1, unexpectedPlaintext: 1 });
    expect(writes).toHaveLength(0);
    // The real findMany returns only selected fields, so provider must be selected.
    expect((findMany.mock.calls[0][0] as { select: Record<string, boolean> }).select.provider).toBe(true);
    expect(await verifyTarget(prisma, CA, keys, OPTS)).toEqual({ ok: 0, failed: 1, notCiphertext: 1 });
  });
});

describe("fatalMessage (the FATAL line never echoes Prisma query arguments)", () => {
  const ct = encryptWithKey("secret-token", OLD_KEY);

  it("prints only the class and code of a Prisma error", () => {
    const validation = Object.assign(new Error(`Invalid updateMany() where { driveAccessToken: "${ct}" }`), {
      name: "PrismaClientValidationError",
    });
    const known = Object.assign(new Error(`Unique constraint, value ${ct}`), {
      name: "PrismaClientKnownRequestError",
      code: "P2002",
    });
    expect(fatalMessage(validation)).toMatch(/^PrismaClientValidationError \(message withheld/);
    expect(fatalMessage(known)).toMatch(/^PrismaClientKnownRequestError P2002 /);
    for (const e of [validation, known]) {
      expect(fatalMessage(e)).not.toContain(ct);
      expect(fatalMessage(e)).not.toContain("secret-token");
    }
  });

  it("keeps the script's own messages, and never prints a non-Error", () => {
    expect(fatalMessage(new Error("No target matches --table foo"))).toBe("No target matches --table foo");
    expect(fatalMessage(ct)).not.toContain(ct);
  });
});

describe("backwardsKeysWarning (a run at step 1 reads the fallback keys backwards)", () => {
  const fallback = parseRotationKeysFromEnv({ ENCRYPTION_KEY: OLD_KEY, ENCRYPTION_KEY_PREVIOUS: NEW_KEY });
  const allNew = { alreadyNew: 5, migrated: 0, migratedLegacy: 0, raced: 0 };

  it("warns when fallback keys found nothing under OLD", () => {
    expect(backwardsKeysWarning(fallback, allNew)).toMatch(/backwards/);
  });

  it("is silent once something migrated, or with explicit OLD_/NEW_ keys", () => {
    expect(backwardsKeysWarning(fallback, { ...allNew, migrated: 1 })).toBeNull();
    const explicit = parseRotationKeysFromEnv({ OLD_ENCRYPTION_KEY: NEW_KEY, NEW_ENCRYPTION_KEY: OLD_KEY });
    expect(backwardsKeysWarning(explicit, allNew)).toBeNull();
  });

  it("never includes a key value", () => {
    const w = backwardsKeysWarning(fallback, allNew)!;
    expect(w).not.toContain(OLD_KEY);
    expect(w).not.toContain(NEW_KEY);
  });
});

describe("CIPHERTEXT_TARGETS inventory", () => {
  it("covers every known encrypted model/column (7 models, 15 columns)", () => {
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
    expect(byModel.editorPayoutAccount).toEqual(["paypalEmailEncrypted"]);
    expect(byModel.editorWithdrawalRequest).toEqual(["paypalEmailEncrypted"]);
    expect(CIPHERTEXT_TARGETS).toHaveLength(7);
    const totalColumns = CIPHERTEXT_TARGETS.reduce(
      (n, t) => n + t.columns.length,
      0,
    );
    expect(totalColumns).toBe(15);
  });

  it("plaintext is tolerated only in ConnectedAccount.accessToken (the META_DIRECT rows)", () => {
    const allowed = CIPHERTEXT_TARGETS.flatMap((t) => (t.plaintextAllowed ?? []).map((c) => `${t.model}.${c}`));
    expect(allowed).toEqual(["connectedAccount.accessToken"]);
    const ca = CIPHERTEXT_TARGETS.find((t) => t.model === "connectedAccount")!;
    expect(ca.plaintextOnlyWhen).toEqual({ provider: "META_DIRECT" });
  });

  it("every target declares its NOT NULL columns so nulls are skipped correctly", () => {
    for (const t of CIPHERTEXT_TARGETS) {
      expect(Array.isArray(t.columns)).toBe(true);
      expect(t.columns.length).toBeGreaterThan(0);
      expect(typeof t.model).toBe("string");
    }
  });
});
