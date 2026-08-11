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
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

const DIR = "20260814120000_v2_all_users_to_lite";
const MIGRATIONS = join(process.cwd(), "prisma", "migrations");

const SQL = readFileSync(join(MIGRATIONS, DIR, "migration.sql"), "utf8");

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

  it("carries the subscription guard at all", () => {
    // Asserted on its own so a deletion reports as "the guard is gone" rather
    // than only as a downstream fixture failure.
    expect(REQUIRES_NO_SUBSCRIPTION).toBe(true);
  });
});

describe("v2_all_users_to_lite — WHO MOVES", () => {
  it("moves a FREE user (lapsed trial that chose Free, provisioned coaching account)", () => {
    expect(moves({ plan: "FREE", stripeSubscriptionId: null })).toBe(true);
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
  // ═══ THE SAFETY PROPERTY. Each of these is money or an operator decision. ═══
  it("NEVER downgrades a live paying subscriber", () => {
    expect(moves({ plan: "PRO", stripeSubscriptionId: "sub_1LiveProPayer" })).toBe(false);
    expect(moves({ plan: "MAX", stripeSubscriptionId: "sub_1LiveMaxPayer" })).toBe(false);
  });

  it("NEVER downgrades a grandfathered legacy-price subscriber", () => {
    // Renewing on a RETIRED Stripe price id at $49 (cbf0bd33 / 11c89641). The
    // row looks like any other MAX except that it is paid for.
    expect(moves({ plan: "MAX", stripeSubscriptionId: "sub_1Grandfathered" })).toBe(false);
  });

  it("NEVER downgrades an operator grant (admin-override / dual-account-max)", () => {
    expect(moves({ plan: "MAX", stripeSubscriptionId: "admin-override" })).toBe(false);
    expect(moves({ plan: "MAX", stripeSubscriptionId: "dual-account-max" })).toBe(false);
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

describe("v2_all_users_to_lite — apply order", () => {
  it("sorts AFTER the migration that adds the LITE enum value", () => {
    // `ALTER TYPE ... ADD VALUE` cannot be followed by a USE of that value in
    // the same transaction, so the write must live in a later file.
    expect(DIR > "20260730000000_hyper_credits").toBe(true);
  });

  it("sorts last in prisma/migrations", () => {
    const dirs = readdirSync(MIGRATIONS, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    expect(dirs[dirs.length - 1]).toBe(DIR);
  });

  it("documents that it is HELD OUT of the deploy and applied by hand", () => {
    // The old build 500s on a LITE row (main's PLAN_LIMITS has no LITE key and
    // getPlanStatus dereferences it unguarded), and `prisma migrate deploy`
    // runs BEFORE `next build`. Losing this note loses the only thing that
    // stops it shipping with the build.
    expect(SQL).toMatch(/HELD OUT OF THE DEPLOY/i);
    expect(SQL).toContain("V2-DEPLOY-RUNBOOK.md");
  });
});
