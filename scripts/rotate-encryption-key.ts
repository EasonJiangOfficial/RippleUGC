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
 *         NEW_ENCRYPTION_KEY   64-hex — falls back to ENCRYPTION_KEY
 *         OLD_ENCRYPTION_KEY   64-hex — falls back to ENCRYPTION_KEY_PREVIOUS;
 *                                       required only to MIGRATE (not for
 *                                       --dry-run or --verify-only)
 *         NEXTAUTH_SECRET      (optional) — only needed if legacy CryptoJS
 *                                            ciphertext still exists
 *     So after the env swap (ENCRYPTION_KEY=NEW, ENCRYPTION_KEY_PREVIOUS=OLD)
 *     the app's own env is enough. OLD equal to NEW writes nothing.
 *   • It NEVER prints, logs, or returns a plaintext, a key, or a ciphertext.
 *     All progress output is COUNTS ONLY.
 *   • Idempotent + resumable: a value already decryptable under the NEW key is
 *     skipped, so a crashed run is safe to re-run — it resumes where it left off.
 *   • Each batch is committed in a single `prisma.$transaction`, and every
 *     column write is compare-and-swap (`updateMany where {id, col: oldValue}`).
 *     A row the app rewrote meanwhile (e.g. a Drive token refresh) matches 0
 *     rows and is tallied `raced`, not overwritten; the verify pass checks it.
 *   • A value that is neither `gcm:` nor CryptoJS (`U2FsdGVk…`) is tallied
 *     `not-ciphertext`. It is expected, and never fails the run, only in a
 *     target's `plaintextAllowed` columns and rows matching `plaintextOnlyWhen`
 *     (ConnectedAccount.accessToken on provider=META_DIRECT rows: 3 plaintext
 *     tokens on production). Anywhere else it is tallied
 *     `unexpectedPlaintext` and fails the run (and verify): a stripped prefix,
 *     a truncated value, or a secret written without encrypt().
 *   • The run logs which env var each key came from (names only). Run it after
 *     the env swap: before it, ENCRYPTION_KEY still holds OLD and the fallback
 *     keys are backwards (see `backwardsKeysWarning`).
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
  /** Absent in --dry-run / --verify-only when no OLD key is configured. */
  oldKey?: string;
  newKey: string;
  /** The env var names the keys came from (never values), for the run log. */
  oldKeySource?: string;
  newKeySource?: string;
  /** Raw NEXTAUTH_SECRET — only needed if legacy CryptoJS ciphertext exists. */
  legacySecret?: string;
}

export type ReencryptStatus =
  | "already-new" // decryptable under NEW → nothing to do (idempotent skip)
  | "migrated" // GCM under OLD → re-encrypted under NEW
  | "migrated-legacy" // legacy CryptoJS → re-encrypted as GCM under NEW
  | "legacy-no-secret" // legacy value seen but no NEXTAUTH_SECRET provided
  | "not-ciphertext" // neither gcm: nor CryptoJS — stored plaintext; counted, never fatal
  | "undecryptable"; // decryptable by neither OLD, NEW, nor legacy — a data problem

/** CryptoJS's base64 "Salted__" header: the only legacy ciphertext shape. */
const LEGACY_PREFIX = "U2FsdGVk";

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
    const underOld = keys.oldKey ? tryDecrypt(value, keys.oldKey) : null;
    if (underOld !== null) {
      return { status: "migrated", newValue: encryptWithKey(underOld, keys.newKey) };
    }
    return { status: "undecryptable" };
  }
  if (!value.startsWith(LEGACY_PREFIX)) return { status: "not-ciphertext" };
  // Legacy CryptoJS ciphertext (no gcm: prefix) — decryptable only via NEXTAUTH_SECRET.
  if (!keys.legacySecret) return { status: "legacy-no-secret" };
  const underLegacy = tryDecrypt(value, keys.newKey, keys.legacySecret);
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

/** The first of `names` that is set and non-blank in `env`, with its name. */
function firstSet(
  env: Record<string, string | undefined>,
  names: string[],
): { name: string; value: string } | null {
  for (const name of names) {
    const value = env[name];
    if (value !== undefined && value.trim() !== "") return { name, value };
  }
  return null;
}

