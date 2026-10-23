/**
 * 20261022120000_discord_trending_feed_one_per_org — the community "Inspo
 * channel" migration. One feed per org (the link row), and the HTTP status
 * that stopped a feed (the leader's chip). Static checks of the schema and
 * the SQL; the QA lane applies it for real
 * (__tests__/qa/community-inspo-channel/ci-01-one-feed-per-org.db.test.ts).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..", "..");
const schema = readFileSync(path.join(ROOT, "prisma", "schema.prisma"), "utf8");
const migration = readFileSync(
  path.join(ROOT, "prisma", "migrations", "20261022120000_discord_trending_feed_one_per_org", "migration.sql"),
  "utf8",
);
/** The SQL with its comments stripped, so prose can't satisfy or trip a check. */
const sql = migration
  .split("\n")
  .filter((l) => !l.trim().startsWith("--"))
  .join("\n");

function feedModel(): string {
  const m = schema.match(/\nmodel DiscordTrendingFeedConfig \{[\s\S]*?\n\}/);
  expect(m).not.toBeNull();
  return m![0];
}

describe("DiscordTrendingFeedConfig: one feed per org", () => {
  it("is declared @@unique([brandId]) in the schema, and brandId stays nullable (Ripple's own feed)", () => {
    expect(feedModel()).toMatch(/@@unique\(\[brandId\]\)/);
    expect(feedModel()).toMatch(/\bbrandId\s+String\?/);
  });

  it("creates the SAME unique index, idempotently", () => {
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS "DiscordTrendingFeedConfig_brandId_key"\s+ON "DiscordTrendingFeedConfig"\("brandId"\)/,
    );
  });

  it("keeps NULLs distinct — Ripple's own feed is the brandId NULL row", () => {
    expect(sql).not.toMatch(/NULLS NOT DISTINCT/i);
  });

  it("still has no guildId column: the server is resolved from the org's connection", () => {
    expect(feedModel()).not.toMatch(/\bguildId\b/);
  });
});

describe("DiscordTrendingFeedConfig.blockedCode", () => {
  it("is a nullable Int in the schema and a guarded nullable INTEGER in the SQL", () => {
    expect(feedModel()).toMatch(/\bblockedCode\s+Int\?/);
    expect(sql).toMatch(/ALTER TABLE "DiscordTrendingFeedConfig" ADD COLUMN IF NOT EXISTS "blockedCode" INTEGER;/);
  });
});

describe("the migration is strictly additive", () => {
  it("drops nothing, deletes nothing, updates nothing, adds no NOT NULL", () => {
    expect(sql).not.toMatch(/\bDROP\b/i);
    expect(sql).not.toMatch(/\bDELETE\b/i);
    expect(sql).not.toMatch(/\bUPDATE\b/i);
    expect(sql).not.toMatch(/\bNOT NULL\b/i);
  });

  it("carries the duplicate pre-check an operator runs before deploy", () => {
    expect(migration).toContain('SELECT "brandId", count(*) FROM "DiscordTrendingFeedConfig"');
  });
});
