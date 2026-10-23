/**
 * Copy production USER ROWS into the LOCAL V2 database, so the owner can sign
 * in as their real accounts while testing V2.
 *
 * ─── WHY THIS IS SAFE ──────────────────────────────────────────────────────
 * Production is opened READ-ONLY: this issues SELECTs against it and nothing
 * else. Every write goes to the LOCAL database, and the script refuses to start
 * unless the write target is localhost AND the read source is not.
 *
 * ─── WHAT IT DELIBERATELY DOES NOT COPY ────────────────────────────────────
 * The `User` table ONLY. Not `ConnectedAccount`, not OAuth tokens, not Stripe
 * secrets. A local worker holding real platform tokens could post to real
 * social accounts, and no amount of test convenience is worth that.
 *
 * ─── PASSWORDS ─────────────────────────────────────────────────────────────
 * `passwordHash` copies as-is, so an account with a real password keeps it.
 * Most production accounts are Google-only and carry no password, so they could
 * never be used locally at all; for THOSE ONLY, a local-only password is set
 * (LOCAL_PASSWORD, default "ripple123"). That hash is written to the local
 * database and never travels back.
 *
 * ─── SCHEMA DRIFT ──────────────────────────────────────────────────────────
 * V2 and production have different User columns. Rather than assume, this
 * intersects `information_schema.columns` on both sides and copies only the
 * columns present in BOTH. Local-only columns keep their schema defaults.
 *
 * Run from this worktree:
 *   node --import tsx scripts/pull-prod-users-local.mts
 *
 * Options (env):
 *   ONLY=a@b.com,c@d.com   copy just these emails (default: all)
 *   LOCAL_PASSWORD=xyz     password for the password-less accounts
 */
import { PrismaClient } from "@prisma/client";
import { readFileSync } from "node:fs";
import bcrypt from "bcryptjs";

function envFrom(file: string, key: string): string | null {
  const m = readFileSync(file, "utf8").match(
    new RegExp(`^${key}=["']?([^"'\\n]+)["']?$`, "m"),
  );
  return m ? m[1]! : null;
}

const PROD_URL =
  process.env.PROD_DATABASE_URL ??
  (() => {
    for (const f of [".env.local.prod-backup", "../../.env.local"]) {
      try {
        const v = envFrom(f, "DATABASE_URL");
        if (v && !/localhost|127\.0\.0\.1/.test(v)) return v;
      } catch {
        /* try the next candidate */
      }
    }
    return null;
  })();
const LOCAL_URL = envFrom(".env.local", "DATABASE_URL");
const LOCAL_PASSWORD = process.env.LOCAL_PASSWORD ?? "ripple123";

if (!LOCAL_URL) throw new Error("No DATABASE_URL in .env.local");
if (!PROD_URL) {
  console.error(
    "No production connection string found.\n" +
      "Pass one explicitly:  PROD_DATABASE_URL='postgresql://…' node --import tsx scripts/pull-prod-users-local.mts",
  );
  process.exit(1);
}

// The whole safety story, in two guards.
if (!/localhost|127\.0\.0\.1/.test(LOCAL_URL)) {
  console.error("REFUSING: write target is not local ->", LOCAL_URL.slice(0, 40));
  process.exit(1);
}
if (/localhost|127\.0\.0\.1/.test(PROD_URL)) {
  console.error("REFUSING: read source looks local, not production.");
  process.exit(1);
}

const prod = new PrismaClient({ datasources: { db: { url: PROD_URL } } });
const local = new PrismaClient({ datasources: { db: { url: LOCAL_URL } } });