/**
 * Read + validate the rotation keys from an env bag (process.env). Keys are
 * ONLY ever sourced from env — never argv.
 *   NEW = NEW_ENCRYPTION_KEY ?? ENCRYPTION_KEY            (always required)
 *   OLD = OLD_ENCRYPTION_KEY ?? ENCRYPTION_KEY_PREVIOUS   (required when `requireOld`)
 * OLD equal to NEW is allowed; the caller then writes nothing.
 */
export function parseRotationKeysFromEnv(
  env: Record<string, string | undefined>,
  { requireOld = true }: { requireOld?: boolean } = {},
): RotationKeys {
  const newKey = firstSet(env, ["NEW_ENCRYPTION_KEY", "ENCRYPTION_KEY"]);
  const oldKey = firstSet(env, ["OLD_ENCRYPTION_KEY", "ENCRYPTION_KEY_PREVIOUS"]);
  if (!newKey) {
    throw new Error("NEW_ENCRYPTION_KEY (or ENCRYPTION_KEY) is not set (env-only, never argv)");
  }
  assertValidEncryptionKey(newKey.value, newKey.name);
  if (oldKey) assertValidEncryptionKey(oldKey.value, oldKey.name);
  else if (requireOld) {
    throw new Error(
      "OLD_ENCRYPTION_KEY (or ENCRYPTION_KEY_PREVIOUS) is not set (env-only, never argv)",
    );
  }
  return {
    oldKey: oldKey?.value,
    newKey: newKey.value,
    oldKeySource: oldKey?.name,
    newKeySource: newKey.name,
    legacySecret: env.NEXTAUTH_SECRET || undefined,
  };
}

/**
 * A warning when the keys came from the app's env fallback and no value was
 * under OLD. That is either a re-run after a finished migration, or a run at
 * step 1 (ENCRYPTION_KEY=OLD, ENCRYPTION_KEY_PREVIOUS=NEW), where the fallback
 * reads the keys backwards and verify passes against the OLD key. The data
 * cannot tell the two apart, so the operator must. Null otherwise.
 */
export function backwardsKeysWarning(
  keys: RotationKeys,
  totals: Pick<Tally, "alreadyNew" | "migrated" | "migratedLegacy" | "raced">,
): string | null {
  if (keys.newKeySource !== "ENCRYPTION_KEY" || keys.oldKeySource !== "ENCRYPTION_KEY_PREVIOUS") return null;
  if (totals.migrated + totals.migratedLegacy + totals.raced > 0 || totals.alreadyNew === 0) return null;
  return (
    "WARNING: no value was under the OLD key (ENCRYPTION_KEY_PREVIOUS). If the env swap " +
    "(ENCRYPTION_KEY=NEW, ENCRYPTION_KEY_PREVIOUS=OLD) is not done yet, these keys are " +
    "backwards and verify checked the OLD key: do the swap, then run again. On a re-run " +
    "after a finished migration this is expected."
  );
}

// ─── Ciphertext inventory (every lib/encrypt.ts ciphertext column) ───────────

export interface CiphertextTarget {
  /** Prisma delegate name (camelCase model). */
  model: string;
  /** Encrypted `@db.Text` columns on that model. */
  columns: string[];
  /**
   * The NOT NULL columns among `columns`. Prisma rejects `{ not: null }` on a
   * required field ("Argument `not` is missing"), and a required column makes
   * every row worth scanning anyway, so such a target scans every row.
   */
  notNull?: string[];
  /** Columns where a stored plaintext (not ciphertext) is expected and not fatal. */
  plaintextAllowed?: string[];
  /** Narrows `plaintextAllowed` to rows whose fields equal these values. */
  plaintextOnlyWhen?: Record<string, string>;
}

/** True when a plaintext in `col` of `row` is expected (counted, not fatal). */
export function plaintextOk(target: CiphertextTarget, col: string, row: Record<string, unknown>): boolean {
  if (!target.plaintextAllowed?.includes(col)) return false;
  return Object.entries(target.plaintextOnlyWhen ?? {}).every(([k, v]) => row[k] === v);
}

/** The findMany select: id, every target column, and the `plaintextOnlyWhen` fields. */
function selectFor(target: CiphertextTarget): Record<string, boolean> {
  const select: Record<string, boolean> = { id: true };
  for (const col of [...target.columns, ...Object.keys(target.plaintextOnlyWhen ?? {})]) select[col] = true;
  return select;
}

