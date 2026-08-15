/**
 * Guard on U1 of tmp/PLAN-discord-trending-drops.md — the schema spine for
 * Discord trending-video drops (DiscordTrendingFeedConfig, DiscordTrendDelivery,
 * SiteSettings.trendingDropsEnabled).
 *
 * The properties pinned here are the ones a careless edit could silently
 * break without any other test noticing:
 *
 *   1. `@@unique([feedConfigId, mediaIdentity])` on DiscordTrendDelivery — THE
 *      idempotency key (plan §3, §4.3). Losing it turns the claim-then-send
 *      race guard into a plain INSERT: two concurrent claimers would both
 *      "win" and double-post into a customer's server.
 *   2. `@@unique([channelId])` on DiscordTrendingFeedConfig — the guard
 *      against two configs targeting the same channel (plan §5.1). Losing it
 *      re-opens the "channelId key would replay the whole backlog on a
 *      re-point" bug the plan explicitly chose NOT to have.
 *   3. `DiscordTrendingFeedConfig.lastDropDay` has NO write site outside the
 *      scheduled sweep — checked here as "no route/command file under
 *      lib/discord or app/api touches it", so U8's /trending build can't
 *      accidentally reintroduce a write path without this test noticing
 *      (plan §4.1: made structural, not a rule someone has to remember).
 *   4. `SiteSettings.trendingDropsEnabled` defaults FALSE in both the schema
 *      and the migration — shipping this migration must never start posting
 *      (plan §1.2, §7).
 *   5. Both new tables enable Row Level Security in the SAME migration
 *      (docs/SECURITY.md — prisma/__tests__/rls-new-table-guard.test.ts is
 *      the general sentinel; this test additionally names the two tables so
 *      a partial RLS block is caught with a specific message).
 *
 * Static read of the checked-in schema + migration files — no database.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";

const PRISMA_DIR = path.resolve(__dirname, "..");
const SCHEMA = readFileSync(path.join(PRISMA_DIR, "schema.prisma"), "utf8");

const MIG_DIR = path.join(
  PRISMA_DIR,
  "migrations",
  "20260815130000_discord_trending_drops_spine",
);
const MIG_SQL_PATH = path.join(MIG_DIR, "migration.sql");

/** Comments are prose, not statements — strip before matching executable SQL. */
function stripSqlComments(sql: string): string {
  return sql
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

/** Extract one model block from schema.prisma by name (naive but sufficient
 *  — this file only ever needs the two new models, which have no nested
 *  braces of their own). */
function modelBlock(name: string): string {
  const re = new RegExp(`model\\s+${name}\\s*{([\\s\\S]*?)\\n}`, "m");
  const m = SCHEMA.match(re);
  expect(m, `model ${name} not found in schema.prisma`).toBeTruthy();
  return m![1];
}

describe("Discord trending-drops schema spine (U1)", () => {
  it("the migration directory exists", () => {
    expect(existsSync(MIG_SQL_PATH)).toBe(true);
  });

  const sql = stripSqlComments(readFileSync(MIG_SQL_PATH, "utf8"));

  describe("DiscordTrendDelivery — the idempotency + resume ledger", () => {
    const model = modelBlock("DiscordTrendDelivery");

    it("keys on (feedConfigId, mediaIdentity), NOT channelId or a row id", () => {
      expect(model).toMatch(/@@unique\(\[feedConfigId,\s*mediaIdentity\]\)/);
    });

    it("the migration creates the SAME unique index", () => {
      expect(sql).toMatch(
        /CREATE UNIQUE INDEX\s+"DiscordTrendDelivery_feedConfigId_mediaIdentity_key"\s+ON\s+"DiscordTrendDelivery"\("feedConfigId",\s*"mediaIdentity"\)/i,
      );
    });

    it("carries the three RESUME authority columns (branch on these, never on status)", () => {
      expect(model).toMatch(/discordMessageId\s+String\?/);
      expect(model).toMatch(/threadId\s+String\?/);
      expect(model).toMatch(/chunksSent\s+Int\s+@default\(0\)/);
    });

    it("mediaIdentity/sourceType/sourceId are plain strings — provenance, not a key type", () => {
      expect(model).toMatch(/mediaIdentity\s+String\b/);
      expect(model).toMatch(/sourceType\s+String\b/);
      expect(model).toMatch(/sourceId\s+String\b/);
    });

    it("status is the 9-value enum from the plan, defaulting to CLAIMED", () => {
      expect(model).toMatch(/status\s+DiscordTrendDeliveryStatus\s+@default\(CLAIMED\)/);
    });

    it("the enum has exactly the nine plan-specified values, in order", () => {
      const enumMatch = SCHEMA.match(/enum\s+DiscordTrendDeliveryStatus\s*{([\s\S]*?)}/);
      expect(enumMatch).toBeTruthy();
      const values = enumMatch![1]
        .split("\n")
        .map((l) => l.replace(/\/\/.*$/, "").trim())
        .filter(Boolean);
      expect(values).toEqual([
        "CLAIMED",
        "EMBED_SENT",
        "AWAITING_TRANSCRIPT",
        "THREAD_CREATED",
        "COMPLETE",
        "RETRYABLE",
        "BLOCKED_PERMISSION",
        "FAILED_TERMINAL",
        "UNKNOWN_SEND_RESULT",
      ]);
    });

    it("cascades on the config's deletion (deliveries are owned by the config)", () => {
      expect(model).toMatch(/onDelete:\s*Cascade/);
    });
  });

  describe("DiscordTrendingFeedConfig — cadence, not delivery", () => {
    const model = modelBlock("DiscordTrendingFeedConfig");

    it("channelId is @unique — one feed per channel", () => {
      expect(model).toMatch(/channelId\s+String\s+@unique/);
    });

    it("the migration creates the SAME unique index", () => {
      expect(sql).toMatch(
        /CREATE UNIQUE INDEX\s+"DiscordTrendingFeedConfig_channelId_key"\s+ON\s+"DiscordTrendingFeedConfig"\("channelId"\)/i,
      );
    });

    it("enabled defaults to false — opt-in, shipping the migration must not start posting", () => {
      expect(model).toMatch(/enabled\s+Boolean\s+@default\(false\)/);
    });

    it("has no guildId column — the guild is resolved, never duplicated (plan §5.2)", () => {
      expect(model).not.toMatch(/\bguildId\b/);
    });

    it("lastDropDay exists and is nullable Int (UTC day index, no timezone column)", () => {
      expect(model).toMatch(/lastDropDay\s+Int\?/);
    });
  });

  describe("lastDropDay is structurally cadence-only — no /trending write path", () => {
    // The plan's structural claim (§4.1) is that /trending has NO code path
    // that writes lastDropDay. U7 (worker/trending-drops.ts's scheduled
    // sweep, runTrendingDropSweep) is now the ONE deliberate writer — see
    // that module's doc comment. Everything else scanned here — every other
    // file under lib/discord, app/api, and worker (INCLUDING U8's /trending
    // command, lib/discord/commands/handle.ts) — must still show zero
    // writes. This is not a broadened exception: it names the single real
    // owner explicitly rather than turning the check off, so a write
    // introduced anywhere else (including a future U8 regression) is still
    // caught immediately.
    it("no source file OTHER than the scheduled sweep assigns lastDropDay", () => {
      const roots = [
        path.resolve(PRISMA_DIR, "..", "lib", "discord"),
        path.resolve(PRISMA_DIR, "..", "app", "api"),
        path.resolve(PRISMA_DIR, "..", "worker"),
      ];
      // THE ONE legitimate writer (plan §4.1 / §8.1) — named explicitly so
      // this allowlist can never silently grow to cover a second file.
      const ALLOWED_WRITER = path.resolve(PRISMA_DIR, "..", "worker", "trending-drops.ts");
      const offenders: string[] = [];
      const walk = (dir: string) => {
        if (!existsSync(dir)) return;
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            // Test files legitimately ASSERT on lastDropDay (e.g. "the sweep
            // stamped lastDropDay: TODAY") without being a production write
            // site — this guard is about real code paths, not about test
            // expectations that happen to name the field.
            if (entry.name === "__tests__") continue;
            walk(full);
          } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
            if (full === ALLOWED_WRITER) continue;
            const contents = readFileSync(full, "utf8");
            if (/lastDropDay\s*[:=]/.test(contents)) offenders.push(full);
          }
        }
      };
      for (const r of roots) walk(r);
      expect(
        offenders,
        `lastDropDay must be written ONLY by the scheduled sweep (worker/trending-drops.ts). ` +
          `Found a write in: ${offenders.join(", ")}`,
      ).toEqual([]);
    });

    it("the scheduled sweep module itself still writes lastDropDay (sanity — the allowlist isn't stale)", () => {
      const contents = readFileSync(
        path.resolve(PRISMA_DIR, "..", "worker", "trending-drops.ts"),
        "utf8",
      );
      expect(/lastDropDay\s*[:=]/.test(contents)).toBe(true);
    });
  });

  describe("SiteSettings.trendingDropsEnabled — the platform kill switch", () => {
    it("the schema defaults the column to FALSE (feature off until an admin opts in)", () => {
      const field = SCHEMA.split("\n").find((l) =>
        l.includes("trendingDropsEnabled Boolean"),
      );
      expect(field).toBeDefined();
      expect(field).toMatch(/Boolean\s+@default\(false\)/);
    });

    it("the migration adds the column NOT NULL DEFAULT false", () => {
      expect(sql).toMatch(
        /ALTER TABLE\s+"SiteSettings"\s+ADD COLUMN\s+"trendingDropsEnabled"\s+BOOLEAN\s+NOT NULL\s+DEFAULT\s+false/i,
      );
    });

    it("never SETs the seeded singleton to true", () => {
      const updates = sql
        .split(";")
        .filter((stmt) => /UPDATE\s+"SiteSettings"/i.test(stmt))
        .filter((stmt) => /trendingDropsEnabled/i.test(stmt));
      expect(updates).toEqual([]);
    });
  });

  describe("Row Level Security — both new tables, same migration", () => {
    it("enables RLS on DiscordTrendingFeedConfig", () => {
      expect(sql).toMatch(
        /ENABLE ROW LEVEL SECURITY[\s\S]*?DiscordTrendingFeedConfig|DiscordTrendingFeedConfig[\s\S]*?ENABLE ROW LEVEL SECURITY/,
      );
      expect(sql).toMatch(/ARRAY\[[^\]]*'DiscordTrendingFeedConfig'[^\]]*\]/);
    });

    it("enables RLS on DiscordTrendDelivery", () => {
      expect(sql).toMatch(/ARRAY\[[^\]]*'DiscordTrendDelivery'[^\]]*\]/);
    });

    it("creates no POLICY — RLS-enabled-with-no-policy means owner/bypassrls only", () => {
      expect(sql).not.toMatch(/CREATE POLICY/i);
    });
  });

  describe("apply order", () => {
    it("sorts after every migration that existed before it", () => {
      // ⚠️ THIS USED TO ASSERT "I AM THE LAST DIRECTORY", which pinned the
      // whole tree rather than this migration: every later migration broke it
      // (20260816090000_edit_request_revision was the first). What this
      // migration actually needs is that nothing it depends on applies AFTER
      // it, so compare against its predecessors and ignore its successors.
      const SELF = "20260815130000_discord_trending_drops_spine";
      const dirs = readdirSync(path.join(PRISMA_DIR, "migrations"), {
        withFileTypes: true,
      })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .filter((n) => /^\d{14}_/.test(n))
        .sort();

      expect(dirs).toContain(SELF);
      const earlier = dirs.slice(0, dirs.indexOf(SELF));
      // Not vacuous: this migration is not the first in the tree.
      expect(earlier.length).toBeGreaterThan(0);
      for (const name of earlier) {
        expect(name.slice(0, 14) < SELF.slice(0, 14)).toBe(true);
      }
    });
  });
});
