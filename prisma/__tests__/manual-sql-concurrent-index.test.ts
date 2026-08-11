/**
 * Guard: `CREATE INDEX CONCURRENTLY` never lands somewhere `prisma migrate
 * deploy` will execute it.
 *
 * WHY THIS EXISTS. `package.json#scripts.build` runs `prisma migrate deploy`
 * automatically on every production Vercel build, and the classic migrate
 * engine wraps each migration.sql in ONE database transaction. Postgres rejects
 * `CREATE INDEX CONCURRENTLY` inside a transaction block unconditionally
 * (25001) — not just under lock contention. A migration folder holding one
 * therefore hard-fails the production build the moment it merges and then
 * P3009-blocks every later deploy until someone runs `prisma migrate resolve`
 * by hand. `prisma/migrations/20260725000000_transcript_cache_source_index`
 * documented that trap in prose; nothing enforced it. This does.
 *
 * The counterpart: `prisma/manual/` holds the statements that genuinely need
 * CONCURRENTLY (currently the missing "PublicCreatorVideo" ivfflat index the
 * baseline intends but never built). Those files are applied by hand, so this
 * guard also checks they really are the CONCURRENTLY form — a "manual"
 * migration that quietly dropped CONCURRENTLY would take a write-blocking SHARE
 * lock on a live table, which is the whole thing being avoided.
 *
 * Static parse, no database. Comments are stripped first: several migrations
 * legitimately DISCUSS `CREATE INDEX CONCURRENTLY` in prose, and prose must
 * never be mistaken for a statement.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";

const PRISMA_DIR = path.resolve(__dirname, "..");
const MIGRATIONS_DIR = path.join(PRISMA_DIR, "migrations");
const MANUAL_DIR = path.join(PRISMA_DIR, "manual");

/** Strip block + line comments so prose can never match as SQL. */
function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

function migrationSqlFiles(): Array<{ name: string; sql: string }> {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .filter((name) => existsSync(path.join(MIGRATIONS_DIR, name, "migration.sql")))
    .map((name) => ({
      name,
      sql: readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"), "utf8"),
    }));
}

