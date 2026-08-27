/**
 * Mirror PRODUCTION DATA into the LOCAL V2 database, so the owner can test V2
 * against their real content instead of an empty shell.
 *
 * ─── WHY NOT JUST POINT .env.local AT PRODUCTION ───────────────────────────
 * Because then every local write IS a production write. `next dev` mutates on
 * navigation, the worker publishes, and a stray click reaches real creators.
 * V2 also has a DIFFERENT SCHEMA — pointing it at production and letting Prisma
 * reconcile would try to migrate the live database. This copies instead.
 *
 * ─── WHY NOT pg_dump | psql ────────────────────────────────────────────────
 * Schema drift. Production's `User` has 96 columns, local has 101, 95 shared.
 * A raw restore fails on the first mismatched table and leaves a half-loaded
 * database. This intersects `information_schema` per table and copies only the
 * columns that exist on BOTH sides, so drift is handled by construction.
 *
 * ─── SAFETY ────────────────────────────────────────────────────────────────
 *  · Production is opened READ-ONLY — SELECTs only, no write of any kind.
 *  · Refuses to start unless the WRITE target is localhost and the READ source
 *    is not.
 *  · CREDENTIALS ARE BLANKED ON THE WAY IN (see `SECRET_COLUMNS`). A local
 *    worker holding real OAuth tokens could post to real social accounts, so
 *    the rows arrive present-but-inert: the account shows in the UI, and
 *    `hasApiRail` is false so nothing can publish through it.
 *
 * ─── ORDER ─────────────────────────────────────────────────────────────────
 * Tables are topologically sorted by their real foreign keys, read from
 * `information_schema`, so parents land before children. A row whose parent is
 * missing (because its table was skipped, or it referenced something filtered
 * out) is skipped rather than aborting the run — reported at the end.
 *
 * Run:
 *   PROD_DATABASE_URL='postgresql://…' node --import tsx scripts/pull-prod-data-local.mts
 *
 * Options (env):
 *   TABLES=Campaign,ScheduledPost   copy only these (default: every shared table)
 *   SKIP=TrendVideo,Niche           exclude these
 *   LOCAL_PASSWORD=xyz              password for password-less User rows
 */
import { PrismaClient } from "@prisma/client";
import { readFileSync } from "node:fs";
import bcrypt from "bcryptjs";

function envFrom(file: string, key: string): string | null {
  try {
    const m = readFileSync(file, "utf8").match(
      new RegExp(`^${key}=["']?([^"'\\n]+)["']?$`, "m"),
    );
    return m ? m[1]! : null;
  } catch {
    return null;
  }
}

const PROD_URL = process.env.PROD_DATABASE_URL ?? null;
const LOCAL_URL = envFrom(".env.local", "DATABASE_URL");
const LOCAL_PASSWORD = process.env.LOCAL_PASSWORD ?? "ripple123";

if (!LOCAL_URL) throw new Error("No DATABASE_URL in .env.local");
if (!PROD_URL) {
  console.error(
    "Pass the production connection string explicitly:\n" +
      "  PROD_DATABASE_URL='postgresql://…' node --import tsx scripts/pull-prod-data-local.mts",
  );
  process.exit(1);
}
if (!/localhost|127\.0\.0\.1/.test(LOCAL_URL)) {
  console.error("REFUSING: write target is not local ->", LOCAL_URL.slice(0, 40));
  process.exit(1);
}
if (/localhost|127\.0\.0\.1/.test(PROD_URL)) {
  console.error("REFUSING: read source looks local, not production.");
  process.exit(1);
}

/**
 * Columns blanked on the way in, matched case-insensitively by substring.
 *
 * ⚠️ THIS IS THE ONE THING THAT MUST NOT REGRESS. An OAuth token copied here
 * is a token a local worker can publish with, to a real audience. Widen this
 * list rather than narrow it — a blanked column that did not need blanking
 * costs a test fixture; a copied one costs a real post.
 */
const SECRET_COLUMNS = [
  "accesstoken",
  "refreshtoken",
  "pagetoken",
  "longlivedtoken",
  "apikey",
  "secret",
  "credential",
  "webhooksecret",
  "clientsecret",
  "passwordresetcode",
  "verificationcode",
];
const isSecret = (col: string) =>
  SECRET_COLUMNS.some((s) => col.toLowerCase().includes(s));

