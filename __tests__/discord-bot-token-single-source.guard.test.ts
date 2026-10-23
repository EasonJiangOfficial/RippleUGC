/**
 * ONE WAY TO READ A DISCORD BOT TOKEN.
 *
 * Ripple runs one shared bot. Install stores an AES copy of env
 * DISCORD_BOT_TOKEN on each CampaignMessaging row, and that copy goes stale on
 * a rotation. On 2026-10-22 every call that decrypted it got 401: the
 * trending-feed and Inspo pickers listed nothing, and pings, digests and
 * approval sends to community servers failed. lib/messaging/discord-bot-token.ts
 * prefers the live env token; this guard keeps every reader going through it.
 *
 * Slack's slackBotToken is per-workspace and is NOT covered: it must decrypt.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const SCAN_DIRS = ["lib", "app", "components", "worker"];
const SKIP_DIRS = new Set(["node_modules", ".next", "dist", "build", ".git", "__tests__"]);

/** decrypt(x.botAccessToken), decrypt(x?.botAccessToken!), across newlines. */
const DIRECT_DECRYPT = /\bdecrypt\(\s*[\w.?!]*\bbotAccessToken\b/;

function sourceFiles(dir: string, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) sourceFiles(join(dir, e.name), out);
    } else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
      out.push(join(dir, e.name));
    }
  }
  return out;
}

describe("Discord bot tokens are read only through resolveDiscordBotToken", () => {
  const files = SCAN_DIRS.flatMap((d) => sourceFiles(join(ROOT, d)));

  it("scans a non-trivial number of source files (the walk itself works)", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("the pattern catches the shape it guards", () => {
    expect(DIRECT_DECRYPT.test("decrypt(connection.botAccessToken)")).toBe(true);
    expect(DIRECT_DECRYPT.test("decrypt(\n        integration.botAccessToken,")).toBe(true);
    expect(DIRECT_DECRYPT.test("decrypt(connection.slackBotToken)")).toBe(false);
  });

  it("no non-test file decrypts a botAccessToken directly", () => {
    const offenders = files
      .filter((f) => DIRECT_DECRYPT.test(readFileSync(f, "utf8")))
      .map((f) => relative(ROOT, f));
    expect(
      offenders,
      `Use resolveDiscordBotToken (lib/messaging/discord-bot-token.ts): the stored copy goes stale on a rotation`,
    ).toEqual([]);
  });
});