/** Rows worth scanning: any target column non-null. */
export function scanWhere(target: CiphertextTarget): Record<string, unknown> {
  if (target.notNull?.length) return {};
  return { OR: target.columns.map((c) => ({ [c]: { not: null } })) };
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
    notNull: ["accessToken"],
    plaintextAllowed: ["accessToken"], // META_DIRECT stores 3 plaintext tokens
    plaintextOnlyWhen: { provider: "META_DIRECT" },
  },
  { model: "campaignMessaging", columns: ["botAccessToken", "slackBotToken"] },
  { model: "driveWatchFolder", columns: ["driveAccessToken", "driveRefreshToken"] },
  {
    model: "paymentIntegration",
    columns: ["paypalClientId", "paypalClientSecret", "wiseApiToken"],
  },
  { model: "creatorPayoutInfo", columns: ["details"], notNull: ["details"] },
  // Written by lib/editor/payout-account.ts, read by lib/editor/withdrawal-notify.ts.
  {
    model: "editorPayoutAccount",
    columns: ["paypalEmailEncrypted"],
    notNull: ["paypalEmailEncrypted"],
  },
  {
    model: "editorWithdrawalRequest", // a snapshot of the account's address
    columns: ["paypalEmailEncrypted"],
    notNull: ["paypalEmailEncrypted"],
  },
];

// ─── Runtime (DB) — lazily imports Prisma so tests never connect ─────────────

export interface Delegate {
  findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
  /** Compare-and-swap write; the transaction resolves it to `{ count }`. */
  updateMany(args: unknown): unknown;
}

export interface CliOptions {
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

export interface Tally {
  scanned: number;
  alreadyNew: number;
  migrated: number;
  migratedLegacy: number;
  legacyNoSecret: number;
  notCiphertext: number;
  /** A plaintext in a column outside `plaintextAllowed`. Fatal. */
  unexpectedPlaintext: number;
  /** CAS write matched 0 rows: the app rewrote the value first. Not an error. */
  raced: number;
  undecryptable: number;
}

function newTally(): Tally {
  return {
    scanned: 0,
    alreadyNew: 0,
    migrated: 0,
    migratedLegacy: 0,
    legacyNoSecret: 0,
    notCiphertext: 0,
    unexpectedPlaintext: 0,
    raced: 0,
    undecryptable: 0,
  };
}

export async function migrateTarget(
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
  // Same key on both sides: nothing to rotate, so never write (classify only).
  const write = !opts.dryRun && keys.oldKey !== keys.newKey;
  const select = selectFor(target);
  const where = scanWhere(target);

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
    const kinds: Array<"migrated" | "migratedLegacy"> = [];
    for (const row of rows) {
      const id = row.id as string;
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
          case "migrated-legacy": {
            const kind = res.status === "migrated" ? "migrated" : "migratedLegacy";
            tally[kind]++;
            if (write) {
              // CAS: only replace the exact value we decrypted.
              updates.push(
                delegate.updateMany({
                  where: { id, [col]: value },
                  data: { [col]: res.newValue! },
                }),
              );
              kinds.push(kind);
            }
            break;
          }
          case "legacy-no-secret":
            tally.legacyNoSecret++;
            break;
          case "not-ciphertext":
            if (plaintextOk(target, col, row)) tally.notCiphertext++;
            else tally.unexpectedPlaintext++;
            break;
          case "undecryptable":
            tally.undecryptable++;
            break;
        }
      }
    }

    if (updates.length > 0) {
      const results = (await tx.call(prisma, updates)) as Array<{ count?: number }>;
      results.forEach((r, i) => {
        if ((r?.count ?? 0) === 0) {
          tally[kinds[i]]--;
          tally.raced++;
        }
      });
    }

    cursorId = rows[rows.length - 1].id as string;
    log(
      `${target.model}: scanned=${tally.scanned} migrated=${tally.migrated} ` +
        `legacy=${tally.migratedLegacy} alreadyNew=${tally.alreadyNew} ` +
        `undecryptable=${tally.undecryptable} legacyNoSecret=${tally.legacyNoSecret} ` +
        `notCiphertext=${tally.notCiphertext} unexpectedPlaintext=${tally.unexpectedPlaintext} ` +
        `raced=${tally.raced}` +
        (write ? "" : " (no writes)"),
    );
    if (rows.length < opts.batchSize) break;
  }
  return tally;
}

