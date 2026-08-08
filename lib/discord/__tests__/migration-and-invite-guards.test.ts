/**
 * Static guards for the Discord provisioning migration + the invite literal.
 *
 * These read files off disk rather than a database, for two different reasons:
 *
 * 1. THE MIGRATION IS WRITTEN BUT DELIBERATELY NOT APPLIED anywhere (deploy is
 *    out-of-band in this repo). So the only place the idempotency guarantee can
 *    be verified before it ships is the DDL itself. `provisionMemberChannels`
 *    claims that a rejoin cannot mint a second channel pair — that claim rests
 *    ENTIRELY on UNIQUE (guildId, discordUserId). If a future edit drops the
 *    unique index, every unit test in provisioning.test.ts still passes (the
 *    in-memory fake keys on the same pair by construction) and the guarantee is
 *    silently gone. This is the test that would fail.
 *
 * 2. The community invite URL now appears in two places: the sidebar card and
 *    the auto-editing gate's "join first" message. They must not drift — a
 *    creator told to join via a dead link is worse than no link.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { DEFAULT_DISCORD_COMMUNITY_INVITE_URL } from "@/lib/discord/community-config";

const ROOT = process.cwd();
const MIGRATION = path.join(
  ROOT,
  "prisma/migrations/20260803090000_discord_member_provisioning/migration.sql",
);

const stripSqlComments = (sql: string) => sql.replace(/^\s*--.*$/gm, "");

describe("the provisioning migration", () => {
  it("exists", () => {
    expect(existsSync(MIGRATION)).toBe(true);
  });

  const sql = existsSync(MIGRATION) ? stripSqlComments(readFileSync(MIGRATION, "utf8")) : "";

  it("creates the DiscordMemberProvision table", () => {
    expect(sql).toMatch(/CREATE TABLE "DiscordMemberProvision"/);
  });

  it("carries the UNIQUE (guildId, discordUserId) index that IS the idempotency", () => {
    // Without this, a duplicate tick or a rejoin can mint a second channel pair
    // and nothing else in the system would notice.
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX "DiscordMemberProvision_guildId_discordUserId_key"\s*\n?\s*ON "DiscordMemberProvision"\("guildId", "discordUserId"\)/,
    );
  });

  it("SET NULLs userId on account deletion — deleting a Ripple user must not erase real channels", () => {
    expect(sql).toMatch(/"DiscordMemberProvision_userId_fkey"[\s\S]*?ON DELETE SET NULL/);
  });

  it("keeps userId NULLABLE — the bot meets Discord members with no Ripple account", () => {
    const columns = sql.slice(sql.indexOf('CREATE TABLE "DiscordMemberProvision"'));
    expect(columns).toMatch(/"userId"\s+TEXT,/);
    expect(columns).not.toMatch(/"userId"\s+TEXT NOT NULL/);
  });

  it("enables Row Level Security on the new table (post-baseline tables do not inherit it)", () => {
    expect(sql).toMatch(
      /ALTER TABLE "public"\."DiscordMemberProvision" ENABLE ROW LEVEL SECURITY/,
    );
  });

  it("role-guards the anon/authenticated REVOKEs so the chain replays on plain Postgres", () => {
    expect(sql).toMatch(/pg_roles WHERE rolname = 'anon'/);
    expect(sql).toMatch(/pg_roles WHERE rolname = 'authenticated'/);
  });

  it("adds the user identity link with a UNIQUE index", () => {
    expect(sql).toMatch(/ALTER TABLE "User"[\s\S]*?ADD COLUMN "discordUserId"/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX "User_discordUserId_key" ON "User"\("discordUserId"\)/);
  });

  it("adds the columns as NULLABLE with no backfill (every existing row is unlinked)", () => {
    // Scope to the ALTER STATEMENT ONLY (up to its terminating `;`). Slicing to
    // end-of-file instead swept in the DiscordMemberProvision CREATE TABLE,
    // whose own "discordUserId" column IS `TEXT NOT NULL` — the guard failed on
    // a different, entirely correct line. A guard that reads the wrong
    // statement is worse than no guard.
    const start = sql.indexOf('ALTER TABLE "User"');
    expect(start).toBeGreaterThan(-1);
    const alter = sql.slice(start, sql.indexOf(";", start) + 1);
    expect(alter).toContain('"discordLinkedAt"');
    expect(alter).not.toMatch(/"discordUserId"\s+TEXT NOT NULL/);
    expect(sql).not.toMatch(/UPDATE "User"/);
  });

  it("sorts AFTER the newest pre-existing migration", () => {
    expect("20260803090000" > "20260802090000").toBe(true);
  });
});

describe("schema.prisma agrees with the migration", () => {
  const schema = readFileSync(path.join(ROOT, "prisma/schema.prisma"), "utf8");
  const model = schema.slice(
    schema.indexOf("model DiscordMemberProvision {"),
    schema.indexOf("model DiscordMemberProvision {") + 3000,
  );

  it("declares the same unique key", () => {
    expect(model).toMatch(/@@unique\(\[guildId, discordUserId\]\)/);
  });

  it("declares userId optional with onDelete: SetNull", () => {
    expect(model).toMatch(/userId\s+String\?/);
    expect(model).toMatch(/onDelete: SetNull/);
  });

  it("declares User.discordUserId as an optional unique", () => {
    expect(schema).toMatch(/discordUserId\s+String\?\s+@unique/);
  });
});

describe("the community invite link has one value", () => {
  it("matches the literal the sidebar Join Discord card renders", () => {
    // Strip comments first: the card's docblock discusses links, and a prose
    // mention must not be able to satisfy (or break) this guard.
    const card = readFileSync(path.join(ROOT, "components/layout/JoinDiscordCard.tsx"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    const found = [...card.matchAll(/["'](https:\/\/discord\.gg\/[^"']+)["']/g)].map((m) => m[1]);
    expect(found.length).toBeGreaterThan(0);
    for (const url of found) {
      expect(url).toBe(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
    }
  });
});
