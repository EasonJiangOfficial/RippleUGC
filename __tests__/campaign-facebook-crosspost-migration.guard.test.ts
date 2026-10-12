/**
 * prisma/migrations/20261012180000_campaign_boosted_facebook_crosspost — a SOURCE guard.
 *
 * Campaign.boostedFacebookCrosspost is the deal-level Facebook cross-post default.
 * New deals start ON (column default true). Existing BOOSTED deals must keep
 * today's effective behaviour, because a cross-posted Instagram post bills as 2
 * platforms: the backfill turns them OFF unless an admin had already turned the
 * old per-account flag on for the deal's live partner Instagram account. NORMAL
 * rows are never touched, so a later NORMAL-to-BOOSTED upgrade starts ON.
 * A FILE-CONTENT test: it opens no database.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const SQL = readFileSync(join(ROOT, "prisma/migrations/20261012180000_campaign_boosted_facebook_crosspost/migration.sql"), "utf8");
const STATEMENTS = SQL.split("\n").map(line => line.replace(/--.*$/, "")).join("\n").replace(/\s+/g, " ").trim();
const SCHEMA = readFileSync(join(ROOT, "prisma/schema.prisma"), "utf8");
const model = (name: string) => SCHEMA.match(new RegExp(`\\nmodel ${name} \\{[\\s\\S]*?\\n\\}`))?.[0] ?? "";

describe("Campaign.boostedFacebookCrosspost migration", () => {
  it("adds ONE NOT NULL DEFAULT true column on Campaign", () => {
    expect(STATEMENTS).toContain(`ALTER TABLE "Campaign" ADD COLUMN "boostedFacebookCrosspost" BOOLEAN NOT NULL DEFAULT true;`);
    expect(STATEMENTS.match(/ALTER TABLE/g)).toHaveLength(1);
  });

  it("backfills OFF for BOOSTED deals only, unless the live partner Instagram account was already ON", () => {
    const updates = STATEMENTS.match(/UPDATE [^;]+;/g) ?? [];
    expect(updates).toHaveLength(1);
    const update = updates[0];
    expect(update).toMatch(/^UPDATE "Campaign" c SET "boostedFacebookCrosspost" = false WHERE c\."fulfilment" = 'BOOSTED' AND NOT EXISTS \(/);
    for (const clause of [
      `a."campaignId" = c."id"`, `a."platform" = 'INSTAGRAM'`, `a."provider" = 'PARTNER'`,
      `a."disconnectedAt" IS NULL`, `a."boostedFacebookCrosspost" = true`,
    ]) expect(update).toContain(clause);
    // Never sets true, never touches NORMAL rows, never rewrites post targets.
    expect(STATEMENTS).not.toMatch(/SET "boostedFacebookCrosspost" = true/);
    expect(STATEMENTS).not.toMatch(/'NORMAL'/);
    expect(STATEMENTS).not.toMatch(/"PostTarget"|"ScheduledPost"/);
  });

  it("does not drop the retired ConnectedAccount column (a later migration does)", () => {
    expect(STATEMENTS).not.toMatch(/DROP/i);
  });

  it("schema matches the DDL: Campaign default true, ConnectedAccount column kept and marked deprecated", () => {
    expect(model("Campaign")).toMatch(/\n\s*boostedFacebookCrosspost\s+Boolean\s+@default\(true\)\n/);
    const account = model("ConnectedAccount");
    expect(account).toMatch(/DEPRECATED 2026-10-12: superseded by Campaign\.boostedFacebookCrosspost\.[^\n]*\n\s*boostedFacebookCrosspost\s+Boolean\?\n/);
  });
});

/**
 * 20261012210000_boosted_facebook_crosspost_default_on — owner 2026-10-12: "it
 * should be enabled be defulat and be opt out". Reverses the OFF backfill above
 * for existing BOOSTED deals only; creators opt out on the deal page.
 */
describe("boosted Facebook cross-post: default ON for existing boosted deals", () => {
  const ON_SQL = readFileSync(join(ROOT, "prisma/migrations/20261012210000_boosted_facebook_crosspost_default_on/migration.sql"), "utf8");
  const ON = ON_SQL.split("\n").map(line => line.replace(/--.*$/, "")).join("\n").replace(/\s+/g, " ").trim();

  it("is ONE update that turns BOOSTED deals ON and touches nothing else", () => {
    expect(ON).toBe(`UPDATE "Campaign" SET "boostedFacebookCrosspost" = true WHERE "fulfilment" = 'BOOSTED' AND "boostedFacebookCrosspost" = false;`);
    expect(ON).not.toMatch(/'NORMAL'|"PostTarget"|"ScheduledPost"|ALTER|DROP|DELETE/i);
  });
});
