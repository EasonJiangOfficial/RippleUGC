/**
 * Migration-guard tests for the creator-alert digest toggles.
 *
 * Both migrations must be ADDITIVE and DRIFT-SAFE:
 *  - guarded with IF NOT EXISTS (re-running against an already-migrated or
 *    manually-patched database is a no-op, never an error),
 *  - NOT NULL with DEFAULT true (existing rows keep receiving the digest —
 *    the feature ships opt-OUT),
 *  - exactly ONE statement per migration file (each change alone in its
 *    file, per the repo's migration convention),
 *  - no destructive verbs anywhere.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const MIGRATIONS = [
  {
    dir: "20260613000000_user_email_on_creator_alerts",
    table: "User",
  },
  {
    dir: "20260613010000_team_member_email_on_creator_alerts",
    table: "BrandTeamMember",
  },
] as const;

function loadSql(dir: string): string {
  return readFileSync(
    path.join(process.cwd(), "prisma", "migrations", dir, "migration.sql"),
    "utf8",
  );
}

describe.each(MIGRATIONS)(
  "migration $dir",
  ({ dir, table }) => {
    const sql = loadSql(dir);

    it(`adds ${table}.emailOnCreatorAlerts guarded, NOT NULL, DEFAULT true`, () => {
      const pattern = new RegExp(
        `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "emailOnCreatorAlerts" BOOLEAN NOT NULL DEFAULT true;`,
      );
      expect(sql).toMatch(pattern);
    });

    it("contains exactly ONE SQL statement and nothing destructive", () => {
      const statements = sql
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .split(";")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      expect(statements).toHaveLength(1);
      expect(sql).not.toMatch(/\b(DROP|DELETE|TRUNCATE|UPDATE)\b/i);
    });
  },
);