function manualSqlFiles(): Array<{ name: string; sql: string }> {
  return readdirSync(MANUAL_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((name) => ({
      name,
      sql: readFileSync(path.join(MANUAL_DIR, name), "utf8"),
    }));
}

/** Only the comment text of a SQL file — the inverse of stripSqlComments. */
function sqlCommentsOnly(sql: string): string {
  return [
    ...(sql.match(/\/\*[\s\S]*?\*\//g) ?? []),
    ...(sql.match(/--[^\n]*/g) ?? []),
  ].join("\n");
}

/**
 * Every environment variable this repo actually defines, derived from the tree:
 * `.env.example` (the tracked contract) plus every `env("...")` the Prisma
 * schema reads. Nothing hardcoded, so adding a real variable to either file is
 * enough to make it usable in a manual runbook command.
 */
function definedEnvVars(): Set<string> {
  const names = new Set<string>();
  const envExample = readFileSync(path.join(PRISMA_DIR, "..", ".env.example"), "utf8");
  for (const line of envExample.split("\n")) {
    const m = /^([A-Z][A-Z0-9_]*)\s*=/.exec(line.trim());
    if (m) names.add(m[1]);
  }
  const schema = readFileSync(path.join(PRISMA_DIR, "schema.prisma"), "utf8");
  for (const m of schema.matchAll(/env\("([A-Z][A-Z0-9_]*)"\)/g)) names.add(m[1]);
  return names;
}

describe("prisma/migrations — no CONCURRENTLY under migrate deploy", () => {
  it("no migration.sql contains a real CONCURRENTLY statement", () => {
    const files = migrationSqlFiles();
    // Derived from the tree — if this ever reads zero files the guard is vacuous.
    expect(files.length).toBeGreaterThan(0);

    const offenders = files
      .filter(({ sql }) => /\bCONCURRENTLY\b/i.test(stripSqlComments(sql)))
      .map(({ name }) => name);

    expect(
      offenders,
      `these migrations contain a live CONCURRENTLY statement — prisma migrate ` +
        `deploy wraps each migration.sql in a transaction, so Postgres rejects it ` +
        `with 25001 and the failed row P3009-blocks every later production ` +
        `deploy. Move the statement to prisma/manual/ instead:\n` +
        offenders.join("\n"),
    ).toEqual([]);
  });

  it("the guard can actually fire (prose mentioning CONCURRENTLY exists and is ignored)", () => {
    // Several migrations discuss the pattern in comments. If comment-stripping
    // regressed, the guard above would fail on prose — pin that it is stripping.
    const discussing = migrationSqlFiles().filter(({ sql }) =>
      /\bCONCURRENTLY\b/i.test(sql),
    );
    expect(discussing.length).toBeGreaterThan(0);
    for (const { name, sql } of discussing) {
      expect(
        /\bCONCURRENTLY\b/i.test(stripSqlComments(sql)),
        `${name}: CONCURRENTLY survived comment-stripping`,
      ).toBe(false);
    }
  });
});

describe("prisma/manual — hand-applied SQL", () => {
  /**
   * WIDENED 2026-08-10. This used to require CONCURRENTLY of EVERY file here,
   * on the reasoning that a statement which does not need to escape a
   * transaction "belongs in a normal migration folder so fresh environments
   * get it automatically". That reasoning is right for indexes and wrong as a
   * universal rule, and it fired correctly on a second, legitimate category:
   *
   *   HELD-BACK DATA MIGRATIONS — SQL that is safe in a transaction but must
   *   NOT run at deploy time, because `prisma migrate deploy` executes BEFORE
   *   `next build` while the OLD deployment is still serving. A write the old
   *   code cannot read is an outage, not a migration.
   *
   * The old shape of that protection was a loud comment inside a file in
   * `prisma/migrations/`, which protected nothing — Codex review, CRITICAL:
   * *"a normal production build will discover and run it before the new
   * build."* Location is the only mechanism, so held-back SQL lives here too.
   *
   * The guard therefore now demands that each file declare WHICH category it
   * is, so "hand-applied" can never become a shrug. An unlabelled file still
   * fails.
   */
  const HELD_BACK_MARKER = /HELD BACK FROM THE DEPLOY/i;

  it("every file declares why it is hand-applied", () => {
    const files = manualSqlFiles();
    expect(files.length).toBeGreaterThan(0);

    for (const { name, sql } of files) {
      const body = stripSqlComments(sql);
      const isConcurrentIndex = /CREATE\s+INDEX\s+CONCURRENTLY/i.test(body);
      const isHeldBack = HELD_BACK_MARKER.test(sql); // header, so NOT stripped
      expect(
        isConcurrentIndex || isHeldBack,
        `prisma/manual/${name} is neither a CREATE INDEX CONCURRENTLY nor ` +
          `marked "HELD BACK FROM THE DEPLOY". Hand-applied SQL must say which ` +
          `it is: an index that cannot run in a transaction, or a write the ` +
          `currently-deployed code could not survive. If it is neither, it ` +
          `belongs in prisma/migrations/ so fresh environments get it.`,
      ).toBe(true);
    }
  });

  it("a held-back file is never ALSO a concurrent index", () => {
    // Different reasons, different risks. A file claiming both is confused
    // about which rule protects it.
    for (const { name, sql } of manualSqlFiles()) {
      if (!HELD_BACK_MARKER.test(sql)) continue;
      expect(
        /CREATE\s+INDEX\s+CONCURRENTLY/i.test(stripSqlComments(sql)),
        `prisma/manual/${name} claims both categories`,
      ).toBe(false);
    }
  });

  it("the PublicCreatorVideo ivfflat index matches the name the baseline intends", () => {
    // The baseline (prisma/migrations/20260717000000_baseline) tries to build
    // this index inside a DO-block that skips on an empty table — which is why
    // production has never had it. Derive the name from the baseline so a rename
    // on either side breaks this test instead of silently creating two indexes.
    const baseline = stripSqlComments(
      readFileSync(
        path.join(MIGRATIONS_DIR, "20260717000000_baseline", "migration.sql"),
        "utf8",
      ),
    );
    const intended = [
      ...baseline.matchAll(
        /CREATE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?"([^"]+)"\s+ON\s+"PublicCreatorVideo"\s+USING\s+ivfflat/gi,
      ),
    ].map((m) => m[1]);
    expect(intended).toEqual(["PublicCreatorVideo_embedding_ivfflat_idx"]);

    const manual = manualSqlFiles()
      .map(({ sql }) => stripSqlComments(sql))
      .join("\n");
    expect(manual).toContain(`CREATE INDEX CONCURRENTLY IF NOT EXISTS "${intended[0]}"`);
    // Guarded on a non-trivial training set, like the baseline guards its own.
    expect(manual).toMatch(/RAISE\s+EXCEPTION/i);
  });

  it("every $ENV_VAR in a runbook command is one this repo actually defines", () => {
    // These files exist to be PASTED INTO A TERMINAL AGAINST PRODUCTION, so a
    // typo'd variable name is not cosmetic: psql would either fail outright or,
    // worse, expand the unset variable to "" and fall back to libpq defaults —
    // connecting to whatever PGHOST/PGDATABASE happen to be, i.e. somewhere
    // unintended. Shipped once already: $DIRECT_DATABASE_URL, which this repo
    // has never defined (it is $DIRECT_URL, per prisma/schema.prisma).
    //
    // The commands live in COMMENTS, so this scans comments deliberately —
    // the opposite of the comment-stripping every other guard here does.
    const defined = definedEnvVars();
    expect(defined.size).toBeGreaterThan(5);
    expect(defined.has("DIRECT_URL")).toBe(true);

    const referenced = new Map<string, string[]>();
    for (const { name, sql } of manualSqlFiles()) {
      for (const m of sqlCommentsOnly(sql).matchAll(/\$([A-Z][A-Z0-9_]*)/g)) {
        referenced.set(m[1], [...(referenced.get(m[1]) ?? []), name]);
      }
    }
    // Non-vacuous: the ivfflat runbook does name a connection string.
    expect(referenced.size).toBeGreaterThan(0);

    const unknown = [...referenced]
      .filter(([v]) => !defined.has(v))
      .map(([v, files]) => `$${v} (in ${files.join(", ")})`);
    expect(
      unknown,
      `prisma/manual/*.sql references environment variable(s) this repo does ` +
        `not define anywhere in .env.example or prisma/schema.prisma. A human ` +
        `pastes these commands at a production database:\n${unknown.join("\n")}`,
    ).toEqual([]);
  });
});
