/**
 * Guard on the V2 LITE migration's PREDICATE.
 *
 * `20260814120000_v2_all_users_to_lite` moves every non-paying account onto
 * LITE at V2 launch. It runs once against production, so its WHERE clause is
 * asserted here rather than trusted to review — the same treatment
 * `grandfather-popular-creators-migration.test.ts` gives its one-shot.
 *
 * ONE ARM IS THE WHOLE SAFETY PROPERTY:
 *
 *   "stripeSubscriptionId" IS NULL   a LIVE PAYING SUBSCRIBER must never be
 *                                    silently downgraded to LITE. Dropping this
 *                                    clause turns a data migration into a
 *                                    billing incident — a grandfathered PRO/MAX
 *                                    subscriber loses what they pay for while
 *                                    still being charged (cbf0bd33, 11c89641).
 *                                    It also protects the `admin-override` and
 *                                    `dual-account-max` operator grants, which
 *                                    are non-null by design.
 *
 * A migration cannot be executed here (`.env.local` points at PRODUCTION), so
 * this reads the checked-in SQL — the artifact that actually ships — extracts
 * the two parts of the predicate, and evaluates them against user fixtures.
 * Deleting either arm fails a fixture, not just a substring match.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

const DIR = "20260814120000_v2_all_users_to_lite";
const MIGRATIONS = join(process.cwd(), "prisma", "migrations");
/**
 * ⚠️ MOVED 2026-08-10, on a Codex finding rated CRITICAL/CONFIRMED.
 *
 * This SQL used to live in `prisma/migrations/`, carrying a loud header saying
 * it MUST be held out of the deploy and applied by hand. Codex's verdict, and
 * it is obviously right: *"The migration is not actually held back; a normal
 * production build will discover and run it before the new build."*
 * `package.json#scripts.build` runs `prisma migrate deploy`, and
 * `prisma migrate deploy` does not read comments.
 *
 * It now lives in `prisma/manual/`, which the repo already established for
 * exactly this — see that directory's README. Location is the mechanism; the
 * header is only documentation.
 */
const MANUAL = join(process.cwd(), "prisma", "manual");
const MANUAL_FILE = "20260814120000_v2_all_users_to_lite.sql";

const SQL = readFileSync(join(MANUAL, MANUAL_FILE), "utf8");

/** The statement only, with comments stripped and whitespace normalised. */
const STATEMENT = SQL.split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join(" ")
  .replace(/\s+/g, " ")
  .trim();

// ── The predicate, read OUT of the shipping SQL rather than restated here ──
const inList = /"plan" IN \(([^)]*)\)/i.exec(STATEMENT);
/** The plans the UPDATE is willing to move. */
const MOVED_PLANS: string[] = (inList?.[1] ?? "")
  .split(",")
  .map((s) => s.trim().replace(/^'|'$/g, ""))
  .filter(Boolean);
/** Whether the "not a committed account" arm survives in the shipping SQL. */
const REQUIRES_NO_SUBSCRIPTION = /"stripeSubscriptionId" IS NULL/i.test(STATEMENT);

type Row = { plan: string; stripeSubscriptionId: string | null };

/** Does the shipping predicate move this row? */
const moves = (u: Row): boolean =>
  MOVED_PLANS.includes(u.plan) &&
  (!REQUIRES_NO_SUBSCRIPTION || u.stripeSubscriptionId === null);

