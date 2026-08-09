/**
 * PERMANENT SENTINEL — the RUNNING APPLICATION never registers slash commands
 * with Discord, and never calls Discord from the interactions endpoint.
 *
 * WHY THIS IS A GUARD AND NOT A CODE REVIEW NOTE:
 * `PUT /applications/{id}/commands` is a BULK OVERWRITE with a global blast
 * radius — it replaces the entire command set for every guild the bot is in.
 * Wiring it into a boot path, a cron, a deploy hook, or "just once, on the
 * first request" turns a deploy into a live mutation of a third-party surface,
 * needs the bot token in a process that has no other reason to hold it, and
 * races itself across serverless instances. Registration is therefore a HUMAN
 * step (scripts/register-discord-commands.ts) and this test is what keeps it
 * one.
 *
 * STATIC read of the source tree with COMMENTS STRIPPED FIRST — a doc comment
 * that merely NAMES the registration endpoint (this repo's Discord modules are
 * heavily commented) must never be mistaken for a call to it.
 *
 * The scanned set is DERIVED from the tree, not hardcoded, so a new directory
 * of Discord code is covered the day it is added.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..", "..");

/** Application source roots — everything that RUNS as part of the product. */
const APP_ROOTS = ["app", "lib", "components", "worker", "middleware.ts"];

/** Where the human-run registration script is allowed to live. */
const SCRIPT_PATH = "scripts/register-discord-commands.ts";

function walk(rel: string, out: string[] = []): string[] {
  const abs = path.join(ROOT, rel);
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(abs);
  } catch {
    return out;
  }
  if (st.isFile()) {
    if (/\.(ts|tsx)$/.test(rel)) out.push(rel);
    return out;
  }
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "__tests__") continue;
    walk(path.join(rel, entry.name), out);
  }
  return out;
}

/**
 * Strip block and line comments so prose can never outrank real code.
 *
 * The naive `//[^\n]*` this repo uses on SQL is WRONG for TypeScript: it eats
 * the `//` in `https://discord.com/...` and silently blinds the scanner to the
 * exact URLs it exists to find (this test caught itself doing that). A line
 * comment's `//` is therefore only recognised when it is NOT preceded by a
 * scheme colon or a word character.
 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:\w])\/\/[^\n]*/g, "$1 ");
}

/** The registration endpoint, in any of the shapes it could be written. */
const REGISTRATION_CALL =
  /applications\/[^"'`\n]*\/(?:guilds\/[^"'`\n]*\/)?commands/i;

const appFiles = APP_ROOTS.flatMap((r) => walk(r));

describe("slash-command registration is a human step, never an app behaviour", () => {
  it("actually scanned the application tree (the glob is not silently empty)", () => {
    // A guard that scans nothing passes forever. Pin it.
    expect(appFiles.length).toBeGreaterThan(500);
    expect(appFiles).toContain(path.join("app", "api", "webhooks", "discord", "route.ts"));
    expect(appFiles).toContain(path.join("lib", "discord", "commands", "handle.ts"));
  });

  it("no application file calls Discord's command-registration endpoint", () => {
    const offenders = appFiles.filter((f) =>
      REGISTRATION_CALL.test(stripComments(readFileSync(path.join(ROOT, f), "utf8"))),
    );
    expect(
      offenders,
      `These files reference Discord's command-registration endpoint. Registration must stay in ${SCRIPT_PATH}, run by hand:\n${offenders.join("\n")}`,
    ).toEqual([]);
  });

  it("the detector genuinely fires — the script itself matches it", () => {
    // Proves the regex is not a no-op. A guard that cannot fail is worse than
    // no guard.
    const script = stripComments(readFileSync(path.join(ROOT, SCRIPT_PATH), "utf8"));
    expect(REGISTRATION_CALL.test(script)).toBe(true);
  });

  it("no application file imports the registration script", () => {
    const offenders = appFiles.filter((f) =>
      /register-discord-commands/.test(
        stripComments(readFileSync(path.join(ROOT, f), "utf8")),
      ),
    );
    expect(offenders).toEqual([]);
  });

  it("the command dispatcher performs NO HTTP at all", () => {
    // It returns a response BODY; the route serializes it. Nothing in the
    // command layer may reach the network — that is what makes "every test
    // mocks fetch" true by construction rather than by discipline.
    const commandFiles = walk(path.join("lib", "discord", "commands"));
    expect(commandFiles.length).toBeGreaterThan(0);
    for (const f of commandFiles) {
      const src = stripComments(readFileSync(path.join(ROOT, f), "utf8"));
      expect(src, `${f} calls fetch()`).not.toMatch(/\bfetch\s*\(/);
      expect(src, `${f} imports an HTTP helper`).not.toMatch(
        /from\s+["']@\/lib\/messaging\/http["']/,
      );
      expect(src, `${f} references discord.com`).not.toMatch(/discord\.com/);
    }
  });

  it("the interactions route sends nothing to Discord either", () => {
    // Every reply is the HTTP RESPONSE to Discord's own request — never an
    // outbound call. (The route test asserts the same thing dynamically with a
    // fetch spy; this catches it at the source level too.)
    const src = stripComments(
      readFileSync(path.join(ROOT, "app", "api", "webhooks", "discord", "route.ts"), "utf8"),
    );
    expect(src).not.toMatch(/\bfetch\s*\(/);
    expect(src).not.toMatch(/discord\.com/);
  });
});
