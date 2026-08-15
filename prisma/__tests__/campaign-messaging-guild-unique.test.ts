/**
 * ⛔ ONE DISCORD GUILD BELONGS TO AT MOST ONE ORG — ENFORCED BY THE DATABASE.
 *
 * `CampaignMessaging.guildId` used to carry a NON-unique index, and the comment
 * next to it argued that ambiguity should be handled in application code
 * (lib/discord/commands/guild-org.ts refuses a multi-org answer). That reading
 * was wrong in one direction it did not consider: refusing to ANSWER is not the
 * same as refusing to STORE. A second org that binds a guild it does not own
 * still gets a row, and that row is read by more than the slash-command
 * resolver — lib/community/discord-digest.ts and lib/alerts/discord-ping.ts
 * both post into `guildId`'s channels from the OWNING org's side. So the
 * duplicate row is not "ambiguous data the resolver skips", it is a second
 * tenant holding a live handle on somebody else's server.
 *
 * The route-level checks (Discord's OAuth grant; the guild owner's snowflake)
 * are the primary defence. This index is the one that still holds if those
 * regress, and it is the only one that holds against two requests racing.
 *
 * ═══ SAFE TO APPLY ═════════════════════════════════════════════════════════
 * Checked against the local production clone (`ripple_dev`, docker
 * `ripple-local-pg17`) before writing the migration:
 *
 *     SELECT "guildId", count(*) FROM "CampaignMessaging"
 *      WHERE "guildId" IS NOT NULL GROUP BY 1 HAVING count(*) > 1;
 *     -- 0 rows (2 guild-bearing rows total, 2 distinct guilds, 2 distinct orgs)
 *
 * NULLs stay distinct in Postgres, so every SLACK row (guildId NULL) is
 * unaffected — that is why the migration must NOT use NULLS NOT DISTINCT.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..", "..");
const schema = readFileSync(path.join(ROOT, "prisma", "schema.prisma"), "utf8");
const migration = readFileSync(
  path.join(
    ROOT,
    "prisma",
    "migrations",
    "20260816110000_campaign_messaging_guild_unique",
    "migration.sql",
  ),
  "utf8",
);

/** The `model CampaignMessaging { … }` block, isolated from its siblings. */
function campaignMessagingModel(): string {
  const m = schema.match(/\nmodel CampaignMessaging \{[\s\S]*?\n\}/);
  expect(m).not.toBeNull();
  return m![0];
}

describe("CampaignMessaging.guildId is unique", () => {
  it("is declared @@unique in the Prisma schema", () => {
    expect(campaignMessagingModel()).toMatch(/@@unique\(\[guildId\]\)/);
  });

  it("no longer carries the plain non-unique index it replaced", () => {
    // A unique index serves the reverse guild -> org lookup just as well, so
    // keeping both would be a second index for nothing.
    expect(campaignMessagingModel()).not.toMatch(/@@index\(\[guildId\]\)/);
  });

  it("has a matching, idempotent migration", () => {
    expect(migration).toMatch(/CREATE UNIQUE INDEX/i);
    expect(migration).toMatch(/IF NOT EXISTS/i);
    expect(migration).toMatch(/"CampaignMessaging"\s*\(\s*"guildId"\s*\)/);
  });

  it("drops the old non-unique index, so the table is not left with both", () => {
    expect(migration).toMatch(/DROP INDEX IF EXISTS "CampaignMessaging_guildId_idx"/i);
  });

  it("is ADDITIVE — it never deletes rows and never adds NOT NULL", () => {
    // Slack rows and never-connected brands both hold guildId NULL.
    expect(migration).not.toMatch(/\bDELETE\b/i);
    expect(migration).not.toMatch(/\bDROP TABLE\b/i);
    expect(migration).not.toMatch(/\bDROP COLUMN\b/i);
    expect(migration).not.toMatch(/SET NOT NULL/i);
    expect(campaignMessagingModel()).toMatch(/guildId\s+String\?/);
  });

  it("keeps NULLs distinct — every SLACK row has a NULL guildId", () => {
    // `NULLS NOT DISTINCT` (PG15+) would collapse every Slack-only connection
    // into a single allowed row and break the whole Slack integration.
    expect(migration).not.toMatch(/NULLS NOT DISTINCT/i);
  });
});