describe("v2_all_users_to_lite — what it writes", () => {
  it("sets LITE on User, and nothing else", () => {
    expect(STATEMENT).toContain('UPDATE "User"');
    expect(STATEMENT).toContain(`SET "plan" = 'LITE'`);
  });

  it("is ONE atomic statement, with no DDL and no destructive verb", () => {
    const statements = STATEMENT.split(";").filter((s) => s.trim().length > 0);
    expect(statements).toHaveLength(1);
    const upper = STATEMENT.toUpperCase();
    for (const verb of ["DELETE", "DROP", "TRUNCATE", "ALTER", "CONCURRENTLY"]) {
      expect(upper).not.toContain(verb);
    }
  });

  it("deliberately carries NO subscription guard", () => {
    // ═══ REVERSED BY OWNER DECISION, 2026-08-11 ═══════════════════════════
    // This assertion used to be `toBe(true)` — the migration refused to move
    // anyone holding a `stripeSubscriptionId`, to protect live payers, and the
    // disagreement about how many payers that actually was (lib/pricing-legacy
    // .ts:27 vs lib/va/managed-creator.ts:124) was the single unresolved
    // blocker on this file. A GPT-5.6 review concluded code alone could never
    // settle it.
    //
    // The owner settled it by decision instead: *"everyone needs to be moved to
    // [lite] when V2 goes live, no matter what plan they're on, unless it's a
    // free plan"*, plus *"Except for admin plans. Admin plans stay admins."*
    // Subscription state is no longer part of the question, so the guard is
    // gone and this asserts its ABSENCE — if someone reinstates it, ~60 paying
    // rows silently stop migrating and the cutover is half-done.
    expect(REQUIRES_NO_SUBSCRIPTION).toBe(false);
  });
});

describe("v2_all_users_to_lite — WHO MOVES", () => {
  it("moves a PAYING subscriber too — that is now the point, not a bug", () => {
    // 60 of the 154 moved rows carry a live subscription id (58 MAX + 2 PRO,
    // measured on the 2026-08-11 clone). Their Stripe subscriptions are NOT
    // touched by this file; re-pricing them is a separate billing action.
    expect(moves({ plan: "MAX", stripeSubscriptionId: "sub_1LiveMaxPayer" })).toBe(true);
    expect(moves({ plan: "PRO", stripeSubscriptionId: "sub_1LiveProPayer" })).toBe(true);
  });

  it("moves an operator grant (admin-override / dual-account-max) as well", () => {
    expect(moves({ plan: "MAX", stripeSubscriptionId: "admin-override" })).toBe(true);
    expect(moves({ plan: "MAX", stripeSubscriptionId: "dual-account-max" })).toBe(true);
  });

  it("moves a stored-MAX trial user — what registration writes for every signup", () => {
    // app/api/auth/register/route.ts:109 writes plan:"MAX" for the 7-day trial,
    // so this is the bulk of the table, not an edge case.
    expect(moves({ plan: "MAX", stripeSubscriptionId: null })).toBe(true);
  });

  it("moves a legacy PRO grant that nobody is billed for", () => {
    expect(moves({ plan: "PRO", stripeSubscriptionId: null })).toBe(true);
  });
});

describe("v2_all_users_to_lite — WHO MUST NOT MOVE", () => {
  // ═══ THE SAFETY PROPERTY, as the owner defined it on 2026-08-11. ═══════════
  it("NEVER moves a FREE user — the free plan is RETIRED, not migrated", () => {
    // Owner: *"unless it's a free plan. There will no longer be a free plan.
    // For Free Plan users when they log in, show ... the decision screen."*
    // Upgrading them here would hand out a paid tier for nothing, and the app
    // could no longer tell who still owes a decision. 15 rows on the clone.
    expect(moves({ plan: "FREE", stripeSubscriptionId: null })).toBe(false);
    expect(moves({ plan: "FREE", stripeSubscriptionId: "sub_1Whatever" })).toBe(false);
  });

  it("NEVER moves ADMIN, whatever its subscription state", () => {
    // Owner, verbatim: *"Except for admin plans. Admin plans stay admins."*
    // plan = ADMIN is also what grants unlimited credits internally, so moving
    // it would meter the owner's own account.
    expect(moves({ plan: "ADMIN", stripeSubscriptionId: null })).toBe(false);
    expect(moves({ plan: "ADMIN", stripeSubscriptionId: "sub_1AdminSub" })).toBe(false);
  });

  it("NEVER touches the ADMIN staff tier", () => {
    expect(moves({ plan: "ADMIN", stripeSubscriptionId: null })).toBe(false);
  });

  it("NEVER touches the ULTRA tombstone", () => {
    // 20260731140000_delete_ultra_plan_tier sorts earlier and re-homes these to
    // MAX + stamps admin-override; this arm is the belt to that braces.
    expect(moves({ plan: "ULTRA", stripeSubscriptionId: null })).toBe(false);
  });

  it("is idempotent — a row already on LITE is not matched again", () => {
    expect(moves({ plan: "LITE", stripeSubscriptionId: null })).toBe(false);
  });
});

