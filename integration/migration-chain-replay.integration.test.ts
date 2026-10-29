import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync, execSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  cpSync,
  writeFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { resolveTestDatabaseUrl } from "./db";

/**
 * ═══ THE MISSING TEST ══════════════════════════════════════════════════════
 *
 * `prisma/__tests__/migration-apply-order.adversarial.test.ts` is a regex parse
 * that models an EMPTY database, so it proves only that the chain replays from
 * zero. Production is NOT an empty database — it has applied `main`'s migration
 * set, and `main` diverged from the branch the V2 chain was authored against.
 *
 * Every `CREATE TABLE IF NOT EXISTS` in the pending set guards an object's NAME
 * and never its SHAPE, so against a production-shaped database those CREATEs
 * silently no-op and later statements reference columns that do not exist. That
 * is invisible to an empty-database model, and it is exactly how the audit of
 * 2026-09-01 found `v2/catchup` unable to deploy at all.
 *
 * This test replays the REAL thing:
 *
 *   1. Build a scratch database from `origin/main`'s migration set — the exact
 *      set production has, taken from git rather than guessed, and with main's
 *      OWN file contents (several already-applied files were later EDITED on
 *      this branch; `migrate deploy` does no checksum validation, so those edits
 *      never run on production and must not be modelled as if they had).
 *   2. Overlay this branch's PENDING migration directories and run
 *      `prisma migrate deploy` — the same command Vercel and the three Railway
 *      workers run.
 *   3. Assert every migration applies, and that the resulting schema matches
 *      `prisma/schema.prisma` with no drift.
 *
 * The EMPTY-database case is asserted too, in its own scratch database, because
 * a repair migration that fixes production while breaking a fresh install is not
 * a repair.
 *
 * ⚠️ SAFETY. Every database this file touches is created by this file, on the
 * loopback Postgres, with a name containing "test", and is dropped afterwards.
 * `assertScratchUrl` re-checks that on every single call — `.env.local` in this
 * repo holds a REAL production DATABASE_URL and this file issues DROP DATABASE.
 */

const REPO_ROOT = join(__dirname, "..");

/** Databases this file creates. Both names contain "test" — see the rail below —
 *  and "_qa", because the sealed QA environment's preflight
 *  (scripts/qa/guard/qa-preflight.cjs) refuses any PrismaClient on the lane
 *  server whose database name lacks it. */
const PRODUCTION_SHAPED_DB = "ripple_migration_replay_prod_qa_test";
const EMPTY_START_DB = "ripple_migration_replay_empty_qa_test";

/**
 * Derive the maintenance ("postgres") URL and a scratch-database URL from the
 * SAME server the integration suite already runs against, so this file can never
 * reach a server the suite's own rail has not already accepted.
 */
function serverUrl(): URL {
  // resolveTestDatabaseUrl() throws unless the host is loopback and the database
  // name contains "test". We only ever borrow its HOST/PORT/CREDENTIALS.
  return new URL(resolveTestDatabaseUrl());
}

function scratchUrl(dbName: string): string {
  const u = serverUrl();
  u.pathname = `/${dbName}`;
  u.search = "?schema=public";
  return assertScratchUrl(u.toString());
}

/**
 * The connection that issues CREATE/DROP DATABASE. It is the suite's OWN test
 * database, not the server's "postgres" database: Postgres only refuses to drop
 * the database a session is connected to, never a sibling, and the sealed QA
 * preflight refuses a PrismaClient on "postgres" (its name has no "_qa").
 */
function maintenanceUrl(): string {
  const u = serverUrl();
  u.search = "";
  return u.toString();
}

/**
 * Fail-closed tripwire, re-run on EVERY create/drop. Loopback host AND a
 * database name that both contains "test" and is one we minted. A production URL
 * cannot satisfy any of the three.
 */
function assertScratchUrl(url: string): string {
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  if (!["localhost", "127.0.0.1", "::1", "0.0.0.0"].includes(host)) {
    throw new Error(`[replay] refusing to touch non-loopback host "${host}"`);
  }
  const db = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!/test/i.test(db)) {
    throw new Error(`[replay] refusing: database "${db}" does not contain "test"`);
  }
  if (db !== PRODUCTION_SHAPED_DB && db !== EMPTY_START_DB) {
    throw new Error(`[replay] refusing: "${db}" is not a database this file minted`);
  }
  return url;
}

