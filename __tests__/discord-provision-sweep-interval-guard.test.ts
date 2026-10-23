/**
 * ⛔ THE DISCORD CARD PROMISES "every 10 minutes". THIS KEEPS THAT TRUE.
 *
 * `guilds.join` puts a person in the guild with no role and no channels; the
 * Railway sweep grants both on its next tick. The settings card now tells them
 * so, WITH the number, in all five locales — because the owner connected an
 * account, saw nothing appear in Discord, and reported it as a bug.
 *
 * The number lives in a cron expression in `worker/index.ts`, which the Next
 * app may never import (worker code stays out of the app — see CLAUDE.md and
 * __tests__/architecture-invariants.test.ts). So the copy carries a literal
 * "10", and this reads the cron as TEXT to prove the literal still matches.
 * Change the schedule and this fails, naming the strings to change with it.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LOCALE_CODES } from "@/lib/i18n/locales";
import { translate } from "@/lib/i18n/catalogue";

const CRON = /cron\.schedule\(\s*"\*\/(\d+) \* \* \* \*"\s*,[\s\S]{0,400}?safeWithCronLock\(\s*"discord-member-provision"/;

function sweepMinutes(): number {
  const src = readFileSync(join(process.cwd(), "worker/index.ts"), "utf8");
  const match = src.match(CRON);
  expect(
    match,
    'could not find the `discord-member-provision` cron in worker/index.ts. ' +
      "If it moved, point this guard at its new home rather than deleting it: " +
      "the Discord settings card quotes this interval to users in five languages.",
  ).not.toBeNull();
  return Number((match as RegExpMatchArray)[1]);
}

describe("the Discord card's set-up wait matches the sweep that does the work", () => {
  it("the sweep still ticks every 10 minutes", () => {
    expect(sweepMinutes()).toBe(10);
  });

  it.each(LOCALE_CODES)("%s quotes the sweep's real interval to the user", (locale) => {
    const minutes = String(sweepMinutes());
    // Both strings name the wait: one under the Connect button, one in the
    // "we are still setting you up" panel.
    for (const key of ["discord.setupWait", "discord.server.setup.body"] as const) {
      const copy = translate(locale, "workspace", key);
      expect(copy, `${locale}/${key} is empty`).toBeTruthy();
      expect(
        copy,
        `${locale}/${key} does not name the ${minutes}-minute sweep interval`,
      ).toContain(minutes);
    }
  });
});