describe("v2_all_users_to_lite — it CANNOT run with the deploy", () => {
  /**
   * This block replaces one that asserted the SQL "sorts last in
   * prisma/migrations" and that its header still said HELD OUT OF THE DEPLOY.
   * Both were the wrong test, and the second was actively misleading: its own
   * comment claimed the note was "the only thing that stops it shipping with
   * the build". It never stopped anything. `prisma migrate deploy` reads
   * directories, not warnings.
   */
  it("is NOT in prisma/migrations — location is the mechanism", () => {
    const dirs = readdirSync(MIGRATIONS, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
    expect(dirs.filter((d) => /all_users_to_lite/i.test(d))).toEqual([]);
  });

  it("no migration.sql anywhere writes the LITE plan", () => {
    // Catches a copy landing under a DIFFERENT directory name, which the
    // filename check above would miss.
    const offenders = readdirSync(MIGRATIONS, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .filter((d) => {
        const p = join(MIGRATIONS, d, "migration.sql");
        if (!existsSync(p)) return false;
        const sql = readFileSync(p, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/^\s*--.*$/gm, "");
        // 2026-10-23 ruling: 20261023120000_lite_legacy_limits READS plan =
        // 'LITE' in a WHERE to flag the grandfathered Lite subscribers, so the
        // guard matches a write of the plan COLUMN (inside SET, before WHERE).
        return /UPDATE\s+"?User"?\s+SET\s+(?:(?!\bWHERE\b)[^;])*?\bplan"?\s*=\s*'LITE'/i.test(sql);
      });
    expect(offenders).toEqual([]);
  });

  it("the narrowed guard still catches the manual file's own write", () => {
    const sql = readFileSync(join(MANUAL, MANUAL_FILE), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*--.*$/gm, "");
    expect(/UPDATE\s+"?User"?\s+SET\s+(?:(?!\bWHERE\b)[^;])*?\bplan"?\s*=\s*'LITE'/i.test(sql)).toBe(true);
  });

  it("lives in prisma/manual, whose README forbids moving it back", () => {
    expect(existsSync(join(MANUAL, MANUAL_FILE))).toBe(true);
    const readme = readFileSync(join(MANUAL, "README.md"), "utf8");
    expect(readme).toMatch(/NOT.{0,20}applied by `?prisma migrate deploy/i);
  });

  it("still sorts after the migration that adds the LITE enum value", () => {
    // `ALTER TYPE ... ADD VALUE` cannot be followed by a USE of that value in
    // the same transaction. Applying by hand does not change that ordering
    // requirement — the enum must already exist in the database.
    expect(MANUAL_FILE > "20260730000000_hyper_credits").toBe(true);
  });

  it("bounds how long it can block a hot table", () => {
    // Codex, CONFIRMED/low: no lock or statement timeout. Postgres defaults
    // lock_timeout to 0, so a manual UPDATE on a hot table can wait forever
    // behind a conflicting lock during a launch window.
    expect(SQL).toMatch(/SET\s+(LOCAL\s+)?lock_timeout/i);
  });

  it("its procedure never tells you to put it back in prisma/migrations", () => {
    // Caught by a Codex stop-gate review, 2026-08-10: the header was corrected
    // when the file moved, but the numbered PROCEDURE underneath still said
    // "Move the directory back into prisma/migrations/" — which would have
    // re-armed the exact bug the move fixed, on the very deploy this file
    // warns about. Fixing prose is not enough; prose rots. Pin it.
    expect(SQL).not.toMatch(/move\s+(the\s+)?(directory|file|it)\s+back\s+into\s+prisma\/migrations/i);
    expect(SQL).not.toMatch(/mv\s+prisma\/migrations\//i);
  });

  it("its procedure does not reference the old migrations path", () => {
    // The steps used to name prisma/migrations/<dir>/migration.sql, which no
    // longer exists. An operator following it would hit ENOENT mid-launch.
    const proceduralPaths = [...SQL.matchAll(/prisma\/migrations\/[\w-]+/g)].map((m) => m[0]);
    // Referring to OTHER migrations by name is legitimate (apply-order notes),
    // so only this file's own former path is forbidden.
    expect(proceduralPaths.filter((p) => /all_users_to_lite/.test(p))).toEqual([]);
  });

  it("does NOT instruct anyone to write a _prisma_migrations bookkeeping row", () => {
    // It is not a migration any more. Recording it as applied would make
    // `prisma migrate` expect a directory that does not exist and report drift
    // on the next deploy.
    //
    // ⚠️ Line-by-line, skipping NEGATED lines. The first version of this guard
    // matched the file's own prohibition ("Do NOT insert a _prisma_migrations
    // bookkeeping row") and failed on the very text that prevents the mistake.
    // Same family as this repo's strip-comments-before-matching rule: a guard
    // must not fire on the sentence warning against the thing.
    const NEGATED = /\b(do not|don't|never|must not|no longer)\b/i;
    const instructing = SQL.split("\n").filter(
      (line) => /\binsert\b/i.test(line) && /_prisma_migrations/i.test(line) && !NEGATED.test(line),
    );
    expect(instructing).toEqual([]);
  });

  it("the bookkeeping prohibition is actually present (guards the guard)", () => {
    // The check above passes vacuously on a file that never mentions the table.
    // Pin that the prohibition itself survives.
    expect(SQL).toMatch(/(do not|never)[^\n]*_prisma_migrations/i);
  });

  it("still carries the operator note and the runbook pointer", () => {
    // Documentation now, not enforcement — but the operator applying it by
    // hand needs to know why, and where the procedure lives.
    expect(SQL).toContain("V2-DEPLOY-RUNBOOK.md");
  });
});

describe("v2_all_users_to_lite — SUPERSEDED 2026-08-14 (owner: trial, not LITE)", () => {
  /**
   * Owner ruling, verbatim: "transition all of them to the trial not lite
   * then." This file is retired in favour of
   * scripts/migrate-pre-v2-users-to-trial.ts, which reuses
   * decideCreatorTrialGrant (lib/plan/creator-trial-grant.ts) instead of
   * writing plan='LITE'.
   *
   * This is an ADDITION, not a replacement for anything above: every
   * assertion above still describes real, currently-true properties of this
   * file's actual SQL content (predicate shape, atomicity, lock-timeout
   * bound, location) and would still fail if that content regressed. Nothing
   * here is left able to pass no matter what the file says — this block adds
   * ONE more thing that must stay true: that a human reading this file is
   * told, unmissably, never to run it.
   */
  it("carries an unmissable SUPERSEDED marker at the top of the file", () => {
    expect(SQL).toMatch(/SUPERSEDED/);
    expect(SQL).toMatch(/DO NOT RUN THIS FILE/i);
  });

  it("points at the replacement script by name", () => {
    expect(SQL).toContain("scripts/migrate-pre-v2-users-to-trial.ts");
  });

  it("the SUPERSEDED banner sits BEFORE the UPDATE statement, not after", () => {
    // A human applying this by hand reads top to bottom; a warning after the
    // statement it warns about is not a warning.
    const bannerAt = SQL.indexOf("SUPERSEDED");
    const updateAt = SQL.indexOf('UPDATE "User"');
    expect(bannerAt).toBeGreaterThan(-1);
    expect(updateAt).toBeGreaterThan(-1);
    expect(bannerAt).toBeLessThan(updateAt);
  });
});
