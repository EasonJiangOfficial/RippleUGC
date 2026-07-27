/**
 * Guard on the grandfathering migration's PREDICATE.
 *
 * `20260726150000_grandfather_popular_creators` is a one-shot data migration
 * that stamps `promotedByAdmin = true` on the creators who were popular under
 * the old view-based rule. It runs once against production and can never be
 * re-run to fix a mistake, so its WHERE clause is asserted here rather than
 * trusted to review. Two arms in particular are load-bearing and are the sort
 * of thing a later "cleanup" would drop:
 *
 *   excludedByAdmin = false   the 18 creators the owner named for removal must
 *                             NOT be quietly restored to the page.
 *   username NOT LIKE 'ref:%' the 44 unresolved-handle placeholders must NOT
 *                             be made permanently popular, because a separate
 *                             branch is repairing them and a promotion stamp
 *                             would outlive that repair.
 *
 * A migration cannot be executed here (`.env.local` points at PRODUCTION), so
 * this reads the checked-in SQL. That is a real guard: the file is the
 * artifact that ships.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

const SQL = readFileSync(
  join(
    process.cwd(),
    "prisma",
    "migrations",
    "20260726150000_grandfather_popular_creators",
    "migration.sql",
  ),
  "utf8",
);

/** The statement only, with comments stripped and whitespace normalised. */
const STATEMENT = SQL.split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join(" ")
  .replace(/\s+/g, " ")
  .trim();

describe("grandfather_popular_creators migration", () => {
  it("stamps promotedByAdmin on PublicCreator", () => {
    expect(STATEMENT).toContain('UPDATE "PublicCreator"');
    expect(STATEMENT).toContain('SET "promotedByAdmin" = true');
  });

  it("targets the LIVE page (isPopular), not everything over the view bar", () => {
    // A bar-based predicate would silently drop creators whose denormalized
    // maxVideoViews has drifted understated — a known, measured condition.
    expect(STATEMENT).toContain('"isPopular" = true');
    expect(STATEMENT).not.toContain("maxVideoViews");
  });

  it("EXCLUDES the creators an admin already removed", () => {
    expect(STATEMENT).toContain('"excludedByAdmin" = false');
  });

  it("EXCLUDES unresolved ref: placeholder handles", () => {
    expect(STATEMENT).toContain(`"username" NOT LIKE 'ref:%'`);
  });

  it("is idempotent — re-running writes nothing", () => {
    expect(STATEMENT).toContain('"promotedByAdmin" = false');
  });

  it("is ONE atomic statement (no index build to break the transaction)", () => {
    const statements = STATEMENT.split(";").filter((s) => s.trim().length > 0);
    expect(statements).toHaveLength(1);
    // CREATE INDEX CONCURRENTLY cannot run inside a transaction block, so it
    // would have to live in its own migration file if it were ever needed.
    expect(STATEMENT.toUpperCase()).not.toContain("CONCURRENTLY");
    expect(STATEMENT.toUpperCase()).not.toContain("CREATE INDEX");
  });

  it("never DELETEs or DROPs anything", () => {
    const upper = STATEMENT.toUpperCase();
    expect(upper).not.toContain("DELETE");
    expect(upper).not.toContain("DROP");
    expect(upper).not.toContain("TRUNCATE");
  });
});