const prod = new PrismaClient({ datasources: { db: { url: PROD_URL } } });
const local = new PrismaClient({ datasources: { db: { url: LOCAL_URL } } });

type Col = { table_name: string; column_name: string; udt_name: string; data_type: string };

const columnsOf = (c: PrismaClient) =>
  c.$queryRawUnsafe<Col[]>(
    `SELECT table_name, column_name, udt_name, data_type
     FROM information_schema.columns WHERE table_schema='public'`,
  );

const tablesOf = (c: PrismaClient) =>
  c.$queryRawUnsafe<{ table_name: string }[]>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema='public' AND table_type='BASE TABLE'`,
  );

const [prodTables, localTables, prodCols, localCols] = await Promise.all([
  tablesOf(prod),
  tablesOf(local),
  columnsOf(prod),
  columnsOf(local),
]);

const prodSet = new Set(prodTables.map((t) => t.table_name));
const localSet = new Set(localTables.map((t) => t.table_name));
const skip = new Set((process.env.SKIP ?? "").split(",").map((s) => s.trim()).filter(Boolean));
const want = (process.env.TABLES ?? "").split(",").map((s) => s.trim()).filter(Boolean);

let shared = [...prodSet].filter((t) => localSet.has(t) && !skip.has(t));
if (want.length) shared = shared.filter((t) => want.includes(t));
// Prisma's own bookkeeping is per-database and must never be copied.
shared = shared.filter((t) => t !== "_prisma_migrations");

/**
 * ⛔ pgvector COLUMNS ARE UNCOPYABLE AND MUST BE DROPPED FROM THE SELECT.
 *
 * `TrendVideo.embedding` is `Unsupported("vector(1536)")`. Prisma's raw query
 * layer cannot deserialise that type, so naming it in the column list makes the
 * WHOLE `SELECT` throw — and the catch below then reports the entire table as
 * "unreadable on production, skipped".
 *
 * That is exactly how the inspiration library ended up empty on local: 6,493
 * TrendVideo rows silently did not copy, and every child table then failed on a
 * foreign key to a parent that was never there. The failure named the table but
 * not the reason, which is why it went unnoticed.
 *
 * Dropping the column is the right trade: the embedding only powers semantic
 * search, and a local database with the videos and no embeddings is far more
 * useful than one with neither. The column keeps its schema default (NULL).
 */
const isUncopyableType = (c: Col) => c.udt_name === "vector";

const colsFor = (rows: Col[], t: string) =>
  rows.filter((c) => c.table_name === t && !isUncopyableType(c));
const sharedColumns = new Map<string, Col[]>();
for (const t of shared) {
  const p = new Set(colsFor(prodCols, t).map((c) => c.column_name));
  sharedColumns.set(t, colsFor(localCols, t).filter((c) => p.has(c.column_name)));
}

// ── FK-ORDER ───────────────────────────────────────────────────────────────
// Read the real constraints rather than guessing, and topologically sort so a
// parent always lands before its children.
const fks = await local.$queryRawUnsafe<{ child: string; parent: string }[]>(
  `SELECT tc.table_name AS child, ccu.table_name AS parent
   FROM information_schema.table_constraints tc
   JOIN information_schema.constraint_column_usage ccu
     ON tc.constraint_name = ccu.constraint_name
   WHERE tc.constraint_type='FOREIGN KEY' AND tc.table_schema='public'`,
);
const deps = new Map<string, Set<string>>(shared.map((t) => [t, new Set()]));
for (const { child, parent } of fks) {
  if (child !== parent && deps.has(child) && shared.includes(parent)) {
    deps.get(child)!.add(parent);
  }
}
const ordered: string[] = [];
const seen = new Set<string>();
const visit = (t: string, stack = new Set<string>()) => {
  if (seen.has(t) || stack.has(t)) return; // a cycle just keeps its current position
  stack.add(t);
  for (const p of deps.get(t) ?? []) visit(p, stack);
  stack.delete(t);
  seen.add(t);
  ordered.push(t);
};
for (const t of shared) visit(t);

console.log(
  `tables: production ${prodSet.size}, local ${localSet.size}, copying ${ordered.length}`,
);

let totalRows = 0;
let totalSkipped = 0;
const perTable: Array<{ table: string; copied: number; skipped: number }> = [];
const blanked = new Set<string>();
const firstError = new Map<string, string>();

for (const table of ordered) {
  const cols = sharedColumns.get(table) ?? [];
  if (!cols.length) continue;
  const names = cols.map((c) => c.column_name);
  const quoted = names.map((n) => `"${n}"`).join(", ");

  let rows: Record<string, unknown>[];
  try {
    rows = await prod.$queryRawUnsafe<Record<string, unknown>[]>(
      `SELECT ${quoted} FROM "${table}"`,
    );
  } catch (e) {
    console.log(`  ${table}: unreadable on production, skipped (${String(e).slice(0, 60)})`);
    continue;
  }
  if (!rows.length) continue;

  // Sanitise once, up front, so the batch path and the per-row fallback can
  // never disagree about what a row contains.
  const prepared: Record<string, unknown>[] = [];
  const seedHash = table === "User" ? await bcrypt.hash(LOCAL_PASSWORD, 10) : null;
  for (const raw of rows) {
    const row: Record<string, unknown> = { ...raw };
    for (const n of names) {
      if (isSecret(n) && row[n] != null) {
        row[n] = "";
        blanked.add(`${table}.${n}`);
      }
    }
    if (table === "User" && !row.passwordHash) row.passwordHash = seedHash;
    prepared.push(row);
  }

  const cast = (n: string, i: number) => {
    const c = cols.find((x) => x.column_name === n)!;
    return c.data_type === "USER-DEFINED" ? `$${i}::"${c.udt_name}"` : `$${i}`;
  };

  let copied = 0;
  let skipped = 0;

  // ⛳ BATCHED, WITH A PER-ROW FALLBACK.
  //
  // One INSERT per row across 149 tables did not finish inside two minutes.
  // Batching is ~100x fewer round trips, but a batch is all-or-nothing: one row
  // with a missing parent would drop the other 499. So a failed CHUNK is retried
  // row-by-row, which is the only part that pays the old cost, and only for the
  // chunks that actually contain a bad row.
  const CHUNK = 500;
  for (let start = 0; start < prepared.length; start += CHUNK) {
    const chunk = prepared.slice(start, start + CHUNK);
    const values: unknown[] = [];
    const tuples = chunk.map((row) => {
      const ph = names.map((n) => {
        values.push(row[n]);
        return cast(n, values.length);
      });
      return `(${ph.join(", ")})`;
    });
    try {
      await local.$executeRawUnsafe(
        `INSERT INTO "${table}" (${quoted}) VALUES ${tuples.join(", ")}
         ON CONFLICT DO NOTHING`,
        ...values,
      );
      copied += chunk.length;
    } catch {
      for (const row of chunk) {
        const ph = names.map((n, i) => cast(n, i + 1)).join(", ");
        try {
          await local.$executeRawUnsafe(
            `INSERT INTO "${table}" (${quoted}) VALUES (${ph})
             ON CONFLICT DO NOTHING`,
            ...names.map((n) => row[n]),
          );
          copied++;
        } catch (e) {
          // A missing parent, a unique clash with a locally-seeded row, or an
          // enum value the local schema does not have. Never worth aborting a
          // 149-table copy — but ALWAYS worth reporting, because "198 skipped"
          // with no reason is not actionable.
          if (!firstError.has(table)) {
            firstError.set(
              table,
              String((e as { message?: string })?.message ?? e)
                .split("\n")
                .map((l) => l.trim())
                .filter(Boolean)
                .slice(0, 3)
                .join(" | ")
                .slice(0, 180),
            );
          }
          skipped++;
        }
      }
    }
  }
  totalRows += copied;
  totalSkipped += skipped;
  if (copied || skipped) {
    perTable.push({ table, copied, skipped });
    console.log(`  ${table}: ${copied} copied${skipped ? `, ${skipped} skipped` : ""}`);
  }
}

perTable.sort((a, b) => b.copied - a.copied);
console.table(perTable.slice(0, 25));
console.log(`\ncopied ${totalRows} rows, skipped ${totalSkipped}`);
if (firstError.size) {
  console.log("\nwhy rows were skipped (first failure per table):");
  for (const [t, msg] of firstError) console.log(`  ${t}: ${msg}`);
}
console.log(
  `credentials blanked in: ${blanked.size ? [...blanked].join(", ") : "(none present)"}`,
);
console.log("Production was read-only throughout. No write was issued against it.");

await prod.$disconnect();
await local.$disconnect();
