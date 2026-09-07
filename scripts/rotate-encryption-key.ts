/**
 * rotate-encryption-key.ts — resumable, transactional re-encryption migration
 * for rotating the app's AES-256-GCM `ENCRYPTION_KEY`.
 *
 * WHAT IT DOES
 * ────────────
 * Walks every table/column that stores `lib/encrypt.ts` ciphertext, decrypts
 * each value with the OLD key (or, for pre-GCM legacy CryptoJS values, with
 * `NEXTAUTH_SECRET`), re-encrypts it under the NEW key as `gcm:` ciphertext, and
 * writes it back in batched transactions. Running it therefore ALSO converts any
 * surviving legacy CryptoJS ciphertext to GCM — which is what makes a subsequent
 * `NEXTAUTH_SECRET` rotation safe (nothing left depends on the legacy decrypt
 * path). See docs/security/SECRET-ROTATION-2026-07-22.md.
 *
 * SAFETY / VALUES-BLIND CONTRACT
 * ──────────────────────────────
 *   • Keys come from ENV ONLY — never argv (argv leaks into `ps`):
 *         OLD_ENCRYPTION_KEY   64-hex  (32 bytes) — the key currently in prod
 *         NEW_ENCRYPTION_KEY   64-hex  (32 bytes) — the freshly generated key
 *         NEXTAUTH_SECRET      (optional) — only needed if legacy CryptoJS
 *                                            ciphertext still exists
 *   • It NEVER prints, logs, or returns a plaintext, a key, or a ciphertext.
 *     All progress output is COUNTS ONLY.
 *   • Idempotent + resumable: a value already decryptable under the NEW key is
 *     skipped, so a crashed run is safe to re-run — it resumes where it left off.
 *   • Each batch is committed in a single `prisma.$transaction`.
 *
 * USAGE (mirrors the repo's other scripts — run via tsx with .env.local)
 * ─────────────────────────────────────────────────────────────────────
 *   # DRY RUN FIRST — counts + verifies decryptability, writes NOTHING.
 *   # Also reports how many LEGACY (non-gcm) rows exist → gates NEXTAUTH_SECRET rotation.
 *   OLD_ENCRYPTION_KEY=… NEW_ENCRYPTION_KEY=… \
 *     npx dotenv -e .env.local -- npx tsx scripts/rotate-encryption-key.ts --dry-run
 *
 *   # REAL MIGRATION (after dry-run looks right):
 *   OLD_ENCRYPTION_KEY=… NEW_ENCRYPTION_KEY=… \
 *     npx dotenv -e .env.local -- npx tsx scripts/rotate-encryption-key.ts
 *
 *   # Optional flags (NON-secret; safe on argv):
 *   --dry-run            classify + count only; no writes
 *   --batch-size N       rows per transaction (default 200)
 *   --table MODEL        restrict to one model (e.g. connectedAccount)
 *   --verify-only        skip migration; just verify every row decrypts under NEW
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import CryptoJS from "crypto-js";

const GCM_PREFIX = "gcm:";

// ─── Pure crypto core (explicit keys; reads NO process.env) ──────────────────

/** 32-byte key from a 64-hex string. Throws (without echoing the value) if invalid. */
function keyBuffer(keyHex: string): Buffer {
  assertValidEncryptionKey(keyHex, "key");
  return Buffer.from(keyHex, "hex");
}

/**
 * AES-256-GCM encrypt under an explicit key. Byte-for-byte compatible with
 * lib/encrypt.ts `encrypt()` — random 12-byte IV, 16-byte tag,
 * format `gcm:<iv-hex>:<authTag-hex>:<ciphertext-hex>`.
 */