/**
 * Final pass: assert every non-null target value decrypts under the NEW key.
 * A plaintext in a `plaintextAllowed` column is counted apart (notCiphertext);
 * anywhere else it is a failure.
 */
export async function verifyTarget(
  prisma: unknown,
  target: CiphertextTarget,
  keys: RotationKeys,
  opts: CliOptions,
): Promise<{ ok: number; failed: number; notCiphertext: number }> {
  const delegate = (prisma as Record<string, Delegate>)[target.model];
  const select = selectFor(target);
  const where = scanWhere(target);

  let ok = 0;
  let failed = 0;
  let notCiphertext = 0;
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
        if (!value.startsWith(GCM_PREFIX) && !value.startsWith(LEGACY_PREFIX)) {
          if (plaintextOk(target, col, row)) notCiphertext++;
          else failed++;
        } else if (tryDecrypt(value, keys.newKey) !== null) ok++;
        else failed++;
      }
    }
    cursorId = rows[rows.length - 1].id as string;
    if (rows.length < opts.batchSize) break;
  }
  log(`${target.model}: verify ok=${ok} failed=${failed} notCiphertext=${notCiphertext}`);
  return { ok, failed, notCiphertext };
}

async function main(): Promise<number> {
  const opts = parseCliOptions(process.argv.slice(2));
  const keys = parseRotationKeysFromEnv(process.env, {
    requireOld: !opts.dryRun && !opts.verifyOnly,
  });
  if (!opts.dryRun && !opts.verifyOnly && keys.oldKey === keys.newKey) {
    log("OLD key equals NEW key: nothing to rotate, running verify only (no writes)");
    opts.verifyOnly = true;
  }
  log(
    `mode=${opts.verifyOnly ? "verify-only" : opts.dryRun ? "dry-run" : "MIGRATE"} ` +
      `batchSize=${opts.batchSize} newKey=from ${keys.newKeySource} ` +
      `oldKey=${keys.oldKey ? `from ${keys.oldKeySource}` : "absent"} ` +
      `legacySecret=${keys.legacySecret ? "present" : "absent"}`,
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
        totals.notCiphertext += t.notCiphertext;
        totals.unexpectedPlaintext += t.unexpectedPlaintext;
        totals.raced += t.raced;
        totals.undecryptable += t.undecryptable;
      }
    }

    const warning = opts.verifyOnly ? null : backwardsKeysWarning(keys, totals);
    if (warning) log(warning);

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
      `notCiphertext=${totals.notCiphertext} unexpectedPlaintext=${totals.unexpectedPlaintext} ` +
      `raced=${totals.raced} ` +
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
  // notCiphertext (allowed columns) and raced are counted, never fatal (verify covers raced rows).
  const hardErrors =
    totals.undecryptable + totals.legacyNoSecret + totals.unexpectedPlaintext + verifyFailed;
  return hardErrors > 0 ? 1 : 0;
}

/**
 * The FATAL line for an error. A Prisma error's message can echo the query's
 * arguments, and a CAS write holds both the old and the new ciphertext, so for
 * those only the class name and error code are printed.
 */
export function fatalMessage(err: unknown): string {
  if (!(err instanceof Error)) return "non-Error value thrown (not printed)";
  const code = (err as { code?: unknown }).code;
  const isPrisma = err.name.startsWith("Prisma") || (typeof code === "string" && /^P\d{4}$/.test(code));
  if (!isPrisma) return err.message;
  return `${err.name}${typeof code === "string" ? ` ${code}` : ""} (message withheld: it can echo query arguments)`;
}

// ─── Direct-run guard (mode-agnostic; false under vitest so tests are pure) ───
const invokedDirectly =
  !!process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) {
  main()
    .then((code) => process.exit(code))
    .catch((err: unknown) => {
      process.stderr.write(`[rotate-encryption-key] FATAL: ${fatalMessage(err)}\n`);
      process.exit(1);
    });
}
