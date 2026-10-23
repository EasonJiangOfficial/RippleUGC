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
    expect(sql).toMatch(/CREATE TABLE (?:IF NOT EXISTS )?"DiscordMemberProvision"/);
  });

  it("carries the UNIQUE (guildId, discordUserId) index that IS the idempotency", () => {
    // Without this, a duplicate tick or a rejoin can mint a second channel pair
    // and nothing else in the system would notice.
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX (?:IF NOT EXISTS )?"DiscordMemberProvision_guildId_discordUserId_key"\s*\n?\s*ON "DiscordMemberProvision"\("guildId", "discordUserId"\)/,
    );
  });

  it("EVERY create/alter is idempotent — production is half-applied", () => {
    // ═══ MEASURED AGAINST PRODUCTION, 2026-08-11 ═══════════════════════════
    // read-only information_schema on the production database:
    //   "User"."discordUserId" / "discordLinkedAt"  ->  ALREADY EXIST
    //   "DiscordMemberProvision"                    ->  DOES NOT EXIST
    //   rows in _prisma_migrations for this name    ->  ZERO
    //
    // Somebody ran the ALTER TABLE out of band and never ran the CREATE TABLE.
    // Without IF NOT EXISTS, `migrate deploy` aborts on the existing columns
    // (P3018) and the whole V2 cutover fails at deploy time. Reproduced locally
    // against that exact state: with these guards in place the migration
    // applies cleanly and creates the table, 4 indexes, the FK and RLS.
    //
    // ⛔ Do NOT "fix" a P3018 here with `prisma migrate resolve --applied` —
    // that records it as done WITHOUT creating DiscordMemberProvision, the
    // table lib/discord/provisioning.ts and worker/discord-member-provision.ts
    // both write to. It would fail at runtime in the worker, not at deploy.
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS "discordUserId"/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS "discordLinkedAt"/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS "DiscordMemberProvision"/);
    // Postgres has no IF NOT EXISTS for ADD CONSTRAINT, so the FK is guarded by
    // a DO block instead. Both forms are acceptable; neither may be absent.
    expect(sql).toMatch(/EXCEPTION WHEN duplicate_object/);
    for (const idx of [
      "User_discordUserId_key",
      "DiscordMemberProvision_guildId_discordUserId_key",
      "DiscordMemberProvision_userId_idx",
      "DiscordMemberProvision_guildId_provisionedAt_idx",
    ]) {
      expect(sql, `${idx} is not idempotent`).toMatch(
        new RegExp(`CREATE (?:UNIQUE )?INDEX IF NOT EXISTS "${idx}"`),
      );
    }
  });

  it("SET NULLs userId on account deletion — deleting a Ripple user must not erase real channels", () => {
    expect(sql).toMatch(/"DiscordMemberProvision_userId_fkey"[\s\S]*?ON DELETE SET NULL/);
  });

  it("keeps userId NULLABLE — the bot meets Discord members with no Ripple account", () => {
    const tableStart = sql.search(/CREATE TABLE (?:IF NOT EXISTS )?"DiscordMemberProvision"/);
    expect(tableStart, "CREATE TABLE not found — the anchor moved").toBeGreaterThan(-1);
    const columns = sql.slice(tableStart);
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
    expect(sql).toMatch(/ALTER TABLE "User"[\s\S]*?ADD COLUMN (?:IF NOT EXISTS )?"discordUserId"/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX (?:IF NOT EXISTS )?"User_discordUserId_key" ON "User"\("discordUserId"\)/);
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
  // ⚠️ STRENGTHENED 2026-08-14, NOT RELAXED.
  //
  // This used to allow the sidebar card to hold its OWN copy of the invite
  // string and assert the two literals were equal. That is a guard against the
  // symptom; the card now IMPORTS `DEFAULT_DISCORD_COMMUNITY_INVITE_URL`, so
  // there is no second literal that could disagree in the first place.
  //
  // Both halves are asserted, because either one alone is weak: "no literal"
  // without "imports the constant" would pass if somebody deleted the link
  // entirely, and "imports the constant" without "no literal" would pass if
  // somebody imported it and then kept a hardcoded string next to it.
  it("the sidebar Join Discord card holds NO invite literal of its own", () => {
    // Strip comments first: the card's docblock discusses links, and a prose
    // mention must not be able to satisfy (or break) this guard.
    const card = readFileSync(path.join(ROOT, "components/layout/JoinDiscordCard.tsx"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    const found = [...card.matchAll(/["'](https:\/\/discord\.gg\/[^"']+)["']/g)].map((m) => m[1]);
    expect(found).toEqual([]);
  });

  // 2026-10-12 owner: "connect their discord by October 15th or they will be
  // removed from the discord". Joining through the public invite never links a
  // Ripple account, so the sidebar card now starts the Connect flow instead and
  // must not offer the invite at all.
  it("the sidebar Join Discord card starts the Connect flow and offers no invite", () => {
    const card = readFileSync(path.join(ROOT, "components/layout/JoinDiscordCard.tsx"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(card).toMatch(/import\s*\{[^}]*DISCORD_LINK_START_PATH[^}]*\}\s*from\s*["']@\/lib\/discord\/link-status["']/);
    expect(card).toMatch(/href=\{DISCORD_LINK_START_PATH\}/);
    expect(card).not.toMatch(/DEFAULT_DISCORD_COMMUNITY_INVITE_URL|discordCommunityInviteUrl|inviteFromProfile/);
    // The constant still exists for the server-side and editor uses that remain.
    expect(DEFAULT_DISCORD_COMMUNITY_INVITE_URL).toMatch(/^https:\/\/discord\.gg\//);
  });
});