const columnsOf = async (c: PrismaClient): Promise<Set<string>> => {
  const rows = await c.$queryRawUnsafe<{ column_name: string }[]>(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema='public' AND table_name='User'`,
  );
  return new Set(rows.map((r) => r.column_name));
};

/** Local column -> udt name, for the columns Postgres will not cast implicitly. */
const enumTypesOf = async (c: PrismaClient): Promise<Map<string, string>> => {
  const rows = await c.$queryRawUnsafe<{ column_name: string; udt_name: string }[]>(
    `SELECT column_name, udt_name FROM information_schema.columns
     WHERE table_schema='public' AND table_name='User' AND data_type='USER-DEFINED'`,
  );
  return new Map(rows.map((r) => [r.column_name, r.udt_name]));
};

const prodCols = await columnsOf(prod);
const localCols = await columnsOf(local);
const shared = [...prodCols].filter((c) => localCols.has(c)).sort();
// Enum columns arrive from the raw SELECT as plain text. Postgres will not
// implicitly cast text into a USER-DEFINED type, so each placeholder for one
// needs an explicit ::<enum> or the INSERT fails with 42804.
const localEnums = await enumTypesOf(local);

console.log(
  `columns: production ${prodCols.size}, local ${localCols.size}, copying ${shared.length} shared`,
);
const prodOnly = [...prodCols].filter((c) => !localCols.has(c));
if (prodOnly.length) console.log("  production-only (skipped):", prodOnly.join(", "));

const only = process.env.ONLY?.split(",").map((s) => s.trim()).filter(Boolean);
const quoted = shared.map((c) => `"${c}"`).join(", ");
const users = await prod.$queryRawUnsafe<Record<string, unknown>[]>(
  `SELECT ${quoted} FROM "User" ${only?.length ? "WHERE email = ANY($1::text[])" : ""} ORDER BY "createdAt"`,
  ...(only?.length ? [only] : []),
);
console.log(`read ${users.length} production users (read-only)`);

// `brandId` is a self-reference: a BRAND seat points at its org, another User
// row. Insert everything with it NULL, then link in a second pass, so row
// ordering can never violate the constraint.
// ⚠️ THE COLLISION IS ON EMAIL, NOT ID.
//
// This local database was seeded with hand-made accounts under the owner's real
// addresses, so those rows carry the SAME email as production under a DIFFERENT
// cuid. `ON CONFLICT ("id")` never sees them, and the insert dies on the email
// unique index instead (23505). Production is the source of truth for an account
// that exists in both, so the local stand-in is removed first — id and all — and
// the production row lands whole. Local-only seeds (max@ripple.local and
// friends) are untouched, because no production row claims their address.
const incomingEmails = users
  .map((u) => (u.email == null ? null : String(u.email)))
  .filter((e): e is string => Boolean(e));
const incomingIds = users.map((u) => String(u.id));
const displaced = await local.$queryRawUnsafe<{ id: string; email: string }[]>(
  `SELECT id, email FROM "User"
   WHERE email = ANY($1::text[]) AND NOT (id = ANY($2::text[]))`,
  incomingEmails,
  incomingIds,
);
for (const d of displaced) {
  await local.$executeRawUnsafe(`DELETE FROM "User" WHERE id = $1`, d.id);
}
if (displaced.length) {
  console.log(
    `replaced ${displaced.length} seeded stand-in(s) with the real row: ` +
      displaced.map((d) => d.email).join(", "),
  );
}

const brandLinks: Array<{ id: string; brandId: string }> = [];
let written = 0;
let passworded = 0;

for (const u of users) {
  const row: Record<string, unknown> = { ...u };
  if (row.brandId) {
    brandLinks.push({ id: String(row.id), brandId: String(row.brandId) });
    row.brandId = null;
  }
  if (!row.passwordHash) {
    row.passwordHash = await bcrypt.hash(LOCAL_PASSWORD, 10);
    passworded++;
  }

  const keys = Object.keys(row);
  const placeholders = keys
    .map((k, i) => {
      const udt = localEnums.get(k);
      return udt ? `$${i + 1}::"${udt}"` : `$${i + 1}`;
    })
    .join(", ");
  const updates = keys
    .filter((k) => k !== "id")
    .map((k) => `"${k}" = EXCLUDED."${k}"`)
    .join(", ");
  await local.$executeRawUnsafe(
    `INSERT INTO "User" (${keys.map((k) => `"${k}"`).join(", ")})
     VALUES (${placeholders})
     ON CONFLICT ("id") DO UPDATE SET ${updates}`,
    ...keys.map((k) => row[k]),
  );
  written++;
}

for (const l of brandLinks) {
  await local.$executeRawUnsafe(
    `UPDATE "User" SET "brandId" = $1 WHERE "id" = $2
     AND EXISTS (SELECT 1 FROM "User" WHERE "id" = $1)`,
    l.brandId,
    l.id,
  );
}

const summary = await local.$queryRawUnsafe<{ plan: string; n: number }[]>(
  `SELECT plan::text AS plan, COUNT(*)::int AS n FROM "User" GROUP BY 1 ORDER BY 2 DESC`,
);
console.log(`\nwrote ${written} users to the LOCAL database`);
console.log(`  ${passworded} had no password (Google-only) -> local password "${LOCAL_PASSWORD}"`);
console.log(`  ${written - passworded} kept their real production password`);
console.log(`  relinked ${brandLinks.length} brand seats`);
console.table(summary);
console.log("\nNo ConnectedAccount, OAuth token or Stripe secret was copied.");

await prod.$disconnect();
await local.$disconnect();