async function withMaintenance(fn: (p: PrismaClient) => Promise<void>): Promise<void> {
  const prisma = new PrismaClient({
    datasources: { db: { url: maintenanceUrl() } },
    log: ["error"],
  });
  try {
    await fn(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

/** DROP + CREATE a scratch database, then enable the extensions the chain needs. */
async function recreateScratchDb(dbName: string): Promise<string> {
  const url = scratchUrl(dbName); // throws unless it is one of ours
  await withMaintenance(async (p) => {
    await p.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await p.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`);
  });
  const prisma = new PrismaClient({ datasources: { db: { url } }, log: ["error"] });
  try {
    // The baseline declares Unsupported("vector(1536)") columns and several
    // migrations add pg_trgm GIN indexes; both must exist before the chain runs.
    await prisma.$executeRawUnsafe("CREATE EXTENSION IF NOT EXISTS vector");
    await prisma.$executeRawUnsafe("CREATE EXTENSION IF NOT EXISTS pg_trgm");
  } finally {
    await prisma.$disconnect();
  }
  return url;
}

async function dropScratchDb(dbName: string): Promise<void> {
  scratchUrl(dbName); // rail
  await withMaintenance(async (p) => {
    await p.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  });
}

/** Directory names under prisma/migrations on this branch's working tree. */
function branchMigrationDirs(): string[] {
  const dir = join(REPO_ROOT, "prisma", "migrations");
  return readdirSync(dir)
    .filter((n) => statSync(join(dir, n)).isDirectory())
    .sort();
}

/**
 * Directory names under prisma/migrations on `origin/main` — i.e. the set
 * production has applied. Read from git, never guessed.
 */
function mainMigrationDirs(): string[] {
  const out = execFileSync(
    "git",
    ["ls-tree", "-d", "--name-only", "origin/main", "prisma/migrations/"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  return out
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((l) => l.replace(/^prisma\/migrations\//, "").replace(/\/$/, ""))
    .sort();
}

/**
 * Materialise a Prisma project (schema + migrations) in a temp dir. `migrate
 * deploy` resolves migrations as `<dirname of --schema>/migrations`, so a temp
 * project is how we control WHICH migrations exist and WHOSE content they carry.
 */
function makeProject(): string {
  const root = mkdtempSync(join(tmpdir(), "ripple-replay-"));
  mkdirSync(join(root, "migrations"), { recursive: true });
  cpSync(join(REPO_ROOT, "prisma", "schema.prisma"), join(root, "schema.prisma"));
  cpSync(
    join(REPO_ROOT, "prisma", "migrations", "migration_lock.toml"),
    join(root, "migrations", "migration_lock.toml"),
  );
  return root;
}

/** Copy `origin/main`'s OWN content for the named migration dirs into the project. */
function addFromMain(projectRoot: string, names: readonly string[]): void {
  for (const name of names) {
    const sql = execFileSync(
      "git",
      ["show", `origin/main:prisma/migrations/${name}/migration.sql`],
      { cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024 },
    );
    const dir = join(projectRoot, "migrations", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "migration.sql"), sql);
  }
}

/** Copy this branch's working-tree content for the named migration dirs. */
function addFromBranch(projectRoot: string, names: readonly string[]): void {
  for (const name of names) {
    cpSync(
      join(REPO_ROOT, "prisma", "migrations", name),
      join(projectRoot, "migrations", name),
      { recursive: true },
    );
  }
}

type RunResult = { exitCode: number; output: string };

function migrateDeploy(projectRoot: string, url: string): RunResult {
  try {
    const output = execSync(
      `npx prisma migrate deploy --schema ${JSON.stringify(join(projectRoot, "schema.prisma"))}`,
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
      },
    );
    return { exitCode: 0, output };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return {
      exitCode: err.status ?? 1,
      output: `${err.stdout ?? ""}\n${err.stderr ?? ""}`,
    };
  }
}

/**
 * `migrate diff` from the LIVE database to `prisma/schema.prisma`. Empty output
 * means the applied chain reproduces the declared datamodel; anything else is
 * real drift (a column the schema declares that no migration creates, and the
 * P1-02 class of defect that does NOT fail at deploy time).
 */
function migrateDiff(url: string): string {
  return execSync(
    `npx prisma migrate diff --from-url ${JSON.stringify(url)} ` +
      `--to-schema-datamodel ${JSON.stringify(join(REPO_ROOT, "prisma", "schema.prisma"))} ` +
      `--script`,
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
}

/**
 * The ONE known-benign diff line, allowlisted by EXACT text and nothing wider.
 *
 * Postgres truncates identifiers at 63 bytes. Prisma's generated foreign-key
 * name for `EscrowMaturityReservationReleaseEvent.maturityReservationId` is
 * longer than that, so the database holds the truncated name while
 * `migrate diff` renders the name the datamodel implies, and reports a rename on
 * a chain that is in fact correct. It is a rendering artefact of the identifier
 * limit, not drift: the constraint exists, on the right columns, with the right
 * referential action.
 *
 * ⚠️ Matched as a WHOLE STRING on purpose. A substring or regex allowlist would
 * also swallow a real drop/add of this constraint, which is the class this test
 * exists to catch.
 *
 * ═══ THE SECOND BLOCK IS TEMPORARY AND MUST BE DELETED ═════════════════════
 * (2026-09-06) The warmup teardown is DEFERRED out of the V2 launch deploy —
 * `20260808170000_delete_in_app_warmup_product` and
 * `20260826120000_drop_in_app_warmup_product` are both `SELECT 1;` no-ops, and
 * their headers say why: `migrate deploy` runs before the new code is live on
 * BOTH Vercel and Railway, and `origin/main`'s client still SELECTs the three
 * columns on every `ScheduledPost`/`ConnectedAccount` read, publish worker
 * included. Dropping them on the launch push stops publishing for the length of
 * the build.
 *
 * So the chain now leaves four tables, one enum and three columns in the
 * database that `schema.prisma` does not declare, and `migrate diff` renders
 * each as a DROP. Every line below is in that ONE direction — extra in the
 * database, absent from the datamodel — which Prisma tolerates at runtime. The
 * direction this test actually guards (client references a column Postgres does
 * not have → P2022) is untouched: not one line here is an ADD.
 *
 * ⛳ These come out in the same PR that lands the real drop, at which point the
 * test goes back to demanding zero drift. `docs/deferred/README.md` is the
 * procedure. If you are reading this after V2 has been live for a while, that
 * follow-up was never landed — land it.
 */
const KNOWN_BENIGN_DIFF_LINES: readonly string[] = [
  'ALTER TABLE "EscrowMaturityReservationReleaseEvent" RENAME CONSTRAINT ' +
    '"EscrowMaturityReservationReleaseEvent_maturityReservationId_fke" TO ' +
    '"EscrowMaturityReservationReleaseEvent_maturityReservationI_fkey";',

  // ── deferred warmup teardown (delete this block with the follow-up PR) ────
  'ALTER TABLE "VaTrendAlert" DROP CONSTRAINT "VaTrendAlert_brandId_fkey";',
  'ALTER TABLE "VaTrendAlert" DROP CONSTRAINT "VaTrendAlert_vaId_fkey";',
  'ALTER TABLE "VaWarmupTask" DROP CONSTRAINT "VaWarmupTask_scheduledPostId_fkey";',
  'ALTER TABLE "VaWarmupTask" DROP CONSTRAINT "VaWarmupTask_vaUserId_fkey";',
  'ALTER TABLE "WarmupEntitlement" DROP CONSTRAINT "WarmupEntitlement_brandId_fkey";',
  'ALTER TABLE "WarmupTask" DROP CONSTRAINT "WarmupTask_connectedAccountId_fkey";',
  'ALTER TABLE "WarmupTask" DROP CONSTRAINT "WarmupTask_creatorUserId_fkey";',
  'ALTER TABLE "WarmupTask" DROP CONSTRAINT "WarmupTask_vaUserId_fkey";',
  'ALTER TABLE "ConnectedAccount" DROP COLUMN "autoWarmup";',
  // `migrate diff` emits these two as one multi-line ALTER; the splitter sees
  // them as separate lines, so both halves are listed.
  'ALTER TABLE "ScheduledPost" DROP COLUMN "recordWarmup",',
  'DROP COLUMN "warmupScheduled";',
  'DROP TABLE "VaTrendAlert";',
  'DROP TABLE "VaWarmupTask";',
  'DROP TABLE "WarmupEntitlement";',
  'DROP TABLE "WarmupTask";',
  'DROP TYPE "WarmupTaskStatus";',
];

/** Strip comments, blank lines and the allowlist; what remains is real drift. */
function significantDiffLines(script: string): string[] {
  return script
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("--"))
    .filter((l) => !KNOWN_BENIGN_DIFF_LINES.includes(l));
}

/** Run `fn` against an already-built scratch database. */
async function withUrl(
  url: string,
  fn: (p: PrismaClient) => Promise<void>,
): Promise<void> {
  assertScratchUrl(url);
  const prisma = new PrismaClient({ datasources: { db: { url } }, log: ["error"] });
  try {
    await fn(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

/** The vocabulary `BatchFlow` in lib/idempotency/batch-operations.ts can write. */
const BATCH_FLOWS = ["batch-plan", "batch-post", "batch-handoff", "draft-create"] as const;

/**
 * Assert every `BatchFlow` value can physically be written to `BatchOperation`.
 *
 * `CREATE TEMP TABLE ... (LIKE ... INCLUDING CONSTRAINTS)` copies the CHECK
 * constraints and NOT the foreign keys, so this exercises the real, combined
 * constraint set without needing a User and a ScheduledPost to hang rows off.
 * Two CHECKs on one column AND together, which is exactly the failure mode: each
 * definition read on its own looks fine.
 */
async function assertBatchFlowsAccepted(url: string): Promise<void> {
  const rejected: string[] = [];
  await withUrl(url, async (p) => {
    // INCLUDING DEFAULTS as well as CONSTRAINTS: without it "createdAt" arrives
    // NOT NULL with no default and every insert 23502s, which would make this
    // probe fail for a reason that has nothing to do with the CHECKs.
    await p.$executeRawUnsafe(
      'CREATE TEMP TABLE "_flow_probe" (LIKE "BatchOperation" INCLUDING CONSTRAINTS INCLUDING DEFAULTS)',
    );
    for (const flow of BATCH_FLOWS) {
      try {
        await p.$executeRawUnsafe(
          `INSERT INTO "_flow_probe" ("id","userId","flow","batchRunId","ref","postId")
           VALUES ('probe-${flow}','u','${flow}','r','ref','p')`,
        );
      } catch (e) {
        rejected.push(`${flow}: ${(e as Error).message.split("\n").slice(-3).join(" ")}`);
      }
    }
  });
  expect(
    rejected,
    "\n══ BatchOperation.flow REJECTS values the application writes ══\n" +
      "The CHECK constraints on this column intersect to a narrower set than " +
      "BatchFlow. Every listed flow raises 23514 at runtime — inside the same " +
      "transaction as the ScheduledPost rows, so the whole create 500s. This " +
      "deploys green and diffs clean; only this probe can see it.\n",
  ).toEqual([]);
}

let projects: string[] = [];

describe("migration chain replays onto production's applied state", () => {
  beforeAll(() => {
    // `origin/main` must be present — the whole test is "what does production
    // actually have", and guessing is the failure mode this file exists to close.
    execFileSync("git", ["rev-parse", "--verify", "origin/main"], { cwd: REPO_ROOT });
  });

  afterAll(async () => {
    for (const p of projects) rmSync(p, { recursive: true, force: true });
    projects = [];
    await dropScratchDb(PRODUCTION_SHAPED_DB);
    await dropScratchDb(EMPTY_START_DB);
  });

  it(
    "the pending set applies cleanly on top of main's applied set, with no schema drift",
    async () => {
      const mainDirs = mainMigrationDirs();
      const branchDirs = branchMigrationDirs();
      const pending = branchDirs.filter((d) => !mainDirs.includes(d));

      // Sanity: main must be a subset of the branch, or "pending" is meaningless.
      const missingFromBranch = mainDirs.filter((d) => !branchDirs.includes(d));
      expect(
        missingFromBranch,
        "origin/main has migrations this branch does not — the branch is behind main " +
          "and this replay would not model production. Forward-merge origin/main first.",
      ).toEqual([]);
      // No `pending.length > 0` assertion: this file was written on the V2
      // branch, where a pending set always existed. On `main` itself (and on any
      // branch with no new migration) pending is legitimately EMPTY, and the test
      // still proves main's own chain builds, survives the out-of-band DDL of
      // Phase 1b, re-deploys as a no-op, and has zero drift.

      const url = await recreateScratchDb(PRODUCTION_SHAPED_DB);

      // ── Phase 1: build production. main's dirs, main's OWN content. ──────
      const project = makeProject();
      projects.push(project);
      addFromMain(project, mainDirs);
      const phase1 = migrateDeploy(project, url);
      expect(
        phase1.exitCode,
        `Building production's applied state from origin/main FAILED — this is a ` +
          `defect in main, not in the pending set:\n${phase1.output}`,
      ).toBe(0);

      // ── Phase 1b: DDL that reached production OUTSIDE the migration chain. ─
      // On 2026-09-03 two columns were added straight to production with no
      // `_prisma_migrations` row, so `migrate deploy` would re-run their
      // migrations against a database that already had them: a plain
      // `ADD COLUMN` raises 42701 and P3009-blocks everything after it.
      //
      // ⚠️ The LEDGER half of that has since been repaired — the owner ran
      // `prisma migrate resolve --applied` for both names later the same day, so
      // production now shows 0 failed rows and skips those two migrations
      // outright. This phase therefore models a state production has LEFT, and
      // it stays for two reasons: it is what proves the `IF NOT EXISTS` on
      // 20260902120000, and hand-applied DDL is a recurring event here, not a
      // one-off. Keeping the stricter model costs one ALTER and means the next
      // out-of-band column does not brick the chain before anyone notices.
      //
      // It is also why this file derives 49 pending from `origin/main` while
      // production's own ledger reports 47: the difference is exactly these two,
      // now recorded as applied. Modelling them as UNRECORDED is the stricter of
      // the two, and a chain that survives it survives the real one.
      await withUrl(url, async (p) => {
        await p.$executeRawUnsafe(
          'ALTER TABLE "PublicCreator" ADD COLUMN IF NOT EXISTS "ytChannelId" TEXT',
        );
        await p.$executeRawUnsafe(
          'ALTER TABLE "ConnectedAccount" ADD COLUMN IF NOT EXISTS "boostedScanCompletedAt" TIMESTAMP(3)',
        );
      });

      // ── Phase 2: overlay the pending set and deploy, exactly as prod does. ─
      addFromBranch(project, pending);
      const phase2 = migrateDeploy(project, url);
      expect(
        phase2.exitCode,
        `\n══ THE PENDING CHAIN CANNOT DEPLOY ONTO PRODUCTION ══\n${phase2.output}\n`,
      ).toBe(0);

      // ── Phase 3: the silent class. A migration can apply and still leave the
      // database disagreeing with schema.prisma (a column the client SELECTs
      // that nothing ever created → P2022 at runtime, never at deploy time).
      const drift = significantDiffLines(migrateDiff(url));
      expect(
        drift,
        `\n══ SCHEMA DRIFT after the pending chain ══\nThe database the chain builds ` +
          `does not match prisma/schema.prisma. Every line below is something the ` +
          `Prisma client will reference and Postgres does not have (or vice versa).\n`,
      ).toEqual([]);

      // ── Phase 4: the class `migrate diff` structurally CANNOT see. ────────
      // Prisma does not model raw CHECK constraints, so a chain that leaves two
      // disagreeing CHECKs on one column deploys green AND diffs clean while
      // every write of the excluded values 23514s at runtime. Asserted
      // BEHAVIOURALLY rather than by reading pg_constraint, because the defect is
      // an INTERSECTION of two constraints and no single definition shows it.
      await assertBatchFlowsAccepted(url);
    },
    600_000,
  );

  it(
    "the same chain still replays from an EMPTY database, unchanged",
    async () => {
      // A repair aimed at production's shape must be a NO-OP on a fresh install,
      // or every developer's `prisma migrate dev` and the CI bootstrap break.
      const url = await recreateScratchDb(EMPTY_START_DB);
      const project = makeProject();
      projects.push(project);
      addFromBranch(project, branchMigrationDirs());

      const run = migrateDeploy(project, url);
      expect(
        run.exitCode,
        `\n══ THE CHAIN NO LONGER REPLAYS FROM EMPTY ══\n${run.output}\n`,
      ).toBe(0);

      const drift = significantDiffLines(migrateDiff(url));
      expect(
        drift,
        `\n══ SCHEMA DRIFT on a fresh install ══\n`,
      ).toEqual([]);

      // Re-running must be a no-op — idempotency is what makes a re-deploy safe.
      const again = migrateDeploy(project, url);
      expect(again.exitCode, again.output).toBe(0);
      expect(again.output).toMatch(/No pending migrations/i);
    },
    600_000,
  );
});