export function encryptWithKey(plaintext: string, keyHex: string): string {
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new Error("encryptWithKey: plaintext must be a non-empty string");
  }
  const key = keyBuffer(keyHex);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return `${GCM_PREFIX}${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

/**
 * Decrypt a value. `gcm:` ciphertext is decrypted with `keyHex`; anything else
 * is treated as a legacy CryptoJS ciphertext and decrypted with `legacySecret`
 * (raw `NEXTAUTH_SECRET`) — mirroring lib/encrypt.ts `decrypt()` exactly.
 * Throws on failure (wrong key → GCM auth-tag error; wrong legacy secret →
 * empty result).
 */
export function decryptWithKey(
  ciphertext: string,
  keyHex: string,
  legacySecret?: string,
): string {
  if (typeof ciphertext !== "string" || ciphertext.length === 0) {
    throw new Error("decryptWithKey: ciphertext must be a non-empty string");
  }
  if (ciphertext.startsWith(GCM_PREFIX)) {
    const key = keyBuffer(keyHex);
    const parts = ciphertext.slice(GCM_PREFIX.length).split(":");
    if (parts.length !== 3) throw new Error("Invalid GCM ciphertext format");
    const iv = Buffer.from(parts[0], "hex");
    const authTag = Buffer.from(parts[1], "hex");
    const encrypted = Buffer.from(parts[2], "hex");
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString(
      "utf8",
    );
  }
  // Legacy CryptoJS format (base64 "U2FsdGVk…"). Uses NEXTAUTH_SECRET.
  if (!legacySecret) {
    throw new Error("Legacy ciphertext requires a legacy secret to decrypt");
  }
  const bytes = CryptoJS.AES.decrypt(ciphertext, legacySecret);
  const result = bytes.toString(CryptoJS.enc.Utf8);
  if (!result) throw new Error("Legacy decrypt failed — empty result");
  return result;
}

/** Best-effort decrypt: returns the plaintext, or `null` if it cannot decrypt. */
function tryDecrypt(
  ciphertext: string,
  keyHex: string,
  legacySecret?: string,
): string | null {
  try {
    return decryptWithKey(ciphertext, keyHex, legacySecret);
  } catch {
    return null;
  }
}

// ─── Migration decision (pure) ───────────────────────────────────────────────

export interface RotationKeys {
  oldKey: string;
  newKey: string;
  /** Raw NEXTAUTH_SECRET — only needed if legacy CryptoJS ciphertext exists. */
  legacySecret?: string;
}

export type ReencryptStatus =
  | "already-new" // decryptable under NEW → nothing to do (idempotent skip)
  | "migrated" // GCM under OLD → re-encrypted under NEW
  | "migrated-legacy" // legacy CryptoJS → re-encrypted as GCM under NEW
  | "legacy-no-secret" // legacy value seen but no NEXTAUTH_SECRET provided
  | "undecryptable"; // decryptable by neither OLD, NEW, nor legacy — a data problem

export interface ReencryptResult {
  status: ReencryptStatus;
  /** New ciphertext to write back. Present ONLY for migrated / migrated-legacy. */
  newValue?: string;
}

/**
 * Decide what to do with ONE ciphertext value. Never returns the plaintext.
 *
 * Order matters for idempotency: try NEW first (skip already-migrated rows), then
 * OLD (GCM), then legacy. GCM's auth tag guarantees a wrong-key decrypt THROWS,
 * so classification is unambiguous.
 */
export function reencryptValue(
  value: string,
  keys: RotationKeys,
): ReencryptResult {
  if (value.startsWith(GCM_PREFIX)) {
    if (tryDecrypt(value, keys.newKey) !== null) return { status: "already-new" };
    const underOld = tryDecrypt(value, keys.oldKey);
    if (underOld !== null) {
      return { status: "migrated", newValue: encryptWithKey(underOld, keys.newKey) };
    }
    return { status: "undecryptable" };
  }
  // Legacy CryptoJS ciphertext (no gcm: prefix) — decryptable only via NEXTAUTH_SECRET.
  if (!keys.legacySecret) return { status: "legacy-no-secret" };
  const underLegacy = tryDecrypt(value, keys.oldKey, keys.legacySecret);
  if (underLegacy !== null) {
    return {
      status: "migrated-legacy",
      newValue: encryptWithKey(underLegacy, keys.newKey),
    };
  }
  return { status: "undecryptable" };
}

// ─── Key parsing / validation ────────────────────────────────────────────────

/** Validate a 64-hex (32-byte) key WITHOUT echoing its value in any error. */
export function assertValidEncryptionKey(keyHex: string, label: string): void {
  if (typeof keyHex !== "string" || keyHex.length !== 64 || !/^[0-9a-fA-F]{64}$/.test(keyHex)) {
    throw new Error(
      `${label} must be a 64-character hex string (32 bytes). ` +
        `Got ${typeof keyHex === "string" ? `${keyHex.length} chars` : typeof keyHex}.`,
    );
  }
}

/**
 * Read + validate the rotation keys from an env bag (process.env). Keys are
 * ONLY ever sourced from env — never argv. Refuses to run when OLD === NEW.
 */
export function parseRotationKeysFromEnv(
  env: NodeJS.ProcessEnv,
): RotationKeys {
  const oldKey = env.OLD_ENCRYPTION_KEY;
  const newKey = env.NEW_ENCRYPTION_KEY;
  if (!oldKey) throw new Error("OLD_ENCRYPTION_KEY is not set (env-only, never argv)");
  if (!newKey) throw new Error("NEW_ENCRYPTION_KEY is not set (env-only, never argv)");
  assertValidEncryptionKey(oldKey, "OLD_ENCRYPTION_KEY");
  assertValidEncryptionKey(newKey, "NEW_ENCRYPTION_KEY");
  if (oldKey === newKey) {
    throw new Error("OLD_ENCRYPTION_KEY and NEW_ENCRYPTION_KEY must differ — nothing to rotate");
  }
  return {
    oldKey,
    newKey,
    legacySecret: env.NEXTAUTH_SECRET || undefined,
  };
}

// ─── Ciphertext inventory (every lib/encrypt.ts ciphertext column) ───────────

export interface CiphertextTarget {
  /** Prisma delegate name (camelCase model). */
  model: string;
  /** Encrypted `@db.Text` columns on that model. */
  columns: string[];
}

/**
 * Every column that stores lib/encrypt.ts ciphertext, verified against
 * prisma/schema.prisma. Keep in sync when a new encrypted column is added.
 */
export const CIPHERTEXT_TARGETS: CiphertextTarget[] = [
  {
    model: "connectedAccount",
    columns: [
      "accessToken", // empty string is a valid stored state (partner handles)
      "refreshToken",
      "pageAccessToken",
      "browserCookies",
      "proxyUrl",
    ],
  },
  { model: "campaignMessaging", columns: ["botAccessToken", "slackBotToken"] },
  { model: "driveWatchFolder", columns: ["driveAccessToken", "driveRefreshToken"] },
  {
    model: "paymentIntegration",
    columns: ["paypalClientId", "paypalClientSecret", "wiseApiToken"],
  },
  { model: "creatorPayoutInfo", columns: ["details"] }, // NOT NULL
];

// ─── Runtime (DB) — lazily imports Prisma so tests never connect ─────────────

interface Delegate {
  findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
  update(args: unknown): unknown;
}

interface CliOptions {
  dryRun: boolean;
  verifyOnly: boolean;
  batchSize: number;
  table: string | null;
}

function parseCliOptions(argv: string[]): CliOptions {
  const opts: CliOptions = {
    dryRun: argv.includes("--dry-run"),
    verifyOnly: argv.includes("--verify-only"),
    batchSize: 200,
    table: null,
  };
  const bsIdx = argv.indexOf("--batch-size");
  if (bsIdx !== -1 && argv[bsIdx + 1]) {
    const n = Number.parseInt(argv[bsIdx + 1], 10);
    if (Number.isFinite(n) && n > 0) opts.batchSize = n;
  }
  const tIdx = argv.indexOf("--table");
  if (tIdx !== -1 && argv[tIdx + 1]) opts.table = argv[tIdx + 1];
  return opts;
}

/** COUNT-ONLY logger (never receives a value). */
function log(line: string): void {
  process.stderr.write(`[rotate-encryption-key] ${line}\n`);
}

interface Tally {
  scanned: number;
  alreadyNew: number;
  migrated: number;
  migratedLegacy: number;
  legacyNoSecret: number;
  undecryptable: number;
}

function newTally(): Tally {
  return {
    scanned: 0,
    alreadyNew: 0,
    migrated: 0,
    migratedLegacy: 0,
    legacyNoSecret: 0,
    undecryptable: 0,
  };
}

async function migrateTarget(
  prisma: unknown,
  target: CiphertextTarget,
  keys: RotationKeys,
  opts: CliOptions,
): Promise<Tally> {
  const delegate = (prisma as Record<string, Delegate>)[target.model];
  if (!delegate) throw new Error(`Unknown Prisma model: ${target.model}`);
  const tx = (prisma as { $transaction(ops: unknown[]): Promise<unknown[]> })
    .$transaction;

  const tally = newTally();
  const select: Record<string, boolean> = { id: true };
  for (const col of target.columns) select[col] = true;
  // Only rows where at least one target column is non-null.
  const where = { OR: target.columns.map((c) => ({ [c]: { not: null } })) };

  let cursorId: string | null = null;
  for (;;) {
    const rows = await delegate.findMany({
      where,
      select,
      orderBy: { id: "asc" },
      take: opts.batchSize,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
    });
    if (rows.length === 0) break;

    const updates: unknown[] = [];
    for (const row of rows) {
      const id = row.id as string;
      const data: Record<string, string> = {};
      for (const col of target.columns) {
        const value = row[col];
        if (value == null || typeof value !== "string" || value.length === 0) continue;
        tally.scanned++;
        const res = reencryptValue(value, keys);
        switch (res.status) {
          case "already-new":
            tally.alreadyNew++;
            break;
          case "migrated":
            tally.migrated++;
            data[col] = res.newValue!;
            break;
          case "migrated-legacy":
            tally.migratedLegacy++;
            data[col] = res.newValue!;
            break;
          case "legacy-no-secret":
            tally.legacyNoSecret++;
            break;
          case "undecryptable":
            tally.undecryptable++;
            break;
        }
      }
      if (!opts.dryRun && Object.keys(data).length > 0) {
        updates.push(delegate.update({ where: { id }, data }));
      }
    }

    if (updates.length > 0) await tx.call(prisma, updates);

    cursorId = rows[rows.length - 1].id as string;
    log(
      `${target.model}: scanned=${tally.scanned} migrated=${tally.migrated} ` +
        `legacy=${tally.migratedLegacy} alreadyNew=${tally.alreadyNew} ` +
        `undecryptable=${tally.undecryptable} legacyNoSecret=${tally.legacyNoSecret}` +
        (opts.dryRun ? " (dry-run: no writes)" : ""),
    );
    if (rows.length < opts.batchSize) break;
  }
  return tally;
}

/** Final pass: assert every non-null target value decrypts under the NEW key. */
async function verifyTarget(
  prisma: unknown,
  target: CiphertextTarget,
  keys: RotationKeys,
  opts: CliOptions,
): Promise<{ ok: number; failed: number }> {
  const delegate = (prisma as Record<string, Delegate>)[target.model];
  const select: Record<string, boolean> = { id: true };
  for (const col of target.columns) select[col] = true;
  const where = { OR: target.columns.map((c) => ({ [c]: { not: null } })) };

  let ok = 0;
  let failed = 0;
  let cursorId: string | null = null;
  for (;;) {
    const rows = await delegate.findMany({
      where,
      select,
      orderBy: { id: "asc" },
      take: opts.batchSize,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
    });
    if (rows.length === 0) break;
    for (const row of rows) {
      for (const col of target.columns) {
        const value = row[col];
        if (value == null || typeof value !== "string" || value.length === 0) continue;
        if (tryDecrypt(value, keys.newKey) !== null) ok++;
        else failed++;
      }
    }
    cursorId = rows[rows.length - 1].id as string;
    if (rows.length < opts.batchSize) break;
  }
  log(`${target.model}: verify ok=${ok} failed=${failed}`);
  return { ok, failed };
}

async function main(): Promise<number> {
  const opts = parseCliOptions(process.argv.slice(2));
  const keys = parseRotationKeysFromEnv(process.env);
  log(
    `mode=${opts.verifyOnly ? "verify-only" : opts.dryRun ? "dry-run" : "MIGRATE"} ` +
      `batchSize=${opts.batchSize} legacySecret=${keys.legacySecret ? "present" : "absent"}`,
  );

  const { prisma } = (await import("@/lib/prisma")) as {
    prisma: { $disconnect(): Promise<void> };
  };

  const targets = opts.table
    ? CIPHERTEXT_TARGETS.filter((t) => t.model === opts.table)
    : CIPHERTEXT_TARGETS;
  if (targets.length === 0) throw new Error(`No target matches --table ${opts.table}`);

  const totals = newTally();
  let verifyFailed = 0;

  try {
    if (!opts.verifyOnly) {
      for (const target of targets) {
        const t = await migrateTarget(prisma, target, keys, opts);
        totals.scanned += t.scanned;
        totals.alreadyNew += t.alreadyNew;
        totals.migrated += t.migrated;
        totals.migratedLegacy += t.migratedLegacy;
        totals.legacyNoSecret += t.legacyNoSecret;
        totals.undecryptable += t.undecryptable;
      }
    }

    // Verification pass — always after a real migration; also on --verify-only.
    if (!opts.dryRun) {
      for (const target of targets) {
        const v = await verifyTarget(prisma, target, keys, opts);
        verifyFailed += v.failed;
      }
    }
  } finally {
    await prisma.$disconnect();
  }

  log(
    `DONE totals: scanned=${totals.scanned} migrated=${totals.migrated} ` +
      `legacy=${totals.migratedLegacy} alreadyNew=${totals.alreadyNew} ` +
      `undecryptable=${totals.undecryptable} legacyNoSecret=${totals.legacyNoSecret} ` +
      `verifyFailed=${verifyFailed}`,
  );
  if (opts.dryRun) {
    log(
      `dry-run summary: legacy (non-gcm) values still present = ` +
        `${totals.migratedLegacy + totals.legacyNoSecret}. ` +
        `NEXTAUTH_SECRET rotation is only safe once this reaches 0.`,
    );
  }

  // Non-zero exit if anything could not be migrated/verified so the operator notices.
  const hardErrors =
    totals.undecryptable + totals.legacyNoSecret + verifyFailed;
  return hardErrors > 0 ? 1 : 0;
}

// ─── Direct-run guard (mode-agnostic; false under vitest so tests are pure) ───
const invokedDirectly =
  !!process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) {
  main()
    .then((code) => process.exit(code))
    .catch((err: unknown) => {
      // Message only — never a value. Callers should not put secrets in messages.
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[rotate-encryption-key] FATAL: ${msg}\n`);
      process.exit(1);
    });
}
